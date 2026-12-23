import type { z } from "zod";
import {
	type AdapterOptions,
	createToolContracts,
	type MemoryToolService,
	recallReference,
	type ToolContract,
} from "./shared.js";

interface MastraToolDefinition {
	id: string;
	description: string;
	inputSchema: z.ZodType;
	execute: (input: unknown) => Promise<unknown>;
}

export function createMastraTools<T>(
	service: MemoryToolService,
	createTool: (definition: MastraToolDefinition) => T,
	options?: AdapterOptions,
) {
	const { search, get, context, store, update, link } = createToolContracts(service, options);
	const wrap = (id: string, contract: ToolContract) =>
		createTool({
			id,
			description: contract.description,
			inputSchema: contract.inputSchema,
			execute: contract.execute,
		});
	return {
		memory_search: wrap("memory_search", search),
		memory_get: wrap("memory_get", get),
		memory_context: wrap("memory_context", context),
		...(store && update && link
			? {
					memory_store: wrap("memory_store", store),
					memory_update: wrap("memory_update", update),
					memory_link: wrap("memory_link", link),
				}
			: {}),
	};
}

interface TaggedMessageList {
	clearSystemMessages(tag?: string): unknown;
	addSystem(messages: string, tag?: string): unknown;
}

/**
 * A native Mastra input Processor, using a processor-owned system-message tag.
 * Explicit writes are a separate helper; no implicit output summarizer.
 */
export function createMastraMemoryHooks(service: MemoryToolService, options?: AdapterOptions) {
	const contracts = createToolContracts(service, options);
	const tag = "memolite-untrusted-reference";
	const processor = {
		id: "memolite-recall",
		name: "MemoLite local recall",
		async processInput<M extends TaggedMessageList>({
			messages,
			messageList,
		}: {
			messages: readonly unknown[];
			messageList: M;
		}): Promise<M> {
			const reference = await recallReference(service, messages, options);
			messageList.clearSystemMessages(tag);
			if (reference) messageList.addSystem(reference, tag);
			return messageList;
		},
	};
	return {
		processor,
		...(contracts.store ? { persistDecision: contracts.store.execute } : {}),
	};
}
