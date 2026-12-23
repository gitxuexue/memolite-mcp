# Local examples

All examples run without an LLM API or remote database.

## Agent client initialization

From the project that should own your memory database, run the installed `memolite-mcp` command:

```sh
memolite-mcp init
memolite-mcp init --client claude-code,cursor
memolite-mcp init --client claude-code,cursor --apply --rules
```

For a terminal-based interactive selection and confirmation, use `memolite-mcp init --interactive`. The first command only detects existing client settings. The second previews the files affected. The third applies only the selected clients; rules are written only when requested and existing text is preserved. Existing differing MemoLite declarations are never replaced. Backups stay in `~/.memolite/init-backups/` (not in the project). Reload your agent and approve the newly configured server in its own UI if required.

The supported client names are `claude-code`, `cursor`, `windsurf`, `cline`, `codex`, `gemini`, and `opencode`. Project-scoped configurations are used where available. User-level Codex, Windsurf and Cline settings are deliberately explicit selections and point to the chosen absolute database; they share that database even when a different workspace opens, until you update the client configuration yourself. Choose project configs if that sharing is not desired. Existing JSONC, ambiguous multi-install Cline locations, symlinked configs and unsupported TOML forms require manual configuration rather than a lossy rewrite.

## Agent frameworks

MemoLite exposes framework-neutral, schema-validated tools through `memolite-mcp/adapters`. The host decides whether to enable memory writes and may constrain the scope and namespace; no model is invoked by the adapter.

```ts
import { createAiSdkTools, createLangGraphTools, createMastraTools } from 'memolite-mcp/adapters';
import { tool } from '@langchain/core/tools';
import { createTool } from '@mastra/core/tools';

// service implements store(input) and search(input), e.g. the MemoLite memory service.
const aiSdkTools = createAiSdkTools(service, { namespace: 'my-project', allowWrite: true });
const langgraphTools = createLangGraphTools(service, tool, { namespace: 'my-project' });
const mastraTools = createMastraTools(service, createTool, { namespace: 'my-project' });
```

The AI SDK tool record can be passed to an AI SDK agent, the LangGraph tools to a `ToolNode`, and the Mastra tools to a Mastra agent. These are **project-memory tool bridges**, not LangGraph checkpointers or Mastra's conversation-memory storage provider. No LLM framework is a required dependency of MemoLite.

To verify the optional real SDKs against a deterministic synthetic service (no API credentials):

```sh
npm ci
npm run build
cd examples/frameworks
npm install --ignore-scripts --package-lock=false
npm run verify
npm run verify:service
```

The deterministic fixture and real in-memory SQLite service smokes invoke actual AI SDK `tool().execute`, LangGraph `ToolNode.invoke` and Mastra `createTool().execute`. The service smoke performs a real store, searches from two other adapters, and verifies namespace isolation. Versions are pinned in the example's private package manifest. The root package and CI do not install these optional SDKs.

## Local embedding provider

The default embedding provider executes local ONNX inference. Omit vectors with `--no-embedding`; explicitly select Ollama only if it is running locally. See the CLI help for current provider flags. Hosted compatibility endpoints are never required by the examples.
