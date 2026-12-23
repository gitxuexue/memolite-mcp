import { it, expect } from "vitest";
import { conflictSuggestion, hasNumericDifference } from "../../src/plugins/contradiction-guard.js";
import { MemoryService, openDatabase, Repository, createEmbedder } from "../../src/index.js";
it("detects number and polarity differences without auto-linking or merging", async () => {
	const db = openDatabase(":memory:");
	const s = new MemoryService(
		new Repository(db),
		createEmbedder({ provider: "disabled" }),
		":memory:",
	);
	try {
		const first = await s.store({
			content: "数据库缓存上限为 10 个连接",
			category: "architecture",
			importance: 5,
		});
		const second = await s.store({
			content: "数据库缓存上限为 20 个连接",
			category: "architecture",
			importance: 5,
		});
		expect(first.id).not.toBe(second.id);
		expect(hasNumericDifference(first.memory.content, second.memory.content)).toBe(true);
		expect(conflictSuggestion(second.memory.content, first.memory, 0.99)?.target_id).toBe(first.id);
		expect("suggested_links" in second && second.suggested_links).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ target_id: first.id, relation: "supersedes" }),
			]),
		);
		expect(s.graph().edges).toHaveLength(0);
		const positive = await s.store({
			content: "允许在本地缓存中保留用户请求记录。",
			category: "convention",
		});
		const negative = await s.store({
			content: "不允许在本地缓存中保留用户请求记录。",
			category: "convention",
		});
		expect(positive.id).not.toBe(negative.id);
		expect(conflictSuggestion(negative.memory.content, positive.memory, 0.99)?.relation).toBe(
			"contradicts",
		);
	} finally {
		await s.embedder.close();
		db.close();
	}
});
