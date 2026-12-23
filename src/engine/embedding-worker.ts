import { homedir } from "node:os";
import { join } from "node:path";
import { parentPort, workerData } from "node:worker_threads";

if (!parentPort) throw new Error("Embedding worker requires parent");
const port = parentPort;
const { model, offline } = workerData as { model: string; offline: boolean };

type Message = { id: number; texts: string[] };
type TensorLike = { data: ArrayLike<number>; dims: readonly number[] };

try {
	// Dynamic import preserves the no-optional-dependencies installation mode.
	const packageName = "@huggingface/transformers";
	const { pipeline, env } = await import(packageName);
	env.allowRemoteModels = !offline;
	env.cacheDir =
		process.env.MEMOLITE_MODEL_CACHE ??
		join(process.env.LOCALAPPDATA ?? homedir(), ".cache", "memolite", "models");
	const extractor = await pipeline("feature-extraction", model, {
		dtype: "q8",
		local_files_only: offline,
	});
	port.postMessage({ type: "ready" });
	port.on("message", async (message: Message) => {
		if (!Array.isArray(message.texts) || !message.texts.length || message.texts.length > 16) {
			port.postMessage({ type: "error", id: message.id, code: "inference" });
			return;
		}
		try {
			// Mean pooled, normalised feature extraction returns [batch, dimension].
			const tensor = (await extractor(message.texts, {
				pooling: "mean",
				normalize: true,
			})) as TensorLike;
			const dimensions = tensor.dims;
			const count = message.texts.length;
			const dimension = dimensions.at(-1) ?? 0;
			if (
				dimension === 0 ||
				dimension > 8192 ||
				tensor.data.length !== count * dimension ||
				(dimensions.length !== 2 && !(count === 1 && dimensions.length === 1))
			) {
				port.postMessage({
					type: "error",
					id: message.id,
					code: "invalid_output",
				});
				return;
			}
			const flat = Float32Array.from(tensor.data);
			const vectors = Array.from({ length: count }, (_, index) =>
				flat.slice(index * dimension, (index + 1) * dimension),
			);
			port.postMessage(
				{ type: "result", id: message.id, vectors },
				vectors.map((vector) => vector.buffer),
			);
		} catch {
			// No raw error, model paths, text, environment or credentials are emitted.
			port.postMessage({ type: "error", id: message.id, code: "inference" });
		}
	});
} catch (error) {
	const code =
		typeof error === "object" &&
		error !== null &&
		"code" in error &&
		error.code === "ERR_MODULE_NOT_FOUND"
			? "dependency_missing"
			: "model_load";
	port.postMessage({ type: "failed", code });
}
