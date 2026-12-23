import type Database from "better-sqlite3";
import { createRequire } from "node:module";
import { endianness } from "node:os";
import { cosine, decode, encode } from "../engine/vector.js";
import type { ConcreteScope, Sq8Preparation } from "../ports/storage.js";
export type { Sq8Preparation } from "../ports/storage.js";

type Hit = { id: string; similarity: number };
type Row = { id: string; embedding: Buffer };
type QuantizedRow = { id: string; bytes: Buffer | null; vector_norm: number | null };

/** Better hits sort earlier. Ties are deterministic. */
const compare = (a: Hit, b: Hit) => b.similarity - a.similarity || a.id.localeCompare(b.id);

export interface VectorIndexOptions {
	/** Explicit opt-in; exact Float32 is the default. */
	sq8?: boolean;
	minSimilarity?: number;
}

export function zeroCopyVector(buffer: Buffer): Float32Array {
	if (buffer.length === 0 || buffer.length % 4 !== 0) throw new Error("Invalid vector blob");
	if (endianness() === "LE" && buffer.byteOffset % 4 === 0) {
		return new Float32Array(buffer.buffer, buffer.byteOffset, buffer.length / 4);
	}
	return decode(buffer);
}

function validThreshold(minimum: number): number {
	if (!Number.isFinite(minimum) || minimum < 0 || minimum > 1)
		throw new Error("Minimum vector similarity must be in [0, 1]");
	return minimum;
}

/** Bounded worst-first binary heap, O(N log K) time and O(K) auxiliary memory. */
function topHits(hits: Iterable<Hit>, limit: number): Hit[] {
	if (limit <= 0) return [];
	const heap: Hit[] = [];
	function bubble(index: number): void {
		while (index > 0) {
			const parent = Math.floor((index - 1) / 2);
			if (compare(heap[index]!, heap[parent]!) <= 0) break;
			[heap[index], heap[parent]] = [heap[parent]!, heap[index]!];
			index = parent;
		}
	}
	function sink(index: number): void {
		while (true) {
			const left = 2 * index + 1;
			const right = left + 1;
			let worst = index;
			if (left < heap.length && compare(heap[left]!, heap[worst]!) > 0) worst = left;
			if (right < heap.length && compare(heap[right]!, heap[worst]!) > 0) worst = right;
			if (worst === index) break;
			[heap[index], heap[worst]] = [heap[worst]!, heap[index]!];
			index = worst;
		}
	}
	for (const hit of hits) {
		if (!Number.isFinite(hit.similarity)) continue;
		if (heap.length < limit) {
			heap.push(hit);
			bubble(heap.length - 1);
		} else if (compare(hit, heap[0]!) < 0) {
			heap[0] = hit;
			sink(0);
		}
	}
	return heap.sort(compare);
}

export function nearestByHeap(
	vector: Float32Array,
	rows: Iterable<Row>,
	limit: number,
	minCosine = 0,
): Hit[] {
	const minimum = validThreshold(minCosine);
	function* candidates() {
		for (const row of rows) {
			try {
				const similarity = cosine(vector, zeroCopyVector(row.embedding));
				if (Number.isFinite(similarity) && similarity > 0 && similarity >= minimum)
					yield { id: row.id, similarity };
			} catch {
				// A malformed old vector must not prevent valid memories from being found.
			}
		}
	}
	return topHits(candidates(), limit);
}

/** Symmetric per-vector scalar quantization retaining original Float32 separately. */
export function quantizeSq8(vector: Float32Array): { bytes: Buffer; scale: number; norm: number } {
	let peak = 0;
	for (const value of vector) {
		if (!Number.isFinite(value)) throw new Error("Nonfinite vector");
		peak = Math.max(peak, Math.abs(value));
	}
	if (!vector.length || !peak) throw new Error("Zero vector cannot be quantized");
	const scale = peak / 127;
	const bytes = Buffer.allocUnsafe(vector.length);
	const ints = new Int8Array(bytes.buffer, bytes.byteOffset, bytes.length);
	let normSquared = 0;
	for (let index = 0; index < vector.length; index++) {
		const value = Math.max(-127, Math.min(127, Math.round(vector[index]! / scale)));
		ints[index] = value;
		normSquared += value * value;
	}
	return { bytes, scale, norm: Math.sqrt(normSquared) };
}

