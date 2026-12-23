# Architecture

MemoLite separates local memory policy from storage, embedding runtimes, protocol transports and optional agent integrations. It is a library and an MCP service, not an agent runtime: it does not initiate model-generation loops.

```mermaid
flowchart TB
  Agent[Agent / MCP client] --> Transport[MCP stdio or loopback HTTP]
  AgentFramework[AI SDK / LangGraph / Mastra] --> Tools[Optional typed tool adapters]
  Browser[Local workbench] --> API[Loopback JSON API + SSE]
  CLI[CLI / lifecycle / compile / sync] --> Core[MemoryService]
  Transport --> Core
  Tools --> Core
  API --> Core
  Storage --> Live[Opaque SQLite change version]
  Live --> API
  Core --> Privacy[Redaction / explicit lifecycle plugins]
  Core --> Rank[Bounded retrieval and disclosure]
  Core --> Storage[StoragePort]
  Core --> Embeddings[Embedder port]
  Storage --> SQLite[(Project SQLite / FTS5 / graph)]
  Storage --> Global[(Shared global SQLite)]
  Storage --> Vectors[sqlite-vec cosine / JS heap / optional SQ8]
  Embeddings --> ONNX[Local ONNX worker]
  Embeddings --> Optional[Explicit embedding HTTP provider]
  SQLite --> Sync[Reviewed Markdown export / import]
```

## Domain boundaries

The framework-independent public entry point exports `MemoryService`, `StoragePort`, `VectorIndexPort`, `GraphStorePort`, the SQLite adapter, domain schemas, and embedding configuration. MCP and the CLI use service operations instead of reaching through to the underlying repository. Optional in-process lifecycle hooks are described in [the plugin guide](plugin-guide.md). The framework bridges are under the package's adapter subpath; no optional AI SDK is needed to run MemoLite itself.

| Layer | Contract / implementation |
| --- | --- |
| Domain | `src/types.ts` and `src/engine/memory-service.ts` |
| Ports | `src/ports/storage.ts`, `src/ports/embedding.ts` |
| Storage | `src/db/`: migrations, indexed search, relations, sessions, atomic revisions |
| Retrieval | `src/engine/ranking.ts`, `src/engine/disclosure.ts`, tokenizer and vector backends |
| Embeddings | `src/embeddings/`: Worker/HTTP backends with a shared bounded queue |
| Inbound adapters | `src/server.ts`, `src/http.ts`, `src/cli.ts`, optional `src/adapters/` |
| Local UI | `ui/`: static client for the same-origin workbench API |
| Interchange | `src/ingestion/`: deterministic capture, explicit Markdown sync and opt-in distillation |

## Durable storage

SQLite is the source of truth. Schema v3 preserves v1/v2 rows, embeddings, revisions and relations while adding draft and trash state to existing titles, logical namespaces, confidence, validity windows, source anchors and graph/session metadata. The active uniqueness constraint scopes content by namespace, scope, category and lifecycle status. Optimistic revision checks prevent stale updates from silently overwriting another writer. Relations have explicit types: `supersedes`, `contradicts`, `relates_to`, and `fixed_by`. Foreign keys and transactions protect record/edge consistency.

Vectors remain portable Float32LE BLOBs with a model identity and dimension. Optional SQ8 stores a signed byte per dimension, a scale and norm in an additional sidecar. The sidecar reduces coarse vector code bytes to one quarter, not total database size. A bounded shortlist of up to four times the final limit is reranked against authoritative Float32 vectors. Persistent triggers invalidate changed sources; incomplete or read-only-unavailable indexes fall back to exact search, not partial approximate recall. If the optional sqlite-vec extension loads, the database computes exact cosine distance in native SQL. This is **not** an approximate-nearest-neighbor index or a claimed sublinear scan. If the extension is unavailable, JS uses an aligned zero-copy Float32 view when possible and a bounded worst-first binary heap, with $O(N\log K)$ time and $O(K)$ candidate storage. Neither fallback nor optional acceleration changes the persistent schema.

