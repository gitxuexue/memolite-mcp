import { performance } from "node:perf_hooks";
import { openDatabase } from "../dist/db/client.js";
import { Repository } from "../dist/db/repository.js";
import { encode, normalize } from "../dist/engine/vector.js";

const rows = Number(process.argv[2] ?? 10_000);
if (!Number.isSafeInteger(rows) || rows < 100 || rows > 100_000) {
	throw new Error("Usage: node scripts/vector-benchmark.mjs [rows: 100–100000]");
}

const initialSeed = 123456789;
const dimensions = 384;
const queryCount = 30;
const limit = 20;
const model = "synthetic-benchmark";

let seed = initialSeed;
/** Reproducible xorshift32 generator; no model download or external API. */
function random() {
	seed ^= seed << 13;
	seed ^= seed >>> 17;
	seed ^= seed << 5;
	return (seed >>> 0) / 4294967296;
}
function unitVector() {
	return normalize(Float32Array.from({ length: dimensions }, () => random() * 2 - 1));
}
function percentileSummary(times) {
	const sorted = [...times].sort((a, b) => a - b);
	const percentile = (p) => Number(sorted[Math.ceil(p * sorted.length) - 1].toFixed(3));
	return { p50_ms: percentile(0.5), p95_ms: percentile(0.95) };
}

const db = openDatabase(":memory:");
try {
	// A deterministic synthetic in-memory corpus: no reads from local memories.
	// Insert fixtures directly to isolate vector retrieval from ingestion overhead.
	const insert = db.prepare(`
    INSERT INTO memories(
      id, content, lexical, hash, category, tags, scope, importance,
      title, token_count, created_at, updated_at, last_accessed_at,
      embedding, embedding_model, embedding_dim
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `);
	const insertStart = performance.now();
	db.transaction(() => {
		for (let index = 0; index < rows; index++) {
			const key = String(index).padStart(String(rows).length, "0");
			const content = `fixture ${index}`;
			insert.run(
				key,
				content,
				content,
				key,
				"general",
				"[]",
				"project",
				3,
				"fixture",
				2,
				1,
				1,
				1,
				encode(unitVector()),
				model,
				dimensions,
			);
		}
	})();
	const insertionMs = Math.round(performance.now() - insertStart);
	const available = new Repository(db);

	// Force the documented JS fallback without unloading the native extension.
	const previousSetting = process.env.MEMOLITE_NO_SQLITE_VEC;
	let fallback;
	try {
		process.env.MEMOLITE_NO_SQLITE_VEC = "1";
		fallback = new Repository(db);
	} finally {
		if (previousSetting === undefined) {
			delete process.env.MEMOLITE_NO_SQLITE_VEC;
		} else {
			process.env.MEMOLITE_NO_SQLITE_VEC = previousSetting;
		}
	}
	const hasNative = available.vectorBackend === "sqlite-vec";
	const queries = Array.from({ length: queryCount }, unitVector);
	const nativeTimes = [];
	const jsTimes = [];
	let matchingOrders = 0;
	let matchingScores = 0;

	for (const query of queries) {
		let nativeResults;
		if (hasNative) {
			const start = performance.now();
			nativeResults = available.semantic(query, model, {}, limit);
			nativeTimes.push(performance.now() - start);
		}
		const start = performance.now();
		const jsResults = fallback.semantic(query, model, {}, limit);
		jsTimes.push(performance.now() - start);

		if (nativeResults !== undefined) {
			const sameOrder =
				nativeResults.length === jsResults.length &&
				nativeResults.every((result, index) => result.id === jsResults[index]?.id);
			if (sameOrder) matchingOrders++;
			if (
				sameOrder &&
				nativeResults.every((result, index) => result.similarity === jsResults[index]?.similarity)
			) {
				matchingScores++;
			}
		}
	}

	const report = {
		dataset: "seeded synthetic unit vectors in a temporary SQLite memory database",
		node: process.version,
		platform: process.platform,
		architecture: process.arch,
		seed: initialSeed,
		rows,
		dimensions,
		queries: queryCount,
		top_k: limit,
		insert_ms: insertionMs,
		native_backend: hasNative ? "sqlite-vec" : null,
		native_latency: hasNative ? percentileSummary(nativeTimes) : null,
		js_latency: percentileSummary(jsTimes),
		ordered_top_k_matches: hasNative ? matchingOrders : null,
		score_exact_matches: hasNative ? matchingScores : null,
		note: hasNative
			? "Native cosine candidate selection with exact JS re-ranking; near-tie boundaries can fall back to a JS scan."
			: "sqlite-vec is not available (or is disabled); only the JS fallback was measured.",
	};
	process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} finally {
	db.close();
}
