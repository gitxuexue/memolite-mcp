import { performance } from "node:perf_hooks";
import { cpus, platform, release, totalmem } from "node:os";
import { memories, queries, edges, backgroundRecord, mergeCases } from "./corpus.mjs";
import {
	deterministicModel,
	deterministicVector,
	dimension,
	stableId,
	grade,
	summarizeGrades,
	summarizeLatency,
	summarizeTokens,
	round,
} from "./metrics.mjs";

const routeNames = ["fts_only", "hybrid", "hybrid_graph"];
const fixedTimestamp = Date.UTC(2025, 0, 1);
const mib = (bytes) => round(bytes / (1024 * 1024), 2);
const currentRss = () => process.memoryUsage.rss();
const environment = () => ({
	node: process.version,
	platform: platform(),
	architecture: process.arch,
	os_release: release(),
	cpu_model: cpus()[0]?.model ?? "unknown",
	logical_cpus: cpus().length,
	host_reported_memory_mib: mib(totalmem()),
});

const deterministicEmbedder = {
	model: deterministicModel,
	status: "ready",
	embed: async (text) => deterministicVector(text),
	async embedBatch(texts) {
		return texts.map(deterministicVector);
	},
	async close() {},
};

const disabledEmbedder = {
	model: "disabled",
	status: "disabled",
	embed: async () => null,
	async close() {},
};

