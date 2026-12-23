import { createHash } from "node:crypto";

export const dimension = 384;
export const deterministicModel = "evaluation-hashed-text-features-384-v1";
const stop = new Set(
	"a an the and or in on of to for by with is are as it its how what can should when do does this that be from at not after before has have we our you your".split(
		" ",
	),
);
const synonyms = [
	["database", "db", "sqlite", "数据库", "データベース"],
	["migration", "migrate", "schema", "upgrade", "升级", "迁移"],
	["backup", "snapshot", "restore", "备份", "快照", "恢复"],
	["connection", "socket", "lease", "连接"],
	["retry", "backoff", "reconnect", "退避", "重试"],
	["timeout", "deadline", "time-limit", "超时", "时限"],
	["authentication", "authorization", "credential", "bearer", "token", "认证", "权限", "인증"],
	["encryption", "private", "secret", "redact", "隐私", "脱敏", "密钥", "민감"],
	["http", "request", "endpoint", "API", "接口", "请求"],
	["logging", "diagnostic", "logs", "log", "日志", "错误"],
	["worker", "task", "queue", "batch", "队列", "任务"],
	["search", "lookup", "retrieval", "recall", "检索", "查找"],
	["embedding", "semantic", "vector", "向量", "嵌入"],
	["memory", "record", "remember", "记忆", "记录", "記憶"],
	["revision", "version", "history", "修订", "版本"],
	["concurrency", "thread", "race", "lock", "locking", "并发"],
	["project", "workspace", "repository", "namespace", "项目", "命名空间"],
	["fixture", "testing", "tests", "test", "测试", "テスト"],
	["graph", "edge", "relation", "neighbor", "图谱", "边"],
	["release", "deploy", "publish", "promotion", "发行", "发布"],
	["cancel", "cancellation", "abort", "terminate", "取消"],
	["budget", "limit", "cap", "bounded", "预算", "限制"],
	["cache", "cached", "caching", "缓存"],
	["terminal", "cli", "stdio", "命令行"],
];
const conceptByTerm = new Map(
	synonyms.flatMap((terms, index) => terms.map((term) => [term.toLowerCase(), `concept:${index}`])),
);

function fnv(text) {
	let hash = 2166136261;
	for (let i = 0; i < text.length; i++) {
		hash ^= text.charCodeAt(i);
		hash = Math.imul(hash, 16777619);
	}
	return hash >>> 0;
}

/** Transparent hashed lexical/concept baseline. No query IDs or ground truth. */
export function deterministicVector(text) {
	const normalized = text.normalize("NFKC").toLowerCase();
	const features = new Map();
	const add = (feature, weight = 1) => features.set(feature, (features.get(feature) ?? 0) + weight);
	const words = normalized.match(/[\p{L}\p{N}][\p{L}\p{N}_.:-]*/gu) ?? [];
	for (const word of words) {
		if (/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+$/u.test(word)) {
			const chars = [...word];
			for (let i = 0; i + 1 < chars.length; i++) add(`cjk:${chars.slice(i, i + 2).join("")}`, 0.5);
			for (let i = 0; i + 2 < chars.length; i++) add(`cjk:${chars.slice(i, i + 3).join("")}`, 0.5);
		} else if (!stop.has(word) && word.length > 1) {
			add(`word:${word}`);
			for (const part of word.split(/[_.:-]/).filter(Boolean)) {
				if (part !== word && part.length > 2) add(`symbol:${part}`, 0.6);
			}
		}
	}
	// Small, disclosed synonym inventory; features derive only from text.
	for (const [term, concept] of conceptByTerm) {
		if (
			[...term].some((character) => character.codePointAt(0) > 127)
				? normalized.includes(term)
				: words.includes(term)
		)
			add(concept, 0.8);
	}
	if (!features.size) add("empty");
	const vector = new Float32Array(dimension);
	for (const [feature, count] of features) {
		const slot = fnv(`slot:${feature}`) % dimension;
		const sign = fnv(`sign:${feature}`) & 1 ? -1 : 1;
		vector[slot] += sign * Math.sqrt(count);
	}
	const norm = Math.hypot(...vector);
	if (norm === 0) vector[0] = 1;
	else for (let index = 0; index < vector.length; index++) vector[index] /= norm;
	return vector;
}

export function stableId(key) {
	const hex = createHash("sha256").update(`memolite-evaluation-v1:${key}`).digest("hex");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function round(number, digits = 4) {
	return Number(number.toFixed(digits));
}

export function grade(query, returned, k = 5) {
	const ordered = [...new Set(returned.slice(0, k))];
	const relevant = new Set(query.relevant);
	const hits = ordered.filter((id) => relevant.has(id)).length;
	const first = ordered.findIndex((id) => relevant.has(id));
	const forbidden = new Set(query.forbidden ?? []);
	return {
		recall: hits / relevant.size,
		reciprocalRank: first < 0 ? 0 : 1 / (first + 1),
		primaryHit: ordered.includes(query.primary) ? 1 : 0,
		forbiddenHit: ordered.some((id) => forbidden.has(id)) ? 1 : 0,
		hasForbiddenLabel: forbidden.size > 0,
	};
}

export function summarizeGrades(grades) {
	if (!grades.length) return null;
	const average = (field) =>
		round(grades.reduce((total, grade) => total + grade[field], 0) / grades.length);
	const forbiddenCases = grades.filter((grade) => grade.hasForbiddenLabel);
	const forbiddenHits = forbiddenCases.reduce((total, grade) => total + grade.forbiddenHit, 0);
	return {
		queries: grades.length,
		recall_at_5: average("recall"),
		mrr_at_5: average("reciprocalRank"),
		primary_hit_at_5: average("primaryHit"),
		forbidden_cases: forbiddenCases.length,
		forbidden_hits_at_5: forbiddenHits,
		forbidden_rate: forbiddenCases.length ? round(forbiddenHits / forbiddenCases.length) : null,
	};
}

export function summarizeLatency(samples) {
	if (!samples.length) return null;
	const sorted = [...samples].sort((a, b) => a - b);
	const at = (p) => round(sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)], 3);
	return {
		samples: sorted.length,
		p50_ms: at(0.5),
		p95_ms: at(0.95),
		min_ms: round(sorted[0], 3),
		max_ms: round(sorted.at(-1), 3),
	};
}

export function summarizeTokens(samples) {
	const totals = Object.fromEntries(
		["compact", "standard", "full"].map((detail) => [
			detail,
			samples.reduce((sum, sample) => sum + sample[detail].estimatedTokens, 0),
		]),
	);
	const bytes = Object.fromEntries(
		["compact", "standard", "full"].map((detail) => [
			detail,
			samples.reduce((sum, sample) => sum + sample[detail].bytes, 0),
		]),
	);
	const sameResultCounts = samples.filter(
		(sample) =>
			sample.compact.count === sample.full.count && sample.standard.count === sample.full.count,
	).length;
	const percent = (value) => (totals.full ? round((1 - value / totals.full) * 100, 2) : null);
	return {
		queries: samples.length,
		matching_result_counts: sameResultCounts,
		total_estimated_tokens: totals,
		actual_serialized_result_bytes: bytes,
		compact_saving_pct_vs_full: percent(totals.compact),
		standard_saving_pct_vs_full: percent(totals.standard),
		note: "Serialized result-array estimates and UTF-8 bytes, excluding response envelope; not provider bills.",
	};
}
