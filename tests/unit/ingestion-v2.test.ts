import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { openDatabase } from "../../src/db/client.js";
import { Repository } from "../../src/db/repository.js";
import { LocalEmbedder } from "../../src/engine/embedder.js";
import { MemoryService } from "../../src/engine/memory-service.js";
import { execFileSync } from "node:child_process";
import {
	mkdir,
	lstat,
	mkdtemp,
	readFile,
	realpath,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	buildMarkdownExport,
	type DistillRequest,
	distillSession,
	extractCommitMemories,
	installGitCaptureHook,
	renderGitCaptureHook,
	type MarkdownEdge,
	type MarkdownMemory,
	markdownMemoryDigest,
	parseMarkdownImport,
	planMarkdownImport,
	readApprovedRules,
	readMarkdownImport,
	writeMarkdownExport,
} from "../../src/ingestion/index.js";
import {
	redactInput,
	redactText,
	SecretRedactionError,
} from "../../src/plugins/secret-redactor.js";

const fakeGithub = `ghp_${"Ab0xYz9".repeat(6)}`;
const fakeOpenAI = `sk-proj-${"Ab1Xy9".repeat(5)}`;
const fakeAnthropic = `sk-ant-api03-${"Ab1Xy9".repeat(5)}`;
const fakeAWS = "AKIA" + "ABCD1234EFGH5678";
const fakeJWT = "eyJ" + "ABCDEFGH" + "." + "abcdefgh1234" + "." + "1234abcDEFGH";
const fakeSigningToken = `ghs_123456_eyJABCDEFGH.${"abc123".repeat(100)}.123abcABC`;
const fakePEM =
	"-----BEGIN RSA PRIVATE KEY-----\n" + "FAKE-KEY-PAYLOAD\n" + "-----END RSA PRIVATE KEY-----";

async function inTemp<T>(task: (dir: string) => Promise<T>): Promise<T> {
	const path = await mkdtemp(join(tmpdir(), "memolite-ingestion-test-"));
	try {
		return await task(path);
	} finally {
		await rm(path, { recursive: true, force: true });
	}
}

describe("SecretRedactor", () => {
	it("scrubs multiline private blocks, known credentials, bearer tokens, and PEM", () => {
		const secrets = [
			fakeGithub,
			fakeOpenAI,
			fakeAnthropic,
			fakeAWS,
			fakeJWT,
			fakeSigningToken,
			fakePEM,
			"postgres://user:fakeP4ssword!@localhost/test",
			"Bearer abc1234567zyx",
		];
		const input = `${secrets.join("\n")}\n<private>hidden outer <private>hidden inner</private>hidden tail</private> public sentence <private>unclosed`;
		const result = redactText(input);
		for (const secret of secrets) expect(result.value).not.toContain(secret);
		for (const hidden of [
			"hidden outer",
			"hidden inner",
			"hidden tail",
			"unclosed",
			"fakeP4ssword!",
		])
			expect(result.value).not.toContain(hidden);
		expect(result.value).toContain("public sentence");
		expect(result.value).toContain("postgres://user:[REDACTED:URI_PASSWORD]@localhost/test");
		expect(
			result.warnings.some((warning) => warning.type === "PRIVATE" && warning.count === 2),
		).toBe(true);
		expect(JSON.stringify(result.warnings)).not.toContain("hidden");
	});

	it("redacts metadata and explicit credential fields without treating Git IDs as passwords", () => {
		const sha = "0123456789abcdef0123456789abcdef01234567";
		const input = {
			title: `Credential ${fakeGithub}`,
			content: `token="mT4v4R8aQ3P9c7S2Z1fX" and commit ${sha}`,
			tags: [fakeOpenAI, "normal"],
			source_ref: `git:${sha}`,
			metadata: {
				password: "short plain value",
				file_path: fakeAWS,
				authorization: "short secret",
			},
		};
		const result = redactInput(input);
		expect(JSON.stringify(result.value)).not.toContain("mT4v4R8aQ3P9c7S2Z1fX");
		expect(result.value.content).toContain("[REDACTED:CREDENTIAL_ASSIGNMENT]");
		expect(result.value.source_ref).toBe(`git:${sha}`);
		expect(result.value.metadata.password).toBe("[REDACTED:CREDENTIAL_FIELD]");
		expect(result.value.metadata.authorization).toBe("[REDACTED:CREDENTIAL_FIELD]");
		expect(result.value.metadata.file_path).toContain("[REDACTED:AWS_ACCESS_KEY]");
		expect(result.value.tags[1]).toBe("normal");
		expect(JSON.stringify(result.warnings)).not.toContain(fakeAWS);
		expect(redactInput(result.value).warnings).toHaveLength(0);
	});

	it("can refuse writes and never echo credential values in messages", () => {
		try {
			redactInput({ metadata: { secret: fakeGithub } }, "reject");
			throw new Error("Expected secret detection");
		} catch (error) {
			expect(error).toBeInstanceOf(SecretRedactionError);
			expect(String(error)).not.toContain(fakeGithub);
		}
		expect(() => redactInput({ [fakeAWS]: "value" })).toThrow(SecretRedactionError);
		expect(redactText("token=API_TOKEN password=changeme").warnings).toHaveLength(0);
	});
});

