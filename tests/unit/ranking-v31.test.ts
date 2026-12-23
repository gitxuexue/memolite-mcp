import { describe, expect, it, vi } from "vitest";
import { lexicalIntent, rankMemories, semanticFloor } from "../../src/engine/ranking.js";
import type { Memory } from "../../src/types.js";
import { StoreSchema } from "../../src/types.js";
import { openDatabase } from "../../src/db/client.js";
import { Repository } from "../../src/db/repository.js";
import { MemoryService } from "../../src/engine/memory-service.js";

const time = Date.UTC(2025, 0, 1);
function memory(id: string, content = id): Memory {
	return {
		id,
		content,
		category: "general",
		scope: "project",
		tags: [],
		importance: 3,
		access_count: 0,
		created_at: time,
		updated_at: time,
		last_accessed_at: time,
		revision: 1,
	};
}

describe("v3.1 calibrated retrieval", () => {
	it("classifies symbols and desired/negated numbers without conflating them", () => {
		const intent = lexicalIntent("CacheManager.flush() with 30 seconds not 300 seconds");
		expect(intent.code).toContain("cachemanager.flush()");
		expect(intent.numbers).toEqual([{ value: "30", unit: "s" }]);
		expect(intent.excludedNumbers).toEqual([{ value: "300", unit: "s" }]);
		expect(intent.precision).toBe(true);
		expect(lexicalIntent("How does the local cache work?").precision).toBe(false);
		expect(lexicalIntent("解释相关上下文").wantsGraph).toBe(true);
	});

	it("applies provider-sensitive floors and explicit overrides", () => {
		expect(semanticFloor("onnx", "Xenova/model")).toBe(0.25);
		expect(semanticFloor("hash", "local")).toBe(0.15);
		expect(semanticFloor(undefined, "evaluation-hashed-text-features-384-v1")).toBe(0.15);
		expect(semanticFloor("onnx", "Xenova/model", 0.4)).toBe(0.4);
		expect(semanticFloor("onnx", "Xenova/model", 0)).toBe(0);
	});

	it("protects exact lexical anchors against weak/contradictory semantic candidates", () => {
		const records = new Map([
			["current", memory("current", "CacheManager.flush() uses a 30 seconds delay.")],
			["old", memory("old", "CacheManager.flush() uses a 300 seconds delay.")],
			["weak", memory("weak", "Background storage refreshes cached values.")],
		]);
		const results = rankMemories(
			["current", "old"],
			[
				{ id: "old", similarity: 0.92 },
				{ id: "current", similarity: 0.3 },
				{ id: "weak", similarity: 0.2 },
			],
			[],
			records,
			time,
			{ query: "CacheManager.flush() 30 seconds not 300", minSemanticSimilarity: 0.25 },
		);
		expect(results[0]?.id).toBe("current");
		expect(results.find((result) => result.id === "weak")?.match.semantic_rank).toBeNull();
		expect(results[0]?.score_breakdown.precision_profile).toBe("code-or-number");
		expect(results[0]?.score_breakdown.lexical_anchor_coverage).toBe(1);
		expect(results[0]?.score_breakdown.weights.keyword).toBeCloseTo(0.72 / 0.95);
	});

	it("preserves lexical-only order when all vector candidates fail the gate", () => {
		const records = new Map([
			["one", memory("one", "CacheManager.flush() uses 30 seconds")],
			["two", memory("two", "CacheManager.flush() uses 300 seconds")],
		]);
		const keyword = ["two", "one"];
		const lexical = rankMemories(keyword, [], [], records, time);
		const gated = rankMemories(keyword, [{ id: "one", similarity: 0.1 }], [], records, time, {
			query: "CacheManager.flush() 30 seconds",
			minSemanticSimilarity: 0.25,
		});
		expect(gated.map(({ id, score }) => ({ id, score }))).toEqual(
			lexical.map(({ id, score }) => ({ id, score })),
		);
	});

	it("uses required depth and relation attenuation, and deterministic tie order", () => {
		const records = new Map(
			["fix", "related", "old", "oppose", "two"].map((id) => [id, memory(id)]),
		);
		const ranked = rankMemories(
			[],
			[],
			[
				{ id: "oppose", depth: 1, via: "contradicts" },
				{ id: "two", depth: 2, via: "fixed_by" },
				{ id: "old", depth: 1, via: "supersedes" },
				{ id: "related", depth: 1, via: "relates_to" },
				{ id: "fix", depth: 1, via: "fixed_by" },
			],
			records,
			time,
			{ query: "explain related context", minSemanticSimilarity: 0.25 },
		);
		expect(ranked.map((result) => result.id)).toEqual(["fix", "related", "old", "two", "oppose"]);
		expect(ranked.find((r) => r.id === "two")?.score_breakdown.graph_depth_factor).toBe(0.45);
		expect(ranked.find((r) => r.id === "oppose")?.score_breakdown.graph_relation_factor).toBe(0.35);
	});

	it("gates real vector candidates and applies graph off/auto/always to storage calls", async () => {
		const database = openDatabase(":memory:");
		try {
			const repo = new Repository(database);
			const anchor = repo.create(
				StoreSchema.parse({ content: "CacheManager.flush() waits 30 seconds for writers" }),
				Float32Array.of(1, 0),
				"test-neural",
			);
			const fix = repo.create(
				StoreSchema.parse({ content: "Separate atomic update and writer commit" }),
				Float32Array.of(0.1, 1),
				"test-neural",
			);
			const embedder = {
				model: "test-neural",
				status: "ready" as const,
				embed: async () => Float32Array.of(1, 0),
				close: async () => {},
			};
			const service = new MemoryService(repo, embedder, ":memory:");
			const graph = vi.spyOn(repo, "graphNeighbors");
			const edgeCheck = vi.spyOn(repo, "hasEdges");
			const first = await service.search({
				query: "explain cache writers context",
				min_semantic_similarity: 0.5,
				graph_mode: "off",
				detail: "full",
				touch: false,
			});
			expect(first.retrieval.semantic_candidates).toBe(1);
			expect(first.retrieval.graph_reason).toBe("off");
			expect(graph).not.toHaveBeenCalled();
			expect(edgeCheck).not.toHaveBeenCalled();
			const empty = await service.search({
				query: "explain cache writers context",
				min_semantic_similarity: 0.5,
				detail: "full",
				touch: false,
			});
			expect(empty.retrieval.graph_reason).toBe("no-edges");
			expect(graph).not.toHaveBeenCalled();
			expect(edgeCheck).toHaveBeenCalledOnce();

			repo.link(anchor.id, fix.id, "fixed_by");
			const precise = await service.search({
				query: "CacheManager.flush() 30 seconds",
				detail: "full",
				touch: false,
			});
			expect(precise.retrieval.graph_reason).toBe("auto-lexical");
			expect(graph).not.toHaveBeenCalled();
			const always = await service.search({
				query: "CacheManager.flush() 30 seconds",
				graph_mode: "always",
				detail: "full",
				touch: false,
			});
			expect(always.retrieval.graph_attempted).toBe(true);
			expect(always.retrieval.graph_candidates).toBeGreaterThanOrEqual(1);
			expect(graph).toHaveBeenCalledOnce();
		} finally {
			database.close();
		}
	});
});
