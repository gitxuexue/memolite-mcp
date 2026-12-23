#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { VERSION } from "./version.js";
import { sameDirectory } from "./utils/same-directory.js";
import type { MemoryService } from "./engine/memory-service.js";

const help = [
	`MemoLite MCP ${VERSION}`,
	"Persistent project memory; local SQLite, optional local semantic search.",
	"",
	"USAGE",
	"  memolite-mcp [serve] [--transport stdio|http] [--port 3777] [options]",
	"  memolite-mcp ui [--port 3777] [--writable]   local workbench (default read-only)",
	"  memolite-mcp hook <generic|claude-code> <event> [--apply] [--root DIR]",
	"  memolite-mcp compile [--target context|AGENTS.md|CLAUDE.md] [--max-tokens 1200] [--apply]",
	"  memolite-mcp doctor [--probe-embedding] [options]",
	"  memolite-mcp backup FILE [options]           consistent backup, never overwrite",
	"  memolite-mcp export [options]               JSON export (contains memory data)",
	"  memolite-mcp reindex [--limit N] [options]",
	"  memolite-mcp replay [--format json|markdown] [options]",
	"  memolite-mcp init [--interactive | --client NAME] [--rules] [--apply] [--root DIR]",
	"  memolite-mcp sync export [--min-importance 4] [--replace-existing] [--root DIR]",
	"  memolite-mcp sync import [--apply] [--root DIR]",
	"  memolite-mcp sync rules [--rule FILE] [--apply] [--root DIR]",
	"  memolite-mcp capture [commit [FULL_SHA|HEAD]] [--apply] [--root DIR]",
	"  memolite-mcp capture hook [--apply] [--root DIR]",
	"  memolite-mcp distill --transcript FILE --distiller ollama:MODEL --max-tokens N [--apply]",
	"",
	"OPTIONS",
	"  --db PATH                   project memory database (default .memolite.db)",
	"  --root DIR                  selected project root (default cwd)",
	"  --global-db PATH            shared global memory database (default ~/.memolite/global.db)",
	"  --no-global                 single project database only",
	"  --global-read-only          shared global DB may be read but not modified",
	"  --hooks                     init supported lifecycle hooks (explicit apply)",
	"  --provider NAME             onnx (default), disabled, ollama, openai-compat",
	"  --model NAME                embedding model (provider-specific)",
	"  --no-embedding              force keyword-only mode",
	"  --offline                   prohibit remote embedding/model downloads",
	"  --embedding-base-url URL    configure HTTP embedding endpoint (numeric loopback default)",
	"  --allow-remote-embeddings   explicitly allow sending text to configured remote HTTPS endpoint",
	"  --port N                    local HTTP port (0 = ephemeral; default 3777)",
	"  --apply                     explicit permission to apply previewed changes",
	"  --max-output-tokens N        optional local distillation completion limit",
	"  --distiller-endpoint URL    literal loopback Ollama endpoint",
	"  --session-id UUID            assign distilled memories to a local session",
	"  --help, --version",
	"",
	"ENVIRONMENT",
	"  MEMOLITE_DB_PATH, MEMOLITE_NO_EMBEDDING, MEMOLITE_OFFLINE, MEMOLITE_MODEL,",
	"  MEMOLITE_MODEL_CACHE, MEMOLITE_EMBEDDING_PROVIDER, MEMOLITE_EMBEDDING_BASE_URL,",
	"  MEMOLITE_EMBEDDING_API_KEY, MEMOLITE_ALLOW_REMOTE_EMBEDDINGS, MEMOLITE_HTTP_TOKEN,",
	"  MEMOLITE_DISTILLER_ENDPOINT",
	"",
	"PRIVACY",
	"  HTTP and UI bind only to 127.0.0.1; optional token is read from MEMOLITE_HTTP_TOKEN.",
	"  ONNX is local inference, with optional public model download. HTTP embeddings are",
	"  a separate opt-in: configured remote HTTPS receives selected memory/query text.",
	"  Capture and rule import are deterministic and never call model endpoints.",
	"  Init, import, rules, and capture preview by default; export writes local Markdown",
	"  without Git staging, committing, or pushing. Distillation is explicit and local.",
].join("\n");

