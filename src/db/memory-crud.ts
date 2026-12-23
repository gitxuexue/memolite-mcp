import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import type { StoreData, StoredMemory, UpdateData } from "../ports/storage.js";
import { lexicalText } from "../utils/fts-sanitize.js";
import { encode } from "../engine/vector.js";
import { defaultTitle, estimateTokens } from "./client.js";
import { contentHash, cleanTags, publicRow, type Row } from "./memory-model.js";
import type { MemoryQueryRepository } from "./memory-query.js";
import type { SessionRepository } from "./session-repo.js";

/** Transactional writes, revision lifecycle, metadata deduplication and deletion policy. */
export class MemoryCrudRepository {
	constructor(
		private readonly db: Database.Database,
		private readonly query: MemoryQueryRepository,
		private readonly sessionRepository: SessionRepository,
	) {}
	private transaction<T>(fn: () => T): T {
		return this.db.transaction(fn).immediate();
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
        superseded_by,deleted_at,confidence,file_path,git_commit,source_ref,status
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
				.run(
					id,
					input.content,
					lexicalText(`${input.content}\n${title}`),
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
					input.status ?? "active",
				);
			if (input.session_id) this.sessionRepository.attachSession(input.session_id, id);
			return this.query.get(id)!;
		});
	}

	update(input: UpdateData, vector?: Float32Array | null, model?: string | null): StoredMemory {
		return this.transaction(() => {
			const row = this.query.row(input.id);
			if (!row) throw new Error("Memory not found");
			if (row.deleted_at != null) throw new Error("Memory is in trash; restore it first");
			if (input.deleted_at !== undefined)
				throw new Error("Use softDelete or restore to change deletion state");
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
        confidence=?, file_path=?, git_commit=?, source_ref=?, status=? WHERE id=?`)
				.run(
					content,
					lexicalText(`${content}\n${title}`),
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
					input.status ?? row.status,
					row.id,
				);
			if (input.session_id) this.sessionRepository.attachSession(input.session_id, row.id);
			if (input.status !== undefined && input.status !== row.status)
				this.reconcileOutgoingSupersession(row.id);
			return this.query.get(row.id)!;
		});
	}

	deduplicate(input: StoreData): StoredMemory | undefined {
		return this.transaction(() => {
			const found = this.query.exact(input);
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
			if (input.session_id) this.sessionRepository.attachSession(input.session_id, found.id);
			if (
				JSON.stringify(tags) === JSON.stringify(found.tags) &&
				importance === found.importance &&
				!Object.keys(metadata).length
			) {
				this.db.prepare("UPDATE memories SET updated_at=? WHERE id=?").run(Date.now(), found.id);
				return this.query.get(found.id)!;
			}
			return this.update({ id: found.id, tags, importance, ...metadata });
		});
	}

	private verifyRevision(row: Row, expectedRevision?: number): void {
		if (expectedRevision !== undefined && row.revision !== expectedRevision)
			throw new Error("Revision conflict; retrieve the current memory before updating");
	}

	/** A superseding memory only hides its predecessor while active and not trashed. */
	reconcileSupersession(targetId: string): void {
		this.db
			.prepare(`
			UPDATE memories SET superseded_by=(
				SELECT e.from_id FROM memory_edges e JOIN memories successor ON successor.id=e.from_id
				WHERE e.to_id=? AND e.relation='supersedes' AND successor.status='active' AND successor.deleted_at IS NULL
				ORDER BY e.created_at DESC,e.from_id LIMIT 1
			) WHERE id=?`)
			.run(targetId, targetId);
	}

	private reconcileOutgoingSupersession(id: string): void {
		const targets = this.db
			.prepare("SELECT to_id FROM memory_edges WHERE from_id=? AND relation='supersedes'")
			.all(id) as Array<{ to_id: string }>;
		for (const target of targets) this.reconcileSupersession(target.to_id);
	}

	softDelete(id: string, expectedRevision?: number): boolean {
		return this.transaction(() => {
			const row = this.query.row(id);
			if (!row) return false;
			this.verifyRevision(row, expectedRevision);
			if (row.deleted_at != null) return false;
			this.archive(row);
			const now = Date.now();
			this.db
				.prepare("UPDATE memories SET deleted_at=?,updated_at=?,revision=revision+1 WHERE id=?")
				.run(now, now, id);
			this.reconcileOutgoingSupersession(id);
			return true;
		});
	}

	restore(id: string, expectedRevision?: number): boolean {
		return this.transaction(() => {
			const row = this.query.row(id);
			if (!row) return false;
			this.verifyRevision(row, expectedRevision);
			if (row.deleted_at == null) return false;
			if (
				this.db
					.prepare(
						"SELECT 1 FROM memories WHERE id<>? AND namespace=? AND scope=? AND category=? AND hash=? AND status=? AND deleted_at IS NULL",
					)
					.get(id, row.namespace, row.scope, row.category, row.hash, row.status)
			)
				throw new Error("Cannot restore: a live memory with identical content already exists");
			this.archive(row);
			this.db
				.prepare("UPDATE memories SET deleted_at=NULL,updated_at=?,revision=revision+1 WHERE id=?")
				.run(Date.now(), id);
			this.reconcileOutgoingSupersession(id);
			return true;
		});
	}

	purge(id: string, expectedRevision?: number): boolean {
		return this.transaction(() => {
			const row = this.query.row(id);
			if (!row) return false;
			this.verifyRevision(row, expectedRevision);
			if (row.deleted_at == null)
				throw new Error("Only trashed memories may be permanently purged");
			return this.delete(id);
		});
	}

	confirmDraft(id: string, expectedRevision?: number): StoredMemory {
		return this.transaction(() => {
			const row = this.query.row(id);
			if (!row) throw new Error("Memory not found");
			this.verifyRevision(row, expectedRevision);
			if (row.deleted_at != null) throw new Error("Memory is in trash; restore it first");
			if (row.status !== "draft") throw new Error("Memory is not a draft");
			if (
				this.db
					.prepare(
						"SELECT 1 FROM memories WHERE id<>? AND namespace=? AND scope=? AND category=? AND hash=? AND status='active' AND deleted_at IS NULL",
					)
					.get(id, row.namespace, row.scope, row.category, row.hash)
			)
				throw new Error("Cannot confirm draft: an identical active memory already exists");
			return this.update({ id, status: "active", expected_revision: row.revision });
		});
	}

	delete(id: string): boolean {
		return this.transaction(() => {
			const affected = this.db
				.prepare("SELECT id FROM memories WHERE superseded_by=?")
				.all(id) as Array<{ id: string }>;
			const deleted = this.db.prepare("DELETE FROM memories WHERE id=?").run(id).changes === 1;
			if (deleted) for (const row of affected) this.reconcileSupersession(row.id);
			return deleted;
		});
	}

	touch(ids: string[]): void {
		if (!ids.length) return;
		this.db
			.prepare(
				"UPDATE memories SET access_count=access_count+1,last_accessed_at=? WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))",
			)
			.run(Date.now(), JSON.stringify([...new Set(ids)]));
	}
}
