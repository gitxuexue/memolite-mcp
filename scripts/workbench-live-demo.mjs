/**
 * Capture the real local workbench using a temporary SQLite database seeded with
 * synthetic project records, actual MemoryService, and the production HTTP adapter.
 * No user data, no hosted model, no remote calls. All retrieval scores are real.
 * Run: npm run build && node scripts/workbench-live-demo.mjs [frames directory]
 * Requires Playwright and local Chromium; optionally set CHROMIUM_PATH.
 */
import { createRequire } from "node:module";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { MemoryService, openDatabase, Repository, createEmbedder } from "../dist/index.js";
import { startHttp } from "../dist/http.js";

const { chromium } = createRequire(import.meta.url)("playwright");
const output = resolve(process.argv[2] ?? ".memolite/workbench-live");
await mkdir(output, { recursive: true });
const tmp = await mkdtemp(join(tmpdir(), "memolite-workbench-"));
const path = join(tmp, "demo.db");
const db = openDatabase(path);
const embedding = createEmbedder({ provider: "disabled" });
const service = new MemoryService(new Repository(db), embedding, path);
const rows = [
	[
		"SQLite transaction policy",
		"Use explicit SQLite transactions during schema migration. Preserve WAL mode and validate foreign-key constraints after the migration. The database is the authority for project memory.",
		"architecture",
		["sqlite", "migration"],
		5,
	],
	[
		"Tiered FTS5 matching",
		"Use FTS5 phrase or intersection queries first, then a bounded union fallback. SQLite lexical search should not scan every stored body.",
		"architecture",
		["search", "fts5"],
		4,
	],
	[
		"Embedding worker recovery",
		"Recover failed local embedding workers using a bounded queue and backoff period. Do not permanently disable semantic search after one intermittent timeout.",
		"architecture",
		["worker", "onnx"],
		5,
	],
	[
		"Zero background model calls",
		"Store project decisions without sending content to hosted inference. Explicit opt-in and a defined input budget are required for optional session distillation.",
		"convention",
		["privacy", "model"],
		5,
	],
	[
		"Browser smoke tests",
		"Use deterministic test records when evaluating interactive layouts. Verify response handling, no remote asset requests and mobile overflow.",
		"convention",
		["testing", "browser"],
		4,
	],
	[
		"Credential restoration",
		"A cloud restart may remove authentication material. Restore only from the approved backup path and verify the public fingerprint before pushing.",
		"pitfall",
		["cloud", "git"],
		4,
	],
	[
		"Previous timeout handling",
		"An unsuccessful embedding request disabled the worker for the remainder of the process, requiring manual restart.",
		"pitfall",
		["worker", "timeout"],
		3,
	],
	[
		"Compact recall preference",
		"Start with compact index records and fetch full memory content only if needed. Estimate token usage rather than claiming actual provider billing.",
		"preference",
		["tokens", "retrieval"],
		5,
	],
	[
		"Human-reviewed decisions",
		"Capture high-value architecture decisions and lessons with explicit review markers, then link related knowledge.",
		"general",
		["memory", "decisions"],
		3,
	],
	[
		"Source anchors",
		"Record source file and commit provenance when available. Preserve revision history and avoid overwriting past evidence.",
		"general",
		["provenance"],
		3,
	],
];
let http;
let browser;
try {
	const session = service.session({
		agent_name: "demo-agent",
		workspace: "synthetic-project",
		summary: "Demonstration session with synthetic records",
	}).session;
	const ids = [];
	for (const [title, content, category, tags, importance] of rows) {
		const result = await service.store({
			title,
			content,
			category,
			tags,
			importance,
			namespace: "demo",
			scope: "project",
			session_id: session.id,
			...(title === "Previous timeout handling" ? { valid_until: Date.now() - 86400000 } : {}),
		});
		ids.push(result.id);
	}
	const links = [
		[0, 1, "relates_to"],
		[0, 8, "relates_to"],
		[1, 7, "relates_to"],
		[2, 6, "supersedes"],
		[3, 7, "relates_to"],
		[4, 0, "relates_to"],
		[5, 8, "relates_to"],
		[6, 2, "contradicts"],
		[8, 9, "relates_to"],
		[9, 0, "relates_to"],
	];
	for (const [from, to, relation] of links)
		service.link({ from_id: ids[from], to_id: ids[to], relation });
	await service.update({
		id: ids[0],
		expected_revision: 1,
		content: rows[0][1] + " Check the integrity of an online backup before deployment.",
	});
	// Intentionally long records make a measurable, actual compact/full disclosure difference.
	await service.search({
		query: "SQLite migration transaction",
		detail: "compact",
		limit: 5,
		touch: true,
	});
	await service.search({ query: "local worker timeout", detail: "compact", limit: 5, touch: true });
	const stats = service.stats();
	assert.equal(stats.total, 10);
	assert.equal(stats.edges, 10);
	assert.equal(stats.superseded, 1);
	assert.equal(stats.embedding_status, "disabled");
	http = await startHttp(service, { port: 0, uiOnly: true });
	browser = await chromium.launch({
		...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
		args: ["--no-sandbox"],
		headless: true,
	});
	const page = await browser.newPage({
		viewport: { width: 1280, height: 900 },
		deviceScaleFactor: 1,
	});
	const errors = [],
		remote = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	await page.addInitScript(() => {
		window.__workbenchCspViolations = [];
		window.addEventListener("securitypolicyviolation", (event) => {
			window.__workbenchCspViolations.push(event.violatedDirective);
		});
	});
	page.on("request", (r) => {
		if (!r.url().startsWith(http.address + "/")) remote.push(r.url());
	});
	const shot = async (filename, fullPage = false) => {
		await page.evaluate(() => window.scrollTo(0, 0));
		return page.screenshot({ path: join(output, filename), fullPage });
	};
	await page.goto(http.address + "/ui");
	await page.getByText("Local API ready", { exact: true }).waitFor();
	await page.getByText("10 nodes · 10 edges", { exact: true }).waitFor();
	assert.equal(await page.locator(".graph-node").count(), 10);
	await shot("01-overview.png");
	await shot("overview-full.png", true);
	await page
		.getByRole("button", { name: "Inspect SQLite transaction policy, architecture", exact: true })
		.click();
	await page
		.locator(".record-content")
		.getByText("Check the integrity of an online backup", { exact: false })
		.waitFor();
	await page.locator(".revision summary").first().click();
	assert.ok((await page.locator(".diff-line.added").count()) > 0);
	await shot("02-revision.png");
	await page.getByRole("button", { name: "Close inspector" }).click();
	await page.getByRole("button", { name: "Search X-Ray", exact: true }).click();
	await page
		.getByLabel("Recall a decision, convention or lesson")
		.fill("SQLite migration transaction");
	const searchResponse = page.waitForResponse((r) => r.url().endsWith("/api/search"));
	await page.getByRole("button", { name: "Search memories", exact: false }).click();
	const result = await (await searchResponse).json();
	assert.ok(result.results.length > 0);
	assert.equal(result.mode, "keyword");
	await page.locator(".result").first().waitFor();
	await shot("03-search.png");
	await shot("search-full.png", true);
	await page.getByRole("button", { name: "Memory hygiene", exact: true }).click();
	await page.locator("#hygiene-items .memory-button").first().waitFor();
	await shot("04-hygiene.png");
	await page.getByRole("button", { name: "Replay", exact: true }).click();
	await page.getByText("Memories retained", { exact: true }).waitFor();
	await shot("05-replay.png");
	await page.setViewportSize({ width: 390, height: 844 });
	await page.getByRole("button", { name: "Overview", exact: true }).click();
	assert.equal(
		await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
		true,
	);
	await shot("mobile.png", true);
	assert.deepEqual(errors, []);
	assert.deepEqual(remote, []);
	assert.deepEqual(await page.evaluate(() => window.__workbenchCspViolations), []);
	console.log(
		JSON.stringify(
			{
				kind: "actual production API with synthetic seeded SQLite, keyword + graph retrieval",
				records: stats.total,
				edges: stats.edges,
				sessions: stats.sessions,
				query_mode: result.mode,
				query_matches: result.results.length,
				estimated_tokens: result.token_budget.estimated_tokens,
				estimated_tokens_saved: result.token_budget.saved_tokens,
				graph_nodes: 10,
				external_requests: 0,
				browser_errors: 0,
				csp_violations: 0,
				output,
			},
			null,
			2,
		),
	);
} finally {
	await browser?.close();
	await http?.close();
	await embedding.close();
	db.close();
	await rm(tmp, { recursive: true, force: true });
}
