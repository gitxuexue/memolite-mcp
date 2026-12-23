import { it, expect } from "vitest";
import { safeMatch, tokens, overlap } from "../../src/utils/fts-sanitize.js";
import { fuse } from "../../src/engine/search.js";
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
	const x = fuse(
		["a", "b"],
		[
			{ id: "b", similarity: 0.9 },
			{ id: "c", similarity: 0.8 },
		],
		() => 3,
	);
	expect(x[0]!.id).toBe("b");
	expect(x[0]!.score).toBeCloseTo(0.5 / 62 + 0.5 / 61);
	expect(fuse(["a"], [], () => 3)[0]!.score).toBeCloseTo(1 / 61);
	expect(fuse([], [{ id: "a", similarity: 1 }], () => 5)[0]!.score).toBeCloseTo(1.1 / 61);
	expect(overlap("cache one", "cache two")).toBeCloseTo(1 / 3);
});
