import type { Memory } from "../types.js";

/** Reciprocal rank fusion with bounded time and confidence multipliers. */
export function rankMemories(
	keyword: string[],
	semantic: { id: string; similarity: number }[],
	graph: { id: string; depth: number }[],
	records: Map<string, Memory>,
	now = Date.now(),
) {
	const maps = [
		new Map(keyword.map((id, i) => [id, i + 1])),
		new Map(semantic.map((hit, i) => [hit.id, i + 1])),
		new Map(graph.map((hit, i) => [hit.id, i + 1])),
	];
	const rawWeights = [0.5, 0.4, 0.1];
	const active = maps.reduce((sum, map, i) => sum + (map.size ? rawWeights[i]! : 0), 0);
	const weights = rawWeights.map((w, i) => (maps[i]!.size && active ? w / active : 0));
	const similarity = new Map(semantic.map((hit) => [hit.id, hit.similarity]));
	return [...records.values()]
		.map((memory) => {
			const ranks = maps.map((map) => map.get(memory.id) ?? null);
			const [keyword_rank, semantic_rank, graph_rank] = ranks as [
				number | null,
				number | null,
				number | null,
			];
			const [keyword_score, vector_score, graph_boost] = ranks.map((rank, i) =>
				rank === null ? 0 : weights[i]! / (60 + rank),
			) as [number, number, number];
			const halfLifeDays = 90 * (1 + memory.importance / 2 + Math.log1p(memory.access_count) / 3);
			const days = Math.max(0, now - memory.updated_at) / 86400000;
			const decay_factor = 0.65 + 0.35 * 2 ** (-days / halfLifeDays);
			const importance_factor = 1 + 0.08 * (memory.importance - 3);
			const confidence = memory.confidence ?? 1;
			const project_factor = memory.origin === "project" ? 1.08 : 1;
			const score =
				(keyword_score + vector_score + graph_boost) *
				decay_factor *
				importance_factor *
				confidence *
				project_factor;
			return {
				...memory,
				score,
				match: { keyword_rank, semantic_rank, similarity: similarity.get(memory.id) ?? null },
				score_breakdown: {
					keyword_rank,
					semantic_rank,
					graph_rank,
					semantic_similarity: similarity.get(memory.id) ?? null,
					keyword_score,
					vector_score,
					graph_boost,
					decay_factor,
					importance_factor,
					confidence,
					project_factor,
					weights: { keyword: weights[0], vector: weights[1], graph: weights[2] },
				},
			};
		})
		.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}
