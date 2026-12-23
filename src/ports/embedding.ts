/** Runtime state of the optional semantic retrieval route. */
export type EmbeddingState = "disabled" | "idle" | "loading" | "ready" | "degraded" | "unavailable";

/** Error codes and fixed messages intentionally exclude provider response text, input and credentials. */
export type EmbeddingErrorCode =
	| "configuration"
	| "dependency_missing"
	| "model_load"
	| "worker_exit"
	| "timeout"
	| "inference"
	| "http_response"
	| "network"
	| "invalid_output"
	| "queue_full";

export interface EmbeddingDiagnostic {
	readonly provider: string;
	readonly status: EmbeddingState;
	readonly model: string;
	readonly consecutiveFailures: number;
	readonly queued: number;
	readonly inFlight: number;
	readonly maxPending: number;
	readonly requests: number;
	readonly batches: number;
	readonly queueRejected: number;
	readonly retryAfterMs: number;
	readonly lastError: { code: EmbeddingErrorCode; message: string } | null;
}

/**
 * Domain port. The minimum interface remains usable by existing custom embedders;
 * capability methods are optional so keyword-only/test adapters stay tiny.
 */
export interface Embedder {
	readonly model: string;
	status: EmbeddingState;
	embed(text: string): Promise<Float32Array | null>;
	close(): Promise<void>;
	embedBatch?(texts: readonly string[]): Promise<Array<Float32Array | null>>;
	ready?(timeout?: number): Promise<boolean>;
	diagnostics?(): EmbeddingDiagnostic;
}

export interface EmbeddingProvider extends Embedder {
	embedBatch(texts: readonly string[]): Promise<Array<Float32Array | null>>;
	ready(timeout?: number): Promise<boolean>;
	diagnostics(): EmbeddingDiagnostic;
}

/** Internal backend: one start and one batch may run at a time; abort must cancel I/O. */
export interface EmbeddingBackend {
	start(signal: AbortSignal): Promise<void>;
	infer(texts: readonly string[], signal: AbortSignal): Promise<readonly Float32Array[]>;
	close(): Promise<void>;
}