const optionSpec = {
	db: { type: "string" },
	"global-db": { type: "string" },
	"no-global": { type: "boolean" },
	"global-read-only": { type: "boolean" },
	"backup-scope": { type: "string" },
	writable: { type: "boolean" },
	hooks: { type: "boolean" },
	target: { type: "string" },
	root: { type: "string" },
	provider: { type: "string" },
	model: { type: "string" },
	"no-embedding": { type: "boolean" },
	offline: { type: "boolean" },
	"embedding-base-url": { type: "string" },
	"allow-remote-embeddings": { type: "boolean" },
	transport: { type: "string" },
	port: { type: "string" },
	limit: { type: "string" },
	client: { type: "string", multiple: true },
	interactive: { type: "boolean" },
	rules: { type: "boolean" },
	rule: { type: "string", multiple: true },
	apply: { type: "boolean" },
	"replace-existing": { type: "boolean" },
	"min-importance": { type: "string" },
	distiller: { type: "string" },
	"distiller-endpoint": { type: "string" },
	transcript: { type: "string" },
	"max-tokens": { type: "string" },
	"max-output-tokens": { type: "string" },
	"session-id": { type: "string" },
	format: { type: "string" },
	"probe-embedding": { type: "boolean" },
	help: { type: "boolean", short: "h" },
	version: { type: "boolean", short: "v" },
} as const;

function parse() {
	try {
		return parseArgs({ allowPositionals: true, strict: true, options: optionSpec });
	} catch {
		// A parse error could quote an accidentally supplied credential.
		throw new Error("Invalid command arguments. See --help.");
	}
}

type Values = ReturnType<typeof parse>["values"];
type OptionName = keyof typeof optionSpec;

function print(value: unknown): void {
	process.stdout.write(
		typeof value === "string" ? `${value}\n` : `${JSON.stringify(value, null, 2)}\n`,
	);
}
function truth(value: string | undefined): boolean {
	return value === "1" || value?.toLowerCase() === "true";
}
function integer(
	value: string | undefined,
	fallback: number,
	min: number,
	max: number,
	name: string,
): number {
	if (value === undefined) return fallback;
	const message = `${name} must be an integer from ${min} to ${max}`;
	if (!/^\d+$/.test(value)) throw new Error(message);
	const number = Number(value);
	if (!Number.isSafeInteger(number) || number < min || number > max) throw new Error(message);
	return number;
}
function allowOnly(values: Values, allowed: readonly OptionName[]): void {
	const keys = Object.keys(values) as OptionName[];
	if (keys.some((key) => !allowed.includes(key)))
		throw new Error("An option is not supported by this command. See --help.");
}

const databaseOptions = [
	"root",
	"db",
	"global-db",
	"no-global",
	"global-read-only",
	"provider",
	"model",
	"no-embedding",
	"offline",
	"embedding-base-url",
	"allow-remote-embeddings",
] as const;

/** Git is called directly, never through a shell; no hooks, diffs or signatures. */
async function readCommit(root: string, revision: string) {
	const { execFile } = await import("node:child_process");
	const { promisify } = await import("node:util");
	if (revision !== "HEAD" && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(revision)) {
		throw new Error("Capture requires HEAD or a full Git object ID.");
	}
	const cwd = realpathSync.native(root);
	const env = Object.fromEntries(
		Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("GIT_")),
	);
	const git = async (args: string[]) => {
		try {
			const { stdout } = await promisify(execFile)("git", ["-C", cwd, "--no-pager", ...args], {
				env: {
					...env,
					GIT_OPTIONAL_LOCKS: "0",
					GIT_TERMINAL_PROMPT: "0",
					GIT_NO_LAZY_FETCH: "1",
					GIT_NO_REPLACE_OBJECTS: "1",
				},
				encoding: "utf8",
				maxBuffer: 128 * 1024,
				timeout: 10_000,
			});
			return stdout;
		} catch {
			throw new Error("Unable to read the selected Git project or commit.");
		}
	};
	const top = realpathSync.native((await git(["rev-parse", "--show-toplevel"])).trim());
	if (!sameDirectory(top, cwd)) throw new Error("Select the Git worktree root with --root.");
	const sha = (
		await git(["rev-parse", "--verify", "--end-of-options", `${revision}^{commit}`])
	).trim();
	if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(sha)) throw new Error("Invalid Git object ID.");
	const message = await git([
		"log",
		"-1",
		"--format=%B",
		"--no-patch",
		"--no-show-signature",
		sha,
		"--",
	]);
	return { sha, message };
}

