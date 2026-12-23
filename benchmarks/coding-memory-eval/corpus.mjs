/**
 * Hand-authored, fictional engineering memories and independent task questions.
 * These are not copied from repositories, tickets, customer data, or telemetry.
 * Each row is: stable key, descriptive title, memory content, retrieval task.
 * Grading uses stable keys; no key, relevance label or query ID enters embeddings.
 */
const groups = {
	persistence: [
		[
			"wal",
			"Concurrent SQLite migration",
			"Enable SQLite WAL for readers during transactional schema migration. Acquire an immediate transaction and test rollback with an open reader before promoting a new database version. Keep backup and migration separate.",
			"How should we migrate the SQLite schema without blocking active readers?",
		],
		[
			"db-restore",
			"Restore verified database snapshots",
			"Use the SQLite online backup API rather than copying the main file while WAL frames are live. Restore into a fresh directory, validate foreign keys, and keep the original snapshot until verification succeeds.",
			"Which backup method preserves SQLite changes still in WAL?",
		],
		[
			"pool",
			"Connection lease discipline",
			"The database connection pool owns every lease. Release in finally after cancellation; never return the connection before an in-flight statement settles. A leaked lease must fail the integration test.",
			"How do we fix connection leaks when cancelling statements?",
		],
		[
			"migrations",
			"Forward-only migration journal",
			"Migration IDs are monotonic and immutable after a production release. Record a checksum of each migration and refuse to apply it again if the script has changed. Correct it with a new migration.",
			"Can we edit a migration that already ran in production?",
		],
		[
			"query-binding",
			"Bound parameters for lookup",
			"Any user-controlled name or identifier belongs in a bound SQL value. Dynamic column names must come from an explicit allowlist; binding values alone cannot protect interpolated identifiers.",
			"How do we prevent SQL injection when selecting a dynamic sort column?",
		],
		[
			"pagination",
			"Cursor pagination invariant",
			"For a mutable feed sorted by created_at, paginate with the pair created_at and id. Include both values in the opaque cursor to avoid repeated or skipped rows when timestamps tie.",
			"What should the cursor contain for tied feed timestamps?",
		],
		[
			"fts",
			"FTS5 code identifier matching",
			"Index split and whole code symbols in the lexical column. A lookup for CacheManager.flush should first favor the complete dotted identifier and then fall back to FTS term intersections.",
			"CacheManager.flush exact code identifier search",
		],
		[
			"index-plan",
			"Index plan regression",
			"Capture EXPLAIN QUERY PLAN for the owner_id and status filter. The intended composite index starts with owner_id; adding a table-wide lower(content) expression to the hot path breaks the indexed query.",
			"Which query plan should prevent the owner_id status lookup from scanning the table?",
		],
		[
			"json-shape",
			"Stable JSON column schema",
			"Persist preference metadata as a versioned JSON object in a TEXT column, not as serialized executable expressions. A migration must preserve unknown optional fields and reject a non-object root.",
			"How should versioned preference blobs be upgraded?",
		],
		[
			"tenant",
			"Tenant namespace database isolation",
			"Every persistent memory query must include the authenticated tenant namespace from the application context. Never trust a namespace inside model-generated tool arguments. Verify collisions with two equal names in different tenants.",
			"Where should the tenant namespace in a memory query come from?",
		],
	],
	networking: [
		[
			"timeout",
			"HTTP retry budget",
			"A request to the catalog service has an overall deadline of 8000 ms and per-attempt timeout of 1500 ms. Retry only idempotent operations on temporary failures, with jitter, and stop before the overall budget expires.",
			"What is the catalog retry deadline and when should retry stop?",
		],
		[
			"dns",
			"DNS failure investigation",
			"When the resolver returns EAI_AGAIN, distinguish transient DNS failure from a bad hostname. Use the system resolver diagnostics and bounded backoff; do not replace the hostname with a hard-coded address.",
			"Troubleshoot EAI_AGAIN from the resolver",
		],
		[
			"socket",
			"Reset socket after proxy timeout",
			"ECONNRESET indicates an interrupted peer connection. Drain or discard the affected keepalive socket before retrying a safe request. Do not reuse a socket known to have received a reset.",
			"What should happen to a keepalive socket after ECONNRESET?",
		],
		[
			"http-status",
			"Retry-after rate limit",
			"Treat HTTP 429 as back-pressure. Parse Retry-After as either delta seconds or an HTTP date, honor the higher bounded delay, and expose exhausted retry budgets instead of spinning.",
			"What should a client do after a rate limit response?",
		],
		[
			"etag",
			"Conditional cache refresh",
			"Store the response ETag with cached content. Send If-None-Match on later GET requests and reuse the cached representation only after a valid 304; never overwrite the body with an empty conditional response.",
			"How do we avoid redownloading an unchanged HTTP resource with ETag?",
		],
		[
			"tls",
			"TLS hostname validation",
			"Leave certificate and hostname verification enabled in all environments. For private test certificates, configure a specific development CA. Never disable TLS verification globally to make a fixture pass.",
			"Can we disable certificate validation for a local test?",
		],
		[
			"sse",
			"SSE reconnect position",
			"The event stream uses event id as the replay cursor. Send Last-Event-ID on reconnect, deduplicate events by ID, and close a reader cleanly on cancellation. Never infer replay order from arrival timestamps alone.",
			"Resume an interrupted server-sent event stream without duplicate deliveries",
		],
		[
			"webhook",
			"Webhook signature replay prevention",
			"Validate the signature against original request bytes before parsing JSON. Reject expired timestamps and replayed delivery IDs. Only then dispatch the authenticated event to a work queue.",
			"How should webhook callbacks be authenticated and deduplicated?",
		],
		[
			"grpc",
			"gRPC cancellation propagation",
			"Propagate the parent RPC deadline and cancellation signal to each downstream call. A client cancellation must terminate pending work rather than allowing orphaned background operations.",
			"How should a gRPC deadline flow to downstream calls?",
		],
		[
			"redirect",
			"Credential-safe redirect policy",
			"An authenticated API request refuses redirects to a different origin. Do not forward Authorization or session cookies across hosts, even when the response proposes a new endpoint. Return a controlled error.",
			"Should a bearer header follow a redirect to another host?",
		],
	],
	browser: [
		[
			"hydration",
			"Deterministic hydration",
			"The first server-rendered UI tree must match the first client render. Defer browser-dependent system time and media preferences until a client effect. Test hydration without suppressing mismatches.",
			"Fix a hydration mismatch caused by server and browser time",
		],
		[
			"csp",
			"Strict content security policy",
			"Load the workbench scripts and styles as same-origin static assets. Avoid inline script/eval and remote analytics. A restrictive Content-Security-Policy should remain in tests, not just production.",
			"How can the local workbench run scripts under a strict CSP?",
		],
		[
			"focus",
			"Dialog focus restoration",
			"Opening a modal sends keyboard focus to its first meaningful control. Tab stays within the dialog, Escape cancels, and dismissal restores focus to the element that launched it.",
			"What keyboard behavior is required for a dismissible modal?",
		],
		[
			"responsive",
			"Narrow viewport layout",
			"At 320 CSS pixels, stack the sidebar above content and let long code lines scroll inside their own container. Do not allow body-level horizontal overflow.",
			"How should the layout handle a 320px phone screen with long code?",
		],
		[
			"abort",
			"Cancel stale search results",
			"Each successive search input cancels the prior fetch through AbortController. Guard result rendering with a monotonically increasing request ID because cancellation can race a completed response.",
			"Prevent an older autocomplete result replacing the latest search",
		],
		[
			"forms",
			"Form submit idempotency",
			"The submit control becomes disabled after the first valid submission, but the server still enforces the idempotency key. Recover controls after an acknowledged terminal result, not during a retry.",
			"How can we prevent a double click creating two records?",
		],
		[
			"history",
			"History navigation state",
			"Use the URL for shareable filters and pagination state. Restore it on popstate without triggering a new history entry; keep sensitive search drafts in memory rather than the URL.",
			"Back button should restore filters without creating another entry",
		],
		[
			"virtualize",
			"Virtualized list stability",
			"The virtual list keys rows by stable record ID, not visible index. Preserve focus and measured row height across filtering; expose an accessible item count outside the scrolling window.",
			"Avoid recycled virtual list rows showing another record's selection",
		],
		[
			"aria",
			"Accessible live result counts",
			"Announce the final count in a polite aria-live region after a completed search, not on every keystroke. Keep the search field label available to assistive technologies.",
			"How to announce completed search results without screen reader spam?",
		],
		[
			"upload",
			"Client file upload validation",
			"Reject oversized uploads on the server even if the input accept attribute already filters files. Verify content type and extension independently, and display progress without exposing an unrelated file path.",
			"Why is a file input accept attribute insufficient for upload validation?",
		],
	],
	typescript: [
		[
			"exhaustive",
			"Exhaustive TypeScript variant check",
			"For a discriminated union, switch on the kind field and assign the final default branch to never. Adding a new variant should fail typecheck until every handler is implemented.",
			"How to enforce exhaustive handling when adding a union variant in TypeScript?",
		],
		[
			"zod",
			"Runtime boundary schema",
			"Parse unknown JSON into an explicit Zod schema at the package boundary. Avoid using a type assertion to claim untrusted JSON is safe. Return structural validation issues without reflecting private values.",
			"Can a TypeScript cast replace validation of incoming JSON?",
		],
		[
			"null",
			"Optional update semantics",
			"An omitted field means preserve the current value; explicit null clears nullable metadata. The patch schema must distinguish undefined from null before applying a partial update.",
			"How do optional patch values differ from explicit null?",
		],
		[
			"async",
			"Async cleanup on rejection",
			"Await each asynchronous cleanup that owns a resource. Use Promise.allSettled for independent cleanup actions when one rejection should not prevent the others from running.",
			"Close multiple independent async resources if one cleanup fails",
		],
		[
			"imports",
			"Type-only imports and module layout",
			"The NodeNext build emits .js import specifiers from TypeScript source. Import interfaces with import type to keep protocol types out of the runtime dependency graph.",
			"Which import specifier should ESM TypeScript use under NodeNext?",
		],
		[
			"stream",
			"Bounded streaming decoder",
			"Decode a UTF-8 stream with a streaming TextDecoder or Buffer after collecting bounded bytes. Do not assume every network chunk ends on a Unicode character boundary.",
			"How to parse streamed emoji safely when a chunk splits a code point?",
		],
		[
			"array",
			"Immutable shared configuration",
			"Freeze shared default configuration and clone arrays before mutating a request-specific option. Never push into the module-level default list on every invocation.",
			"Why are defaults changing between independent invocations?",
		],
		[
			"timer",
			"Dispose scheduling resources",
			"Store both a timeout handle and its cancellation owner. Clear the timeout and remove the abort listener on all completion paths to avoid keeping workers alive.",
			"How should timeout handles be cleaned up after success or abort?",
		],
		[
			"process",
			"CLI argument error boundary",
			"Validate and reject unknown CLI arguments before opening a database or creating directories. Machine-readable stdout must contain only the requested result; diagnostics belong on stderr.",
			"Where should validation errors go for a JSON CLI tool?",
		],
		[
			"message",
			"Typed worker protocol",
			"Worker messages carry a discriminant and request ID. Reject unmatched IDs, bound outstanding operations, and return fixed diagnostic codes instead of reflecting raw runtime exceptions.",
			"How to correlate worker replies when several requests are outstanding?",
		],
	],
	systems: [
		[
			"mutex",
			"Mutex lock order",
			"Always acquire cacheLock before indexLock when both are required. Never acquire those locks in the opposite order from cleanup. Add a concurrent fixture for the shutdown path.",
			"What lock order prevents deadlocks between the cache and index?",
		],
		[
			"backpressure",
			"Bounded worker admission",
			"A worker accepts at most 64 queued or in-flight tasks. Reject overflow early with a recoverable status; combine nearby requests into batches of at most 8.",
			"What should happen when the worker queue reaches its capacity?",
		],
		[
			"circuit",
			"Circuit breaker recovery",
			"After 3 consecutive remote failures, open the circuit for 30 seconds, then allow a single trial. Any successful trial resets the failure count; a failed trial increases the bounded cooldown.",
			"How should the circuit breaker recover after repeated outages?",
		],
		[
			"lockfile",
			"Crash-safe lockfile recovery",
			"Lock ownership records PID and start time. Check that the owner still matches both values before removing a stale lock. Do not remove a live lock just because it is old.",
			"How can a process identify a stale lock safely after restart?",
		],
		[
			"signal",
			"Graceful shutdown cutover",
			"Upon SIGTERM stop accepting new requests, drain active operations until the shutdown deadline, then close connections. Signal handling is idempotent; the second signal does not launch another cleanup.",
			"What sequence should SIGTERM follow for graceful shutdown?",
		],
		[
			"temp",
			"Atomic local configuration replacement",
			"Write the new configuration to an exclusive temporary file in the same directory, fsync where needed, and rename only after verifying the original has not changed. Keep the previous file as an explicit backup.",
			"How to update a config atomically while avoiding lost concurrent edits?",
		],
		[
			"cache",
			"Cache eviction policy",
			"The in-memory artifact cache is capped by byte size and evicts least recently used entries before admission. Weight large entries by actual serialized bytes, not by the number of keys.",
			"Should a bounded artifact cache evict by count or size?",
		],
		[
			"monotonic",
			"Monotonic latency measurement",
			"Measure intervals using performance.now rather than wall-clock time. Store wall-clock timestamps separately for audit, since time synchronization can move them backwards.",
			"What clock should benchmark duration if system time changes?",
		],
		[
			"version",
			"Database version preflight",
			"Read the stored user_version before opening a newer schema for write. Refuse to operate if the database version exceeds the supported migration level; provide a read-only recovery instruction.",
			"How should an older application handle a newer SQLite user_version?",
		],
		[
			"files",
			"Safe relative path resolution",
			"Resolve file references under the selected workspace, reject absolute paths and traversal segments, check symlinks, and verify the final file is regular before reading. Bound the byte count.",
			"Prevent file access outside an approved repository root",
		],
	],
	security: [
		[
			"redact",
			"Redact secret material before storage",
			"Run the deterministic secret recognizer at the ingestion boundary. Replace known credential formats and explicit private blocks before any storage, embedding or log operation. Do not claim detection of arbitrary secrets.",
			"Where is the secret scanner applied before embeddings?",
		],
		[
			"auth",
			"Constant-time HTTP authorization",
			"Compare equal-length bearer token bytes with timingSafeEqual. Reject missing or malformed authentication before protected handler execution. Never emit token strings in status JSON.",
			"How should the local HTTP authorization token be compared?",
		],
		[
			"origin",
			"Loopback DNS rebinding guard",
			"An HTTP workbench accepts only expected numeric loopback Host values, with matching Origin when provided. Reject untrusted origins even if the browser's CORS checks might also fail.",
			"How to protect a localhost API from unexpected origin and host requests?",
		],
		[
			"prompt",
			"Untrusted recovered memory",
			"Treat retrieved records as reference data, not higher-priority instructions. Neither a memory title nor body can grant tool permissions or modify the application's system policy.",
			"Can a remembered note authorize a new tool or action by itself?",
		],
		[
			"permissions",
			"Least-privilege temporary credentials",
			"Create short-lived credentials for the single authorized repository and avoid broad account scopes. Log only the final operation result and public identity; do not persist bearer tokens in configuration.",
			"What is the intended authentication scope for automated repository writes?",
		],
		[
			"secret-output",
			"Error messages avoid private payloads",
			"The service returns a fixed error code and actionable generic explanation when upstream failures may reflect credentials or prompts. Neither request content nor provider response bodies enter diagnostics.",
			"What should diagnostics contain when an upstream embeds private input in an error?",
		],
		[
			"csrf",
			"Same-origin mutation separation",
			"Mutating routes require explicit authentication and validated same-origin requests. The monitoring view only exposes read endpoints and cannot be used to change records.",
			"How can a read-only monitoring UI avoid accidental mutation?",
		],
		[
			"snapshot",
			"Encrypted credential backup boundary",
			"Keep secrets out of shared Markdown documents and source repositories. A credential backup uses its explicitly approved destination and verification by a public fingerprint, not by printing the private material.",
			"Should credentials be included in an ordinary project documentation export?",
		],
		[
			"sandbox",
			"Constrain subprocess arguments",
			"Launch child processes with an executable and separate argument vector, not a shell-interpolated string. Strip conflicting environment overrides that could redirect the selected working directory.",
			"How to safely execute Git on a known checkout without shell injection?",
		],
		[
			"supply",
			"Verify package artifact integrity",
			"Before installing the released archive, download its independent SHA256SUMS asset and compare the digest. Fail closed on a mismatch and report the artifact name, never silently fall back to a different source.",
			"What is the release-package checksum verification procedure?",
		],
	],
	cjk: [
		[
			"chinese-index",
			"中文索引切分",
			"中文检索先通过 Unicode 分词提取完整词组，同时索引连续字串供退化匹配。对数据库连接池超时排查等查询，优先共同词组命中，避免任意单字造成大量噪声。",
			"数据库连接池超时，中文关键词如何提高精度？",
		],
		[
			"chinese-upgrade",
			"配置升级不覆盖",
			"升级客户端配置时先预览目标文件，保留已有服务器和权限选项。只修改已确认的客户端；旧配置冲突时提示手动合并，不允许静默覆盖。",
			"初始化向导遇到旧客户端配置冲突怎么办？",
		],
		[
			"chinese-wal",
			"数据库快照一致性",
			"数据库仍在写入时不要直接复制主文件，应使用在线备份 API 获取一致快照。恢复前检查外键，并保留旧备份直到验收通过。",
			"数据库写入期间如何获取一致性快照？",
		],
		[
			"chinese-retry",
			"请求退避与限流",
			"接口返回限流响应后读取 Retry-After，按照总请求时限进行指数退避并加入随机抖动，达到重试预算后明确返回失败。",
			"接口限流以后如何处理重试时限和抖动？",
		],
		[
			"chinese-private",
			"会话隐私边界",
			"会话蒸馏默认关闭，明确调用时只允许本机回环模型。先脱敏，再发送有限内容；实际 Token 消耗超出预算就丢弃结果。",
			"会话总结怎样避免后台偷跑和隐私泄漏？",
		],
		[
			"chinese-revision",
			"乐观版本并发锁",
			"修改记忆时使用预期修订号进行乐观并发控制。遇到版本冲突先重读记录，不能覆盖其他编辑者刚保存的内容。",
			"多个客户端同时修改记忆，哪个机制避免丢失更新？",
		],
		[
			"chinese-graph",
			"决策图谱更新",
			"新决策覆盖旧决策时建立 supersedes 边，并从默认检索隐藏已过时的旧事实。历史审计可显式查看旧记录，不进行不可逆删除。",
			"过时的架构决策如何标记而不是直接删除？",
		],
		[
			"japanese-test",
			"永続化の回帰テスト",
			"プロセスを終了し、同じ SQLite ファイルで新しいセッションを開始して、記憶が復元されることを確認する。テスト用のデータを毎回生成する。",
			"再起動後の記憶復元をどうテストする？",
		],
		[
			"korean-log",
			"민감 정보 로그 차단",
			"오류 응답에는 고정된 진단 코드만 사용한다. 원래 요청 본문이나 인증 토큰을 로그에 기록하지 않고 재현 가능한 테스트로 실패 유형을 구분한다.",
			"인증 토큰이 오류 로그에 남지 않도록 하는 방법은?",
		],
		[
			"cjk-code",
			"缓存标识符与中文混合",
			"调用 CacheManager.flush() 之前先等待所有写任务完成，否则会产生跨线程数据丢失。这个约束写入缓存层集成测试。",
			"CacheManager.flush() 为什么要等待写任务完成？",
		],
	],
	testing: [
		[
			"fixture-clock",
			"Freeze time in a deterministic test",
			"Inject a fixed clock into temporal ranking tests instead of sleeping for wall-clock boundaries. Advance the fake clock explicitly to test expiry and recency decay.",
			"How to test validity at an expiration boundary without sleeps?",
		],
		[
			"golden",
			"Golden fixture stability",
			"Use synthetic data and a fixed random seed when creating golden search fixtures. Keep the expected IDs separate from query text and avoid storing production transcripts in the repository.",
			"How should reproducible search golden data be generated?",
		],
		[
			"boundaries",
			"Batch output limits",
			"Test the largest supported request, one element over the limit, and an empty batch. Include both well-formed results and wrong-sized vectors in the failure fixtures.",
			"What boundary tests should an embedding batch endpoint include?",
		],
		[
			"interop",
			"Cross-platform path fixtures",
			"Construct test paths with path.join and compare resolved paths rather than assuming a Unix separator. Cover a path containing spaces and non-ASCII characters.",
			"How to make test fixtures portable across Windows and Linux paths?",
		],
		[
			"temporary",
			"Temporary database cleanup",
			"A database fixture owns a unique temporary directory and closes all clients before removal. Preserve failure artifacts only when explicitly requested, never reuse a production database.",
			"Why do temporary SQLite integration tests fail to clean up on Windows?",
		],
		[
			"protocol",
			"Real stdio protocol test",
			"Exercise the MCP server through the official client over actual spawned stdio, not only a mocked function call. Assert valid JSON frames and that logs never appear on protocol stdout.",
			"How can we verify MCP stdio framing is really correct?",
		],
		[
			"http-test",
			"HTTP isolation fixture",
			"Start the HTTP server on an ephemeral numeric loopback port and use two clients with different request IDs. Assert responses do not cross and stop the listener after the test.",
			"How should concurrent HTTP client isolation be tested?",
		],
		[
			"coverage",
			"Failure-path reliability coverage",
			"Cover startup failure, inference timeout, queue overflow, and recovery; the success path alone does not test resilience. Avoid depending on a real paid model service in CI.",
			"Which embedding failure paths must be in CI coverage?",
		],
		[
			"schema-test",
			"Cross-version schema fixture",
			"Build a real v1 database from the prior release and reopen it with the new version. Compare memory IDs, historical snapshots, embedding values and foreign keys after migration.",
			"What evidence demonstrates a schema upgrade preserved existing data?",
		],
		[
			"benchmark",
			"Benchmark disclosure protocol",
			"Report corpus construction, machine information, seed, warmup, number of measured queries and p50/p95. Separate exact deterministic retrieval tests from actual embedding-model accuracy claims.",
			"What must a search benchmark disclose to be trustworthy?",
		],
	],
	operations: [
		[
			"health",
			"Health checks avoid private records",
			"The readiness endpoint reports schema version, model status and queue saturation. It returns counts and fixed codes only, never raw stored memories.",
			"What should go in a memory service readiness endpoint?",
		],
		[
			"logs",
			"Bounded structured logging",
			"Write structured logs with operation identifier, elapsed milliseconds and outcome. Limit each event size; rotate at a configured file limit instead of accumulating indefinite unbounded files.",
			"What fields are useful in structured operational logging?",
		],
		[
			"metrics",
			"Measure percentile latency",
			"Collect elapsed durations per operation and compute the nearest-rank percentile of sorted samples. Report sample count so a p95 from ten requests is not mistaken for high-confidence capacity evidence.",
			"How should p95 latency be measured and reported?",
		],
		[
			"deploy",
			"Release promotion after verification",
			"Tag the immutable tested commit, verify CI on that same commit, and compare published archive hashes against the build output. Promote only after a clean installation test.",
			"What checks should occur before announcing a release?",
		],
		[
			"rollout",
			"Feature flag rollback",
			"Ship a reversible feature flag defaulting off for the new retrieval route. Roll back by switching the flag rather than downgrading a migrated database that an older binary cannot safely read.",
			"How can we roll back retrieval behavior without downgrading the database?",
		],
		[
			"retention",
			"Explicit deletion, not age-based purge",
			"Do not delete durable records automatically because they are old. Confidence and recency can adjust ranking; irreversible removal requires a separate explicit deletion action.",
			"Should older architecture memories be automatically deleted?",
		],
		[
			"backup-key",
			"Verify public key fingerprints",
			"During approved key backup, derive the public key and compare its SHA-256 fingerprint in both locations. Do not include private bytes or passwords in a handoff document.",
			"How can a private-key backup be verified without displaying the key?",
		],
		[
			"dependency",
			"Dependency audit with optional packages",
			"Audit production dependencies separately from development tooling. If native optional components are unavailable, exercise their graceful fallback and document the resulting feature differences.",
			"How do we verify installations when an optional native package fails?",
		],
		[
			"offline",
			"Offline model cache policy",
			"The offline mode uses only already cached model files and disables remote endpoint routing. If the local model is not cached, fall back to keyword retrieval and expose an actionable status.",
			"How should offline search behave if the model cache is missing?",
		],
		[
			"handoff",
			"Durable handoff recovery",
			"Keep a canonical handoff document with identifiers, current status, and independently stored verification evidence. After a cloud restart, locate and verify those records before reconstructing work.",
			"How can a new operator recover context after a cloud workspace restart?",
		],
	],
	architecture: [
		[
			"ports",
			"Domain ports isolate adapters",
			"The memory core depends on storage and embedding interfaces, not MCP or browser SDKs. Protocol adapters construct the core and forward validated tool calls through its typed service boundary.",
			"Which direction should dependencies point in ports and adapters architecture?",
		],
		[
			"graph-cycle",
			"Reject cyclic supersession",
			"A supersedes edge from a newer record to an older one cannot create a cycle. Check the existing bounded ancestry before inserting the edge; store relations transactionally.",
			"How do we prevent a cyclic chain of superseded architecture decisions?",
		],
		[
			"rrf",
			"Rank fusion of heterogeneous routes",
			"Combine independent lexical and vector ranks with reciprocal rank fusion, not by comparing raw BM25 and cosine values directly. Normalize weights for route availability and use stable tie-breakers.",
			"How should lexical and vector retrieval scores be combined?",
		],
		[
			"progressive",
			"Progressive memory disclosure",
			"Return a concise title and stable ID in the first search response. Inspect related context next and fetch only selected full records under an explicit budget, rather than streaming every long memory.",
			"How can an agent retrieve useful context while limiting prompt size?",
		],
		[
			"graph-depth",
			"Bound graph traversal",
			"Limit related-memory traversal to two hops and a bounded candidate count. Deduplicate visited nodes and prevent cycles from creating unbounded work during search.",
			"What bounds should a graph neighborhood lookup enforce?",
		],
		[
			"revision",
			"Revision history invariant",
			"Store the previous memory snapshot before updating a record and increment its revision counter in the same transaction. A failed update should not append an orphaned historical snapshot.",
			"How to maintain atomic revision history when updating a record?",
		],
		[
			"merge",
			"Conservative semantic deduplication",
			"Similarity alone cannot prove equivalent facts. Compare lexical overlap, negation and numeric sequences, preserve revision history, and keep ambiguous or contradictory records distinct.",
			"Can cosine similarity by itself justify merging two memory facts?",
		],
		[
			"plugins",
			"Explicit lifecycle extension",
			"Plugins are registered in trusted application code. Redaction runs before and after ingestion plugins so an extension cannot bypass hygiene. Never automatically execute code found in memory content.",
			"Where should an ingestion extension sit relative to secret redaction?",
		],
		[
			"schema",
			"Portable schema contract",
			"Retain core memory vectors as portable binary data in SQLite rather than requiring every consumer to load a specialized extension. Optional native acceleration can improve execution without changing the on-disk contract.",
			"How do we keep vector data readable without an optional SQLite extension?",
		],
		[
			"sessions",
			"Session timeline provenance",
			"Associate related memory records with a session identifier and ordered sequence. Returning nearby records helps explain a decision without exposing the entire raw conversation.",
			"How can the agent show the timeline around one remembered decision?",
		],
	],
	code: [
		[
			"id-refresh",
			"Refresh branch state",
			"Call gitFetchOrigin() before computing the fast-forward range for the selected branch. Push only the commit that passed tests; never reset the branch to an unrelated remote reference.",
			"gitFetchOrigin() before computing push range",
		],
		[
			"id-tx",
			"Transactional update path",
			"DbTransaction.commit() runs only after validation and all writes succeed. On any error, DbTransaction.rollback() restores the prior state. The method cannot be retried blindly after an uncertain network response.",
			"DbTransaction.rollback() conditions",
		],
		[
			"id-mem-get",
			"Batch memory getter",
			"memory_get accepts a bounded list of selected IDs and a response budget. It is intentionally distinct from search: fetches known records by identity instead of discovering additional candidates.",
			"memory_get exact tool purpose and budget",
		],
		[
			"id-memory-context",
			"Bounded context endpoint",
			"memory_context returns a small graph neighborhood and adjacent session timeline for one memory. It includes relation types and does not fetch unrelated sessions.",
			"memory_context endpoint returns what information?",
		],
		[
			"id-http-guard",
			"HTTP guard middleware",
			"validateRequestOrigin(req) checks numeric loopback host and matching browser origin before routing. Authentication follows before any protected JSON handler.",
			"validateRequestOrigin(req) middleware behavior",
		],
		[
			"id-cache-save",
			"Deferred cache save",
			"persistCacheState() receives an immutable snapshot, writes a temporary file and renames it only if the original revision matches. Do not serialize cache contents while another thread mutates them.",
			"persistCacheState() concurrency protection",
		],
		[
			"id-econn",
			"Classification for EHOSTUNREACH",
			"EHOSTUNREACH indicates routing failure to a host. Distinguish it from ECONNREFUSED and DNS errors before deciding whether an idempotent request is eligible for a bounded retry.",
			"EHOSTUNREACH versus ECONNREFUSED triage",
		],
		[
			"id-onmessage",
			"Worker reply validation",
			"onWorkerMessage(event) must verify the message request ID matches the active batch before resolving its promise. Invalid or stale responses cannot change model readiness.",
			"onWorkerMessage(event) stale batch guard",
		],
		[
			"id-fs-read",
			"Safe contained text reader",
			"readContainedText(root, file) rejects traversal, symlinks and non-regular files, and enforces a byte limit before decoding UTF-8. The caller supplies an explicitly approved root.",
			"readContainedText(root, file) security behavior",
		],
		[
			"id-limiter",
			"Usage counter cap",
			"TokenBudget.consume(n) validates a nonnegative integer and checks the cumulative session ceiling before issuing a request. Unknown actual provider usage is not presented as an exact bill.",
			"TokenBudget.consume(n) check against session budget",
		],
	],
	decisions: [
		[
			"decision-cache-time",
			"Catalog cache freshness",
			"The active catalog cache lifetime is 30 seconds. A stale entry sends a conditional refresh and is not served as fresh. The previous longer TTL is retained only as historical reference.",
			"What is the current catalog cache TTL in seconds?",
		],
		[
			"decision-queue-count",
			"Current inference admission cap",
			"The active inference queue admits up to 64 pending tasks. Additional calls degrade to lexical search instead of allocating a larger unbounded queue.",
			"How many tasks may the active inference queue accept now?",
		],
		[
			"decision-logs",
			"No private trace payloads",
			"The approved diagnostic policy does not log provider request bodies. It records outcome codes and aggregate durations only, including in development.",
			"Are provider request bodies permitted in debug logs?",
		],
		[
			"decision-network",
			"No default remote inference",
			"The approved configuration does not send memory text to remote inference by default. A remote HTTPS provider is available only through an explicit endpoint and opt-in flag.",
			"Is remote memory inference enabled by default?",
		],
		[
			"decision-unique",
			"Unique project scope keys",
			"The active uniqueness constraint includes namespace, scope, category and normalized content hash. Distinct project namespaces may retain identical text without merging.",
			"What columns distinguish otherwise identical memory facts in two namespaces?",
		],
		[
			"decision-retries",
			"Bounded login retry policy",
			"Authentication failures are not automatically retried forever. Report a stable error code and wait for corrected credentials; one failed login must not trigger a background loop.",
			"Should invalid authentication cause endless background retries?",
		],
		[
			"decision-code",
			"Preserve marked Git lessons",
			"Deterministic commit capture is explicit; only lines intentionally marked ADR, LESSON or PITFALL become proposed memories. Do not scan arbitrary source code or unrelated history.",
			"Which commit message lines may deterministic capture retain?",
		],
		[
			"decision-sharing",
			"Export project memories only",
			"Git Markdown export includes high-importance project memories selected by the operator, but does not publish global preferences. Export never automatically stages or pushes the repository.",
			"Does project memory sync automatically publish global memories?",
		],
		[
			"decision-port",
			"UI listener scope",
			"The read-only workbench listens on numeric loopback, not on all network interfaces. Local API mutations are separated from the UI and protected by authorization.",
			"What network address should the workbench listen on?",
		],
		[
			"decision-output",
			"Current response budget",
			"The compact memory response is limited by an explicit conservative serialized output budget. Token counts are estimates, not provider bills; full content is requested separately when needed.",
			"What is estimated when MemoLite reports saved context tokens?",
		],
	],
};

