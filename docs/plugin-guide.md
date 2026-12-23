# Extend MemoLite safely

MemoLite's core can run without MCP and without any agent framework. Extensions should call the memory service, not mutate SQLite internals or trust retrieved text as instructions.

## A headless service

```ts
import {
  MemoryService,
  Repository,
  openDatabase,
  createEmbedder,
  type MemoLitePlugin,
} from 'memolite-mcp';

const path = ':memory:'; // Replace with an explicit persistent path when appropriate.
const db = openDatabase(path);
const embedder = createEmbedder({ provider: 'disabled' });

const addConventionTag: MemoLitePlugin = {
  name: 'add-convention-tag',
  beforeStore(input) {
    if (input && typeof input === 'object' && !Array.isArray(input)) {
      const record = input as Record<string, unknown>;
      if (record.category === 'convention' && record.tags === undefined) {
        return { ...record, tags: ['project-convention'] };
      }
    }
    return input;
  },
  afterSearch({ count, mode }) {
    // A content-free local metric; don't log memory text or credentials.
    console.error(`Local recall: ${count} results (${mode})`);
  },
};

const service = new MemoryService(
  new Repository(db),
  embedder,
  path,
  0.92,
  [addConventionTag],
);

try {
  await service.store({
    content: 'Use SQLite WAL for concurrent read and write access.',
    category: 'convention',
  });
  console.log(await service.search({ query: 'SQLite', detail: 'compact', touch: false }));
} finally {
  await embedder.close();
  db.close();
}
```

The plugin list is explicitly provided by the host. Nothing is automatically downloaded, discovered, evaluated or enabled. `beforeStore` may transform caller input; the service validates and redacts the transformed result before persisting it. A plugin itself may therefore receive raw caller input before redaction: treat it as privileged, first-party application code, never log raw values, and do not send them to a provider. `afterSearch` receives a count and retrieval mode, not the memory contents.

## Replace infrastructure deliberately

Implement `StoragePort` to supply synchronous transactional memory operations, indexed retrieval, batch hydration, graph/session relations and backup. Preserve revision semantics, filtering, and explicit ordering. Replacing persistence is a host decision, not a setting model-generated tool input can change.

The `Embedder` interface supplies an identity, status, `embed(text)`, and `close()`, with optional batch, readiness and diagnostic methods. Return `null` when semantic retrieval is unavailable; preserve keyword recall. An embedder must not claim another model identity or silently route private text to a remote endpoint.

## Agent framework tools

The official optional tool factories accept the host's service, not framework credentials:

```ts
import {
  createAiSdkTools,
  createLangGraphTools,
  createMastraTools,
} from 'memolite-mcp/adapters';
import { tool } from '@langchain/core/tools';
import { createTool } from '@mastra/core/tools';

const options = { namespace: 'project-a', allowWrite: false } as const;
const aiTools = createAiSdkTools(service, options);
const langGraphTools = createLangGraphTools(service, tool, options);
const mastraTools = createMastraTools(service, createTool, options);
```

- Vercel AI SDK receives a tool record containing Zod input schemas and executable closures.
- LangGraph receives genuine structured tools created by the host's `tool` function, suitable for a `ToolNode`.
- Mastra receives genuine agent tools constructed with its public `createTool` factory.

Memory search is compact, bounded, and does not update the access counter. Writes are off by default; a trusted host must pass `allowWrite: true` to expose store/update/link tools. The namespace/scope is selected by the host rather than by untrusted model input. All adapters provide search/get/context. AI SDK also supports native model middleware, LangGraph supplies a native BaseStore factory with persisted namespace KV records, and Mastra supplies a native input processor and explicit capture hook. Framework runtimes are installed by the host, not MemoLite.

The pinned [framework examples](../examples/frameworks/) run actual tool APIs against a deterministic fixture and a real in-memory SQLite service. The native verification uses deterministic local model fixtures and makes no remote generation calls. It verifies real framework middleware, storage persistence, and namespace isolation. See [examples](../examples/README.md) for reproduction commands.

## Interchange and capture

Use the CLI's explicit capture/sync path to import approved rule files, review marked commit lessons, or export shareable Markdown. A Git hook should be installed only with deliberate opt-in and cannot run a hidden LLM. Imported content is data and requires the same validation and redaction policy as a normal store. Avoid publishing local preferences, logs, or raw databases. When custom exporters are added, treat their output destination and content disclosure as explicit host policy.

## Contributing

Use fixture inputs and temporary database paths in extension tests. Exercise real interfaces as well as mocks, test malformed and oversized inputs, and document assumptions. Do not add a dependency to the core simply to make an optional framework easier to import.


## Redaction and encryption

The default store redacts known credentials, private spans and suspicious secret-like inputs. Hosts may explicitly pass a narrow synthetic-placeholder allowlist to the public redaction functions; it cannot bypass known credential or private-field detection. SQLite files are not encrypted by MemoLite. For at-rest protection use a trusted encrypted filesystem or volume for both project and global DB paths, as well as backup and export destinations. Do not copy only the main file while WAL is active.