const require = createRequire(import.meta.url);
const eligible =
	"m.embedding IS NOT NULL AND m.embedding_model IS NOT NULL AND m.embedding_dim>0 AND length(m.embedding)=m.embedding_dim*4 AND m.status='active' AND m.deleted_at IS NULL";
const sidecarJoin =
	"q.memory_id=m.id AND q.model_key=m.embedding_model AND q.dimension=m.embedding_dim AND length(q.bytes)=m.embedding_dim AND q.vector_norm>0";

/**
 * Portable exact vectors remain authoritative. An optional additive SQ8 table
 * stores one signed byte per dimension plus scale/norm. Persistent triggers
 * invalidate a sidecar on embedding changes—including writes by another process
 * or by an older exact-mode v3 client. Hard deletes cascade through foreign keys.
 */
export class PortableVectorIndex {
	private native = false;
	private readonly sq8Enabled: boolean;
	private readonly defaultMinimum: number;
	private sidecarAvailable = false;
	private nativeInt8 = false;
	private sq8ModelIndex = false;
	private coarseBackend: "sqlite-vec-int8" | "js-int8" | null = null;
	private cacheVersion: string | undefined;
	private readonly completeScopes = new Set<string>();
	private readinessCacheHits = 0;
	private strategy: "native-exact" | "js-exact" | "sq8" = "js-exact";
	private sq8Status: Sq8Preparation["status"] = "disabled";
	private reason: string | undefined;

	constructor(
		private readonly db: Database.Database,
		options: VectorIndexOptions = {},
	) {
		this.defaultMinimum = validThreshold(options.minSimilarity ?? 0);
		this.sq8Enabled =
			options.sq8 ?? (process.env.MEMOLITE_QUANTIZE === "sq8" || process.env.MEMOLITE_SQ8 === "1");
		if (process.env.MEMOLITE_NO_SQLITE_VEC !== "1") {
			try {
				const extension = require("sqlite-vec") as { load(db: Database.Database): void };
				extension.load(db);
				const value = db
					.prepare("SELECT vec_distance_cosine(?,?) AS distance")
					.get(encode(Float32Array.of(1, 0)), encode(Float32Array.of(1, 0))) as {
					distance: number;
				};
				this.native = Math.abs(value.distance) < 1e-6;
			} catch {
				this.native = false;
			}
		}
		this.strategy = this.native ? "native-exact" : "js-exact";
		if (this.sq8Enabled) {
			this.initializeSidecar();
			if (this.native) {
				try {
					const result = this.db
						.prepare("SELECT vec_distance_cosine(vec_int8(?),vec_int8(?)) AS distance")
						.get(Buffer.from([127, 0]), Buffer.from([127, 0])) as { distance: number };
					this.nativeInt8 = Math.abs(result.distance) < 1e-6;
				} catch {
					this.nativeInt8 = false;
				}
			}
		}
	}

	get backend(): "sqlite-vec" | "js" {
		return this.native ? "sqlite-vec" : "js";
	}

