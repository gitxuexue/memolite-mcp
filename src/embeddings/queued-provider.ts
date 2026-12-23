import { normalize } from "../engine/vector.js";
import type {
	EmbeddingBackend,
	EmbeddingDiagnostic,
	EmbeddingProvider,
	EmbeddingState,
} from "../ports/embedding.js";
import { EmbeddingFailure, failureOf, safeDiagnostic } from "./errors.js";

export interface QueueOptions {
	maxPending?: number;
	maxBatch?: number;
	batchDelayMs?: number;
	inferenceTimeout?: number;
	warmupTimeout?: number;
	failureThreshold?: number;
	cooldownMs?: number;
	maxCooldownMs?: number;
	/** Deferred local model loads should not block lexical fallback. */
	nonBlockingWarmup?: boolean;
	disabled?: boolean;
}

type Ticket = {
	readonly text: string;
	readonly finish: (value: Float32Array | null) => void;
};

function integerInRange(
	value: number | undefined,
	defaultValue: number,
	min: number,
	max: number,
): number {
	if (value === undefined) return defaultValue;
	if (!Number.isSafeInteger(value) || value < min || value > max)
		throw new EmbeddingFailure("configuration");
	return value;
}

function waitWithAbort<T>(
	work: (signal: AbortSignal) => Promise<T>,
	timeout: number,
	controller: AbortController,
): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const signal = controller.signal;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const complete = () => {
			if (timer !== undefined) clearTimeout(timer);
			signal.removeEventListener("abort", abort);
		};
		const abort = () => {
			complete();
			reject(new EmbeddingFailure("timeout"));
		};
		if (signal.aborted) return abort();
		signal.addEventListener("abort", abort, { once: true });
		timer = setTimeout(() => controller.abort(), timeout);
		Promise.resolve()
			.then(() => work(signal))
			.then(
				(value) => {
					complete();
					resolve(value);
				},
				(error: unknown) => {
					complete();
					reject(error);
				},
			);
	});
}

/**
 * Common resilience layer for local workers and explicitly selected HTTP
 * embedding endpoints. At most one batch executes at a time; overload and
 * recoverable backend failures return null so the lexical route still works.
 */
export class QueuedEmbeddingProvider implements EmbeddingProvider {
	public status: EmbeddingState;
	private backend?: EmbeddingBackend;
	private startup?: Promise<boolean>;
	private activeController?: AbortController;
	private draining?: Promise<void>;
	private timer?: ReturnType<typeof setTimeout>;
	private pending: Ticket[] = [];
	private active: Ticket[] = [];
	private closed = false;
	private closing?: Promise<void>;
	private consecutiveFailures = 0;
	private openCount = 0;
	private retryAt = 0;
	private lastError: EmbeddingDiagnostic["lastError"] = null;
	private warming = 0;
	private requests = 0;
	private batches = 0;
	private queueRejected = 0;
	private dimension?: number;
	private readonly maxPending: number;
	private readonly maxBatch: number;
	private readonly batchDelayMs: number;
	private readonly inferenceTimeout: number;
	private readonly warmupTimeout: number;
	private readonly failureThreshold: number;
	private readonly cooldownMs: number;
	private readonly maxCooldownMs: number;
	private readonly nonBlockingWarmup: boolean;

	constructor(
		readonly model: string,
		private readonly providerName: string,
		private readonly createBackend: () => EmbeddingBackend,
		options: QueueOptions = {},
	) {
		this.status = options.disabled ? "disabled" : "idle";
		this.maxPending = integerInRange(options.maxPending, 64, 1, 64);
		this.maxBatch = Math.min(this.maxPending, integerInRange(options.maxBatch, 8, 1, 16));
		this.batchDelayMs = integerInRange(options.batchDelayMs, 5, 0, 100);
		this.inferenceTimeout = integerInRange(options.inferenceTimeout, 5_000, 1, 120_000);
		this.warmupTimeout = integerInRange(options.warmupTimeout, 120_000, 1, 300_000);
		this.failureThreshold = integerInRange(options.failureThreshold, 3, 1, 10);
		this.cooldownMs = integerInRange(options.cooldownMs, 30_000, 1, 300_000);
		this.maxCooldownMs = integerInRange(
			options.maxCooldownMs,
			Math.max(this.cooldownMs, 300_000),
			this.cooldownMs,
			3_600_000,
		);
		this.nonBlockingWarmup = options.nonBlockingWarmup ?? true;
	}

