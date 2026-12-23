# Reproducible measurements

Measurements use synthetic fixtures, not private or production memory. Node v24.24.0, Linux cloud.

| Keyword workload | v0.1.0 | v2 storage |
|---|---:|---:|
| 10,000 synthetic insert time | 2428 ms | 2681 ms |
| 100 indexed module-identifier queries p50 | 4.737 ms | 0.108 ms |
| p95 | 6.941 ms | 0.254 ms |

The measured identifier workload improved p95 by about 96.3%. Hardware, data distribution and query shape affect results. The integrated service includes serialization, optional graph expansion and embedding; these database-only measurements are not an end-to-end latency promise.

Run:

```sh
npm run build
node scripts/benchmark.mjs 10000
```

Storage tests exercise a 10k-row fixture: tiered FTS, semantic route, batch hydration and touch in five SQL statements, without unconditional content scans. Graph expansion is a separate bounded query. sqlite-vec optional native exact cosine and JS fallback are both tested; no ANN or 100k latency guarantee.

In a real ONNX model smoke test, MiniLM produced 384-dimensional vectors in one batch; one related pair cosine 0.73055 against an unrelated pair 0.03264. A cached offline run also passed. This is not a semantic quality benchmark.

Context estimates use serialized data and conservative budget guards, not provider-specific tokenizer bills. Tests compare compact vs full on representative long synthetic records; savings vary with record length.

A second identifier run measured 2680ms insertion, p50 0.109ms and p95 0.170ms. The earlier 0.254ms value is retained as the first measured v2 run to avoid cherry-picking.

On a seeded 10,000 × 384-dimensional synthetic vector corpus, 30 queries, Top-20 exact native vs JS: native p50 15.126ms / p95 22.290ms; JS p50 37.413ms / p95 49.294ms. Ordered IDs and refined scores matched 30/30. The native route oversamples and exact-refines using JS; an ambiguous boundary falls back to full JS to preserve deterministic ranking. These are machine-specific exact search comparisons; no ANN claims.

Reproduce the native/JS comparison with `node scripts/vector-benchmark.mjs 10000` after the build. A second seeded run (seed 123456789) measured native p50/p95 15.271/20.554ms and JS 37.253/44.516ms; ordered Top-20 IDs and exact scores matched 30/30. When native support is absent, the script reports the native run as unavailable.

## v3 Coding Memory Eval — curated task suite

The [Coding Memory Eval dataset and methodology](../benchmarks/coding-memory-eval/README.md) contains 120 independent individually authored synthetic current engineering memories, eight historical records, 137 authored task queries, and 32 graph edges. It has explicit coverage of CJK, code identifiers, negation, changed numeric values, supersession, and multi-hop relationships. There are no real user records, repository transcripts, keys, or production data.

This run uses v3.0.0 schema 3 and the sqlite-vec native adapter on Node v24.24.0, Linux x64, AMD EPYC 9V74 (nine reported logical CPUs, 9,967 MiB OS-reported memory). Vectors are a deterministic 384-dimensional hashed text-feature baseline with a small disclosed synonym inventory: no learned model, ground-truth answer IDs, external network or API were involved. Metrics demonstrate routing and ranking trade-offs on this fixture, not neural semantic model quality.

| Route | Recall@5 | MRR@5 | Primary hit@5 | Forbidden old results |
|---|---:|---:|---:|---:|
| FTS-only | 0.8212 | 0.8436 | 0.9124 | 0/12 |
| Hybrid | 0.8017 | 0.7777 | 0.8978 | 0/12 |
| Hybrid + graph | 0.8066 | 0.7555 | 0.8978 | 0/12 |

Recall@5 is macro-averaged over annotated relevant records; MRR@5 is the macro-averaged reciprocal rank of the first relevant result. The primary hit is a separate measure when multiple records are relevant. All 137 questions participate in each route. The same data and service are used for all three retrieval variants; the ablation facade only disables graph expansion, and keyword-only also disables embeddings.

