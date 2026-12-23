import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { redactInput, SecretRedactionError } from "../plugins/secret-redactor.js";
import { readContainedText } from "./capture.js";

/**
 * Human-readable, Git-reviewable project memories. Frontmatter is a strict
 * YAML subset using JSON flow scalar/array values to avoid implicit YAML typing
 * and arbitrary YAML tags. This is not a general-purpose Markdown/YAML parser.
 */
export const MARKDOWN_SYNC_DIRECTORY = ".memolite/memories";

export interface MarkdownMemory {
	id: string;
	content: string;
	category: string;
	tags: readonly string[];
	scope: "project" | "global";
	importance: number;
	title?: string | null;
	namespace?: string | null;
	confidence?: number | null;
	valid_from?: number | null;
	valid_until?: number | null;
	source_ref?: string | null;
	file_path?: string | null;
	git_commit?: string | null;
	superseded_by?: string | null;
	deleted_at?: number | null;
}

export interface MarkdownEdge {
	from_id: string;
	to_id: string;
	type: "relates_to" | "supersedes" | "contradicts" | "fixed_by";
}

export interface MarkdownFile {
	name: string;
	text: string;
}

export interface MarkdownImport {
	memories: MarkdownMemory[];
	edges: MarkdownEdge[];
}

export interface MarkdownExport {
	files: MarkdownFile[];
	excluded: {
		privateScope: number;
		belowImportance: number;
		probableSecret: number;
		deleted: number;
	};
	edges: number;
}

const schema = "memolite/v2";
const filePattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.md$/i;
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const categories = new Set(["architecture", "pitfall", "preference", "convention", "general"]);
const edgeTypes = new Set<MarkdownEdge["type"]>([
	"relates_to",
	"supersedes",
	"contradicts",
	"fixed_by",
]);
const optionalStrings = [
	"title",
	"namespace",
	"source_ref",
	"file_path",
	"git_commit",
	"superseded_by",
] as const;
const optionalNumbers = ["confidence", "valid_from", "valid_until"] as const;
const headerKeys = new Set([
	"schema",
	"id",
	"category",
	"tags",
	"scope",
	"importance",
	...optionalStrings,
	...optionalNumbers,
	"edges",
]);
const maxFileBytes = 64 * 1024;
const maxFileCount = 10_000;
const maxTotalBytes = 64 * 1024 * 1024;

function assertId(id: unknown): asserts id is string {
	if (typeof id !== "string" || !idPattern.test(id))
		throw new Error("Invalid memory ID in sync data.");
}

function validateMemory(memory: MarkdownMemory): void {
	assertId(memory.id);
	if (
		typeof memory.content !== "string" ||
		!memory.content.trim() ||
		memory.content.length > 4000 ||
		memory.content.includes("\0")
	)
		throw new Error("Invalid sync memory content.");
	if (typeof memory.category !== "string" || !categories.has(memory.category))
		throw new Error("Invalid sync category.");
	if (memory.scope !== "project" && memory.scope !== "global")
		throw new Error("Invalid sync scope.");
	if (!Number.isInteger(memory.importance) || memory.importance < 1 || memory.importance > 5)
		throw new Error("Invalid sync importance.");
	if (
		!Array.isArray(memory.tags) ||
		memory.tags.length > 10 ||
		memory.tags.some((tag) => typeof tag !== "string" || !tag.trim() || tag.length > 64)
	)
		throw new Error("Invalid sync tags.");
	for (const field of optionalStrings) {
		const value = memory[field];
		if (
			value !== undefined &&
			value !== null &&
			(typeof value !== "string" || value.length > 1024 || value.includes("\0"))
		)
			throw new Error("Invalid sync metadata.");
	}
	if (memory.superseded_by !== undefined && memory.superseded_by !== null)
		assertId(memory.superseded_by);
	if (
		memory.confidence !== undefined &&
		memory.confidence !== null &&
		(!Number.isFinite(memory.confidence) || memory.confidence < 0 || memory.confidence > 1)
	)
		throw new Error("Invalid sync confidence.");
	for (const field of ["valid_from", "valid_until"] as const) {
		const value = memory[field];
		if (value !== undefined && value !== null && (!Number.isSafeInteger(value) || value < 0))
			throw new Error("Invalid sync validity timestamp.");
	}
}

function validateEdge(edge: MarkdownEdge): void {
	if (!edge || typeof edge !== "object") throw new Error("Invalid graph edge in sync data.");
	assertId(edge.from_id);
	assertId(edge.to_id);
	if (!edgeTypes.has(edge.type) || edge.from_id === edge.to_id)
		throw new Error("Invalid graph relationship in sync data.");
}

function edgeKey(edge: MarkdownEdge): string {
	return `${edge.from_id}:${edge.to_id}:${edge.type}`;
}

