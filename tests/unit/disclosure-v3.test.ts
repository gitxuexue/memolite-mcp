import { it, expect } from "vitest";
import {
	budgeted,
	estimatedTokens,
	budgetUnits,
	semanticPrefix,
	maxBytesForTokens,
} from "../../src/engine/disclosure.js";
it("1000 estimated tokens permits approximately 4000 English UTF8 bytes, not 1000 bytes", () => {
	const text = "a".repeat(3960);
	const result = budgeted([text], 1000);
	expect(result.items).toEqual([text]);
	expect(result.estimated_tokens).toBeGreaterThan(980);
	expect(result.estimated_tokens).toBeLessThanOrEqual(1000);
	expect(result.budget_units).toBeGreaterThan(3900);
	expect(result.budget_units).toBeLessThanOrEqual(result.max_bytes);
});
it("mixed text budget counts punctuation, separators, CJK and bytes independently", () => {
	const items = Array.from({ length: 100 }, (_, i) => ({ i, t: "缓存上限 / 😀 " + '"quote"' }));
	const result = budgeted(items, 1000, 1500);
	expect(result.truncated).toBe(true);
	expect(result.estimated_tokens).toBe(estimatedTokens(result.items));
	expect(result.budget_units).toBe(budgetUnits(result.items));
	expect(result.budget_units).toBeLessThanOrEqual(1500);
	expect(maxBytesForTokens(1e6)).toBe(256 * 1024);
});
it("keeps emoji intact and prefers nearby Chinese sentence boundary", () => {
	expect(semanticPrefix("缓存策略。下一句内容很长", "缓存策略。下一".length)).toBe("缓存策略。");
	expect(semanticPrefix("😀😀😀", 2)).toBe("😀😀");
});
