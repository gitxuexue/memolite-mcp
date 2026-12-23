import { readFileSync } from "node:fs";
import { timingSafeEqual, randomBytes } from "node:crypto";
import { z } from "zod";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/server";
import { createMcpHonoApp } from "@modelcontextprotocol/hono";
import { serve as serveNode } from "@hono/node-server";
import type { AddressInfo } from "node:net";
import { buildServer } from "./server.js";
import type { Hono } from "hono";
import type { MemoryService } from "./engine/memory-service.js";
import { redactText } from "./plugins/secret-redactor.js";
import { LivePulse } from "./live-pulse.js";
const feeds = new WeakMap<object, LivePulse>();

export interface HttpOptions {
	port?: number;
	token?: string;
	uiOnly?: boolean;
	writable?: boolean;
	writeToken?: string;
}
function equalSecret(a: string, b: string) {
	const left = Buffer.from(a),
		right = Buffer.from(b);
	return left.length === right.length && timingSafeEqual(left, right);
}

export function buildHttpApp(service: MemoryService, options: HttpOptions = {}) {
	if (options.token && options.token.length < 16)
		throw new Error("HTTP token must be at least 16 characters");
	const writeToken = options.writable
		? (options.writeToken ?? options.token ?? randomBytes(32).toString("base64url"))
		: undefined;
	if (writeToken && writeToken.length < 16)
		throw Error("Curate token must contain at least 16 characters");
	const feed = new LivePulse(() => service.changeVersion());
	const app = createMcpHonoApp({
		host: "127.0.0.1",
		maxRequestBodySize: 256 * 1024,
	}) as unknown as Hono<{ Variables: { parsedBody: unknown } }>;
	feeds.set(app, feed);
	app.use("*", async (c, next) => {
		const origin = c.req.header("Origin");
		const host = c.req.header("Host");
		if (origin && origin !== `http://${host}`) return c.json({ error: "Origin denied" }, 403);
		await next();
		c.header("Cache-Control", "no-store");
		c.header("X-Content-Type-Options", "nosniff");
		c.header("Referrer-Policy", "no-referrer");
		c.header(
			"Content-Security-Policy",
			"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
		);
	});
	app.get("/api/capabilities", (c) =>
		c.json({
			writable: !!writeToken,
			token_required: !!writeToken || !!options.token,
			read_token_required: !!options.token,
			write_token_required: !!writeToken,
			write_authorized:
				!!writeToken && equalSecret(c.req.header("Authorization") ?? "", `Bearer ${writeToken}`),
			live_pulse: true,
		}),
	);
	app.use("/api/*", async (c, next) => {
		const write =
			!["GET", "HEAD", "OPTIONS"].includes(c.req.method) && c.req.path !== "/api/search";
		if (write && !writeToken) return c.json({ error: "Read-only workbench" }, 405);
		const token = write ? writeToken : options.token;
		if (token && !equalSecret(c.req.header("Authorization") ?? "", `Bearer ${token}`))
			return c.json({ error: "Authorization required" }, 401);
		await next();
	});
	app.use("/mcp", async (c, next) => {
		if (options.uiOnly) return c.json({ error: "MCP not enabled in UI-only mode" }, 404);
		if (
			options.token &&
			!equalSecret(c.req.header("Authorization") ?? "", `Bearer ${options.token}`)
		)
			return c.json({ error: "Authorization required" }, 401);
		await next();
	});
	app.all("/mcp", async (c) => {
		if (c.req.method === "GET")
			return c.json({ error: "Standalone SSE is not available in stateless mode" }, 405);
		// No MCP session state retained between requests; every call has its own server and transport.
		const server = buildServer(service);
		const transport = new WebStandardStreamableHTTPServerTransport({
			sessionIdGenerator: undefined,
			enableJsonResponse: true,
		});
		await server.connect(transport);
		try {
			const response = await transport.handleRequest(c.req.raw, {
				parsedBody: c.get("parsedBody"),
			});
			return response;
		} finally {
			// JSON responses complete before return; GET is disallowed in stateless JSON-only mode below.
			await server.close();
		}
	});
	app.use("/api/*", async (c, next) => {
		const write =
			!["GET", "HEAD", "OPTIONS"].includes(c.req.method) && c.req.path !== "/api/search";
		await next();
		if (write && c.res.status >= 200 && c.res.status < 300) feed.notifyHttp();
	});
	app.get("/api/events", (c) => {
		const stream = feed.subscribe(c.req.raw.signal);
		if (!stream) return c.json({ error: "Live pulse connection limit reached" }, 503);
		return new Response(stream, {
			headers: {
				"Content-Type": "text/event-stream; charset=utf-8",
				"Cache-Control": "no-store, no-transform",
				"X-Accel-Buffering": "no",
			},
		});
	});
	app.get("/api/stats", (c) => c.json(service.stats()));
	function filters(c: { req: { query: (key: string) => string | undefined } }, graph = false) {
		const get = (key: string) => c.req.query(key);
		const filter: Record<string, unknown> = {
			limit: Math.min(
				graph ? 500 : 100,
				Math.max(1, Number(get("limit") ?? (graph ? 50 : 20)) || 20),
			),
			offset: Math.max(0, Number(get("offset") ?? 0) || 0),
			include_superseded: true,
			include_expired: true,
		};
		for (const key of ["scope", "namespace", "category", "origin", "status", "query"])
			if (get(key)) filter[key] = get(key);
		for (const key of ["include_drafts", "deleted_only", "include_deleted"])
			if (get(key) !== undefined) filter[key] = get(key) === "true";
		return filter;
	}
	app.get("/api/memories", (c) => c.json(service.list(filters(c))));
	app.get("/api/memories/:id", (c) => {
		const result = service.detail(c.req.param("id"));
		return result.memory ? c.json(result) : c.json({ error: "Memory not found" }, 404);
	});
	app.get("/api/graph", (c) => c.json(service.graph(filters(c, true))));
	app.post("/api/search", async (c) => {
		const body = c.get("parsedBody") as Record<string, unknown>;
		if (!body || typeof body !== "object" || Array.isArray(body))
			return c.json({ error: "Invalid search body" }, 400);
		return c.json(await service.search({ ...body, touch: false }));
	});
	const revision = z.object({ expected_revision: z.number().int().positive() });
	const parseBody = (body: unknown) => z.record(z.string(), z.unknown()).parse(body);
	app.post("/api/memories", async (c) =>
		c.json(await service.store(parseBody(c.get("parsedBody"))), 201),
	);
	app.patch("/api/memories/:id", async (c) => {
		const body = parseBody(c.get("parsedBody"));
		revision.parse(body);
		return c.json(await service.update({ ...body, id: c.req.param("id") }));
	});
	app.delete("/api/memories/:id", (c) => {
		const { expected_revision } = revision.parse(c.get("parsedBody"));
		return c.json(service.delete(c.req.param("id"), expected_revision));
	});
	app.post("/api/memories/:id/restore", (c) => {
		const { expected_revision } = revision.parse(c.get("parsedBody"));
		return c.json(service.restore(c.req.param("id"), expected_revision));
	});
	app.post("/api/memories/:id/confirm", (c) => {
		const { expected_revision } = revision.parse(c.get("parsedBody"));
		return c.json(service.confirmDraft(c.req.param("id"), expected_revision));
	});
	app.post("/api/links", (c) => c.json(service.link(parseBody(c.get("parsedBody")))));
	app.post("/api/reindex", async (c) => {
		const body = z
			.object({ limit: z.number().int().min(1).max(100).default(20) })
			.parse(c.get("parsedBody"));
		return c.json(await service.reindex(body.limit));
	});
	app.get("/api/replay", (c) => c.json(service.replay()));
	const assets: Record<string, string> = {
		"index.html": "text/html; charset=utf-8",
		"styles.css": "text/css; charset=utf-8",
		"app.js": "text/javascript; charset=utf-8",
		"dom.js": "text/javascript; charset=utf-8",
		"graph.js": "text/javascript; charset=utf-8",
		"curate.js": "text/javascript; charset=utf-8",
		"theme.js": "text/javascript; charset=utf-8",
		"pulse.js": "text/javascript; charset=utf-8",
		"tokens.css": "text/css; charset=utf-8",
		"layout.css": "text/css; charset=utf-8",
		"components.css": "text/css; charset=utf-8",
		"views.css": "text/css; charset=utf-8",
		"responsive.css": "text/css; charset=utf-8",
		"curate.css": "text/css; charset=utf-8",
		"themes.css": "text/css; charset=utf-8",
		"pulse.css": "text/css; charset=utf-8",
	};
	function readAsset(file: string) {
		return readFileSync(new URL(`../ui/${file}`, import.meta.url), "utf8");
	}
	app.get("/", (c) => c.redirect("/ui/"));
	app.get("/ui", (c) => c.redirect("/ui/"));
	app.get("/ui/", (c) =>
		c.text(readAsset("index.html"), 200, { "Content-Type": assets["index.html"]! }),
	);
	app.get("/ui/:asset", (c) => {
		const file = c.req.param("asset");
		const type = assets[file];
		return type ? c.text(readAsset(file), 200, { "Content-Type": type }) : c.notFound();
	});
	app.onError((error, c) =>
		c.json(
			{ error: redactText(error.message).value.slice(0, 200) },
			/revision|conflict|stale/i.test(error.message) ? 409 : 400,
		),
	);
	return app;
}
export async function startHttp(service: MemoryService, options: HttpOptions = {}) {
	const port = options.port ?? 3777;
	if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid HTTP port");
	const writeToken = options.writable
		? (options.writeToken ?? options.token ?? randomBytes(32).toString("base64url"))
		: undefined;
	const app = buildHttpApp(service, { ...options, writeToken });
	const httpServer = serveNode({ fetch: app.fetch, hostname: "127.0.0.1", port });
	const address = await new Promise<AddressInfo>((resolve, reject) => {
		const done = () => {
			const current = httpServer.address();
			if (current && typeof current !== "string") resolve(current);
			else reject(new Error("Could not bind loopback server"));
		};
		if (httpServer.listening) done();
		else {
			httpServer.once("listening", done);
			httpServer.once("error", reject);
		}
	});
	return {
		address: `http://127.0.0.1:${address.port}`,
		writeToken,
		close: () => {
			feeds.get(app)?.close();
			return new Promise<void>((resolve, reject) =>
				httpServer.close((error) => (error ? reject(error) : resolve())),
			);
		},
	};
}
