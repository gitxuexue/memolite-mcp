/**
 * Reproducible visual smoke test for the static workbench.
 * This fixture server uses synthetic data, not a live MemoLite database.
 * Run: node scripts/workbench-demo.mjs [output directory]
 * Requires Playwright (npm install --no-save playwright; npx playwright install chromium).
 * Alternatively set CHROMIUM_PATH to an installed Chromium executable.
 */
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
import assert from "node:assert/strict";

const root = fileURLToPath(new URL("../ui/", import.meta.url));
const output = resolve(process.argv[2] ?? ".memolite/workbench-fixture");
const now = Date.now();
const raw = [
	[
		"a",
		"SQLite transaction policy",
		"Use explicit transactions for atomic schema changes and maintain WAL mode.",
		"architecture",
		["sqlite", "migration"],
		5,
		2,
	],
	[
		"b",
		"FTS5 tiered matching",
		"Prefer phrase hits first, intersection next and union fallback for recall.",
		"architecture",
		["search", "fts5"],
		4,
		1,
	],
	[
		"c",
		"Embedding worker recovery",
		"Recover failed local workers with bounded retries and backoff.",
		"architecture",
		["workers", "onnx"],
		5,
		1,
	],
	[
		"d",
		"No hidden background tokens",
		"Do not run a background model on session data. Explicit opt-in is required.",
		"convention",
		["privacy"],
		5,
		2,
	],
	[
		"e",
		"Chromium smoke tests",
		"Use deterministic synthetic fixtures when evaluating interactive layouts.",
		"convention",
		["testing"],
		4,
		1,
	],
	[
		"f",
		"Avoid stale credentials",
		"A credential may be missing after a cloud restart; restore from approved backup.",
		"pitfall",
		["cloud", "git"],
		4,
		1,
	],
	[
		"g",
		"Previous vector timeout rule",
		"A failed embedding could permanently disable the worker.",
		"pitfall",
		["worker"],
		3,
		1,
	],
	[
		"h",
		"Prefer compact recall",
		"Start with index results and fetch complete memory content only if needed.",
		"preference",
		["tokens", "retrieval"],
		5,
		1,
	],
	[
		"i",
		"Human-reviewed decisions",
		"Record high-value architectural lessons with explicit decision markers.",
		"general",
		["memory"],
		3,
		1,
	],
	[
		"j",
		"Source anchors",
		"Record file and commit provenance when it is available.",
		"general",
		["provenance"],
		3,
		1,
	],
];
const memories = raw.map(([id, title, content, category, tags, importance, revision], i) => ({
	id,
	title,
	content,
	category,
	tags,
	importance,
	revision,
	namespace: "sample-project",
	scope: "project",
	updated_at: now - i * 3600000,
	created_at: now - i * 86400000,
	token_count: Math.ceil(content.length / 4),
	confidence: 0.95,
	...(id === "g" ? { superseded_by: "c", valid_until: now - 5000 } : {}),
}));
const edges = [
	["a", "b", "relates_to"],
	["a", "i", "relates_to"],
	["b", "h", "relates_to"],
	["c", "g", "supersedes"],
	["d", "h", "relates_to"],
	["e", "a", "relates_to"],
	["f", "i", "relates_to"],
	["g", "c", "contradicts"],
	["i", "j", "relates_to"],
	["j", "a", "relates_to"],
].map(([fromId, toId, relation]) => ({ fromId, toId, relation }));
const stats = {
	total: memories.length,
	embedded: 8,
	edge_count: edges.length,
	sessions: 3,
	categories: Object.fromEntries(
		["architecture", "convention", "pitfall", "preference", "general"].map((c) => [
			c,
			memories.filter((m) => m.category === c).length,
		]),
	),
	scopes: { project: 10 },
	embedding_status: "ready",
	embedding_provider: "local ONNX",
	schema_version: 2,
	saved_tokens: 1820,
};
const server = createServer(async (req, res) => {
	const u = new URL(req.url, "http://127.0.0.1");
	const json = (value) => {
		res.writeHead(200, {
			"content-type": "application/json",
			"cache-control": "no-store",
		});
		res.end(JSON.stringify(value));
	};
	if (u.pathname === "/api/stats") return json(stats);
	if (u.pathname === "/api/capabilities") return json({ writable: false, token_required: false });
	if (u.pathname === "/api/memories") return json({ items: memories });
	if (u.pathname === "/api/graph") return json({ nodes: memories, edges });
	if (u.pathname === "/api/replay")
		return json({
			total: 10,
			sessions: 3,
			graph_edges: 10,
			categories: stats.categories,
			saved_tokens: 1820,
			generated_at: now,
		});
	if (u.pathname.startsWith("/api/memories/")) {
		const m = memories.find((x) => x.id === decodeURIComponent(u.pathname.split("/").pop()));
		if (!m) {
			res.writeHead(404);
			return res.end();
		}
		return json({
			memory: m,
			history:
				m.revision > 1
					? [
							{
								revision: 1,
								created_at: now - 86400000,
								content: "Previous decision: prefer rollback-safe changes.",
							},
						]
					: [],
		});
	}
	if (u.pathname === "/api/search" && req.method === "POST") {
		let body = "";
		for await (const c of req) body += c;
		const parsed = JSON.parse(body);
		assert.equal(parsed.touch, false);
		const results = memories.slice(0, 3).map((m, i) => ({
			...m,
			score: 0.0169 - i * 0.001,
			score_breakdown: {
				keyword_rank: i + 1,
				semantic_rank: i + 2,
				semantic_similarity: 0.82 - i * 0.08,
				graph_rank: i + 1,
				decay_factor: 0.94 - i * 0.06,
			},
		}));
		return json({
			results,
			mode: "hybrid",
			token_budget: { estimated_tokens: 190, saved_tokens: 420 },
		});
	}
	const names = {
		"/ui": "index.html",
		"/ui/": "index.html",
		"/ui/index.html": "index.html",
		"/ui/app.js": "app.js",
		"/ui/dom.js": "dom.js",
		"/ui/graph.js": "graph.js",
		"/ui/curate.js": "curate.js",
		"/ui/theme.js": "theme.js",
		"/ui/pulse.js": "pulse.js",
		"/ui/tokens.css": "tokens.css",
		"/ui/layout.css": "layout.css",
		"/ui/components.css": "components.css",
		"/ui/views.css": "views.css",
		"/ui/responsive.css": "responsive.css",
		"/ui/curate.css": "curate.css",
		"/ui/themes.css": "themes.css",
		"/ui/pulse.css": "pulse.css",
		"/ui/styles.css": "styles.css",
	};
	if (!names[u.pathname]) {
		res.writeHead(404);
		return res.end();
	}
	const name = names[u.pathname];
	res.writeHead(200, {
		"content-type": name.endsWith(".js")
			? "text/javascript"
			: name.endsWith(".css")
				? "text/css"
				: "text/html",
		"cache-control": "no-store",
	});
	res.end(await readFile(join(root, name)));
});
await mkdir(output, { recursive: true });
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}/ui`;
const browser = await chromium.launch({
	...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
	headless: true,
	args: ["--no-sandbox"],
});
try {
	const page = await browser.newPage({
		viewport: { width: 1440, height: 960 },
		deviceScaleFactor: 1,
		colorScheme: "dark",
	});
	const errors = [];
	const external = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	page.on("request", (r) => {
		if (!r.url().startsWith(`http://127.0.0.1:${server.address().port}/`)) external.push(r.url());
	});
	await page.goto(url);
	await page.getByText("Local API ready").waitFor();
	await page.getByText("10 nodes · 10 edges").waitFor();
	assert.equal(await page.locator(".graph-node").count(), 10);
	await page.locator("#category-filter").selectOption("architecture");
	await page
		.locator("#graph-count")
		.getByText(/3 nodes/)
		.waitFor();
	assert.equal(await page.locator(".graph-node").count(), 3);
	await page.locator("#category-filter").selectOption("");
	await page.getByText("10 nodes · 10 edges").waitFor();
	await page.getByRole("button", { name: "Zoom in", exact: true }).click();
	assert.match(await page.locator("#graph > g").getAttribute("transform"), /scale\(1.2\)/);
	await page.getByRole("button", { name: "Reset graph zoom", exact: true }).click();
	await page.screenshot({ path: join(output, "overview.png"), fullPage: true });
	await page.locator("#theme-select").selectOption("light");
	assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
	await page.screenshot({ path: join(output, "light.png"), fullPage: true });
	await page.locator("#theme-select").selectOption("system");
	assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
	await page.locator(".memory-button").first().click();
	await page
		.locator(".record-content")
		.getByText("Use explicit transactions", { exact: false })
		.waitFor();
	await page.locator(".revision summary").first().click();
	assert.equal(await page.locator(".diff-line.added").count(), 1);
	await page.screenshot({ path: join(output, "inspector.png") });
	await page.getByRole("button", { name: "Close inspector" }).click();
	await page.getByRole("button", { name: "Search X-Ray" }).click();
	await page.getByLabel("Recall a decision, convention or lesson").fill("sqlite policy");
	await page.getByRole("button", { name: "Search memories" }).click();
	await page.getByText("3 matches", { exact: true }).waitFor();
	assert.equal(await page.locator(".result").count(), 3);
	await page.screenshot({ path: join(output, "search.png"), fullPage: true });
	await page.getByRole("button", { name: "Memory hygiene" }).click();
	await page.getByText("Previous vector timeout rule", { exact: true }).last().waitFor();
	await page.screenshot({ path: join(output, "hygiene.png"), fullPage: true });
	await page.getByRole("button", { name: "Replay", exact: true }).click();
	await page.getByText("Memories retained").waitFor();
	await page.screenshot({ path: join(output, "replay.png"), fullPage: true });
	await page.setViewportSize({ width: 390, height: 844 });
	await page.getByRole("button", { name: "Overview", exact: true }).click();
	assert.equal(
		await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
		true,
	);
	await page.screenshot({ path: join(output, "mobile.png"), fullPage: true });
	assert.equal(await page.getByRole("button", { name: "Replay", exact: true }).isVisible(), true);
	await page.route("**/api/**", (route) => route.fulfill({ status: 503, body: "offline fixture" }));
	await page.locator("#refresh").click();
	await page.getByRole("alert").getByText("Local API returned HTTP 503.").waitFor();
	await page.unroute("**/api/**");
	await page.getByRole("button", { name: "Try again", exact: true }).click();
	await page.getByText("Local API ready").waitFor();
	assert.equal(await page.getByRole("alert").isVisible(), false);
	assert.deepEqual(errors, []);
	assert.deepEqual(external, []);
	console.log(
		JSON.stringify(
			{
				fixture: "synthetic; not a live database",
				views: 6,
				memoryGraph: 10,
				backendSearchTouch: false,
				desktopWidth: 1440,
				mobileWidth: 390,
				noPageErrors: true,
				noExternalRequests: true,
				offlineRecovery: true,
				output,
			},
			null,
			2,
		),
	);
} finally {
	await browser.close();
	await new Promise((r) => server.close(r));
}