type Captured = { memories: Array<object>; warnings: unknown[] };

/** No memory content is echoed when applying; preview is explicit local output. */
async function applyCaptured(service: MemoryService, captured: Captured, sessionId?: string) {
	const outcomes = [];
	for (const memory of captured.memories) {
		const result = await service.store({
			...memory,
			...(sessionId ? { session_id: sessionId } : {}),
		});
		outcomes.push({ id: result.id, action: result.action, warnings: result.warnings });
	}
	return { applied: true, outcomes, warnings: captured.warnings };
}

async function main(): Promise<void> {
	const { values, positionals } = parse();
	if (values.help) {
		print(help);
		return;
	}
	if (values.version) {
		print(VERSION);
		return;
	}

	if (values.db === "" || values.root === "")
		throw new Error("Database and root paths must not be empty.");
	const command = positionals[0] ?? "serve";
	const subcommand = positionals[1];
	const root = resolve(values.root ?? process.cwd());
	const apply = values.apply === true;

	// Validate syntax and option applicability before any database operation.
	switch (command) {
		case "serve":
			allowOnly(values, [...databaseOptions, "transport", "port"]);
			if (
				positionals.length > 1 ||
				(values.transport && !["stdio", "http"].includes(values.transport))
			)
				throw new Error("Expected serve [--transport stdio|http].");
			if (values.port !== undefined && values.transport !== "http")
				throw new Error("--port requires --transport http.");
			break;
		case "ui":
			allowOnly(values, [...databaseOptions, "port", "writable"]);
			if (positionals.length !== 1) throw new Error("Expected ui [--port N].");
			break;
		case "doctor":
			allowOnly(values, [...databaseOptions, "probe-embedding"]);
			if (positionals.length !== 1) throw new Error("Unexpected doctor arguments.");
			break;
		case "backup":
			allowOnly(values, [...databaseOptions, "backup-scope"]);
			if (values["backup-scope"] && !["project", "global"].includes(values["backup-scope"]))
				throw Error("Invalid backup scope");
			if (positionals.length !== 2 || !subcommand) throw new Error("Expected backup FILE.");
			if (existsSync(resolve(root, subcommand)))
				throw new Error("Backup destination exists; refusing overwrite");
			break;
		case "export":
			allowOnly(values, databaseOptions);
			if (positionals.length !== 1) throw new Error("Unexpected export arguments.");
			break;
		case "replay":
			allowOnly(values, [...databaseOptions, "format"]);
			if (
				positionals.length !== 1 ||
				(values.format && !["json", "markdown"].includes(values.format))
			)
				throw new Error("Expected replay [--format json|markdown].");
			break;
		case "reindex":
			allowOnly(values, [...databaseOptions, "limit"]);
			if (positionals.length !== 1) throw new Error("Unexpected reindex arguments.");
			break;
		case "init": {
			allowOnly(values, [
				"root",
				"db",
				"client",
				"interactive",
				"rules",
				"apply",
				"model",
				"no-embedding",
				"offline",
				"hooks",
				"no-global",
				"global-db",
				"global-read-only",
			]);
			if (positionals.length !== 1) throw new Error("Unexpected init arguments.");
			if (values.hooks && (values.interactive || !values.client?.length))
				throw Error("Init hooks requires explicit --client NAME; use preview first");
			const { runInit } = await import("./ecosystem/init.js");
			const args = [
				"-y",
				"--package=https://github.com/gitxuexue/memolite-mcp/releases/download/v" +
					VERSION +
					"/memolite-mcp-" +
					VERSION +
					".tgz",
				"memolite-mcp",
				...(values["no-embedding"] ? ["--no-embedding"] : []),
				...(values.offline ? ["--offline"] : []),
				...(values.model ? ["--model", values.model] : []),
				...(values["no-global"] ? ["--no-global"] : []),
				...(values["global-db"] ? ["--global-db", values["global-db"]] : []),
				...(values["global-read-only"] ? ["--global-read-only"] : []),
			];
			const initOptions = {
				workspace: root,
				client: values.client,
				rules: values.rules,
				apply,
				dbPath: values.db,
				args,
			};
			if (values.interactive) {
				if (values.client?.length || values.apply)
					throw new Error("Interactive init manages its own selection and confirmation.");
				const { runInteractiveInit } = await import("./ecosystem/wizard.js");
				print(await runInteractiveInit(initOptions));
			} else {
				const plan = runInit(initOptions);
				if (values.hooks) {
					const { configureLifecycleHooks } = await import("./ecosystem/lifecycle-init.js");
					print({
						...plan,
						hooks: await configureLifecycleHooks({ root, client: values.client ?? [], apply }),
					});
				} else print(plan);
			}
			return;
		}
		case "sync":
			if (
				positionals.length !== 2 ||
				!subcommand ||
				!["export", "import", "rules"].includes(subcommand)
			) {
				throw new Error("Expected sync export|import|rules.");
			}
			allowOnly(
				values,
				subcommand === "export"
					? [...databaseOptions, "min-importance", "replace-existing", "apply"]
					: subcommand === "rules"
						? ["root", "db", "rule", "apply", "no-embedding"]
						: [...databaseOptions, "apply"],
			);
			break;
		case "capture": {
			allowOnly(values, ["root", "db", "apply", "no-embedding"]);
			if (positionals.length > 3 || (subcommand && !["commit", "hook"].includes(subcommand)))
				throw new Error("Expected capture [commit] [HEAD|FULL_SHA] or capture hook.");
			if (subcommand === "hook") {
				if (positionals.length !== 2 || values.db)
					throw new Error("Expected capture hook [--root DIR] [--apply].");
				const { installGitCaptureHook } = await import("./ingestion/index.js");
				print(await installGitCaptureHook({ root, apply }));
				return;
			}
			break;
		}
		case "hook":
			allowOnly(values, ["root", "db", "apply", "no-global", "no-embedding"]);
			if (
				positionals.length !== 3 ||
				!["generic", "claude-code"].includes(subcommand ?? "") ||
				!["session-start", "post-tool-failure", "post-tool-success", "user-prompt"].includes(
					positionals[2] ?? "",
				)
			)
				throw Error("Expected hook <generic|claude-code> <event>");
			break;
		case "compile":
			allowOnly(values, [
				"root",
				"db",
				"apply",
				"target",
				"max-tokens",
				"no-global",
				"no-embedding",
			]);
			if (
				positionals.length !== 1 ||
				(values.target && !["context", "AGENTS.md", "CLAUDE.md"].includes(values.target))
			)
				throw Error("Invalid compile target");
			break;
		case "distill":
			allowOnly(values, [
				"root",
				"db",
				"apply",
				"no-embedding",
				"distiller",
				"distiller-endpoint",
				"transcript",
				"max-tokens",
				"max-output-tokens",
				"session-id",
			]);
			if (
				positionals.length !== 1 ||
				!values.transcript ||
				!values.distiller?.startsWith("ollama:") ||
				!values["max-tokens"]
			) {
				throw new Error(
					"Distill requires explicit --transcript FILE --distiller ollama:MODEL --max-tokens N.",
				);
			}
			break;
		default:
			throw new Error("Unknown command. See --help.");
	}

	if (command === "hook") {
		const { runHookCli } = await import("./cli-hook.js");
		print(await runHookCli(root, subcommand!, positionals[2]!, apply, values.db));
		return;
	}
	const port = integer(values.port, 3777, 0, 65535, "--port");
	const limit = integer(values.limit, 100, 1, 1000, "--limit");
	const minImportance = integer(values["min-importance"], 4, 1, 5, "--min-importance");
	const isCapture = command === "capture" || (command === "sync" && subcommand === "rules");
	let captured: Captured | undefined;
	let captureMeta: Record<string, unknown> = {};
	let sessionId: string | undefined;

	if (command === "capture") {
		const { extractCommitMemories } = await import("./ingestion/index.js");
		const commit = await readCommit(root, positionals[2] ?? "HEAD");
		captured = extractCommitMemories(commit);
		captureMeta = { git_commit: commit.sha };
	} else if (command === "sync" && subcommand === "rules") {
		const { readApprovedRules } = await import("./ingestion/index.js");
		const approved = await readApprovedRules(root, values.rule);
		captured = approved;
		captureMeta = { files: approved.files };
	} else if (command === "distill") {
		const { readContainedText, distillSession } = await import("./ingestion/index.js");
		sessionId = values["session-id"] ?? randomUUID();
		if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(sessionId)) {
			throw new Error("--session-id must be a UUID.");
		}
		// The explicitly supplied path must be a regular file within the selected root.
		const path = relative(root, resolve(root, values.transcript ?? ""));
		if (!path || path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path))
			throw new Error("Transcript must be within --root.");
		const maxTokens = integer(values["max-tokens"], 0, 1024, 16000, "--max-tokens");
		const maxOutput =
			values["max-output-tokens"] === undefined
				? undefined
				: integer(values["max-output-tokens"], 0, 64, 2048, "--max-output-tokens");
		const transcript = await readContainedText(root, path.split(sep).join("/"), 1_000_000);
		if (transcript === null) throw new Error("Transcript file does not exist.");
		const distilled = await distillSession({
			enabled: true,
			transcript,
			model: (values.distiller ?? "").slice("ollama:".length),
			maxTokensPerSession: maxTokens,
			maxOutputTokens: maxOutput,
			endpoint: values["distiller-endpoint"] ?? process.env.MEMOLITE_DISTILLER_ENDPOINT,
			sessionId,
		});
		captured = distilled;
		captureMeta = { audit: distilled.audit, session_id: sessionId };
	}
	if (captured && !apply) {
		print({
			...captureMeta,
			applied: false,
			memories: captured.memories,
			warnings: captured.warnings,
			notice: "Preview only; no memory database was opened.",
		});
		return;
	}

	if (isCapture && captured && captured.memories.length === 0) {
		print({
			...captureMeta,
			applied: true,
			outcomes: [],
			warnings: captured.warnings,
			notice: "No marked memories found; no database was opened.",
		});
		return;
	}
	// Deterministic capture, rule import, and distillation persistence force
	// keyword-only mode, even if another provider is selected in the environment.
	const { createEmbedder } = await import("./engine/embedder.js");
	const forcedLocal =
		isCapture ||
		command === "distill" ||
		command === "compile" ||
		command === "sync" ||
		!!values["no-embedding"] ||
		truth(process.env.MEMOLITE_NO_EMBEDDING);
	const selected = forcedLocal
		? "disabled"
		: (values.provider ?? process.env.MEMOLITE_EMBEDDING_PROVIDER ?? "onnx");
	if (!["onnx", "disabled", "ollama", "openai-compat"].includes(selected))
		throw new Error("Invalid embedding provider.");
	const provider = selected as "onnx" | "disabled" | "ollama" | "openai-compat";
	const embedder = createEmbedder({
		provider,
		model: forcedLocal ? undefined : (values.model ?? process.env.MEMOLITE_MODEL),
		offline: !!values.offline || truth(process.env.MEMOLITE_OFFLINE),
		baseUrl: values["embedding-base-url"] ?? process.env.MEMOLITE_EMBEDDING_BASE_URL,
		apiKey: process.env.MEMOLITE_EMBEDDING_API_KEY,
		allowRemote:
			!!values["allow-remote-embeddings"] || truth(process.env.MEMOLITE_ALLOW_REMOTE_EMBEDDINGS),
	});

	const { defaultPath, globalDefaultPath, openDatabase } = await import("./db/client.js");
	const { Repository } = await import("./db/repository.js");
	const { MemoryService } = await import("./engine/memory-service.js");
	const selectedPath =
		values.db ??
		(isCapture || command === "distill" || command === "sync" || command === "compile"
			? undefined
			: process.env.MEMOLITE_DB_PATH) ??
		defaultPath(root);
	const absolute = selectedPath === ":memory:" ? selectedPath : resolve(root, selectedPath);
	// Previewing import against a missing database does not create a file.
	const path =
		((command === "sync" && subcommand === "import" && !apply) ||
			(command === "compile" && !apply)) &&
		!existsSync(absolute)
			? ":memory:"
			: absolute;

	const db = openDatabase(path);
	const noGlobal =
		path === ":memory:" ||
		!!values["no-global"] ||
		truth(process.env.MEMOLITE_NO_GLOBAL) ||
		isCapture ||
		["hook", "compile", "distill", "sync"].includes(command);
	let globalDb: ReturnType<typeof openDatabase> | undefined;
	let storage: import("./ports/storage.js").StoragePort = new Repository(db);
	try {
		if (!noGlobal) {
			const globalPath = resolve(
				root,
				values["global-db"] ?? process.env.MEMOLITE_GLOBAL_DB_PATH ?? globalDefaultPath(),
			);
			if (
				globalPath === path ||
				(existsSync(globalPath) && realpathSync.native(globalPath) === realpathSync.native(path))
			)
				throw Error("Project and global database paths must differ");
			globalDb = openDatabase(
				globalPath,
				values["global-read-only"] ? { readonly: true } : undefined,
			);
			const { FederatedStorage } = await import("./db/federated-storage.js");
			storage = new FederatedStorage(storage, new Repository(globalDb), {
				globalReadOnly: !!values["global-read-only"],
			});
		}
	} catch (error) {
		if (globalDb?.open) globalDb.close();
		if (db.open) db.close();
		await embedder.close();
		throw error;
	}
	const service = new MemoryService(storage, embedder, path);
	let closed = false;
	const cleanup = async () => {
		if (closed) return;
		closed = true;
		try {
			await embedder.close();
		} finally {
			if (globalDb?.open) globalDb.close();
			if (db.open) db.close();
		}
	};

	if (command === "serve" || command === "ui") {
		let closeServer: () => Promise<void>;
		try {
			if (command === "ui" || values.transport === "http") {
				const { startHttp } = await import("./http.js");
				const server = await startHttp(service, {
					port,
					token: process.env.MEMOLITE_HTTP_TOKEN,
					uiOnly: command === "ui",
					writable: !!values.writable,
				});
				closeServer = () => server.close();
				print({
					ok: true,
					address: server.address,
					transport: "http",
					ui_only: command === "ui",
					writable: !!values.writable,
					...(server.writeToken ? { write_token: server.writeToken } : {}),
				});
			} else {
				const { serve } = await import("./server.js");
				const server = await serve(service);
				closeServer = () => server.close();
			}
			let stopping = false;
			const stop = () => {
				if (stopping) return;
				stopping = true;
				void closeServer()
					.catch(() => {
						process.exitCode = 1;
					})
					.finally(cleanup);
			};
			if (command === "serve" && (values.transport ?? "stdio") === "stdio")
				process.stdin.once("end", stop);
			process.once("SIGINT", stop);
			process.once("SIGTERM", stop);
			return;
		} catch (error) {
			await cleanup();
			throw error;
		}
	}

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
			const { compileProjectContext, writeCompiledContext } = await import("./engine/compiler.js");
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

main().catch(async (error) => {
	let message = "Unexpected error";
	try {
		const { redactText } = await import("./plugins/secret-redactor.js");
		message = error instanceof Error ? redactText(error.message).value.slice(0, 300) : message;
	} catch {
		/* never print raw errors if redaction is unavailable */
	}
	process.stderr.write(`MemoLite: ${message}\n`);
	process.exitCode = 1;
});
