import type { EmbeddingErrorCode } from "../ports/embedding.js";

const MESSAGE: Record<EmbeddingErrorCode, string> = {
	configuration: "Invalid embedding configuration. Check the provider, model and endpoint options.",
	dependency_missing:
		"Optional local model dependency is unavailable. Install transformers or use keyword-only mode.",
	model_load:
		"Local model could not load. Check the model name, cached files, offline mode and available memory.",
	worker_exit: "Local inference worker exited unexpectedly. A subsequent request will retry.",
	timeout:
		"Embedding operation timed out. Keyword retrieval remains available while inference recovers.",
	inference: "Embedding inference failed. Check model compatibility and runtime resources.",
	http_response:
		"Configured embedding endpoint rejected the request. Check service availability, model and authentication.",
	network:
		"Configured embedding endpoint could not be reached. Check its address, TLS and network availability.",
	invalid_output: "Embedding provider returned an invalid vector count, dimensions or values.",
	queue_full: "Embedding queue is full. Keyword retrieval is used for this request.",
};

/**
 * Only emit a known diagnostic code. Provider exception strings can contain
 * user prompts, filesystem paths, authenticated URLs or Authorization headers.
 */
export class EmbeddingFailure extends Error {
	constructor(readonly code: EmbeddingErrorCode) {
		super(MESSAGE[code]);
		this.name = "EmbeddingFailure";
	}
}

export function failureOf(error: unknown, fallback: EmbeddingErrorCode): EmbeddingFailure {
	return error instanceof EmbeddingFailure ? error : new EmbeddingFailure(fallback);
}

export function safeDiagnostic(error: EmbeddingFailure) {
	return { code: error.code, message: MESSAGE[error.code] };
}