describe("deterministic capture", () => {
	it("extracts only explicit commit markers, redacting private spans before line parsing", () => {
		const sha = "0123456789abcdef0123456789abcdef01234567";
		const result = extractCommitMemories({
			sha,
			message: `Unmarked subject\nADR: Use SQLite WAL\n<private>\nLESSON: confidential text\n</private>\nPITFALL: Avoid token ${fakeGithub}`,
		});
		expect(result.memories).toHaveLength(2);
		expect(result.memories[0]?.category).toBe("architecture");
		expect(result.memories[0]?.git_commit).toBe(sha);
		expect(result.memories[1]?.category).toBe("pitfall");
		expect(result.memories[1]?.content).toContain("[REDACTED:GITHUB_TOKEN]");
		expect(JSON.stringify(result)).not.toContain("confidential text");
		expect(JSON.stringify(result)).not.toContain(fakeGithub);
		expect(() => extractCommitMemories({ sha: "bad", message: "ADR: test" })).toThrow();
	});

	it("only imports allowlisted rule files; rejects traversal before reads", () =>
		inTemp(async (root) => {
			await writeFile(
				join(root, "AGENTS.md"),
				"# Rules\n\nUse lint.\n\n<private>\nNever export me\n</private>\n\nPrefer tests.",
			);
			await writeFile(join(root, "secret.env"), fakeGithub);
			const result = await readApprovedRules(root, ["AGENTS.md", "CLAUDE.md"]);
			expect(result.files).toEqual(["AGENTS.md"]);
			expect(result.memories[0]?.content).toContain("Prefer tests.");
			expect(JSON.stringify(result)).not.toContain("Never export me");
			await expect(readApprovedRules(root, ["secret.env"])).rejects.toThrow(/approved/);
			await expect(readApprovedRules(root, ["../AGENTS.md"])).rejects.toThrow(/approved/);
		}));

	it.skipIf(process.platform === "win32")("rejects rule symlinks", () =>
		inTemp(async (root) => {
			await writeFile(join(root, "other.txt"), "outside rule");
			await symlink(join(root, "other.txt"), join(root, "AGENTS.md"));
			await expect(readApprovedRules(root, ["AGENTS.md"])).rejects.toThrow(/Symbolic links/);
		}),
	);
});

const first: MarkdownMemory = {
	id: "11111111-1111-4111-8111-111111111111",
	scope: "project",
	importance: 5,
	category: "architecture",
	tags: ["sqlite", "中文"],
	title: "SQLite lifecycle",
	content: "Use WAL.\n\n---\n正文 preserves markdown.",
	namespace: "repo",
	source_ref: "rule:AGENTS.md#1",
	valid_from: 100,
	confidence: 0.9,
};
const second: MarkdownMemory = {
	id: "22222222-2222-4222-8222-222222222222",
	namespace: "repo",
	scope: "project",
	importance: 4,
	category: "pitfall",
	tags: ["migration"],
	content: "Avoid destructive migrations.",
};
const edge: MarkdownEdge = {
	from_id: first.id,
	to_id: second.id,
	type: "relates_to",
};

