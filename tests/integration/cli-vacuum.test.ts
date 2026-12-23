import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { openDatabase } from "../../src/db/client.js";

const cli = resolve("dist/cli.js");
const env = Object.fromEntries(
	Object.entries(process.env).filter(([key]) => !key.startsWith("MEMOLITE_")),
);
function call(root: string, args: string[]) {
	return spawnSync(process.execPath, [cli, ...args, "--root", root], { env, encoding: "utf8" });
}
function seed(path: string) {
	const db = openDatabase(path);
	db.pragma("wal_autocheckpoint=0");
	const insert = db.prepare(
		"INSERT INTO memories(id,content,lexical,hash,category,scope,importance,created_at,updated_at,last_accessed_at,title) VALUES(?,?,?,?,'general','project',3,0,0,0,?)",
	);
	db.transaction(() => {
		for (let i = 0; i < 140; i++)
			insert.run(
				String(i),
				`content ${i}${" ".repeat(4096)}`,
				`fixture ${i}`,
				String(i),
				`fixture ${i}`,
			);
		db.exec("DELETE FROM memories WHERE CAST(id AS INTEGER) % 2 = 0");
	})();
	return db;
}
it("explicit scoped vacuum compacts freelist, preserves searchable rows, never opens other DB", () => {
	const root = realpathSync.native(mkdtempSync(join(tmpdir(), "memolite-vacuum-")));
	const path = join(root, ".memolite.db");
	let db: Database.Database | undefined;
	try {
		db = seed(path);
		db.pragma("wal_checkpoint(TRUNCATE)");
		expect(db.pragma("freelist_count", { simple: true })).toBeGreaterThan(0);
		db.close();
		const output = call(root, ["vacuum", "--scope", "project"]);
		expect(output.stderr).toBe("");
		expect(output.status).toBe(0);
		const report = JSON.parse(output.stdout);
		expect(report.bytes_after).toBeLessThan(report.bytes_before);
		expect(existsSync(join(root, "global.db"))).toBe(false);
		db = new Database(path);
		expect(db.prepare("SELECT count(*) AS n FROM memories").get()).toEqual({ n: 70 });
		expect(
			db.prepare("SELECT count(*) AS n FROM memories_fts WHERE memories_fts MATCH 'fixture'").get(),
		).toEqual({ n: 70 });
		db.close();
		const global = join(root, "global.db");
		db = seed(global);
		db.close();
		const projectBefore = readFileSync(path);
		const globalOutput = call(root, ["vacuum", "--scope", "global", "--global-db", global]);
		expect(globalOutput.status).toBe(0);
		expect(readFileSync(path)).toEqual(projectBefore);
	} finally {
		if (db?.open) db.close();
		rmSync(root, { recursive: true, force: true });
	}
}, 20000);

it("rejects missing, ambiguous, foreign, symlink, read-only and busy targets", () => {
	const root = realpathSync.native(mkdtempSync(join(tmpdir(), "memolite-vacuum-invalid-")));
	const path = join(root, ".memolite.db");
	let db: Database.Database | undefined, reader: Database.Database | undefined;
	try {
		expect(call(root, ["vacuum"]).status).toBe(1);
		expect(call(root, ["vacuum", "--scope", "project"]).status).toBe(1);
		expect(existsSync(path)).toBe(false);
		const foreign = join(root, "foreign.db");
		db = new Database(foreign);
		db.exec("CREATE TABLE other(id TEXT)");
		db.close();
		const before = readFileSync(foreign);
		expect(call(root, ["vacuum", "--scope", "project", "--db", foreign]).status).toBe(1);
		expect(readFileSync(foreign)).toEqual(before);
		db = seed(path);
		if (process.platform !== "win32") {
			const link = join(root, "link.db");
			symlinkSync(path, link);
			expect(call(root, ["vacuum", "--scope", "project", "--db", link]).status).toBe(1);
			chmodSync(path, 0o400);
			expect(call(root, ["vacuum", "--scope", "project"]).status).toBe(1);
			chmodSync(path, 0o600);
		}
		expect(
			call(root, ["vacuum", "--scope", "global", "--global-db", path, "--global-read-only"]).status,
		).toBe(1);
		expect(
			call(root, ["vacuum", "--scope", "global", "--global-db", path, "--no-global"]).status,
		).toBe(1);
		reader = new Database(path);
		reader.exec("BEGIN");
		reader.prepare("SELECT count(*) FROM memories").get();
		db.exec("UPDATE memories SET importance=4");
		const busy = call(root, ["vacuum", "--scope", "project"]);
		expect(busy.status).toBe(1);
		expect(busy.stderr).toMatch(/busy|checkpoint/i);
	} finally {
		if (reader?.open) reader.close();
		if (db?.open) db.close();
		rmSync(root, { recursive: true, force: true });
	}
}, 20000);
it("validates search configuration before database creation", () => {
	const root = realpathSync.native(mkdtempSync(join(tmpdir(), "memolite-cli-config-")));
	try {
		for (const args of [
			["serve", "--min-similarity", "1.1"],
			["serve", "--graph-mode", "random"],
			["serve", "--quantize", "int4"],
			["vacuum", "--scope", "project", "--quantize", "sq8"],
			["backup", "snapshot.db", "--min-similarity", "0.25"],
		]) {
			expect(call(root, args).status).toBe(1);
			expect(existsSync(join(root, ".memolite.db"))).toBe(false);
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
