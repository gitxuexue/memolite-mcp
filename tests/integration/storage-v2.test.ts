import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase, SCHEMA } from "../../src/db/client.js";
import { Repository } from "../../src/db/repository.js";
import { nearestByHeap } from "../../src/db/vector-index.js";
import { encode } from "../../src/engine/vector.js";
import { StoreSchema } from "../../src/types.js";

const allocated: Array<Database.Database> = [];
const directories: string[] = [];

function openMemory(options?: Database.Options) {
	const db = openDatabase(":memory:", options);
	allocated.push(db);
	return { db, repo: new Repository(db) };
}

function make(repo: Repository, content: string, overrides: Record<string, unknown> = {}) {
	return repo.create(StoreSchema.parse({ content, ...overrides }), null, null);
}

afterEach(() => {
	for (const db of allocated.splice(0)) if (db.open) db.close();
	for (const directory of directories.splice(0))
		rmSync(directory, { recursive: true, force: true });
});

describe("v2 storage migration", () => {
	it("migrates a real v1 file without losing IDs, vectors, revisions, rowids or metadata; reopening is idempotent", () => {
		const directory = mkdtempSync(join(tmpdir(), "memolite-v1-"));
		directories.push(directory);
		const filename = join(directory, "legacy.db");
		const legacy = new Database(filename);
		allocated.push(legacy);
		legacy.exec(`
      PRAGMA foreign_keys=ON;
      CREATE TABLE memories(
        id TEXT PRIMARY KEY,content TEXT NOT NULL,lexical TEXT NOT NULL,hash TEXT NOT NULL,
        category TEXT NOT NULL CHECK(category IN('architecture','pitfall','preference','convention','general')),
        tags TEXT NOT NULL DEFAULT '[]',scope TEXT NOT NULL CHECK(scope IN('project','global')),
        importance INTEGER NOT NULL CHECK(importance BETWEEN 1 AND 5),
        embedding BLOB,embedding_model TEXT,embedding_dim INTEGER,
        access_count INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,last_accessed_at INTEGER NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,UNIQUE(scope,category,hash));
      CREATE INDEX idx_category_scope ON memories(category,scope);
      CREATE INDEX idx_updated ON memories(updated_at DESC);
      CREATE INDEX idx_model ON memories(embedding_model,embedding_dim);
      CREATE TABLE revisions(memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
       revision INTEGER NOT NULL,snapshot TEXT NOT NULL,changed_at INTEGER NOT NULL,PRIMARY KEY(memory_id,revision));
      CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE VIRTUAL TABLE memories_fts USING fts5(lexical,tags,category,content='memories',content_rowid='rowid',tokenize='unicode61');
      CREATE TRIGGER memories_ai AFTER INSERT ON memories BEGIN INSERT INTO memories_fts(rowid,lexical,tags,category) VALUES(new.rowid,new.lexical,new.tags,new.category);END;
      CREATE TRIGGER memories_ad AFTER DELETE ON memories BEGIN INSERT INTO memories_fts(memories_fts,rowid,lexical,tags,category) VALUES('delete',old.rowid,old.lexical,old.tags,old.category);END;
      CREATE TRIGGER memories_au AFTER UPDATE OF lexical,tags,category ON memories BEGIN INSERT INTO memories_fts(memories_fts,rowid,lexical,tags,category) VALUES('delete',old.rowid,old.lexical,old.tags,old.category); INSERT INTO memories_fts(rowid,lexical,tags,category) VALUES(new.rowid,new.lexical,new.tags,new.category);END;
      PRAGMA user_version=1;
    `);
		const id = randomUUID();
		const content = "Keep foo.bar() and 数据库连接 stable";
		const vector = encode(Float32Array.of(1, 0, 0));
		const snapshot = JSON.stringify({ id, content: "Original architecture", revision: 1 });
		legacy
			.prepare(`INSERT INTO memories(rowid,id,content,lexical,hash,category,tags,scope,importance,embedding,embedding_model,embedding_dim,
      access_count,created_at,updated_at,last_accessed_at,revision) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
			.run(
				42,
				id,
				content,
				content,
				createHash("sha256").update(content).digest("hex"),
				"architecture",
				'["legacy"]',
				"project",
				5,
				vector,
				"old-model",
				3,
				12,
				101,
				201,
				301,
				2,
			);
		legacy.prepare("INSERT INTO revisions VALUES(?,?,?,?)").run(id, 1, snapshot, 201);
		legacy.prepare("INSERT INTO meta VALUES(?,?)").run("owner", "unchanged");
		legacy.close();

		const migrated = openDatabase(filename);
		allocated.push(migrated);
		expect(migrated.pragma("user_version", { simple: true })).toBe(SCHEMA);
		expect(migrated.pragma("foreign_key_check")).toEqual([]);
		expect(
			migrated
				.prepare(
					"SELECT rowid,id,content,created_at,updated_at,last_accessed_at,access_count,revision,embedding FROM memories",
				)
				.get(),
		).toEqual({
			rowid: 42,
			id,
			content,
			created_at: 101,
			updated_at: 201,
			last_accessed_at: 301,
			access_count: 12,
			revision: 2,
			embedding: vector,
		});
		expect(migrated.prepare("SELECT * FROM revisions").all()).toEqual([
			{ memory_id: id, revision: 1, snapshot, changed_at: 201 },
		]);
		expect(migrated.prepare("SELECT * FROM meta").all()).toEqual([
			{ key: "owner", value: "unchanged" },
		]);
		const repo = new Repository(migrated);
		expect(repo.get(id)).toMatchObject({
			id,
			namespace: "default",
			title: content,
			tags: ["legacy"],
			confidence: 1,
		});
		expect(repo.keyword("foo.bar()", {})).toEqual([id]);
		expect(repo.semantic(Float32Array.of(1, 0, 0), "old-model", {})).toEqual([
			{ id, similarity: 1 },
		]);
		migrated.close();

		const reopened = openDatabase(filename);
		allocated.push(reopened);
		expect(reopened.pragma("user_version", { simple: true })).toBe(SCHEMA);
		expect(new Repository(reopened).history(id)).toHaveLength(1);
	});

	it("conserves old namespace semantics while supporting independent deduplication domains", () => {
		const { repo } = openMemory();
		const one = make(repo, "Identical fact", { namespace: "project-one" });
		const two = make(repo, "Identical fact", { namespace: "project-two" });
		expect(one.id).not.toBe(two.id);
		expect(repo.keyword("Identical", { namespace: "project-one" })).toEqual([one.id]);
		expect(repo.keyword("Identical", { namespace: "project-two" })).toEqual([two.id]);
		expect(
			repo.exact(StoreSchema.parse({ content: "Identical fact", namespace: "project-two" }))?.id,
		).toBe(two.id);
	});
});

describe("bounded retrieval and cognitive metadata", () => {
	it("executes tiered indexed retrieval, vector selection, batch hydration and touch within five SQL statements at 10k rows", () => {
		const statements: string[] = [];
		const { db, repo } = openMemory({ verbose: (sql) => statements.push(String(sql)) });
		const insert =
			db.prepare(`INSERT INTO memories(id,content,lexical,hash,category,tags,scope,importance,
      title,token_count,created_at,updated_at,last_accessed_at,embedding,embedding_model,embedding_dim)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
		db.transaction(() => {
			for (let i = 0; i < 10000; i++) {
				const vector = encode(Float32Array.of(0.02 + i / 20000, 1));
				const content = "database operation routine " + i;
				insert.run(
					String(i),
					content,
					content,
					String(i),
					"general",
					"[]",
					"project",
					3,
					content,
					6,
					1000,
					1000,
					1000,
					vector,
					"tiny",
					2,
				);
			}
		})();
		const target = repo.create(
			StoreSchema.parse({
				content: "Fix unique foo.bar() connection timeout",
				title: "Connection timeout",
			}),
			Float32Array.of(1, 0),
			"tiny",
		);
		statements.length = 0;
		const keywords = repo.keyword("foo.bar() connection timeout", {}, 5);
		const semantic = repo.semantic(Float32Array.of(1, 0), "tiny", {}, 5);
		const hydrated = repo.getByIds([...keywords, ...semantic.map((item) => item.id)]);
		repo.touch([target.id]);
		expect(keywords[0]).toBe(target.id);
		expect(hydrated[0]?.id).toBe(target.id);
		expect(statements).toHaveLength(5);
		expect(statements.filter((sql) => /memories_fts MATCH/i.test(sql))).toHaveLength(2);
		expect(statements.some((sql) => /instr\s*\(\s*lower/i.test(sql))).toBe(false);
		expect(statements.filter((sql) => /JOIN memories m ON m.id=ids.value/i.test(sql))).toHaveLength(
			1,
		);
	});

	it("restores a stable imported UUID and rejects id or content collisions without overwrite", () => {
		const { repo } = openMemory();
		const id = randomUUID();
		const restored = repo.create(
			StoreSchema.parse({ content: "Shared architecture choice" }),
			null,
			null,
			id,
		);
		expect(restored.id).toBe(id);
		expect(repo.get(id)?.content).toBe("Shared architecture choice");
		expect(() =>
			repo.create(StoreSchema.parse({ content: "Different choice" }), null, null, id),
		).toThrow();
		expect(() =>
			repo.create(
				StoreSchema.parse({ content: "Shared architecture choice" }),
				null,
				null,
				randomUUID(),
			),
		).toThrow();
		expect(() =>
			repo.create(StoreSchema.parse({ content: "Bad identifier" }), null, null, "not-a-uuid"),
		).toThrow(/UUID/);
		expect(repo.get(id)?.content).toBe("Shared architecture choice");
	});

	it("keeps exact code and CJK matches ahead of noise and supports bulk hydration", () => {
		const { repo } = openMemory();
		for (let i = 0; i < 45; i++) make(repo, "foo bar unrelated database operation " + i);
		const code = make(repo, "Use foo.bar() not the old function");
		const chinese = make(repo, "数据库连接池超时排查方案");
		expect(repo.keyword("foo.bar()", {}, 5)[0]).toBe(code.id);
		expect(repo.keyword("数据库连接池超时", {}, 5)[0]).toBe(chinese.id);
		expect(repo.getByIds([chinese.id, code.id, chinese.id]).map((memory) => memory.id)).toEqual([
			chinese.id,
			code.id,
		]);
	});

	it("uses graph traversal, session chronology, expiry and supersession without cycles", () => {
		const { repo } = openMemory();
		const sessionId = randomUUID();
		repo.ensureSession({ id: sessionId, agent_name: "codex", workspace: "demo", started_at: 10 });
		const old = make(repo, "cache configuration old", { session_id: sessionId });
		const current = make(repo, "cache configuration current", { session_id: sessionId });
		const lesson = make(repo, "cache lesson", { session_id: sessionId });
		const expired = make(repo, "cache expired", { valid_until: Date.now() - 100 });
		const isolated = make(repo, "isolated session fact", {
			session_id: sessionId,
			namespace: "other",
		});
		repo.link(current.id, old.id, "supersedes");
		repo.link(lesson.id, current.id, "relates_to");
		expect(repo.keyword("cache", {})).not.toContain(old.id);
		expect(repo.keyword("cache", {})).not.toContain(expired.id);
		expect(repo.keyword("cache", { include_superseded: true, include_expired: true })).toContain(
			old.id,
		);
		expect(repo.graphNeighbors([old.id], 2)).toEqual([
			{ id: current.id, depth: 1, via: "supersedes" },
			{ id: lesson.id, depth: 2, via: "relates_to" },
		]);
		expect(repo.context(current.id).timeline.map((memory) => memory.id)).toEqual([
			old.id,
			lesson.id,
		]);
		expect(() => repo.link(current.id, isolated.id, "relates_to")).toThrow(/namespace/i);
		expect(() => repo.link(old.id, current.id, "supersedes")).toThrow(/cycle/i);
		expect(repo.unlink(current.id, old.id, "supersedes")).toBe(true);
		expect(repo.keyword("cache", {})).toContain(old.id);
	});

	it("uses deterministic exact reranking or safe fallback when native scores tie near the candidate boundary", () => {
		const { db, repo } = openMemory();
		const vector = Float32Array.of(1, 0);
		for (let i = 0; i < 40; i++)
			repo.create(StoreSchema.parse({ content: "tied fixture " + i }), vector, "tiny");
		const native = repo.semantic(vector, "tiny", {}, 5);
		const previous = process.env.MEMOLITE_NO_SQLITE_VEC;
		try {
			process.env.MEMOLITE_NO_SQLITE_VEC = "1";
			const forcedJs = new Repository(db);
			expect(native).toEqual(forcedJs.semantic(vector, "tiny", {}, 5));
		} finally {
			if (previous === undefined) delete process.env.MEMOLITE_NO_SQLITE_VEC;
			else process.env.MEMOLITE_NO_SQLITE_VEC = previous;
		}
	});

	it("returns the same bounded heap order as an exhaustive similarity sort, including ties and malformed blobs", () => {
		const rows = Array.from({ length: 500 }, (_, i) => ({
			id: String(i).padStart(4, "0"),
			embedding: encode(Float32Array.of(Math.sin(i), Math.cos(i))),
		}));
		rows.push({ id: "malformed", embedding: Buffer.from([1, 2, 3]) });
		const hits = nearestByHeap(Float32Array.of(1, 0), rows, 13);
		const expected = rows
			.slice(0, 500)
			.map((row, index) => ({ id: row.id, similarity: Math.sin(index) }))
			.filter((item) => item.similarity > 0)
			.sort((a, b) => b.similarity - a.similarity || a.id.localeCompare(b.id))
			.slice(0, 13);
		expect(hits.map((item) => item.id)).toEqual(expected.map((item) => item.id));
		expect(hits[0]!.similarity).toBeCloseTo(expected[0]!.similarity, 6);
	});
});
