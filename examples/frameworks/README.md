# Native framework verification

Build MemoLite at the repository root, then install the pinned optional peers
in this example directory only:

```sh
npm ci
npm run build
cd examples/frameworks
npm install --ignore-scripts --package-lock=false
npm run verify
npm run verify:service
npm run verify:native
```

The scripts use a deterministic fixture, an in-memory SQLite memory service,
and a disposable persistent SQLite database respectively. No real LLM is
called. The native verification executes AI SDK's real middleware wrapper
with a local test provider; Mastra's real input processor/MessageList; and
a LangGraph StateGraph compiled with an actual BaseStore subclass.

## Integration

```ts
import { BaseStore } from "@langchain/langgraph";
import { wrapLanguageModel } from "ai";
import {
  createAiSdkTools, createAiSdkMemoryMiddleware,
  createLangGraphTools, createMemoLiteLangGraphStore,
  createMastraTools, createMastraMemoryHooks,
} from "memolite-mcp/adapters";

// service and projectDb are explicitly created by your host.
const policy = { namespace: "project", scope: "project", maxTokens: 1000 } as const;
const tools = createAiSdkTools(service, policy);
const middleware = createAiSdkMemoryMiddleware(service, policy);
const wrapped = wrapLanguageModel({ model, middleware });

// The host supplies its actual BaseStore constructor; MemoLite's core does
// not import LangGraph. The native store's KV records are not memory revisions.
const store = createMemoLiteLangGraphStore(BaseStore, projectDb, { tenant: "app" });

// Native Mastra input processor, with bounded compact recall.
const { processor } = createMastraMemoryHooks(service, policy);
// The host may pass processor into its inputProcessors registration.
```

Framework tool bridges expose `memory_search`, `memory_get`, and
`memory_context`; `allowWrite: true` explicitly exposes `memory_store`,
`memory_update`, and `memory_link`. Every ID read or mutation is constrained
to the host-selected namespace and scope. Do not pass untrusted input as the
adapter policy. Scope `all` is explicitly read-only.

The LangGraph native store provides separate SQLite tables for arbitrary,
mutable JSON state with exact namespace/key semantics, filter/pagination,
atomic batches and FTS5 lexical query ordering. It is not an LLM-memory
revision graph or an embedding-backed vector store, and the host owns the
supplied database connection. Set a tenant per application/user. Known secret
patterns are rejected rather than silently modifying state. The store is not a
replacement for an application's access-control or secret-management system.

Native middleware does not initiate model generation; attaching it to a remote
model deliberately supplies the compact retrieved context to that model as
untrusted reference data. Use keyword-only or local embeddings to keep
retrieval itself local. The Mastra hook likewise adds only a tagged input
reference; no output summarizer runs in the background.
