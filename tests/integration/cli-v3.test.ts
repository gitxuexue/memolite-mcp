import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
	mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { it, expect } from "vitest";
const cli = resolve("dist/cli.js");
const env = Object.fromEntries(
	Object.entries(process.env).filter(([key]) => !key.startsWith("MEMOLITE_")),
);
function call(root: string, args: string[], payload?: object) {
	return JSON.parse(
		execFileSync(process.execPath, [cli, ...args, "--root", root], {
			env,
			encoding: "utf8",
			input: payload === undefined ? undefined : JSON.stringify(payload),
		}),
	);
}
it("actual hook CLI is deterministic, creates failure draft and explicit active memory; compile preserves user text", () => {
	const root = realpathSync.native(mkdtempSync(join(tmpdir(), "memolite-v3-hook-")));
	try {
		const sessionId = "fixture-session";
		const failure = call(root, ["hook", "generic", "post-tool-failure", "--apply"], {
			kind: "post-tool-failure",
			sessionId,
			command: "npm test",
		});
		expect(failure.state).toBe("recorded");
		expect(existsSync(join(root, ".memolite.db"))).toBe(false);
		const success = call(root, ["hook", "generic", "post-tool-success", "--apply"], {
			kind: "post-tool-success",
			sessionId,
			command: "npm test",
		});
		expect(success.matched).toBe(true);
		expect(success.draft.status).toBe("draft");
		const remember = call(root, ["hook", "generic", "user-prompt", "--apply"], {
			kind: "user-prompt",
			sessionId,
			prompt: "记住：使用事务保护架构变更",
		});
		expect(remember.state).toBe("captured");
		expect(remember.capture.status).toBe("active");
		const context = call(root, ["hook", "generic", "session-start"], {
			kind: "session-start",
			sessionId,
		});
		expect(context.estimated_tokens).toBeLessThanOrEqual(400);
		expect(context.additionalContext).toContain("使用事务保护架构变更");
		const original = "# Project\n\nUser-authored exact instructions.\n";
		const agents = join(root, "AGENTS.md");
		writeFileSync(agents, original);
		const preview = call(root, ["compile", "--target", "AGENTS.md", "--max-tokens", "1200"]);
		expect(preview.state).toBe("would_update");
		expect(readFileSync(agents, "utf8")).toBe(original);
		const applied = call(root, ["compile", "--target", "AGENTS.md", "--apply"]);
		expect(applied.state).toBe("written");
		const after = readFileSync(agents, "utf8");
		expect(after.startsWith(original)).toBe(true);
		expect(after).toContain("使用事务保护架构变更");
		const repeated = call(root, ["compile", "--target", "AGENTS.md", "--apply"]);
		expect(repeated.state).toBe("unchanged");
		expect(readFileSync(agents, "utf8")).toBe(after);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}, 20000);
it("two actual stdio servers federate global memory but strictly isolate project memory", async () => {
	const root = realpathSync.native(mkdtempSync(join(tmpdir(), "memolite-v3-federation-")));
	let a: Client | undefined, b: Client | undefined, c: Client | undefined;
	try {
		const first = join(root, "a"),
			second = join(root, "b");
		mkdirSync(first);
		mkdirSync(second);
		const global = join(root, "global.db");
		const launch = async (name: string, project: string, disable = false) => {
			const client = new Client({ name, version: "1.0.0" });
			await client.connect(
				new StdioClientTransport({
					command: process.execPath,
					args: [
						cli,
						"--root",
						project,
						"--no-embedding",
						...(disable ? ["--no-global"] : ["--global-db", global]),
					],
					env: env as Record<string, string>,
					stderr: "pipe",
				}),
			);
			return client;
		};
		a = await launch("project-a", first);
		b = await launch("project-b", second);
		const local = await a.callTool({
			name: "memory_store",
			arguments: { content: "alpha-only secretless fixture project decision", scope: "project" },
		});
		const shared = await a.callTool({
			name: "memory_store",
			arguments: { content: "portable common formatting convention", scope: "global" },
		});
		expect(local.isError).not.toBe(true);
		expect(shared.isError).not.toBe(true);
		const yes = await b.callTool({
			name: "memory_search",
			arguments: { query: "portable common formatting", scope: "all", detail: "full" },
		});
		const no = await b.callTool({
			name: "memory_search",
			arguments: { query: "alpha-only secretless fixture", scope: "all", detail: "full" },
		});
		expect(JSON.stringify(yes)).toContain("portable common formatting convention");
		expect(JSON.stringify(no)).not.toContain("alpha-only secretless");
		c = await launch("isolated-project", second, true);
		const isolated = await c.callTool({
			name: "memory_search",
			arguments: { query: "portable common formatting", scope: "all" },
		});
		expect((isolated.structuredContent as any).results).toHaveLength(0);
	} finally {
		await a?.close();
		await b?.close();
		await c?.close();
		rmSync(root, { recursive: true, force: true });
	}
}, 20000);