	/** Starts once, without polling or forcing keyword-only users to load the model. */
	start(): void {
		if (
			this.closed ||
			this.status === "disabled" ||
			this.status === "ready" ||
			this.status === "loading" ||
			this.startup ||
			this.draining
		)
			return;
		if (this.status === "degraded" && Date.now() < this.retryAt) return;
		this.status = "loading";
		this.startup = this.initialize().finally(() => {
			this.startup = undefined;
		});
	}

	private async initialize(): Promise<boolean> {
		try {
			const backend = this.createBackend();
			this.backend = backend;
			const controller = new AbortController();
			this.activeController = controller;
			await waitWithAbort((signal) => backend.start(signal), this.warmupTimeout, controller);
			if (this.closed) return false;
			this.status = "ready";
			return true;
		} catch (error) {
			if (!this.closed) await this.fail(failureOf(error, "model_load"));
			return false;
		} finally {
			this.activeController = undefined;
		}
	}

	/** Event-driven readiness; a caller timeout does not kill a shared warmup. */
	async ready(timeout = 30_000): Promise<boolean> {
		if (this.status === "ready") return true;
		if (timeout <= 0 || this.closed) return false;
		const waiting = async () => {
			// A failing batch may have exposed idle at the end of teardown while
			// the drain's finally callback has not yet released its ownership.
			if (this.draining) await this.draining;
			this.start();
			if (this.status === "ready") return true;
			return this.startup ? this.startup : false;
		};
		let timer: ReturnType<typeof setTimeout> | undefined;
		const expired = new Promise<boolean>((resolve) => {
			timer = setTimeout(() => resolve(false), timeout);
		});
		try {
			return await Promise.race([waiting(), expired]);
		} finally {
			if (timer !== undefined) clearTimeout(timer);
		}
	}

	async embed(text: string): Promise<Float32Array | null> {
		this.requests++;
		if (this.closed || this.status === "disabled" || text.length === 0 || text.length > 16_000)
			return null;
		this.start();
		if (this.status !== "ready") {
			if (this.nonBlockingWarmup || !this.startup) return null;
			if (this.pending.length + this.active.length + this.warming >= this.maxPending) {
				this.rejectQueue();
				return null;
			}
			this.warming++;
			try {
				if (!(await this.startup) || this.closed) return null;
			} finally {
				this.warming--;
			}
		}
		if (this.pending.length + this.active.length + this.warming >= this.maxPending) {
			this.rejectQueue();
			return null;
		}
		return new Promise<Float32Array | null>((resolve) => {
			this.pending.push({ text, finish: resolve });
			this.schedule();
		});
	}

	private rejectQueue(): void {
		this.queueRejected++;
		this.lastError = safeDiagnostic(new EmbeddingFailure("queue_full"));
	}

	/** Bounded enqueue using a shared microbatch queue, in caller order. */
	async embedBatch(texts: readonly string[]): Promise<Array<Float32Array | null>> {
		const output: Array<Float32Array | null> = [];
		for (let offset = 0; offset < texts.length; offset += this.maxPending) {
			const chunk = texts.slice(offset, offset + this.maxPending);
			output.push(...(await Promise.all(chunk.map((text) => this.embed(text)))));
		}
		return output;
	}

	private schedule(): void {
		if (this.closed || this.draining || this.timer !== undefined || this.pending.length === 0)
			return;
		this.timer = setTimeout(
			() => {
				this.timer = undefined;
				this.draining = this.drain().finally(() => {
					this.draining = undefined;
					this.schedule();
				});
			},
			this.pending.length >= this.maxBatch ? 0 : this.batchDelayMs,
		);
	}

