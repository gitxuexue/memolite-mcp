import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { memories, queries, edges, backgroundRecord } from "./corpus.mjs";
import {
	deterministicVector,
	grade,
	stableId,
	summarizeGrades,
	summarizeLatency,
	summarizeTokens,
} from "./metrics.mjs";
import { evaluateMerges, runEvaluation } from "./runner.mjs";

describe("coding-memory evaluation fixture", () => {
	it("keeps authored relevance labels valid, separate and nonidentical to private data", () => {
		const keys = new Set(memories.map((item) => item.key));
		expect(keys.size).toBe(memories.length);
		expect(memories.length).toBeGreaterThanOrEqual(100);
		expect(queries.length).toBeGreaterThanOrEqual(100);
		expect(new Set(queries.map((item) => item.key)).size).toBe(queries.length);
		for (const item of queries) {
			expect(item.relevant).toContain(item.primary);
			expect(item.relevant.every((key) => keys.has(key))).toBe(true);
			expect(
				(item.forbidden ?? []).every((key) => keys.has(key) && !item.relevant.includes(key)),
			).toBe(true);
			expect(item.query.length).toBeGreaterThan(5);
		}
		expect(edges.every((edge) => keys.has(edge.from) && keys.has(edge.to))).toBe(true);
		const slices = new Set(queries.map((query) => query.slice));
		for (const name of ["cjk", "code", "graph", "supersedes", "negation", "digits"])
			expect(slices.has(name)).toBe(true);
		expect(backgroundRecord(0)).toEqual(backgroundRecord(0));
		expect(backgroundRecord(1).key).not.toBe(backgroundRecord(0).key);
		expect(keys.has(backgroundRecord(0).key)).toBe(false);
	});

	it("uses fixed text-only vectors and deterministic UUID mappings", () => {
		const text = "SQLite migration 数据库升级 CacheManager.flush";
		const a = deterministicVector(text);
		const b = deterministicVector(text);
		expect(a).toEqual(b);
		expect(a).toHaveLength(384);
		expect(Math.hypot(...a)).toBeCloseTo(1, 5);
		expect(deterministicVector("unrelated UI paint")).not.toEqual(a);
		expect(stableId("wal")).toBe(stableId("wal"));
		expect(stableId("wal")).not.toBe(stableId("fts"));
		expect(stableId("wal")).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/,
		);
	});

	it("computes unique-ID Recall/MRR, forbidden rate and nearest-rank percentiles", () => {
		const item = { relevant: ["a", "b", "c"], primary: "b", forbidden: ["old"] };
		const result = grade(item, ["other", "a", "a", "old", "b", "c"]);
		expect(result).toMatchObject({
			recall: 2 / 3,
			reciprocalRank: 0.5,
			primaryHit: 1,
			forbiddenHit: 1,
		});
		const second = grade(item, ["other"]);
		expect(summarizeGrades([result, second])).toMatchObject({
			queries: 2,
			recall_at_5: 0.3333,
			mrr_at_5: 0.25,
			forbidden_rate: 0.5,
		});
		expect(summarizeLatency([5, 1, 2, 4, 3])).toMatchObject({ p50_ms: 3, p95_ms: 5, samples: 5 });
	});

	it("reports actual serialized byte and estimated-token comparisons", () => {
		const sample = {
			compact: { estimatedTokens: 10, bytes: 40, count: 2 },
			standard: { estimatedTokens: 20, bytes: 80, count: 2 },
			full: { estimatedTokens: 25, bytes: 100, count: 2 },
		};
		expect(summarizeTokens([sample])).toMatchObject({
			compact_saving_pct_vs_full: 60,
			standard_saving_pct_vs_full: 20,
			matching_result_counts: 1,
		});
	});
});

describe("coding-memory evaluator on actual adapters", () => {
	it("runs every ablation on a real SQLite fixture and measures disclosure", async () => {
		const output = await runEvaluation({ queryCount: 8, details: false, repetitions: 1 });
		expect(output.actual_database_rows).toBe(memories.length);
		expect(output.embedding.provider).toBe("deterministic-hashed-text-features");
		for (const route of Object.values(output.routes)) {
			expect(route.quality.queries).toBe(8);
			expect(route.quality.recall_at_5).toBeGreaterThanOrEqual(0);
			expect(route.quality.recall_at_5).toBeLessThanOrEqual(1);
			expect(route.quality.forbidden_hits_at_5).toBe(0);
			expect(route.latency.samples).toBe(8);
		}
		expect(output.disclosure.matching_result_ids).toBe(8);
		expect(output.disclosure.compact_saving_pct_vs_full).toBeGreaterThan(0);
		expect(output.disclosure.standard_saving_pct_vs_full).toBeGreaterThan(0);
	});

	it("prepares an actual opt-in SQ8 sidecar and reports measured vector probes", async () => {
		const output = await runEvaluation({
			queryCount: 8,
			useSq8: true,
			details: false,
			repetitions: 1,
		});
		expect(output.requested_vector_strategy).toBe("sq8");
		expect(output.actual_vector_strategy).toBe("sq8");
		expect(output.sq8_warmup).toMatchObject({
			status: "ready",
			missing: 0,
			indexed: memories.length,
		});
		expect(output.vector_storage.sq8_code_bytes * 4).toBe(output.vector_storage.float32_bytes);
		expect(output.vector_probe.latency.samples).toBe(8);
		expect(Object.keys(output.vector_probe.ordered_result_ids)).toHaveLength(8);
	});

	it("does not merge contradictory or separately scoped memories under forced similarity", async () => {
		const core = await import("../../dist/index.js");
		const result = await evaluateMerges(core);
		expect(result.false_merges, JSON.stringify(result.cases)).toBe(0);
		expect(result.exact_duplicate_controls_passed).toBe(result.exact_duplicate_controls);
	});
});

describe("offline ONNX benchmark CLI", () => {
	it("rejects model selection without ONNX and misleading ONNX scale runs", () => {
		const script = fileURLToPath(new URL("../../scripts/eval.mjs", import.meta.url));
		for (const [args, message] of [
			[["--onnx-model", "Xenova/all-MiniLM-L6-v2"], "--onnx-model requires --onnx"],
			[["--onnx"], "--onnx requires --quality-only"],
			[["--onnx", "--quality-only", "--scale-only", "1000"], "--onnx requires --quality-only"],
		]) {
			const result = spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
			expect(result.status).not.toBe(0);
			expect(result.stderr).toContain(message);
		}
	});
});