WAL supports concurrent readers and a single writer; it is not replication. A busy timeout bounds lock waits. Use the SQLite backup command rather than copying an active WAL database. Logical deletion is not forensic erasure; backups can retain deleted content. Database encryption is not built in.

## Federation and lifecycle

The storage port can combine an isolated project repository and a shared global repository. Explicit scope selects the destination for writes; reads merge bounded candidates, retain origin labels and prefer project facts mildly. Legacy global scope in a project file is not automatically promoted to the shared database. A real SQLite read-only global connection prevents writes; cross-store edges and transactions are rejected. Backup and export operate on an explicit scope.

Lifecycle capture runs synchronously without generation or embeddings. Session state records bounded hashed command identities and timestamps; failure followed by matching success creates a draft, while explicit remember prompts create active records. Drafts are invisible to ordinary recall until confirmation. Numeric and polarity contradictions produce proposed relationships only; confirmation and relationship writes are explicit. Soft deletion preserves revision history; restore and purge remain deliberate operations.

The context compiler filters active project facts, bounds reference text, and updates only `MEMOLITE:CONTEXT` markers. Explicitly authorized project-local Claude Code and compatible Cursor hooks are installed after preview; other agents can invoke the generic event contract. See [lifecycle contracts](lifecycle.md).

## Hybrid recall

1. Normalize Unicode text and indexed code identifiers; segment words and add CJK n-grams. Build bounded, quoted FTS5 queries.
2. Query indexed high-precision terms first, then supplement with OR recall when needed. Literal prioritization is limited to retrieved candidates rather than an unconditional substring scan across all records.
3. Generate optional exact semantic candidates only for compatible model identities and dimensions. If no embedding is ready, keyword retrieval remains available.
4. Expand a bounded graph neighborhood, batch-hydrate candidates once, and filter expired, superseded, deleted and out-of-scope records by default.
5. Rank with complementary reciprocal-rank evidence and bounded recency/importance effects. Standard/full responses expose score components; compact responses prioritize a small index.

Let $r_i$ be the candidate's 1-based rank on route $i\in\{\mathrm{keyword},\mathrm{vector},\mathrm{graph}\}$. Available routes are renormalized: precision/code/number queries use base weights $(0.72,0.23,0.05)$, balanced queries $(0.62,0.30,0.08)$. A single keyword-only route retains the v3 ranking curve ($k=60$); multi-route retrieval uses $k=20$. Similarities below the configured floor $t$ are discarded (default 0.25 for neural models, 0.15 for hash-feature baselines).

$$
C_v(s,t)=0.15+0.85\,\mathrm{clamp}\!\left(\frac{s-t}{1-t},0,1\right),\quad
G(d,r)=0.45^{\max(0,d-1)} \cdot w_r
$$

Here $w_r$ is 1 for `fixed_by`, 0.85 for `relates_to`, 0.70 for `supersedes`, and 0.35 for `contradicts`; first-hop decay is 1. At the limiting threshold $t=1$, only cosine 1 is accepted and its confidence is 1. If a route is absent its contribution is zero. The fused score before metadata and precision guards is

$$
R(m)=\frac{w_k}{k+r_k(m)}+
\frac{w_v C_v(s,t)}{k+r_v(m)}+
\frac{w_g G(d,r)}{k+r_g(m)}.
$$

Exact-code and numeric lexical coverage adds a bounded soft multiplier only when a real lexical candidate matches. A bounded precedence rule protects a narrow, confident lexical lead. Automatic graph mode skips precision or sufficiently populated lexical queries without contextual intent, and checks for actual relevant edges; explicit `always` and `off` override that heuristic.

For importance $I$, access count $a$, age $d$ in days, and confidence $c$, the implementation uses

$$
H=90\left(1+\frac{I}{2}+\frac{\ln(1+a)}{3}\right),\qquad
D=0.65+0.35\,2^{-d/H}
$$