describe("Git-friendly project-only Markdown sync", () => {
	it("canonicalizes missing storage defaults and preserves the selected superseding relation", () => {
		expect(markdownMemoryDigest(second)).toBe(
			markdownMemoryDigest({ ...second, title: second.content, confidence: 1 }),
		);
		const third: MarkdownMemory = {
			...second,
			id: "33333333-3333-4333-8333-333333333333",
			content: "Third decision",
		};
		const old = { ...second, superseded_by: first.id };
		const relations: MarkdownEdge[] = [
			{ from_id: first.id, to_id: second.id, type: "supersedes" },
			{ from_id: third.id, to_id: second.id, type: "supersedes" },
		];
		const imported = parseMarkdownImport(buildMarkdownExport([first, old, third], relations).files);
		expect(imported.memories.find((memory) => memory.id === second.id)?.superseded_by).toBe(
			first.id,
		);
		expect(imported.edges.at(-1)?.from_id).toBe(first.id);
		const crossNamespace = buildMarkdownExport([first, { ...second, namespace: "other" }], [edge]);
		expect(() => parseMarkdownImport(crossNamespace.files)).toThrow(/namespaces/);
	});

	it("preserves all exported fields, body, edges and idempotence; excludes private or secret data", () => {
		const global = {
			...second,
			id: "33333333-3333-4333-8333-333333333333",
			scope: "global" as const,
		};
		const secret = {
			...second,
			id: "44444444-4444-4444-8444-444444444444",
			title: fakeGithub,
		};
		const low = {
			...second,
			id: "55555555-5555-4555-8555-555555555555",
			importance: 2,
		};
		const exported = buildMarkdownExport(
			[first, second, global, secret, low],
			[edge, { ...edge, to_id: global.id }],
		);
		expect(exported.files).toHaveLength(2);
		expect(exported.excluded).toEqual({
			privateScope: 1,
			probableSecret: 1,
			belowImportance: 1,
			deleted: 0,
		});
		expect(exported.edges).toBe(1);
		const json = JSON.stringify(exported);
		expect(json).not.toContain(fakeGithub);
		expect(json).not.toContain(global.id);
		const imported = parseMarkdownImport(exported.files);
		expect(imported.memories).toEqual([first, second]);
		expect(imported.edges).toEqual([edge]);
		expect(markdownMemoryDigest(imported.memories[0]!)).toBe(markdownMemoryDigest(first));
		expect(planMarkdownImport(imported, []).create).toHaveLength(2);
		expect(planMarkdownImport(imported, [first, second]).unchanged).toHaveLength(2);
		expect(planMarkdownImport(imported, [{ ...first, content: "manual edit" }]).conflicts).toEqual([
			first,
		]);
	});

	it("writes only fixed-directory UUID files, preserves existing edits, and round-trips files", () =>
		inTemp(async (root) => {
			const { files } = buildMarkdownExport([first, second], [edge]);
			const written = await writeMarkdownExport(root, files);
			expect(written.written.length).toBe(2);
			const again = await writeMarkdownExport(root, files);
			expect(again.unchanged.length).toBe(2);
			expect(await readMarkdownImport(root)).toEqual({
				memories: [first, second],
				edges: [edge],
			});
			const updated = buildMarkdownExport([{ ...first, content: "new text" }, second], [edge]);
			const preserve = await writeMarkdownExport(root, updated.files);
			expect(preserve.conflicts).toEqual([`${first.id}.md`]);
			expect(
				await readFile(join(root, ".memolite", "memories", `${first.id}.md`), "utf8"),
			).toContain(first.content);
			const replace = await writeMarkdownExport(root, updated.files, {
				replaceExisting: true,
			});
			expect(replace.written).toEqual([`${first.id}.md`]);
			const parsed = await readMarkdownImport(root);
			expect(parsed.memories[0]?.content).toBe("new text");
		}));

	it("rejects malicious filenames, incoming credentials, missing references, and duplicate fields", () => {
		const file = buildMarkdownExport([first, second], [edge]).files[0]!;
		expect(() => parseMarkdownImport([{ ...file, name: "../traversal.md" }])).toThrow();
		expect(() => parseMarkdownImport([{ ...file, text: file.text + fakeGithub }])).toThrow(
			SecretRedactionError,
		);
		expect(() => parseMarkdownImport([file])).toThrow(/missing memory/);
		const single = buildMarkdownExport([first], []).files[0]!;
		expect(() =>
			parseMarkdownImport([
				{
					...single,
					text: single.text.replace("importance: 5", "importance: 5\nimportance: 1"),
				},
			]),
		).toThrow(/duplicate/);
	});

	it.skipIf(process.platform === "win32")("rejects a symlinked sync directory", () =>
		inTemp(async (root) => {
			await mkdir(join(root, "target"));
			await symlink(join(root, "target"), join(root, ".memolite"));
			const { files } = buildMarkdownExport([first], []);
			await expect(writeMarkdownExport(root, files)).rejects.toThrow(/real directory/);
		}),
	);
});

