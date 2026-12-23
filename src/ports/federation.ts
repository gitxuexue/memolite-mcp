import type { ListInput } from "../types.js";
import type {
	ConcreteScope,
	GraphNeighbor,
	MemoryContext,
	MemoryEdge,
	MemoryOrigin,
	Relation,
	Session,
	SessionInput,
	StorageFilter,
	StoragePort,
	StoreData,
	StoredMemory,
	UpdateData,
} from "./storage.js";

type Source = { storage: StoragePort; filter: StorageFilter };
type Located = { storage: StoragePort; memory: StoredMemory };

export interface FederationOptions {
	globalReadOnly?: boolean;
}

/** Merge independent ranked lists without pretending BM25 scores from separate corpora are comparable. */
function interleave<T>(lists: T[][], limit: number, identity: (value: T) => string): T[] {
	const output: T[] = [];
	const seen = new Set<string>();
	for (let index = 0; output.length < limit; index++) {
		let found = false;
		for (const list of lists) {
			const value = list[index];
			if (value === undefined) continue;
			found = true;
			const id = identity(value);
			if (!seen.has(id)) {
				seen.add(id);
				output.push(value);
				if (output.length >= limit) break;
			}
		}
		if (!found) break;
	}
	return output;
}

/**
 * One project store and an optional intentionally shared global store.
 * Each transaction is confined to ONE physical database: there is no distributed
 * atomicity claim, no automatic migration of local legacy globals, and no
 * shared-global lookup of project-scope rows in the shared database.
 */
export class FederatedStorage implements StoragePort {
	private active: StoragePort | undefined;
	private readonly global: StoragePort | undefined;
	private readonly readOnly: boolean;

	constructor(
		private readonly project: StoragePort,
		global?: StoragePort,
		options: FederationOptions = {},
	) {
		this.global = global === project ? undefined : global;
		this.readOnly = Boolean(this.global && options.globalReadOnly);
	}

	get vectorBackend(): "sqlite-vec" | "js" {
		return this.project.vectorBackend;
	}

	private origin(storage: StoragePort, memory: StoredMemory): MemoryOrigin {
		if (memory.scope === "project") return "project";
		return this.global && storage === this.global ? "global" : "legacy-global";
	}

	private annotate(storage: StoragePort, memory: StoredMemory): StoredMemory {
		return { ...memory, origin: this.origin(storage, memory) };
	}

	private target(scope: ConcreteScope): StoragePort {
		return scope === "global" && this.global ? this.global : this.project;
	}

	private writable(storage: StoragePort): void {
		if (storage === this.global && this.readOnly)
			throw new Error("Shared global storage is read-only");
		if (this.active && storage !== this.active)
			throw new Error(
				"Cross-database write rejected: transactions are scoped to one physical database",
			);
	}

	private sources(filter: StorageFilter = {}, restrictToTransaction = false): Source[] {
		const { origin, ...localFilter } = filter;
		const sources: Source[] = [];
		if (origin === "project") {
			if (filter.scope !== "global")
				sources.push({ storage: this.project, filter: { ...localFilter, scope: "project" } });
		} else if (origin === "legacy-global") {
			if (filter.scope !== "project")
				sources.push({ storage: this.project, filter: { ...localFilter, scope: "global" } });
		} else if (origin === "global") {
			if (this.global && filter.scope !== "project")
				sources.push({ storage: this.global, filter: { ...localFilter, scope: "global" } });
		} else {
			sources.push({ storage: this.project, filter: localFilter });
			if (this.global && filter.scope !== "project")
				sources.push({ storage: this.global, filter: { ...localFilter, scope: "global" } });
		}
		return restrictToTransaction && this.active
			? sources.filter((source) => source.storage === this.active)
			: sources;
	}

	transaction<T>(fn: () => T, scope?: ConcreteScope): T {
		const storage = scope === undefined ? (this.active ?? this.project) : this.target(scope);
		this.writable(storage);
		const previous = this.active;
		this.active = storage;
		try {
			return storage.transaction(fn);
		} finally {
			this.active = previous;
		}
	}

	private locate(id: string): Located | undefined {
		const local = this.project.get(id);
		const shared = this.global?.get(id);
		const permitted = shared?.scope === "global" ? shared : undefined;
		if (local && permitted)
			throw new Error("Ambiguous memory ID across local and global databases");
		if (local) return { storage: this.project, memory: local };
		if (permitted && this.global) return { storage: this.global, memory: permitted };
		return undefined;
	}

	get(id: string): StoredMemory | undefined {
		const found = this.locate(id);
		return found ? this.annotate(found.storage, found.memory) : undefined;
	}

