export interface Ranked {
	id: string;
	importance: number;
	keyword_rank: number | null;
	semantic_rank: number | null;
	similarity: number | null;
	score: number;
}
export function fuse(
	lex: string[],
	sem: Array<{ id: string; similarity: number }>,
	importance: (id: string) => number,
): Ranked[] {
	const candidates = new Map<string, Ranked>();
	const get = (id: string) => {
		if (!candidates.has(id))
			candidates.set(id, {
				id,
				importance: importance(id),
				keyword_rank: null,
				semantic_rank: null,
				similarity: null,
				score: 0,
			});
		return candidates.get(id)!;
	};
	const wl = sem.length ? 0.5 : 1,
		ws = lex.length ? 0.5 : 1;
	lex.forEach((id, i) => {
		const r = get(id);
		if (r.keyword_rank === null) {
			r.keyword_rank = i + 1;
			r.score += wl / (61 + i);
		}
	});
	sem.forEach(({ id, similarity }, i) => {
		const r = get(id);
		if (r.semantic_rank === null) {
			r.semantic_rank = i + 1;
			r.similarity = similarity;
			r.score += ws / (61 + i);
		}
	});
	return [...candidates.values()]
		.map((r) => ({ ...r, score: r.score * (1 + 0.05 * (r.importance - 3)) }))
		.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}
