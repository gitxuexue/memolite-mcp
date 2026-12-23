import type { z } from "zod";
import {
	type AdapterOptions,
	createToolContracts,
	type MemoryToolService,
	type ToolContract,
} from "./shared.js";
export { MemoLiteLangGraphStore, createMemoLiteLangGraphStore } from "./langgraph-store.js";
export type { LangGraphStoreOptions } from "./langgraph-store.js";

interface LangGraphToolDefinition {
	name: string;
	description: string;
	schema: z.ZodType;
}

export function createLangGraphTools<T>(
	service: MemoryToolService,
	tool: (execute: (input: unknown) => Promise<string>, definition: LangGraphToolDefinition) => T,
	options?: AdapterOptions,
): T[] {
	const { search, get, context, store, update, link } = createToolContracts(service, options);
	const wrap = (name: string, contract: ToolContract) =>
		tool(async (input) => JSON.stringify(await contract.execute(input)), {
			name,
			description: contract.description,
			schema: contract.inputSchema,
		});
	return [
		wrap("memory_search", search),
		wrap("memory_get", get),
		wrap("memory_context", context),
		...(store && update && link
			? [wrap("memory_store", store), wrap("memory_update", update), wrap("memory_link", link)]
			: []),
	];
}