| Query slice (n) | FTS Recall@5 | Hybrid Recall@5 | Hybrid + graph Recall@5 |
|---|---:|---:|---:|
| intent (92) | 0.8315 | 0.8152 | 0.8152 |
| cjk (10) | 0.7500 | 0.7500 | 0.7500 |
| code (10) | 1.0000 | 1.0000 | 1.0000 |
| supersedes (8) | 1.0000 | 1.0000 | 1.0000 |
| graph (12) | 0.5000 | 0.4444 | 0.5000 |
| negation (2) | 0.7500 | 0.7500 | 0.7500 |
| digits (3) | 1.0000 | 0.8333 | 0.8333 |

FTS-only scored highest in overall Recall@5 and MRR@5 on this particular fixture. Graph expansion recovered some of the hybrid recall loss on the 12 graph-task questions, matching FTS-only graph-task recall rather than exceeding it. Hybrid + graph slightly improves overall recall over hybrid but lowers MRR. These results demonstrate a genuine trade-off, not universal superiority of vector/graph retrieval. The evaluator retains every miss in its JSON output, and none of the 12 questions with forbidden historical records retrieved those records in the first five results. The [complete synthetic run artifact, including misses and timing summary statistics](../benchmarks/coding-memory-eval/results-v3.0.0.json) is available for independent scrutiny.

### Disclosure and merge safety

| Detail | Estimated context tokens (sum) | Actual UTF-8 result-array bytes | Saving vs full |
|---|---:|---:|---:|
| compact | 63,937 | 254,910 | 68.23% |
| standard | 149,049 | 590,939 | 25.95% |
| full | 201,280 | 799,877 | 0.00% |

All 137/137 questions returned the same ordered memory IDs across compact, standard and full. These estimates cover result arrays, not entire MCP envelopes, prompts or provider bills; the UTF-8 byte counts are directly measured. Saving depends on content length and requested detail.

An adversarial ingestion challenge sends identical unit vectors for every pair. All 9 required-distinct pairs remained distinct (false merge 0/9); the exact duplicate positive control deduplicated 1/1. This exercises polarity and digit differences in English/Chinese, scope, namespace, category, provenance, and unrelated text under forced equal semantic similarity. It is regression evidence, not a claim of zero false merges on arbitrary real text.

### End-to-end scale measurements

Each scale is a fresh process with the same 128 curated rows plus deterministic generated, non-relevant distractors. Each route executes the same fixed subset of 30 authored questions **twice** (60 measured searches per route), after three unmeasured warm-ups. Insertion includes text-feature generation, storage and graph seeding. These timings use MemoryService.search with full result detail and touch disabled, not merely raw SQL. The SQLite database is in memory; no ONNX inference, remote request or disk durability load is reflected.

| Rows | Route | p50 ms | p95 ms | Recall@5 (30 tasks) | Repeated order matches |
|---:|---|---:|---:|---:|---:|
| 1,000 | FTS-only | 1.855 | 10.379 | 0.8278 | 30/30 |
| 1,000 | Hybrid | 4.555 | 7.658 | 0.7833 | 30/30 |
| 1,000 | Hybrid + graph | 7.723 | 11.316 | 0.7167 | 30/30 |
| 10,000 | FTS-only | 1.281 | 13.981 | 0.8278 | 30/30 |
| 10,000 | Hybrid | 23.401 | 61.605 | 0.7944 | 30/30 |
| 10,000 | Hybrid + graph | 51.519 | 112.588 | 0.7611 | 30/30 |
| 50,000 | FTS-only | 1.613 | 64.160 | 0.8278 | 30/30 |
| 50,000 | Hybrid | 135.461 | 443.108 | 0.8278 | 30/30 |
| 50,000 | Hybrid + graph | 243.451 | 536.167 | 0.7944 | 30/30 |

