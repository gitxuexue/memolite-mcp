import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase, SCHEMA, globalDefaultPath } from "../../src/db/client.js";
import { Repository } from "../../src/db/repository.js";
import { FederatedStorage } from "../../src/ports/federation.js";
import type { StoragePort } from "../../src/ports/storage.js";
import { encode } from "../../src/engine/vector.js";
import { GraphSchema, ListSchema, StoreSchema } from "../../src/types.js";

const connections: Database.Database[] = [];
const dirs: string[] = [];
function folder() {
	const path = mkdtempSync(join(tmpdir(), "memolite-v3-"));
	dirs.push(path);
	return path;
}
function connect(path = ":memory:", options?: Database.Options) {
	const db = openDatabase(path, options);
	connections.push(db);
	return { db, repo: new Repository(db) };
}
function make(storage: StoragePort, content: string, overrides: Record<string, unknown> = {}) {
	return storage.create(StoreSchema.parse({ content, ...overrides }), null, null);
}
afterEach(() => {
	for (const db of connections.splice(0).reverse()) if (db.open) db.close();
	for (const path of dirs.splice(0)) rmSync(path, { recursive: true, force: true });
});

describe("v3 lossless lifecycle schema", () => {
	it("migrates an actual v2-layout SQLite file with vectors, graph, session, revision, timestamps and rowids", () => {
		const file = join(folder(), "v2.db");
		const old = new Database(file);
		connections.push(old);
		old.exec(`
			PRAGMA foreign_keys=ON;
			CREATE TABLE memories(
				id TEXT PRIMARY KEY,content TEXT NOT NULL,lexical TEXT NOT NULL,hash TEXT NOT NULL,
				category TEXT NOT NULL CHECK(category IN('architecture','pitfall','preference','convention','general')),
				tags TEXT NOT NULL DEFAULT '[]',scope TEXT NOT NULL CHECK(scope IN('project','global')),
				importance INTEGER NOT NULL CHECK(importance BETWEEN 1 AND 5),
				embedding BLOB,embedding_model TEXT,embedding_dim INTEGER,
				access_count INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,last_accessed_at INTEGER NOT NULL,
				revision INTEGER NOT NULL DEFAULT 1,title TEXT NOT NULL DEFAULT '',namespace TEXT NOT NULL DEFAULT 'default',
				token_count INTEGER NOT NULL DEFAULT 1,valid_from INTEGER,valid_until INTEGER,superseded_by TEXT REFERENCES memories(id) ON DELETE SET NULL,
				deleted_at INTEGER,confidence REAL NOT NULL DEFAULT 1,file_path TEXT,git_commit TEXT,source_ref TEXT,
				UNIQUE(namespace,scope,category,hash));
			CREATE TABLE revisions(memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,revision INTEGER NOT NULL,snapshot TEXT NOT NULL,changed_at INTEGER NOT NULL,PRIMARY KEY(memory_id,revision));
			CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
			CREATE TABLE memory_edges(from_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,to_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,relation TEXT NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(from_id,to_id,relation));
			CREATE TABLE sessions(id TEXT PRIMARY KEY,agent_name TEXT NOT NULL,workspace TEXT NOT NULL,summary TEXT,started_at INTEGER NOT NULL,ended_at INTEGER);
			CREATE TABLE session_memories(session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,seq INTEGER NOT NULL,PRIMARY KEY(session_id,memory_id));
			CREATE VIRTUAL TABLE memories_fts USING fts5(title,lexical,tags,category,content='memories',content_rowid='rowid',tokenize='unicode61');
			CREATE TRIGGER memories_ai AFTER INSERT ON memories BEGIN INSERT INTO memories_fts(rowid,title,lexical,tags,category) VALUES(new.rowid,new.title,new.lexical,new.tags,new.category);END;
			CREATE TRIGGER memories_ad AFTER DELETE ON memories BEGIN INSERT INTO memories_fts(memories_fts,rowid,title,lexical,tags,category) VALUES('delete',old.rowid,old.title,old.lexical,old.tags,old.category);END;
			CREATE TRIGGER memories_au AFTER UPDATE OF title,lexical,tags,category ON memories BEGIN INSERT INTO memories_fts(memories_fts,rowid,title,lexical,tags,category) VALUES('delete',old.rowid,old.title,old.lexical,old.tags,old.category); INSERT INTO memories_fts(rowid,title,lexical,tags,category) VALUES(new.rowid,new.title,new.lexical,new.tags,new.category);END;
			PRAGMA user_version=2;
		`);
		const a = randomUUID();
		const b = randomUUID();
		const session = randomUUID();
		const vector = encode(Float32Array.of(1, 0));
		const content = "legacy global fixture";
		const snapshot = JSON.stringify({ id: a, revision: 1, content: "older" });
		const insert = old.prepare(`INSERT INTO memories(
			rowid,id,content,lexical,hash,category,tags,scope,importance,embedding,embedding_model,embedding_dim,access_count,created_at,updated_at,last_accessed_at,
			revision,title,namespace,token_count,valid_from,valid_until,superseded_by,deleted_at,confidence,file_path,git_commit,source_ref)
			VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
		insert.run(
			10,
			a,
			content,
			content,
			createHash("sha256").update(content).digest("hex"),
			"architecture",
			'["fixture"]',
			"global",
			5,
			vector,
			"tiny",
			2,
			9,
			101,
			201,
			301,
			2,
			"legacy",
			"ns",
			8,
			null,
			null,
			null,
			null,
			0.8,
			"file.ts",
			"abc0123",
			"source",
		);
		insert.run(
			20,
			b,
			"other",
			"other",
			"hash-b",
			"general",
			"[]",
			"global",
			3,
			null,
			null,
			null,
			0,
			102,
			202,
			302,
			1,
			"other",
			"ns",
			2,
			null,
			null,
			null,
			400,
			1,
			null,
			null,
			null,
		);
		old.prepare("INSERT INTO revisions VALUES(?,?,?,?)").run(a, 1, snapshot, 201);
		old.prepare("INSERT INTO memory_edges VALUES(?,?,?,?)").run(a, b, "relates_to", 333);
		old
			.prepare("INSERT INTO sessions VALUES(?,?,?,?,?,?)")
			.run(session, "codex", "fixture", "summary", 50, 100);
		old.prepare("INSERT INTO session_memories VALUES(?,?,?)").run(session, a, 1);
		old.prepare("INSERT INTO meta VALUES(?,?)").run("fixture", "unchanged");
		const before = old.prepare("SELECT rowid,* FROM memories ORDER BY rowid").all();
		old.close();
		const { db, repo } = connect(file);
		expect(db.pragma("user_version", { simple: true })).toBe(SCHEMA);
		expect(SCHEMA).toBe(3);
		expect(db.pragma("foreign_key_check")).toEqual([]);
		const after = db.prepare("SELECT rowid,* FROM memories ORDER BY rowid").all() as Array<
			Record<string, unknown>
		>;
		expect(
			after.map(({ status, ...row }) => {
				expect(status).toBe("active");
				return row;
			}),
		).toEqual(before);
		expect(db.prepare("SELECT * FROM revisions").all()).toEqual([
			{ memory_id: a, revision: 1, snapshot, changed_at: 201 },
		]);
		expect(db.prepare("SELECT * FROM memory_edges").all()).toEqual([
			{ from_id: a, to_id: b, relation: "relates_to", created_at: 333 },
		]);
		expect(db.prepare("SELECT * FROM session_memories").all()).toEqual([
			{ session_id: session, memory_id: a, seq: 1 },
		]);
		expect(db.prepare("SELECT * FROM meta").all()).toEqual([
			{ key: "fixture", value: "unchanged" },
		]);
		expect(repo.keyword("legacy", {})).toEqual([a]);
		expect(repo.get(a)?.origin).toBe("legacy-global");
		db.close();
		const reopened = connect(file);
		expect(reopened.db.pragma("user_version", { simple: true })).toBe(3);
		expect(reopened.repo.get(a)?.content).toBe(content);
	});

	it("isolates drafts, archives soft-deletes and restores, enforces revision/duplicate constraints, and purges only trash", () => {
		const { repo } = connect();
		const draft = make(repo, "private draft", { status: "draft", category: "architecture" });
		expect(repo.keyword("private", {})).toEqual([]);
		expect(repo.keyword("private", { status: "draft" })).toEqual([draft.id]);
		expect(repo.list(ListSchema.parse({ include_drafts: true })).map((row) => row.id)).toContain(
			draft.id,
		);
		const active = repo.confirmDraft(draft.id, 1);
		expect(active.status).toBe("active");
		expect(active.revision).toBe(2);
		expect(repo.history(active.id)).toHaveLength(1);
		expect(repo.keyword("private", {})).toEqual([active.id]);
		expect(() => repo.softDelete(active.id, 1)).toThrow(/Revision conflict/);
		expect(repo.softDelete(active.id, 2)).toBe(true);
		expect(repo.keyword("private", {})).toEqual([]);
		expect(repo.count({ deleted_only: true })).toBe(1);
		expect(repo.list(ListSchema.parse({ deleted_only: true }))[0]?.deleted_at).not.toBeNull();
		const replacement = make(repo, "private draft", { category: "architecture" });
		expect(() => repo.restore(active.id, 3)).toThrow(/identical/);
		expect(() => repo.purge(replacement.id)).toThrow(/trashed/);
		expect(repo.softDelete(replacement.id)).toBe(true);
		expect(repo.restore(active.id, 3)).toBe(true);
		expect(repo.get(active.id)?.revision).toBe(4);
		expect(repo.history(active.id)).toHaveLength(3);
		expect(repo.purge(replacement.id)).toBe(true);
		expect(repo.get(replacement.id)).toBeUndefined();
		const duplicateDraft = make(repo, "private draft", {
			status: "draft",
			category: "architecture",
		});
		expect(() => repo.confirmDraft(duplicateDraft.id)).toThrow(/identical active/);
		const stats = repo.stats();
		expect(stats.total).toBe(1);
		expect(stats.drafts).toBe(1);
		expect(stats.deleted).toBe(0);
		expect(stats.categories.reduce((sum, row) => sum + row.count, 0)).toBe(stats.total);
		expect(stats.scopes.reduce((sum, row) => sum + row.count, 0)).toBe(stats.total);
	});

	it("preserves graph history while a removed successor no longer hides its predecessor", () => {
		const { repo } = connect();
		const old = make(repo, "old cache");
		const next = make(repo, "new cache");
		repo.link(next.id, old.id, "supersedes");
		expect(repo.keyword("cache", {})).not.toContain(old.id);
		expect(repo.softDelete(next.id)).toBe(true);
		expect(repo.keyword("cache", {})).toContain(old.id);
		expect(repo.edges()).toHaveLength(1);
		expect(repo.restore(next.id)).toBe(true);
		expect(repo.keyword("cache", {})).not.toContain(old.id);
		expect(repo.softDelete(next.id)).toBe(true);
		expect(repo.purge(next.id)).toBe(true);
		expect(repo.edges()).toEqual([]);
		expect(repo.keyword("cache", {})).toContain(old.id);
	});

	it("counts and paginates exactly the same graph filters, exposing only induced edges", () => {
		const { repo } = connect();
		const a = make(repo, "cache decision alpha", { importance: 5, namespace: "shared" });
		const b = make(repo, "cache decision beta", { importance: 4, namespace: "shared" });
		const c = make(repo, "unrelated rule", { importance: 3, namespace: "shared" });
		make(repo, "cache draft", { namespace: "shared", status: "draft" });
		make(repo, "cache another tenant", { namespace: "other" });
		repo.link(a.id, b.id, "relates_to");
		repo.link(a.id, c.id, "relates_to");
		const first = repo.graphList(
			GraphSchema.parse({ namespace: "shared", query: "cache", limit: 2, sortBy: "importance" }),
		);
		expect(first.total).toBe(2);
		expect(first.nodes.map((node) => node.id)).toEqual([a.id, b.id]);
		expect(first.edges.map((edge) => [edge.from_id, edge.to_id])).toEqual([[a.id, b.id]]);
		const second = repo.graphList(
			GraphSchema.parse({
				namespace: "shared",
				query: "cache",
				limit: 1,
				offset: 1,
				sortBy: "importance",
			}),
		);
		expect(second.total).toBe(first.total);
		expect(second.nodes[0]?.id).toBe(b.id);
		expect(second.edges).toEqual([]);
	});
});

describe("project/global federation", () => {
	it("shares only explicitly global memories between two projects, preserves local legacy globals and filters origins", () => {
		const dir = folder();
		const one = connect(join(dir, "one.db")).repo;
		const two = connect(join(dir, "two.db")).repo;
		const globalPath = join(dir, "global.db");
		const globalOne = connect(globalPath).repo;
		const globalTwo = connect(globalPath).repo;
		const first = new FederatedStorage(one, globalOne);
		const second = new FederatedStorage(two, globalTwo);
		const local = make(first, "database first private", { importance: 5 });
		const legacy = make(one, "database legacy", { scope: "global", importance: 4 });
		const shared = make(first, "database globally shared", { scope: "global", importance: 3 });
		const other = make(second, "database second private", { importance: 4 });
		const forbidden = make(globalOne, "database misplaced project record", { scope: "project" });
		expect(first.get(local.id)?.origin).toBe("project");
		expect(first.get(legacy.id)?.origin).toBe("legacy-global");
		expect(first.get(shared.id)?.origin).toBe("global");
		expect(second.get(local.id)).toBeUndefined();
		expect(second.get(legacy.id)).toBeUndefined();
		expect(second.get(forbidden.id)).toBeUndefined();
		const privateSession = randomUUID();
		globalOne.ensureSession({
			id: privateSession,
			agent_name: "fixture",
			workspace: "must not be exposed",
		});
		globalOne.attachSession(privateSession, forbidden.id);
		expect(first.sessions(100, "global").map((session) => session.id)).not.toContain(
			privateSession,
		);
		expect(first.sessions(100, "all").map((session) => session.id)).not.toContain(privateSession);
		expect(second.get(shared.id)?.content).toBe("database globally shared");
		expect(first.keyword("database", { scope: "project" })).toEqual([local.id]);
		expect(first.keyword("database", { scope: "global", origin: "legacy-global" })).toEqual([
			legacy.id,
		]);
		expect(first.keyword("database", { origin: "global" })).toEqual([shared.id]);
		expect(second.keyword("database", {}).sort()).toEqual([other.id, shared.id].sort());
		expect(second.list(ListSchema.parse({ origin: "global" })).map((memory) => memory.id)).toEqual([
			shared.id,
		]);
		expect(second.count({ origin: "legacy-global" })).toBe(0);
		expect(first.count()).toBe(3);
		const stats = first.stats();
		expect(stats.total).toBe(3);
		expect(stats.categories.reduce((sum, row) => sum + row.count, 0)).toBe(3);
		expect(stats.scopes.reduce((sum, row) => sum + row.count, 0)).toBe(3);
		expect(stats.origins).toEqual([
			{ origin: "global", count: 1 },
			{ origin: "legacy-global", count: 1 },
			{ origin: "project", count: 1 },
		]);
		expect(
			first
				.graphList(GraphSchema.parse({ origin: "global", query: "database" }))
				.nodes.map((row) => row.id),
		).toEqual([shared.id]);
		expect(first.list(ListSchema.parse({ sortBy: "importance", limit: 1, offset: 1 }))[0]?.id).toBe(
			legacy.id,
		);
		expect(() => first.link(local.id, shared.id, "relates_to")).toThrow(/Cross-database/);
		// A legacy dedup stays local and never leaks into a different project.
		const dedup = first.deduplicate(
			StoreSchema.parse({ content: legacy.content, scope: "global" }),
		);
		expect(dedup?.id).toBe(legacy.id);
		expect(second.get(legacy.id)).toBeUndefined();
	});

	it("rolls back scoped transactions rather than partially writing across the two independent databases", () => {
		const { repo: project } = connect();
		const { repo: global } = connect();
		const storage = new FederatedStorage(project, global);
		expect(() =>
			storage.transaction(() => {
				make(storage, "project rollback");
				make(storage, "global denied", { scope: "global" });
			}, "project"),
		).toThrow(/Cross-database/);
		expect(project.count()).toBe(0);
		expect(global.count()).toBe(0);
		expect(() =>
			storage.transaction(() => {
				make(storage, "global rollback", { scope: "global" });
				make(storage, "project denied");
			}, "global"),
		).toThrow(/Cross-database/);
		expect(project.count()).toBe(0);
		expect(global.count()).toBe(0);
		storage.transaction(() => make(storage, "global allowed", { scope: "global" }), "global");
		expect(global.count()).toBe(1);
	});

	it("opens a real read-only shared file, preserves retrieval, skips touch/reindex and denies all global mutations", () => {
		const globalPath = join(folder(), "global.db");
		const initial = connect(globalPath);
		const globalMemory = make(initial.repo, "global readonly fixture", { scope: "global" });
		const vector = Float32Array.of(1, 0);
		expect(initial.repo.setEmbedding(globalMemory.id, 1, vector, "tiny")).toBe(true);
		initial.db.close();
		const global = connect(globalPath, { readonly: true });
		const project = connect();
		const storage = new FederatedStorage(project.repo, global.repo, { globalReadOnly: true });
		const local = make(storage, "project fixture");
		expect(storage.keyword("fixture", { origin: "global" })).toEqual([globalMemory.id]);
		expect(
			storage.semantic(vector, "tiny", { origin: "global", query: "not a lexical match" })[0]?.id,
		).toBe(globalMemory.id);
		expect(storage.get(globalMemory.id)?.origin).toBe("global");
		storage.touch([globalMemory.id, local.id]);
		expect(storage.get(globalMemory.id)?.access_count).toBe(0);
		expect(storage.get(local.id)?.access_count).toBe(1);
		expect(storage.missingCount("different-model")).toBe(1);
		expect(storage.setEmbedding(globalMemory.id, 1, vector, "different-model")).toBe(false);
		expect(() => make(storage, "denied", { scope: "global" })).toThrow(/read-only/);
		expect(() => storage.update({ id: globalMemory.id, importance: 5 })).toThrow(/read-only/);
		expect(() => storage.softDelete(globalMemory.id)).toThrow(/read-only/);
		expect(storage.diagnostics().global_readonly).toBe(true);
	});

	it("provides an explicit no-global fallback and does not implicitly copy project session data into shared storage", () => {
		const { repo: local } = connect();
		const disabled = new FederatedStorage(local);
		const fallback = make(disabled, "local global fallback", { scope: "global" });
		expect(disabled.get(fallback.id)?.origin).toBe("legacy-global");
		expect(disabled.count({ origin: "global" })).toBe(0);
		expect(globalDefaultPath("/synthetic/home")).toContain(".memolite");
		const { repo: global } = connect();
		const storage = new FederatedStorage(local, global);
		const sessionId = randomUUID();
		storage.ensureSession({ id: sessionId, agent_name: "codex", workspace: "private project" });
		expect(() =>
			make(storage, "global should not copy workspace", { scope: "global", session_id: sessionId }),
		).toThrow();
		expect(global.count()).toBe(0);
		expect(global.sessions()).toEqual([]);
	});
});
