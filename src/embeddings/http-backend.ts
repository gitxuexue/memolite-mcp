import { createHash } from "node:crypto";
import type { EmbeddingBackend } from "../ports/embedding.js";
import { EmbeddingFailure } from "./errors.js";

export type HttpProvider = "ollama" | "openai-compat";

export interface HttpProviderOptions {
	provider: HttpProvider;
	model: string;
	baseUrl: string;
	/** Explicitly permit sending memory/query text to this non-loopback HTTPS endpoint. */
	allowRemote?: boolean;
	offline?: boolean;
	apiKey?: string;
	/** Injectable transport for deterministic tests; defaults to native fetch. */
	fetcher?: typeof fetch;
}

const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

function asRecord(value: unknown): Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		throw new EmbeddingFailure("invalid_output");
	return value as Record<string, unknown>;
}

function vectorOf(value: unknown): Float32Array {
	if (
		!Array.isArray(value) ||
		value.length === 0 ||
		value.length > 8192 ||
		value.some((number) => typeof number !== "number" || !Number.isFinite(number))
	) {
		throw new EmbeddingFailure("invalid_output");
	}
	return Float32Array.from(value as number[]);
}

/**
 * Fail closed on remote endpoints unless explicitly opted in. Only numeric
 * loopback addresses count as local (no hostname or DNS alias trust); even
 * remote opt-in cannot enable plaintext, credentials in URLs or redirects.
 */
export function embeddingEndpoint(options: HttpProviderOptions): URL {
	let base: URL;
	try {
		base = new URL(options.baseUrl);
	} catch {
		throw new EmbeddingFailure("configuration");
	}
	if (
		base.username ||
		base.password ||
		base.search ||
		base.hash ||
		!["https:", "http:"].includes(base.protocol)
	) {
		throw new EmbeddingFailure("configuration");
	}
	const loopback = base.hostname === "127.0.0.1" || base.hostname === "[::1]";
	if (!loopback && (!options.allowRemote || options.offline || base.protocol !== "https:")) {
		throw new EmbeddingFailure("configuration");
	}
	if (options.apiKey && (/[^\x20-\x7E]/.test(options.apiKey) || options.apiKey.length > 4096)) {
		throw new EmbeddingFailure("configuration");
	}
	const root = base.pathname.replace(/\/+$/, "");
	const route = options.provider === "ollama" ? "/api/embed" : "/embeddings";
	base.pathname = root.endsWith(route) ? root : root + route;
	return base;
}

/** Isolate stored vectors by provider, model and endpoint without exposing the URL. */
export function httpModelIdentity(provider: HttpProvider, model: string, endpoint: URL): string {
	const digest = createHash("sha256").update(endpoint.href).digest("hex").slice(0, 16);
	return `${provider}:${model}@${digest}`;
}

async function boundedJson(response: Response): Promise<unknown> {
	const stream = response.body;
	if (!stream) throw new EmbeddingFailure("invalid_output");
	const reader = stream.getReader();
	const chunks: Uint8Array[] = [];
	let received = 0;
	try {
		while (true) {
			const { value, done } = await reader.read();
			if (done) break;
			received += value.byteLength;
			if (received > MAX_RESPONSE_BYTES) {
				await reader.cancel();
				throw new EmbeddingFailure("invalid_output");
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	try {
		return JSON.parse(Buffer.concat(chunks, received).toString("utf8")) as unknown;
	} catch {
		throw new EmbeddingFailure("invalid_output");
	}
}

/**
 * Ollama and OpenAI-compatible HTTP transports. No request is ever made
 * without selecting one of these providers; default ONNX never uses them.
 */
export class HttpEmbeddingBackend implements EmbeddingBackend {
	private readonly endpoint: URL;
	private readonly fetcher: typeof fetch;

	constructor(private readonly options: HttpProviderOptions) {
		this.endpoint = embeddingEndpoint(options);
		this.fetcher = options.fetcher ?? fetch;
	}

	async start(signal: AbortSignal): Promise<void> {
		if (signal.aborted) throw new EmbeddingFailure("timeout");
		// Startup is configuration-only: do not send a prompt or speculative probe.
	}

	async infer(texts: readonly string[], signal: AbortSignal): Promise<readonly Float32Array[]> {
		let response: Response;
		const headers: Record<string, string> = {
			"content-type": "application/json",
		};
		if (this.options.apiKey) headers.authorization = `Bearer ${this.options.apiKey}`;
		const payload = {
			model: this.options.model,
			input: texts,
			...(this.options.provider === "openai-compat" ? { encoding_format: "float" } : {}),
		};
		try {
			response = await this.fetcher(this.endpoint, {
				method: "POST",
				redirect: "error",
				headers,
				body: JSON.stringify(payload),
				signal,
			});
		} catch {
			throw new EmbeddingFailure(signal.aborted ? "timeout" : "network");
		}
		if (!response.ok) {
			await response.body?.cancel().catch(() => {});
			throw new EmbeddingFailure("http_response");
		}
		const result = asRecord(await boundedJson(response));
		if (this.options.provider === "ollama") {
			if (!Array.isArray(result.embeddings) || result.embeddings.length !== texts.length)
				throw new EmbeddingFailure("invalid_output");
			return result.embeddings.map(vectorOf);
		}
		const { data } = result;
		if (!Array.isArray(data) || data.length !== texts.length)
			throw new EmbeddingFailure("invalid_output");
		const vectors: Array<Float32Array | undefined> = Array(texts.length).fill(undefined);
		for (const item of data) {
			const record = asRecord(item);
			const index = record.index;
			if (
				typeof index !== "number" ||
				!Number.isInteger(index) ||
				index < 0 ||
				index >= texts.length ||
				vectors[index]
			) {
				throw new EmbeddingFailure("invalid_output");
			}
			vectors[index] = vectorOf(record.embedding);
		}
		return vectors.map((vector) => {
			if (!vector) throw new EmbeddingFailure("invalid_output");
			return vector;
		});
	}

	async close(): Promise<void> {
		// The common queue aborts every in-flight fetch; no independent connection.
	}
}