describe("opt-in local session distillation", () => {
	const options = {
		enabled: true,
		model: "qwen2.5:7b",
		maxTokensPerSession: 4000,
		transcript: "Architectural decision: use WAL.",
	};
	const output = JSON.stringify({
		memories: [
			{
				title: "WAL",
				content: "Use WAL with SQLite.",
				category: "architecture",
				importance: 4,
				tags: ["sqlite"],
			},
		],
	});

	it("does zero work until explicitly enabled and rejects remote endpoints", async () => {
		const transport = vi.fn(async () => ({
			message: { content: output },
			prompt_eval_count: 200,
			eval_count: 50,
		}));
		await expect(distillSession({ ...options, enabled: false }, transport)).rejects.toThrow(
			/disabled/,
		);
		await expect(
			distillSession({ ...options, endpoint: "https://example.com" }, transport),
		).rejects.toThrow(/loopback/);
		expect(transport).not.toHaveBeenCalled();
	});

	it("makes one budget-bounded, redacted request and reports actual provider counts", async () => {
		const transport = vi.fn(async (_request: DistillRequest) => ({
			message: { content: output },
			prompt_eval_count: 1500,
			eval_count: 50,
		}));
		const result = await distillSession(
			{ ...options, transcript: `${fakeGithub} ${"测试".repeat(3000)}` },
			transport,
		);
		const request = transport.mock.calls[0]?.[0] as unknown;
		expect(transport).toHaveBeenCalledOnce();
		const wire = JSON.stringify(request);
		expect(wire).not.toContain(fakeGithub);
		expect(wire).toContain("[REDACTED:GITHUB_TOKEN]");
		expect(result.audit.requestedOutputLimit).toBe(768);
		expect(
			result.audit.estimatedInputUpperBound + result.audit.requestedOutputLimit,
		).toBeLessThanOrEqual(4000);
		expect(result.audit.truncated).toBe(true);
		expect(result.audit.totalReportedTokens).toBe(1550);
		expect(result.memories[0]?.confidence).toBe(0.75);
	});

	it("rejects missing/over-budget reported usage without retry", async () => {
		const transport = vi.fn(async () => ({
			message: { content: output },
			prompt_eval_count: 3900,
			eval_count: 500,
		}));
		await expect(distillSession(options, transport)).rejects.toThrow(/budget/);
		expect(transport).toHaveBeenCalledOnce();
	});
});

describe("built-in loopback transport", () => {
	it("makes a real bounded JSON request to a local fixture without following redirects", async () => {
		let requests = 0;
		let redirect = false;
		let payload = "";
		const server = createServer((request, response) => {
			requests++;
			if (redirect) {
				response.writeHead(302, { location: "/unexpected" }).end();
				return;
			}
			if (request.url !== "/api/chat" || request.method !== "POST") {
				response.writeHead(400).end();
				return;
			}
			request.setEncoding("utf8");
			request.on("data", (chunk) => (payload += chunk));
			request.on("end", () => {
				response.writeHead(200, { "Content-Type": "application/json" }).end(
					JSON.stringify({
						message: { content: '{"memories":[]}' },
						prompt_eval_count: 100,
						eval_count: 8,
					}),
				);
			});
		});
		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.listen(0, "127.0.0.1", resolve);
		});
		const port = (server.address() as AddressInfo).port;
		try {
			const options = {
				enabled: true,
				transcript: "Decision fixture " + fakeGithub,
				model: "test",
				maxTokensPerSession: 4000,
				endpoint: `http://127.0.0.1:${port}`,
			};
			const result = await distillSession(options);
			expect(result.audit.totalReportedTokens).toBe(108);
			expect(payload).not.toContain(fakeGithub);
			expect(payload).toContain("[REDACTED:GITHUB_TOKEN]");
			redirect = true;
			await expect(distillSession(options)).rejects.toThrow(/transport failed/);
			expect(requests).toBe(2);
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});
});
describe("explicit Git capture hook installation", () => {
	const git = (root: string, args: string[]) =>
		execFileSync("git", ["-C", root, ...args], {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
		});

	it("previews without writing, installs once, and preserves an existing hook", () =>
		inTemp(async (root) => {
			git(root, ["init", "--quiet"]);
			const preview = await installGitCaptureHook({ root });
			expect(preview.state).toBe("would_install");
			await expect(lstat(preview.path)).rejects.toMatchObject({ code: "ENOENT" });
			const installed = await installGitCaptureHook({ root, apply: true });
			expect(installed.state).toBe("installed");
			expect(await readFile(installed.path, "utf8")).toBe(renderGitCaptureHook());
			expect((await installGitCaptureHook({ root, apply: true })).state).toBe("unchanged");
			await writeFile(installed.path, "#!/bin/sh\n# existing owner hook\n");
			expect((await installGitCaptureHook({ root, apply: true })).state).toBe("conflict");
			expect(await readFile(installed.path, "utf8")).toContain("existing owner hook");
		}));

	it("refuses custom hooksPath and untrusted CLI invocation strings", () =>
		inTemp(async (root) => {
			git(root, ["init", "--quiet"]);
			git(root, ["config", "core.hooksPath", "custom-hooks"]);
			await expect(installGitCaptureHook({ root, apply: true })).rejects.toThrow(/hooksPath/);
			await expect(lstat(join(root, "custom-hooks"))).rejects.toMatchObject({ code: "ENOENT" });
			expect(() => renderGitCaptureHook("memolite-mcp; echo injected")).toThrow(/known MemoLite/);
			expect(() => renderGitCaptureHook("memolite-mcp\nextra")).toThrow(/Invalid/);
		}));

	it.skipIf(process.platform === "win32")(
		"runs the real fixture post-commit with a safely quoted CLI path",
		() =>
			inTemp(async (root) => {
				git(root, ["init", "--quiet"]);
				const shimDirectory = join(root, "tool's binary");
				await mkdir(shimDirectory);
				const binary = join(shimDirectory, "memolite-mcp");
				await writeFile(binary, '#!/bin/sh\nprintf "%s\\n" "$@" > hook-invocation.txt\n', {
					mode: 0o700,
				});
				const result = await installGitCaptureHook({ root, binary, apply: true });
				expect(result.state).toBe("installed");
				await writeFile(join(root, "fixture.txt"), "fixture");
				git(root, ["add", "fixture.txt"]);
				git(root, [
					"-c",
					"user.name=Fixture",
					"-c",
					"user.email=fixture@example.invalid",
					"commit",
					"--quiet",
					"-m",
					"ADR: Test capture",
				]);
				const args = (await readFile(join(root, "hook-invocation.txt"), "utf8"))
					.trimEnd()
					.split("\n");
				expect(args.slice(0, 3)).toEqual(["capture", "commit", "--root"]);
				expect(args[3]).toBe(await realpath(root));
				expect(args.slice(4)).toEqual(["--apply", "--no-embedding"]);
			}),
	);
});

