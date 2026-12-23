import assert from "node:assert/strict";
import { AIMessage } from "@langchain/core/messages";
import { tool as langchainTool } from "@langchain/core/tools";
import { ToolNode } from "@langchain/langgraph/prebuilt";
import { createTool } from "@mastra/core/tools";
import { type ToolSet, tool } from "ai";
import {
	createAiSdkTools,
	createLangGraphTools,
	createMastraTools,
} from "../../dist/adapters/index.js";

// Synthetic deterministic service for verifying the optional framework's actual
// tool wrappers. No model, network call, or private project data is used.
const id = "11111111-1111-4111-8111-111111111111";
const fixture = {
	id,
	title: "SQLite WAL",
	content: "SQLite WAL concurrency",
	namespace: "default",
	scope: "project",
	revision: 1,
};
const service = {
	detail: () => ({ memory: fixture }),
	get: () => ({ items: [fixture] }),
	context: () => ({ neighbors: [], timeline: [], edges: [] }),
	update: (input: unknown) => input,
	link: (input: unknown) => input,
	async search(input: unknown) {
		return { results: [{ title: "SQLite WAL", id }], input };
	},
	async store(input: unknown) {
		return { id, input };
	},
};

const aiDefinitions = createAiSdkTools(service, { allowWrite: true });
const aiTools = {
	memory_search: tool(aiDefinitions.memory_search),
	...(aiDefinitions.memory_store ? { memory_store: tool(aiDefinitions.memory_store) } : {}),
} satisfies ToolSet;
assert.ok(aiTools.memory_search.execute);
const aiResult = (await aiTools.memory_search.execute(
	{ query: "SQLite", limit: 5 },
	{ toolCallId: "fixture-ai", messages: [], context: {} },
)) as { results: { title: string }[] };
assert.equal(aiResult.results[0]?.title, "SQLite WAL");
assert.ok(aiTools.memory_search);

const langgraphTools = createLangGraphTools(service, langchainTool, {
	allowWrite: true,
});
const node = new ToolNode(langgraphTools);
const graphResult = await node.invoke({
	messages: [
		new AIMessage({
			content: "",
			tool_calls: [
				{
					id: "fixture-call",
					name: "memory_search",
					args: { query: "SQLite" },
				},
			],
		}),
	],
});
assert.ok(JSON.stringify(graphResult).includes("SQLite WAL"));

const mastraTools = createMastraTools(service, createTool, {
	allowWrite: true,
});
assert.ok(mastraTools.memory_search.execute);
const mastraResult = await mastraTools.memory_search.execute({
	query: "SQLite",
});
assert.ok(JSON.stringify(mastraResult).includes("SQLite WAL"));
assert.ok(mastraTools.memory_store);

console.log(
	JSON.stringify({
		ok: true,
		adapters: ["ai-sdk", "langgraph/tool-node", "mastra/create-tool"],
		modelCalls: 0,
	}),
);