function publicFields(memory: MarkdownMemory): MarkdownMemory {
	const fields: MarkdownMemory = {
		id: memory.id,
		content: memory.content.trim(),
		category: memory.category,
		tags: [...new Set(memory.tags.map((tag) => tag.trim()))],
		importance: memory.importance,
		scope: memory.scope,
	};
	for (const key of optionalStrings)
		if (memory[key] !== undefined && memory[key] !== null)
			fields[key] = ["title", "namespace", "source_ref", "file_path"].includes(key)
				? memory[key]!.trim()
				: memory[key]!;
	for (const key of optionalNumbers)
		if (memory[key] !== undefined && memory[key] !== null) fields[key] = memory[key]!;
	return fields;
}

/** Stable digest for idempotence/conflict comparison (excluding server counters).
 * Missing optional metadata is compared as the same storage defaults, allowing
 * a hand-edited frontmatter file to import repeatedly without false conflicts.
 */
export function markdownMemoryDigest(memory: MarkdownMemory): string {
	const value = publicFields(memory);
	const defaultTitle = Array.from(value.content.split(/\r?\n/u, 1)[0] ?? "")
		.slice(0, 120)
		.join("");
	const canonical = {
		id: value.id,
		content: value.content,
		category: value.category,
		tags: value.tags,
		scope: value.scope,
		importance: value.importance,
		title: value.title ?? defaultTitle,
		namespace: value.namespace ?? "default",
		confidence: value.confidence ?? 1,
		valid_from: value.valid_from ?? null,
		valid_until: value.valid_until ?? null,
		file_path: value.file_path ?? null,
		source_ref: value.source_ref ?? null,
		git_commit: value.git_commit ?? null,
		superseded_by: value.superseded_by ?? null,
	};
	return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

function serialize(memory: MarkdownMemory, edges: readonly MarkdownEdge[]): MarkdownFile {
	const clean = publicFields(memory);
	const { content, ...metadata } = clean;
	const data = { schema, ...metadata, edges };
	const text = [
		"---",
		...Object.entries(data).map(([key, value]) => `${key}: ${JSON.stringify(value)}`),
		"---",
		content,
	].join("\n");
	if (Buffer.byteLength(text, "utf8") > maxFileBytes)
		throw new Error("Sync memory file exceeds 64 KiB.");
	return { name: `${memory.id.toLowerCase()}.md`, text };
}

/**
 * Share only explicitly selected project memories, never global scope or
 * tombstones. Suspected credentials (including metadata) exclude that record.
 * Edges are exported only when both endpoints are included.
 */
export function buildMarkdownExport(
	memories: readonly MarkdownMemory[],
	edges: readonly MarkdownEdge[],
	options: { minImportance?: number } = {},
): MarkdownExport {
	const minimum = options.minImportance ?? 4;
	if (!Number.isInteger(minimum) || minimum < 1 || minimum > 5)
		throw new Error("Minimum importance must be 1–5.");
	if (memories.length > maxFileCount)
		throw new Error("Too many memories for a single sync export.");
	const excluded = {
		privateScope: 0,
		belowImportance: 0,
		probableSecret: 0,
		deleted: 0,
	};
	const included = new Map<string, MarkdownMemory>();
	for (const original of memories) {
		validateMemory(original);
		if (original.scope !== "project") {
			excluded.privateScope++;
			continue;
		}
		if (original.deleted_at != null) {
			excluded.deleted++;
			continue;
		}
		if (original.importance < minimum) {
			excluded.belowImportance++;
			continue;
		}
		const memory = publicFields(original);
		try {
			redactInput(memory, "reject");
		} catch (error) {
			if (!(error instanceof SecretRedactionError)) throw error;
			excluded.probableSecret++;
			continue;
		}
		if (included.has(memory.id)) throw new Error("Duplicate memory IDs in export input.");
		included.set(memory.id, memory);
	}

	// Avoid disclosing even an ID pointing at an excluded private memory.
	for (const memory of included.values()) {
		if (memory.superseded_by && !included.has(memory.superseded_by)) delete memory.superseded_by;
	}
	const edgeSet = new Set<string>();
	const outgoing = new Map<string, MarkdownEdge[]>();
	for (const edge of edges) {
		validateEdge(edge);
		if (!included.has(edge.from_id) || !included.has(edge.to_id)) continue;
		const key = edgeKey(edge);
		if (edgeSet.has(key)) continue;
		edgeSet.add(key);
		const list = outgoing.get(edge.from_id) ?? [];
		list.push({ from_id: edge.from_id, to_id: edge.to_id, type: edge.type });
		outgoing.set(edge.from_id, list);
	}
	const files = [...included.values()]
		.sort((a, b) => a.id.localeCompare(b.id))
		.map((memory) =>
			serialize(
				memory,
				(outgoing.get(memory.id) ?? []).sort((a, b) => edgeKey(a).localeCompare(edgeKey(b))),
			),
		);
	if (
		files.reduce((total, file) => total + Buffer.byteLength(file.text, "utf8"), 0) > maxTotalBytes
	) {
		throw new Error("Sync export exceeds 64 MiB.");
	}
	return { files, excluded, edges: edgeSet.size };
}

function parseFile(file: MarkdownFile): {
	memory: MarkdownMemory;
	edges: MarkdownEdge[];
} {
	if (!filePattern.test(file.name) || Buffer.byteLength(file.text, "utf8") > maxFileBytes)
		throw new Error("Invalid sync filename or size.");
	const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(file.text);
	if (!match || match[1] === undefined || match[2] === undefined)
		throw new Error("Missing MemoLite frontmatter.");
	const metadata: Record<string, unknown> = Object.create(null);
	for (const line of match[1].split(/\r?\n/)) {
		const field = /^([a-z_]+):\s*(.+)$/.exec(line);
		if (
			!field ||
			field[1] === undefined ||
			field[2] === undefined ||
			!headerKeys.has(field[1]) ||
			Object.hasOwn(metadata, field[1])
		)
			throw new Error("Unsupported or duplicate sync field.");
		try {
			metadata[field[1]] = JSON.parse(field[2]);
		} catch {
			throw new Error("Sync frontmatter values must be JSON flow values.");
		}
	}
	if (metadata.schema !== schema || metadata.scope !== "project" || !Array.isArray(metadata.edges))
		throw new Error("Unsupported MemoLite sync schema or scope.");
	const memory = {
		...metadata,
		content: match[2],
	} as unknown as MarkdownMemory;
	validateMemory(memory);
	if (`${memory.id.toLowerCase()}.md` !== file.name.toLowerCase())
		throw new Error("Sync filename does not match the memory ID.");
	const fields = publicFields(memory);
	const edges = metadata.edges as MarkdownEdge[];
	// Fail closed on suspicious shared content rather than silently modifying a
	// reviewed Git memory; caller must explicitly inspect/redact before retry.
	redactInput({ fields, edges }, "reject");
	for (const edge of edges) {
		validateEdge(edge);
		if (edge.from_id !== fields.id)
			throw new Error("Sync edge must originate from its owning file.");
	}
	return { memory: fields, edges };
}

export function parseMarkdownImport(files: readonly MarkdownFile[]): MarkdownImport {
	if (
		files.length > maxFileCount ||
		files.reduce((total, file) => total + Buffer.byteLength(file.text, "utf8"), 0) > maxTotalBytes
	)
		throw new Error("Sync import exceeds the configured limits.");
	const memories: MarkdownMemory[] = [];
	const ids = new Set<string>();
	const edges: MarkdownEdge[] = [];
	const edgeSet = new Set<string>();
	for (const file of files) {
		const parsed = parseFile(file);
		if (ids.has(parsed.memory.id.toLowerCase()))
			throw new Error("Duplicate memory ID in sync input.");
		ids.add(parsed.memory.id.toLowerCase());
		memories.push(parsed.memory);
		for (const edge of parsed.edges) {
			const key = edgeKey(edge);
			if (!edgeSet.has(key)) {
				edgeSet.add(key);
				edges.push({
					from_id: edge.from_id,
					to_id: edge.to_id,
					type: edge.type,
				});
			}
		}
	}

	const byId = new Map(memories.map((memory) => [memory.id, memory]));
	// Replay the selected predecessor last when several supersedes edges address
	// the same target. Otherwise file-order imports would alter superseded_by and
	// falsely report a conflict on the next identical import.
	const incoming = new Map<string, string[]>();
	for (const edge of edges) {
		const from = byId.get(edge.from_id);
		const to = byId.get(edge.to_id);
		if (!from || !to) throw new Error("Sync graph edge references a missing memory.");
		if ((from.namespace ?? "default") !== (to.namespace ?? "default")) {
			throw new Error("Sync graph cannot cross namespaces.");
		}
		if (edge.type !== "supersedes") continue;
		const sources = incoming.get(edge.to_id) ?? [];
		sources.push(edge.from_id);
		incoming.set(edge.to_id, sources);
	}
	for (const memory of memories) {
		const sources = incoming.get(memory.id) ?? [];
		if (memory.superseded_by && !sources.includes(memory.superseded_by)) {
			throw new Error("Superseded reference points to a missing memory or relationship.");
		}
		if (!memory.superseded_by && sources.length) memory.superseded_by = [...sources].sort().at(-1);
	}
	const selected = (edge: MarkdownEdge) =>
		edge.type === "supersedes" && byId.get(edge.to_id)?.superseded_by === edge.from_id ? 1 : 0;
	edges.sort((a, b) => selected(a) - selected(b));

	return { memories, edges };
}

/** No mutation: classify each imported record by stable ID and digest. */
export function planMarkdownImport(
	imported: MarkdownImport,
	existing: readonly MarkdownMemory[],
): {
	create: MarkdownMemory[];
	unchanged: MarkdownMemory[];
	conflicts: MarkdownMemory[];
	edges: MarkdownEdge[];
} {
	const current = new Map(existing.map((memory) => [memory.id, memory]));
	const create: MarkdownMemory[] = [];
	const unchanged: MarkdownMemory[] = [];
	const conflicts: MarkdownMemory[] = [];
	for (const memory of imported.memories) {
		const prior = current.get(memory.id);
		if (!prior) create.push(memory);
		else if (markdownMemoryDigest(memory) === markdownMemoryDigest(prior)) unchanged.push(memory);
		else conflicts.push(memory);
	}
	return { create, unchanged, conflicts, edges: imported.edges };
}

async function syncDirectory(root: string, create: boolean): Promise<string | null> {
	const actualRoot = await realpath(root);
	let directory = actualRoot;
	for (const part of MARKDOWN_SYNC_DIRECTORY.split("/")) {
		directory = join(directory, part);
		try {
			const stat = await lstat(directory);
			if (!stat.isDirectory() || stat.isSymbolicLink())
				throw new Error("Sync directory must be a real directory, not a symbolic link.");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			if (!create) return null;
			await mkdir(directory, { mode: 0o700 });
		}
	}
	return directory;
}

export async function readMarkdownImport(root: string): Promise<MarkdownImport> {
	const directory = await syncDirectory(root, false);
	if (!directory) return { memories: [], edges: [] };
	const entries = await readdir(directory, { withFileTypes: true });
	const names = entries
		.filter((entry) => filePattern.test(entry.name))
		.map((entry) => entry.name)
		.sort();
	if (names.length > maxFileCount) throw new Error("Too many sync files.");
	const files: MarkdownFile[] = [];
	let total = 0;
	for (const name of names) {
		const text = await readContainedText(root, `${MARKDOWN_SYNC_DIRECTORY}/${name}`, maxFileBytes);
		if (text === null) throw new Error("Sync input changed during read.");
		total += Buffer.byteLength(text, "utf8");
		if (total > maxTotalBytes) throw new Error("Sync input exceeds 64 MiB.");
		files.push({ name, text });
	}
	return parseMarkdownImport(files);
}

/**
 * Write only UUID-named files in the fixed sync directory. Never delete or
 * overwrite unknown files. Existing edited files are conflicts by default;
 * explicit replaceExisting may replace only a recognized file with the same ID.
 */
export async function writeMarkdownExport(
	root: string,
	files: readonly MarkdownFile[],
	options: { replaceExisting?: boolean } = {},
): Promise<{ written: string[]; unchanged: string[]; conflicts: string[] }> {
	// Validate the entire graph and all content before creating a directory.
	parseMarkdownImport(files);
	if (!files.length) return { written: [], unchanged: [], conflicts: [] };
	const directory = (await syncDirectory(root, true))!;
	const result = {
		written: [] as string[],
		unchanged: [] as string[],
		conflicts: [] as string[],
	};
	for (const file of files) {
		const existing = await readContainedText(
			root,
			`${MARKDOWN_SYNC_DIRECTORY}/${file.name}`,
			maxFileBytes,
		);
		if (existing === file.text) {
			result.unchanged.push(file.name);
			continue;
		}
		const target = join(directory, file.name);
		if (existing === null) {
			await writeFile(target, file.text, {
				encoding: "utf8",
				flag: "wx",
				mode: 0o600,
			});
			result.written.push(file.name);
			continue;
		}
		if (!options.replaceExisting) {
			result.conflicts.push(file.name);
			continue;
		}
		try {
			parseFile({ name: file.name, text: existing });
		} catch {
			result.conflicts.push(file.name);
			continue;
		}
		const temp = join(directory, `.${randomUUID()}.tmp`);
		try {
			await writeFile(temp, file.text, {
				encoding: "utf8",
				flag: "wx",
				mode: 0o600,
			});
			// Recheck the recognized previous version before replacing.
			const recheck = await readContainedText(
				root,
				`${MARKDOWN_SYNC_DIRECTORY}/${file.name}`,
				maxFileBytes,
			);
			if (recheck !== existing) {
				result.conflicts.push(file.name);
				continue;
			}
			await rename(temp, target);
			result.written.push(file.name);
		} finally {
			await unlink(temp).catch((error) => {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			});
		}
	}
	return result;
}
