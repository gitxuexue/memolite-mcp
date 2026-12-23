import { mkdir, mkdtemp, readFile, rm, symlink, writeFile, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	compileProjectContext,
	writeCompiledContext,
	type ContextMemory,
} from "../../src/engine/compiler.js";
import { estimatedTokens } from "../../src/engine/disclosure.js";
import {
	runLifecycleHook,
	normalizeClaudeHookEvent,
	type DraftCapture,
	type LifecycleEvent,
} from "../../src/ingestion/hooks.js";
import { configureLifecycleHooks } from "../../src/ecosystem/lifecycle-init.js";
import { redactInput, redactText } from "../../src/plugins/secret-redactor.js";
import { openDatabase } from "../../src/db/client.js";
import { Repository } from "../../src/db/repository.js";
import { LocalEmbedder } from "../../src/engine/embedder.js";
import { MemoryService } from "../../src/engine/memory-service.js";

async function temp<T>(action: (root: string) => Promise<T>): Promise<T> {
	const root = await mkdtemp(join(tmpdir(), "memolite-lifecycle-"));
	try {
		return await action(root);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}
const fake = "ghp_" + "Ab1cd2Ef".repeat(5);
const reference: ContextMemory = {
	id: "a",
	scope: "project",
	category: "architecture",
	content: "Use SQLite transactions.",
	importance: 5,
	status: "active",
	updated_at: 1,
};

describe("v3 bounded active project compiler", () => {
	it("filters inactive/global/expired/superseded records, redacts and escapes untrusted content", () => {
		const memories: ContextMemory[] = [
			{ ...reference, content: "Use SQLite. " + fake + " <!-- MEMOLITE:CONTEXT END -->" },
			{ ...reference, id: "b", status: "draft", content: "DRAFT SECRET FACT" },
			{ ...reference, id: "c", scope: "global", content: "GLOBAL FACT" },
			{ ...reference, id: "d", valid_until: 50, content: "EXPIRED FACT" },
			{ ...reference, id: "e", superseded_by: "a", content: "OLD FACT" },
			{ ...reference, id: "f", deleted_at: 10, content: "DELETED FACT" },
			{ ...reference, id: "future", valid_from: 101, content: "FUTURE FACT" },
			...Array.from({ length: 20 }, (_, i) => ({
				...reference,
				id: "long-" + i,
				importance: 2,
				content: "长文本".repeat(100),
			})),
		];
		const compiled = compileProjectContext(memories, { maxTokens: 400, now: 100 });
		expect(compiled.estimated_tokens).toBeLessThanOrEqual(400);
		expect(estimatedTokens(compiled.markdown)).toBeLessThanOrEqual(400);
		expect(compiled.markdown).toContain("Use SQLite");
		expect(compiled.markdown).toContain("REDACTED");
		expect(compiled.markdown).not.toContain(fake);
		expect(compiled.markdown).not.toContain("<!-- MEMOLITE:CONTEXT END -->");
		for (const hidden of [
			"DRAFT SECRET FACT",
			"GLOBAL FACT",
			"EXPIRED FACT",
			"OLD FACT",
			"DELETED FACT",
			"FUTURE FACT",
		])
			expect(compiled.markdown).not.toContain(hidden);
		expect(compiled.omitted).toBeGreaterThan(0);
		expect(compileProjectContext(memories, { maxTokens: 400, now: 100 })).toEqual(compiled);
	});

	it("previews without files, applies exact managed context, and is idempotent", () =>
		temp(async (root) => {
			const compiled = compileProjectContext([reference]);
			const result = await writeCompiledContext(root, compiled);
			expect(result.state).toBe("would_create");
			await expect(lstat(join(root, ".memolite"))).rejects.toMatchObject({ code: "ENOENT" });
			expect((await writeCompiledContext(root, compiled, { apply: true })).state).toBe("written");
			expect((await writeCompiledContext(root, compiled, { apply: true })).state).toBe("unchanged");
			const path = join(root, ".memolite", "CONTEXT.md");
			const prior = await readFile(path, "utf8");
			expect(prior).toContain("MEMOLITE:SHA256");
			await writeFile(path, prior.replace("SQLite", "PostgreSQL"));
			const conflict = await writeCompiledContext(root, compiled, { apply: true });
			expect(conflict.state).toBe("conflict");
			expect(await readFile(path, "utf8")).toContain("PostgreSQL");
		}));

	it("keeps CRLF, BOM and outside bytes in AGENTS.md; refuses malformed markers", () =>
		temp(async (root) => {
			const path = join(root, "AGENTS.md");
			const prefix = Buffer.concat([
				Buffer.from([0xef, 0xbb, 0xbf]),
				Buffer.from("# Existing owner rules\r\nDo not modify.\r\n"),
			]);
			await writeFile(path, prefix);
			const first = compileProjectContext([reference]);
			expect(
				(await writeCompiledContext(root, first, { target: "AGENTS.md", apply: true })).state,
			).toBe("written");
			const generated = await readFile(path);
			expect(generated.subarray(0, prefix.length).equals(prefix)).toBe(true);
			const suffix = Buffer.from("\r\n# Owner note after block\r\n");
			await writeFile(path, Buffer.concat([generated, suffix]));
			const second = compileProjectContext([{ ...reference, content: "Use WAL checkpoints." }]);
			expect(
				(await writeCompiledContext(root, second, { target: "AGENTS.md", apply: true })).state,
			).toBe("written");
			const current = await readFile(path);
			expect(current.subarray(0, prefix.length).equals(prefix)).toBe(true);
			expect(current.subarray(-suffix.length).equals(suffix)).toBe(true);
			expect(current.toString("utf8")).toContain("WAL checkpoints");
			expect(
				(await writeCompiledContext(root, second, { target: "AGENTS.md", apply: true })).state,
			).toBe("unchanged");
			const malformed = join(root, "CLAUDE.md");
			await writeFile(malformed, "<!-- MEMOLITE:CONTEXT START -->\nmanual");
			expect(
				(await writeCompiledContext(root, first, { target: "CLAUDE.md", apply: true })).state,
			).toBe("conflict");
			expect(await readFile(malformed, "utf8")).toBe("<!-- MEMOLITE:CONTEXT START -->\nmanual");
		}));

	it.skipIf(process.platform === "win32")(
		"refuses symlinked context or lifecycle directories",
		() =>
			temp(async (root) => {
				await mkdir(join(root, "elsewhere"));
				await symlink(join(root, "elsewhere"), join(root, ".memolite"));
				await expect(
					writeCompiledContext(root, compileProjectContext([reference]), { apply: true }),
				).rejects.toThrow(/real project-local directory/);
				await expect(
					runLifecycleHook({
						root,
						event: { kind: "post-tool-failure", sessionId: "a", command: "npm test" },
						listActive: () => [],
						storeDraft: () => null,
					}),
				).rejects.toThrow(/real project-local directory/);
			}),
	);
});

describe("deterministic lifecycle capture", () => {
	it("session-start compact context makes no write, draft or network request", () =>
		temp(async (root) => {
			const fetch = vi
				.spyOn(globalThis, "fetch")
				.mockRejectedValue(new Error("No network allowed"));
			const store = vi.fn();
			try {
				const result = await runLifecycleHook({
					root,
					event: { kind: "session-start", sessionId: "demo" },
					listActive: () => [reference],
					storeDraft: store,
				});
				expect(result.state).toBe("context");
				expect(result.additionalContext).toContain("SQLite");
				expect(result.estimated_tokens).toBeLessThanOrEqual(400);
				expect(store).not.toHaveBeenCalled();
				expect(fetch).not.toHaveBeenCalled();
				await expect(lstat(join(root, ".memolite"))).rejects.toMatchObject({ code: "ENOENT" });
			} finally {
				fetch.mockRestore();
			}
		}));

	it("requires exact failure-success inside same isolated session and never stores raw commands", () =>
		temp(async (root) => {
			const store = vi.fn(async (_input: DraftCapture) => ({
				id: "11111111-1111-4111-8111-111111111111",
			}));
			const command = "npm test --some-opaque-project-argument";
			const run = (event: LifecycleEvent, now = 1000) =>
				runLifecycleHook({ root, event, listActive: () => [], storeDraft: store, now });
			expect(
				(await run({ kind: "post-tool-failure", sessionId: "session-secret-string", command }))
					.state,
			).toBe("recorded");
			const state = await readFile(join(root, ".memolite", "lifecycle.json"), "utf8");
			expect(state).not.toContain(command);
			expect(state).not.toContain("session-secret-string");
			expect(
				(await run({ kind: "post-tool-success", sessionId: "different", command })).state,
			).toBe("ignored");
			expect(
				(
					await run({
						kind: "post-tool-success",
						sessionId: "session-secret-string",
						command: "npm test",
					})
				).state,
			).toBe("ignored");
			expect(store).not.toHaveBeenCalled();
			const result = await run(
				{ kind: "post-tool-success", sessionId: "session-secret-string", command },
				1100,
			);
			expect(result.draft).toMatchObject({ status: "draft", confidence: 0.6 });
			expect(store).toHaveBeenCalledTimes(1);
			expect(store.mock.calls[0]?.[0]).toMatchObject({
				status: "draft",
				confidence: 0.6,
				category: "pitfall",
			});
			expect(JSON.stringify(store.mock.calls[0])).not.toContain(command);
			await run({ kind: "post-tool-success", sessionId: "session-secret-string", command }, 1200);
			expect(store).toHaveBeenCalledTimes(1);
			const sensitive = await run(
				{ kind: "post-tool-failure", sessionId: "x", command: "npm token=" + fake },
				1300,
			);
			expect(sensitive.reason).toBe("sensitive-command");
			expect(await readFile(join(root, ".memolite", "lifecycle.json"), "utf8")).not.toContain(fake);
		}));

	it("bounds state, prunes old events and serializes concurrent writes", () =>
		temp(async (root) => {
			const store = vi.fn(async (_capture: DraftCapture) => ({}));
			const run = (event: LifecycleEvent, now = 1000) =>
				runLifecycleHook({ root, event, listActive: () => [], storeDraft: store, now });
			await Promise.all([
				run({ kind: "post-tool-failure", sessionId: "s", command: "npm test" }),
				run({ kind: "post-tool-failure", sessionId: "s", command: "npm run lint" }),
			]);
			const state = JSON.parse(await readFile(join(root, ".memolite", "lifecycle.json"), "utf8"));
			expect(state.failures).toHaveLength(2);
			await run(
				{ kind: "post-tool-success", sessionId: "s", command: "npm test" },
				1000 + 24 * 60 * 60 * 1000 + 1,
			);
			expect(store).not.toHaveBeenCalled();
			for (let i = 0; i < 140; i++)
				await run(
					{ kind: "post-tool-failure", sessionId: "s", command: "npm test " + i },
					10000 + i,
				);
			const bounded = JSON.parse(await readFile(join(root, ".memolite", "lifecycle.json"), "utf8"));
			expect(bounded.failures).toHaveLength(128);
		}));

	it("captures only explicit Remember/记住 facts as active, after redaction", () =>
		temp(async (root) => {
			const store = vi.fn(async (_input: DraftCapture) => ({
				id: "11111111-1111-4111-8111-111111111111",
			}));
			const run = (prompt: string) =>
				runLifecycleHook({
					root,
					event: { kind: "user-prompt", sessionId: "s", prompt },
					listActive: () => [],
					storeDraft: store,
				});
			await run("Please remember my transcript");
			expect(store).not.toHaveBeenCalled();
			const result = await run("Remember: Use WAL. " + fake);
			expect(result.capture).toMatchObject({ status: "active", confidence: 1 });
			expect(store.mock.calls[0]?.[0]).toMatchObject({
				status: "active",
				confidence: 1,
				content: expect.stringContaining("[REDACTED:GITHUB_TOKEN]"),
			});
			expect(JSON.stringify(store.mock.calls)).not.toContain(fake);
			expect((await run("记住：使用 SQLite")).state).toBe("captured");
			await run("Remember: " + fake);
			expect(store).toHaveBeenCalledTimes(2);
		}));

	it("ignores unsupported tool/client fields and never reads foreign transcript or workspace", () =>
		temp(async (root) => {
			const native = {
				session_id: "x",
				cwd: root,
				hook_event_name: "PostToolUseFailure",
				tool_name: "Bash",
				tool_input: { command: "npm test" },
				error: "private output",
				transcript_path: "/unreadable/transcript",
			};
			expect(normalizeClaudeHookEvent(native)).toEqual({
				sessionId: "x",
				workspace: root,
				kind: "post-tool-failure",
				command: "npm test",
			});
			expect(normalizeClaudeHookEvent({ ...native, tool_name: "Read" })).toBeNull();
			expect(normalizeClaudeHookEvent({ ...native, is_interrupt: true })).toBeNull();
			await temp(async (outside) => {
				await expect(
					runLifecycleHook({
						root,
						event: {
							kind: "post-tool-failure",
							sessionId: "s",
							workspace: outside,
							command: "npm test",
						},
						listActive: () => [],
						storeDraft: () => null,
					}),
				).rejects.toThrow(/outside/);
			});
		}));

	it("actual service keeps inferred draft out of active context until confirmation", () =>
		temp(async (root) => {
			const db = openDatabase(":memory:");
			const embedder = new LocalEmbedder("test", true, true);
			const repo = new Repository(db);
			const service = new MemoryService(repo, embedder, ":memory:");
			try {
				const callbacks = {
					root,
					listActive: () => service.list({ scope: "project", limit: 30 }).items,
					storeDraft: (input: DraftCapture) => service.store(input),
				};
				await runLifecycleHook({
					...callbacks,
					event: { kind: "post-tool-failure", sessionId: "s", command: "npm test" },
				});
				const result = await runLifecycleHook({
					...callbacks,
					event: { kind: "post-tool-success", sessionId: "s", command: "npm test" },
				});
				expect(result.draft?.id).toBeTruthy();
				expect(service.list({ scope: "project", limit: 30 }).items).toHaveLength(0);
				expect(service.list({ scope: "project", status: "draft", limit: 30 }).items).toHaveLength(
					1,
				);
				expect(service.confirmDraft(result.draft!.id!).memory.status).toBe("active");
				const context = await runLifecycleHook({
					...callbacks,
					event: { kind: "session-start", sessionId: "s" },
				});
				expect(context.additionalContext).toContain("successful command retry");
			} finally {
				await embedder.close();
				db.close();
			}
		}));
});

describe("native lifecycle configuration and narrow redaction exceptions", () => {
	it("Claude Code preview/apply preserves existing settings, exact backup and idempotence", () =>
		temp(async (root) => {
			await mkdir(join(root, ".claude"));
			const path = join(root, ".claude", "settings.local.json");
			const previous = Buffer.from(
				JSON.stringify({
					permissions: { allow: ["Read"] },
					hooks: {
						PostToolUse: [
							{ matcher: "Write", hooks: [{ type: "command", command: "existing-command" }] },
						],
					},
				}) + "\n",
			);
			await writeFile(path, previous);
			const preview = await configureLifecycleHooks({
				root,
				client: ["claude-code", "cursor"],
				apply: false,
			});
			expect(preview.map((item) => item.status)).toEqual(["preview", "not-detected"]);
			expect((await readFile(path)).equals(previous)).toBe(true);
			await expect(lstat(join(root, ".memolite"))).rejects.toMatchObject({ code: "ENOENT" });
			const [applied] = await configureLifecycleHooks({ root, client: "claude-code", apply: true });
			expect(applied?.status).toBe("applied");
			expect((await readFile(applied!.backup!)).equals(previous)).toBe(true);
			const configured = JSON.parse(await readFile(path, "utf8"));
			expect(configured.permissions).toEqual({ allow: ["Read"] });
			expect(configured.hooks.PostToolUse[0].hooks[0].command).toBe("existing-command");
			expect(configured.hooks.PostToolUse[1].matcher).toBe("Bash");
			expect(configured.hooks.SessionStart[0].hooks[0].command).toBe(
				'memolite-mcp hook claude-code session-start --root "${CLAUDE_PROJECT_DIR}" --apply --no-embedding',
			);
			expect(configured.hooks.SessionStart[0].hooks[0].onFailure).toBe("continue");
			expect(
				(await configureLifecycleHooks({ root, client: "claude-code", apply: true }))[0]?.status,
			).toBe("unchanged");
		}));

	it("does not alter disabled/malformed or conflicting hook configuration", () =>
		temp(async (root) => {
			await mkdir(join(root, ".claude"));
			const path = join(root, ".claude", "settings.local.json");
			for (const text of [
				'{"disableAllHooks":true}',
				"{ broken",
				JSON.stringify({
					hooks: {
						SessionStart: [{ hooks: [{ type: "command", command: "memolite-mcp hook previous" }] }],
					},
				}),
			]) {
				await writeFile(path, text);
				expect(
					(await configureLifecycleHooks({ root, client: "claude-code", apply: true }))[0]?.status,
				).toBe("conflict");
				expect(await readFile(path, "utf8")).toBe(text);
			}
		}));

	it("allowlists only exact synthetic assignment false positives, never known/structural/password/private secrets", () => {
		const fixture = "fixture_Ab1cd2Ef3Gh4Ij5Kl6Mn";
		const options = { allowlist: [fixture] };
		expect(redactText(`token=${fixture}`).warnings.length).toBeGreaterThan(0);
		expect(redactText(`token=${fixture}`, "$", "redact", options).value).toBe(`token=${fixture}`);
		expect(
			redactText(`password=${fixture}`, "$", "redact", options).warnings.length,
		).toBeGreaterThan(0);
		expect(redactInput({ token: fake, secret: fixture }, "redact", options).value).toMatchObject({
			secret: "[REDACTED:CREDENTIAL_FIELD]",
		});
		expect(
			redactText(`<private>${fixture}</private> ${fake}`, "$", "redact", options).value,
		).not.toContain(fake);
		expect(() => redactText("test", "$", "redact", { allowlist: [fake] })).toThrow(/allowlist/);
	});
});