| Rows | Seeding incl. vectors/edges (ms) | Baseline RSS (MiB) | Seeded RSS (MiB) | Sampled peak RSS (MiB) |
|---:|---:|---:|---:|---:|
| 1,000 | 571.590 | 56.14 | 91.12 | 93.49 |
| 10,000 | 5,147.031 | 57.60 | 175.59 | 188.09 |
| 50,000 | 26,983.991 | 56.14 | 515.51 | 556.63 |

The larger generated corpora introduce lexical collisions and vector competitors. At 50,000 rows, the 64.160 ms FTS p95, 443.108 ms hybrid p95 and 536.167 ms hybrid+graph p95 show that end-to-end recall has genuine scale costs. These are observed machine-specific measurements; the routes execute sequentially and CPU contention/cache effects can affect tails. RSS is sampled whole-process memory after fixture seeding and completed searches, not an exact peak or model memory measurement. No unmeasured 100k speed claim or ANN guarantee is made.

### Reproduce

```sh
npm ci
npm run build
node scripts/eval.mjs --quality-only --strict
node scripts/eval.mjs --scale 1000,10000,50000 --queries 30 --strict
```

Optional actual neural-model quality run: cache the public default MiniLM model separately according to the model instructions, then use the offline-only evaluator command:

```sh
node scripts/eval.mjs --onnx --quality-only --strict
```

The v3 scale run above used only the deterministic vector baseline. The earlier independently observed real ONNX smoke test remains documented above; this particular v3 cloud workspace had no cached model, so no new model-quality scores are reported. The optional ONNX evaluation fails clearly if its local assets are unavailable rather than silently switching to the synthetic route or downloading models.

Run `npx vitest run benchmarks/coding-memory-eval/eval.test.mjs` for six corpus/metric/real-adapter evaluator regression tests. The strict evaluator exits nonzero if forbidden historical records appear or the merge-guard controls fail.

## v3.1.0 · calibrated retrieval and optional SQ8 (2026-12-23)

