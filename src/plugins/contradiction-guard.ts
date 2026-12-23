import type { Memory } from "../types.js";
import { overlap } from "../utils/fts-sanitize.js";
const numeric = (text: string) =>
	Array.from(text.matchAll(/(?<!\p{L})[+-]?\d+(?:\.\d+)?(?:%|ms|s|GB|MB|KB)?/gu), (m) => m[0]).join(
		"|",
	);
const polarity = (text: string) =>
	/\b(no|not|never|mustn't|don't|cannot|avoid|disable|without)\b|不允许|不可以|不准|不可|不应|不要|禁止|不得|不能|无需|未能|禁用/u.test(
		text.toLowerCase(),
	);
export function conflictSuggestion(content: string, previous: Memory, similarity: number) {
	if (similarity < 0.8 || overlap(content, previous.content) < 0.55) return null;
	const opposite = polarity(content) !== polarity(previous.content);
	const numbers =
		numeric(content) !== numeric(previous.content) &&
		(numeric(content) !== "" || numeric(previous.content) !== "");
	if (!opposite && !numbers) return null;
	return {
		target_id: previous.id,
		relation: opposite ? ("contradicts" as const) : ("supersedes" as const),
		reason: opposite ? "negation_diff" : "numeric_diff",
		similarity,
		requires_confirmation: true,
	};
}
export const hasNumericDifference = (left: string, right: string) =>
	numeric(left) !== numeric(right);
export const hasPolarityDifference = (left: string, right: string) =>
	polarity(left) !== polarity(right);
