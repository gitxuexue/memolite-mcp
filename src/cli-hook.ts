import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
	normalizeClaudeHookEvent,
	runLifecycleHook,
	type LifecycleEvent,
} from "./ingestion/hooks.js";
import type { MemoryService } from "./engine/memory-service.js";

/** Validate the narrow event contract without loading a general schema runtime in the hot path. */
function genericEvent(raw: unknown): LifecycleEvent {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw Error("Invalid lifecycle event");
	const data = raw as Record<string, unknown>;
	if (
		typeof data.sessionId !== "string" ||
		(data.workspace !== undefined && typeof data.workspace !== "string")
	)
		throw Error("Invalid lifecycle identity");
	const base = {
		sessionId: data.sessionId,
		...(typeof data.workspace === "string" ? { workspace: data.workspace } : {}),
	};
	if (data.kind === "session-start") return { ...base, kind: data.kind };
	if (
		(data.kind === "post-tool-failure" || data.kind === "post-tool-success") &&
		typeof data.command === "string"
	)
		return { ...base, kind: data.kind, command: data.command };
	if (data.kind === "user-prompt" && typeof data.prompt === "string")
		return { ...base, kind: data.kind, prompt: data.prompt };
	throw Error("Invalid lifecycle event payload");
}

/** The failure-only fast path deliberately never opens SQLite or loads an embedding backend. */
export async function runHookCli(
	root: string,
	agent: string,
	kind: string,
	apply: boolean,
	dbPath?: string,
) {
	const chunks: Buffer[] = [];
	let total = 0;
	for await (const chunk of process.stdin) {
		const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		total += b.length;
		if (total > 64 * 1024) throw Error("Hook payload exceeds 64KiB");
		chunks.push(b);
	}
	const raw = JSON.parse(Buffer.concat(chunks).toString("utf8"));
	const event = agent === "claude-code" ? normalizeClaudeHookEvent(raw) : genericEvent(raw);
	if (!event || event.kind !== kind)
		return agent === "claude-code"
			? {}
			: { state: "ignored", reason: "Unsupported or mismatched event" };
	if (kind !== "session-start" && !apply)
		return agent === "claude-code" ? {} : { state: "ignored", reason: "Explicit --apply required" };
	let db: import("better-sqlite3").Database | undefined;
	let repo: import("./db/repository.js").Repository | undefined;
	let service: MemoryService | undefined;
	const getRepo = async (create: boolean) => {
		if (repo) return repo;
		const { defaultPath, openDatabase } = await import("./db/client.js");
		const path = dbPath === ":memory:" ? dbPath : resolve(root, dbPath ?? defaultPath(root));
		if (!create && path !== ":memory:" && !existsSync(path)) return undefined;
		const { Repository } = await import("./db/repository.js");
		db = openDatabase(path);
		repo = new Repository(db);
		return repo;
	};
	try {
		const result = await runLifecycleHook({
			root,
			event,
			listActive: async () => {
				const repository = await getRepo(false);
				return repository
					? repository.list({
							limit: 100,
							offset: 0,
							scope: "project",
							sortBy: "importance",
							include_deleted: false,
							include_expired: false,
							include_superseded: false,
							include_drafts: false,
							deleted_only: false,
						})
					: [];
			},
			storeDraft: async (input) => {
				if (!service) {
					const [{ MemoryService }, { createEmbedder }] = await Promise.all([
						import("./engine/memory-service.js"),
						import("./engine/embedder.js"),
					]);
					service = new MemoryService(
						(await getRepo(true))!,
						createEmbedder({ provider: "disabled" }),
						dbPath ?? root,
					);
				}
				return service.store(input);
			},
		});
		return agent === "claude-code"
			? result.additionalContext
				? {
						hookSpecificOutput: {
							hookEventName: "SessionStart",
							additionalContext: result.additionalContext,
						},
					}
				: {}
			: result;
	} finally {
		if (service) await service.embedder.close();
		if (db?.open) db.close();
	}
}
