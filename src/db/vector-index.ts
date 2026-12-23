import type Database from "better-sqlite3";
import { createRequire } from "node:module";
import { endianness } from "node:os";
import { cosine, decode, encode } from "../engine/vector.js";

type Hit = { id: string; similarity: number };
type Row = { id: string; embedding: Buffer };
/** Better hits sort earlier. Ties are deterministic. */
const compare = (a: Hit, b: Hit) => b.similarity - a.similarity || a.id.localeCompare(b.id);

export function zeroCopyVector(buffer: Buffer): Float32Array {
	if (buffer.length === 0 || buffer.length % 4 !== 0) throw new Error("Invalid vector blob");
	if (endianness() === "LE" && buffer.byteOffset % 4 === 0) {
		return new Float32Array(buffer.buffer, buffer.byteOffset, buffer.length / 4);
	}
	return decode(buffer);
}

/** Bounded worst-first binary heap, O(N log K) time and O(K) auxiliary memory. */
export function nearestByHeap(vector: Float32Array, rows: Iterable<Row>, limit: number): Hit[] {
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
	for (const row of rows) {
		try {
			const similarity = cosine(vector, zeroCopyVector(row.embedding));
			if (!Number.isFinite(similarity) || similarity <= 0) continue;
			const hit = { id: row.id, similarity };
			if (heap.length < limit) {
				heap.push(hit);
				bubble(heap.length - 1);
			} else if (compare(hit, heap[0]!) < 0) {
				heap[0] = hit;
				sink(0);
			}
		} catch {
			// A malformed old vector must not prevent otherwise valid memories from being found.
		}
	}
	return heap.sort(compare);
}

const require = createRequire(import.meta.url);

/**
 * Optional sqlite-vec native cosine acceleration. The persistent schema remains
 * standard SQLite BLOBs so a DB continues to open without an extension or when
 * different-dimensional models coexist. Native filtering/ranking executes in SQL;
 * extension failure safely falls back to bounded JS scanning.
 */
export class PortableVectorIndex {
	private native = false;
	constructor(private readonly db: Database.Database) {
		if (process.env.MEMOLITE_NO_SQLITE_VEC === "1") return;
		try {
			const extension = require("sqlite-vec") as { load(db: Database.Database): void };
			extension.load(db);
			const value = db
				.prepare("SELECT vec_distance_cosine(?,?) AS distance")
				.get(encode(Float32Array.of(1, 0)), encode(Float32Array.of(1, 0))) as { distance: number };
			this.native = Math.abs(value.distance) < 1e-6;
		} catch {
			// Optional native extension is unavailable on this platform, or loading denied.
			this.native = false;
		}
	}

	get backend(): "sqlite-vec" | "js" {
		return this.native ? "sqlite-vec" : "js";
	}

	search(vector: Float32Array, sql: string, values: unknown[], limit: number): Hit[] {
		if (this.native) {
			try {
				const candidateLimit = Math.max(limit * 2, limit + 16);
				const rows = this.db
					.prepare(
						`SELECT id,embedding,1-vec_distance_cosine(embedding,?) AS similarity FROM memories WHERE ${sql}
           AND length(embedding)=? ORDER BY similarity DESC,id LIMIT ?`,
					)
					.all(encode(vector), ...values, vector.length * 4, candidateLimit) as Array<Row & Hit>;
				// Re-rank the small native candidate set using the same deterministic
				// double-precision cosine as the JS backend. If the native floor and
				// refined Kth score are nearly tied, perform a complete JS search.
				const ranked = nearestByHeap(vector, rows, limit);
				const floor = rows[rows.length - 1]?.similarity;
				const cutoff = ranked[ranked.length - 1]?.similarity;
				const tolerance = Math.max(2e-6, vector.length * 1e-7);
				const ambiguous =
					rows.length === candidateLimit &&
					floor !== undefined &&
					(ranked.length < limit
						? floor >= -tolerance
						: cutoff !== undefined && cutoff - floor <= tolerance);
				if (!ambiguous) return ranked;
			} catch {
				// Corrupt vector, unsupported dimension, or extension error: exact JS fallback.
			}
		}
		const rows = this.db
			.prepare(`SELECT id,embedding FROM memories WHERE ${sql}`)
			.iterate(...values) as Iterable<Row>;
		return nearestByHeap(vector, rows, limit);
	}
}
