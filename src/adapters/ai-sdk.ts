import { type AdapterOptions, createToolContracts, type MemoryToolService } from "./shared.js";

/**
 * Vercel AI SDK tool definitions. AI SDK accepts an object containing
 * description, inputSchema (Standard Schema/Zod), and execute. The framework
 * is a dependency of the host only; MemoLite never invokes a model itself.
 *
 * See https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling
 */
export function createAiSdkTools(service: MemoryToolService, options?: AdapterOptions) {
	const { search, store } = createToolContracts(service, options);
	return {
		memory_search: search,
		...(store ? { memory_store: store } : {}),
	};
}
