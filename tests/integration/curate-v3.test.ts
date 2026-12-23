import { it, expect } from "vitest";
import { createEmbedder, MemoryService, openDatabase, Repository } from "../../src/index.js";
import { buildHttpApp } from "../../src/http.js";
it("default read-only deny, token-gated edit/draft/graph/restore, optimistic revision", async () => {
	const db = openDatabase(":memory:");
	const service = new MemoryService(
		new Repository(db),
		createEmbedder({ provider: "disabled" }),
		":memory:",
	);
	const base = "http://127.0.0.1",
		token = "fixture-write-token-12345";
	const headers = { Host: "127.0.0.1" };
	const request = (
		app: ReturnType<typeof buildHttpApp>,
		method: string,
		path: string,
		body?: unknown,
		auth = false,
	) =>
		app.request(base + path, {
			method,
			headers: {
				...headers,
				...(body !== undefined ? { "Content-Type": "application/json" } : {}),
				...(auth ? { Authorization: `Bearer ${token}` } : {}),
			},
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
	try {
		const readOnly = buildHttpApp(service, { uiOnly: true });
		expect((await request(readOnly, "POST", "/api/memories", { content: "denied" })).status).toBe(
			405,
		);
		const app = buildHttpApp(service, { uiOnly: true, writable: true, writeToken: token });
		expect((await request(app, "POST", "/api/memories", { content: "denied" })).status).toBe(401);
		expect((await request(app, "GET", "/api/capabilities")).status).toBe(200);
		const response = await request(
			app,
			"POST",
			"/api/memories",
			{ content: "draft synthetic memory", title: "Draft", status: "draft", importance: 5 },
			true,
		);
		expect(response.status).toBe(201);
		const data = (await response.json()) as any;
		const id = data.id,
			rev = data.memory.revision;
		await expect(
			service.search({ query: "synthetic" }).then((r) => r.results),
		).resolves.toHaveLength(0);
		expect(
			(
				await request(
					app,
					"PATCH",
					`/api/memories/${id}`,
					{ content: "edited", expected_revision: rev + 1 },
					true,
				)
			).status,
		).toBe(409);
		expect(
			(
				await request(
					app,
					"PATCH",
					`/api/memories/${id}`,
					{ content: "edited synthetic draft", expected_revision: rev },
					true,
				)
			).status,
		).toBe(200);
		const confirmed = await request(
			app,
			"POST",
			`/api/memories/${id}/confirm`,
			{ expected_revision: rev + 1 },
			true,
		);
		expect(confirmed.status).toBe(200);
		const other = await service.store({ content: "Other decision", importance: 3 });
		expect(
			(
				await request(
					app,
					"POST",
					"/api/links",
					{ from_id: id, to_id: other.id, relation: "relates_to" },
					true,
				)
			).status,
		).toBe(200);
		const graph = await request(app, "GET", "/api/graph?limit=500&scope=project");
		expect(graph.status).toBe(200);
		expect(((await graph.json()) as any).edges).toHaveLength(1);
		const revision = service.detail(id).memory!.revision;
		expect(
			(await request(app, "DELETE", `/api/memories/${id}`, { expected_revision: revision }, true))
				.status,
		).toBe(200);
		expect(service.detail(id).memory?.deleted_at).not.toBeNull();
		const restore = await request(
			app,
			"POST",
			`/api/memories/${id}/restore`,
			{ expected_revision: service.detail(id).memory!.revision },
			true,
		);
		expect(restore.status).toBe(200);
		expect(service.detail(id).memory?.deleted_at).toBeNull();
		expect(
			(
				await app.request(base + "/api/memories", {
					method: "POST",
					headers: {
						...headers,
						"Content-Type": "application/json",
						Origin: "https://not.localhost.example",
						Authorization: `Bearer ${token}`,
					},
					body: JSON.stringify({ content: "cross origin" }),
				})
			).status,
		).toBe(403);
	} finally {
		await service.embedder.close();
		db.close();
	}
});
