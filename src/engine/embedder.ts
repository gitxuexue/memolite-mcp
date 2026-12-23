import { EmbeddingFailure } from "../embeddings/errors.js";
import {
	embeddingEndpoint,
	HttpEmbeddingBackend,
	type HttpProviderOptions,
	httpModelIdentity,
} from "../embeddings/http-backend.js";
import { QueuedEmbeddingProvider, type QueueOptions } from "../embeddings/queued-provider.js";
import { WorkerEmbeddingBackend } from "../embeddings/worker-backend.js";
import type { EmbeddingProvider } from "../ports/embedding.js";

export type {
	Embedder,
	EmbeddingDiagnostic,
	EmbeddingProvider,
	EmbeddingState,
} from "../ports/embedding.js";

const DEFAULT_ONNX = "Xenova/all-MiniLM-L6-v2";

/** Existing constructor and methods remain compatible with v0.1 clients. */
export class LocalEmbedder extends QueuedEmbeddingProvider {
	constructor(
		model = DEFAULT_ONNX,
		disabled = false,
		offline = false,
		inferenceTimeout = 5_000,
		options: QueueOptions = {},
	) {
		super(model, disabled ? "disabled" : "onnx", () => new WorkerEmbeddingBackend(model, offline), {
			...options,
			disabled,
			inferenceTimeout,
			nonBlockingWarmup: options.nonBlockingWarmup ?? true,
		});
	}
}

export interface EmbedderOptions extends QueueOptions {
	provider?: "onnx" | "disabled" | "ollama" | "openai-compat";
	model?: string;
	offline?: boolean;
	baseUrl?: string;
	apiKey?: string;
	allowRemote?: boolean;
	fetcher?: typeof fetch;
}

/**
 * ONNX is the default; selecting an HTTP backend and opting into a non-local
 * HTTPS endpoint are independent, explicit choices.
 */
export function createEmbedder(options: EmbedderOptions = {}): EmbeddingProvider {
	const provider = options.disabled ? "disabled" : (options.provider ?? "onnx");
	if (!["onnx", "disabled", "ollama", "openai-compat"].includes(provider))
		throw new EmbeddingFailure("configuration");
	const model =
		options.model ??
		(provider === "ollama"
			? "nomic-embed-text"
			: provider === "openai-compat"
				? "text-embedding-3-small"
				: DEFAULT_ONNX);
	// Models become public diagnostic identifiers, not arbitrary header/URL data.
	if (!/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]{0,199}$/.test(model))
		throw new EmbeddingFailure("configuration");
	if (provider === "disabled" || provider === "onnx") {
		return new LocalEmbedder(
			model,
			provider === "disabled",
			options.offline,
			options.inferenceTimeout,
			options,
		);
	}
	const http: HttpProviderOptions = {
		provider,
		model,
		baseUrl:
			options.baseUrl ??
			(provider === "ollama" ? "http://127.0.0.1:11434" : "http://127.0.0.1:1234/v1"),
		allowRemote: options.allowRemote,
		offline: options.offline,
		apiKey: options.apiKey,
		fetcher: options.fetcher,
	};
	const endpoint = embeddingEndpoint(http);
	return new QueuedEmbeddingProvider(
		httpModelIdentity(provider, model, endpoint),
		provider,
		() => new HttpEmbeddingBackend(http),
		{
			...options,
			nonBlockingWarmup: false,
		},
	);
}
