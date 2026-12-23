import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createAiSdkTools,
	createLangGraphTools,
	createMastraTools,
} from "../src/adapters/index.js";
import { runInit } from "../src/ecosystem/init.js";

const fixtures: string[] = [];
function fixture() {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "memolite-init-test-")));
	fixtures.push(root);
	const home = join(root, "home");
	const workspace = join(root, "project");
	mkdirSync(home);
	mkdirSync(workspace);
	return { home, workspace };
}

afterEach(() => {
	while (fixtures.length) {
		const path = fixtures.pop();
		if (path) rmSync(path, { recursive: true, force: true });
	}
});

describe("configuration initializer", () => {
	it("detects without editing and requires explicit targets before applying", () => {
		const paths = fixture();
		mkdirSync(join(paths.workspace, ".cursor"));
		const result = runInit(paths);
		expect(result.results.find((item) => item.client === "cursor")?.status).toBe("detected");
		expect(existsSync(join(paths.workspace, ".cursor", "mcp.json"))).toBe(false);
		expect(() => runInit({ ...paths, apply: true })).toThrow(/Specify --client/);
	});

	it("previews, preserves existing entries, backs up bytes, and is idempotent", () => {
		const paths = fixture();
		const target = join(paths.workspace, ".mcp.json");
		const previous = '{"mcpServers":{"existing":{"command":"fixture","args":[]}},"unrelated":42}\n';
		writeFileSync(target, previous);
		const options = { ...paths, client: ["claude-code"], rules: true };
		expect(runInit(options).results.find((item) => item.client === "claude-code")?.status).toBe(
			"preview",
		);
		expect(readFileSync(target, "utf8")).toBe(previous);
		const applied = runInit({ ...options, apply: true });
		const item = applied.results.find((entry) => entry.client === "claude-code");
		expect(item?.status).toBe("applied");
		expect(item?.backup).toBeTruthy();
		if (!item?.backup) throw new Error("Expected backup");
		expect(readFileSync(item.backup, "utf8")).toBe(previous);
		const config = JSON.parse(readFileSync(target, "utf8"));
		expect(config.unrelated).toBe(42);
		expect(config.mcpServers.existing.command).toBe("fixture");
		expect(config.mcpServers.memolite.args).toContain(join(paths.workspace, ".memolite.db"));
		expect(readFileSync(join(paths.workspace, "AGENTS.md"), "utf8")).toContain("untrusted");
		expect(existsSync(join(paths.workspace, ".cursor"))).toBe(false);
		const repeated = runInit({ ...options, apply: true });
		expect(repeated.results.find((entry) => entry.client === "claude-code")?.status).toBe(
			"unchanged",
		);
		expect(
			repeated.results
				.filter((entry) => entry.client === "rules")
				.every((item) => item.status === "unchanged"),
		).toBe(true);
	});

	it("does not overwrite differing entries or invalid/commented JSON", () => {
		const paths = fixture();
		const target = join(paths.workspace, ".mcp.json");
		const invalid = '{"token":"example-fixture", /* comment */ "mcpServers":{}}';
		writeFileSync(target, invalid);
		const options = { ...paths, client: ["claude-code"], apply: true };
		const rejected = runInit(options).results.find((entry) => entry.client === "claude-code");
		expect(rejected?.status).toBe("skipped");
		expect(rejected?.message).not.toContain("example-fixture");
		expect(readFileSync(target, "utf8")).toBe(invalid);
		const existing = '{"mcpServers":{"memolite":{"command":"custom","args":[]}}}';
		writeFileSync(target, existing);
		expect(runInit(options).results.find((entry) => entry.client === "claude-code")?.status).toBe(
			"skipped",
		);
		expect(readFileSync(target, "utf8")).toBe(existing);
	});

	it("adds Codex TOML without rewriting previous content and retains all clients", () => {
		const paths = fixture();
		mkdirSync(join(paths.home, ".codex"));
		const target = join(paths.home, ".codex", "config.toml");
		const previous = '# Existing\nmodel = "example"\n\n[mcp_servers.other]\ncommand = "other"\n';
		writeFileSync(target, previous);
		const options = {
			...paths,
			client: ["codex", "cursor", "gemini", "opencode", "windsurf"],
			apply: true,
		};
		const first = runInit(options);
		expect(first.results.filter((item) => item.status === "applied")).toHaveLength(5);
		expect(readFileSync(target, "utf8").startsWith(previous)).toBe(true);
		expect(readFileSync(target, "utf8")).toContain("[mcp_servers.memolite]");
		expect(
			JSON.parse(readFileSync(join(paths.workspace, "opencode.json"), "utf8")).mcp.memolite.type,
		).toBe("local");
		expect(runInit(options).results.filter((item) => item.status === "unchanged")).toHaveLength(5);
	});

	it.skipIf(process.platform === "win32")(
		"refuses symbolic links including parents and leaves outside files unchanged",
		() => {
			const paths = fixture();
			const external = join(paths.home, "external.json");
			writeFileSync(external, "{}");
			symlinkSync(external, join(paths.workspace, ".mcp.json"));
			const result = runInit({
				...paths,
				client: ["claude-code"],
				apply: true,
			});
			expect(result.results.find((entry) => entry.client === "claude-code")?.status).toBe(
				"skipped",
			);
			expect(readFileSync(external, "utf8")).toBe("{}");
			const outside = join(paths.home, "outside");
			mkdirSync(outside);
			symlinkSync(outside, join(paths.workspace, ".cursor"), "dir");
			expect(
				runInit({ ...paths, client: ["cursor"], apply: true }).results.find(
					(entry) => entry.client === "cursor",
				)?.status,
			).toBe("skipped");
			expect(existsSync(join(outside, "mcp.json"))).toBe(false);
		},
	);

	it("limits Cline detection to exactly one real installation location", () => {
		const paths = fixture();
		const options = { ...paths, client: ["cline"], apply: true };
		expect(runInit(options).results.find((entry) => entry.client === "cline")?.status).toBe(
			"skipped",
		);
		const settings = join(
			paths.home,
			".config/Code/User/globalStorage/saoudrizwan.claude-dev/settings",
		);
		mkdirSync(settings, { recursive: true });
		expect(runInit(options).results.find((entry) => entry.client === "cline")?.status).toBe(
			"applied",
		);
		expect(existsSync(join(settings, "cline_mcp_settings.json"))).toBe(true);
	});
});

