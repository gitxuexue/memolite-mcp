import { existsSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { searchDefaults, truth, type Values } from "./args.js";
export async function openRuntime({
	command,
	subcommand,
	root,
	values,
	apply,
	isCapture,
}: {
	command: string;
	subcommand: string | undefined;
	root: string;
	values: Values;
	apply: boolean;
	isCapture: boolean;
}) {
	const defaults = searchDefaults(values, command === "serve" || command === "ui");
	const sq8 =
		["serve", "ui", "doctor", "reindex"].includes(command) &&
		(values.quantize === "sq8" || process.env.MEMOLITE_QUANTIZE === "sq8");
	// Deterministic capture, rule import, and distillation persistence force
	// keyword-only mode, even if another provider is selected in the environment.
	const { createEmbedder } = await import("../engine/embedder.js");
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

	const { defaultPath, globalDefaultPath, openDatabase } = await import("../db/client.js");
	const { Repository } = await import("../db/repository.js");
	const { MemoryService } = await import("../engine/memory-service.js");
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
	let storage: import("../ports/storage.js").StoragePort;
	try {
		storage = new Repository(db, { sq8 });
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
			const { FederatedStorage } = await import("../db/federated-storage.js");
			storage = new FederatedStorage(storage, new Repository(globalDb, { sq8 }), {
				globalReadOnly: !!values["global-read-only"],
			});
		}
	} catch (error) {
		if (globalDb?.open) globalDb.close();
		if (db.open) db.close();
		await embedder.close();
		throw error;
	}
	const service = new MemoryService(storage, embedder, path, undefined, [], defaults);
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

	return { embedder, service, storage, cleanup };
}
