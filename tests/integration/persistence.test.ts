import { it, expect } from "vitest";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { openDatabase } from "../../src/db/client.js";
import { Repository } from "../../src/db/repository.js";
import { StoreSchema } from "../../src/types.js";
it("persists across sessions and backs up live WAL consistently", async () => {
	const dir = mkdtempSync(join(tmpdir(), "memolite-test-"));
	const path = join(dir, "memory.db"),
		backup = join(dir, "copy.db");
	try {
		let db = openDatabase(path);
		let r = new Repository(db);
		const a = r.create(
			StoreSchema.parse({ content: "Remember architectural invariant" }),
			null,
			null,
		);
		await db.backup(backup);
		db.close();
		db = openDatabase(path);
		r = new Repository(db);
		expect(r.get(a.id)?.content).toBe(a.content);
		db.close();
		const copy = openDatabase(backup);
		expect(new Repository(copy).get(a.id)?.content).toBe(a.content);
		copy.close();
		const next = join(dir, "cli-backup.db");
		execFileSync(process.execPath, [
			"dist/cli.js",
			"backup",
			next,
			"--db",
			path,
			"--no-embedding",
			"--no-global",
		]);
		expect(existsSync(next)).toBe(true);
		expect(() =>
			execFileSync(
				process.execPath,
				["dist/cli.js", "backup", next, "--db", path, "--no-embedding", "--no-global"],
				{ stdio: "pipe" },
			),
		).toThrow();
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