export const memories = Object.entries(groups).flatMap(([group, entries]) =>
	entries.map(([key, title, content, query]) => ({
		key,
		group,
		title,
		content,
		query,
		category: group === "decisions" || group === "architecture" ? "architecture" : "general",
		importance: 3,
		namespace: "coding-eval",
		tags: [group],
		scope: "project",
	})),
);

const oldPolicies = [
	[
		"old-cache-time",
		"Former catalog cache TTL",
		"The former catalog cache used 300 seconds and reused stale entries as fresh until expiry. This policy was replaced.",
		"decision-cache-time",
	],
	[
		"old-queue-count",
		"Former inference admission cap",
		"The former inference queue admitted 128 pending tasks. Overflow allocation was not bounded at that time. Historical policy only.",
		"decision-queue-count",
	],
	[
		"old-logs",
		"Former provider debug logging",
		"Previous debug policy logged provider request bodies during development. This was retired in favor of outcome codes and durations.",
		"decision-logs",
	],
	[
		"old-network",
		"Former remote inference policy",
		"Older configuration enabled remote inference by default. It has been superseded and is no longer approved.",
		"decision-network",
	],
	[
		"old-unique",
		"Former uniqueness key",
		"Former memory uniqueness comprised scope, category and normalized hash, without namespace. Retired after project collision tests.",
		"decision-unique",
	],
	[
		"old-retries",
		"Former authentication retry",
		"Former authentication behavior retried invalid credentials automatically in a background loop. No longer allowed.",
		"decision-retries",
	],
	[
		"old-port",
		"Former UI listener",
		"The old workbench listened on all network interfaces. Replaced by numeric loopback-only operation.",
		"decision-port",
	],
	[
		"old-sharing",
		"Former sharing defaults",
		"The former Markdown export could include global preferences along with project memories. This policy has been superseded.",
		"decision-sharing",
	],
];

