import { mkdtempSync, mkdirSync, rmSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import { sameDirectory } from "../../src/utils/same-directory.js";
it("compares filesystem identity, not just path spelling, and rejects a different directory", () => {
	const root = mkdtempSync(join(tmpdir(), "memolite-path-"));
	try {
		const actual = join(root, "actual");
		const other = join(root, "different");
		mkdirSync(actual);
		mkdirSync(other);
		const alias = join(root, "alias");
		symlinkSync(actual, alias, process.platform === "win32" ? "junction" : "dir");
		expect(sameDirectory(actual, alias)).toBe(true);
		expect(sameDirectory(actual, realpathSync.native(alias))).toBe(true);
		expect(sameDirectory(actual, other)).toBe(false);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
