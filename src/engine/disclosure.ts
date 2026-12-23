/**
 * Conservative portable budget estimate in UTF-8 bytes, rather than claiming exact
 * provider-specific token counts. Each Unicode character may cost multiple tokens.
 * Bounding serialized bytes also prevents unbounded response objects.
 */
export function budgetUnits(value: unknown): number {
	return Buffer.byteLength(JSON.stringify(value), "utf8");
}
export function estimatedTokens(value: unknown): number {
	const text = JSON.stringify(value);
	return Math.ceil(
		(text.match(/[\u2e80-\u9fff\uf900-\ufaff]/g)?.length ?? 0) * 0.75 +
			Buffer.byteLength(text, "utf8") / 4,
	);
}
export function budgeted<T>(items: T[], maxTokens: number) {
	const accepted: T[] = [];
	for (const item of items) {
		if (budgetUnits([...accepted, item]) > maxTokens) break;
		accepted.push(item);
	}
	return {
		items: accepted,
		truncated: accepted.length < items.length,
		estimated_tokens: estimatedTokens(accepted),
		budget_units: budgetUnits(accepted),
		budget_limit: maxTokens,
	};
}
