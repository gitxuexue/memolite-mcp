import { mkdir, mkdtemp, readFile, rm, symlink, writeFile, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { HOOK_ADAPTERS, getHookAdapter } from "../../src/ingestion/hook-adapters.js";
import {
	commandSignature,
	runLifecycleHook,
	type DraftCapture,
} from "../../src/ingestion/hooks.js";
import {
	configureLifecycleHooks,
	mergeCursorLifecycleSettings,
} from "../../src/ecosystem/lifecycle-init.js";

async function temp<T>(fn: (root: string) => Promise<T>) {
	const root = await mkdtemp(join(tmpdir(), "memolite-v31-hook-"));
	try {
		return await fn(root);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}
const cursorFixture = (root: string) => ({
	conversation_id: "conversation-fixture",
	session_id: "conversation-fixture",
	workspace_roots: [root],
	cwd: root,
	tool_name: "Shell",
	tool_input: { command: "npx vitest run tests/unit/foo.test.ts --maxWorkers=2" },
	hook_event_name: "postToolUseFailure",
	failure_type: "error",
	is_interrupt: false,
	error_message: "PRIVATE_STDERR",
	transcript_path: "/private/fixture",
});
describe("native hook registry", () => {
	it("supports documented wire names and distinct response shapes", () => {
		expect(Object.keys(HOOK_ADAPTERS)).toEqual(["claude-code", "cursor", "generic"]);
		const result = {
			kind: "session-start" as const,
			state: "context" as const,
			additionalContext: "bounded",
			warnings: [],
		};
		expect(getHookAdapter("claude-code").format(result, "session-start")).toEqual({
			hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "bounded" },
		});
		expect(getHookAdapter("cursor").format(result, "session-start")).toEqual({
			additional_context: "bounded",
		});
		expect(getHookAdapter("cursor").format(undefined, "user-prompt")).toEqual({ continue: true });
		expect(getHookAdapter("generic").format(result, "session-start")).toEqual(result);
		expect(() => getHookAdapter("unknown")).toThrow();
	});
	it("projects only positive structured exit evidence and rejects ambiguous cursor events", () => {
		const adapter = getHookAdapter("cursor"),
			fixture = cursorFixture("/project");
		const failure = adapter.normalize(fixture);
		expect(failure).toEqual({
			sessionId: "cursor:conversation-fixture",
			projectRoot: "/project",
			workspace: "/project",
			kind: "post-tool-failure",
			command: fixture.tool_input.command,
		});
		const success = {
			...fixture,
			hook_event_name: "postToolUse",
			tool_output: JSON.stringify({ exitCode: 0, stdout: "PRIVATE_STDOUT" }),
		};
		expect(adapter.normalize(success)).toMatchObject({ kind: "post-tool-success", exitStatus: 0 });
		expect(JSON.stringify(adapter.normalize(success))).not.toContain("PRIVATE_STDOUT");
		for (const bad of [
			{ ...success, tool_output: "exit code 0" },
			{ ...success, tool_output: '{"exitCode":1}' },
			{ ...success, tool_output: "{}" },
			{ ...fixture, failure_type: "permission_denied" },
			{ ...fixture, is_interrupt: true },
			{ ...fixture, workspace_roots: [] },
			{ ...fixture, workspace_roots: ["/project", "/other"] },
			{ ...fixture, conversation_id: "" },
			{ ...fixture, session_id: "other" },
			{ ...fixture, is_background_agent: true },
			{ ...fixture, hook_event_name: "afterShellExecution" },
			{ ...fixture, tool_name: "Write" },
		])
			expect(adapter.normalize(bad)).toBeNull();
	});
	it("generic rejects contradictory and invalid exit data, Claude retains native event semantics", () => {
		const generic = getHookAdapter("generic");
		const raw = {
			kind: "post-tool-failure",
			sessionId: "fixture",
			command: "npm test",
			exitStatus: 7,
		};
		expect(generic.normalize(raw)).toEqual(raw);
		for (const exitStatus of [0, -1, 1.5, "7", Infinity])
			expect(() => generic.normalize({ ...raw, exitStatus })).toThrow();
		expect(() => generic.normalize({ ...raw, kind: "post-tool-success" })).toThrow();
		const claude = getHookAdapter("claude-code");
		const fixture = {
			session_id: "fixture",
			cwd: "/project",
			hook_event_name: "PostToolUse",
			tool_name: "Bash",
			tool_input: { command: "npm test" },
			tool_response: { exit_code: 0, stdout: "PRIVATE_STDOUT" },
		};
		expect(claude.normalize(fixture)).toMatchObject({ kind: "post-tool-success", exitStatus: 0 });
		expect(claude.normalize({ ...fixture, tool_response: { exit_code: 1 } })).toBeNull();
	});
	it("matches exact root/session command, records exit status without raw output, and creates a draft", () =>
		temp(async (root) => {
			const fixture = cursorFixture(root),
				adapter = getHookAdapter("cursor");
			const storeDraft = vi.fn(async (_input: DraftCapture) => ({}));
			const run = async (payload: unknown) =>
				runLifecycleHook({
					root,
					event: adapter.normalize(payload)!,
					listActive: () => [],
					storeDraft,
				});
			expect((await run(fixture)).state).toBe("recorded");
			const statePath = join(root, ".memolite", "lifecycle.json");
			const bytes = await readFile(statePath, "utf8");
			expect(bytes).not.toContain("PRIVATE_STDERR");
			expect(bytes).not.toContain(fixture.tool_input.command);
			expect(bytes).not.toContain("conversation-fixture");
			const success = {
				...fixture,
				hook_event_name: "postToolUse",
				tool_output: '{"exitCode":0,"stdout":"PRIVATE_STDOUT"}',
			};
			expect((await run({ ...success, session_id: "other", conversation_id: "other" })).state).toBe(
				"ignored",
			);
			expect((await run(success)).state).toBe("drafted");
			expect(storeDraft.mock.calls[0]?.[0]).toMatchObject({ status: "draft", confidence: 0.6 });
			expect(storeDraft.mock.calls[0]?.[0].content).toContain("exit status 0");
			expect(JSON.stringify(storeDraft.mock.calls)).not.toContain("PRIVATE_STDOUT");
			const generic = getHookAdapter("generic");
			const event = {
				kind: "post-tool-failure",
				sessionId: "fixture",
				command: "npm test",
				exitStatus: 7,
			};
			const runGeneric = (payload: unknown) =>
				runLifecycleHook({
					root,
					event: generic.normalize(payload)!,
					listActive: () => [],
					storeDraft,
				});
			await runGeneric(event);
			expect(JSON.parse(await readFile(statePath, "utf8")).failures[0].exitStatus).toBe(7);
			expect((await runGeneric({ ...event, kind: "post-tool-success", exitStatus: 0 })).state).toBe(
				"drafted",
			);
			expect(storeDraft.mock.calls[1]?.[0].content).toContain("exit status 7");
			await expect(runGeneric({ ...event, projectRoot: join(root, "missing") })).rejects.toThrow();
		}));
	it("allows bounded test signatures but strips shell complexity, arbitrary flags and path values", () => {
		expect(commandSignature("npx vitest run tests/unit/foo.test.ts --maxWorkers=2")).toBe(
			"npx vitest run tests/unit/foo.test.ts --maxWorkers=2",
		);
		expect(commandSignature("npm test --arbitrary /home/alice/private.txt --verbose")).toBe(
			"npm test --verbose",
		);
		expect(commandSignature("pytest tests/test_api.py -q")).toBe("pytest tests/test_api.py -q");
		expect(commandSignature("go test ./... && cat private.txt")).toBe("go");
		expect(commandSignature("npm test /home/alice/tests/private.test.ts")).toBe("npm test");
		expect(commandSignature("curl https://example.org/secret")).not.toContain("secret");
	});
});
describe("Cursor hook installation", () => {
	it("previews without mutation, preserves unrelated config, backs up exact bytes and is idempotent", () =>
		temp(async (root) => {
			await mkdir(join(root, ".cursor"));
			const path = join(root, ".cursor", "hooks.json");
			const existing = Buffer.from(
				'{"version":1,"hooks":{"afterFileEdit":[{"command":"existing"}],"postToolUse":[{"matcher":"Write","command":"existing"}]}}\n',
			);
			await writeFile(path, existing);
			expect((await configureLifecycleHooks({ root, client: "cursor" }))[0]?.status).toBe(
				"preview",
			);
			expect(await readFile(path)).toEqual(existing);
			await expect(lstat(join(root, ".memolite"))).rejects.toMatchObject({ code: "ENOENT" });
			const applied = (await configureLifecycleHooks({ root, client: "cursor", apply: true }))[0]!;
			expect(applied.status).toBe("applied");
			expect(await readFile(applied.backup!)).toEqual(existing);
			const next = JSON.parse(await readFile(path, "utf8"));
			expect(next.hooks.afterFileEdit).toEqual([{ command: "existing" }]);
			expect(next.hooks.postToolUse[0]).toEqual({ matcher: "Write", command: "existing" });
			expect(next.hooks.postToolUse[1]).toMatchObject({
				matcher: "Shell",
				timeout: 5,
				failClosed: false,
				command: "memolite-mcp hook cursor post-tool-success --root . --apply --no-embedding",
			});
			expect(
				(await configureLifecycleHooks({ root, client: "cursor", apply: true }))[0]?.status,
			).toBe("unchanged");
		}));
	it("refuses unsupported schema and differing MemoLite entries", () => {
		expect(() => mergeCursorLifecycleSettings(Buffer.from('{"version":2}'))).toThrow();
		expect(() =>
			mergeCursorLifecycleSettings(
				Buffer.from(
					'{"version":1,"hooks":{"sessionStart":[{"command":"memolite-mcp hook cursor different"}]}}',
				),
			),
		).toThrow();
	});
	it.skipIf(process.platform === "win32")("refuses symlinked local settings", () =>
		temp(async (root) => {
			await mkdir(join(root, ".cursor"));
			await writeFile(join(root, "outside.json"), '{"version":1}');
			await symlink(join(root, "outside.json"), join(root, ".cursor", "hooks.json"));
			await expect(
				configureLifecycleHooks({ root, client: "cursor", apply: true }),
			).rejects.toThrow();
			expect(await readFile(join(root, "outside.json"), "utf8")).toBe('{"version":1}');
		}),
	);
});