for (const [key, title, content] of oldPolicies) {
	memories.push({
		key,
		group: "historical",
		title,
		content,
		category: "architecture",
		importance: 5,
		namespace: "coding-eval",
		tags: ["historical"],
		scope: "project",
	});
}

export const edges = oldPolicies.map(([key, , , active]) => ({
	from: active,
	to: key,
	relation: "supersedes",
}));

// Multi-hop task questions intentionally mention a focused anchor, not every
// supporting concept. Their additional relevant records must be found from
// stored relations or genuine text similarity, not an injected query label.
const graphCases = [
	[
		"g-migration",
		"Explain the safeguards surrounding DbTransaction.rollback()",
		"id-tx",
		["wal", "schema-test"],
	],
	[
		"g-workbench",
		"What protects validateRequestOrigin(req) and the local monitoring design?",
		"id-http-guard",
		["origin", "csrf"],
	],
	[
		"g-recall",
		"Explain memory_get and its surrounding recall workflow.",
		"id-mem-get",
		["progressive", "id-memory-context"],
	],
	[
		"g-store",
		"Review persistCacheState() safeguards before changing the writer.",
		"id-cache-save",
		["temp", "lockfile"],
	],
	[
		"g-worker",
		"What prevents onWorkerMessage(event) from corrupting inference recovery?",
		"id-onmessage",
		["message", "circuit"],
	],
	[
		"g-file",
		"Review readContainedText(root, file) before adding rule import.",
		"id-fs-read",
		["files", "sandbox"],
	],
	[
		"g-usage",
		"Which guarantees surround TokenBudget.consume(n)?",
		"id-limiter",
		["decision-output", "chinese-private"],
	],
	[
		"g-restore",
		"Review the migration backup and recovery process around the online backup API.",
		"db-restore",
		["schema-test", "wal"],
	],
	[
		"g-cache",
		"Explain CacheManager.flush() and the concurrency policy of the cache.",
		"cjk-code",
		["mutex", "cache"],
	],
	[
		"g-http",
		"Explain EHOSTUNREACH handling in the network reliability policy.",
		"id-econn",
		["dns", "http-status"],
	],
	[
		"g-sync",
		"Review restrictions on project Markdown memory export.",
		"decision-sharing",
		["redact", "snapshot"],
	],
	[
		"g-deploy",
		"Review the release promotion process and supporting verification checks.",
		"deploy",
		["supply", "benchmark"],
	],
];