	private async drain(): Promise<void> {
		const backend = this.backend;
		if (this.closed || this.status !== "ready" || !backend) {
			this.flush();
			return;
		}
		this.active = this.pending.splice(0, this.maxBatch);
		this.batches++;
		const controller = new AbortController();
		this.activeController = controller;
		try {
			const vectors = await waitWithAbort(
				(signal) =>
					backend.infer(
						this.active.map((ticket) => ticket.text),
						signal,
					),
				this.inferenceTimeout,
				controller,
			);
			if (vectors.length !== this.active.length) throw new EmbeddingFailure("invalid_output");
			let dimension = this.dimension;
			const normalized = vectors.map((vector) => {
				if (!(vector instanceof Float32Array) || vector.length > 8192)
					throw new EmbeddingFailure("invalid_output");
				let result: Float32Array;
				try {
					result = normalize(vector);
				} catch {
					throw new EmbeddingFailure("invalid_output");
				}
				if (dimension === undefined) dimension = result.length;
				if (result.length !== dimension) throw new EmbeddingFailure("invalid_output");
				return result;
			});
			if (this.closed) return;
			this.dimension = dimension;
			this.consecutiveFailures = 0;
			this.openCount = 0;
			this.retryAt = 0;
			this.lastError = null;
			this.active.forEach((ticket, index) => {
				ticket.finish(normalized[index] ?? null);
			});
		} catch (error) {
			if (!this.closed) await this.fail(failureOf(error, "inference"));
		} finally {
			// Resolving a fulfilled Promise again is harmless; also releases active
			// callers immediately when close or a stale result cancelled the batch.
			for (const ticket of this.active) ticket.finish(null);
			this.active = [];
			this.activeController = undefined;
		}
	}

	private flush(): void {
		for (const ticket of this.pending.splice(0)) ticket.finish(null);
		for (const ticket of this.active) ticket.finish(null);
		if (this.timer !== undefined) clearTimeout(this.timer);
		this.timer = undefined;
	}

	private async fail(error: EmbeddingFailure): Promise<void> {
		this.lastError = safeDiagnostic(error);
		this.consecutiveFailures++;
		// Release callers before teardown; always re-create a potentially wedged
		// backend, but keep failure count until a whole inference batch succeeds.
		this.flush();
		// Block new startup until teardown finishes; otherwise a concurrent embed can
		// start a new backend while stale cleanup is still running.
		this.status = "loading";
		const backend = this.backend;
		this.backend = undefined;
		if (backend) {
			try {
				await backend.close();
			} catch {
				/* no backend exception is exposed */
			}
		}
		if (this.closed) return;
		if (this.consecutiveFailures >= this.failureThreshold) {
			const cooldown = Math.min(
				this.maxCooldownMs,
				this.cooldownMs * 2 ** Math.min(this.openCount, 10),
			);
			this.openCount++;
			this.retryAt = Date.now() + cooldown;
			this.status = "degraded";
		} else {
			this.status = "idle";
		}
	}

	diagnostics(): EmbeddingDiagnostic {
		return {
			provider: this.providerName,
			status: this.status,
			model: this.model,
			consecutiveFailures: this.consecutiveFailures,
			queued: this.pending.length + this.warming,
			inFlight: this.active.length,
			maxPending: this.maxPending,
			requests: this.requests,
			batches: this.batches,
			queueRejected: this.queueRejected,
			retryAfterMs: Math.max(0, this.retryAt - Date.now()),
			lastError: this.lastError,
		};
	}

	close(): Promise<void> {
		if (this.closing) return this.closing;
		this.closed = true;
		if (this.status !== "disabled") this.status = "unavailable";
		this.flush();
		this.activeController?.abort();
		this.closing = (async () => {
			const backend = this.backend;
			this.backend = undefined;
			if (backend) {
				try {
					await backend.close();
				} catch {
					/* close is idempotent and quiet */
				}
			}
			await Promise.all([this.startup, this.draining]);
		})();
		return this.closing;
	}
}
