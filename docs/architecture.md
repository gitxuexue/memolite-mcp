# Architecture

MemoLite separates local memory policy from storage, embedding runtimes, protocol transports and optional agent integrations. It is a library and an MCP service, not an agent runtime: it does not initiate model-generation loops.

```mermaid
flowchart TB
  Agent[Agent / MCP client] --> Transport[MCP stdio or loopback HTTP]
  AgentFramework[AI SDK / LangGraph / Mastra] --> Tools[Optional typed tool adapters]
  Browser[Local workbench] --> API[Loopback JSON API]
  CLI[CLI / lifecycle / compile / sync] --> Core[MemoryService]
  Transport --> Core
  Tools --> Core
  API --> Core
  Core --> Privacy[Redaction / explicit lifecycle plugins]
  Core --> Rank[Bounded retrieval and disclosure]
  Core --> Storage[StoragePort]
  Core --> Embeddings[Embedder port]
  Storage --> SQLite[(Project SQLite / FTS5 / graph)]
  Storage --> Global[(Shared global SQLite)]
  Storage --> Vectors[sqlite-vec scalar cosine or JS heap]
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

Vectors remain portable Float32LE BLOBs with a model identity and dimension. If the optional sqlite-vec extension loads, the database computes exact cosine distance in native SQL. This is **not** an approximate-nearest-neighbor index or a claimed sublinear scan. If the extension is unavailable, JS uses an aligned zero-copy Float32 view when possible and a bounded worst-first binary heap, with $O(N\log K)$ time and $O(K)$ candidate storage. Neither fallback nor optional acceleration changes the persistent schema.

WAL supports concurrent readers and a single writer; it is not replication. A busy timeout bounds lock waits. Use the SQLite backup command rather than copying an active WAL database. Logical deletion is not forensic erasure; backups can retain deleted content. Database encryption is not built in.

## Federation and lifecycle

The storage port can combine an isolated project repository and a shared global repository. Explicit scope selects the destination for writes; reads merge bounded candidates, retain origin labels and prefer project facts mildly. Legacy global scope in a project file is not automatically promoted to the shared database. A real SQLite read-only global connection prevents writes; cross-store edges and transactions are rejected. Backup and export operate on an explicit scope.

Lifecycle capture runs synchronously without generation or embeddings. Session state records bounded hashed command identities and timestamps; failure followed by matching success creates a draft, while explicit remember prompts create active records. Drafts are invisible to ordinary recall until confirmation. Numeric and polarity contradictions produce proposed relationships only; confirmation and relationship writes are explicit. Soft deletion preserves revision history; restore and purge remain deliberate operations.

The context compiler filters active project facts, bounds reference text, and updates only `MEMOLITE:CONTEXT` markers. Explicitly authorized project-local Claude Code hooks are installed after preview; other agents can invoke the generic event contract.

## Hybrid recall

1. Normalize Unicode text and indexed code identifiers; segment words and add CJK n-grams. Build bounded, quoted FTS5 queries.
2. Query indexed high-precision terms first, then supplement with OR recall when needed. Literal prioritization is limited to retrieved candidates rather than an unconditional substring scan across all records.
3. Generate optional exact semantic candidates only for compatible model identities and dimensions. If no embedding is ready, keyword retrieval remains available.
4. Expand a bounded graph neighborhood, batch-hydrate candidates once, and filter expired, superseded, deleted and out-of-scope records by default.
5. Rank with complementary reciprocal-rank evidence and bounded recency/importance effects. Standard/full responses expose score components; compact responses prioritize a small index.

Let $r_i$ be the candidate's 1-based rank on route $i\in\{\mathrm{keyword},\mathrm{vector},\mathrm{graph}\}$. Unavailable routes have no weight, and active base weights $(0.5,0.4,0.1)$ are renormalized. Missing ranks contribute zero:

$$
R(m)=\sum_{i\,\mathrm{present}}\frac{w_i}{60+r_i(m)}
$$

For importance $I$, access count $a$, age $d$ in days, and confidence $c$, the implementation uses

$$
H=90\left(1+\frac{I}{2}+\frac{\ln(1+a)}{3}\right),\qquad
D=0.65+0.35\,2^{-d/H}
$$

$$
\mathrm{score}(m)=R(m)\,[1+0.08(I-3)]\, D\, c\, p(m).
$$

The origin multiplier $p(m)$ is 1.08 for project-origin records and 1 otherwise. These are deterministic ranking heuristics, not probabilities of truth. The decay floor preserves older important knowledge; no age-based deletion occurs. Confidence is supplied metadata, not independently calibrated evidence. An ID tie-break makes equal-score ordering stable. For measurements, use the reproducible benchmark rather than assuming a latency from asymptotic complexity.

## Progressive disclosure

| Layer | Tool | Meaning |
| --- | --- | --- |
| Compact index | `memory_search` | Titles, IDs, tags, rank provenance and bounded summaries |
| Context | `memory_context` | Bounded relationship neighborhood and session timeline |
| Detail | `memory_get` | Chosen records with a stricter output limit and truncation flags |

`memory_search` also supports `detail: "standard"` and `detail: "full"` for callers that need more context. The budget counts UTF-8 bytes and model-independent estimated tokens, with a separate hard byte ceiling. Text truncation preserves Unicode and prefers semantic boundaries; item assembly is linear in the output count. It does not claim exact provider-specific token counts, cached-token savings, or billing; process-local aggregate savings reflect retrieval comparisons, not invoices.

## Embedding runtime

The default ONNX provider computes embeddings in a Worker, isolating protocol stdout. A bounded queue admits requests and batches inference; timeouts and recoverable backoff replace permanent failure on a transient error. Model downloads fetch public weights, not private query text. `--offline` uses cached artifacts and `--no-embedding` uses FTS5 without model inference.

Ollama and OpenAI-compatible embedding providers are explicit configurations. Network endpoints are not selected automatically. A configured remote provider receives embedding input and can incur its own costs; keep inference local to avoid that disclosure. Diagnostic codes exclude raw provider error bodies and credentials. Explicit reindexing checks record revisions so stale vector writes cannot replace newer content.

## Privacy and transport model

Input redaction strips private blocks and identifies known credential patterns before storage. This is a defensive heuristic, not a guarantee that all secrets are detected; users should never intentionally store credentials. Older migrated data and independent backups are not automatically re-sanitized. Plugins are trusted code selected by the host, and memory records are **untrusted data** that must not grant authority or cause automatic execution.

The MCP server supports stdio and stateless Streamable HTTP on the local loopback listener. The latter uses independent protocol instances over shared local storage, a Host/Origin guard and optional bearer authorization. HTTP responses are not intended for public internet or multi-tenant deployment. The UI uses the same local API and bundled assets. It is read-only by default; writable mode requires explicit bearer authorization and revision checks. No cloud analytics are required. A local application running with the user's permissions may still access the database or listener.

Git capture extracts only selected marked commit messages without an LLM. Markdown sync is explicit and restricts shared records; inspect contents before committing. The opt-in local session distiller performs a bounded, explicit request and is never a background observer. It is not a promise of zero resource use when invoked.

## Distribution

GitHub Release tarballs and source builds are the working distribution channel. `server.json` follows the official metadata schema with manual installation information; it does not claim a live npm package, official MCP Registry listing, or hosted remote. `smithery.yaml` describes a legacy local/source-built stdio configuration only. Do not publish a remote endpoint carrying private project memory as a substitute for local setup.
