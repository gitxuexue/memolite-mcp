import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { resolve } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const dir = mkdtempSync(join(tmpdir(), "memolite-demo-"));
const db = join(dir, "demo.db");
const scenes = [];
async function session(callback) {
	const c = new Client({ name: "memolite-demo", version: "1.0.0" });
	await c.connect(
		new StdioClientTransport({
			command: process.execPath,
			args: [resolve("dist/cli.js"), "--db", db, "--no-embedding"],
			stderr: "pipe",
		}),
	);
	try {
		await callback(async (name, args) => {
			const r = await c.callTool({ name, arguments: args });
			if (r.isError || !r.structuredContent) throw Error("MCP result error");
			return r.structuredContent;
		});
	} finally {
		await c.close();
	}
}
try {
	await session(async (call) => {
		const a = await call("memory_store", {
			content: "Use atomic SQLite transactions for migrations.",
			category: "architecture",
			importance: 4,
			tags: ["sqlite", "migration"],
		});
		scenes.push({
			headline: "Store a durable fact",
			call: "memory_store",
			detail: "Use atomic SQLite transactions for migrations.",
			result: a.action,
			id: a.id.slice(0, 8),
			category: a.memory.category,
		});
		const b = await call("memory_store", {
			content: "Use atomic SQLite transactions for migrations.",
			category: "architecture",
			tags: ["wal"],
		});
		scenes.push({
			headline: "No duplicate clutter",
			call: "memory_store",
			detail: "Same fact, another tag",
			result: b.action,
			id: b.id.slice(0, 8),
			category: b.memory.category,
		});
	});
	await session(async (call) => {
		const r = await call("memory_search", {
			query: "SQLite migrations",
			scope: "project",
			detail: "full",
		});
		scenes.push({
			headline: "New session. Same memory.",
			call: "memory_search",
			detail: "Query: SQLite migrations",
			result: r.mode,
			content: r.results[0].content,
			id: r.results[0].id.slice(0, 8),
		});
		const s = await call("memory_stats", {});
		scenes.push({
			headline: "Local, transparent, portable.",
			call: "memory_stats",
			detail: "Actual persisted SQLite records",
			result: String(s.total) + " memory",
			embedding: s.embedding_status,
			bytes: s.db_bytes,
		});
	});
	process.stdout.write(JSON.stringify(scenes, null, 2) + "\n");
} finally {
	rmSync(dir, { recursive: true, force: true });
}