	private initializeSidecar(): void {
		try {
			if (!this.db.readonly)
				this.db
					.transaction(() =>
						this.db.exec(`
CREATE TABLE IF NOT EXISTS memory_vectors_sq8 (
	memory_id TEXT PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE,
	model_key TEXT NOT NULL,dimension INTEGER NOT NULL CHECK(dimension>0),
	bytes BLOB NOT NULL,scale REAL NOT NULL CHECK(scale>0),vector_norm REAL NOT NULL CHECK(vector_norm>0),
	CHECK(length(bytes)=dimension)
);
CREATE INDEX IF NOT EXISTS idx_memory_sq8_model_dim ON memory_vectors_sq8(model_key,dimension);
CREATE TRIGGER IF NOT EXISTS memories_sq8_invalidate AFTER UPDATE OF embedding,embedding_model,embedding_dim ON memories
WHEN OLD.embedding IS NOT NEW.embedding OR OLD.embedding_model IS NOT NEW.embedding_model OR OLD.embedding_dim IS NOT NEW.embedding_dim
BEGIN DELETE FROM memory_vectors_sq8 WHERE memory_id=NEW.id; END;
CREATE TRIGGER IF NOT EXISTS memories_sq8_delete AFTER DELETE ON memories
BEGIN DELETE FROM memory_vectors_sq8 WHERE memory_id=OLD.id; END;
CREATE TRIGGER IF NOT EXISTS memories_sq8_insert AFTER INSERT ON memories
BEGIN DELETE FROM memory_vectors_sq8 WHERE memory_id=NEW.id; END;
`),
					)
					.immediate();
			const objects = this.db
				.prepare(`SELECT COUNT(*) n FROM sqlite_master WHERE
				(type='table' AND name='memory_vectors_sq8') OR
				(type='trigger' AND name IN ('memories_sq8_invalidate','memories_sq8_delete','memories_sq8_insert'))`)
				.get() as { n: number };
			this.sidecarAvailable = objects.n === 4;
			this.sq8ModelIndex = Boolean(
				this.db
					.prepare(
						"SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_memory_sq8_model_dim'",
					)
					.get(),
			);
			this.sq8Status = this.sidecarAvailable ? "warming" : "fallback";
			if (!this.sidecarAvailable) this.reason = "Read-only database has no SQ8 sidecar";
		} catch {
			this.sidecarAvailable = false;
			this.sq8Status = "fallback";
			this.reason = "SQ8 sidecar unavailable; using exact Float32";
		}
	}

	private counts(scope?: ConcreteScope | "all"): { indexed: number; missing: number } {
		const extra = scope && scope !== "all" ? " AND m.scope=?" : "";
		const args = extra ? [scope] : [];
		if (!this.sidecarAvailable)
			return {
				indexed: 0,
				missing: (
					this.db
						.prepare(`SELECT COUNT(*) n FROM memories m WHERE ${eligible}${extra}`)
						.get(...args) as {
						n: number;
					}
				).n,
			};
		return this.db
			.prepare(`SELECT COALESCE(SUM(q.memory_id IS NOT NULL),0) AS "indexed",COALESCE(SUM(q.memory_id IS NULL),0) AS missing
			FROM memories m LEFT JOIN memory_vectors_sq8 q ON ${sidecarJoin} WHERE ${eligible}${extra}`)
			.get(...args) as { indexed: number; missing: number };
	}

