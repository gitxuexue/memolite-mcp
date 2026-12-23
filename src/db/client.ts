import Database from "better-sqlite3";
import { mkdirSync, accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { lexicalText } from "../utils/fts-sanitize.js";

export const SCHEMA = 3;

/** A portable, deliberately conservative approximation; not a model-specific tokenizer. */
export function estimateTokens(text: string): number {
	const cjk = Array.from(
		text.matchAll(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu),
	).length;
	return Math.max(
		1,
		cjk +
			Math.ceil(
				Buffer.byteLength(
					text.replace(
						/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu,
						"",
					),
				) / 4,
			),
	);
}

export function defaultTitle(content: string): string {
	const line = content.trim().split(/\r?\n/u, 1)[0] ?? "";
	return Array.from(line).slice(0, 120).join("");
}

export function defaultPath(cwd = process.cwd()): string {
	try {
		accessSync(cwd, constants.W_OK);
		return resolve(cwd, ".memolite.db");
	} catch {
		return join(
			homedir(),
			".memolite",
			"projects",
			`${createHash("sha256").update(resolve(cwd)).digest("hex").slice(0, 24)}.db`,
		);
	}
}

export function globalDefaultPath(home = homedir()): string {
	return join(home, ".memolite", "global.db");
}

const memoryColumns = `
  id TEXT PRIMARY KEY,content TEXT NOT NULL,lexical TEXT NOT NULL,hash TEXT NOT NULL,
  category TEXT NOT NULL CHECK(category IN('architecture','pitfall','preference','convention','general')),
  tags TEXT NOT NULL DEFAULT '[]',scope TEXT NOT NULL CHECK(scope IN('project','global')),
  importance INTEGER NOT NULL CHECK(importance BETWEEN 1 AND 5),
  embedding BLOB,embedding_model TEXT,embedding_dim INTEGER,
  access_count INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,last_accessed_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  title TEXT NOT NULL DEFAULT '',namespace TEXT NOT NULL DEFAULT 'default',
  token_count INTEGER NOT NULL DEFAULT 1 CHECK(token_count >= 0),
  valid_from INTEGER,valid_until INTEGER,superseded_by TEXT REFERENCES memories(id) ON DELETE SET NULL,
  deleted_at INTEGER,confidence REAL NOT NULL DEFAULT 1 CHECK(confidence BETWEEN 0 AND 1),
  file_path TEXT,git_commit TEXT,source_ref TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN('draft','active')),
  CHECK(valid_from IS NULL OR valid_until IS NULL OR valid_from <= valid_until)
`;

function createIndexesAndGraph(db: Database.Database): void {
	db.exec(`
CREATE UNIQUE INDEX IF NOT EXISTS idx_memory_live_dedupe ON memories(namespace,scope,category,hash,status) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_memory_status ON memories(status,deleted_at);
CREATE INDEX IF NOT EXISTS idx_category_scope ON memories(category,scope);
CREATE INDEX IF NOT EXISTS idx_updated ON memories(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_model ON memories(embedding_model,embedding_dim);
CREATE INDEX IF NOT EXISTS idx_namespace_scope ON memories(namespace,scope);
CREATE INDEX IF NOT EXISTS idx_source_ref ON memories(source_ref) WHERE source_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_superseded ON memories(superseded_by) WHERE superseded_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_valid_until ON memories(valid_until) WHERE valid_until IS NOT NULL;
CREATE TABLE IF NOT EXISTS revisions(
  memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,snapshot TEXT NOT NULL,changed_at INTEGER NOT NULL,
  PRIMARY KEY(memory_id,revision)
);
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS memory_edges(
  from_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  to_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  relation TEXT NOT NULL CHECK(relation IN('supersedes','contradicts','relates_to','fixed_by')),
  created_at INTEGER NOT NULL,CHECK(from_id <> to_id),
  PRIMARY KEY(from_id,to_id,relation)
);
CREATE INDEX IF NOT EXISTS idx_edges_in ON memory_edges(to_id,relation,from_id);
CREATE TABLE IF NOT EXISTS sessions(
  id TEXT PRIMARY KEY,agent_name TEXT NOT NULL,workspace TEXT NOT NULL,summary TEXT,
  started_at INTEGER NOT NULL,ended_at INTEGER
);
CREATE TABLE IF NOT EXISTS session_memories(
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  PRIMARY KEY(session_id,memory_id)
);
CREATE INDEX IF NOT EXISTS idx_session_memory ON session_memories(memory_id,session_id);
CREATE VIRTUAL TABLE memories_fts USING fts5(title,lexical,tags,category,content='memories',content_rowid='rowid',tokenize='unicode61');
CREATE TRIGGER memories_ai AFTER INSERT ON memories BEGIN
  INSERT INTO memories_fts(rowid,title,lexical,tags,category) VALUES(new.rowid,new.title,new.lexical,new.tags,new.category);
END;
CREATE TRIGGER memories_ad AFTER DELETE ON memories BEGIN
  INSERT INTO memories_fts(memories_fts,rowid,title,lexical,tags,category) VALUES('delete',old.rowid,old.title,old.lexical,old.tags,old.category);
END;
CREATE TRIGGER memories_au AFTER UPDATE OF title,lexical,tags,category ON memories BEGIN
  INSERT INTO memories_fts(memories_fts,rowid,title,lexical,tags,category) VALUES('delete',old.rowid,old.title,old.lexical,old.tags,old.category);
  INSERT INTO memories_fts(rowid,title,lexical,tags,category) VALUES(new.rowid,new.title,new.lexical,new.tags,new.category);
END;
INSERT INTO memories_fts(memories_fts) VALUES('rebuild');
`);
}

/**
 * v1/v2 to v3 rebuilds the memories table transactionally to replace its
 * legacy UNIQUE constraint with draft-aware live uniqueness. Rowids, historical
 * JSON, embeddings, edges, sessions and timestamps survive byte-for-byte.
 * Lexical metadata is regenerated only for v1.
 */
function migrate(db: Database.Database): void {
	const version = db.pragma("user_version", { simple: true }) as number;
	if (version > SCHEMA) throw new Error("Database schema is newer than this version");
	if (version === SCHEMA) return;

	// Table rebuild must not cascade-delete existing revisions. Foreign key checks
	// are re-enabled after the exclusive migration and validated before commit.
	db.pragma("foreign_keys = OFF");
	try {
		db.transaction(() => {
			const lockedVersion = db.pragma("user_version", { simple: true }) as number;
			if (lockedVersion === SCHEMA) return;
			if (lockedVersion > SCHEMA) throw new Error("Database schema is newer than this version");

			if (lockedVersion === 0) {
				db.exec(`CREATE TABLE memories(${memoryColumns})`);
			} else if (lockedVersion === 1) {
				db.exec(`
DROP TRIGGER IF EXISTS memories_ai;
DROP TRIGGER IF EXISTS memories_ad;
DROP TRIGGER IF EXISTS memories_au;
DROP TABLE memories_fts;
CREATE TABLE memories_v2(${memoryColumns});
INSERT INTO memories_v2(rowid,id,content,lexical,hash,category,tags,scope,importance,embedding,embedding_model,embedding_dim,
 access_count,created_at,updated_at,last_accessed_at,revision)
 SELECT rowid,id,content,lexical,hash,category,tags,scope,importance,embedding,embedding_model,embedding_dim,
 access_count,created_at,updated_at,last_accessed_at,revision FROM memories;
DROP TABLE memories;
ALTER TABLE memories_v2 RENAME TO memories;
`);
				const update = db.prepare(
					"UPDATE memories SET title=?, lexical=?, token_count=? WHERE id=?",
				);
				// Chunking avoids holding a complete snapshot of large databases in JS.
				let afterRowId = -Number.MAX_SAFE_INTEGER;
				while (true) {
					const rows = db
						.prepare("SELECT rowid,id,content FROM memories WHERE rowid>? ORDER BY rowid LIMIT 500")
						.all(afterRowId) as Array<{ rowid: number; id: string; content: string }>;
					if (!rows.length) break;
					for (const row of rows) {
						update.run(
							defaultTitle(row.content),
							lexicalText(`${row.content}\n${defaultTitle(row.content)}`),
							estimateTokens(row.content),
							row.id,
						);
						afterRowId = row.rowid;
					}
				}
			} else if (lockedVersion === 2) {
				db.exec(`
DROP TRIGGER IF EXISTS memories_ai;
DROP TRIGGER IF EXISTS memories_ad;
DROP TRIGGER IF EXISTS memories_au;
DROP TABLE memories_fts;
CREATE TABLE memories_v3(${memoryColumns});
INSERT INTO memories_v3(rowid,id,content,lexical,hash,category,tags,scope,importance,embedding,embedding_model,embedding_dim,
 access_count,created_at,updated_at,last_accessed_at,revision,title,namespace,token_count,valid_from,valid_until,
 superseded_by,deleted_at,confidence,file_path,git_commit,source_ref)
 SELECT rowid,id,content,lexical,hash,category,tags,scope,importance,embedding,embedding_model,embedding_dim,
 access_count,created_at,updated_at,last_accessed_at,revision,title,namespace,token_count,valid_from,valid_until,
 superseded_by,deleted_at,confidence,file_path,git_commit,source_ref FROM memories;
DROP TABLE memories;
ALTER TABLE memories_v3 RENAME TO memories;
`);
			} else {
				throw new Error("Unsupported database schema");
			}
			createIndexesAndGraph(db);
			if ((db.pragma("foreign_key_check") as unknown[]).length) {
				throw new Error("Database contains invalid foreign references; migration rolled back");
			}
			db.pragma(`user_version = ${SCHEMA}`);
		}).immediate();
	} finally {
		db.pragma("foreign_keys = ON");
	}
}

export function openDatabase(path: string, options?: Database.Options): Database.Database {
	if (!options?.readonly && path !== ":memory:")
		mkdirSync(dirname(resolve(path)), { recursive: true, mode: 0o700 });
	// Protect newly generated private data on POSIX; never weaken existing mode.
	const previous = process.umask(0o077);
	let db: Database.Database;
	try {
		db = new Database(path, options?.readonly ? { ...options, fileMustExist: true } : options);
	} finally {
		process.umask(previous);
	}
	try {
		db.pragma("busy_timeout = 5000");
		db.pragma("foreign_keys = ON");
		if (options?.readonly) {
			if (db.pragma("user_version", { simple: true }) !== SCHEMA)
				throw new Error("Read-only database requires schema v3; open writable once to migrate");
		} else {
			db.pragma("journal_mode = WAL");
			migrate(db);
		}
		return db;
	} catch (error) {
		db.close();
		throw error;
	}
}

export function dbBytes(path: string): number {
	if (path === ":memory:") return 0;
	return [path, `${path}-wal`, `${path}-shm`].reduce((sum, filename) => {
		try {
			return sum + statSync(filename).size;
		} catch {
			return sum;
		}
	}, 0);
}
