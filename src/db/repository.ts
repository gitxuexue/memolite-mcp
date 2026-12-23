import type Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, openSync, closeSync, unlinkSync, chmodSync } from "node:fs";
import { resolve } from "node:path";
import type { ListInput } from "../types.js";
import type {
	GraphNeighbor,
	MemoryContext,
	MemoryEdge,
	Relation,
	Session,
	SessionInput,
	StorageFilter,
	StoragePort,
	StoreData,
	StoredMemory,
	UpdateData,
} from "../ports/storage.js";
import { relations } from "../ports/storage.js";
import { lexicalText, queryTiers } from "../utils/fts-sanitize.js";
import { encode } from "../engine/vector.js";
import { dbBytes, defaultTitle, estimateTokens, SCHEMA } from "./client.js";
import { PortableVectorIndex } from "./vector-index.js";

type Row = Omit<StoredMemory, "tags"> & {
	tags: string;
	embedding: Buffer | null;
	embedding_model: string | null;
	embedding_dim: number | null;
	hash: string;
	lexical: string;
	title: string;
	namespace: string;
	token_count: number;
	valid_from: number | null;
	valid_until: number | null;
	superseded_by: string | null;
	deleted_at: number | null;
	confidence: number;
	file_path: string | null;
	git_commit: string | null;
	source_ref: string | null;
};

type PublicRow = Omit<Row, "embedding" | "embedding_model" | "embedding_dim" | "hash" | "lexical">;

const publicColumns = (alias: string): string =>
	[
		"id",
		"content",
		"category",
		"tags",
		"scope",
		"importance",
		"access_count",
		"created_at",
		"updated_at",
		"last_accessed_at",
		"revision",
		"title",
		"namespace",
		"token_count",
		"valid_from",
		"valid_until",
		"superseded_by",
		"deleted_at",
		"confidence",
		"file_path",
		"git_commit",
		"source_ref",
	]
		.map((column) => `${alias}.${column}`)
		.join(", ");

export const contentHash = (content: string) =>
	createHash("sha256").update(content.trim()).digest("hex");

export const cleanTags = (tags: string[]) =>
	[...new Set(tags.map((tag) => tag.trim()).filter(Boolean))].slice(0, 10);

function publicRow(row: Row | PublicRow): StoredMemory {
	// Do not expose the vector payload or internal search columns in API responses.
	const { tags, ...data } = row;
	const clean = { ...data } as Partial<Row>;
	delete clean.embedding;
	delete clean.embedding_model;
	delete clean.embedding_dim;
	delete clean.hash;
	delete clean.lexical;
	return { ...clean, tags: JSON.parse(tags) as string[] } as StoredMemory;
}

function buildFilter(filter: StorageFilter, alias = "", options = { temporal: true }) {
	const prefix = alias ? alias + "." : "";
	const conditions: string[] = [];
	const values: Array<string | number> = [];
	if (filter.category) {
		conditions.push(prefix + "category=?");
		values.push(filter.category);
	}
	if (filter.scope && filter.scope !== "all") {
		conditions.push(prefix + "scope=?");
		values.push(filter.scope);
	}
	if (filter.namespace) {
		conditions.push(prefix + "namespace=?");
		values.push(filter.namespace);
	}
	if (!filter.include_deleted) conditions.push(prefix + "deleted_at IS NULL");
	if (!filter.include_superseded) conditions.push(prefix + "superseded_by IS NULL");
	if (options.temporal && !filter.include_expired) {
		const now = Date.now();
		conditions.push(`(${prefix}valid_from IS NULL OR ${prefix}valid_from<=?)`);
		conditions.push(`(${prefix}valid_until IS NULL OR ${prefix}valid_until>?)`);
		values.push(now, now);
	}
	return { sql: conditions.length ? " AND " + conditions.join(" AND ") : "", values };
}

/** SQLite adapter: the memory service operates on StoragePort, not a database handle. */
export class Repository implements StoragePort {
	private readonly vectorIndex: PortableVectorIndex;

