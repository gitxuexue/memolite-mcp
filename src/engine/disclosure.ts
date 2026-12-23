/** Estimates, not provider-specific exact tokenization. Bytes are a separate hard guard. */
function serialized(value: unknown): string {
	return JSON.stringify(value) ?? "null";
}
function units(text: string) {
	const bytes = Buffer.byteLength(text, "utf8");
	const cjk = text.match(/[\u2e80-\u9fff\uf900-\ufaff]/g)?.length ?? 0;
	return { bytes, tokens: bytes / 4 + cjk * 0.75 };
}
export function budgetUnits(value: unknown): number {
	return units(serialized(value)).bytes;
}
export function estimatedTokens(value: unknown): number {
	return Math.ceil(units(serialized(value)).tokens);
}
export function estimatedTextTokens(text: string): number {
	return Math.ceil(units(text).tokens);
}
export function maxBytesForTokens(maxTokens: number): number {
	return Math.min(256 * 1024, maxTokens * 8);
}

/** Linear accumulation of each JSON item, including array separators and delimiters. */
export function budgeted<T>(
	items: T[],
	maxTokens: number,
	maxBytes = maxBytesForTokens(maxTokens),
) {
	const accepted: T[] = [];
	let totalBytes = 2;
	let totalTokenEstimate = 0.5;
	for (const item of items) {
		const { bytes, tokens } = units(serialized(item));
		const separator = accepted.length ? 1 : 0;
		if (
			Math.ceil(totalTokenEstimate + tokens + separator / 4) > maxTokens ||
			totalBytes + bytes + separator > maxBytes
		)
			break;
		accepted.push(item);
		totalBytes += bytes + separator;
		totalTokenEstimate += tokens + separator / 4;
	}
	return {
		items: accepted,
		truncated: accepted.length < items.length,
		estimated_tokens: Math.ceil(totalTokenEstimate),
		budget_units: totalBytes,
		budget_limit: maxTokens,
		max_bytes: maxBytes,
	};
}
export function fitsBudget(
	value: unknown,
	maxTokens: number,
	maxBytes = maxBytesForTokens(maxTokens),
) {
	return estimatedTokens(value) <= maxTokens && budgetUnits(value) <= maxBytes;
}
/** Prefer a nearby sentence/paragraph boundary without cutting surrogate pairs. */
export function semanticPrefix(text: string, limit: number): string {
	const points = Array.from(text);
	if (points.length <= limit) return text;
	const prefix = points.slice(0, limit).join("");
	const minimum = Math.floor(prefix.length * 0.65);
	const match = [...prefix.matchAll(/(?:\n+|[。！？；.!?;](?=\s|$)|[。！？；])/gu)].at(-1);
	const end = match ? match.index + match[0].length : 0;
	return end >= minimum ? prefix.slice(0, end).trimEnd() : prefix;
}
