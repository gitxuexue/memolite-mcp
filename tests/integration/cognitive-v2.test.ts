import { it, expect, describe, beforeEach, afterEach } from "vitest";
import { openDatabase, Repository, MemoryService } from "../../src/index.js";
import type { Embedder } from "../../src/engine/embedder.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const off: Embedder = {
	model: "none",
	status: "disabled",
	embed: async () => null,
	close: async () => {},
};
let db: ReturnType<typeof openDatabase>;
let svc: MemoryService;
beforeEach(() => {
	db = openDatabase(":memory:");
	svc = new MemoryService(new Repository(db), off, ":memory:");
});
afterEach(() => db.close());
describe("v2 cognitive memory contracts", () => {
	it("secret redaction happens before indexing including metadata, title and revisions", async () => {
		const a = await svc.store({
			content: "Use database cache <private>confidential</private>",
			title: "Bearer fakeSecret1234567890",
			tags: ["cache"],
			importance: 5,
		});
		const serial = JSON.stringify(svc.export());
		expect(serial).not.toContain("confidential");
		expect(serial).not.toContain("fakeSecret1234567890");
		expect(a.warnings.length).toBeGreaterThan(0);
		expect((await svc.search({ query: "confidential" })).results).toHaveLength(0);
	});
	it("graph supersession and namespace boundaries", async () => {
		const older = await svc.store({
			content: "cache policy original",
			namespace: "alpha",
			importance: 4,
		});
		const replacement = await svc.store({
			content: "cache policy replacement",
			namespace: "alpha",
			importance: 5,
		});
		const outside = await svc.store({
			content: "cache policy unrelated namespace",
			namespace: "beta",
		});
		svc.link({ from_id: replacement.id, to_id: older.id, relation: "supersedes" });
		const result = await svc.search({
			query: "cache policy",
			namespace: "alpha",
			detail: "standard",
		});
		expect(result.results[0]?.id).toBe(replacement.id);
		expect(result.results.some((r) => r.id === older.id || r.id === outside.id)).toBe(false);
		expect(svc.context({ id: replacement.id }).neighbors.map((n) => n.id)).toContain(older.id);
	});
	it("compact disclosure saves >=60% on a representative long-record corpus; get enforces budget", async () => {
		for (let i = 0; i < 5; i++)
			await svc.store({
				content:
					`database policy case ${i} ` +
					"Different detailed operational explanation for architecture. ".repeat(34),
				title: `Database decision ${i}`,
				importance: 4,
			});
		const compact = await svc.search({
			query: "database policy",
			detail: "compact",
			limit: 5,
			max_tokens: 20000,
			touch: false,
		});
		const full = await svc.search({
			query: "database policy",
			detail: "full",
			limit: 5,
			max_tokens: 20000,
			touch: false,
		});
		expect(compact.results).toHaveLength(5);
		expect(full.results).toHaveLength(5);
		expect(compact.token_budget.estimated_tokens).toBeLessThan(
			full.token_budget.estimated_tokens * 0.4,
		);
		const detail = svc.get({ ids: [full.results[0]!.id], max_tokens: 200 });
		expect(detail.token_budget.estimated_tokens).toBeLessThanOrEqual(200);
		expect(detail.token_budget.budget_units).toBeLessThanOrEqual(detail.token_budget.max_bytes);
		expect(detail.token_budget.truncated).toBe(true);
	});
	it("Markdown sync roundtrips explicit project IDs and graph, is idempotent", async () => {
		const path = await mkdtemp(join(tmpdir(), "memolite-sync-"));
		const other = openDatabase(":memory:");
		try {
			const one = await svc.store({ content: "A database decision", importance: 5 });
			const two = await svc.store({ content: "B database decision", importance: 4 });
			svc.link({ from_id: one.id, to_id: two.id, relation: "relates_to" });
			await svc.syncExport(path, 1);
			const target = new MemoryService(new Repository(other), off, ":memory:");
			expect((await target.syncImport(path, true)).created).toBe(2);
			expect(target.graph().edges).toHaveLength(1);
			expect((await target.syncImport(path, true)).created).toBe(0);
			expect(target.detail(one.id).memory?.content).toBe(one.memory.content);
		} finally {
			other.close();
			await rm(path, { recursive: true, force: true });
		}
	});
});
