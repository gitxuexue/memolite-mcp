import { resolve } from "node:path";
import { VERSION } from "../version.js";
import { integer, print, type Values } from "./args.js";
import { applyCaptured, type prepareCapture } from "./capture.js";
import type { openRuntime } from "./runtime.js";
export async function runOperations(
	{
		command,
		subcommand,
		root,
		values,
		apply,
		limit,
		minImportance,
	}: {
		command: string;
		subcommand: string | undefined;
		root: string;
		values: Values;
		apply: boolean;
		limit: number;
		minImportance: number;
	},
	{ service, storage, embedder, cleanup }: Awaited<ReturnType<typeof openRuntime>>,
	{ captured, captureMeta, sessionId }: NonNullable<Awaited<ReturnType<typeof prepareCapture>>>,
) {
	try {
		if (command === "doctor") {
			let probe: boolean | null = null;
			if (values["probe-embedding"]) {
				probe =
					(await embedder.ready(120_000)) &&
					(await embedder.embed("MemoLite diagnostic sample")) !== null;
			}
			print({
				ok: true,
				version: VERSION,
				...service.stats(),
				...(probe === null ? {} : { embedding_probe: probe }),
			});
			return;
		}
		if (command === "export") {
			print(service.export());
			return;
		}
		if (command === "backup") {
			print({
				ok: true,
				backup: await service.backup(
					resolve(root, subcommand ?? ""),
					values["backup-scope"] === "global" ? "global" : "project",
				),
			});
			return;
		}
		if (command === "compile") {
			const { compileProjectContext, writeCompiledContext } = await import("../engine/compiler.js");
			const compiled = compileProjectContext(storage.exportRows(), {
				maxTokens: integer(values["max-tokens"], 1200, 100, 10000, "--max-tokens"),
			});
			const target = (values.target ?? "context") as "context" | "AGENTS.md" | "CLAUDE.md";
			print({
				...(await writeCompiledContext(root, compiled, { target, apply })),
				...(apply ? {} : { markdown: compiled.markdown }),
			});
			return;
		}
		if (command === "replay") {
			const report = service.replay();
			if (values.format === "markdown")
				print(
					[
						"# MemoLite evolution snapshot",
						"",
						`- Memories: ${report.total}`,
						`- Embedded: ${report.embedded}`,
						`- Links: ${report.edges}`,
						`- Sessions: ${report.sessions}`,
						`- Superseded: ${report.superseded}`,
						`- Expired: ${report.expired}`,
						"- Token savings: " +
							report.token_savings.estimated_saved_tokens +
							" estimated context tokens in this process.",
						"",
						"No transcript or memory text included.",
					].join("\n"),
				);
			else print(report);
			return;
		}
		if (command === "reindex") {
			if (!(await embedder.ready(120_000))) {
				print({
					indexed: 0,
					status: embedder.status,
					message: "Embeddings unavailable; keyword retrieval remains functional.",
					diagnostics: embedder.diagnostics(),
				});
				return;
			}
			print(await service.reindex(limit));
			return;
		}
		if (command === "sync" && subcommand === "export") {
			print(await service.syncExport(root, minImportance, !!values["replace-existing"]));
			return;
		}
		if (command === "sync" && subcommand === "import") {
			print(await service.syncImport(root, apply));
			return;
		}
		if (captured) {
			if (sessionId)
				service.session({
					id: sessionId,
					agent_name: "local-distiller",
					workspace: root,
					summary: JSON.stringify({
						format: "memolite-distillation-audit-v1",
						audit: captureMeta.audit,
					}),
					started_at: Date.now(),
					ended_at: Date.now(),
				});
			print({ ...captureMeta, ...(await applyCaptured(service, captured, sessionId)) });
		}
	} finally {
		await cleanup();
	}
}
