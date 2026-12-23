import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { type RedactionWarning, redactInput } from "../plugins/secret-redactor.js";

export type CaptureCategory = "architecture" | "pitfall" | "convention" | "general";

export interface CapturedMemory {
	content: string;
	title: string;
	category: CaptureCategory;
	tags: string[];
	importance: number;
	scope: "project";
	source_ref: string;
	file_path?: string;
	git_commit?: string;
	confidence?: number;
}

export interface CaptureResult {
	memories: CapturedMemory[];
	warnings: RedactionWarning[];
}

const captureMarkers = {
	ADR: { category: "architecture", importance: 5, tags: ["git", "decision"] },
	LESSON: { category: "general", importance: 4, tags: ["git", "lesson"] },
	PITFALL: { category: "pitfall", importance: 4, tags: ["git", "pitfall"] },
} as const;

function finish(memories: CapturedMemory[]): CaptureResult {
	const safe = redactInput(memories);
	return {
		memories: safe.value.filter(
			(memory) => memory.content.replace(/\[REDACTED:[A-Z_]+\]/g, "").trim().length > 0,
		),
		warnings: safe.warnings,
	};
}

/**
 * Parse intentionally marked lines from a supplied commit message.
 * No git invocation and no repository traversal occur in this pure function.
 */
export function extractCommitMemories(commit: { sha: string; message: string }): CaptureResult {
	if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(commit.sha)) {
		throw new Error("Commit capture requires a full Git object ID.");
	}
	if (Buffer.byteLength(commit.message, "utf8") > 64 * 1024)
		throw new Error("Commit message exceeds capture limit.");
	const memories: CapturedMemory[] = [];
	const sha = commit.sha.toLowerCase();
	// Strip private spans before splitting into lines, otherwise a multiline
	// private block could accidentally turn an embedded marker into a memory.
	const safeMessage = redactInput({ content: commit.message });
	for (const line of safeMessage.value.content.split(/\r?\n/)) {
		const match = /^(ADR|LESSON|PITFALL):\s*(.+)$/i.exec(line.trim());
		if (!match || memories.length >= 32) continue;
		const marker = match[1]?.toUpperCase() as keyof typeof captureMarkers;
		const rule = captureMarkers[marker];
		const content = match[2]?.trim();
		if (!content || content.length > 4000) continue;
		memories.push({
			title: content.slice(0, 120),
			content,
			category: rule.category,
			tags: [...rule.tags],
			importance: rule.importance,
			scope: "project",
			source_ref: `git:${sha}`,
			git_commit: sha,
		});
	}
	const result = finish(memories);
	return {
		memories: result.memories,
		warnings: [...safeMessage.warnings, ...result.warnings],
	};
}

export const APPROVED_RULE_FILES = [
	"AGENTS.md",
	"CLAUDE.md",
	".cursorrules",
	"GEMINI.md",
	".windsurfrules",
	".github/copilot-instructions.md",
] as const;

export type ApprovedRuleFile = (typeof APPROVED_RULE_FILES)[number];

function assertContained(root: string, candidate: string): void {
	const path = relative(root, candidate);
	if (!path || path === ".." || path.startsWith(`..${sep}`)) {
		throw new Error("Requested file is outside the selected project root.");
	}
}

/**
 * Resolve an explicitly approved relative path without following any symlinks.
 * Final file is also opened O_NOFOLLOW where available and fstat-validated.
 */
export async function readContainedText(
	root: string,
	name: string,
	maxBytes: number,
): Promise<string | null> {
	if (
		!name ||
		name.includes("\\") ||
		name.includes(":") ||
		name.startsWith("/") ||
		name.split("/").some((part) => !part || part === "." || part === "..")
	) {
		throw new Error("File must be a normalized relative path.");
	}
	const actualRoot = await realpath(root);
	let file = actualRoot;
	const segments = name.split("/");
	for (const [index, segment] of segments.entries()) {
		file = join(file, segment);
		assertContained(actualRoot, file);
		try {
			const stat = await lstat(file);
			if (stat.isSymbolicLink())
				throw new Error("Symbolic links are not allowed in capture paths.");
			if (index < segments.length - 1 && !stat.isDirectory())
				throw new Error("Capture parent is not a directory.");
			if (index === segments.length - 1 && !stat.isFile())
				throw new Error("Capture target is not a regular file.");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
			throw error;
		}
	}
	const resolved = await realpath(file);
	assertContained(actualRoot, resolved);
	const handle = await open(resolved, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
	try {
		const stat = await handle.stat();
		if (!stat.isFile() || stat.size > maxBytes)
			throw new Error("Capture file exceeds the configured size limit.");
		const buffer = Buffer.alloc(maxBytes + 1);
		// Do not read beyond the limit even if the file grows after fstat.
		let length = 0;
		while (length <= maxBytes) {
			const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
			if (!bytesRead) break;
			length += bytesRead;
		}
		if (length > maxBytes) throw new Error("Capture file exceeds the configured size limit.");
		return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length));
	} finally {
		await handle.close();
	}
}

function chunkRules(text: string, limit = 3600): string[] {
	const result: string[] = [];
	let chunk = "";
	for (const paragraph of text.split(/\r?\n\s*\r?\n/)) {
		for (let offset = 0; offset < paragraph.length; ) {
			let end = Math.min(offset + limit, paragraph.length);
			// Avoid cutting a UTF-16 surrogate pair.
			if (end < paragraph.length && /[\uD800-\uDBFF]/.test(paragraph[end - 1]!)) end--;
			const piece = paragraph.slice(offset, end);
			offset = end;
			if (chunk && chunk.length + piece.length + 2 > limit) {
				result.push(chunk.trim());
				chunk = "";
			}
			chunk += `${chunk ? "\n\n" : ""}${piece}`;
		}
	}
	if (chunk.trim()) result.push(chunk.trim());
	return result.filter(Boolean);
}

/**
 * Explicit, bound project-local rule import. Unknown paths are rejected
 * before any filesystem read; absent conventional files are skipped.
 */
export async function readApprovedRules(
	root: string,
	paths: readonly string[] = APPROVED_RULE_FILES,
): Promise<CaptureResult & { files: string[] }> {
	if (
		paths.length > APPROVED_RULE_FILES.length ||
		paths.some((path) => !(APPROVED_RULE_FILES as readonly string[]).includes(path))
	) {
		throw new Error("Rule capture is restricted to the approved project-relative rule files.");
	}
	const files: string[] = [];
	const memories: CapturedMemory[] = [];
	const warnings: RedactionWarning[] = [];
	for (const name of new Set(paths)) {
		const text = await readContainedText(root, name, 64 * 1024);
		if (text === null) continue;
		files.push(name);
		// Redact the complete file before splitting, including private blocks
		// whose opening/closing markers span sections.
		const safe = redactInput({ content: text });
		warnings.push(...safe.warnings);
		for (const [index, content] of chunkRules(safe.value.content).entries()) {
			memories.push({
				title: `${name} · section ${index + 1}`,
				category: "convention",
				content,
				scope: "project",
				importance: 4,
				tags: ["rule-file", "convention"],
				source_ref: `rule:${name}#${index + 1}`,
				file_path: name,
			});
		}
	}
	const safe = finish(memories);
	return {
		memories: safe.memories,
		warnings: [...warnings, ...safe.warnings],
		files,
	};
}
