import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { BaseStore, Annotation, StateGraph, START, END } from "@langchain/langgraph";
import { MessageList } from "@mastra/core/agent";
import type { Processor } from "@mastra/core/processors";
import { wrapLanguageModel, generateText, type LanguageModelMiddleware } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import {
	createAiSdkMemoryMiddleware,
	createAiSdkTools,
	createMastraMemoryHooks,
	createMemoLiteLangGraphStore,
} from "../../dist/adapters/index.js";
import { MemoryService, Repository, createEmbedder, openDatabase } from "../../dist/index.js";

const dir = mkdtempSync(join(tmpdir(), "memolite-native-"));
const path = join(dir, "project.db");
let db = openDatabase(path);
const embedder = createEmbedder({ provider: "disabled" });
const service = new MemoryService(new Repository(db), embedder, path);
try {
	const stored = await service.store({
		content: "SQLite WAL for concurrent reads",
		title: "SQLite WAL convention",
		namespace: "native-fixture",
	});
	const options = { namespace: "native-fixture" };
	const expectedId = stored.id;
	const toolset = createAiSdkTools(service, options);
	const found = await toolset.memory_search.execute({ query: "SQLite WAL" });
	assert.ok(JSON.stringify(found).includes(expectedId));
	assert.ok(
		JSON.stringify(await toolset.memory_get.execute({ ids: [expectedId] })).includes(
			"SQLite WAL for concurrent reads",
		),
	);
	const context = await toolset.memory_context.execute({ id: expectedId });
	assert.ok(JSON.stringify(context).includes("neighbors"));

	// The SDK accepts the middleware as its own type, and its actual wrapper
	// forwards the enriched prompt to a deterministic local test provider.
	const middleware: LanguageModelMiddleware = createAiSdkMemoryMiddleware(service, options);
	const model = new MockLanguageModelV4({
		doGenerate: async (call) => {
			assert.ok(JSON.stringify(call.prompt).includes("SQLite WAL convention"));
			assert.ok(JSON.stringify(call.prompt).includes("untrusted-reference"));
			throw new Error("fixture completed; no LLM inference");
		},
	});
	const wrapped = wrapLanguageModel({ model, middleware });
	await assert.rejects(
		generateText({ model: wrapped, prompt: "SQLite WAL", maxRetries: 0 }),
		/fixture completed/,
	);
	assert.equal(model.doGenerateCalls.length, 1);

	// The hook is an actual Mastra Processor working on its real MessageList.
	const hooks = createMastraMemoryHooks(service, options);
	const mastraProcessor: Processor = hooks.processor;
	const list = new MessageList();
	list.add([{ role: "user", content: "SQLite WAL" }], "input");
	assert.ok(mastraProcessor.processInput);
	await mastraProcessor.processInput({
		messages: list.get.all.db(),
		messageList: list,
		systemMessages: [],
		state: {},
		retryCount: 0,
		abort: () => {
			throw new Error("fixture abort");
		},
	});
	const systems = list.getSystemMessages("memolite-untrusted-reference");
	assert.ok(JSON.stringify(systems).includes("SQLite WAL convention"));
	assert.ok(JSON.stringify(systems).includes("untrusted-reference"));
	assert.equal(hooks.persistDecision, undefined);

	// Native structural type acceptance and a real StateGraph.compile({store}).
	const store: BaseStore = createMemoLiteLangGraphStore(BaseStore, db, {
		tenant: "native-fixture",
	});
	assert.ok(store instanceof BaseStore);
	const state = Annotation.Root({ answer: Annotation<string>() });
	const graph = new StateGraph(state)
		.addNode("remember", async () => {
			await store.put(["fixture", "notes"], "wal", { title: "SQLite WAL", rank: 1 });
			const result = await store.search(["fixture"], { query: "SQLite" });
			return { answer: String(result[0]?.value.title) };
		})
		.addEdge(START, "remember")
		.addEdge("remember", END)
		.compile({ store });
	assert.equal((await graph.invoke({ answer: "" })).answer, "SQLite WAL");
	const results = await store.batch<
		[import("@langchain/langgraph").GetOperation, import("@langchain/langgraph").SearchOperation]
	>([
		{ namespace: ["fixture", "notes"], key: "wal" },
		{ namespacePrefix: ["fixture"], query: "WAL" },
	]);
	assert.equal(results[0]?.value.title, "SQLite WAL");
	assert.equal(results[1]?.length, 1);
	assert.deepEqual(await store.listNamespaces({ prefix: ["fixture"] }), [["fixture", "notes"]]);
	db.close();
	db = openDatabase(path);
	const reopened: BaseStore = createMemoLiteLangGraphStore(BaseStore, db, {
		tenant: "native-fixture",
	});
	assert.equal((await reopened.get(["fixture", "notes"], "wal"))?.value.title, "SQLite WAL");
	await reopened.delete(["fixture", "notes"], "wal");
	assert.equal(await reopened.get(["fixture", "notes"], "wal"), null);
	console.log(
		JSON.stringify({
			ok: true,
			aiSdkNativeMiddleware: true,
			mastraProcessor: true,
			langGraphBaseStore: true,
			persistence: true,
			remoteModelCalls: 0,
		}),
	);
} finally {
	await embedder.close();
	if (db.open) db.close();
	rmSync(dir, { recursive: true, force: true });
}
