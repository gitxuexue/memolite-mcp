import assert from "node:assert/strict";
import { AIMessage } from "@langchain/core/messages";
import { tool as langchainTool } from "@langchain/core/tools";
import { ToolNode } from "@langchain/langgraph/prebuilt";
import { createTool } from "@mastra/core/tools";
import { tool } from "ai";
import { MemoryService, Repository, createEmbedder, openDatabase } from "../../dist/index.js";
import {
	createAiSdkTools,
	createLangGraphTools,
	createMastraTools,
} from "../../dist/adapters/index.js";

const db = openDatabase(":memory:");
const embedder = createEmbedder({ provider: "disabled" });
const service = new MemoryService(new Repository(db), embedder, ":memory:");
const options = { namespace: "fixture-project", allowWrite: true };

try {
	const ai = createAiSdkTools(service, options);
	assert.ok(ai.memory_store);
	const storeTool = tool(ai.memory_store);
	assert.ok(storeTool.execute);
	const created = await storeTool.execute(
		{
			content: "SQLite WAL allows parallel readers during transactions.",
			title: "SQLite WAL convention",
			category: "architecture",
			tags: ["sqlite"],
			importance: 5,
		},
		{ toolCallId: "fixture-store", messages: [], context: {} },
	);
	assert.ok(JSON.stringify(created).includes("SQLite WAL convention"));

	const toolNode = new ToolNode(createLangGraphTools(service, langchainTool, options));
	const langGraphResult = await toolNode.invoke({
		messages: [
			new AIMessage({
				content: "",
				tool_calls: [
					{ name: "memory_search", id: "fixture-recall", args: { query: "SQLite WAL" } },
				],
			}),
		],
	});
	assert.ok(JSON.stringify(langGraphResult).includes("SQLite WAL convention"));

	const mastra = createMastraTools(service, createTool, options);
	assert.ok(mastra.memory_search.execute);
	assert.ok(
		JSON.stringify(await mastra.memory_search.execute({ query: "SQLite WAL" })).includes(
			"SQLite WAL convention",
		),
	);

	const isolated = createAiSdkTools(service, { namespace: "other-project" });
	assert.equal(isolated.memory_store, undefined);
	const isolationResult = (await isolated.memory_search.execute({ query: "SQLite WAL" })) as {
		results: unknown[];
	};
	assert.deepEqual(isolationResult.results, []);
	assert.equal(service.stats().total, 1);

	console.log(
		JSON.stringify({ ok: true, realMemoryRecords: 1, namespaceIsolation: true, modelCalls: 0 }),
	);
} finally {
	await embedder.close();
	db.close();
}
