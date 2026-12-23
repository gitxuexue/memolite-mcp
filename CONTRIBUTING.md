# Contributing

Thank you for improving MemoLite. Keep changes narrowly scoped and favor testable local behavior.

1. Use Node 22 or 24 and `npm ci`.
2. Run `npm run check`. Add tests for changed storage/search/stdio behavior.
3. Never use `console.log` in the MCP server. Protocol messages occupy stdout. Logs go to stderr.
4. Test keyword fallback without a model. A model download is not required for deterministic CI.
5. Do not commit SQLite memory files, credentials, model caches, generated archives, or personal reports.
6. Describe tradeoffs and test evidence. Do not claim benchmarks without a reproducible script and actual measurement.

Please use small PRs and keep the public interface backward compatible where possible.