	constructor(readonly db: Database.Database) {
		this.vectorIndex = new PortableVectorIndex(db);
	}

	get vectorBackend(): "sqlite-vec" | "js" {
		return this.vectorIndex.backend;
	}

	transaction<T>(fn: () => T): T {
		return this.db.transaction(fn).immediate();
	}

	row(id: string): Row | undefined {
		return this.db.prepare("SELECT * FROM memories WHERE id=?").get(id) as Row | undefined;
	}

	get(id: string): StoredMemory | undefined {
		const row = this.db
			.prepare(`SELECT ${publicColumns("m")},
      (SELECT session_id FROM session_memories WHERE memory_id=m.id ORDER BY session_id LIMIT 1) AS session_id
      FROM memories m WHERE m.id=?`)
			.get(id) as PublicRow | undefined;
		return row ? publicRow(row) : undefined;
	}

	/** Batch hydrate ranked candidates in a single statement; excludes vector blobs. */
	getByIds(ids: string[]): StoredMemory[] {
		if (!ids.length) return [];
		const rows = this.db
			.prepare(`SELECT ${publicColumns("m")},
      (SELECT session_id FROM session_memories WHERE memory_id=m.id ORDER BY session_id LIMIT 1) AS session_id
      FROM json_each(?) AS ids JOIN memories m ON m.id=ids.value
      ORDER BY CAST(ids.key AS INTEGER)`)
			.all(JSON.stringify([...new Set(ids)])) as PublicRow[];
		return rows.map(publicRow);
	}

	exact(input: StoreData): StoredMemory | undefined {
		const row = this.db
			.prepare(`SELECT ${publicColumns("m")} FROM memories m
      WHERE m.namespace=? AND m.scope=? AND m.category=? AND m.hash=? AND m.deleted_at IS NULL`)
			.get(input.namespace ?? "default", input.scope, input.category, contentHash(input.content)) as
			| PublicRow
			| undefined;
		return row ? publicRow(row) : undefined;
	}

	private archive(row: Row): void {
		this.db
			.prepare("INSERT INTO revisions(memory_id,revision,snapshot,changed_at) VALUES(?,?,?,?)")
			.run(row.id, row.revision, JSON.stringify(publicRow(row)), Date.now());
	}

