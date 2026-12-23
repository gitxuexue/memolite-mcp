import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openDatabase } from "../../src/db/client.js";
import { Repository } from "../../src/db/repository.js";
import { MemoryService } from "../../src/engine/memory-service.js";
import type { Embedder } from "../../src/engine/embedder.js";
let db: ReturnType<typeof openDatabase>;
let r: Repository;
let s: MemoryService;
const off: Embedder = {
	model: "none",
	status: "disabled",
	embed: async () => null,
	close: async () => {},
};
beforeEach(() => {
	db = openDatabase(":memory:");
	r = new Repository(db);
	s = new MemoryService(r, off, ":memory:");
});
afterEach(() => db.close());
describe("SQLite memory invariants", () => {
	it("CRUD/FTS triggers and search touch", async () => {
		const a = await s.store({
			content: "Use sqlite transactions for changes",
			category: "architecture",
		});
		expect(a.action).toBe("created");
		const found = await s.search({ query: "sqlite" });
		expect(found.results[0]?.id).toBe(a.id);
		expect(r.get(a.id)?.access_count).toBe(1);
		await s.update({ id: a.id, content: "Use atomic writes" });
		expect((await s.search({ query: "sqlite" })).results).toHaveLength(0);
		expect((await s.search({ query: "atomic" })).results[0]?.id).toBe(a.id);
		expect(r.history(a.id)).toHaveLength(1);
		expect(r.delete(a.id)).toBe(true);
		expect((await s.search({ query: "atomic" })).results).toHaveLength(0);
		expect(r.history(a.id)).toEqual([]);
	});
	it("exact duplicates merge metadata but isolate categories and scopes", async () => {
		const a = await s.store({ content: "Same fact", tags: ["a"] });
		const b = await s.store({ content: " Same fact ", importance: 5, tags: ["b"] });
		expect(b.action).toBe("deduplicated");
		expect(a.id).toBe(b.id);
		expect(r.get(a.id)?.importance).toBe(5);
		expect(r.get(a.id)?.tags).toEqual(["a", "b"]);
		const c = await s.store({ content: "Same fact", scope: "global" });
		expect(c.id).not.toBe(a.id);
		expect(
			(await s.search({ query: "Same", scope: "project", touch: false })).results,
		).toHaveLength(1);
		expect(r.get(a.id)?.access_count).toBe(0);
	});
	it("Chinese and code punctuation searches work", async () => {
		const a = await s.store({ content: "数据库连接使用事务和 WAL 模式" });
		const b = await s.store({ content: "C++ memory uses std::vector and foo.bar()" });
		expect((await s.search({ query: "数据库" })).results[0]?.id).toBe(a.id);
		expect((await s.search({ query: "foo.bar()" })).results[0]?.id).toBe(b.id);
		await expect(s.search({ query: '" OR * NEAR()' })).resolves.toBeDefined();
	});
	it("revision guard and validation", async () => {
		const a = await s.store({ content: "a useful fact" });
		await s.update({ id: a.id, importance: 4, expected_revision: 1 });
		await expect(
			s.update({ id: a.id, content: "bad overwrite", expected_revision: 1 }),
		).rejects.toThrow("Revision conflict");
		await expect(s.store({ content: " " })).rejects.toThrow();
		await expect(s.update({ id: a.id })).rejects.toThrow();
		expect(r.get(a.id)?.content).toBe("a useful fact");
		expect(s.stats().total).toBe(1);
	});
	it("semantic merges conservatively, preserves previous revision and isolates scope", async () => {
		const e: Embedder = {
			model: "test-model",
			status: "ready",
			embed: async () => Float32Array.of(1, 0),
			close: async () => {},
		};
		const svc = new MemoryService(r, e, ":memory:");
		const a = await svc.store({ content: "Use atomic database writes with transactions" });
		const b = await svc.store({ content: "Use atomic database writes with transactions always" });
		expect(b.action).toBe("merged");
		expect(b.id).toBe(a.id);
		expect(r.history(a.id)).toHaveLength(1);
		const c = await svc.store({ content: "Do not use atomic database writes with transactions" });
		expect(c.action).toBe("created");
		expect((await svc.search({ query: "database writes" })).mode).toBe("hybrid");
	});
	it("specific code identifiers survive many broad lexical candidates", async () => {
		for (let i = 0; i < 40; i++) await s.store({ content: "module_" + i + " architecture" });
		const a = await s.store({ content: "module_target architecture" });
		expect((await s.search({ query: "module_target", limit: 1 })).results[0]?.id).toBe(a.id);
	});
	it("numeric changes do not merge automatically", async () => {
		const e: Embedder = {
			model: "test-model",
			status: "ready",
			embed: async () => Float32Array.of(1, 0),
			close: async () => {},
		};
		const svc = new MemoryService(r, e, ":memory:");
		const a = await svc.store({ content: "Use database cache size 10 for production" });
		const b = await svc.store({ content: "Use database cache size 20 for production" });
		expect(b.action).toBe("created");
		expect(b.id).not.toBe(a.id);
	});
	it("backfill refuses stale revision", async () => {
		const a = await s.store({ content: "original" });
		await s.update({ id: a.id, content: "replacement" });
		expect(r.setEmbedding(a.id, 1, Float32Array.of(1, 0), "test")).toBe(false);
		expect(r.setEmbedding(a.id, 2, Float32Array.of(1, 0), "test")).toBe(true);
		expect(s.stats().embedded).toBe(1);
	});
});
