import type { z } from "zod";
import { type AdapterOptions, createToolContracts, type MemoryToolService } from "./shared.js";

interface MastraToolDefinition {
	id: string;
	description: string;
	inputSchema: z.ZodType;
	execute: (input: unknown) => Promise<unknown>;
}

/**
 * Actual Mastra agent tools through the host's createTool factory from
 * @mastra/core/tools. Mastra's public inputData-first execute API is used;
 * there is no implicit memory processor, session observer, or paid model.
 *
 * This augments Mastra Memory with durable project knowledge, rather than
 * substituting for its thread-message persistence or vector storage adapter.
 * See https://mastra.ai/docs/agents/tools
 */
export function createMastraTools<T>(
	service: MemoryToolService,
	createTool: (definition: MastraToolDefinition) => T,
	options?: AdapterOptions,
) {
	const { search, store } = createToolContracts(service, options);
	const wrap = (id: string, contract: typeof search | NonNullable<typeof store>) =>
		createTool({
			id,
			description: contract.description,
			inputSchema: contract.inputSchema,
			execute: contract.execute,
		});
	return {
		memory_search: wrap("memory_search", search),
		...(store ? { memory_store: wrap("memory_store", store) } : {}),
	};
}