/** For the two non-graph ablations, keep the same real backend and ranker but disable graph candidate expansion. */
function withoutGraph(repository) {
	return new Proxy(repository, {
		get(target, property) {
			if (property === "graphNeighbors") return () => [];
			const value = Reflect.get(target, property, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

async function makeEmbedder(useOnnx, core) {
	if (!useOnnx) return deterministicEmbedder;
	const embedder = core.createEmbedder({
		provider: "onnx",
		offline: true,
		inferenceTimeout: 30_000,
	});
	if (!(await embedder.ready(120_000))) {
		const code = embedder.diagnostics().lastError?.code ?? embedder.status;
		await embedder.close();
		throw new Error(
			`ONNX offline model is unavailable (${code}). Cache the public model separately before --onnx; evaluation never downloads it.`,
		);
	}
	return embedder;
}

async function seed(repository, database, count, embedder, core) {
	const start = performance.now();
	const idToKey = new Map();
	// Insert directly into the documented storage adapter: this isolates retrieval
	// quality from the separate false-merge challenge. All records are fictional.
	for (let offset = 0; offset < count; offset += 256) {
		const records = Array.from({ length: Math.min(256, count - offset) }, (_, i) => {
			const index = offset + i;
			return index < memories.length ? memories[index] : backgroundRecord(index - memories.length);
		});
		const vectors = await embedder.embedBatch(records.map((record) => record.content));
		if (
			vectors.length !== records.length ||
			vectors.some((vector) => !vector || vector.length !== dimension)
		) {
			throw new Error(
				"Embedding provider did not return all expected 384-dimensional fixture vectors.",
			);
		}
		repository.transaction(() => {
			records.forEach((record, index) => {
				const key = record.key;
				const id = stableId(key);
				const input = core.StoreSchema.parse(record);
				repository.create(input, vectors[index], embedder.model, id);
				idToKey.set(id, key);
			});
		});
	}
	for (const edge of edges) repository.link(stableId(edge.from), stableId(edge.to), edge.relation);
	// Equal fixture timestamps ensure ranking ties do not depend on insertion time.
	database
		.prepare("UPDATE memories SET created_at=?, updated_at=?, last_accessed_at=?")
		.run(fixedTimestamp, fixedTimestamp, fixedTimestamp);
	return { idToKey, insertion_ms: round(performance.now() - start, 3) };
}

function createRoutes(repository, embedder, core) {
	const noGraph = withoutGraph(repository);
	return {
		fts_only: new core.MemoryService(noGraph, disabledEmbedder, ":memory:"),
		hybrid: new core.MemoryService(noGraph, embedder, ":memory:"),
		hybrid_graph: new core.MemoryService(repository, embedder, ":memory:"),
	};
}

function request(query, detail = "full") {
	return {
		query: query.query,
		namespace: "coding-eval",
		limit: 5,
		max_tokens: 20_000,
		detail,
		touch: false,
	};
}

function selectQueries(count) {
	// Fixed stride over the author-written queries for reproducible scale samples.
	return Array.from(
		{ length: Math.min(count, queries.length) },
		(_, index) => queries[(index * 37 + 11) % queries.length],
	);
}

async function executeRoutes(routes, idToKey, selected, repetitions, rssSample, includeDetails) {
	const result = {};
	for (const name of routeNames) {
		const service = routes[name];
		// One unmeasured warmup set per route; quality computation is once per query.
		const warm = selected.slice(0, Math.min(3, selected.length));
		for (const query of warm) await service.search(request(query));
		const latencies = [];
		const grades = [];
		const slices = new Map();
		const misses = [];
		const modeCounts = {};
		let orderedStable = 0;
		const firstOrders = new Map();
		for (let repetition = 0; repetition < repetitions; repetition++) {
			for (const query of selected) {
				const start = performance.now();
				const response = await service.search(request(query));
				latencies.push(performance.now() - start);
				const returned = response.results.map((record) => idToKey.get(record.id) ?? "unknown-id");
				if (repetition === 0) {
					const scored = grade(query, returned);
					grades.push(scored);
					if (!slices.has(query.slice)) slices.set(query.slice, []);
					slices.get(query.slice).push(scored);
					if (scored.primaryHit === 0 || scored.forbiddenHit)
						misses.push({
							query: query.key,
							expected_primary: query.primary,
							returned,
							forbidden_hit: !!scored.forbiddenHit,
						});
					firstOrders.set(query.key, returned.join("|"));
					modeCounts[response.mode] = (modeCounts[response.mode] ?? 0) + 1;
				} else if (firstOrders.get(query.key) === returned.join("|")) orderedStable++;
				rssSample();
			}
		}
		result[name] = {
			quality: summarizeGrades(grades),
			by_slice: Object.fromEntries(
				[...slices.entries()].map(([name, values]) => [name, summarizeGrades(values)]),
			),
			latency: summarizeLatency(latencies),
			result_modes: modeCounts,
			repeated_order_matches: repetitions > 1 ? orderedStable : null,
			repeated_order_comparisons: repetitions > 1 ? (repetitions - 1) * selected.length : null,
			...(includeDetails ? { misses } : {}),
		};
	}
	return result;
}

async function evaluateDisclosure(service, selected) {
	const samples = [];
	for (const query of selected) {
		const sample = {};
		for (const detail of ["compact", "standard", "full"]) {
			const response = await service.search(request(query, detail));
			sample[detail] = {
				estimatedTokens: response.token_budget.estimated_tokens,
				bytes: Buffer.byteLength(JSON.stringify(response.results), "utf8"),
				count: response.results.length,
				ids: response.results.map((record) => record.id).join("|"),
			};
		}
		samples.push(sample);
	}
	return {
		...summarizeTokens(samples),
		matching_result_ids: samples.filter(
			(sample) => sample.compact.ids === sample.full.ids && sample.standard.ids === sample.full.ids,
		).length,
	};
}

export async function evaluateMerges(core) {
	const cases = [];
	for (const pair of mergeCases) {
		// Force perfect similarity for every pair, including unrelated facts.
		// Intentional adversarial fixture: tests lexical/metadata guards rather than
		// embedding-model quality; each pair gets a fresh in-memory database.
		const database = core.openDatabase(":memory:");
		try {
			const repository = new core.Repository(database);
			const fixed = {
				model: "adversarial-identical-vector",
				status: "ready",
				async embed() {
					const vector = new Float32Array(dimension);
					vector[0] = 1;
					return vector;
				},
				async close() {},
			};
			const service = new core.MemoryService(repository, fixed, ":memory:");
			const first = await service.store({
				content: pair.first,
				scope: pair.firstScope ?? "project",
				namespace: pair.firstNamespace ?? "merge-eval",
				category: pair.firstCategory ?? "general",
				...(pair.firstSource ? { source_ref: pair.firstSource } : {}),
			});
			const second = await service.store({
				content: pair.second,
				scope: pair.secondScope ?? "project",
				namespace: pair.secondNamespace ?? "merge-eval",
				category: pair.secondCategory ?? "general",
				...(pair.secondSource ? { source_ref: pair.secondSource } : {}),
			});
			cases.push({
				key: pair.key,
				expected_distinct: pair.expectDistinct,
				actually_distinct: first.id !== second.id,
				second_action: second.action,
				suggested_links: Array.isArray(second.suggested_links)
					? second.suggested_links.map((link) => link.relation)
					: [],
			});
		} finally {
			database.close();
		}
	}
	const mustRemain = cases.filter((item) => item.expected_distinct);
	const falseMerges = mustRemain.filter((item) => !item.actually_distinct).length;
	const dedup = cases.filter((item) => !item.expected_distinct);
	return {
		pairs: cases.length,
		distinct_required: mustRemain.length,
		false_merges: falseMerges,
		false_merge_rate: round(falseMerges / mustRemain.length),
		exact_duplicate_controls: dedup.length,
		exact_duplicate_controls_passed: dedup.filter((item) => !item.actually_distinct).length,
		cases,
		note: "Equal injected vectors deliberately force candidate similarity; this is guard regression, not model accuracy.",
	};
}

/** Execute a quality or scale run using a fresh in-memory SQLite database. */
export async function runEvaluation({
	count = memories.length,
	queryCount = queries.length,
	repetitions = 1,
	useOnnx = false,
	details = true,
	disclosure = true,
} = {}) {
	const core = await import("../../dist/index.js");
	if (!Number.isInteger(count) || count < memories.length || count > 50_000)
		throw new Error("Fixture count must be between curated corpus size and 50,000.");
	if (useOnnx && count > memories.length)
		throw new Error(
			"--onnx is restricted to curated quality evaluation. Scale runs use the deterministic baseline.",
		);
	const baselineRss = currentRss();
	let observedPeak = baselineRss;
	function rssSample() {
		observedPeak = Math.max(observedPeak, currentRss());
	}
	const database = core.openDatabase(":memory:");
	let embedder;
	try {
		const repository = new core.Repository(database);
		embedder = await makeEmbedder(useOnnx, core);
		const { idToKey, insertion_ms } = await seed(repository, database, count, embedder, core);
		const afterSeedRss = currentRss();
		rssSample();
		const routes = createRoutes(repository, embedder, core);
		const selected = queryCount >= queries.length ? queries : selectQueries(queryCount);
		const routeResults = await executeRoutes(
			routes,
			idToKey,
			selected,
			repetitions,
			rssSample,
			details,
		);
		const tokenResult = disclosure ? await evaluateDisclosure(routes.hybrid_graph, selected) : null;
		rssSample();
		const stats = repository.stats();
		return {
			version: core.VERSION,
			environment: environment(),
			corpus: {
				total_rows: count,
				curated_rows: memories.length,
				authored_questions: queries.length,
				generated_background_rows: count - memories.length,
				edges: edges.length,
			},
			storage_schema: repository.diagnostics().schema_version,
			vector_backend: repository.vectorBackend,
			actual_database_rows: stats.total,
			embedding: {
				provider: useOnnx ? "real-cached-offline-onnx" : "deterministic-hashed-text-features",
				model: embedder.model,
				dimensions: dimension,
				labels_used: false,
			},
			evaluation_profile:
				count === memories.length ? "curated-quality" : "scale-with-generated-distractors",
			query_count: selected.length,
			repetitions,
			warmup_per_route: Math.min(3, selected.length),
			insertion_ms_includes_embedding_and_graph: insertion_ms,
			memory_rss_mib: {
				baseline: mib(baselineRss),
				after_seed: mib(afterSeedRss),
				sampled_peak: mib(observedPeak),
				end: mib(currentRss()),
				note: "Whole Node process RSS sampled after fixture seeding and each completed search; not an allocator trace or exact transient peak.",
			},
			routes: routeResults,
			disclosure: tokenResult,
		};
	} finally {
		if (embedder) await embedder.close();
		database.close();
	}
}
