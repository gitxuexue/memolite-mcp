import { it, expect } from "vitest";
import { safeMatch, tokens, overlap } from "../../src/utils/fts-sanitize.js";
import { rankMemories } from "../../src/engine/ranking.js";
import type { Memory } from "../../src/types.js";
it("sanitizes syntactically dangerous code queries", () => {
	for (const q of [
		"C++",
		"foo.bar()",
		'"quoted"',
		"SELECT *",
		'NEAR("foo")',
		"数据库连接",
		'" OR * --',
	])
		expect(safeMatch(q)).not.toBeNull();
	expect(safeMatch("***")).toBeNull();
	expect(safeMatch('foo"bar')).toBe('"foo" OR "bar"');
	expect(tokens("数据库连接")).toContain("数据库");
});
it("ranks common keyword and semantic candidates higher", () => {
	const now = Date.now();
	const memory = (id: string, importance = 3, origin?: "project" | "global"): Memory => ({
		id,
		content: id,
		category: "general",
		scope: origin ?? "project",
		tags: [],
		importance,
		created_at: now,
		updated_at: now,
		last_accessed_at: now,
		access_count: 0,
		revision: 1,
		origin,
	});
	const records = new Map([
		["a", memory("a")],
		["b", memory("b")],
		["c", memory("c")],
	]);
	const ranks = rankMemories(
		["a", "b"],
		[
			{ id: "b", similarity: 0.9 },
			{ id: "c", similarity: 0.8 },
		],
		[],
		records,
		now,
	);
	expect(ranks[0]?.id).toBe("b");
	expect(ranks[0]?.score).toBeCloseTo(0.5 / 0.9 / 62 + 0.4 / 0.9 / 61);
	const local = new Map([
		["a", memory("a", 3, "project")],
		["b", memory("b", 3, "global")],
	]);
	expect(rankMemories(["b", "a"], [], [], local, now)[0]?.id).toBe("a");
	expect(overlap("cache one", "cache two")).toBeCloseTo(1 / 3);
});
