import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const executable = resolve("dist/cli.js");
const env = Object.fromEntries(
	Object.entries(process.env).filter(([key]) => !key.startsWith("MEMOLITE_")),
);

function invoke(root: string, args: string[], custom: Record<string, string> = {}) {
	return execFileSync(process.execPath, [executable, ...args, "--root", root], {
		encoding: "utf8",
		env: { ...env, MEMOLITE_NO_GLOBAL: "true", ...custom },
		stdio: "pipe",
	});
}
function json(root: string, args: string[], custom: Record<string, string> = {}) {
	return JSON.parse(invoke(root, args, custom));
}
function fixture(): string {
	return realpathSync(mkdtempSync(join(tmpdir(), "memolite-cli-v2-")));
}

describe("v2 CLI entrypoints", () => {
	it("validates command arguments before database creation and reports schema diagnostics", () => {
		const root = fixture();
		try {
			const path = join(root, "unexpected.db");
			expect(() => invoke(root, ["reindex", "--limit", "oops", "--db", path])).toThrow();
			expect(() => invoke(root, ["serve", "--transport", "elsewhere", "--db", path])).toThrow();
			expect(() => invoke(root, ["doctor", "--provider", "noneexistent", "--db", path])).toThrow();
			expect(() => invoke(root, ["distill", "--db", path])).toThrow();
			expect(existsSync(path)).toBe(false);
			const report = json(root, ["doctor", "--db", ":memory:", "--no-embedding"]);
			expect(report).toMatchObject({
				ok: true,
				schema_version: 3,
				fts5: { enabled: 1 },
				embedding_status: "disabled",
			});
			expect(report.embedding_diagnostics.provider).toBe("disabled");
			expect(
				invoke(root, ["replay", "--db", ":memory:", "--no-embedding", "--format", "markdown"]),
			).toContain("# MemoLite evolution snapshot");
		} finally {
			rmSync(root, { force: true, recursive: true });
		}
	});

	it("previews init without opening a database and only applies named client settings", () => {
		const root = fixture();
		try {
			const configPath = join(root, ".cursor", "mcp.json");
			const database = join(root, ".memolite.db");
			const preview = json(root, ["init", "--client", "cursor", "--no-embedding"]);
			expect(preview.mode).toBe("preview");
			expect(existsSync(configPath)).toBe(false);
			expect(existsSync(database)).toBe(false);
			const applied = json(root, ["init", "--client", "cursor", "--apply", "--no-embedding"]);
			expect(
				applied.results.find((result: { client: string }) => result.client === "cursor").status,
			).toBe("applied");
			const config = JSON.parse(readFileSync(configPath, "utf8"));
			expect(config.mcpServers.memolite.command).toBe("npx");
			expect(config.mcpServers.memolite.args).toContain("--no-embedding");
			expect(config.mcpServers.memolite.args).toContain(database);
			expect(existsSync(database)).toBe(false);
		} finally {
			rmSync(root, { force: true, recursive: true });
		}
	});

	it("captures marked real Git messages, without remote embedding or accidental DB selection", () => {
		const root = fixture();
		try {
			execFileSync("git", ["init", "-q", root], { stdio: "pipe" });
			execFileSync(
				"git",
				[
					"-C",
					root,
					"-c",
					"user.name=Fixture",
					"-c",
					"user.email=fixture@example.invalid",
					"commit",
					"--allow-empty",
					"-qm",
					"Implementation\n\nADR: Use indexed exact queries\nLESSON: Validate migrations\nUnmarked ignored",
				],
				{ stdio: "pipe" },
			);
			const projectDb = join(root, ".memolite.db");
			const foreignDb = join(root, "unexpected.db");
			const custom = {
				MEMOLITE_DB_PATH: foreignDb,
				MEMOLITE_EMBEDDING_PROVIDER: "ollama",
				MEMOLITE_EMBEDDING_BASE_URL: "http://untrusted.invalid",
			};
			const preview = json(root, ["capture", "commit"], custom);
			expect(preview.applied).toBe(false);
			expect(preview.memories).toHaveLength(2);
			expect(existsSync(projectDb)).toBe(false);
			expect(existsSync(foreignDb)).toBe(false);
			const applied = json(root, ["capture", "commit", "--apply"], custom);
			expect(applied.applied).toBe(true);
			expect(applied.outcomes).toHaveLength(2);
			expect(existsSync(projectDb)).toBe(true);
			expect(existsSync(foreignDb)).toBe(false);
			const exported = json(root, ["export", "--no-embedding"]);
			expect(exported.memories).toHaveLength(2);
			expect(exported.memories.map((memory: { content: string }) => memory.content)).toEqual(
				expect.arrayContaining(["Use indexed exact queries", "Validate migrations"]),
			);
			const again = json(root, ["capture", "commit", "--apply"], custom);
			expect(
				again.outcomes.every((item: { action: string }) => item.action === "deduplicated"),
			).toBe(true);
		} finally {
			rmSync(root, { force: true, recursive: true });
		}
	});

	it("round-trips approved rule Markdown using preview/apply and stable IDs", () => {
		const root = fixture();
		try {
			writeFileSync(
				join(root, "AGENTS.md"),
				"Design rule: run integration tests before release.\n",
				"utf8",
			);
			const projectDb = join(root, ".memolite.db");
			const importDb = join(root, "import.db");
			const preview = json(root, ["sync", "rules", "--rule", "AGENTS.md"]);
			expect(preview.applied).toBe(false);
			expect(preview.memories).toHaveLength(1);
			expect(existsSync(projectDb)).toBe(false);
			expect(json(root, ["sync", "rules", "--rule", "AGENTS.md", "--apply"]).outcomes).toHaveLength(
				1,
			);
			const original = json(root, ["export", "--no-embedding"]).memories;
			json(root, ["sync", "export"]);
			const importedPreview = json(root, ["sync", "import", "--db", importDb]);
			expect(importedPreview).toMatchObject({ applied: false, planned: 1 });
			expect(existsSync(importDb)).toBe(false);
			expect(json(root, ["sync", "import", "--db", importDb, "--apply"])).toMatchObject({
				applied: true,
				created: 1,
			});
			const imported = json(root, ["export", "--db", importDb, "--no-embedding"]).memories;
			expect(imported[0]).toMatchObject({
				id: original[0].id,
				content: original[0].content,
				tags: original[0].tags,
			});
			expect(json(root, ["sync", "import", "--db", importDb, "--apply"])).toMatchObject({
				applied: true,
				created: 0,
				unchanged: 1,
			});
		} finally {
			rmSync(root, { force: true, recursive: true });
		}
	});
});