	getByIds(ids: string[]): StoredMemory[] {
		if (!ids.length) return [];
		const rows = new Map<string, StoredMemory>();
		for (const memory of this.project.getByIds(ids))
			rows.set(memory.id, this.annotate(this.project, memory));
		if (this.global)
			for (const memory of this.global.getByIds(ids)) {
				if (memory.scope !== "global") continue;
				if (rows.has(memory.id))
					throw new Error("Ambiguous memory ID across local and global databases");
				rows.set(memory.id, this.annotate(this.global, memory));
			}
		return [...new Set(ids)].flatMap((id) => (rows.has(id) ? [rows.get(id)!] : []));
	}

	exact(input: StoreData): StoredMemory | undefined {
		const preferred = this.target(input.scope);
		const result = preferred.exact(input);
		if (result) return this.annotate(preferred, result);
		// Local copies keep their identity and provenance; they are not silently
		// copied to the shared database, where another project could see them.
		if (preferred !== this.project && !this.active) {
			const legacy = this.project.exact(input);
			if (legacy) return this.annotate(this.project, legacy);
		}
		return undefined;
	}

	create(
		input: StoreData,
		vector: Float32Array | null,
		model: string | null,
		id?: string,
	): StoredMemory {
		const storage = this.target(input.scope);
		this.writable(storage);
		if (id && this.locate(id))
			throw new Error("Memory ID already exists in another or this database");
		return this.annotate(storage, storage.create(input, vector, model, id));
	}

	update(input: UpdateData, vector?: Float32Array | null, model?: string | null): StoredMemory {
		const found = this.locate(input.id);
		if (!found) throw new Error("Memory not found");
		this.writable(found.storage);
		return this.annotate(found.storage, found.storage.update(input, vector, model));
	}

	deduplicate(input: StoreData): StoredMemory | undefined {
		const preferred = this.target(input.scope);
		this.writable(preferred);
		const result = preferred.deduplicate(input);
		if (result) return this.annotate(preferred, result);
		if (preferred !== this.project && !this.active) {
			const legacy = this.project.deduplicate(input);
			if (legacy) return this.annotate(this.project, legacy);
		}
		return undefined;
	}

	private mutateId(id: string, fn: (storage: StoragePort) => boolean): boolean {
		const located = this.locate(id);
		if (!located) return false;
		this.writable(located.storage);
		return fn(located.storage);
	}

	delete(id: string): boolean {
		return this.mutateId(id, (storage) => storage.delete(id));
	}
	softDelete(id: string, expectedRevision?: number): boolean {
		return this.mutateId(id, (storage) => storage.softDelete(id, expectedRevision));
	}
	restore(id: string, expectedRevision?: number): boolean {
		return this.mutateId(id, (storage) => storage.restore(id, expectedRevision));
	}
	purge(id: string, expectedRevision?: number): boolean {
		return this.mutateId(id, (storage) => storage.purge(id, expectedRevision));
	}
	confirmDraft(id: string, expectedRevision?: number): StoredMemory {
		const found = this.locate(id);
		if (!found) throw new Error("Memory not found");
		this.writable(found.storage);
		return this.annotate(found.storage, found.storage.confirmDraft(id, expectedRevision));
	}

	touch(ids: string[]): void {
		const local = new Set(this.project.getByIds(ids).map((memory) => memory.id));
		const global = new Set(
			this.global
				?.getByIds(ids)
				.filter((memory) => memory.scope === "global")
				.map((memory) => memory.id) ?? [],
		);
		for (const id of global)
			if (local.has(id)) throw new Error("Ambiguous memory ID across local and global databases");
		if (local.size) this.writable(this.project);
		if (this.global && global.size && !this.readOnly) this.writable(this.global);
		if (local.size) this.project.touch([...local]);
		// Retrieval remains read-only for an explicitly read-only shared database.
		if (this.global && global.size && !this.readOnly) this.global.touch([...global]);
	}

