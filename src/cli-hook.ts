import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { runLifecycleHook } from "./ingestion/hooks.js";
import { getHookAdapter } from "./ingestion/hook-adapters.js";
import type { MemoryService } from "./engine/memory-service.js";

/** The failure-only fast path deliberately never opens SQLite or loads an embedding backend. */
export async function runHookCli(
	root: string,
	agent: string,
	kind: string,
	apply: boolean,
	dbPath?: string,
) {
	const adapter = getHookAdapter(agent);
	let event: ReturnType<typeof adapter.normalize>;
	try {
		const chunks: Buffer[] = [];
		let total = 0;
		for await (const chunk of process.stdin) {
			const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
			total += b.length;
			if (total > 64 * 1024) throw Error("Hook payload exceeds 64KiB");
			chunks.push(b);
		}
		let raw: unknown;
		try {
			raw = JSON.parse(Buffer.concat(chunks).toString("utf8"));
		} catch {
			throw Error("Invalid hook JSON payload");
		}
		event = adapter.normalize(raw);
	} catch (error) {
		// Native hooks must never accidentally block the user's agent or expose
		// credential-bearing parse errors. Generic callers retain explicit errors.
		if (adapter.native) return adapter.format(undefined, kind, "Invalid hook payload");
		throw error;
	}
	if (!event || event.kind !== kind)
		return adapter.format(undefined, kind, "Unsupported or mismatched event");
	if (kind !== "session-start" && !apply)
		return adapter.format(undefined, kind, "Explicit --apply required");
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
		return adapter.format(result, kind);
	} catch (error) {
		if (adapter.native) return adapter.format(undefined, kind, "Lifecycle operation failed");
		throw error;
	} finally {
		if (service) await service.embedder.close();
		if (db?.open) db.close();
	}
}
