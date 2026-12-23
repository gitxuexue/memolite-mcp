import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { openDatabase } from "../../src/db/client.js";
const cli = resolve("dist/cli.js");
const env = Object.fromEntries(
	Object.entries(process.env).filter(([key]) => !key.startsWith("MEMOLITE_")),
);
it("actual cursor CLI hook wire preserves context schemas, isolates root and avoids raw output/DB on failure", () => {
	const root = realpathSync.native(mkdtempSync(join(tmpdir(), "memolite-cursor-cli-")));
	try {
		const call = (client: string, kind: string, payload: unknown, apply = true) =>
			JSON.parse(
				execFileSync(
					process.execPath,
					[
						cli,
						"hook",
						client,
						kind,
						"--root",
						root,
						"--no-embedding",
						...(apply ? ["--apply"] : []),
					],
					{ env, encoding: "utf8", input: JSON.stringify(payload) },
				),
			);
		const base = {
			conversation_id: "fixture",
			session_id: "fixture",
			workspace_roots: [root],
			cwd: root,
			tool_name: "Shell",
			tool_input: { command: "npm test" },
		};
		const failure = {
			...base,
			hook_event_name: "postToolUseFailure",
			failure_type: "error",
			error_message: "RAW_PRIVATE_ERROR",
		};
		expect(call("cursor", "post-tool-failure", failure, false)).toEqual({});
		expect(existsSync(join(root, ".memolite"))).toBe(false);
		expect(call("cursor", "post-tool-failure", failure)).toEqual({});
		expect(existsSync(join(root, ".memolite.db"))).toBe(false);
		expect(readFileSync(join(root, ".memolite", "lifecycle.json"), "utf8")).not.toContain(
			"RAW_PRIVATE_ERROR",
		);
		const success = {
			...base,
			hook_event_name: "postToolUse",
			tool_output: '{"exitCode":0,"stdout":"RAW_PRIVATE_STDOUT"}',
		};
		expect(
			call("cursor", "post-tool-success", { ...success, workspace_roots: [root, "/elsewhere"] }),
		).toEqual({});
		expect(existsSync(join(root, ".memolite.db"))).toBe(false);
		expect(call("cursor", "post-tool-success", success)).toEqual({});
		expect(existsSync(join(root, ".memolite.db"))).toBe(true);
		const db = openDatabase(join(root, ".memolite.db"));
		try {
			const rows = db.prepare("SELECT content, status FROM memories").all() as {
				content: string;
				status: string;
			}[];
			expect(rows).toHaveLength(1);
			expect(rows[0]?.status).toBe("draft");
			expect(rows[0]?.content).toContain("exit status 0");
			expect(rows[0]?.content).not.toContain("RAW_PRIVATE_STDOUT");
		} finally {
			db.close();
		}
		expect(
			call("cursor", "user-prompt", {
				...base,
				hook_event_name: "beforeSubmitPrompt",
				prompt: "Remember: use atomic transactions.",
			}),
		).toEqual({ continue: true });
		const context = call("cursor", "session-start", { ...base, hook_event_name: "sessionStart" });
		expect(context.additional_context).toContain("use atomic transactions");
		const claude = call("claude-code", "session-start", {
			session_id: "fixture",
			cwd: root,
			hook_event_name: "SessionStart",
		});
		expect(claude.hookSpecificOutput.additionalContext).toContain("use atomic transactions");
		expect(
			call("cursor", "user-prompt", { ...base, hook_event_name: "beforeSubmitPrompt", prompt: 17 }),
		).toEqual({ continue: true });
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}, 20000);
