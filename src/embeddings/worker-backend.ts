import { Worker } from "node:worker_threads";
import type { EmbeddingBackend, EmbeddingErrorCode } from "../ports/embedding.js";
import { EmbeddingFailure } from "./errors.js";

type WorkerMessage =
	| { type: "ready" }
	| { type: "failed"; code?: EmbeddingErrorCode }
	| { type: "result"; id: number; vectors: Float32Array[] }
	| { type: "error"; id: number; code?: EmbeddingErrorCode };

type Waiter<T> = {
	resolve: (value: T) => void;
	reject: (error: EmbeddingFailure) => void;
};

/** One worker owns the ONNX runtime and only returns arrays / diagnostic codes. */
export class WorkerEmbeddingBackend implements EmbeddingBackend {
	private worker?: Worker;
	private startWaiter?: Waiter<void>;
	private batchWaiter?: Waiter<readonly Float32Array[]> & { id: number };
	private nextId = 0;
	private failed?: EmbeddingFailure;
	private closing?: Promise<void>;

	constructor(
		private readonly model: string,
		private readonly offline: boolean,
	) {}

	start(signal: AbortSignal): Promise<void> {
		if (this.worker || this.closing || signal.aborted)
			return Promise.reject(new EmbeddingFailure("worker_exit"));
		const worker = new Worker(new URL("../engine/embedding-worker.js", import.meta.url), {
			workerData: { model: this.model, offline: this.offline },
			execArgv: [],
			stdout: true,
			stderr: true,
		});
		this.worker = worker;
		// Never mix model loader progress/diagnostic output with MCP stdio frames.
		worker.stdout.resume();
		worker.stderr.resume();
		worker.unref();
		worker.on("message", (message: WorkerMessage) => this.onMessage(message));
		worker.on("error", () => this.fail(new EmbeddingFailure("worker_exit")));
		worker.on("exit", () => this.fail(new EmbeddingFailure("worker_exit")));
		return new Promise<void>((resolve, reject) => {
			const clear = () => {
				this.startWaiter = undefined;
				signal.removeEventListener("abort", abort);
			};
			const abort = () => {
				clear();
				reject(new EmbeddingFailure("timeout"));
			};
			this.startWaiter = {
				resolve: () => {
					clear();
					resolve();
				},
				reject: (error) => {
					clear();
					reject(error);
				},
			};
			signal.addEventListener("abort", abort, { once: true });
			if (signal.aborted) abort();
		});
	}

	infer(texts: readonly string[], signal: AbortSignal): Promise<readonly Float32Array[]> {
		const worker = this.worker;
		if (this.failed) return Promise.reject(this.failed);
		if (!worker || this.batchWaiter || this.closing)
			return Promise.reject(new EmbeddingFailure("worker_exit"));
		if (signal.aborted) return Promise.reject(new EmbeddingFailure("timeout"));
		const id = ++this.nextId;
		return new Promise<readonly Float32Array[]>((resolve, reject) => {
			const clear = () => {
				this.batchWaiter = undefined;
				signal.removeEventListener("abort", abort);
			};
			const abort = () => {
				clear();
				reject(new EmbeddingFailure("timeout"));
			};
			this.batchWaiter = {
				id,
				resolve: (value) => {
					clear();
					resolve(value);
				},
				reject: (error) => {
					clear();
					reject(error);
				},
			};
			signal.addEventListener("abort", abort, { once: true });
			try {
				worker.postMessage({ id, texts });
			} catch {
				this.fail(new EmbeddingFailure("worker_exit"));
			}
		});
	}

	private onMessage(message: WorkerMessage): void {
		if (!message || this.closing) return;
		if (message.type === "ready") {
			this.startWaiter?.resolve();
			return;
		}
		if (message.type === "failed") {
			// Only codes from the expected model initialization failure taxonomy.
			this.fail(
				new EmbeddingFailure(
					message.code === "dependency_missing" ? "dependency_missing" : "model_load",
				),
			);
			return;
		}
		const waiter = this.batchWaiter;
		if (!waiter || waiter.id !== message.id) return;
		if (message.type === "result") waiter.resolve(message.vectors);
		else if (message.type === "error")
			waiter.reject(
				new EmbeddingFailure(message.code === "invalid_output" ? "invalid_output" : "inference"),
			);
	}

	private fail(error: EmbeddingFailure): void {
		if (this.closing) return;
		this.failed = error;
		this.startWaiter?.reject(error);
		this.batchWaiter?.reject(error);
	}

	close(): Promise<void> {
		if (!this.closing) {
			const worker = this.worker;
			this.worker = undefined;
			this.startWaiter?.reject(new EmbeddingFailure("worker_exit"));
			this.batchWaiter?.reject(new EmbeddingFailure("worker_exit"));
			this.closing = worker ? worker.terminate().then(() => {}) : Promise.resolve();
		}
		return this.closing;
	}
}
