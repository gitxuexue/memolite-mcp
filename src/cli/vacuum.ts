import { lstatSync, realpathSync, statSync } from "node:fs";
import { dirname, parse, resolve } from "node:path";
import Database from "better-sqlite3";
import { defaultPath, globalDefaultPath, SCHEMA } from "../db/client.js";
import { allowOnly, print, truth, type Values } from "./args.js";

/** Reject symlinks (including parents) and hardlinks before opening a maintenance target. */
function regularPath(path: string): { dev: number; ino: number } {
	if (path === ":memory:" || !path.trim())
		throw Error("Vacuum requires an existing database file.");
	const absolute = resolve(path);
	const stat = lstatSync(absolute);
	if (process.platform !== "win32" && (stat.mode & 0o222) === 0)
		throw Error("Vacuum database is read-only.");
	if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)
		throw Error("Vacuum database must be a regular file, not a link.");
	for (
		let current = dirname(absolute);
		current !== parse(current).root;
		current = dirname(current)
	) {
		// lstat.isSymbolicLink includes Windows junctions.
		if (lstatSync(current).isSymbolicLink())
			throw Error("Vacuum path must not traverse a symbolic link.");
	}
	if (realpathSync.native(absolute) !== absolute && process.platform !== "win32")
		throw Error("Vacuum path must not traverse a symbolic link.");
	// Reject sidecar symlinks/hardlinks before SQLite opens or truncates them.
	for (const suffix of ["-wal", "-shm", "-journal"]) {
		try {
			const sidecar = lstatSync(absolute + suffix);
			if (!sidecar.isFile() || sidecar.isSymbolicLink() || sidecar.nlink !== 1)
				throw Error("Vacuum refused an unsafe SQLite sidecar.");
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
		}
	}
	return { dev: stat.dev, ino: stat.ino };
}

function checkpoint(db: Database.Database): void {
	const [result] = db.pragma("wal_checkpoint(TRUNCATE)") as Array<{ busy: number }>;
	if (result?.busy !== 0)
		throw Error(
			"Vacuum could not acquire an exclusive WAL checkpoint. Close other connections and retry.",
		);
}

/** Non-creating, non-migrating maintenance. Does not open the other scope. */
export function vacuumDatabase(path: string) {
	const identity = regularPath(path);
	const bytesBefore = statSync(path).size;
	let db: Database.Database | undefined;
	try {
		db = new Database(path, { fileMustExist: true, timeout: 1000 });
		const afterOpen = regularPath(path);
		if (identity.dev !== afterOpen.dev || identity.ino !== afterOpen.ino)
			throw Error("Vacuum database changed while opening.");
		// Connection-local exclusive locking keeps the integrity check and compaction isolated.
		db.pragma("locking_mode = EXCLUSIVE");
		const version = db.pragma("user_version", { simple: true });
		const tables = db
			.prepare(
				"SELECT name FROM sqlite_master WHERE type='table' AND name IN ('memories','memories_fts','meta','revisions','memory_edges','sessions')",
			)
			.all();
		if (version !== SCHEMA || tables.length !== 6)
			throw Error(
				"Vacuum requires an existing current-schema MemoLite database; no migration is performed.",
			);
		db.pragma("foreign_keys = ON");
		checkpoint(db);
		// Integrity-check the external-content FTS index first and after VACUUM;
		// SQLite may rewrite implicit rowids in tables without an INTEGER PRIMARY KEY.
		const integrity = "INSERT INTO memories_fts(memories_fts,rank) VALUES('integrity-check',1)";
		db.exec(integrity);
		db.exec("VACUUM");
		try {
			db.exec(integrity);
		} catch {
			db.exec("INSERT INTO memories_fts(memories_fts) VALUES('rebuild')");
			db.exec(integrity);
		}
		checkpoint(db);
		return { bytes_before: bytesBefore, bytes_after: statSync(path).size };
	} catch (err) {
		if (
			(err as { code?: string }).code?.startsWith("SQLITE_BUSY") ||
			(err as { code?: string }).code?.startsWith("SQLITE_LOCKED")
		)
			throw Error("Vacuum database is busy. Close other connections and retry.");
		if ((err as { code?: string }).code?.startsWith("SQLITE_READONLY"))
			throw Error("Vacuum database is read-only.");
		throw err;
	} finally {
		db?.close();
	}
}

export function runVacuum(root: string, values: Values, positionals: string[]) {
	allowOnly(values, ["root", "db", "global-db", "scope", "no-global", "global-read-only"]);
	const scope = values.scope;
	if (positionals.length !== 1 || (scope !== "project" && scope !== "global"))
		throw Error("Expected vacuum --scope project|global.");
	if (
		scope === "global" &&
		(values.db !== undefined ||
			values["no-global"] ||
			truth(process.env.MEMOLITE_NO_GLOBAL) ||
			values["global-read-only"])
	)
		throw Error(
			"Global vacuum conflicts with --db, disabled global storage, or --global-read-only.",
		);
	if (scope === "project" && (values["global-db"] !== undefined || values["global-read-only"]))
		throw Error("Project vacuum does not accept global database options.");
	const selected =
		scope === "project"
			? (values.db ?? process.env.MEMOLITE_DB_PATH ?? defaultPath(root))
			: (values["global-db"] ?? process.env.MEMOLITE_GLOBAL_DB_PATH ?? globalDefaultPath());
	if (!selected.trim() || selected === ":memory:")
		throw Error("Vacuum requires an existing database file.");
	print({ ok: true, scope, ...vacuumDatabase(resolve(root, selected)) });
}