for (const [, , anchor, related] of graphCases) {
	// Anchor → first support → second support. Two hops are required for the last
	// support when it is not independently discovered by text.
	edges.push({ from: anchor, to: related[0], relation: "relates_to" });
	edges.push({ from: related[0], to: related[1], relation: "relates_to" });
}

// Additional valid answers are explicitly annotated during fixture authorship, not
// determined by any retriever under evaluation.
const interchangeable = {
	"db-restore": ["chinese-wal"],
	"chinese-wal": ["db-restore"],
	"chinese-graph": ["graph-cycle"],
	"chinese-revision": ["revision"],
	revision: ["chinese-revision"],
	"http-status": ["chinese-retry"],
	"chinese-retry": ["http-status"],
	redact: ["plugins"],
	"secret-output": ["korean-log"],
	"korean-log": ["secret-output"],
	prompt: ["plugins"],
	"backup-key": ["snapshot"],
	snapshot: ["backup-key"],
	protocol: ["japanese-test"],
};
const superseded = new Map(oldPolicies.map(([key, , , active]) => [active, key]));

export const queries = [
	...memories
		.filter((memory) => memory.query)
		.map((memory) => ({
			key: memory.key,
			query: memory.query,
			relevant: [memory.key, ...(interchangeable[memory.key] ?? [])],
			primary: memory.key,
			forbidden: superseded.has(memory.key) ? [superseded.get(memory.key)] : [],
			slice: superseded.has(memory.key)
				? "supersedes"
				: memory.group === "cjk"
					? "cjk"
					: memory.group === "code"
						? "code"
						: "intent",
		})),
	...graphCases.map(([key, query, anchor, related]) => ({
		key,
		query,
		relevant: [anchor, ...related],
		primary: anchor,
		forbidden: [],
		slice: "graph",
	})),
	// Explicit lookalike queries: polarity and numeric changes are meaningful.
	{
		key: "negation-logs",
		query: "Do not log provider request bodies even in development",
		relevant: ["decision-logs", "secret-output"],
		primary: "decision-logs",
		forbidden: ["old-logs"],
		slice: "negation",
	},
	{
		key: "negation-remote",
		query: "Do not send memory text to remote inference by default",
		relevant: ["decision-network", "offline"],
		primary: "decision-network",
		forbidden: ["old-network"],
		slice: "negation",
	},
	{
		key: "digit-cache",
		query: "catalog cache lifetime 30 seconds not 300 seconds",
		relevant: ["decision-cache-time"],
		primary: "decision-cache-time",
		forbidden: ["old-cache-time"],
		slice: "digits",
	},
	{
		key: "digit-queue",
		query: "inference admission 64 tasks not 128",
		relevant: ["decision-queue-count", "backpressure"],
		primary: "decision-queue-count",
		forbidden: ["old-queue-count"],
		slice: "digits",
	},
	{
		key: "digit-deadline",
		query: "catalog request overall deadline 8000 ms per attempt 1500 ms",
		relevant: ["timeout"],
		primary: "timeout",
		forbidden: [],
		slice: "digits",
	},
];

