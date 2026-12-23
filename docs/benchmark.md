# Measurements, not marketing claims

Measured in the initial Linux cloud run (Node v24.24.0, 10,000 synthetic in-memory SQLite records): insert 2,428 ms, keyword p50 4.737 ms, p95 6.941 ms across 100 queries. Recorded with the exact-literal retrieval implementation; results are machine-specific.

See `scripts/benchmark.mjs` for a reproducible synthetic keyword benchmark. It runs against a temporary SQLite memory store, not a production knowledge base. Report node version, OS, record count and p50/p95. Do not extrapolate to vector scanning or other hardware.

Semantic quality and latency depend on the model and language. The default model was verified in a local Node worker: 384-dimensional vectors, related example cosine 0.4112 vs unrelated 0.0213 (Transformers.js 4.3.2, cached MiniLM, one example). This is a smoke test, not a measured retrieval benchmark or a guarantee of accuracy.

To run:

```sh
npm run build
node scripts/benchmark.mjs 10000
```
