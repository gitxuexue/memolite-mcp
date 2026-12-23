import type Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase, SCHEMA } from "../../src/db/client.js";
import { Repository } from "../../src/db/repository.js";
import { FederatedStorage } from "../../src/ports/federation.js";
import { StoreSchema } from "../../src/types.js";
import type { StoragePort } from "../../src/ports/storage.js";
import { cosine } from "../../src/engine/vector.js";

const opened: Database.Database[] = [];
const dirs: string[] = [];
function file() {
	const dir = mkdtempSync(join(tmpdir(), "memolite-sq8-"));
	dirs.push(dir);
	return join(dir, "memory.db");
}
function connect(path = ":memory:", sq8 = false, readonly = false) {
	const db = openDatabase(path, { readonly });
	opened.push(db);
	return { db, repo: new Repository(db, { sq8 }) };
}
function add(
	repo: Repository,
	content: string,
	vector: Float32Array | null,
	scope: "project" | "global" = "project",
) {
	return repo.create(StoreSchema.parse({ content, scope }), vector, vector ? "tiny" : null);
}
afterEach(() => {
	for (const db of opened.splice(0).reverse()) if (db.open) db.close();
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("v3.1 storage facade and calibrated vector thresholds", () => {
	it("keeps exact default with no sidecar; applies exact threshold before returning top-k in native and JS", () => {
		const { db, repo } = connect();
		const match = add(repo, "strong", Float32Array.of(1, 0));
		const weak = add(repo, "weak", Float32Array.of(0.2, 1));
		add(repo, "opposite", Float32Array.of(-1, 0));
		expect(
			db.prepare("SELECT 1 FROM sqlite_master WHERE name='memory_vectors_sq8'").get(),
		).toBeUndefined();
		expect(repo.semantic(Float32Array.of(1, 0), "tiny", {}, 5, 0.8).map((hit) => hit.id)).toEqual([
			match.id,
		]);
		expect(
			repo.semantic(Float32Array.of(1, 0), "tiny", { min_similarity: 0.1 }, 5).map((hit) => hit.id),
		).toEqual([match.id, weak.id]);
		expect(() => repo.semantic(Float32Array.of(1, 0), "tiny", {}, 5, 1.1)).toThrow(/similarity/);
		const prior = process.env.MEMOLITE_NO_SQLITE_VEC;
		try {
			process.env.MEMOLITE_NO_SQLITE_VEC = "1";
			const fallback = new Repository(db, { sq8: false });
			expect(fallback.semantic(Float32Array.of(1, 0), "tiny", {}, 5, 0.8)).toEqual([
				{ id: match.id, similarity: 1 },
			]);
			expect(fallback.diagnostics().vector_strategy).toBe("js-exact");
		} finally {
			if (prior === undefined) delete process.env.MEMOLITE_NO_SQLITE_VEC;
			else process.env.MEMOLITE_NO_SQLITE_VEC = prior;
		}
	});

	it("retains conservative compatibility with adapters built before optional graph/version/SQ8 extensions", () => {
		const { repo } = connect();
		const legacy = new Proxy(repo, {
			get(target, key) {
				if (key === "hasEdges" || key === "changeVersion" || key === "prepareSq8") return undefined;
				const value = Reflect.get(target, key, target);
				return typeof value === "function" ? value.bind(target) : value;
			},
		}) as StoragePort;
		const federated = new FederatedStorage(legacy);
		expect(federated.hasEdges()).toBe(true); // unknown capability must not skip graph
		expect(federated.changeVersion()).toBe("unsupported|none");
		expect(federated.prepareSq8()).toMatchObject({
			enabled: false,
			status: "disabled",
			processed: 0,
		});
		expect(federated.count()).toBe(0);
	});

	it("observes edge creation/removal and change tokens from the same and independent connections", () => {
		const path = file();
		const { repo: first } = connect(path);
		const { repo: second } = connect(path);
		expect(first.hasEdges()).toBe(false);
		const initial = first.changeVersion();
		const a = add(second, "edge alpha", null);
		const b = add(second, "edge beta", null);
		second.link(a.id, b.id, "relates_to");
		expect(first.hasEdges()).toBe(true);
		expect(first.hasEdges({ scope: "project" })).toBe(true);
		expect(first.hasEdges({ scope: "global" })).toBe(false);
		expect(first.changeVersion()).not.toBe(initial);
		second.unlink(a.id, b.id, "relates_to");
		expect(first.hasEdges()).toBe(false);
		const beforeLocal = first.changeVersion();
		first.update({ id: a.id, importance: 5 });
		expect(first.changeVersion()).not.toBe(beforeLocal);
		const { repo: global } = connect(file());
		const federation = new FederatedStorage(first, global);
		const beforeGlobal = federation.changeVersion();
		const g1 = add(global, "shared one", null, "global");
		const g2 = add(global, "shared two", null, "global");
		global.link(g1.id, g2.id, "relates_to");
		expect(federation.changeVersion()).not.toBe(beforeGlobal);
		expect(federation.hasEdges({ scope: "global" })).toBe(true);
		expect(federation.hasEdges({ scope: "project" })).toBe(false);
	});
});

describe("optional persistent SQ8 candidate selection", () => {
	it("warms in bounded batches and uses exact fallback until complete; keeps v3 and authoritative embedding bytes unchanged", () => {
		const path = file();
		const initial = connect(path);
		const vectors = [
			Float32Array.of(1, 0),
			Float32Array.of(0.9, 0.1),
			Float32Array.of(0.3, 1),
			Float32Array.of(-1, 0),
		];
		const ids = vectors.map((vector, index) => add(initial.repo, `vector ${index}`, vector).id);
		const before = initial.db
			.prepare("SELECT id,embedding,revision FROM memories ORDER BY id")
			.all();
		initial.db.close();
		const { db, repo } = connect(path, true);
		expect(SCHEMA).toBe(3);
		expect(db.pragma("user_version", { simple: true })).toBe(3);
		expect(repo.prepareSq8(1)).toMatchObject({
			enabled: true,
			indexed: 1,
			missing: 3,
			processed: 1,
			status: "warming",
		});
		const query = Float32Array.of(1, 0);
		const during = repo.semantic(query, "tiny", {}, 3, 0.1);
		expect(during.map((hit) => hit.id)).toEqual(ids.slice(0, 3));
		expect(repo.diagnostics().vector_strategy).not.toBe("sq8");
		expect(repo.diagnostics().sq8_missing).toBe(0);
		const after = repo.semantic(query, "tiny", {}, 3, 0.1);
		expect(repo.diagnostics()).toMatchObject({
			vector_strategy: "sq8",
			sq8_status: "ready",
			sq8_indexed: 4,
			sq8_missing: 0,
		});
		expect(after).toEqual(during);
		for (const hit of after)
			expect(hit.similarity).toBe(cosine(query, vectors[ids.indexOf(hit.id)]!));
		expect(db.prepare("SELECT id,embedding,revision FROM memories ORDER BY id").all()).toEqual(
			before,
		);
		expect(
			db
				.prepare("SELECT length(bytes) len,dimension,scale,vector_norm FROM memory_vectors_sq8")
				.all(),
		).toEqual(
			expect.arrayContaining(
				vectors.map(() =>
					expect.objectContaining({
						len: 2,
						dimension: 2,
						scale: expect.any(Number),
						vector_norm: expect.any(Number),
					}),
				),
			),
		);
		expect(repo.semantic(query, "tiny", {}, 3, 0.8).map((hit) => hit.id)).toEqual(ids.slice(0, 2));
	});

	it("invalidates sidecars across exact-mode writers, respects revision guards, soft delete / restore and purge", () => {
		const path = file();
		const indexed = connect(path, true);
		const a = add(indexed.repo, "changing", Float32Array.of(1, 0));
		const b = add(indexed.repo, "stable", Float32Array.of(0, 1));
		expect(indexed.repo.prepareSq8(10)).toMatchObject({ indexed: 2, missing: 0, status: "ready" });
		expect(indexed.repo.semantic(Float32Array.of(1, 0), "tiny", {}, 3)[0]?.id).toBe(a.id);
		indexed.repo.semantic(Float32Array.of(1, 0), "tiny", {}, 3);
		if (indexed.repo.diagnostics().sq8_coarse_backend === "sqlite-vec-int8")
			expect(indexed.repo.diagnostics().sq8_readiness_cache_hits).toBeGreaterThan(0);
		const exact = connect(path, false);
		expect(exact.repo.setEmbedding(a.id, 99, Float32Array.of(0, 1), "tiny")).toBe(false);
		expect(
			indexed.db.prepare("SELECT COUNT(*) n FROM memory_vectors_sq8 WHERE memory_id=?").get(a.id),
		).toEqual({ n: 1 });
		expect(exact.repo.setEmbedding(a.id, 1, Float32Array.of(-1, 0), "tiny")).toBe(true);
		expect(
			indexed.db.prepare("SELECT COUNT(*) n FROM memory_vectors_sq8 WHERE memory_id=?").get(a.id),
		).toEqual({ n: 0 });
		expect(indexed.repo.diagnostics().sq8_missing).toBe(1);
		expect(indexed.repo.semantic(Float32Array.of(1, 0), "tiny", {}, 3)).toEqual([]);
		expect(indexed.repo.diagnostics().vector_strategy).not.toBe("sq8");
		expect(
			indexed.repo.semantic(Float32Array.of(0, 1), "tiny", {}, 3).map((hit) => hit.id),
		).toEqual([b.id]);
		expect(indexed.repo.diagnostics().vector_strategy).toBe("sq8");
		expect(exact.repo.softDelete(b.id)).toBe(true);
		expect(indexed.repo.semantic(Float32Array.of(0, 1), "tiny", {}, 3)).toEqual([]);
		expect(exact.repo.restore(b.id)).toBe(true);
		expect(
			indexed.repo.semantic(Float32Array.of(0, 1), "tiny", {}, 3).map((hit) => hit.id),
		).toEqual([b.id]);
		expect(exact.repo.softDelete(b.id)).toBe(true);
		expect(exact.repo.purge(b.id)).toBe(true);
		expect(
			indexed.db.prepare("SELECT COUNT(*) n FROM memory_vectors_sq8 WHERE memory_id=?").get(b.id),
		).toEqual({ n: 0 });
		expect(indexed.db.pragma("foreign_key_check")).toEqual([]);
	});

	it("caches only positive snapshot-stable active coverage, bounds entries, and never trusts a rolled-back index", () => {
		const { repo, db } = connect(":memory:", true);
		const a = add(repo, "first", Float32Array.of(1, 0));
		const b = add(repo, "second", Float32Array.of(0.9, 0.1));
		const query = Float32Array.of(1, 0);
		expect(() =>
			repo.transaction(() => {
				expect(repo.prepareSq8(10)).toMatchObject({ indexed: 2, missing: 0 });
				expect(repo.semantic(query, "tiny", { scope: "project" }, 2).map((hit) => hit.id)).toEqual([
					a.id,
					b.id,
				]);
				throw new Error("rollback fixture");
			}),
		).toThrow(/rollback fixture/);
		expect(db.prepare("SELECT COUNT(*) n FROM memory_vectors_sq8").get()).toEqual({ n: 0 });
		// total_changes includes rolled-back writes; a positive readiness result
		// from a caller-owned transaction must not be cached.
		expect(repo.semantic(query, "tiny", { scope: "project" }, 2).map((hit) => hit.id)).toEqual([
			a.id,
			b.id,
		]);
		expect(repo.diagnostics().vector_strategy).not.toBe("sq8");
		expect(repo.semantic(query, "tiny", { scope: "project" }, 2).map((hit) => hit.id)).toEqual([
			a.id,
			b.id,
		]);
		const backend = repo.diagnostics().sq8_coarse_backend;
		expect(["sqlite-vec-int8", "js-int8"]).toContain(backend);
		repo.semantic(query, "tiny", { scope: "project", category: "general" }, 2);
		if (backend === "sqlite-vec-int8")
			expect(repo.diagnostics().sq8_readiness_cache_hits).toBeGreaterThan(0);
		for (let i = 0; i < 36; i++) {
			repo.create(StoreSchema.parse({ content: `model fixture ${i}` }), query, `model-${i}`);
		}
		expect(repo.prepareSq8(100)).toMatchObject({ missing: 0 });
		for (let i = 0; i < 36; i++) repo.semantic(query, `model-${i}`, { scope: "project" }, 1);
		expect(repo.diagnostics().sq8_readiness_cache_entries).toBeLessThanOrEqual(32);
	});

	it("allows ready read-only SQ8, but missing sidecars use visible exact fallback without writes", () => {
		const path = file();
		const writable = connect(path, false);
		const memory = add(writable.repo, "shared vector", Float32Array.of(1, 0), "global");
		writable.db.close();
		const first = connect(path, true, true);
		expect(first.repo.semantic(Float32Array.of(1, 0), "tiny", { scope: "global" }, 2)).toEqual([
			{ id: memory.id, similarity: 1 },
		]);
		expect(first.repo.diagnostics().sq8_status).toBe("fallback");
		expect(first.repo.diagnostics().vector_strategy).not.toBe("sq8");
		expect(
			first.db.prepare("SELECT 1 FROM sqlite_master WHERE name='memory_vectors_sq8'").get(),
		).toBeUndefined();
		first.db.close();
		const warm = connect(path, true);
		expect(warm.repo.prepareSq8(10, "global")).toMatchObject({ indexed: 1, missing: 0 });
		warm.db.close();
		const readonly = connect(path, true, true);
		expect(readonly.repo.semantic(Float32Array.of(1, 0), "tiny", { scope: "global" }, 2)).toEqual([
			{ id: memory.id, similarity: 1 },
		]);
		expect(readonly.repo.diagnostics("global")).toMatchObject({
			vector_strategy: "sq8",
			sq8_status: "ready",
		});
	});

	it("logical federation read-only prevents SQ8 lazy/explicit writes even on a writable shared handle", () => {
		const { repo: project } = connect(":memory:", true);
		const { repo: global, db } = connect(":memory:", true);
		const memory = add(global, "global logical readonly", Float32Array.of(1, 0), "global");
		const storage = new FederatedStorage(project, global, { globalReadOnly: true });
		const count = () => db.prepare("SELECT COUNT(*) n FROM memory_vectors_sq8").get();
		expect(count()).toEqual({ n: 0 });
		expect(storage.semantic(Float32Array.of(1, 0), "tiny", { scope: "global" }, 3)).toEqual([
			{ id: memory.id, similarity: 1 },
		]);
		expect(count()).toEqual({ n: 0 });
		storage.prepareSq8(10, "global");
		expect(count()).toEqual({ n: 0 });
		expect(global.diagnostics().vector_strategy).not.toBe("sq8");
		// An explicitly prepared shared index can then serve read-only queries
		// without further mutation; this setup is outside the read-only facade.
		global.prepareSq8(10, "global");
		const before = global.changeVersion();
		expect(storage.semantic(Float32Array.of(1, 0), "tiny", { scope: "global" }, 3)).toEqual([
			{ id: memory.id, similarity: 1 },
		]);
		expect(global.diagnostics().vector_strategy).toBe("sq8");
		expect(global.changeVersion()).toBe(before);
	});

	it("never silently searches only a partial index if an original vector cannot be quantized", () => {
		const { repo, db } = connect(":memory:", true);
		const valid = add(repo, "valid", Float32Array.of(1, 0));
		const corrupted = add(repo, "corrupt", Float32Array.of(1, 0));
		const bytes = Buffer.alloc(8);
		bytes.writeFloatLE(Number.NaN, 0);
		bytes.writeFloatLE(1, 4);
		db.prepare("UPDATE memories SET embedding=? WHERE id=?").run(bytes, corrupted.id);
		expect(repo.prepareSq8(10)).toMatchObject({ indexed: 1, missing: 1, processed: 1 });
		expect(repo.prepareSq8(10)).toMatchObject({
			indexed: 1,
			missing: 1,
			processed: 0,
			status: "fallback",
		});
		expect(repo.semantic(Float32Array.of(1, 0), "tiny", {}, 2)).toEqual([
			{ id: valid.id, similarity: 1 },
		]);
		expect(repo.diagnostics().vector_strategy).not.toBe("sq8");
		expect(repo.diagnostics().sq8_status).toBe("fallback");
	});
});
