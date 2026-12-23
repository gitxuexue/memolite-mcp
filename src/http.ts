import { readFileSync } from "node:fs";
import { timingSafeEqual } from "node:crypto";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/server";
import { createMcpHonoApp } from "@modelcontextprotocol/hono";
import { serve as serveNode } from "@hono/node-server";
import type { AddressInfo } from "node:net";
import { buildServer } from "./server.js";
import type { Hono } from "hono";
import type { MemoryService } from "./engine/memory-service.js";
import { redactText } from "./plugins/secret-redactor.js";

export interface HttpOptions {
	port?: number;
	token?: string;
	uiOnly?: boolean;
}
function equalSecret(a: string, b: string) {
	const left = Buffer.from(a),
		right = Buffer.from(b);
	return left.length === right.length && timingSafeEqual(left, right);
}

export function buildHttpApp(service: MemoryService, options: HttpOptions = {}) {
	if (options.token && options.token.length < 16)
		throw new Error("HTTP token must be at least 16 characters");
	const app = createMcpHonoApp({
		host: "127.0.0.1",
		maxRequestBodySize: 256 * 1024,
	}) as unknown as Hono<{ Variables: { parsedBody: unknown } }>;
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
	app.use("/api/*", async (c, next) => {
		if (
			options.token &&
			!equalSecret(c.req.header("Authorization") ?? "", `Bearer ${options.token}`)
		)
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
	app.get("/api/stats", (c) => c.json(service.stats()));
	app.get("/api/memories", (c) => {
		const limit = Math.min(50, Math.max(1, Number(c.req.query("limit") ?? 20) || 20));
		return c.json(service.list({ limit, include_superseded: true, include_expired: true }));
	});
	app.get("/api/memories/:id", (c) => {
		const result = service.detail(c.req.param("id"));
		return result.memory ? c.json(result) : c.json({ error: "Memory not found" }, 404);
	});
	app.get("/api/graph", (c) => c.json(service.graph()));
	app.post("/api/search", async (c) => {
		const body = c.get("parsedBody") as Record<string, unknown>;
		if (!body || typeof body !== "object" || Array.isArray(body))
			return c.json({ error: "Invalid search body" }, 400);
		return c.json(await service.search({ ...body, touch: false }));
	});
	app.get("/api/replay", (c) => c.json(service.replay()));
	const assets: Record<string, string> = {
		"index.html": "text/html; charset=utf-8",
		"styles.css": "text/css; charset=utf-8",
		"app.js": "text/javascript; charset=utf-8",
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
	app.onError((error, c) => c.json({ error: redactText(error.message).value.slice(0, 200) }, 400));
	return app;
}
export async function startHttp(service: MemoryService, options: HttpOptions = {}) {
	const port = options.port ?? 3777;
	if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid HTTP port");
	const app = buildHttpApp(service, options);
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
		close: () =>
			new Promise<void>((resolve, reject) =>
				httpServer.close((error) => (error ? reject(error) : resolve())),
			),
	};
}
