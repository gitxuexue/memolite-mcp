/**
 * Live Pulse proof: production HTTP app, real SQLite, separate stdio MCP process,
 * real Chromium capture. All data synthetic. No hosted embeddings or user data.
 * Run after build: CHROMIUM_PATH=/path/to/chromium node scripts/workbench-pulse-demo.mjs
 */
import { createRequire } from "node:module";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { MemoryService, openDatabase, Repository, createEmbedder } from "../dist/index.js";
import { startHttp } from "../dist/http.js";
const { chromium } = createRequire(import.meta.url)("playwright");

const output = resolve(process.argv[2] ?? ".memolite/workbench-pulse");
await mkdir(output, { recursive: true });
const tmp = await mkdtemp(join(tmpdir(), "memolite-pulse-proof-"));
const databasePath = join(tmp, "pulse.db");
const database = openDatabase(databasePath),
	embedding = createEmbedder({ provider: "disabled" });
const service = new MemoryService(new Repository(database), embedding, databasePath);
const token = randomBytes(32).toString("base64url"); // ephemeral synthetic test credential; never printed or persisted
const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
let browser, server, client, streamAbort, reader;
const metadata = [];
let rawBuffer = "";
async function nextEvent(type, origin) {
	const timeout = setTimeout(() => streamAbort.abort(), 5000);
	try {
		while (true) {
			let index = rawBuffer.indexOf("\n\n");
			if (index < 0) {
				const response = await reader.read();
				assert.equal(response.done, false);
				rawBuffer += new TextDecoder().decode(response.value);
				continue;
			}
			const block = rawBuffer.slice(0, index);
			rawBuffer = rawBuffer.slice(index + 2);
			const data = block.split("\n").find((line) => line.startsWith("data: "));
			if (!data) continue;
			const event = JSON.parse(data.slice(6));
			assert.deepEqual(Object.keys(event).sort(), ["id", "origin", "time", "type"]);
			assert.equal(typeof event.id, "string");
			assert.equal(typeof event.time, "number");
			assert.ok(
				!data.includes(token) &&
					!data.includes("Live transaction note") &&
					!data.includes(databasePath),
			);
			metadata.push(event);
			if (event.type === type && (!origin || event.origin === origin)) return event;
		}
	} finally {
		clearTimeout(timeout);
	}
}
const seed = [
	[
		"SQLite transaction policy",
		"Use explicit transactions and preserve write-ahead logging.",
		"architecture",
		["sqlite", "wal"],
	],
	[
		"Rollback-safe migrations",
		"Prefer migrations with validation and a backup before deployment.",
		"architecture",
		["migration"],
	],
	["Connection retry budget", "Retry using bounded exponential backoff.", "convention", ["retry"]],
	[
		"Bounded search results",
		"Recall compact records first; fetch complete content only when needed.",
		"preference",
		["tokens"],
	],
	[
		"Worker recovery",
		"Recover cleanly from intermittent local inference errors.",
		"architecture",
		["worker"],
	],
	[
		"Source anchors",
		"Link decisions to the originating source or commit.",
		"general",
		["provenance"],
	],
	["Credential retention", "Keep credentials out of captured memory.", "pitfall", ["privacy"]],
	[
		"Explicit review",
		"Capture only reviewed decisions in the project namespace.",
		"general",
		["review"],
	],
];
try {
	const ids = [];
	for (const [title, content, category, tags] of seed) {
		ids.push(
			(
				await service.store({
					title,
					content,
					category,
					tags,
					namespace: "pulse-demo",
					scope: "project",
					importance: 4,
				})
			).id,
		);
	}
	for (const [a, b] of [
		[0, 1],
		[0, 5],
		[1, 6],
		[2, 4],
		[3, 5],
		[5, 7],
		[6, 7],
	])
		service.link({ from_id: ids[a], to_id: ids[b], relation: "relates_to" });
	// Separate process, exact synthetic database only. It has no access to the normal global store.
	client = new Client({ name: "workbench-live-pulse-proof", version: "1" });
	await client.connect(
		new StdioClientTransport({
			command: process.execPath,
			args: [resolve("dist/cli.js"), "--db", databasePath, "--no-global", "--no-embedding"],
			stderr: "pipe",
		}),
	);
	server = await startHttp(service, {
		port: 0,
		uiOnly: true,
		writable: true,
		token,
		writeToken: token,
	});
	const eventUrl = server.address + "/api/events";
	assert.equal((await fetch(eventUrl)).status, 401);
	assert.equal(
		(await fetch(eventUrl, { headers: { ...headers, Origin: "https://hostile.example" } })).status,
		403,
	);
	assert.ok(
		[400, 403].includes(
			(await fetch(eventUrl, { headers: { ...headers, Host: "hostile.example" } })).status,
		),
	);
	streamAbort = new AbortController();
	const response = await fetch(eventUrl, {
		headers: { Accept: "text/event-stream", Authorization: headers.Authorization },
		signal: streamAbort.signal,
	});
	assert.equal(response.status, 200);
	assert.match(response.headers.get("content-type"), /^text\/event-stream/);
	reader = response.body.getReader();
	await nextEvent("ready");
	browser = await chromium.launch({
		...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
		args: ["--no-sandbox"],
		headless: true,
	});
	const page = await browser.newPage({
		viewport: { width: 1440, height: 1080 },
		deviceScaleFactor: 1,
		colorScheme: "dark",
	});
	const errors = [],
		remote = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	page.on("request", (r) => {
		if (!r.url().startsWith(server.address + "/")) remote.push(r.url());
	});
	await page.addInitScript(() => {
		window.__pulseCsp = [];
		window.addEventListener("securitypolicyviolation", (e) =>
			window.__pulseCsp.push(e.violatedDirective),
		);
	});
	const shot = async (name) => {
		await page.evaluate(() => scrollTo(0, 0));
		await page.screenshot({ path: join(output, name) });
	};
	async function connectBrowser() {
		await page.getByText("Live pulse locked", { exact: true }).waitFor();
		await page.locator("#auth-open").click();
		await page.getByLabel("Local bearer token").fill(token);
		await page.getByRole("button", { name: "Connect", exact: true }).click();
		await page.getByText("Live pulse on", { exact: true }).waitFor();
		await page.getByText("Local API ready", { exact: true }).waitFor();
	}
	await page.goto(server.address + "/ui");
	await connectBrowser();
	await page.getByText("8 nodes · 7 edges", { exact: true }).waitFor();
	await shot("01-before.png");

	// Focus the graph on an existing node and preserve that exact keyboard position.
	const focused = page.locator(`.graph-node[data-id="${ids[0]}"]`);
	await focused.focus();
	const crossStart = performance.now();
	const crossEvent = nextEvent("memory.changed", "database");
	const external = await client.callTool({
		name: "memory_store",
		arguments: {
			title: "Live transaction note",
			content:
				"A separate stdio coding agent saved this synthetic lesson into the same local SQLite database.",
			category: "architecture",
			namespace: "pulse-demo",
			scope: "project",
			importance: 5,
		},
	});
	assert.notEqual(external.isError, true);
	const newId = external.structuredContent.id;
	await crossEvent;
	const crossMs = Math.round(performance.now() - crossStart);
	await page.locator(`.graph-node[data-id="${newId}"].recent-pulse`).waitFor();
	const browserCrossMs = Math.round(performance.now() - crossStart);
	assert.equal(await page.evaluate(() => document.activeElement?.dataset.id), ids[0]);
	assert.ok((await page.locator("#pulse-details").textContent()).includes("Database update"));
	await shot("02-live.png");

	await page.locator(`.graph-node[data-id="${newId}"]`).click();
	await page
		.locator("#inspector")
		.getByRole("heading", { name: "Live transaction note", exact: true })
		.waitFor();
	await shot("03-inspect.png");
	await page.getByRole("button", { name: "Close inspector" }).click();

	// Same-process HTTP write: event is emitted immediately after commit.
	const localStart = performance.now();
	const localEvent = nextEvent("memory.changed", "http");
	const local = await fetch(server.address + "/api/memories/" + newId, {
		method: "PATCH",
		headers,
		body: JSON.stringify({
			expected_revision: 1,
			title: "Live transaction reviewed",
			content:
				"The workbench receives the change signal and fetches this real revised record separately.",
		}),
	});
	assert.equal(local.status, 200);
	await localEvent;
	const localMs = Math.round(performance.now() - localStart);
	await page
		.locator(
			`.graph-node[data-id="${newId}"].recent-pulse[aria-label="Inspect Live transaction reviewed, architecture"]`,
		)
		.waitFor();
	await page.getByText(/Local API update/).waitFor();
	const browserLocalMs = Math.round(performance.now() - localStart);
	await shot("04-local.png");

	await page.getByRole("button", { name: "Search X-Ray", exact: true }).click();
	await page.getByLabel("Recall a decision, convention or lesson").fill("Live transaction");
	await page.getByRole("button", { name: "Search memories", exact: false }).click();
	await page.locator(".result").first().waitFor();
	await shot("05-search.png");

	// New page loses secret and reconnects; data written while disconnected is refetched.
	await page.reload();
	await page.getByText("Live pulse locked", { exact: true }).waitFor();
	const offline = await client.callTool({
		name: "memory_store",
		arguments: {
			title: "Reconnect catch-up",
			content: "A second synthetic note created while the browser was reconnecting.",
			category: "general",
			namespace: "pulse-demo",
			scope: "project",
		},
	});
	assert.notEqual(offline.isError, true);
	await connectBrowser();
	await page.getByRole("button", { name: "Overview", exact: true }).click();
	await page.locator(`.graph-node[data-id="${offline.structuredContent.id}"]`).waitFor();
	assert.equal(
		await page.evaluate(
			(t) => JSON.stringify(localStorage).includes(t) || JSON.stringify(sessionStorage).includes(t),
			token,
		),
		false,
	);
	await page.locator("#theme-select").selectOption("light");
	await shot("06-reconnect.png");

	// Live invalidations must preserve the selected page, not reset it to offset zero.
	for (let i = 0; i < 55; i++)
		await service.store({
			title: "Synthetic paged record " + i,
			content: "Local pagination record " + i,
			category: "general",
			namespace: "pagination",
			scope: "project",
		});
	await page.locator("#graph-namespace").fill("pagination");
	await page.getByRole("button", { name: "Apply filters", exact: true }).click();
	await page.getByText("1–50 of 55 records", { exact: true }).waitFor();
	await page.locator("#graph-next").click();
	await page.getByText("51–55 of 55 records", { exact: true }).waitFor();
	const pageWrite = await client.callTool({
		name: "memory_store",
		arguments: {
			title: "Late paged record",
			content: "Synthetic added note for page-preserving invalidation.",
			category: "general",
			namespace: "pagination",
			scope: "project",
		},
	});
	assert.notEqual(pageWrite.isError, true);
	await page.getByText("51–56 of 56 records", { exact: true }).waitFor();
	await page.setViewportSize({ width: 390, height: 844 });
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
	assert.deepEqual(errors, []);
	assert.deepEqual(remote, []);
	assert.deepEqual(await page.evaluate(() => window.__pulseCsp), []);
	console.log(
		JSON.stringify(
			{
				kind: "real SQLite + independent stdio MCP + production HTTP + Chromium; synthetic data",
				cross_process_sse_ms: crossMs,
				http_mutation_sse_ms: localMs,
				cross_process_browser_ms: browserCrossMs,
				http_mutation_browser_ms: browserLocalMs,
				auth_tokenless_denied: true,
				foreign_origin_denied: true,
				foreign_host_denied: true,
				metadata_only: true,
				events_checked: metadata.length,
				focus_preserved: true,
				pagination_preserved: true,
				reconnect_caught_up: true,
				external_requests: 0,
				page_errors: 0,
				csp_violations: 0,
				mobile_no_overflow: true,
				output,
			},
			null,
			2,
		),
	);
} finally {
	streamAbort?.abort();
	try {
		await reader?.cancel();
	} catch {
		/* already aborted */
	}
	await browser?.close();
	await client?.close();
	await server?.close();
	await embedding.close();
	database.close();
	await rm(tmp, { recursive: true, force: true });
}
