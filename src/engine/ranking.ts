import type { Memory } from "../types.js";
import type { Relation } from "../ports/storage.js";
import { tokens } from "../utils/fts-sanitize.js";

export type GraphMode = "auto" | "off" | "always";

export interface SearchRankingOptions {
	query: string;
	minSemanticSimilarity: number;
	/** Search path only; standalone callers may retain v3 RRF behavior. */
	intent?: LexicalIntent;
}

type SemanticHit = { id: string; similarity: number };
type GraphHit = { id: string; depth: number; via?: Relation };

type NumberAnchor = { value: string; unit: string };
export interface LexicalIntent {
	code: string[];
	numbers: NumberAnchor[];
	excludedNumbers: NumberAnchor[];
	precision: boolean;
	wantsGraph: boolean;
}

/** Coding symbols with meaningful syntax, not every hyphenated English word. */
function codeAnchors(text: string): string[] {
	const matches = text
		.normalize("NFKC")
		.matchAll(/[A-Za-z_$][A-Za-z0-9_$]*(?:(?:::|[./])[A-Za-z0-9_$]+)*(?:\+\+|#|\(\))?/g);
	return [
		...new Set(
			[...matches]
				.map((match) => match[0])
				.filter(
					(word) =>
						/[_.:/+$#()]/.test(word) || /[a-z][A-Z]/.test(word) || /^[A-Z][A-Z0-9]{4,}$/.test(word),
				)
				.map((word) => word.toLowerCase()),
		),
	].slice(0, 16);
}

const units: Record<string, string> = {
	ms: "ms",
	millisecond: "ms",
	milliseconds: "ms",
	毫秒: "ms",
	s: "s",
	sec: "s",
	secs: "s",
	second: "s",
	seconds: "s",
	秒: "s",
	min: "min",
	mins: "min",
	minute: "min",
	minutes: "min",
	分钟: "min",
	h: "h",
	hr: "h",
	hrs: "h",
	hour: "h",
	hours: "h",
	小时: "h",
	day: "day",
	days: "day",
	天: "day",
	px: "px",
	"%": "%",
	kb: "kb",
	mb: "mb",
	gb: "gb",
	mib: "mib",
	gib: "gib",
};

function numberAnchors(text: string, classifyExcluded = false) {
	const normalized = text.normalize("NFKC").toLowerCase();
	const seen = new Set<string>();
	const numbers: NumberAnchor[] = [];
	const excludedNumbers: NumberAnchor[] = [];
	const pattern =
		/(?<![a-z0-9_.])([+-]?\d+(?:\.\d+)?)(?:\s*(milliseconds?|ms|seconds?|secs?|s|minutes?|mins?|hours?|hrs?|h|days?|mib|gib|kb|mb|gb|px|%|毫秒|秒|分钟|小时|天))?(?![a-z0-9_.])/gi;
	for (const match of normalized.matchAll(pattern)) {
		const value = match[1];
		if (!value || !Number.isFinite(Number(value))) continue;
		const rawUnit = match[2]?.toLowerCase() ?? "";
		const anchor = { value: String(Number(value)), unit: units[rawUnit] ?? rawUnit };
		const prefix = normalized.slice(Math.max(0, match.index - 28), match.index);
		const excluded =
			classifyExcluded &&
			/(?:\b(?:not|except|excluding|rather than|instead of)\s*|(?:而非|不是|不含|不为|非)\s*)$/u.test(
				prefix,
			);
		const key = `${(excluded ? "excluded:" : "required:") + anchor.value}:${anchor.unit}`;
		if (seen.has(key)) continue;
		seen.add(key);
		(excluded ? excludedNumbers : numbers).push(anchor);
		if (numbers.length + excludedNumbers.length >= 16) break;
	}
	return { numbers, excludedNumbers };
}

/** Text-only query analysis; no dataset IDs, relevance labels or provider inference. */
export function lexicalIntent(query: string): LexicalIntent {
	const code = codeAnchors(query);
	const { numbers, excludedNumbers } = numberAnchors(query, true);
	const wantsGraph =
		/\b(?:related|relationship|context|timeline|history|historical|why|explain|surrounding|safeguards|linked|dependencies|dependency|preceding|root cause|provenance|supporting)\b|上下文|相关|关系|图谱|时间线|历史|前因后果|为什么|原因|依据/u.test(
			query.toLowerCase(),
		);
	return {
		code,
		numbers,
		excludedNumbers,
		precision: code.length > 0 || numbers.length > 0,
		wantsGraph,
	};
}

function matchesNumber(anchor: NumberAnchor, candidate: NumberAnchor) {
	return anchor.value === candidate.value && (!anchor.unit || anchor.unit === candidate.unit);
}

function lexicalCoverage(intent: LexicalIntent, memory: Memory) {
	const text = [memory.title ?? "", memory.content, ...memory.tags].join(" ");
	const codes = new Set(codeAnchors(text));
	const { numbers } = numberAnchors(text);
	const codeCount = intent.code.filter((anchor) => codes.has(anchor)).length;
	const numberCount = intent.numbers.filter((anchor) =>
		numbers.some((candidate) => matchesNumber(anchor, candidate)),
	).length;
	const required = intent.code.length + intent.numbers.length;
	const onlyExcluded =
		numberCount === 0 &&
		intent.numbers.length > 0 &&
		intent.excludedNumbers.some((anchor) =>
			numbers.some((candidate) => matchesNumber(anchor, candidate)),
		);
	return { coverage: required ? (codeCount + numberCount) / required : 0, onlyExcluded };
}

const questionWords = new Set(
	"a an and are as at be by can could do does did for from had has have how if in is it its may might of on or should that the their them then they this to use was we were what when where which who why will with would you your 的 了 和 与 是 在 及 或 如何 什么 为何 怎么 是否 哪些 哪个".split(
		" ",
	),
);

/** Narrow, strongly matched natural-language queries also have lexical evidence.
 * Coverage is measured on query terms (not a corpus label or model score). */
function narrowCoverage(query: string, memory: Memory): number {
	const terms = tokens(query).filter((term) => term.length > 1 && !questionWords.has(term));
	if (terms.length < 3 || terms.length > 12) return 0;
	const values = new Set(tokens([memory.title ?? "", memory.content, ...memory.tags].join(" ")));
	return terms.filter((term) => values.has(term)).length / terms.length;
}

export const relationWeights: Record<Relation, number> = {
	fixed_by: 1,
	relates_to: 0.85,
	supersedes: 0.7,
	contradicts: 0.35,
};

function graphWeight(hit: GraphHit | undefined) {
	return {
		depth: hit?.depth,
		via: hit?.via,
		depthFactor: hit ? (hit.depth <= 1 ? 1 : 0.45 ** Math.max(1, hit.depth - 1)) : 0,
		relationFactor: hit ? (hit.via ? relationWeights[hit.via] : 1) : 0,
	};
}

/** Provider-sensitive confidence floor, normalized query override wins. */
export function semanticFloor(provider: string | undefined, model: string, override?: number) {
	if (override !== undefined) return override;
	const hash =
		provider?.toLowerCase().includes("hash") ||
		/(?:^|[-_:])hash(?:ed|ing)?(?:$|[-_:])/i.test(model);
	return hash ? 0.15 : 0.25;
}

/**
 * RRF with explicit route confidence and lexical anchors for precision queries.
 * The old low-level API without query policy retains v3 scoring for consumers;
 * actual MemoryService.search always supplies the v3.1 policy.
 */
export function rankMemories(
	keyword: string[],
	semanticInput: SemanticHit[],
	graphInput: GraphHit[],
	records: Map<string, Memory>,
	now = Date.now(),
	options?: SearchRankingOptions,
) {
	const floor = options?.minSemanticSimilarity ?? 0;
	const intent = options ? (options.intent ?? lexicalIntent(options.query)) : undefined;
	const semantic = semanticInput.filter(
		(hit) => Number.isFinite(hit.similarity) && hit.similarity >= floor && hit.similarity <= 1,
	);
	const graph = options
		? [...graphInput].sort((a, b) => {
				const left = graphWeight(a);
				const right = graphWeight(b);
				return (
					right.depthFactor * right.relationFactor - left.depthFactor * left.relationFactor ||
					a.depth - b.depth ||
					a.id.localeCompare(b.id)
				);
			})
		: graphInput;
	const maps = [
		new Map(keyword.map((id, i) => [id, i + 1])),
		new Map(semantic.map((hit, i) => [hit.id, i + 1])),
		new Map(graph.map((hit, i) => [hit.id, i + 1])),
	];
	const rawWeights = intent?.precision
		? [0.72, 0.23, 0.05]
		: options
			? [0.62, 0.3, 0.08]
			: [0.5, 0.4, 0.1];
	const active = maps.reduce((sum, map, i) => sum + (map.size ? rawWeights[i]! : 0), 0);
	const weights = rawWeights.map((weight, i) => (maps[i]!.size && active ? weight / active : 0));
	const similarity = new Map(semantic.map((hit) => [hit.id, hit.similarity]));
	const graphById = new Map(graph.map((hit) => [hit.id, hit]));
	const multiRoute = semantic.length > 0 || graph.length > 0;
	const lexicalById = new Map(
		intent?.precision && multiRoute
			? [...records.values()].map((memory) => [memory.id, lexicalCoverage(intent, memory)])
			: [],
	);
	const exactAvailable = [...lexicalById.entries()].some(
		([id, coverage]) => maps[0]!.has(id) && coverage.coverage > 0,
	);
	// A steeper rank curve favors clear leading lexical evidence over weak
	// overlap deeper in multiple lists. The denominator remains identical across routes.
	// No competing routes: preserve the established pure-FTS ranking exactly.
	const k = options && multiRoute ? 20 : 60;
	const ranked = [...records.values()].map((memory) => {
		const ranks = maps.map((map) => map.get(memory.id) ?? null);
		const [keyword_rank, semantic_rank, graph_rank] = ranks as [
			number | null,
			number | null,
			number | null,
		];
		const sim = similarity.get(memory.id) ?? null;
		const semanticConfidence =
			sim === null
				? 0
				: options
					? floor === 1
						? sim === 1
							? 1
							: 0
						: 0.15 + 0.85 * Math.max(0, Math.min(1, (sim - floor) / (1 - floor)))
					: 1;
		const graphEvidence = graphWeight(graphById.get(memory.id));
		const graphDepthFactor = options ? graphEvidence.depthFactor : 1;
		const graphRelationFactor = options ? graphEvidence.relationFactor : 1;
		const keyword_score = keyword_rank === null ? 0 : weights[0]! / (k + keyword_rank);
		const vector_score =
			semantic_rank === null ? 0 : (weights[1]! / (k + semantic_rank)) * semanticConfidence;
		const graph_boost =
			graph_rank === null
				? 0
				: (weights[2]! / (k + graph_rank)) * graphDepthFactor * graphRelationFactor;

		const coverage = lexicalById.get(memory.id);
		// Match specific anchors only if a real lexical candidate actually matches.
		// Missing anchor is a soft ranking penalty, never a semantic hard exclusion.
		const lexical_anchor_factor =
			coverage && exactAvailable
				? coverage.onlyExcluded
					? 0.65
					: coverage.coverage > 0
						? 1 + 0.3 * coverage.coverage
						: 0.78
				: 1;
		const halfLifeDays = 90 * (1 + memory.importance / 2 + Math.log1p(memory.access_count) / 3);
		const days = Math.max(0, now - memory.updated_at) / 86400000;
		const decay_factor = 0.65 + 0.35 * 2 ** (-days / halfLifeDays);
		const importance_factor = 1 + 0.08 * (memory.importance - 3);
		const confidence = memory.confidence ?? 1;
		const project_factor = memory.origin === "project" ? 1.08 : 1;
		const score =
			(keyword_score + vector_score + graph_boost) *
			lexical_anchor_factor *
			decay_factor *
			importance_factor *
			confidence *
			project_factor;
		return {
			...memory,
			score,
			match: { keyword_rank, semantic_rank, similarity: sim },
			score_breakdown: {
				keyword_rank,
				semantic_rank,
				graph_rank,
				semantic_similarity: sim,
				keyword_score,
				vector_score,
				graph_boost,
				decay_factor,
				importance_factor,
				confidence,
				project_factor,
				weights: { keyword: weights[0], vector: weights[1], graph: weights[2] },
				...(options
					? {
							rrf_k: k,
							precision_profile: intent?.precision ? "code-or-number" : "balanced",
							min_semantic_similarity: floor,
							semantic_confidence: semanticConfidence,
							lexical_anchor_factor,
							lexical_anchor_coverage: coverage?.coverage ?? 0,
							graph_depth: graphEvidence.depth ?? null,
							graph_relation: graphEvidence.via ?? null,
							graph_depth_factor: graphDepthFactor,
							graph_relation_factor: graphRelationFactor,
						}
					: {}),
			},
		};
	});
	if (options && multiRoute && keyword.length) {
		const lead = ranked.find((memory) => memory.id === keyword[0]);
		const leadAnchors = lead ? lexicalById.get(lead.id) : undefined;
		const exactLead = !!leadAnchors && leadAnchors.coverage === 1 && !leadAnchors.onlyExcluded;
		const narrowLead = lead && !intent?.precision && narrowCoverage(options.query, lead) >= 0.8;
		if (lead && (exactLead || narrowLead) && (lead.confidence ?? 1) >= 0.8 && lead.score > 0) {
			// Reserve a strongly matched lexical lead against weak competing evidence,
			// but never override another equally anchored/high-cosine challenger or
			// unboundedly inflate a low-scoring memory. Report the adjustment.
			let strongestWeak = 0;
			for (const other of ranked) {
				if (other.id === lead.id) continue;
				const alternate = lexicalById.get(other.id);
				const equallyAnchored = exactLead
					? alternate?.coverage === 1 && !alternate.onlyExcluded
					: narrowCoverage(options.query, other) >= 0.8;
				const strong = equallyAnchored && (other.match.similarity ?? 0) >= 0.85;
				if (!strong) strongestWeak = Math.max(strongestWeak, other.score);
			}
			const factor = Math.min(1.25, Math.max(1, (strongestWeak * (1 + 1e-9)) / lead.score));
			lead.score *= factor;
			Object.assign(lead.score_breakdown, {
				lexical_precedence_factor: factor,
				lexical_precedence_reason: exactLead ? "exact-anchor-lead" : "narrow-lexical-lead",
			});
		}
	}
	return ranked.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}
