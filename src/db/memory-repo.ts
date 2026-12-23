import type Database from "better-sqlite3";
import { existsSync, openSync, closeSync, unlinkSync, chmodSync } from "node:fs";
import { resolve } from "node:path";
import type { StorageFilter } from "../ports/storage.js";
import { encode } from "../engine/vector.js";
import { dbBytes, SCHEMA } from "./client.js";
import { buildFilter } from "./memory-model.js";
import { MemoryCrudRepository } from "./memory-crud.js";
import { MemoryQueryRepository } from "./memory-query.js";
import { PortableVectorIndex, type VectorIndexOptions } from "./vector-index.js";
import type { SessionRepository } from "./session-repo.js";

/** Memory adapter composes row CRUD, indexed queries and vector retrieval. */
export class MemoryRepository {
	private readonly vectorIndex: PortableVectorIndex;
	private readonly query: MemoryQueryRepository;
	private readonly crud: MemoryCrudRepository;
	constructor(
		readonly db: Database.Database,
		sessionRepository: SessionRepository,
		options: VectorIndexOptions = {},
	) {
		this.query = new MemoryQueryRepository(db);
		this.crud = new MemoryCrudRepository(db, this.query, sessionRepository);
		this.vectorIndex = new PortableVectorIndex(db, options);
	}
	get vectorBackend() {
		return this.vectorIndex.backend;
	}
	transaction<T>(fn: () => T): T {
		return this.db.transaction(fn).immediate();
	}
	stats(input: StorageFilter = {}) {
		return {
			...this.query.stats(input),
			vector_backend: this.vectorBackend,
			...this.vectorIndex.diagnostics(input.scope),
		};
	}
	row(...args: Parameters<MemoryQueryRepository["row"]>) {
		return this.query.row(...args);
	}
	get(...args: Parameters<MemoryQueryRepository["get"]>) {
		return this.query.get(...args);
	}
	getByIds(...args: Parameters<MemoryQueryRepository["getByIds"]>) {
		return this.query.getByIds(...args);
	}
	exact(...args: Parameters<MemoryQueryRepository["exact"]>) {
		return this.query.exact(...args);
	}
	list(...args: Parameters<MemoryQueryRepository["list"]>) {
		return this.query.list(...args);
	}
	count(...args: Parameters<MemoryQueryRepository["count"]>) {
		return this.query.count(...args);
	}
	keyword(...args: Parameters<MemoryQueryRepository["keyword"]>) {
		return this.query.keyword(...args);
	}
	history(...args: Parameters<MemoryQueryRepository["history"]>) {
		return this.query.history(...args);
	}
	missingCount(...args: Parameters<MemoryQueryRepository["missingCount"]>) {
		return this.query.missingCount(...args);
	}
	missing(...args: Parameters<MemoryQueryRepository["missing"]>) {
		return this.query.missing(...args);
	}
	recent(...args: Parameters<MemoryQueryRepository["recent"]>) {
		return this.query.recent(...args);
	}
	exportRows(...args: Parameters<MemoryQueryRepository["exportRows"]>) {
		return this.query.exportRows(...args);
	}
	create(...args: Parameters<MemoryCrudRepository["create"]>) {
		return this.crud.create(...args);
	}
	update(...args: Parameters<MemoryCrudRepository["update"]>) {
		return this.crud.update(...args);
	}
	deduplicate(...args: Parameters<MemoryCrudRepository["deduplicate"]>) {
		return this.crud.deduplicate(...args);
	}
	delete(...args: Parameters<MemoryCrudRepository["delete"]>) {
		return this.crud.delete(...args);
	}
	softDelete(...args: Parameters<MemoryCrudRepository["softDelete"]>) {
		return this.crud.softDelete(...args);
	}
	restore(...args: Parameters<MemoryCrudRepository["restore"]>) {
		return this.crud.restore(...args);
	}
	purge(...args: Parameters<MemoryCrudRepository["purge"]>) {
		return this.crud.purge(...args);
	}
	confirmDraft(...args: Parameters<MemoryCrudRepository["confirmDraft"]>) {
		return this.crud.confirmDraft(...args);
	}
	touch(...args: Parameters<MemoryCrudRepository["touch"]>) {
		return this.crud.touch(...args);
	}
	reconcileSupersession(...args: Parameters<MemoryCrudRepository["reconcileSupersession"]>) {
		return this.crud.reconcileSupersession(...args);
	}
	semantic(
		vector: Float32Array,
		model: string,
		filter: StorageFilter,
		limit = 30,
		minCosine?: number,
	): Array<{ id: string; similarity: number }> {
		if (!Number.isFinite(limit) || limit <= 0 || !vector.length) return [];
		limit = Math.min(200, Math.trunc(limit));
		const conditions = buildFilter({ ...filter, query: undefined });
		return this.vectorIndex.search(
			vector,
			`embedding_model=? AND embedding_dim=? AND embedding IS NOT NULL${conditions.sql}`,
			[model, vector.length, ...conditions.values],
			limit,
			minCosine ?? filter.min_similarity,
			filter.scope,
			filter.allow_index_writes ?? true,
			!filter.include_deleted &&
				!filter.deleted_only &&
				(filter.status ?? (filter.include_drafts ? "all" : "active")) === "active",
		);
	}

	setEmbedding(id: string, revision: number, vector: Float32Array, model: string): boolean {
		return (
			this.db
				.prepare(
					"UPDATE memories SET embedding=?,embedding_model=?,embedding_dim=? WHERE id=? AND revision=? AND deleted_at IS NULL AND status='active'",
				)
				.run(encode(vector), model, vector.length, id, revision).changes === 1
		);
	}

	async backup(path: string): Promise<unknown> {
		const target = resolve(path);
		if (existsSync(target)) throw new Error("Backup destination exists; refusing overwrite");
		const descriptor = openSync(target, "wx", 0o600);
		closeSync(descriptor);
		try {
			await this.db.backup(target);
		} catch (error) {
			unlinkSync(target);
			throw error;
		}
		if (process.platform !== "win32") chmodSync(target, 0o600);
		return target;
	}

	dbSize(): number {
		return dbBytes(this.db.name);
	}

	diagnostics(scope?: "project" | "global" | "all") {
		return {
			sqlite: this.db.prepare("SELECT sqlite_version() AS version").get() as { version: string },
			fts5: {
				enabled: this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='memories_fts'").get()
					? 1
					: 0,
			},
			schema_version: SCHEMA,
			vector_backend: this.vectorBackend,
			...this.vectorIndex.diagnostics(scope),
		};
	}

	prepareSq8(limit = 512, scope?: "project" | "global" | "all") {
		return this.vectorIndex.prepareSq8(limit, scope);
	}

	/** Opaque change token: native data_version tracks other connections; total_changes tracks this one. */
	changeVersion(): string {
		const external = this.db.pragma("data_version", { simple: true }) as number;
		const local = this.db.prepare("SELECT total_changes() AS n").get() as { n: number };
		return `${external}:${local.n}`;
	}
}
