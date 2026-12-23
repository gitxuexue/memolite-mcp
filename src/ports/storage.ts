import type { Filter, ListInput, Memory, StoreInput, UpdateInput } from "../types.js";

/** Storage metadata is independent of the protocol or embedding runtime. */
export interface MemoryMetadata {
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
};

export const relations = ["supersedes", "contradicts", "relates_to", "fixed_by"] as const;
export type Relation = (typeof relations)[number];

export interface MemoryEdge {
	from_id: string;
	to_id: string;
	relation: Relation;
	created_at: number;
}

export interface GraphNeighbor {
	id: string;
	depth: number;
	via: Relation;
}

export interface SessionInput {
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

export interface VectorIndexPort {
	readonly vectorBackend: "sqlite-vec" | "js";
	semantic(
		vector: Float32Array,
		model: string,
		filter: StorageFilter,
		limit?: number,
	): Array<{ id: string; similarity: number }>;
	missingCount(model: string): number;
	missing(model: string, limit: number): Array<{ id: string; content: string; revision: number }>;
	setEmbedding(id: string, revision: number, vector: Float32Array, model: string): boolean;
}

export interface GraphStorePort {
	link(fromId: string, toId: string, relation: Relation): MemoryEdge;
	unlink(fromId: string, toId: string, relation: Relation): boolean;
	edges(ids?: string[], limit?: number): MemoryEdge[];
	graphNeighbors(ids: string[], depth?: number, limit?: number): GraphNeighbor[];
	context(id: string, limit?: number): MemoryContext;
}

export interface StoragePort extends VectorIndexPort, GraphStorePort {
	transaction<T>(fn: () => T): T;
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
	delete(id: string): boolean;
	touch(ids: string[]): void;
	list(input: ListInput & StorageFilter): StoredMemory[];
	keyword(query: string, filter: StorageFilter, limit?: number): string[];
	history(id: string): Array<{ revision: number; snapshot: unknown; changed_at: number }>;
	recent(): StoredMemory[];
	exportRows(): StoredMemory[];
	stats(): Record<string, unknown> & {
		total: number;
		embedded: number;
		categories: unknown[];
		scopes: unknown[];
	};
	ensureSession(input: SessionInput): Session;
	attachSession(sessionId: string, memoryId: string): void;
	sessions(limit?: number): Session[];
	backup(path: string): Promise<unknown>;
	dbSize(): number;
	diagnostics(): {
		sqlite: { version: string };
		fts5: { enabled: number };
		schema_version: number;
		vector_backend: "sqlite-vec" | "js";
	};
}
