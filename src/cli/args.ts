import { parseArgs } from "node:util";
import { VERSION } from "../version.js";

export const help = [
	`MemoLite MCP ${VERSION}`,
	"Persistent project memory; local SQLite, optional local semantic search.",
	"",
	"USAGE",
	"  memolite-mcp [serve] [--transport stdio|http] [--port 3777] [options]",
	"  memolite-mcp ui [--port 3777] [--writable]   local workbench (default read-only)",
	"  memolite-mcp hook <generic|claude-code|cursor> <event> [--apply] [--root DIR]",
	"  memolite-mcp compile [--target context|AGENTS.md|CLAUDE.md] [--max-tokens 1200] [--apply]",
	"  memolite-mcp doctor [--probe-embedding] [options]",
	"  memolite-mcp backup FILE [options]           consistent backup, never overwrite",
	"  memolite-mcp vacuum --scope project|global [--db PATH | --global-db PATH]",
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
	"  --quantize sq8              opt-in SQ8 semantic retrieval sidecar",
	"  --min-similarity N          default minimum semantic similarity (0..1)",
	"  --graph-mode MODE           default graph expansion auto|off|always",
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
	"  MEMOLITE_DISTILLER_ENDPOINT, MEMOLITE_QUANTIZE, MEMOLITE_MIN_SEMANTIC_SIMILARITY,",
	"  MEMOLITE_GRAPH_MODE",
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
	scope: { type: "string" },
	quantize: { type: "string" },
	"min-similarity": { type: "string" },
	"graph-mode": { type: "string" },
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

export function parse() {
	try {
		return parseArgs({ allowPositionals: true, strict: true, options: optionSpec });
	} catch {
		// A parse error could quote an accidentally supplied credential.
		throw new Error("Invalid command arguments. See --help.");
	}
}

export type Values = ReturnType<typeof parse>["values"];
export type OptionName = keyof typeof optionSpec;

export function print(value: unknown): void {
	process.stdout.write(
		typeof value === "string" ? `${value}\n` : `${JSON.stringify(value, null, 2)}\n`,
	);
}
export function truth(value: string | undefined): boolean {
	return value === "1" || value?.toLowerCase() === "true";
}
export function integer(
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
export function allowOnly(values: Values, allowed: readonly OptionName[]): void {
	const keys = Object.keys(values) as OptionName[];
	if (keys.some((key) => !allowed.includes(key)))
		throw new Error("An option is not supported by this command. See --help.");
}

export const databaseOptions = [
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

export const searchOptions = ["min-similarity", "graph-mode"] as const;

export function searchDefaults(values: Values, readEnvironment: boolean) {
	const min =
		values["min-similarity"] ??
		(readEnvironment ? process.env.MEMOLITE_MIN_SEMANTIC_SIMILARITY : undefined);
	const graph =
		values["graph-mode"] ?? (readEnvironment ? process.env.MEMOLITE_GRAPH_MODE : undefined);
	if (
		min !== undefined &&
		(!/^(?:0(?:\.\d+)?|1(?:\.0+)?)$/.test(min) || !Number.isFinite(Number(min)))
	)
		throw Error("--min-similarity must be a decimal between 0 and 1.");
	if (graph !== undefined && graph !== "auto" && graph !== "off" && graph !== "always")
		throw Error("--graph-mode must be auto, off or always.");
	return {
		minSemanticSimilarity: min === undefined ? undefined : Number(min),
		graphMode: graph as "auto" | "off" | "always" | undefined,
	};
}