	list(input: ListInput & StorageFilter): StoredMemory[] {
		if (input.limit <= 0) return [];
		const size = Math.min(500, Math.max(1, input.limit));
		const cursors = this.sources(input).map((source) => ({
			...source,
			queue: [] as StoredMemory[],
			offset: 0,
			end: false,
		}));
		const compare = (a: StoredMemory, b: StoredMemory) => {
			let key = 0;
			if (input.sortBy === "importance") key = b.importance - a.importance;
			if (input.sortBy === "access_count") key = b.access_count - a.access_count;
			return key || b.updated_at - a.updated_at || a.id.localeCompare(b.id);
		};
		const fill = (cursor: (typeof cursors)[number]) => {
			if (cursor.queue.length || cursor.end) return;
			const page = cursor.storage.list({
				...input,
				...cursor.filter,
				origin: undefined,
				limit: size,
				offset: cursor.offset,
			} as ListInput & StorageFilter);
			cursor.offset += page.length;
			cursor.end = page.length < size;
			cursor.queue = page.map((memory) => this.annotate(cursor.storage, memory));
		};
		const results: StoredMemory[] = [];
		let consumed = 0;
		// Merge sorted pages using bounded queues, rather than materializing all
		// memories or independently applying OFFSET (which loses global order).
		while (results.length < input.limit) {
			for (const cursor of cursors) fill(cursor);
			const winner = cursors
				.filter((cursor) => cursor.queue.length)
				.sort((a, b) => compare(a.queue[0]!, b.queue[0]!))[0];
			if (!winner) break;
			const next = winner.queue.shift()!;
			if (consumed++ >= input.offset) results.push(next);
		}
		return results;
	}

	count(filter: StorageFilter = {}): number {
		return this.sources(filter).reduce(
			(sum, source) => sum + source.storage.count(source.filter),
			0,
		);
	}

	graphList(input: ListInput & StorageFilter) {
		const nodes = this.list(input);
		const selected = nodes.map((node) => node.id);
		return {
			nodes,
			edges: this.edges(selected, 1000, { ...input, induced_edges: true }),
			total: this.count(input),
			offset: input.offset,
			limit: input.limit,
		};
	}

	keyword(query: string, filter: StorageFilter, limit = 30): string[] {
		const sources = this.sources(filter, true);
		return interleave(
			sources.map((source) => source.storage.keyword(query, source.filter, limit)),
			limit,
			(id) => id,
		);
	}

	semantic(
		vector: Float32Array,
		model: string,
		filter: StorageFilter,
		limit = 30,
		minCosine?: number,
	) {
		const merged = this.sources(filter, true)
			.flatMap((source) =>
				source.storage.semantic(
					vector,
					model,
					{
						...source.filter,
						allow_index_writes:
							source.filter.allow_index_writes !== false &&
							!(source.storage === this.global && this.readOnly),
					},
					limit,
					minCosine,
				),
			)
			.sort((a, b) => b.similarity - a.similarity || a.id.localeCompare(b.id));
		return interleave([merged], limit, (hit) => hit.id);
	}

	history(id: string) {
		return this.locate(id)?.storage.history(id) ?? [];
	}

	recent(filter: StorageFilter = {}): StoredMemory[] {
		return this.sources(filter)
			.flatMap((source) =>
				source.storage.recent(source.filter).map((row) => this.annotate(source.storage, row)),
			)
			.sort((a, b) => b.updated_at - a.updated_at || a.id.localeCompare(b.id))
			.slice(0, 10);
	}

