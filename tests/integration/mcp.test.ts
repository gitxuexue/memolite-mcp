import { it, expect } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { resolve } from "node:path";
it("real stdio MCP lifecycle and portable local data", async () => {
	const c = new Client({ name: "memolite-tests", version: "1.0.0" });
	const t = new StdioClientTransport({
		command: process.execPath,
		args: [resolve("dist/cli.js"), "--db", ":memory:", "--no-embedding"],
		stderr: "pipe",
	});
	await c.connect(t);
	try {
		const tools = await c.listTools();
		expect(tools.tools.map((t) => t.name)).toEqual(
			expect.arrayContaining([
				"memory_store",
				"memory_search",
				"memory_update",
				"memory_delete",
				"memory_list",
				"memory_stats",
				"memory_reindex",
				"memory_history",
			]),
		);
		const call = async (name: string, args: Record<string, unknown>) => {
			const r = await c.callTool({ name, arguments: args });
			expect(r.isError).not.toBe(true);
			return r.structuredContent as any;
		};
		const a = await call("memory_store", {
			content: "The module uses SQLite WAL",
			category: "architecture",
		});
		expect(a.action).toBe("created");
		const found = await call("memory_search", { query: "SQLite WAL" });
		expect(found.results[0].id).toBe(a.id);
		expect(found.mode).toBe("keyword");
		expect(
			(await call("memory_update", { id: a.id, content: "Use consistent backups" })).memory
				.revision,
		).toBe(2);
		expect((await call("memory_stats", {})).total).toBe(1);
		expect((await c.listResources()).resources.some((r) => r.uri === "memory://recent")).toBe(true);
		expect(JSON.stringify(await c.readResource({ uri: "memory://recent" }))).toContain(
			"consistent backups",
		);
		expect((await call("memory_delete", { id: a.id })).deleted).toBe(true);
		expect((await call("memory_stats", {})).total).toBe(0);
	} finally {
		await c.close();
	}
}, 20000);