	create(
		input: StoreData,
		vector: Float32Array | null,
		model: string | null,
		explicitId?: string,
	): StoredMemory {
		if (
			explicitId !== undefined &&
			!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(explicitId)
		) {
			throw new Error("Imported memory id must be a UUID");
		}
		return this.transaction(() => {
			const id = explicitId ?? randomUUID();
			const now = Date.now();
			const title = input.title ?? defaultTitle(input.content);
			const tokenCount = estimateTokens(input.content);
			this.db
				.prepare(`INSERT INTO memories(
        id,content,lexical,hash,category,tags,scope,importance,embedding,embedding_model,embedding_dim,
        created_at,updated_at,last_accessed_at,title,namespace,token_count,valid_from,valid_until,
        superseded_by,deleted_at,confidence,file_path,git_commit,source_ref
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
				.run(
					id,
					input.content,
					lexicalText(input.content + "\n" + title),
					contentHash(input.content),
					input.category,
					JSON.stringify(cleanTags(input.tags)),
					input.scope,
					input.importance,
					vector ? encode(vector) : null,
					vector ? model : null,
					vector?.length ?? null,
					now,
					now,
					now,
					title,
					input.namespace ?? "default",
					tokenCount,
					input.valid_from ?? null,
					input.valid_until ?? null,
					input.superseded_by ?? null,
					null,
					input.confidence ?? 1,
					input.file_path ?? null,
					input.git_commit ?? null,
					input.source_ref ?? null,
				);
			if (input.session_id) this.attachSession(input.session_id, id);
			return this.get(id)!;
		});
	}

	update(input: UpdateData, vector?: Float32Array | null, model?: string | null): StoredMemory {
		return this.transaction(() => {
			const row = this.row(input.id);
			if (!row) throw new Error("Memory not found");
			if (input.expected_revision !== undefined && row.revision !== input.expected_revision) {
				throw new Error("Revision conflict; retrieve the current memory before updating");
			}
			if (
				input.namespace &&
				input.namespace !== row.namespace &&
				this.db
					.prepare("SELECT 1 FROM memory_edges WHERE from_id=? OR to_id=? LIMIT 1")
					.get(row.id, row.id)
			) {
				throw new Error(
					"Cannot change the namespace of a linked memory; remove its relations first",
				);
			}
			const content = input.content ?? row.content;
			const changed = content !== row.content;
			// Replace auto-generated title when content changes, but retain explicit titles.
			const title =
				input.title ??
				(changed && row.title === defaultTitle(row.content) ? defaultTitle(content) : row.title);
			const tags = cleanTags(input.tags ?? (JSON.parse(row.tags) as string[]));
			const embedding = changed ? (vector ? encode(vector) : null) : row.embedding;
			const embeddingModel = changed ? (vector ? (model ?? null) : null) : row.embedding_model;
			const embeddingDim = changed ? (vector?.length ?? null) : row.embedding_dim;
			const value = <T>(next: T | undefined, previous: T): T =>
				next === undefined ? previous : next;

			this.archive(row);
			this.db
				.prepare(`UPDATE memories SET content=?, lexical=?, hash=?, category=?, tags=?, importance=?,
        embedding=?, embedding_model=?, embedding_dim=?, updated_at=?, revision=revision+1,
        title=?, namespace=?, token_count=?, valid_from=?, valid_until=?, superseded_by=?, deleted_at=?,
        confidence=?, file_path=?, git_commit=?, source_ref=? WHERE id=?`)
				.run(
					content,
					lexicalText(content + "\n" + title),
					contentHash(content),
					input.category ?? row.category,
					JSON.stringify(tags),
					input.importance ?? row.importance,
					embedding,
					embeddingModel,
					embeddingDim,
					Date.now(),
					title,
					input.namespace ?? row.namespace,
					changed ? estimateTokens(content) : row.token_count,
					value(input.valid_from, row.valid_from),
					value(input.valid_until, row.valid_until),
					value(input.superseded_by, row.superseded_by),
					value(input.deleted_at, row.deleted_at),
					input.confidence ?? row.confidence,
					value(input.file_path, row.file_path),
					value(input.git_commit, row.git_commit),
					value(input.source_ref, row.source_ref),
					row.id,
				);
			if (input.session_id) this.attachSession(input.session_id, row.id);
			return this.get(row.id)!;
		});
	}

	deduplicate(input: StoreData): StoredMemory | undefined {
		return this.transaction(() => {
			const found = this.exact(input);
			if (!found) return undefined;
			const tags = cleanTags([...found.tags, ...input.tags]);
			const importance = Math.max(found.importance, input.importance);
			const metadata: Partial<UpdateData> = {};
			// The new source is traceable without replacing an existing deliberate anchor.
			if (!found.source_ref && input.source_ref) metadata.source_ref = input.source_ref;
			if (!found.file_path && input.file_path) metadata.file_path = input.file_path;
			if (!found.git_commit && input.git_commit) metadata.git_commit = input.git_commit;
			if (found.title === defaultTitle(found.content) && input.title && input.title !== found.title)
				metadata.title = input.title;
			if (input.session_id) this.attachSession(input.session_id, found.id);
			if (
				JSON.stringify(tags) === JSON.stringify(found.tags) &&
				importance === found.importance &&
				!Object.keys(metadata).length
			) {
				this.db.prepare("UPDATE memories SET updated_at=? WHERE id=?").run(Date.now(), found.id);
				return this.get(found.id)!;
			}
			return this.update({ id: found.id, tags, importance, ...metadata });
		});
	}

	delete(id: string): boolean {
		return this.transaction(() => {
			const affected = this.db
				.prepare("SELECT id FROM memories WHERE superseded_by=?")
				.all(id) as Array<{ id: string }>;
			const deleted = this.db.prepare("DELETE FROM memories WHERE id=?").run(id).changes === 1;
			const reconcile =
				this.db.prepare(`UPDATE memories SET superseded_by=(SELECT from_id FROM memory_edges WHERE to_id=? AND relation='supersedes'
        ORDER BY created_at DESC,from_id LIMIT 1) WHERE id=?`);
			if (deleted) for (const row of affected) reconcile.run(row.id, row.id);
			return deleted;
		});
	}

	touch(ids: string[]): void {
		if (!ids.length) return;
		this.db
			.prepare(
				"UPDATE memories SET access_count=access_count+1,last_accessed_at=? WHERE id IN (SELECT value FROM json_each(?))",
			)
			.run(Date.now(), JSON.stringify([...new Set(ids)]));
	}

	list(input: ListInput & StorageFilter): StoredMemory[] {
		const filter = buildFilter(input, "m");
		const sort = {
			updated_at: "m.updated_at DESC",
			importance: "m.importance DESC,m.updated_at DESC",
			access_count: "m.access_count DESC,m.updated_at DESC",
		}[input.sortBy];
		return (
			this.db
				.prepare(`SELECT ${publicColumns("m")} FROM memories m WHERE 1=1${filter.sql}
      ORDER BY ${sort},m.id LIMIT ? OFFSET ?`)
				.all(...filter.values, input.limit, input.offset) as PublicRow[]
		).map(publicRow);
	}

	/** FTS5 tiers only. Literal priority is evaluated on a bounded indexed candidate set. */
	keyword(query: string, filter: StorageFilter, limit = 30): string[] {
		if (!Number.isFinite(limit) || limit <= 0) return [];
		limit = Math.min(200, Math.trunc(limit));
		const tiers = queryTiers(query);
		if (!tiers.broad) return [];
		const conditions = buildFilter(filter, "m");
		const statement =
			this.db.prepare(`SELECT m.id, m.content, m.title FROM memories_fts JOIN memories m ON m.rowid=memories_fts.rowid
      WHERE memories_fts MATCH ?${conditions.sql}
      ORDER BY bm25(memories_fts,3.0,1.0,2.5,0.5),m.id LIMIT ?`);
		type Candidate = { id: string; content: string; title: string };
		const normalized = query.normalize("NFKC").toLowerCase().trim();
		const result = new Set<string>();
		function take(expression: string | null): void {
			if (!expression) return;
			const rows = statement.all(
				expression,
				...conditions.values,
				Math.max(limit * 2, 20),
			) as Candidate[];
			// Stable sort: matching the actual literal outranks weaker token/n-gram overlap.
			const literal = (row: Candidate) =>
				(row.title + "\n" + row.content).normalize("NFKC").toLowerCase().includes(normalized);
			rows.sort((left, right) => Number(literal(right)) - Number(literal(left)));
			for (const row of rows) {
				if (result.size === limit) break;
				result.add(row.id);
			}
		}
		take(tiers.precise);
		// Exact identifier queries intentionally avoid polluting results with every
		// record that shares a generic identifier component (e.g. module_).
		if (
			result.size < limit &&
			!(tiers.exactCode && result.size > 0) &&
			tiers.broad !== tiers.precise
		)
			take(tiers.broad);
		return [...result];
	}

	semantic(
		vector: Float32Array,
		model: string,
		filter: StorageFilter,
		limit = 30,
	): Array<{ id: string; similarity: number }> {
		if (!Number.isFinite(limit) || limit <= 0 || !vector.length) return [];
		limit = Math.min(200, Math.trunc(limit));
		const conditions = buildFilter(filter);
		return this.vectorIndex.search(
			vector,
			"embedding_model=? AND embedding_dim=? AND embedding IS NOT NULL" + conditions.sql,
			[model, vector.length, ...conditions.values],
			limit,
		);
	}

	stats() {
		const counts = this.db
			.prepare(`SELECT COUNT(*) AS total,SUM(embedding IS NOT NULL) AS embedded,
      SUM(superseded_by IS NOT NULL) AS superseded,SUM(valid_until IS NOT NULL AND valid_until<=?) AS expired
      FROM memories WHERE deleted_at IS NULL`)
			.get(Date.now()) as {
			total: number;
			embedded: number | null;
			superseded: number | null;
			expired: number | null;
		};
		return {
			total: counts.total,
			embedded: counts.embedded ?? 0,
			superseded: counts.superseded ?? 0,
			expired: counts.expired ?? 0,
			categories: this.db
				.prepare("SELECT category,COUNT(*) count FROM memories GROUP BY category ORDER BY category")
				.all(),
			scopes: this.db
				.prepare("SELECT scope,COUNT(*) count FROM memories GROUP BY scope ORDER BY scope")
				.all(),
			namespaces: this.db
				.prepare(
					"SELECT namespace,COUNT(*) count FROM memories GROUP BY namespace ORDER BY namespace",
				)
				.all(),
			edges: (this.db.prepare("SELECT COUNT(*) n FROM memory_edges").get() as { n: number }).n,
			sessions: (this.db.prepare("SELECT COUNT(*) n FROM sessions").get() as { n: number }).n,
			vector_backend: this.vectorBackend,
		};
	}

	history(id: string): Array<{ revision: number; snapshot: unknown; changed_at: number }> {
		return (
			this.db
				.prepare(
					"SELECT revision,snapshot,changed_at FROM revisions WHERE memory_id=? ORDER BY revision DESC LIMIT 50",
				)
				.all(id) as Array<{ revision: number; snapshot: string; changed_at: number }>
		).map((row) => ({ ...row, snapshot: JSON.parse(row.snapshot) as unknown }));
	}

	missingCount(model: string): number {
		return (
			this.db
				.prepare(
					"SELECT COUNT(*) n FROM memories WHERE deleted_at IS NULL AND (embedding_model IS NULL OR embedding_model<>?)",
				)
				.get(model) as { n: number }
		).n;
	}

	missing(model: string, limit: number): Array<{ id: string; content: string; revision: number }> {
		return this.db
			.prepare(
				"SELECT id,content,revision FROM memories WHERE deleted_at IS NULL AND (embedding_model IS NULL OR embedding_model<>?) ORDER BY updated_at DESC,id LIMIT ?",
			)
			.all(model, limit) as Array<{ id: string; content: string; revision: number }>;
	}

	setEmbedding(id: string, revision: number, vector: Float32Array, model: string): boolean {
		return (
			this.db
				.prepare(
					"UPDATE memories SET embedding=?,embedding_model=?,embedding_dim=? WHERE id=? AND revision=?",
				)
				.run(encode(vector), model, vector.length, id, revision).changes === 1
		);
	}

	recent(): StoredMemory[] {
		const filter = buildFilter({}, "m");
		return (
			this.db
				.prepare(`SELECT ${publicColumns("m")} FROM memories m WHERE m.importance>=3${filter.sql}
      ORDER BY m.updated_at DESC,m.id LIMIT 10`)
				.all(...filter.values) as PublicRow[]
		).map(publicRow);
	}

	exportRows(): StoredMemory[] {
		return (
			this.db
				.prepare(`SELECT ${publicColumns("m")} FROM memories m ORDER BY m.created_at,m.id`)
				.all() as PublicRow[]
		).map(publicRow);
	}

	/** Link new -> old for supersedes; the old memory is excluded from default search. */
	link(fromId: string, toId: string, relation: Relation): MemoryEdge {
		if (fromId === toId) throw new Error("Cannot link a memory to itself");
		if (!relations.includes(relation)) throw new Error("Invalid relation");
		return this.transaction(() => {
			const [from, to] = this.getByIds([fromId, toId]);
			if (!from || !to) throw new Error("Memory not found");
			if (from.namespace !== to.namespace)
				throw new Error("Cannot link memories across namespaces");
			if (relation === "supersedes") {
				const cycle = this.db
					.prepare(`WITH RECURSIVE descendants(id) AS (
          SELECT to_id FROM memory_edges WHERE from_id=? AND relation='supersedes'
          UNION SELECT e.to_id FROM memory_edges e JOIN descendants d ON e.from_id=d.id WHERE relation='supersedes'
        ) SELECT 1 FROM descendants WHERE id=? LIMIT 1`)
					.get(toId, fromId);
				if (cycle) throw new Error("Supersedes relation would create a cycle");
			}
			const inserted = this.db
				.prepare(
					"INSERT OR IGNORE INTO memory_edges(from_id,to_id,relation,created_at) VALUES(?,?,?,?)",
				)
				.run(fromId, toId, relation, Date.now());
			if (relation === "supersedes" && inserted.changes) {
				this.db.prepare("UPDATE memories SET superseded_by=? WHERE id=?").run(fromId, toId);
			}
			return this.db
				.prepare("SELECT * FROM memory_edges WHERE from_id=? AND to_id=? AND relation=?")
				.get(fromId, toId, relation) as MemoryEdge;
		});
	}

	unlink(fromId: string, toId: string, relation: Relation): boolean {
		return this.transaction(() => {
			const result = this.db
				.prepare("DELETE FROM memory_edges WHERE from_id=? AND to_id=? AND relation=?")
				.run(fromId, toId, relation);
			if (relation === "supersedes" && result.changes) {
				this.db
					.prepare(`UPDATE memories SET superseded_by=(SELECT from_id FROM memory_edges WHERE to_id=? AND relation='supersedes'
          ORDER BY created_at DESC,from_id LIMIT 1) WHERE id=? AND superseded_by=?`)
					.run(toId, toId, fromId);
			}
			return result.changes === 1;
		});
	}

	edges(ids?: string[], limit = 300): MemoryEdge[] {
		const bounded = Math.min(Math.max(0, Math.trunc(limit)), 1000);
		if (ids && !ids.length) return [];
		if (!ids)
			return this.db
				.prepare(
					"SELECT * FROM memory_edges ORDER BY created_at DESC,from_id,to_id,relation LIMIT ?",
				)
				.all(bounded) as MemoryEdge[];
		return this.db
			.prepare(`SELECT * FROM memory_edges WHERE from_id IN (SELECT value FROM json_each(?))
      OR to_id IN (SELECT value FROM json_each(?)) ORDER BY created_at DESC,from_id,to_id,relation LIMIT ?`)
			.all(JSON.stringify(ids), JSON.stringify(ids), bounded) as MemoryEdge[];
	}

	graphNeighbors(ids: string[], depth = 1, limit = 30): GraphNeighbor[] {
		if (!ids.length || limit <= 0) return [];
		const boundedDepth = Math.min(2, Math.max(1, Math.trunc(depth)));
		// UNION ALL includes different routes, then the shortest route per neighbor is kept.
		// LIMIT 10000 caps the recursive CTE's expansion in dense graphs.
		return this.db
			.prepare(`WITH RECURSIVE
      seeds(id) AS (SELECT value FROM json_each(?)),
      walk(id,depth,via,visited) AS (
        SELECT id,0,'relates_to','|'||id||'|' FROM seeds
        UNION ALL
        SELECT e.to_id,w.depth+1,e.relation,w.visited||e.to_id||'|' FROM walk w
          JOIN memory_edges e ON e.from_id=w.id
          WHERE w.depth<? AND instr(w.visited,'|'||e.to_id||'|')=0
        UNION ALL
        SELECT e.from_id,w.depth+1,e.relation,w.visited||e.from_id||'|' FROM walk w
          JOIN memory_edges e ON e.to_id=w.id
          WHERE w.depth<? AND instr(w.visited,'|'||e.from_id||'|')=0
        LIMIT 10000
      ),
      ranked AS (SELECT id,depth,via,row_number() OVER(PARTITION BY id ORDER BY depth,via) AS n FROM walk
        WHERE depth>0 AND id NOT IN (SELECT id FROM seeds))
      SELECT id,depth,via FROM ranked WHERE n=1 ORDER BY depth,id LIMIT ?`)
			.all(
				JSON.stringify(ids.slice(0, 100)),
				boundedDepth,
				boundedDepth,
				Math.min(limit, 100),
			) as GraphNeighbor[];
	}

	context(id: string, limit = 20): MemoryContext {
		const target = this.get(id);
		if (!target) throw new Error("Memory not found");
		const neighbors = this.graphNeighbors([id], 2, limit);
		const ids = [id, ...neighbors.map((neighbor) => neighbor.id)];
		const timeline = this.db
			.prepare(`WITH anchors AS (SELECT session_id,seq FROM session_memories WHERE memory_id=?),
      ranked AS (SELECT sm.memory_id,MIN(abs(sm.seq-a.seq)) distance,MIN(sm.seq) seq
        FROM anchors a JOIN session_memories sm ON sm.session_id=a.session_id
        JOIN memories candidate ON candidate.id=sm.memory_id
        WHERE sm.memory_id<>? AND candidate.namespace=? GROUP BY sm.memory_id ORDER BY distance,seq,sm.memory_id LIMIT ?)
      SELECT ${publicColumns("m")} FROM ranked r JOIN memories m ON m.id=r.memory_id
      ORDER BY r.seq,m.id`)
			.all(id, id, target.namespace ?? "default", Math.min(limit, 50)) as PublicRow[];
		return {
			neighbors: this.getByIds(neighbors.map((neighbor) => neighbor.id)),
			edges: this.edges(ids, limit * 4),
			timeline: timeline.map(publicRow),
		};
	}

	ensureSession(input: SessionInput): Session {
		if (!input.id.trim() || !input.workspace.trim() || !input.agent_name.trim())
			throw new Error("Session requires id, workspace and agent");
		this.db
			.prepare(`INSERT INTO sessions(id,agent_name,workspace,summary,started_at,ended_at) VALUES(?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET summary=COALESCE(excluded.summary,sessions.summary), ended_at=COALESCE(excluded.ended_at,sessions.ended_at)
      WHERE sessions.agent_name=excluded.agent_name AND sessions.workspace=excluded.workspace`)
			.run(
				input.id,
				input.agent_name,
				input.workspace,
				input.summary ?? null,
				input.started_at ?? Date.now(),
				input.ended_at ?? null,
			);
		const session = this.db.prepare("SELECT * FROM sessions WHERE id=?").get(input.id) as Session;
		if (session.agent_name !== input.agent_name || session.workspace !== input.workspace)
			throw new Error("Session identity conflict");
		return session;
	}

	attachSession(sessionId: string, memoryId: string): void {
		this.db
			.prepare(`INSERT OR IGNORE INTO session_memories(session_id,memory_id,seq)
      VALUES(?,?,(SELECT COALESCE(MAX(seq),0)+1 FROM session_memories WHERE session_id=?))`)
			.run(sessionId, memoryId, sessionId);
	}

	sessions(limit = 100): Session[] {
		return this.db
			.prepare("SELECT * FROM sessions ORDER BY started_at DESC,id LIMIT ?")
			.all(Math.min(Math.max(1, limit), 1000)) as Session[];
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

	diagnostics() {
		return {
			sqlite: this.db.prepare("SELECT sqlite_version() AS version").get() as { version: string },
			fts5: {
				enabled: this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='memories_fts'").get()
					? 1
					: 0,
			},
			schema_version: SCHEMA,
			vector_backend: this.vectorBackend,
		};
	}
}
