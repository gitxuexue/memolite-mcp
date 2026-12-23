import type { z } from "zod";
import { type AdapterOptions, createToolContracts, type MemoryToolService } from "./shared.js";

interface LangGraphToolDefinition {
	name: string;
	description: string;
	schema: z.ZodType;
}

/**
 * Build actual LangChain tools for LangGraph ToolNode by supplying
 * `tool` from @langchain/core/tools. The toolkit is dependency-injected so
 * MemoLite neither pins LangGraph's runtime nor installs an LLM provider.
 *
 * This is a project-memory tool bridge, not a LangGraph BaseStore replacement
 * or graph checkpointer (which have different mutable KV/state semantics).
 * See https://docs.langchain.com/oss/javascript/langgraph/interrupts
 */
export function createLangGraphTools<T>(
	service: MemoryToolService,
	tool: (execute: (input: unknown) => Promise<string>, definition: LangGraphToolDefinition) => T,
	options?: AdapterOptions,
): T[] {
	const { search, store } = createToolContracts(service, options);
	const wrap = (name: string, contract: typeof search | NonNullable<typeof store>) =>
		tool(async (input) => JSON.stringify(await contract.execute(input)), {
			name,
			description: contract.description,
			schema: contract.inputSchema,
		});
	return [wrap("memory_search", search), ...(store ? [wrap("memory_store", store)] : [])];
}