The [complete v3.1 run artifact](https://github.com/gitxuexue/memolite-mcp/blob/1f19ebceb5eef4d91e45dd2f38fb315c30ef735d/benchmarks/coding-memory-eval/results-v3.1.0-20261223.json) uses the unchanged v1 corpus, exact same 137 task labels and deterministic 384-dimensional feature vectors. It is an offline routing experiment, not an evaluation of neural embedding accuracy. The cloud environment reports Node v24.24.0, linux/x64, AMD EPYC 9V74 80-Core Processor. No remote provider was called. A [compact summary](../benchmarks/coding-memory-eval/results-v3.1.0-summary.json) retains the aggregate metrics and a SHA-256 of the full trace at the immutable commit link. The v3.0 artifact above is preserved; its graph ablation used unconditional expansion whereas v3.1 uses the production auto policy.

### Frozen quality and safety

| Vector strategy | Route | Recall@5 | MRR@5 | Primary hit@5 | Forbidden hits |
|---|---|---:|---:|---:|---:|
| Exact | FTS-only | 0.8212 | 0.8436 | 0.9124 | 0/12 |
| Exact | Hybrid | 0.8358 | 0.8269 | 0.9270 | 0/12 |
| Exact | Hybrid + graph (auto) | 0.8358 | 0.8269 | 0.9270 | 0/12 |
| SQ8 | FTS-only | 0.8212 | 0.8436 | 0.9124 | 0/12 |
| SQ8 | Hybrid | 0.8358 | 0.8269 | 0.9270 | 0/12 |
| SQ8 | Hybrid + graph (auto) | 0.8358 | 0.8269 | 0.9270 | 0/12 |

| Task slice | FTS recall / MRR | Hybrid recall / MRR | Auto-graph recall / MRR |
|---|---:|---:|---:|
| intent (92) | 0.8315 / 0.7670 | 0.8533 / 0.7476 | 0.8533 / 0.7476 |
| cjk (10) | 0.7500 / 1.0000 | 0.7500 / 1.0000 | 0.7500 / 1.0000 |
| code (10) | 1.0000 / 1.0000 | 1.0000 / 1.0000 | 1.0000 / 1.0000 |
| supersedes (8) | 1.0000 / 1.0000 | 1.0000 / 1.0000 | 1.0000 / 1.0000 |
| graph (12) | 0.5000 / 1.0000 | 0.5000 / 1.0000 | 0.5000 / 1.0000 |
| negation (2) | 0.7500 / 1.0000 | 0.7500 / 1.0000 | 0.7500 / 1.0000 |
| digits (3) | 1.0000 / 1.0000 | 1.0000 / 0.8333 | 1.0000 / 0.8333 |

Hybrid and auto-graph now exceed FTS-only Recall@5 by 1.46 percentage points and improve primary-target hit rate. Both still trail FTS-only MRR@5 by 1.67 points; ranking improvements do not demonstrate universal superiority. The digits slice recovers v3.0 hybrid recall from 0.8333 to 1.0000, while its hybrid MRR remains 0.8333. Graph-task recall is 0.5000 for all three routes; auto expansion does not improve it over hybrid on this fixture. These are observed results on frozen labels, not promises for new queries.

Production calibration filters vectors below the default 0.15 hash / 0.25 neural cosine floor before ranking; exact code/digit anchors favor the lexical route, weak cosine scores are attenuated, graph relations and depth are weighted, and narrow high-confidence lexical leads receive a bounded precedence adjustment. If all non-keyword candidates are absent, the lexical-only scoring is preserved. The `auto` graph policy skips expansion for strong lexical results without context intent (110/137 quality queries), expands 27/137; `off` never expands, `always` requests expansion whenever there are seeds. Threshold and graph mode may be overridden.

The forced-vector merger guard kept 9 required-distinct pairs separate (false merges 0/9); exact duplicate controls passed 1/1. Across 137 queries, 137 retained identical IDs and order at all disclosure levels. Compact saved 74.47% and standard saved 21.12% of estimated result-array tokens against full. These are estimates, not provider bills.

| Detail | Estimated tokens | Actual serialized bytes |
|---|---:|---:|
| compact | 62,000 | 247,213 |
| standard | 191,525 | 761,246 |
| full | 242,812 | 966,391 |

### Exact versus SQ8 at realistic fixture scales

Exact numbers below are retained from the completed initial strict combined run; the SQ8 column is a separate strict rerun after the native Int8 coarse-search optimization. The default exact search path was unchanged. Each strategy/scale uses a separate fresh process. The same fixed 30 queries run twice per route after three warm-ups. SQ8 prepares a complete sidecar before measuring queries, so warm-up costs are separately disclosed. Direct vector probes measure thresholded top-15 retrieval; end-to-end routes include ranking/hydration. The exact backend is reported by the actual adapter, not inferred from package installation.

| Rows | Strategy / actual backend | Route | p50 ms | p95 ms | Recall@5 |
|---:|---|---|---:|---:|---:|
| 1,000 | Exact / native-exact | FTS-only | 1.122 | 2.093 | 0.8278 |
| 1,000 | Exact / native-exact | Hybrid | 3.194 | 7.025 | 0.8278 |
| 1,000 | Exact / native-exact | Hybrid + graph (auto) | 3.314 | 6.698 | 0.8278 |
| 10,000 | Exact / native-exact | FTS-only | 1.282 | 13.004 | 0.8278 |
| 10,000 | Exact / native-exact | Hybrid | 25.045 | 40.411 | 0.8278 |
| 10,000 | Exact / native-exact | Hybrid + graph (auto) | 27.624 | 80.869 | 0.8278 |
| 50,000 | Exact / native-exact | FTS-only | 1.513 | 63.667 | 0.8278 |
| 50,000 | Exact / native-exact | Hybrid | 124.795 | 401.146 | 0.8278 |
| 50,000 | Exact / native-exact | Hybrid + graph (auto) | 135.475 | 424.269 | 0.8278 |
| 1,000 | SQ8 / sqlite-vec-int8 | FTS-only | 1.252 | 4.387 | 0.8278 |
| 1,000 | SQ8 / sqlite-vec-int8 | Hybrid | 5.015 | 7.842 | 0.8278 |
| 1,000 | SQ8 / sqlite-vec-int8 | Hybrid + graph (auto) | 5.823 | 11.751 | 0.8278 |
| 10,000 | SQ8 / sqlite-vec-int8 | FTS-only | 2.422 | 14.762 | 0.8278 |
| 10,000 | SQ8 / sqlite-vec-int8 | Hybrid | 38.765 | 59.399 | 0.8278 |
| 10,000 | SQ8 / sqlite-vec-int8 | Hybrid + graph (auto) | 46.242 | 86.280 | 0.8278 |
| 50,000 | SQ8 / sqlite-vec-int8 | FTS-only | 1.738 | 66.042 | 0.8278 |
| 50,000 | SQ8 / sqlite-vec-int8 | Hybrid | 200.817 | 295.986 | 0.8278 |
| 50,000 | SQ8 / sqlite-vec-int8 | Hybrid + graph (auto) | 185.487 | 359.053 | 0.8278 |

| Rows | Strategy | Direct vector p50 / p95 ms | RSS baseline / seeded / sampled peak (MiB) | Sidecar warm-up ms | Float32 / SQ8 code bytes | SQLite allocated bytes |
|---:|---|---:|---:|---:|---:|---:|
| 1,000 | Exact | 1.468 / 1.689 | 57.96 / 92.48 / 95.10 | — | 1,536,000 / 0 | 4,968,448 |
| 10,000 | Exact | 19.202 / 21.798 | 58.35 / 167.72 / 212.27 | — | 15,360,000 / 0 | 48,369,664 |
| 50,000 | Exact | 119.212 / 379.379 | 58.03 / 515.25 / 559.63 | — | 76,800,000 / 0 | 240,918,528 |
| 1,000 | SQ8 | 3.071 / 4.867 | 58.29 / 94.16 / 98.79 | 34.742 | 1,536,000 / 384,000 | 5,599,232 |
| 10,000 | SQ8 | 40.192 / 54.918 | 58.34 / 168.06 / 226.18 | 404.863 | 15,360,000 / 3,840,000 | 54,460,416 |
| 50,000 | SQ8 | 174.070 / 313.723 | 59.10 / 517.61 / 583.29 | 3132.457 | 76,800,000 / 19,200,000 | 271,360,000 |

| Rows | Direct vector identical order / probes; preservation | FTS identical order / queries | Hybrid identical order / queries; preservation | Auto-graph identical order / queries; preservation |
|---:|---:|---:|---:|---:|
| 128 | 137/137; 1.0000 | 137/137 | 137/137; 1.0000 | 137/137; 1.0000 |
| 1,000 | 30/30; 1.0000 | 30/30 | 30/30; 1.0000 | 30/30; 1.0000 |
| 10,000 | 30/30; 1.0000 | 30/30 | 30/30; 1.0000 | 30/30; 1.0000 |
| 50,000 | 30/30; 1.0000 | 30/30 | 30/30; 1.0000 | 30/30; 1.0000 |

The initial JS coarse implementation performed thresholded vector probes with p95 of 6.998 / 107.095 / 494.932 ms at 1k / 10k / 50k rows. The final native Int8 coarse implementation uses a bounded, transaction-safe readiness cache; its actual backend and cache counters are captured in the new artifact. It keeps a JS fallback when the native extension cannot serve Int8. These runs are independent machine-specific measurements, not a controlled microbenchmark or a performance guarantee. At 50k rows, SQ8 reduced the measured direct-vector p95 from 379.379 ms to 313.723 ms and hybrid p95 from 401.146 ms to 295.986 ms; its direct-vector p50 rose from 119.212 ms to 174.070 ms and sampled peak RSS rose from 559.63 MiB to 583.29 MiB. At 1k and 10k rows exact retrieval was faster on both measured direct-vector percentiles.

SQ8 code payload is one quarter of the Float32 vector payload, but SQ8 **retains** every authoritative Float32 vector and adds the sidecar. It therefore increases allocated database size in this fixture, not by claiming a fourfold database or whole-process RAM reduction. Reported RSS includes all Node/SQLite memory and reflects samples, not allocator-level peak. Approximate shortlist generation can change retrieval even though its shortlisted candidates are reranked with exact Float32 cosine. Backend and hardware differences can change timings; neither a speedup nor unchanged recall is guaranteed. SQ8 remains opt-in and exact remains the default.

```sh
npm ci
npm run build
node scripts/eval.mjs --scale 1000,10000,50000 --queries 30 --vector-mode both --strict
```

## Real cached ONNX quality baseline (v3.1.1 core, 2026-12-23)

The same frozen 137-query / 128-memory / 32-edge fixture was evaluated locally using two actual q8 ONNX models, separately cached from their pinned public revisions. Both return 384-dimensional mean-pooled, normalized vectors. No query, record or label was sent to a model service; inference used the offline worker. The runs used Node 24.24.0 on Linux x64 / AMD EPYC 9V74, with the unchanged v3.1.1 retrieval core. These are synthetic task results, not a general benchmark of embedding models.

| Model / route | Recall@5 | MRR@5 | Primary hit@5 | Forbidden hits |
|---|---:|---:|---:|---:|
| FTS-only (both runs) | 0.8212 | 0.8436 | 0.9124 | 0/12 |
| Deterministic-vector hybrid | 0.8358 | 0.8269 | 0.9270 | 0/12 |
| MiniLM hybrid / auto-graph | 0.8710 | 0.8809 | 0.9562 | 0/12 |
| Multilingual MiniLM hybrid / auto-graph | 0.8856 | 0.8545 | 0.9708 | 0/12 |

| Hybrid slice | Deterministic recall / MRR | MiniLM recall / MRR | Multilingual MiniLM recall / MRR |
|---|---:|---:|---:|
| intent (92) | 0.8533 / 0.7476 | 0.8967 / 0.8353 | 0.9185 / 0.7942 |
| CJK (10) | 0.7500 / 1.0000 | 0.7500 / 0.9333 | 0.8000 / 1.0000 |

Both strict runs exited successfully (no forbidden hits, merge-guard false merges 0/9 and exact duplicate control 1/1). The merge guard uses its separate forced-vector challenge; it is not model-specific evidence. Automatic graph expansion was attempted on 27/137 queries for both models, without a measurable quality improvement over hybrid on this fixture. The multilingual model improved CJK recall only to 0.8000, not 0.9000; the English-oriented MiniLM achieved higher overall MRR despite lower recall. Neither model replaces the current default or proves universal superiority.

Model files (q8):
- [Xenova/all-MiniLM-L6-v2, pinned revision](https://huggingface.co/Xenova/all-MiniLM-L6-v2/tree/751bff37182d3f1213fa05d7196b954e230abad9), 22,972,370-byte ONNX weights.
- [Xenova/paraphrase-multilingual-MiniLM-L12-v2, pinned revision](https://huggingface.co/Xenova/paraphrase-multilingual-MiniLM-L12-v2/tree/2c4055b12046f11709e9df2c122e59ffbdc2f900), 118,308,126-byte ONNX weights.

Cache the listed model's config, tokenizer and `onnx/model_quantized.onnx` separately (do not commit model files). Use `MEMOLITE_MODEL_CACHE` to select the cache root when needed. Run from the repository root:

```sh
npm run build
node scripts/eval.mjs --onnx --quality-only --strict
node scripts/eval.mjs --onnx --quality-only --strict --onnx-model Xenova/paraphrase-multilingual-MiniLM-L12-v2
```

[Neural summary and provenance](../benchmarks/coding-memory-eval/results-v3.1.1-onnx-summary.json), with per-model weight and full-trace SHA-256. Full traces are published as [v3.1.2 release assets](https://github.com/gitxuexue/memolite-mcp/releases/tag/v3.1.2). The evaluator never downloads models, rejects mixed ONNX/scale runs, and refuses a non-384-dimensional fixture vector.