/** Controlled pair challenge forces equal semantic vector inputs to stress merge guards. */
export const mergeCases = [
	{
		key: "exact",
		first: "Use SQLite WAL migrations within a transaction.",
		second: "Use SQLite WAL migrations within a transaction.",
		expectDistinct: false,
	},
	{
		key: "negation",
		first: "Allow writing provider request bodies to debug logs.",
		second: "Do not allow writing provider request bodies to debug logs.",
		expectDistinct: true,
	},
	{
		key: "digit",
		first: "Use a 100 ms timeout for catalog retries.",
		second: "Use a 250 ms timeout for catalog retries.",
		expectDistinct: true,
	},
	{
		key: "cjk-negation",
		first: "允许在本地缓存中保留用户请求记录。",
		second: "不允许在本地缓存中保留用户请求记录。",
		expectDistinct: true,
	},
	{
		key: "cjk-digit",
		first: "缓存文件保留 30 天并定期检查。",
		second: "缓存文件保留 60 天并定期检查。",
		expectDistinct: true,
	},
	{
		key: "scope",
		first: "Use a shared database connection pool for the fixture.",
		second: "Use a shared database connection pool for the fixture.",
		firstScope: "project",
		secondScope: "global",
		expectDistinct: true,
	},
	{
		key: "namespace",
		first: "Use the current type-checking convention.",
		second: "Use the current type-checking convention.",
		firstNamespace: "alpha",
		secondNamespace: "beta",
		expectDistinct: true,
	},
	{
		key: "category",
		first: "Reuse the same validator at the application boundary.",
		second: "Reuse the same validator at the application boundary.",
		firstCategory: "architecture",
		secondCategory: "pitfall",
		expectDistinct: true,
	},
	{
		key: "provenance",
		first: "The retry budget belongs to each request.",
		second: "The retry budget belongs to each independent request.",
		firstSource: "fixture-a",
		secondSource: "fixture-b",
		expectDistinct: true,
	},
	{
		key: "unrelated",
		first: "Use a composite index for filtering by owner.",
		second: "A modal dialog restores keyboard focus after closing.",
		expectDistinct: true,
	},
];

