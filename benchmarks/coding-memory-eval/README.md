# Coding Memory Eval · v1

A fully synthetic, reproducible benchmark for the retrieval routes and memory safety controls of MemoLite. All engineering notes and questions were authored for this fixture; no production repository, personal prompt, session transcript, secret, or customer record was used.

## Dataset card

| Item | Count |
|---|---:|
| Current hand-authored engineering memories | 120 |
| Hand-authored historical/superseded memories | 8 |
| Authored task queries | 137 |
| Explicit graph edges | 32 |
| Adversarial merge-guard pairs | 10 |
| Optional generated distractor scales | 1,000 / 10,000 / 50,000 total rows |

Independent relevance labels are embedded in the data file, not passed to the model. Questions cover design intent, Chinese/Japanese/Korean text, dotted/symbolic code identifiers, historical policy supersession, 12 multi-hop graph tasks, explicit negation and digit changes. Each query has one primary target and one or more manually selected relevant records; 12 queries also list forbidden historical records. The modest fixture is not a statistically representative sample of all coding tasks.

The distractors are separately labeled generated notes about synthetic rendering, networking, data, build, test, stream, audit, scheduler, session, search, security and runtime modules. They increase common-token competition and vector scan cost but are never assigned as relevant ground truth. Performance on these records does not imply equivalent production workloads.

## Ablations

- **FTS-only:** actual SQLite adapter and service with embedding return disabled and graph candidate expansion disabled.
- **Hybrid:** same service, rows and rankings; lexical candidates plus 384-dimensional deterministic text-feature vectors, with graph expansion disabled.
- **Hybrid + graph (auto):** same underlying database and embedding provider, with real stored one/two-hop relations eligible for expansion. In v3.1 the service skips graph expansion for strong lexical matches without graph intent, or when no applicable edges exist; explicit `always` remains available in normal product searches. The archived v3.0 run used unconditional expansion.

In v3.1 the semantic route filters below a cosine floor (0.15 for deterministic hash features; 0.25 for neural providers by default), attenuates low-confidence vectors, and protects exact code/digit anchors. Graph contributions are attenuated by depth and relation type. The same frozen corpus and labels are used in both versions.

The deterministic feature baseline uses FNV-1a hashing of normalized text features (word/symbol terms, CJK character n-grams and a disclosed small synonym inventory), signed buckets, count weighting and unit normalization. It has no answer keys, query IDs, learned embeddings or hidden remote API. Its results diagnose routing and ranking behavior, **not neural embedding accuracy**. The optional cached ONNX mode uses the actual local model and reports that mode explicitly; it does not download assets or contact a remote service.

Rows receive deterministic UUIDs based on fixture keys and an equal fixed historical timestamp. Insertion bypasses semantic deduplication to measure retrieval against a stable corpus; actual service ingestion is instead exercised by the independent merge-guard challenge. Search runs with touch disabled and a large output budget so hydration and ranking are measured without mutating access counts or artificially truncating returned Top 5.

## Metrics

- **Recall@5**: fraction of all annotated relevant record IDs found in the first five results, macro-averaged across queries.
- **MRR@5**: reciprocal rank of the first relevant result (zero if not found), macro-averaged.
- **Primary hit@5:** proportion of queries returning their primary target among the first five.
- **Forbidden hits:** number of queries among those that explicitly label an obsolete record where one such ID appears in the first five. This is not a general contradiction classifier.
- **False merge rate:** number of required-distinct pairs incorrectly returning the same memory ID divided by required-distinct pairs, with an exact duplicate positive control. Every pair uses the same forced unit vector to pressure the safety guards; scopes, namespaces, categories, provenance, negation, digits and unrelated content are represented.
- **Context savings:** sum of service-reported estimated tokens and actual UTF-8 serialized result-array bytes when requesting compact, standard and full detail on identical queries. Matching output IDs/counts are reported. Estimates are not provider bills.
- **Timing and RSS:** nearest-rank p50/p95 in milliseconds after a three-query warm-up per route, using actual end-to-end MemoryService.search. Scale runs use the same fixed query subset twice in fresh Node subprocesses; process RSS is sampled at baseline, after insertion and after each completed query, not a high-frequency allocator trace. In-memory databases isolate from disk/network variability; this is not a guarantee of disk, multi-client or production latency.

No quality threshold promises are made from the scores. The optional strict mode fails on safety regressions (forbidden historical results or erroneous merge); report misses and ranking trade-offs without changing the corpus to improve results.

## Frozen v3.1 results

[Compact summary](results-v3.1.0-summary.json) · [Full per-query trace at the immutable v3.1.1 commit](https://github.com/gitxuexue/memolite-mcp/blob/1f19ebceb5eef4d91e45dd2f38fb315c30ef735d/benchmarks/coding-memory-eval/results-v3.1.0-20261223.json). The summary retains the aggregate quality, slice and latency metrics, scale comparisons and the SHA-256 of the trace. Reproducing the fixture locally does not modify the frozen results.

[Real ONNX summary](results-v3.1.1-onnx-summary.json) · [Model details and observed tradeoffs](../../docs/benchmark.md#real-cached-onnx-quality-baseline-v311-core-2026-12-23).

## Reproduce

From the repository root:

```sh
npm ci
npm run build
node scripts/eval.mjs --quality-only --strict
node scripts/eval.mjs --scale 1000,10000,50000 --queries 30 --strict
# Independent exact and opt-in SQ8 processes with fully prepared sidecar
node scripts/eval.mjs --scale 1000,10000,50000 --queries 30 --vector-mode both --strict
# Optional actual ONNX, only when the default public model is already cached
node scripts/eval.mjs --onnx --quality-only --strict
# Optional other cached 384-dimensional mean-pooling model
node scripts/eval.mjs --onnx --quality-only --strict --onnx-model Xenova/paraphrase-multilingual-MiniLM-L12-v2
```

Quality output includes per-query miss IDs for examination, route-level and slice-level metrics, context comparison and all merge outcomes. Scale output includes aggregate route metrics, sample counts, RSS, insertion time, backend identity, separate direct thresholded vector-search latency, and SQLite/Float32/sidecar bytes. Comparison reports the number of exactly identical ordered top-K lists and mean preservation of the exact candidates. SQ8 uses Int8 codes for approximate candidate generation and authoritative Float32 reranking; the sidecar adds storage, not a reduction of authoritative vector or total database bytes. SQ8 build/warm-up costs are measured separately. Redirect stdout to a local JSON file to compare runs; no fixture, model cache or benchmark result is uploaded anywhere.

Tests: `npx vitest run benchmarks/coding-memory-eval/eval.test.mjs`. See [project license](../../LICENSE).
