import { describe, expect, it, vi } from "vitest";
import { embeddingEndpoint } from "../../src/embeddings/http-backend.js";
import { QueuedEmbeddingProvider } from "../../src/embeddings/queued-provider.js";
import { createEmbedder, LocalEmbedder } from "../../src/engine/embedder.js";
import type { EmbeddingBackend } from "../../src/ports/embedding.js";

const vector = () => Float32Array.of(3, 4);
const backend = (
	infer: EmbeddingBackend["infer"] = async (texts) => texts.map(vector),
): EmbeddingBackend => ({
	start: async () => {},
	infer,
	close: async () => {},
});

describe("embedding resilience", () => {
	it("starts lazily and signals readiness without polling or blocking keyword search", async () => {
		let finish!: () => void;
		const slow = backend();
		slow.start = () =>
			new Promise<void>((resolve) => {
				finish = resolve;
			});
		const provider = new QueuedEmbeddingProvider("test", "mock", () => slow);
		try {
			expect(await provider.embed("initial lexical request")).toBeNull();
			expect(provider.status).toBe("loading");
			expect(await provider.ready(2)).toBe(false);
			const waiting = provider.ready(1_000);
			finish();
			expect(await waiting).toBe(true);
			expect([...((await provider.embed("semantic request")) ?? [])]).toEqual([
				expect.closeTo(0.6),
				expect.closeTo(0.8),
			]);
		} finally {
			await provider.close();
		}
	});

	it("microbatches requests, preserves order, never exceeds the 64-ticket budget", async () => {
		const batches: string[][] = [];
		let concurrent = 0;
		let peak = 0;
		const provider = new QueuedEmbeddingProvider(
			"test",
			"mock",
			() =>
				backend(async (texts) => {
					concurrent++;
					peak = Math.max(peak, concurrent);
					batches.push([...texts]);
					await new Promise((resolve) => setTimeout(resolve, 2));
					concurrent--;
					return texts.map((text) => Float32Array.of(Number(text), 1));
				}),
			{ maxBatch: 8, batchDelayMs: 2 },
		);
		try {
			expect(await provider.ready()).toBe(true);
			const results = await Promise.all(
				Array.from({ length: 70 }, (_, index) => provider.embed(String(index + 1))),
			);
			expect(results.slice(0, 64).every(Boolean)).toBe(true);
			expect(results.slice(64)).toEqual(Array(6).fill(null));
			expect(results[0]?.[0]).toBeCloseTo(1 / Math.sqrt(2));
			expect(results[63]?.[0]).toBeCloseTo(64 / Math.sqrt(4097));
			expect(batches).toHaveLength(8);
			expect(batches.every((batch) => batch.length <= 8)).toBe(true);
			expect(peak).toBe(1);
			expect(provider.diagnostics().queueRejected).toBe(6);
			expect(provider.diagnostics().queued).toBe(0);
		} finally {
			await provider.close();
		}
	});

	it("recovers after consecutive timeouts with cooldown and redacted diagnostics", async () => {
		let attempts = 0;
		let closed = 0;
		let recovery = false;
		const provider = new QueuedEmbeddingProvider(
			"test",
			"mock",
			() => {
				attempts++;
				return {
					start: async () => {},
					infer: async (texts, signal) => {
						if (recovery) return texts.map(vector);
						return new Promise<never>((_, reject) => {
							signal.addEventListener(
								"abort",
								() => reject(new Error("Bearer secret-test-token")),
								{ once: true },
							);
						});
					},
					close: async () => {
						closed++;
					},
				};
			},
			{
				inferenceTimeout: 8,
				failureThreshold: 3,
				cooldownMs: 50,
				maxCooldownMs: 200,
				batchDelayMs: 0,
			},
		);
		try {
			for (let index = 0; index < 3; index++) {
				expect(await provider.ready(100)).toBe(true);
				expect(await provider.embed("client-private-content")).toBeNull();
				await vi.waitFor(() => expect(provider.status).toBe(index < 2 ? "idle" : "degraded"), {
					timeout: 100,
					interval: 1,
				});
			}
			expect(attempts).toBe(3);
			expect(closed).toBe(3);
			expect(provider.diagnostics().lastError?.code).toBe("timeout");
			expect(JSON.stringify(provider.diagnostics())).not.toMatch(
				/secret-test-token|client-private-content/,
			);
			expect(await provider.embed("during cooldown")).toBeNull();
			expect(attempts).toBe(3);
			recovery = true;
			await new Promise((resolve) => setTimeout(resolve, 60));
			expect(await provider.ready(100)).toBe(true);
			expect(await provider.embed("recovered")).not.toBeNull();
			expect(attempts).toBe(4);
			expect(provider.diagnostics().consecutiveFailures).toBe(0);
			expect(provider.diagnostics().lastError).toBeNull();
		} finally {
			await provider.close();
		}
	});

	it("rejects provider dimension drift and releases work when closing", async () => {
		let result = vector();
		const provider = new QueuedEmbeddingProvider(
			"test",
			"mock",
			() => backend(async (texts) => texts.map(() => result)),
			{
				batchDelayMs: 5,
			},
		);
		expect(await provider.ready()).toBe(true);
		expect(await provider.embed("first")).not.toBeNull();
		result = Float32Array.of(1, 2, 3);
		expect(await provider.embed("drift")).toBeNull();
		expect(provider.diagnostics().lastError?.code).toBe("invalid_output");
		await provider.close();
		expect(await provider.embed("closed")).toBeNull();
		expect(provider.status).toBe("unavailable");

		const queued = new QueuedEmbeddingProvider("test", "mock", () => backend(), {
			batchDelayMs: 100,
		});
		expect(await queued.ready()).toBe(true);
		const pending = queued.embed("pending");
		await queued.close();
		expect(await pending).toBeNull();
	});

	it("keeps old disabled LocalEmbedder behavior and never initializes a worker", async () => {
		const off = new LocalEmbedder(undefined, true);
		expect(off.status).toBe("disabled");
		expect(await off.ready()).toBe(false);
		expect(await off.embed("a")).toBeNull();
		expect(await off.embedBatch(["a", "b"])).toEqual([null, null]);
		await off.close();
		expect(off.status).toBe("disabled");
	});
});

