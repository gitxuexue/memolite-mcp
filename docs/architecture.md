# Architecture and design decisions

## Storage contract

SQLite is the durable source of truth. Schema 1 stores content, cryptographic content hashes, category, tags, scope, importance, Float32LE vectors and vector model identifiers. FTS5 external-content triggers track the indexed columns only; access-count changes do not rebuild the text index. Writes use parameterized SQL, schema constraints and transactions; a duplicate store has a unique constraint over scope/category/content hash. An optimistic revision token prevents stale updates across processes.

WAL provides concurrent reads and a single writer, not distributed replication. A busy timeout bounds locks. Never copy a live database without SQLite backup. The local DB path is explicit or derived from the current directory; fallback is namespaced by its canonical resolved path string. Revisions preserve merge/update history until deletion.

## Retrieval contract

1. Normalize NFKC, segment Unicode words, expand CJK bigrams/trigrams, quote bounded FTS terms. In addition, bounded literal substring matching supports symbols/punctuation.
2. Query BM25 and optional same-model/same-dimension vectors. Missing local model degrades to keyword only. Exact vector scan streams rows and retains a bounded candidate list.
3. Apply reciprocal rank fusion, then a mild importance multiplier and deterministic ID tie break. Expose route positions and cosine values; no fabricated relevance scores.
4. Optionally count retrievals. No age-based deletion; retrieval counts never imply factual truth.

## Semantic model

A Worker loads a feature-extraction pipeline. The process negates stdout noise by capturing worker streams; a warm-up timeout and inference timeout ensure a missing model cannot hang the server. Text stays in the worker in the same host. Public model weights may be fetched; use offline mode with previously cached artifacts or keyword-only mode. A backfill reflects the model ID and checks record revisions to prevent stale embedding writes.

## Threat model

MCP clients can invoke tools with the authority of the process. This is a stdio local tool, not a multi-tenant server. There is no HTTP listener. Retrieved text is untrusted reference content; clients must not execute instructions in stored content. User-authorized deletions are permanent at logical data level, not forensic erasure. OS filesystem permissions and disk encryption remain the user's responsibility.
