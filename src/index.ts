export { MemoryService } from "./engine/memory-service.js";
export type { MemoLitePlugin } from "./engine/memory-service.js";
export { openDatabase, defaultPath } from "./db/client.js";
export { Repository } from "./db/repository.js";
export { createEmbedder, LocalEmbedder } from "./engine/embedder.js";
export type { StoragePort, VectorIndexPort, GraphStorePort } from "./ports/storage.js";
export * from "./types.js";
export { VERSION } from "./version.js";