	exportRows(filter: StorageFilter = {}): StoredMemory[] {
		return this.sources(filter)
			.flatMap((source) =>
				source.storage.exportRows(source.filter).map((row) => this.annotate(source.storage, row)),
			)
			.sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id));
	}

	stats(filter: StorageFilter = {}) {
		const sources = this.sources(filter);
		const results = sources.map((source) => source.storage.stats(source.filter));
		const origins = new Map<MemoryOrigin, number>();
		for (let index = 0; index < sources.length; index++) {
			const source = sources[index]!;
			for (const row of results[index]!.scopes) {
				const origin: MemoryOrigin =
					source.storage === this.global
						? "global"
						: row.scope === "global"
							? "legacy-global"
							: "project";
				origins.set(origin, (origins.get(origin) ?? 0) + row.count);
			}
		}
		const count = (field: string) =>
			results.reduce((sum, stats) => sum + Number(stats[field] ?? 0), 0);
		const groups = <K extends "category" | "scope" | "namespace">(
			field: K,
			listKey: string,
		): Array<Record<K, string> & { count: number }> => {
			const aggregate = new Map<string, number>();
			for (const stats of results)
				for (const item of (stats[listKey] ?? []) as Array<Record<K, string> & { count: number }>)
					aggregate.set(item[field], (aggregate.get(item[field]) ?? 0) + item.count);
			return Array.from(aggregate.entries())
				.map(
					([name, value]) =>
						({ [field]: name, count: value }) as Record<K, string> & { count: number },
				)
				.sort((a, b) => a[field].localeCompare(b[field]));
		};
		return {
			total: count("total"),
			embedded: count("embedded"),
			expired: count("expired"),
			superseded: count("superseded"),
			drafts: count("drafts"),
			deleted: count("deleted"),
			visible: count("visible"),
			categories: groups("category", "categories"),
			scopes: groups("scope", "scopes"),
			namespaces: groups("namespace", "namespaces"),
			origins: [...origins.entries()]
				.map(([origin, count]) => ({ origin, count }))
				.sort((a, b) => a.origin.localeCompare(b.origin)),
			edges: count("edges"),
			sessions: count("sessions"),
			vector_backend: this.vectorBackend,
			federated: Boolean(this.global),
			global_readonly: this.readOnly,
		};
	}

	missingCount(model: string, filter: StorageFilter = {}): number {
		return this.sources(filter)
			.filter((source) => source.storage !== this.global || !this.readOnly)
			.reduce((sum, source) => sum + source.storage.missingCount(model, source.filter), 0);
	}

	missing(model: string, limit: number, filter: StorageFilter = {}) {
		const sources = this.sources(filter).filter(
			(source) => source.storage !== this.global || !this.readOnly,
		);
		return interleave(
			sources.map((source) => source.storage.missing(model, limit, source.filter)),
			limit,
			(row) => row.id,
		);
	}

	setEmbedding(id: string, revision: number, vector: Float32Array, model: string): boolean {
		const found = this.locate(id);
		if (!found || (found.storage === this.global && this.readOnly)) return false;
		this.writable(found.storage);
		return found.storage.setEmbedding(id, revision, vector, model);
	}

	private relationStore(fromId: string, toId: string): Located {
		const from = this.locate(fromId);
		const to = this.locate(toId);
		if (!from || !to) throw new Error("Memory not found");
		if (from.storage !== to.storage)
			throw new Error("Cross-database graph links are not supported");
		// Cross-scope links from older local databases remain physically intact,
		// but new cross-scope linking is deliberately not introduced.
		if (from.memory.scope !== to.memory.scope)
			throw new Error("Cannot create a relation between project and global memory");
		this.writable(from.storage);
		return from;
	}

	link(fromId: string, toId: string, relation: Relation): MemoryEdge {
		const found = this.relationStore(fromId, toId);
		return {
			...found.storage.link(fromId, toId, relation),
			origin: this.origin(found.storage, found.memory),
		};
	}

	unlink(fromId: string, toId: string, relation: Relation): boolean {
		const from = this.locate(fromId);
		const to = this.locate(toId);
		if (!from || !to) return false;
		if (from.storage !== to.storage)
			throw new Error("Cross-database graph links are not supported");
		this.writable(from.storage);
		return from.storage.unlink(fromId, toId, relation);
	}

	edges(ids?: string[], limit = 300, filter: StorageFilter = {}): MemoryEdge[] {
		const merged = this.sources(filter).flatMap((source) =>
			source.storage.edges(ids, limit, source.filter).map((edge) => ({
				...edge,
				origin: (source.storage === this.global
					? "global"
					: source.filter.scope === "global"
						? "legacy-global"
						: "project") as MemoryOrigin,
			})),
		);
		return merged
			.sort(
				(a, b) =>
					b.created_at - a.created_at ||
					a.from_id.localeCompare(b.from_id) ||
					a.to_id.localeCompare(b.to_id) ||
					a.relation.localeCompare(b.relation),
			)
			.slice(0, limit);
	}

	hasEdges(filter: StorageFilter = {}) {
		return this.sources(filter).some((source) => source.storage.hasEdges?.(source.filter) ?? true);
	}

	graphNeighbors(
		ids: string[],
		depth = 1,
		limit = 30,
		filter: StorageFilter = {},
	): GraphNeighbor[] {
		const merged = this.sources(filter).flatMap((source) =>
			source.storage.graphNeighbors(ids, depth, limit, source.filter),
		);
		return interleave(
			[merged.sort((a, b) => a.depth - b.depth || a.id.localeCompare(b.id))],
			limit,
			(row) => row.id,
		);
	}

	context(id: string, limit = 20): MemoryContext {
		const found = this.locate(id);
		if (!found) throw new Error("Memory not found");
		const result = found.storage.context(id, limit);
		const annotate = (rows: StoredMemory[]) =>
			rows
				.filter((row) => row.scope === found.memory.scope)
				.map((row) => this.annotate(found.storage, row));
		return {
			neighbors: annotate(result.neighbors),
			edges: result.edges.map((edge) => ({
				...edge,
				origin: this.origin(found.storage, found.memory),
			})),
			timeline: annotate(result.timeline),
		};
	}

	ensureSession(input: SessionInput): Session {
		const storage = this.target(input.scope ?? "project");
		this.writable(storage);
		return storage.ensureSession(input);
	}
	attachSession(sessionId: string, memoryId: string): void {
		const found = this.locate(memoryId);
		if (!found) throw new Error("Memory not found");
		this.writable(found.storage);
		// Never copy a project's session/workspace into the shared database.
		found.storage.attachSession(sessionId, memoryId);
	}
	sessions(limit = 100, scope: ConcreteScope | "all" = "project"): Session[] {
		if (scope === "project" || !this.global) return this.project.sessions(limit);
		if (scope === "global") return this.global.sessions(limit, "global");
		return [...this.project.sessions(limit), ...this.global.sessions(limit, "global")]
			.sort((a, b) => b.started_at - a.started_at || a.id.localeCompare(b.id))
			.slice(0, limit);
	}

	/** One consistent SQLite backup only. Global backups are explicitly selected. */
	backup(path: string, scope: ConcreteScope = "project"): Promise<unknown> {
		return this.target(scope).backup(path);
	}
	dbSize(): number {
		return this.project.dbSize() + (this.global?.dbSize() ?? 0);
	}
	prepareSq8(limit = 512, scope?: ConcreteScope | "all") {
		const results: import("./storage.js").Sq8Preparation[] = this.sources({ scope }).map(
			(source) => {
				if (source.storage === this.global && this.readOnly) {
					const d = source.storage.diagnostics(source.filter.scope);
					return {
						enabled: Boolean(d.sq8_enabled),
						indexed: d.sq8_indexed ?? 0,
						missing: d.sq8_missing ?? 0,
						processed: 0,
						status: d.sq8_enabled ? (d.sq8_missing === 0 ? "ready" : "fallback") : "disabled",
						reason: "Shared global index is read-only; no warm-up performed",
					};
				}
				return (
					source.storage.prepareSq8?.(limit, source.filter.scope) ?? {
						enabled: false,
						indexed: 0,
						missing: 0,
						processed: 0,
						status: "disabled",
						reason: "Storage adapter does not implement SQ8",
					}
				);
			},
		);
		const enabled = results.some((result) => result.enabled);
		const status: "disabled" | "warming" | "ready" | "fallback" = !enabled
			? "disabled"
			: results.some((result) => result.status === "fallback")
				? "fallback"
				: results.some((result) => result.status === "warming")
					? "warming"
					: "ready";
		return {
			enabled,
			status,
			indexed: results.reduce((sum, r) => sum + r.indexed, 0),
			missing: results.reduce((sum, r) => sum + r.missing, 0),
			processed: results.reduce((sum, r) => sum + r.processed, 0),
			reason: results.find((r) => r.reason)?.reason,
		};
	}
	changeVersion(): string {
		return `${this.project.changeVersion?.() ?? "unsupported"}|${this.global?.changeVersion?.() ?? "none"}`;
	}
	diagnostics(scope?: ConcreteScope | "all") {
		const project = this.project.diagnostics(scope);
		const global = scope === "project" ? null : (this.global?.diagnostics("global") ?? null);
		const status: "disabled" | "warming" | "ready" | "fallback" =
			!global || global.sq8_status === "disabled"
				? (project.sq8_status ?? "disabled")
				: project.sq8_status === "fallback" || global.sq8_status === "fallback"
					? "fallback"
					: project.sq8_status === "warming" || global.sq8_status === "warming"
						? "warming"
						: "ready";
		return {
			...project,
			sq8_enabled: Boolean(project.sq8_enabled || global?.sq8_enabled),
			sq8_status: status,
			sq8_indexed: (project.sq8_indexed ?? 0) + (global?.sq8_indexed ?? 0),
			sq8_missing: (project.sq8_missing ?? 0) + (global?.sq8_missing ?? 0),
			sq8_reason: project.sq8_reason ?? global?.sq8_reason ?? null,
			sq8_coarse_backend:
				global && project.sq8_coarse_backend !== global.sq8_coarse_backend
					? ("mixed" as const)
					: project.sq8_coarse_backend,
			sq8_readiness_cache_hits:
				(project.sq8_readiness_cache_hits ?? 0) + (global?.sq8_readiness_cache_hits ?? 0),
			sq8_readiness_cache_entries:
				(project.sq8_readiness_cache_entries ?? 0) + (global?.sq8_readiness_cache_entries ?? 0),
			vector_strategy:
				global && project.vector_strategy !== global.vector_strategy
					? ("mixed" as const)
					: project.vector_strategy,
			federated: Boolean(this.global),
			global_readonly: this.readOnly,
			stores: { project, global },
		};
	}
}
