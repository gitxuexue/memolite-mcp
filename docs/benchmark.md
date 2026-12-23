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