describe("explicit HTTP embedding providers", () => {
	it("requires explicit remote HTTPS opt-in, rejects remote plaintext and arbitrary URL credentials", () => {
		const base = { provider: "ollama" as const, model: "model" };
		expect(() => embeddingEndpoint({ ...base, baseUrl: "https://models.example" })).toThrow(
			/configuration/i,
		);
		expect(() =>
			embeddingEndpoint({
				...base,
				baseUrl: "http://models.example",
				allowRemote: true,
			}),
		).toThrow(/configuration/i);
		expect(() =>
			embeddingEndpoint({
				...base,
				baseUrl: "https://models.example",
				allowRemote: true,
				offline: true,
			}),
		).toThrow(/configuration/i);
		expect(() =>
			embeddingEndpoint({
				...base,
				baseUrl: "https://user:secret@models.example",
				allowRemote: true,
			}),
		).toThrow(/configuration/i);
		expect(() =>
			embeddingEndpoint({
				...base,
				baseUrl: "https://models.example?key=secret",
				allowRemote: true,
			}),
		).toThrow(/configuration/i);
		expect(embeddingEndpoint({ ...base, baseUrl: "http://127.0.0.1:11434" }).pathname).toBe(
			"/api/embed",
		);
		expect(embeddingEndpoint({ ...base, baseUrl: "http://[::1]:11434" }).hostname).toBe("[::1]");
		expect(
			embeddingEndpoint({
				...base,
				baseUrl: "https://models.example",
				allowRemote: true,
			}).pathname,
		).toBe("/api/embed");
	});

	it("uses Ollama batch endpoint and never probes or sends credentials by default", async () => {
		const requests: Array<{ url: string; init: RequestInit }> = [];
		const fetcher = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
			requests.push({ url: String(input), init: init ?? {} });
			return new Response(
				JSON.stringify({
					embeddings: [
						[3, 4],
						[0, 1],
					],
				}),
				{ status: 200 },
			);
		}) as typeof fetch;
		const provider = createEmbedder({
			provider: "ollama",
			fetcher,
			batchDelayMs: 5,
		});
		try {
			expect(await provider.ready()).toBe(true);
			expect(requests).toHaveLength(0);
			const [a, b] = await provider.embedBatch(["one", "two"]);
			expect(a?.[0]).toBeCloseTo(0.6);
			expect(b?.[1]).toBe(1);
			expect(requests).toHaveLength(1);
			expect(requests[0]?.url).toBe("http://127.0.0.1:11434/api/embed");
			expect(requests[0]?.init.redirect).toBe("error");
			expect(requests[0]?.init.headers).toEqual({
				"content-type": "application/json",
			});
			expect(JSON.parse(String(requests[0]?.init.body))).toEqual({
				model: "nomic-embed-text",
				input: ["one", "two"],
			});
		} finally {
			await provider.close();
		}
	});

	it("reorders OpenAI-compatible output, isolates endpoint/model identity and hides error payloads", async () => {
		let fail = false;
		const fetcher = vi.fn(async (_input: URL | RequestInfo, init?: RequestInit) => {
			expect(init?.redirect).toBe("error");
			expect(init?.headers).toMatchObject({
				authorization: "Bearer fake-key-not-a-real-secret",
			});
			return fail
				? new Response("provider reflected fake-key-not-a-real-secret and private-input", {
						status: 401,
					})
				: new Response(
						JSON.stringify({
							data: [
								{ index: 1, embedding: [0, 1] },
								{ index: 0, embedding: [1, 0] },
							],
						}),
					);
		}) as typeof fetch;
		const provider = createEmbedder({
			provider: "openai-compat",
			baseUrl: "https://models.example/v1",
			model: "shared-name",
			apiKey: "fake-key-not-a-real-secret",
			allowRemote: true,
			fetcher,
		});
		const other = createEmbedder({
			provider: "openai-compat",
			baseUrl: "http://127.0.0.1:1234/v1",
			model: "shared-name",
			fetcher,
		});
		try {
			expect(provider.model).not.toBe(other.model);
			expect(provider.model).not.toContain("models.example");
			const [a, b] = await provider.embedBatch(["first", "second"]);
			expect(Array.from(a ?? [])).toEqual([1, 0]);
			expect(Array.from(b ?? [])).toEqual([0, 1]);
			fail = true;
			expect(await provider.embed("private-input")).toBeNull();
			expect(provider.diagnostics().lastError?.code).toBe("http_response");
			expect(JSON.stringify(provider.diagnostics())).not.toMatch(
				/fake-key-not-a-real-secret|private-input|models\.example/,
			);
		} finally {
			await provider.close();
			await other.close();
		}
	});
});
