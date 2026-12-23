import { createHash } from "node:crypto";

const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;
const STOP_WORDS = new Set([
	"a",
	"an",
	"and",
	"are",
	"at",
	"be",
	"by",
	"for",
	"from",
	"in",
	"is",
	"it",
	"of",
	"on",
	"or",
	"the",
	"to",
	"with",
	"的",
	"了",
	"和",
	"与",
	"是",
	"在",
	"及",
	"或",
]);

const words = (text: string): string[] =>
	Array.from(text.normalize("NFKC").matchAll(/[\p{L}\p{N}_]+/gu), (match) => match[0]);

function unique(items: string[]): string[] {
	return [...new Set(items.map((item) => item.toLowerCase()))];
}

/** General word and CJK n-gram tokenizer; punctuation never becomes an FTS operator. */
export function tokens(text: string): string[] {
	const normalized = text.normalize("NFKC");
	const pieces = words(normalized);
	for (const match of normalized.matchAll(CJK)) {
		const characters = Array.from(match[0]);
		for (let index = 0; index < characters.length; index++) {
			if (index + 1 < characters.length) pieces.push(characters.slice(index, index + 2).join(""));
			if (index + 2 < characters.length) pieces.push(characters.slice(index, index + 3).join(""));
		}
	}
	for (const part of segmenter.segment(normalized)) {
		if (part.isWordLike) pieces.push(...words(part.segment));
	}
	return unique(pieces);
}

/**
 * Encode code identifiers into an ASCII word so FTS5's unicode61 tokenizer does not
 * erase punctuation distinctions (e.g. C++ vs C, foo.bar() vs foo bar).
 */
export function codeTokens(text: string): string[] {
	const identifiers = text
		.normalize("NFKC")
		.matchAll(/[\p{L}\p{N}_$]+(?:(?:::|[./:-])[\p{L}\p{N}_$]+)*(?:\+\+|#|\(\))?/gu);
	const values: string[] = [];
	for (const match of identifiers) {
		const identifier = match[0];
		if (/[_.:/+()#$-]/u.test(identifier)) {
			values.push("memocode" + createHash("sha256").update(identifier.toLowerCase()).digest("hex"));
		}
	}
	return unique(values);
}

export function lexicalText(content: string): string {
	return [content.normalize("NFKC"), ...tokens(content), ...codeTokens(content)].join(" ");
}

const quote = (term: string) => '"' + term.replaceAll('"', '""') + '"';

/** Legacy, deliberately broad query constructor for API compatibility. */
export function safeMatch(query: string): string | null {
	const terms = tokens(query)
		.filter((term) => term.length <= 128)
		.slice(0, 32);
	return terms.length ? terms.map(quote).join(" OR ") : null;
}

/** Build two query tiers. Long CJK runs use trigrams as meaningful intersections. */
export function queryTiers(query: string): {
	precise: string | null;
	broad: string | null;
	exactCode: boolean;
} {
	const normalized = query.normalize("NFKC").toLowerCase();
	const codes = codeTokens(normalized);
	const core: string[] = [];
	for (const part of segmenter.segment(normalized)) {
		if (!part.isWordLike) continue;
		for (const word of words(part.segment)) {
			const chars = Array.from(word);
			if (word.match(CJK) && chars.length > 3) {
				for (let i = 0; i + 2 < chars.length; i += 2) core.push(chars.slice(i, i + 3).join(""));
				if (chars.length % 2 === 0) core.push(chars.slice(-3).join(""));
			} else {
				core.push(word);
			}
		}
	}
	const meaningful = unique(core)
		.filter((term) => !STOP_WORDS.has(term) && term.length <= 128)
		.slice(0, 24);
	const broadTerms = unique([...codes, ...tokens(normalized)])
		.filter((term) => !STOP_WORDS.has(term) && term.length <= 128)
		.slice(0, 32);
	const exactPhrase = words(normalized).join(" ").trim();
	const preciseTerms = [
		...(codes.length ? [codes.map(quote).join(" AND ")] : []),
		...(exactPhrase && exactPhrase.length <= 128 ? [quote(exactPhrase)] : []),
		...(meaningful.length ? [meaningful.map(quote).join(" AND ")] : []),
	];
	const broad = broadTerms.length ? broadTerms.map(quote).join(" OR ") : safeMatch(query);
	const exactCode = codes.length === 1 && /^\S+$/u.test(normalized.trim());
	return {
		precise: exactCode
			? quote(codes[0]!)
			: preciseTerms.length
				? [...new Set(preciseTerms)].map((part) => "(" + part + ")").join(" OR ")
				: broad,
		broad,
		exactCode,
	};
}

export function overlap(a: string, b: string): number {
	const aTokens = new Set(tokens(a));
	const bTokens = new Set(tokens(b));
	if (!aTokens.size || !bTokens.size) return 0;
	let common = 0;
	for (const token of aTokens) if (bTokens.has(token)) common++;
	return common / (aTokens.size + bTokens.size - common);
}
