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
