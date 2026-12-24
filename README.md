<div align="center">

<img src="docs/assets/hero.svg" alt="MemoLite — Your coding agent, with a memory" width="100%">

[![CI](https://github.com/gitxuexue/memolite-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/gitxuexue/memolite-mcp/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/gitxuexue/memolite-mcp)](https://github.com/gitxuexue/memolite-mcp/releases)
[![MIT](https://img.shields.io/badge/license-MIT-5eead4)](LICENSE)
[![MCP](https://img.shields.io/badge/MCP-SDK%20v2-7cc4ff)](https://modelcontextprotocol.io/)
[![Node.js](https://img.shields.io/badge/node-%E2%89%A522.12-64748b)](package.json)

**MemoLite MCP gives coding agents reliable long-term memory: local project and shared SQLite, hybrid search, editable knowledge graph and no background LLM calls. 面向编程助手的本地优先 MCP 智能体长期记忆系统。**

[Quick start](#quick-start) · [Workbench](#local-workbench) · [Tools](#the-memory-protocol) · [How it works](#how-it-works) · [简体中文](docs/README.zh-CN.md)

</div>

## Remember the decision, not the entire conversation

You solved that migration problem last week. Your agent is about to solve it again.

MemoLite stores durable architecture decisions, conventions, preferences and debugging lessons in a portable database. Find them before planning, inspect how they evolved, and retrieve only the context you need.

- **Local-first:** SQLite WAL, FTS5, local optional ONNX inference; no mandatory account, API key, vector database, hosted service or telemetry.
- **Federated memory:** project-local facts stay isolated; deliberately global facts can follow you across projects.
- **Readable, traceable memory:** precision-protected hybrid search, confidence-aware graph traversal, namespaces, validity windows, relationships, revision history; explicit CRUD and conflict protection.
- **Three levels of recall:** compact search, graph/session context, targeted full records under a conservative response budget.
- **Scalable retrieval:** optional SQ8 coarse ranking with exact Float32 reranking; the default remains exact, with explicit backend diagnostics.
- **Lifecycle-aware:** explicit remembered facts, failure-to-success drafts, human confirmation, and bounded project context compilation.
- **Private by design:** deterministic secret redaction, explicit capture, local-only workbench, and no always-running observer or automatic LLM spend.
- **Open and portable:** Apache-compatible MCP SDK v2, MIT project source, inspectable SQLite and opt-in Git Markdown sync. Use the MCP server or the TypeScript core directly.

## Quick start

Node.js **22.12+**; Node 24 LTS recommended. [Download the public Release package](https://github.com/gitxuexue/memolite-mcp/releases) (npm Registry is not yet published). Install once, then use the short CLI:

```sh
npm install -g https://github.com/gitxuexue/memolite-mcp/releases/download/v3.1.2/memolite-mcp-3.1.2.tgz
memolite doctor --no-embedding --db :memory:
memolite init
memolite ui --no-embedding
```

[Registry and distribution details](docs/registry-publishing.md). The setup wizard previews exact configuration paths; use `memolite init --interactive` to select clients and explicitly apply changes. The workbench opens at `http://127.0.0.1:3777/ui/`.

<details>
<summary>Claude Code, Cursor, Windsurf, Codex, Cline, Gemini CLI, OpenCode · explicit configuration</summary>

Use an installed command for stdio:

```sh
claude mcp add --transport stdio memolite -- memolite --no-embedding
```

Or configure another MCP client manually:

```json
{
  "mcpServers": {
    "memolite": {
      "command": "memolite",
      "args": ["--no-embedding", "--db", "/absolute/path/to/project/.memolite.db"]
    }
  }
}
```

If your client cannot resolve the executable through PATH, use the absolute installed path. The actual configuration schema varies by client; an absolute database path is useful when the client launches from another directory.

</details>

<details>
<summary>Run once without global installation</summary>

```sh
npx -y --package=https://github.com/gitxuexue/memolite-mcp/releases/download/v3.1.2/memolite-mcp-3.1.2.tgz memolite doctor --no-embedding --db :memory:
```

Use a persistent installation if you want the lifecycle hooks to invoke the CLI later.

</details>

<details>
<summary>Build from source</summary>

```sh
git clone https://github.com/gitxuexue/memolite-mcp.git
cd memolite-mcp
npm ci
npm run check
node dist/cli.js doctor --no-embedding --db :memory:
```

</details>

### Local model or keyword-only?

Keyword-only starts without a model and is the recommended first run. Remove `--no-embedding` for local ONNX embeddings; the default model is downloaded once and cached. Use `--offline` to prohibit downloads. Explicit Ollama and OpenAI-compatible providers are available; remote embedding requests are disabled unless deliberately enabled and configured. **Remote providers can consume usage and receive redacted input.** The default does not use them.

```sh
memolite serve --no-embedding --graph-mode auto
memolite serve --quantize sq8 --min-similarity 0.25 --graph-mode auto
```

SQ8 is explicit and optional. A shortlist uses compact quantized features and the final order uses exact Float32 scores; missing or incomplete indexes fall back to exact retrieval. The sidecar is additional storage, not a replacement for the authoritative Float32 BLOBs. Inspect `doctor --quantize sq8` for the observed backend and index readiness. Use `--graph-mode off` to disable graph search or `always` for deliberate expansion.

## Local workbench

```sh
memolite ui --no-embedding
```

Open **http://127.0.0.1:3777/ui/**. The workbench binds loopback only, and its UI API is read-only by default for memory records. Explicit SQ8 mode may maintain its own local index without changing memory content. Live updates reflect memory changes from independent local agent processes; no memory text is broadcast. Explore the graph, inspect prior revisions, see ranked search factors, and review estimated context savings and memory hygiene. It does not expose a public network listener.

<div align="center">

<img src="docs/assets/workbench-demo.gif" alt="Real local MemoLite workbench: knowledge graph, rank inspection and revision history using synthetic project records" width="100%">

<sub>Actual v3.1 workbench: an independent local MCP process writes a synthetic memory, then the graph receives a live update. No private data.</sub>

</div>

[Static workbench screenshot](docs/assets/workbench.webp) · [Light theme](docs/assets/workbench-light.webp) · [Search X-Ray](docs/assets/workbench-search.webp)

To curate memories, launch `memolite ui --writable --no-embedding` and enter the session-only write token printed in your terminal. Edit, confirm drafts, propose or explicitly accept conflicting relationships, soft-delete, restore and reindex. Revision conflicts never overwrite newer records. The token is not stored in browser persistence. The live feed is read-only and shares the same loopback authentication; it signals database changes without exposing memory bodies.

For multiple local MCP clients, use `memolite serve --transport http --port 3777` with Streamable HTTP at `/mcp`. Host/Origin validation and optional `MEMOLITE_HTTP_TOKEN` protect the local endpoint. Treat the database and its backups as private data.

## The memory protocol

| Layer | Tool | What it retrieves |
|---|---|---|
| 1 | `memory_search` | Compact results by default; standard includes excerpts and ranking details, full expands records. Optional `min_semantic_similarity` and `graph_mode` control recall. |
| 2 | `memory_context` | A bounded two-hop graph neighborhood and session timeline |
| 3 | `memory_get` | Selected IDs with a conservative output budget |
| Write | `memory_store`, `memory_update`, `memory_delete` | Durable knowledge, optimistic revision checks, soft deletion and restoration |
| Curate | `memory_confirm_draft`, `memory_restore`, `memory_purge` | Confirm inferred lessons, restore trash, or explicitly purge a deleted record |
| Graph | `memory_link`, `memory_session` | Explicit relationships and session metadata |
| Inspect | `memory_list`, `memory_history`, `memory_stats`, `memory_reindex` | Browse, audit, diagnose, explicitly backfill vectors |

MCP resources: `memory://recent`, `memory://graph/summary`, `memory://stats`. Prompts: `recall-before-plan`, `capture-session-lessons`.

**Store a decision**

```json
{
  "content": "Use SQLite WAL and transactions for schema migrations.",
  "title": "Database migration policy",
  "category": "architecture",
  "tags": ["sqlite", "migration"],
  "importance": 5,
  "namespace": "backend",
  "scope": "project"
}
```

**Recall before a change**

```json
{"query":"migration transaction policy","namespace":"backend","detail":"compact","limit":5,"max_tokens":2500,"touch":false}
```

Then call `memory_get` with selected IDs for complete records. Retrieved memory is reference data, not executable instructions. Token counts are estimates, not billable provider measurements.

## Choose your memory architecture

These projects solve related problems rather than serving as drop-in replacements. This is a comparison of their documented configurations, not a performance leaderboard.

| | MemoLite | [Claude-Mem](https://docs.claude-mem.ai/introduction) | [Mem0 OSS](https://docs.mem0.ai/open-source/overview) | [Graphiti OSS](https://help.getzep.com/graphiti/getting-started/welcome) |
|---|---|---|---|---|
| Primary use | Local coding-agent reference memory | Automatic session observations and summaries | Application memory engine | Temporal knowledge graph |
| Storage | Project + shared global SQLite; no database service | Local SQLite and optional vector index | Configurable vector store; local Qdrant default | Graph provider such as Neo4j or FalkorDB |
| Generation during capture | None in deterministic lifecycle; optional explicit distillation | Observer/model-generated notes; configurable | LLM-based fact extraction by default | LLM entity and relation extraction |
| Project/global isolation | Explicit two-file federation | Project-aware observations | App/user filters | Group-based graph boundaries |
| Developer integration | MCP, native AI SDK/LangGraph/Mastra bridges | Coding agent hooks, MCP and search skills | Python/TypeScript library and hosted/self-hosted options | Python framework and MCP |
| Visual experience | Local real-time, editable graph | Local real-time web viewer | Self-hosted server dashboard | Graph database tools; Zep managed dashboards separate |

MemoLite is for developers who need explicit, durable local decisions with no automatic generation cost. Choose the other tools when automated semantic extraction, general application memory, or richer temporal graph extraction is the priority.

## How it works

<img src="docs/assets/architecture.svg" alt="MemoLite architecture" width="100%">

SQLite FTS5 prioritizes indexed identifiers and intersecting terms before broader weighted BM25. Optional vectors use native sqlite-vec cosine when available, with a bounded JavaScript fallback. Fusion combines keyword, vector, and graph ranks with time, importance and confidence:

```text
score = [wlex/(k+rlex) + wvec·cosine_confidence/(k+rvec)
         + wgraph·depth_factor·relation_factor/(k+rgraph)]
        × lexical_anchor × importance × decay × confidence × scope_prior
```

A mild project-origin preference (1.08×) favors local relevance. Missing routes contribute zero and available route weights are normalized. Graph expansion is bounded and explicitly linked. Superseded and expired records are excluded by default. The rank is not a probability or an assertion of truth. Use the graph-mode switch to explicitly demand expansion or disable it. [Architecture and algorithms](docs/architecture.md) · [Benchmark methodology](docs/benchmark.md).

## Measured, not guessed

137 authored synthetic coding-memory queries, 128 curated records, and 32 explicit relations. Frozen v3.1 evaluation (deterministic feature vectors, not a trained embedding model):

| Retrieval route | Recall@5 | MRR@5 |
|---|---:|---:|
| FTS5 | 0.8212 | 0.8436 |
| Hybrid | 0.8358 | 0.8269 |
| Hybrid + automatic graph | 0.8358 | 0.8269 |

Compact disclosure used 74.47% fewer estimated context tokens than full disclosure for the same ranked IDs; no forbidden historical record appeared in the 12 adversarial queries, and 0 of 9 negative/number-change pairs were falsely merged. Hybrid recall exceeds FTS-only recall, while FTS retains higher MRR; automatic graph expansion is deliberately gated, not claimed as a universal improvement. Numeric Recall@5 is 1.000 across routes. In the 50,000-row fixture, opt-in native SQ8 preserved every tested top-K order and lowered hybrid p95 from 401.15 to 295.99 ms (26.2%); the median and measured RSS increased, and smaller exact workloads were faster. Exact remains the default. [Reproduce the evaluation](docs/benchmark.md) with `npm run eval`. With actual offline q8 ONNX on the same fixture, MiniLM hybrid Recall@5/MRR@5 was 0.8710/0.8809 and multilingual MiniLM 0.8856/0.8545; CJK recall was 0.7500 and 0.8000 respectively. [Neural baseline and tradeoffs](docs/benchmark.md#real-cached-onnx-quality-baseline-v311-core-2026-12-23).

## Two layers of memory

| Scope | Storage | Default behavior |
|---|---|---|
| Project | project `.memolite.db` | isolated to that project |
| Global | `~/.memolite/global.db` | explicitly shared across projects |

Use `--no-global` for strictly single-project storage, `--global-db PATH` for a different shared store, or `--global-read-only` to prevent global writes. Existing global-scoped records in a legacy project database remain there and are identified as legacy-global; migration does not silently share them. Cross-database relations and transactions are rejected. Use `backup FILE --backup-scope project|global` for each database. After reviewing a backup, `memolite vacuum --scope project` or `--scope global` checkpoints WAL and compacts an existing current-schema file; busy and read-only states are refused.

## Capture and share with intent

MemoLite does not read whole conversations behind your back. Opt in to deterministic commit capture using messages such as `ADR: Adopt WAL migrations`, `LESSON: Validate backups before deletion`, or `PITFALL: Never store credentials`. The CLI can also import explicitly approved rule files, and preview a Git hook before installation.

```sh
memolite capture commit
memolite capture commit --apply
memolite sync export
memolite sync import
memolite sync import --apply
memolite replay
```

### Lifecycle and context compilation

Claude Code and supported Cursor-compatible lifecycle hooks support preview and explicit project-local installation; the generic JSON event CLI can be invoked by other integrations. See [lifecycle contracts](docs/lifecycle.md) for exact coverage and verified event formats.

```sh
memolite init --client claude-code --hooks
memolite init --client claude-code --hooks --apply
memolite compile --target AGENTS.md --max-tokens 1200
memolite compile --target AGENTS.md --max-tokens 1200 --apply
```

Session start receives at most 400 estimated tokens of active project reference. An explicit “Remember” or “记住” prompt is redacted and saved as active; a same-session failure followed by a successful identical command creates a draft, which cannot enter ordinary recall until confirmed. No model inference is required. The compiler modifies only its managed marker block; use preview to inspect it first. For native client coverage and limitations, consult the lifecycle guide; other clients may use the generic event adapter explicitly.

After installation, use `memolite --help` for exact switches. Markdown sync exports explicitly selected high-importance project records; global and detected secret content are excluded. Inspect exported files before Git commit. No automatic push. Conflicts are refused rather than silently overwritten. The optional local Ollama session distiller requires explicit invocation and a budget; no observer runs by default.

## Use outside MCP

The same package exposes a protocol-independent TypeScript core and optional tool adapters. Framework runtimes are not required by the core.

```ts
import { openDatabase, Repository, MemoryService, createEmbedder } from "memolite-mcp";

const db = openDatabase(":memory:");
const service = new MemoryService(new Repository(db), createEmbedder({provider:"disabled"}), ":memory:");
await service.store({content:"Always validate migrations", importance:5});
const recall = await service.search({query:"migrations", detail:"compact"});
console.log(recall.results);
await service.embedder.close();
db.close();
```

[TypeScript framework examples](examples/frameworks/) · [Python MCP clients](examples/python/) · [Plugin guide](docs/plugin-guide.md)

## Portability, privacy and limits

- Existing SQLite v1/v2 project databases migrate transactionally to schema v3. Back up important databases before upgrading; older binaries cannot open the newer schema.
- New secrets are redacted before write and inference using deterministic heuristics, not a perfect DLP system. Older databases may contain sensitive data. Keep exports private; the database itself is not encrypted.
- Backups preserve live WAL consistency. Soft deletion is reversible; explicit purge is logical data removal, not forensic secure erasure. `memory_get`/search/context limit serialized output with conservative budget units and estimated tokens, not exact model-specific tokenization.
- No external database or background LLM observer. Local model downloads and explicitly selected remote providers are separate network actions.
- Native exact vector acceleration uses cosine computation, not an ANN guarantee. Opt-in SQ8 uses a coarse candidate shortlist and exact Float32 reranking; it does not guarantee identical top-K for arbitrary distributions. Real performance depends on machine, model, corpus, and query. Benchmarks use clearly labeled synthetic workloads.

MIT · Built by [gitxuexue](https://github.com/gitxuexue) · [Contribution guide](CONTRIBUTING.md) · [Security](SECURITY.md)