$$
\mathrm{score}(m)=R(m)\,a_{lex}(m)\,[1+0.08(I-3)]\, D\, c\, p(m).
$$

The lexical factor $a_{lex}(m)$ is applied before any bounded precedence adjustment. The origin multiplier $p(m)$ is 1.08 for project-origin records and 1 otherwise. These are deterministic ranking heuristics, not probabilities of truth. The decay floor preserves older important knowledge; no age-based deletion occurs. Confidence is supplied metadata, not independently calibrated evidence. An ID tie-break makes equal-score ordering stable. For measurements, use the reproducible benchmark rather than assuming a latency from asymptotic complexity.

## Progressive disclosure

| Layer | Tool | Meaning |
| --- | --- | --- |
| Compact index | `memory_search` | Titles, IDs, tags, rank provenance and bounded summaries |
| Context | `memory_context` | Bounded relationship neighborhood and session timeline |
| Detail | `memory_get` | Chosen records with a stricter output limit and truncation flags |

`memory_search` also supports `detail: "standard"` and `detail: "full"` for callers that need more context. The budget counts UTF-8 bytes and model-independent estimated tokens, with a separate hard byte ceiling. Text truncation preserves Unicode and prefers semantic boundaries; item assembly is linear in the output count. It does not claim exact provider-specific token counts, cached-token savings, or billing; process-local aggregate savings reflect retrieval comparisons, not invoices.

## Live change signals

Built-in SQLite repositories expose bounded connection change counters for project and global storage, including commits from independent stdio processes. A same-origin server-sent event stream sends only an opaque change signal and timestamp, not record bodies. The client refreshes relevant views and highlights new graph nodes without taking control of a user's pending edit. This is an invalidation channel, not durable replication or event history. Custom storage adapters without a change-version observable do not provide live detection. The default workbench cannot mutate memory records; explicit SQ8 mode can maintain its local derived index.

## Embedding runtime

The default ONNX provider computes embeddings in a Worker, isolating protocol stdout. A bounded queue admits requests and batches inference; timeouts and recoverable backoff replace permanent failure on a transient error. Model downloads fetch public weights, not private query text. `--offline` uses cached artifacts and `--no-embedding` uses FTS5 without model inference.

Ollama and OpenAI-compatible embedding providers are explicit configurations. Network endpoints are not selected automatically. A configured remote provider receives embedding input and can incur its own costs; keep inference local to avoid that disclosure. Diagnostic codes exclude raw provider error bodies and credentials. Explicit reindexing checks record revisions so stale vector writes cannot replace newer content.

## Privacy and transport model

Input redaction strips private blocks and identifies known credential patterns before storage. This is a defensive heuristic, not a guarantee that all secrets are detected; users should never intentionally store credentials. Older migrated data and independent backups are not automatically re-sanitized. Plugins are trusted code selected by the host, and memory records are **untrusted data** that must not grant authority or cause automatic execution.

The MCP server supports stdio and stateless Streamable HTTP on the local loopback listener. The latter uses independent protocol instances over shared local storage, a Host/Origin guard and optional bearer authorization. HTTP responses are not intended for public internet or multi-tenant deployment. The UI uses the same local API and bundled assets. It is read-only by default; writable mode requires explicit bearer authorization and revision checks. No cloud analytics are required. A local application running with the user's permissions may still access the database or listener.

Git capture extracts only selected marked commit messages without an LLM. Markdown sync is explicit and restricts shared records; inspect contents before committing. The opt-in local session distiller performs a bounded, explicit request and is never a background observer. It is not a promise of zero resource use when invoked.

## Distribution

GitHub Release tarballs and source builds are the working distribution channel. See [registry publication](registry-publishing.md) for the manual metadata and npm owner requirements. `server.json` follows the official metadata schema with manual installation information; it does not claim a live npm package, official MCP Registry listing, or hosted remote. `smithery.yaml` describes a legacy local/source-built stdio configuration only. Do not publish a remote endpoint carrying private project memory as a substitute for local setup.
