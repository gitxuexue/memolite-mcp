import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { sameDirectory } from "../utils/same-directory.js";
import type { MemoryService } from "../engine/memory-service.js";
import { integer, print, type Values } from "./args.js";
/** Git is called directly, never through a shell; no hooks, diffs or signatures. */
export async function readCommit(root: string, revision: string) {
	const { execFile } = await import("node:child_process");
	const { promisify } = await import("node:util");
	if (revision !== "HEAD" && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(revision)) {
		throw new Error("Capture requires HEAD or a full Git object ID.");
	}
	const cwd = realpathSync.native(root);
	const env = Object.fromEntries(
		Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("GIT_")),
	);
	const git = async (args: string[]) => {
		try {
			const { stdout } = await promisify(execFile)("git", ["-C", cwd, "--no-pager", ...args], {
				env: {
					...env,
					GIT_OPTIONAL_LOCKS: "0",
					GIT_TERMINAL_PROMPT: "0",
					GIT_NO_LAZY_FETCH: "1",
					GIT_NO_REPLACE_OBJECTS: "1",
				},
				encoding: "utf8",
				maxBuffer: 128 * 1024,
				timeout: 10_000,
			});
			return stdout;
		} catch {
			throw new Error("Unable to read the selected Git project or commit.");
		}
	};
	const top = realpathSync.native((await git(["rev-parse", "--show-toplevel"])).trim());
	if (!sameDirectory(top, cwd)) throw new Error("Select the Git worktree root with --root.");
	const sha = (
		await git(["rev-parse", "--verify", "--end-of-options", `${revision}^{commit}`])
	).trim();
	if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(sha)) throw new Error("Invalid Git object ID.");
	const message = await git([
		"log",
		"-1",
		"--format=%B",
		"--no-patch",
		"--no-show-signature",
		sha,
		"--",
	]);
	return { sha, message };
}

export type Captured = { memories: Array<object>; warnings: unknown[] };

/** No memory content is echoed when applying; preview is explicit local output. */
export async function applyCaptured(
	service: MemoryService,
	captured: Captured,
	sessionId?: string,
) {
	const outcomes = [];
	for (const memory of captured.memories) {
		const result = await service.store({
			...memory,
			...(sessionId ? { session_id: sessionId } : {}),
		});
		outcomes.push({ id: result.id, action: result.action, warnings: result.warnings });
	}
	return { applied: true, outcomes, warnings: captured.warnings };
}

export async function prepareCapture({
	command,
	subcommand,
	root,
	values,
	positionals,
	apply,
	isCapture,
}: {
	command: string;
	subcommand: string | undefined;
	root: string;
	values: Values;
	positionals: string[];
	apply: boolean;
	isCapture: boolean;
}) {
	let captured: Captured | undefined;
	let captureMeta: Record<string, unknown> = {};
	let sessionId: string | undefined;

	if (command === "capture") {
		const { extractCommitMemories } = await import("../ingestion/index.js");
		const commit = await readCommit(root, positionals[2] ?? "HEAD");
		captured = extractCommitMemories(commit);
		captureMeta = { git_commit: commit.sha };
	} else if (command === "sync" && subcommand === "rules") {
		const { readApprovedRules } = await import("../ingestion/index.js");
		const approved = await readApprovedRules(root, values.rule);
		captured = approved;
		captureMeta = { files: approved.files };
	} else if (command === "distill") {
		const { readContainedText, distillSession } = await import("../ingestion/index.js");
		sessionId = values["session-id"] ?? randomUUID();
		if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(sessionId)) {
			throw new Error("--session-id must be a UUID.");
		}
		// The explicitly supplied path must be a regular file within the selected root.
		const path = relative(root, resolve(root, values.transcript ?? ""));
		if (!path || path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path))
			throw new Error("Transcript must be within --root.");
		const maxTokens = integer(values["max-tokens"], 0, 1024, 16000, "--max-tokens");
		const maxOutput =
			values["max-output-tokens"] === undefined
				? undefined
				: integer(values["max-output-tokens"], 0, 64, 2048, "--max-output-tokens");
		const transcript = await readContainedText(root, path.split(sep).join("/"), 1_000_000);
		if (transcript === null) throw new Error("Transcript file does not exist.");
		const distilled = await distillSession({
			enabled: true,
			transcript,
			model: (values.distiller ?? "").slice("ollama:".length),
			maxTokensPerSession: maxTokens,
			maxOutputTokens: maxOutput,
			endpoint: values["distiller-endpoint"] ?? process.env.MEMOLITE_DISTILLER_ENDPOINT,
			sessionId,
		});
		captured = distilled;
		captureMeta = { audit: distilled.audit, session_id: sessionId };
	}
	if (captured && !apply) {
		print({
			...captureMeta,
			applied: false,
			memories: captured.memories,
			warnings: captured.warnings,
			notice: "Preview only; no memory database was opened.",
		});
		return null;
	}

	if (isCapture && captured && captured.memories.length === 0) {
		print({
			...captureMeta,
			applied: true,
			outcomes: [],
			warnings: captured.warnings,
			notice: "No marked memories found; no database was opened.",
		});
		return null;
	}

	return { captured, captureMeta, sessionId };
}