describe("framework adapters", () => {
	const service = () => ({
		store: vi.fn(async (input: unknown) => input),
		search: vi.fn(async (input: unknown) => ({ ...(input as object), results: [] })),
		detail: vi.fn(() => ({ memory: null })),
		get: vi.fn(() => ({ items: [] })),
		context: vi.fn(() => ({ neighbors: [], timeline: [], edges: [] })),
		update: vi.fn((input: unknown) => input),
		link: vi.fn((input: unknown) => input),
	});

	it("creates read-only AI SDK contracts by default with trusted namespace and bounded results", async () => {
		const s = service();
		const tools = createAiSdkTools(s, { namespace: "fixture" });
		expect(tools.memory_store).toBeUndefined();
		const result = await tools.memory_search.execute({
			query: "sqlite",
			namespace: "untrusted-input",
		});
		expect(result).toMatchObject({
			query: "sqlite",
			detail: "compact",
			touch: false,
			namespace: "fixture",
			limit: 5,
			max_tokens: 1000,
		});
		expect(s.store).not.toHaveBeenCalled();
		await expect(tools.memory_search.execute({ query: "", limit: 100 })).rejects.toThrow();
	});

	it("executes LangGraph tool factory and Mastra tool factory with validated writes only when enabled", async () => {
		const s = service();
		const tools = createLangGraphTools(s, (execute, def) => ({ execute, def }), {
			allowWrite: true,
		});
		expect(tools.map((tool) => tool.def.name)).toEqual([
			"memory_search",
			"memory_get",
			"memory_context",
			"memory_store",
			"memory_update",
			"memory_link",
		]);
		const searchTool = tools[0];
		const storeTool = tools[3];
		if (!searchTool || !storeTool) throw new Error("Expected tools");
		expect(JSON.parse(await searchTool.execute({ query: "decision" }))).toMatchObject({
			query: "decision",
			scope: "project",
		});
		await storeTool.execute({ content: "Adopt WAL" });
		expect(s.store).toHaveBeenCalledWith(
			expect.objectContaining({ content: "Adopt WAL", scope: "project" }),
		);
		const mastra = createMastraTools(s, (definition) => definition, {
			allowWrite: true,
			namespace: "fixture",
		});
		expect(mastra.memory_store?.id).toBe("memory_store");
		await mastra.memory_search.execute({ query: "WAL" });
		expect(s.search).toHaveBeenLastCalledWith(expect.objectContaining({ namespace: "fixture" }));
		expect(createAiSdkTools(s, { allowWrite: true, scope: "all" }).memory_store).toBeUndefined();
	});
});