describe("public service ingestion integration", () => {
	it("redacts before storage, then exports and imports graph records twice without conflicts", () =>
		inTemp(async (root) => {
			const sourceDB = openDatabase(":memory:");
			const targetDB = openDatabase(":memory:");
			const sourceEmbedder = new LocalEmbedder("test", true, true);
			const targetEmbedder = new LocalEmbedder("test", true, true);
			const source = new MemoryService(new Repository(sourceDB), sourceEmbedder, ":memory:");
			const target = new MemoryService(new Repository(targetDB), targetEmbedder, ":memory:");
			try {
				const initial = await source.store({
					content: "Old decision",
					category: "architecture",
					tags: ["sqlite"],
					importance: 4,
				});
				const successorA = await source.store({
					content: "Prefer WAL; never expose " + fakeGithub,
					title: "Decision A",
					category: "architecture",
					tags: ["sqlite"],
					importance: 5,
				});
				const successorB = await source.store({
					content: "Second decision",
					category: "architecture",
					importance: 5,
				});
				const selected = [successorA.id, successorB.id].sort()[0]!;
				const other = [successorA.id, successorB.id].find((id) => id !== selected)!;
				source.link({ from_id: other, to_id: initial.id, relation: "supersedes" });
				source.link({ from_id: selected, to_id: initial.id, relation: "supersedes" });
				expect(JSON.stringify(source.export())).not.toContain(fakeGithub);
				expect(successorA.warnings.length).toBeGreaterThan(0);
				const exported = await source.syncExport(root, 1);
				expect(exported.written).toHaveLength(3);
				expect(exported.edges).toBe(2);
				expect(await target.syncImport(root, false)).toMatchObject({ planned: 3, applied: false });
				expect(await target.syncImport(root, true)).toMatchObject({
					created: 3,
					edges: 2,
					applied: true,
				});
				expect(await target.syncImport(root, true)).toMatchObject({
					created: 0,
					unchanged: 3,
					conflicts: [],
					applied: true,
				});
				const before = source
					.export()
					.memories.map((memory) => markdownMemoryDigest(memory))
					.sort();
				const after = target
					.export()
					.memories.map((memory) => markdownMemoryDigest(memory))
					.sort();
				expect(after).toEqual(before);
				expect(
					target.export().memories.find((memory) => memory.id === initial.id)?.superseded_by,
				).toBe(selected);
			} finally {
				await sourceEmbedder.close();
				await targetEmbedder.close();
				sourceDB.close();
				targetDB.close();
			}
		}));
});