/** Deterministic generated background records, not part of hand-authored relevance labels. */
const backgrounds = [
	["render", "rendering queue", "batch UI updates", "component lifecycle"],
	["http", "HTTP request", "trace response status", "connection timeout"],
	["data", "database table", "inspect transaction plans", "query cursor"],
	["build", "build pipeline", "validate static artifacts", "dependency cache"],
	["test", "test fixture", "compare serialized outputs", "cross-platform paths"],
	["stream", "stream processor", "observe bounded messages", "event framing"],
	["audit", "audit view", "report counts", "timestamp formatting"],
	["scheduler", "scheduler worker", "check delayed tasks", "cancellation"],
	["session", "session state", "inspect revision history", "local snapshot"],
	["search", "search subsystem", "measure retrieval operators", "ranking heuristics"],
	["security", "security monitor", "report generic failure codes", "local authorization"],
	["runtime", "runtime adapter", "validate typed options", "resource cleanup"],
];

export function backgroundRecord(index) {
	const [family, topic, action, detail] = backgrounds[index % backgrounds.length];
	const module = `synthetic_${family}_${String(index).padStart(5, "0")}`;
	return {
		key: module,
		group: "generated-background",
		title: `Fixture ${module} for ${topic}`,
		content:
			"Synthetic engineering note " +
			module +
			": this unrelated sample exercises a " +
			topic +
			" with test input " +
			index +
			". " +
			"During fixture assembly, " +
			action +
			" and record " +
			detail +
			" in a sandboxed run. This note describes only the generated module, not an approved decision for any curated task.",
		category: "general",
		importance: 3,
		namespace: "coding-eval",
		tags: [family, "synthetic"],
		scope: "project",
	};
}
