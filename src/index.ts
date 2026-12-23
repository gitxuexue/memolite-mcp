export { MemoryService } from "./engine/memory-service.js";
export type { MemoLitePlugin } from "./engine/memory-service.js";
export { openDatabase, defaultPath, globalDefaultPath } from "./db/client.js";
export { Repository } from "./db/repository.js";
export { FederatedStorage } from "./ports/federation.js";
export type { FederationOptions } from "./ports/federation.js";
export {
	budgeted,
	estimatedTokens,
	estimatedTextTokens,
	maxBytesForTokens,
} from "./engine/disclosure.js";
export { createEmbedder, LocalEmbedder } from "./engine/embedder.js";
export type {
	StoragePort,
	VectorIndexPort,
	GraphStorePort,
	StorageFilter,
	Sq8Preparation,
} from "./ports/storage.js";
export * from "./types.js";
export { VERSION } from "./version.js";
export { compileProjectContext, writeCompiledContext } from "./engine/compiler.js";
export { runLifecycleHook, normalizeClaudeHookEvent } from "./ingestion/hooks.js";
export { redactInput, redactText } from "./plugins/secret-redactor.js";
export type { RedactionOptions } from "./plugins/secret-redactor.js";
export {
	HOOK_ADAPTERS,
	getHookAdapter,
	normalizeCursorHookEvent,
	normalizeGenericHookEvent,
} from "./ingestion/hook-adapters.js";
export type { HookAdapter, HookClient } from "./ingestion/hook-adapters.js";
