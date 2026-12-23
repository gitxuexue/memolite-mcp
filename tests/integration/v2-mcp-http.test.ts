import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { openDatabase, Repository, MemoryService } from "../../src/index.js";
import { startHttp, buildHttpApp } from "../../src/http.js";
import type { Embedder } from "../../src/engine/embedder.js";

const off: Embedder = {
	model: "none",
	status: "disabled",
	embed: async () => null,
	close: async () => {},
};
let db: ReturnType<typeof openDatabase>;
let service: MemoryService;
beforeEach(() => {
	db = openDatabase(":memory:");
	service = new MemoryService(new Repository(db), off, ":memory:");
});
afterEach(() => db.close());

describe("real MCP v2 / workbench HTTP", () => {
	it("concurrent stateless v2 clients share only explicit knowledge and get their own responses", async () => {
		const server = await startHttp(service, { port: 0, token: "test-strong-token-12345" });
		const header = { Authorization: "Bearer test-strong-token-12345" };
		const a = new Client({ name: "client-a", version: "1" });
		const b = new Client({ name: "client-b", version: "1" });
		try {
			await Promise.all([
				a.connect(
					new StreamableHTTPClientTransport(new URL(server.address + "/mcp"), {
						requestInit: { headers: header },
					}),
				),
				b.connect(
					new StreamableHTTPClientTransport(new URL(server.address + "/mcp"), {
						requestInit: { headers: header },
					}),
				),
			]);
			const [one, two] = await Promise.all([
				a.callTool({
					name: "memory_store",
					arguments: { content: "alpha-cache synthetic scoped decision", namespace: "alpha" },
				}),
				b.callTool({
					name: "memory_store",
					arguments: { content: "beta-cache synthetic scoped decision", namespace: "beta" },
				}),
			]);
			expect(one.isError).not.toBe(true);
			expect(two.isError).not.toBe(true);
			const [r1, r2] = await Promise.all([
				a.callTool({ name: "memory_search", arguments: { query: "cache", namespace: "alpha" } }),
				b.callTool({ name: "memory_search", arguments: { query: "cache", namespace: "beta" } }),
			]);
			expect(JSON.stringify(r1)).toContain("alpha");
			expect(JSON.stringify(r1)).not.toContain("beta-cache");
			expect(JSON.stringify(r2)).toContain("beta");
			expect(JSON.stringify(r2)).not.toContain("alpha-cache");
			expect((await fetch(server.address + "/api/stats")).status).toBe(401);
			expect((await fetch(server.address + "/api/stats", { headers: header })).status).toBe(200);
			expect(
				(
					await fetch(server.address + "/api/stats", {
						headers: { ...header, Origin: "https://hostile.example" },
					})
				).status,
			).toBe(403);
		} finally {
			await a.close();
			await b.close();
			await server.close();
		}
	}, 20000);
	it("workbench API restricts host/origin and does not mutate counters on search", async () => {
		const memory = await service.store({ content: "public synthetic fixture", importance: 5 });
		const app = buildHttpApp(service, { uiOnly: true });
		const origin = "http://127.0.0.1";
		const denied = await app.request(origin + "/api/stats", {
			headers: { Host: "attacker.example" },
		});
		expect(denied.status).toBe(403);
		const page = await app.request(origin + "/ui/", { headers: { Host: "127.0.0.1" } });
		expect(page.status).toBe(200);
		expect(page.headers.get("content-security-policy")).toContain("script-src 'self'");
		const resp = await app.request(origin + "/api/search", {
			method: "POST",
			headers: { Host: "127.0.0.1", "Content-Type": "application/json" },
			body: JSON.stringify({ query: "synthetic", touch: true }),
		});
		expect(resp.status).toBe(200);
		expect(((await resp.json()) as any).results[0].id).toBe(memory.id);
		expect(service.detail(memory.id).memory?.access_count).toBe(0);
		expect((await app.request(origin + "/mcp", { headers: { Host: "127.0.0.1" } })).status).toBe(
			404,
		);
	});
});
