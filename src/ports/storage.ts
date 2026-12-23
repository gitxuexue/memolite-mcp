import type { Filter, ListInput, Memory, StoreInput, UpdateInput } from "../types.js";

/** Storage metadata is independent of the protocol or embedding runtime. */
export type MemoryStatus = "draft" | "active";
export type MemoryOrigin = "project" | "global" | "legacy-global";
export type ConcreteScope = "project" | "global";
export interface MemoryMetadata {
	status?: MemoryStatus;
	origin?: MemoryOrigin;
	title?: string;
	namespace?: string;
	token_count?: number;
	valid_from?: number | null;
	valid_until?: number | null;
	superseded_by?: string | null;
	deleted_at?: number | null;
	confidence?: number;
	file_path?: string | null;
	git_commit?: string | null;
	source_ref?: string | null;
	session_id?: string | null;
}

export type StoredMemory = Memory & MemoryMetadata;
export type StoreData = StoreInput & MemoryMetadata;
export type UpdateData = UpdateInput & MemoryMetadata;
export type StorageFilter = Filter & {
	namespace?: string;
	include_superseded?: boolean;
	include_expired?: boolean;
	include_deleted?: boolean;
	include_drafts?: boolean;
	deleted_only?: boolean;
	status?: MemoryStatus | "all";
	query?: string;
	induced_edges?: boolean;
	min_similarity?: number;
	/** Internal policy: read-only callers may use an existing index, never warm it. */
	allow_index_writes?: boolean;
};

export const relations = ["supersedes", "contradicts", "relates_to", "fixed_by"] as const;
export type Relation = (typeof relations)[number];

export interface MemoryEdge {
	origin?: MemoryOrigin;
	from_id: string;
	to_id: string;
	relation: Relation;
	created_at: number;
}

export interface GraphNeighbor {
	origin?: MemoryOrigin;
	id: string;
	depth: number;
	via: Relation;
}

export interface SessionInput {
	scope?: ConcreteScope;
	id: string;
	agent_name: string;
	workspace: string;
	summary?: string | null;
	started_at?: number;
	ended_at?: number | null;
}

export interface Session extends SessionInput {
	summary: string | null;
	started_at: number;
	ended_at: number | null;
}

export interface MemoryContext {
	neighbors: StoredMemory[];
	edges: MemoryEdge[];
	timeline: StoredMemory[];
}

export interface Sq8Preparation {
	enabled: boolean;
	indexed: number;
	missing: number;
	processed: number;
	status: "disabled" | "warming" | "ready" | "fallback";
	reason?: string;
}
export interface VectorIndexPort {
	readonly vectorBackend: "sqlite-vec" | "js";
	semantic(
		vector: Float32Array,
		model: string,
		filter: StorageFilter,
		limit?: number,
		minCosine?: number,
	): Array<{ id: string; similarity: number }>;
	prepareSq8?(limit?: number, scope?: ConcreteScope | "all"): Sq8Preparation;
	missingCount(model: string, filter?: StorageFilter): number;
	missing(
		model: string,
		limit: number,
		filter?: StorageFilter,
	): Array<{ id: string; content: string; revision: number }>;
	setEmbedding(id: string, revision: number, vector: Float32Array, model: string): boolean;
}

export interface GraphStorePort {
	hasEdges?(filter?: StorageFilter): boolean;
	link(fromId: string, toId: string, relation: Relation): MemoryEdge;
	unlink(fromId: string, toId: string, relation: Relation): boolean;
	edges(ids?: string[], limit?: number, filter?: StorageFilter): MemoryEdge[];
	graphNeighbors(
		ids: string[],
		depth?: number,
		limit?: number,
		filter?: StorageFilter,
	): GraphNeighbor[];
	context(id: string, limit?: number): MemoryContext;
}

export interface StoragePort extends VectorIndexPort, GraphStorePort {
	transaction<T>(fn: () => T, scope?: ConcreteScope): T;
	get(id: string): StoredMemory | undefined;
	getByIds(ids: string[]): StoredMemory[];
	exact(input: StoreData): StoredMemory | undefined;
	create(
		input: StoreData,
		vector: Float32Array | null,
		model: string | null,
		id?: string,
	): StoredMemory;
	update(input: UpdateData, vector?: Float32Array | null, model?: string | null): StoredMemory;
	deduplicate(input: StoreData): StoredMemory | undefined;
	/** Legacy hard-delete API; public service must use softDelete. */
	delete(id: string): boolean;
	softDelete(id: string, expectedRevision?: number): boolean;
	restore(id: string, expectedRevision?: number): boolean;
	purge(id: string, expectedRevision?: number): boolean;
	confirmDraft(id: string, expectedRevision?: number): StoredMemory;
	touch(ids: string[]): void;
	list(input: ListInput & StorageFilter): StoredMemory[];
	count(filter?: StorageFilter): number;
	graphList(input: ListInput & StorageFilter): {
		nodes: StoredMemory[];
		edges: MemoryEdge[];
		total: number;
		offset: number;
		limit: number;
	};
	keyword(query: string, filter: StorageFilter, limit?: number): string[];
	history(id: string): Array<{ revision: number; snapshot: unknown; changed_at: number }>;
	recent(filter?: StorageFilter): StoredMemory[];
	exportRows(filter?: StorageFilter): StoredMemory[];
	stats(filter?: StorageFilter): Record<string, unknown> & {
		total: number;
		embedded: number;
		categories: Array<{ category: string; count: number }>;
		scopes: Array<{ scope: string; count: number }>;
	};
	ensureSession(input: SessionInput): Session;
	attachSession(sessionId: string, memoryId: string): void;
	sessions(limit?: number, scope?: ConcreteScope | "all"): Session[];
	backup(path: string, scope?: ConcreteScope): Promise<unknown>;
	dbSize(): number;
	changeVersion?(): string;
	diagnostics(scope?: ConcreteScope | "all"): {
		sqlite: { version: string };
		fts5: { enabled: number };
		schema_version: number;
		vector_backend: "sqlite-vec" | "js";
		vector_strategy?: "native-exact" | "js-exact" | "sq8" | "mixed";
		native_backend?: "sqlite-vec" | "js";
		sq8_enabled?: boolean;
		sq8_status?: Sq8Preparation["status"];
		sq8_indexed?: number;
		sq8_missing?: number;
		sq8_reason?: string | null;
		sq8_coarse_backend?: "sqlite-vec-int8" | "js-int8" | "mixed" | null;
		sq8_readiness_cache_hits?: number;
		sq8_readiness_cache_entries?: number;
	};
}
