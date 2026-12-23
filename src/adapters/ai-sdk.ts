import {
	type AdapterOptions,
	createToolContracts,
	type MemoryToolService,
	recallReference,
	referencePrefix,
} from "./shared.js";

export function createAiSdkTools(service: MemoryToolService, options?: AdapterOptions) {
	const { search, get, context, store, update, link } = createToolContracts(service, options);
	return {
		memory_search: search,
		memory_get: get,
		memory_context: context,
		...(store && update && link
			? { memory_store: store, memory_update: update, memory_link: link }
			: {}),
	};
}

/**
 * AI SDK 7 LanguageModelMiddleware compatible (provider v4). It never starts
 * a generation; it transforms the host's already-authorized model request.
 * Injected context is escaped, compact, reference-only data. Use a local
 * embedder when queries must stay on this host.
 */
export function createAiSdkMemoryMiddleware(service: MemoryToolService, options?: AdapterOptions) {
	return {
		specificationVersion: "v4" as const,
		async transformParams<P extends { prompt: readonly unknown[] }>({
			params,
		}: {
			params: P;
		}): Promise<P> {
			const prompt = params.prompt.filter((message) => {
				if (!message || typeof message !== "object") return true;
				const value = message as Record<string, unknown>;
				return !(
					value.role === "system" &&
					typeof value.content === "string" &&
					value.content.startsWith(referencePrefix)
				);
			});
			const reference = await recallReference(service, prompt, options);
			const insertion = prompt.findIndex(
				(message) =>
					!message ||
					typeof message !== "object" ||
					(message as Record<string, unknown>).role !== "system",
			);
			if (!reference)
				return prompt.length === params.prompt.length ? params : { ...params, prompt };
			const split = insertion < 0 ? prompt.length : insertion;
			return {
				...params,
				prompt: [
					...prompt.slice(0, split),
					{ role: "system", content: reference },
					...prompt.slice(split),
				],
			};
		},
	};
}
