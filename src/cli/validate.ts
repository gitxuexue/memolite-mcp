import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { VERSION } from "../version.js";
import {
	allowOnly,
	databaseOptions,
	searchOptions,
	searchDefaults,
	print,
	type Values,
} from "./args.js";
export async function validate({
	command,
	subcommand,
	root,
	values,
	positionals,
	apply,
}: {
	command: string;
	subcommand: string | undefined;
	root: string;
	values: Values;
	positionals: string[];
	apply: boolean;
}) {
	// Validate syntax and option applicability before any database operation.
	if (values.quantize !== undefined && values.quantize !== "sq8")
		throw Error("--quantize supports only sq8.");
	switch (command) {
		case "serve":
			allowOnly(values, [...databaseOptions, "transport", "port", "quantize", ...searchOptions]);
			if (
				positionals.length > 1 ||
				(values.transport && !["stdio", "http"].includes(values.transport))
			)
				throw new Error("Expected serve [--transport stdio|http].");
			if (values.port !== undefined && values.transport !== "http")
				throw new Error("--port requires --transport http.");
			break;
		case "ui":
			allowOnly(values, [...databaseOptions, "port", "writable", "quantize", ...searchOptions]);
			if (positionals.length !== 1) throw new Error("Expected ui [--port N].");
			break;
		case "doctor":
			allowOnly(values, [...databaseOptions, "probe-embedding", "quantize"]);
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
			allowOnly(values, [...databaseOptions, "limit", "quantize"]);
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
				"quantize",
				...searchOptions,
			]);
			if (positionals.length !== 1) throw new Error("Unexpected init arguments.");
			if (values.hooks && (values.interactive || !values.client?.length))
				throw Error("Init hooks requires explicit --client NAME; use preview first");
			searchDefaults(values, false);
			const { runInit } = await import("../ecosystem/init.js");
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
				...(values.quantize ? ["--quantize", values.quantize] : []),
				...(values["min-similarity"] !== undefined
					? ["--min-similarity", values["min-similarity"]]
					: []),
				...(values["graph-mode"] ? ["--graph-mode", values["graph-mode"]] : []),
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
				const { runInteractiveInit } = await import("../ecosystem/wizard.js");
				print(await runInteractiveInit(initOptions));
			} else {
				const plan = runInit(initOptions);
				if (values.hooks) {
					const { configureLifecycleHooks } = await import("../ecosystem/lifecycle-init.js");
					print({
						...plan,
						hooks: await configureLifecycleHooks({ root, client: values.client ?? [], apply }),
					});
				} else print(plan);
			}
			return false;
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
				const { installGitCaptureHook } = await import("../ingestion/index.js");
				print(await installGitCaptureHook({ root, apply }));
				return false;
			}
			break;
		}
		case "hook":
			allowOnly(values, ["root", "db", "apply", "no-global", "no-embedding"]);
			if (
				positionals.length !== 3 ||
				!["generic", "claude-code", "cursor"].includes(subcommand ?? "") ||
				!["session-start", "post-tool-failure", "post-tool-success", "user-prompt"].includes(
					positionals[2] ?? "",
				)
			)
				throw Error("Expected hook <generic|claude-code|cursor> <event>");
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
		const { runHookCli } = await import("../cli-hook.js");
		print(await runHookCli(root, subcommand!, positionals[2]!, apply, values.db));
		return false;
	}

	return true;
}