	/** Bounded explicit warm-up; no embedding provider calls. */
	prepareSq8(limit = 512, scope?: ConcreteScope | "all"): Sq8Preparation {
		const extra = scope && scope !== "all" ? " AND m.scope=?" : "";
		const args = extra ? [scope] : [];
		if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10000)
			throw new Error("SQ8 batch limit must be 1–10000");
		if (!this.sq8Enabled)
			return { enabled: false, indexed: 0, missing: 0, processed: 0, status: "disabled" };
		if (!this.sidecarAvailable || this.db.readonly) {
			const counts = this.counts(scope);
			const status = this.sidecarAvailable && counts.missing === 0 ? "ready" : "fallback";
			this.sq8Status = status;
			this.reason =
				status === "ready" ? undefined : "SQ8 index unavailable or incomplete in read-only storage";
			return { enabled: true, ...counts, processed: 0, status, reason: this.reason };
		}
		let processed = 0;
		try {
			// The immediate transaction locks writers while quantization and sidecar
			// inserts happen. No source embedding can change between read and write.
			processed = this.db
				.transaction(() => {
					const rows = this.db
						.prepare(`SELECT m.id,m.embedding,m.embedding_model,m.embedding_dim
					FROM memories m LEFT JOIN memory_vectors_sq8 q ON ${sidecarJoin}
					WHERE ${eligible}${extra} AND q.memory_id IS NULL ORDER BY m.id LIMIT ?`)
						.all(...args, limit) as Array<Row & { embedding_model: string; embedding_dim: number }>;
					const insert =
						this.db.prepare(`INSERT INTO memory_vectors_sq8(memory_id,model_key,dimension,bytes,scale,vector_norm)
					VALUES(?,?,?,?,?,?) ON CONFLICT(memory_id) DO UPDATE SET model_key=excluded.model_key,
					dimension=excluded.dimension,bytes=excluded.bytes,scale=excluded.scale,vector_norm=excluded.vector_norm`);
					let written = 0;
					for (const row of rows) {
						try {
							const quantized = quantizeSq8(zeroCopyVector(row.embedding));
							if (quantized.bytes.length !== row.embedding_dim) continue;
							insert.run(
								row.id,
								row.embedding_model,
								row.embedding_dim,
								quantized.bytes,
								quantized.scale,
								quantized.norm,
							);
							written++;
						} catch {
							// Invalid historical vectors remain unquantized and never
							// produce a silently incomplete approximate result.
						}
					}
					return written;
				})
				.immediate();
			const counts = this.counts(scope);
			this.sq8Status = counts.missing === 0 ? "ready" : processed === 0 ? "fallback" : "warming";
			this.reason =
				this.sq8Status === "fallback"
					? "Unquantizable or unavailable vectors remain; using exact Float32"
					: undefined;
			return { enabled: true, ...counts, processed, status: this.sq8Status, reason: this.reason };
		} catch {
			this.sq8Status = "fallback";
			this.reason = "SQ8 warm-up failed; using exact Float32";
			return {
				enabled: true,
				...this.counts(scope),
				processed,
				status: this.sq8Status,
				reason: this.reason,
			};
		}
	}

	diagnostics(scope?: ConcreteScope | "all") {
		let counts = { indexed: 0, missing: 0 };
		if (this.sq8Enabled) {
			try {
				counts = this.counts(scope);
				if (this.sidecarAvailable && counts.missing > 0 && this.sq8Status === "ready")
					this.sq8Status = this.db.readonly ? "fallback" : "warming";
			} catch {
				this.sq8Status = "fallback";
				this.reason = "SQ8 diagnostics unavailable";
			}
		}
		return {
			vector_strategy: this.strategy,
			native_backend: this.backend,
			sq8_enabled: this.sq8Enabled,
			sq8_status: this.sq8Status,
			sq8_indexed: counts.indexed,
			sq8_missing: counts.missing,
			sq8_reason: this.reason ?? null,
			sq8_coarse_backend: this.coarseBackend,
			sq8_readiness_cache_hits: this.readinessCacheHits,
			sq8_readiness_cache_entries: this.completeScopes.size,
		};
	}

	/**
	 * Positive completeness is cached for the stronger superset: all live active
	 * vectors of one model/dimension/scope, independent of fluctuating temporal
	 * filters or narrower categories. Cache entries are bounded and valid only
	 * for a single SQLite connection snapshot/change token. A caller-managed
	 * transaction may roll back after a positive check, so it never uses or
	 * publishes a cached result.
	 */
	private nativeComplete(
		sql: string,
		values: unknown[],
		scope: ConcreteScope | "all" | undefined,
		activeOnly: boolean,
		cacheable: boolean,
	): boolean {
		const model = values[0],
			dimension = values[1];
		if (activeOnly && typeof model === "string" && typeof dimension === "number") {
			const key = JSON.stringify([model, dimension, scope ?? "all"]);
			if (cacheable) {
				// PRAGMA data_version is the first read in the surrounding deferred
				// transaction and pins this WAL snapshot; total_changes also catches
				// changes through the current connection (including triggers).
				const external = this.db.pragma("data_version", { simple: true }) as number;
				const local = this.db.prepare("SELECT total_changes() n").get() as { n: number };
				const version = `${external}:${local.n}`;
				if (version !== this.cacheVersion) {
					this.completeScopes.clear();
					this.cacheVersion = version;
				}
				if (this.completeScopes.has(key)) {
					this.readinessCacheHits++;
					return true;
				}
			}
			const extra = scope && scope !== "all" ? " AND m.scope=?" : "";
			const missing = this.db
				.prepare(`SELECT 1 FROM memories m LEFT JOIN memory_vectors_sq8 q ON ${sidecarJoin}
				WHERE ${eligible} AND m.embedding_model=? AND m.embedding_dim=?${extra} AND q.memory_id IS NULL LIMIT 1`)
				.get(model, dimension, ...(extra ? [scope] : []));
			if (missing) return false;
			if (cacheable) {
				if (this.completeScopes.size >= 32)
					this.completeScopes.delete(this.completeScopes.values().next().value!);
				this.completeScopes.add(key);
			}
			return true;
		}
		// Explicit draft/trash/other nonstandard selections use exact per-query
		// completeness, not a positive cache meant for ordinary active memories.
		return !this.db
			.prepare(`SELECT 1 FROM memories m LEFT JOIN memory_vectors_sq8 q ON ${sidecarJoin}
			WHERE ${sql} AND length(m.embedding)=m.embedding_dim*4 AND q.memory_id IS NULL LIMIT 1`)
			.get(...values);
	}

	private rerank(vector: Float32Array, ids: string[], limit: number, minimum: number): Hit[] {
		if (!ids.length) return [];
		const rows = this.db
			.prepare("SELECT id,embedding FROM memories WHERE id IN (SELECT value FROM json_each(?))")
			.iterate(JSON.stringify(ids)) as Iterable<Row>;
		return nearestByHeap(vector, rows, limit, minimum);
	}

	private approximate(
		vector: Float32Array,
		sql: string,
		values: unknown[],
		limit: number,
		minimum: number,
		scope?: ConcreteScope | "all",
		activeOnly = true,
	): Hit[] | undefined {
		if (!this.sidecarAvailable) return undefined;
		const quantized = quantizeSq8(vector);
		const queryInts = new Int8Array(
			quantized.bytes.buffer,
			quantized.bytes.byteOffset,
			quantized.bytes.length,
		);
		const cacheable = !this.db.inTransaction;
		// Coarse scan and Float32 rerank share the actual database snapshot.
		return this.db
			.transaction(() => {
				if (this.nativeInt8) {
					try {
						if (!this.nativeComplete(sql, values, scope, activeOnly, cacheable)) return undefined;
						const model = values[0],
							dimension = values[1];
						if (typeof model !== "string" || typeof dimension !== "number")
							throw new Error("Missing vector model/dimension");
						const indexHint = this.sq8ModelIndex ? " INDEXED BY idx_memory_sq8_model_dim" : "";
						const candidates = this.db
							.prepare(`SELECT m.id,1-vec_distance_cosine(vec_int8(q.bytes),vec_int8(?)) AS similarity
						FROM memory_vectors_sq8 q${indexHint} JOIN memories m ON ${sidecarJoin}
						WHERE q.model_key=? AND q.dimension=? AND ${sql}
						ORDER BY similarity DESC,m.id LIMIT ?`)
							.all(quantized.bytes, model, dimension, ...values, limit * 4) as Hit[];
						this.coarseBackend = "sqlite-vec-int8";
						return this.rerank(
							vector,
							candidates.map((hit) => hit.id),
							limit,
							minimum,
						);
					} catch {
						// Unsupported extension operation, native failure, or a corrupt
						// vector falls through to the portable JS completeness scan.
					}
				}
				let incomplete = false;
				const rows = this.db
					.prepare(`SELECT m.id,q.bytes,q.vector_norm FROM memories m
				LEFT JOIN memory_vectors_sq8 q ON ${sidecarJoin}
				WHERE ${sql} AND length(m.embedding)=m.embedding_dim*4`)
					.iterate(...values) as Iterable<QuantizedRow>;
				function* coarse() {
					for (const row of rows) {
						if (
							!row.bytes ||
							row.bytes.length !== queryInts.length ||
							!row.vector_norm ||
							!Number.isFinite(row.vector_norm)
						) {
							incomplete = true;
							break;
						}
						const ints = new Int8Array(row.bytes.buffer, row.bytes.byteOffset, row.bytes.length);
						let dot = 0;
						for (let i = 0; i < ints.length; i++) dot += queryInts[i]! * ints[i]!;
						yield { id: row.id, similarity: dot / (quantized.norm * row.vector_norm) };
					}
				}
				const candidates = topHits(coarse(), limit * 4);
				if (incomplete) return undefined;
				this.coarseBackend = "js-int8";
				return this.rerank(
					vector,
					candidates.map((hit) => hit.id),
					limit,
					minimum,
				);
			})
			.deferred();
	}

	search(
		vector: Float32Array,
		sql: string,
		values: unknown[],
		limit: number,
		minCosine?: number,
		scope?: ConcreteScope | "all",
		allowIndexWrites = true,
		activeOnly = true,
	): Hit[] {
		const minimum = validThreshold(minCosine ?? this.defaultMinimum);
		this.coarseBackend = null;
		if (this.sq8Enabled && this.sidecarAvailable) {
			try {
				const approx = this.approximate(vector, sql, values, limit, minimum, scope, activeOnly);
				if (approx !== undefined) {
					this.strategy = "sq8";
					this.sq8Status = "ready";
					this.reason = undefined;
					return approx;
				}
				// One bounded lazy batch, then use exact search for this request.
				// Never return incomplete approximate results during warm-up.
				if (!activeOnly) {
					this.sq8Status = "fallback";
					this.reason = "SQ8 only warms live active vectors; non-active search used exact Float32";
				} else if (allowIndexWrites) {
					const warm = this.prepareSq8(512, scope);
					this.sq8Status = warm.status === "ready" ? "warming" : warm.status;
					this.reason = warm.reason ?? "SQ8 warming; current search used exact Float32";
				} else {
					this.sq8Status = "fallback";
					this.reason =
						"SQ8 incomplete; read-only policy disallows index writes, using exact Float32";
				}
			} catch {
				this.sq8Status = "fallback";
				this.reason = "SQ8 search failed; using exact Float32";
			}
		}
		this.coarseBackend = null;
		if (this.native) {
			try {
				const candidateLimit = Math.max(limit * 2, limit + 16);
				const rows = this.db
					.prepare(
						`SELECT id,embedding,1-vec_distance_cosine(embedding,?) AS similarity FROM memories WHERE ${sql}
           AND length(embedding)=? ORDER BY similarity DESC,id LIMIT ?`,
					)
					.all(encode(vector), ...values, vector.length * 4, candidateLimit) as Array<Row & Hit>;
				// Native candidate generation is re-ranked by exact JS cosine.
				const ranked = nearestByHeap(vector, rows, limit, minimum);
				const floor = rows[rows.length - 1]?.similarity;
				const cutoff = ranked[ranked.length - 1]?.similarity;
				const tolerance = Math.max(2e-6, vector.length * 1e-7);
				const ambiguous =
					rows.length === candidateLimit &&
					floor !== undefined &&
					(ranked.length < limit
						? floor >= minimum - tolerance
						: cutoff !== undefined && cutoff - floor <= tolerance);
				if (!ambiguous) {
					this.strategy = "native-exact";
					return ranked;
				}
			} catch {
				// Corrupt vector, unsupported dimension or extension error: exact JS fallback.
			}
		}
		this.strategy = "js-exact";
		const rows = this.db
			.prepare(`SELECT id,embedding FROM memories WHERE ${sql}`)
			.iterate(...values) as Iterable<Row>;
		return nearestByHeap(vector, rows, limit, minimum);
	}
}
