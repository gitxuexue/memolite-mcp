import { createHash } from "node:crypto";
import type { StoredMemory, StorageFilter } from "../ports/storage.js";
import { queryTiers } from "../utils/fts-sanitize.js";

/** Row projection, normalization and common visibility predicates. */
export type Row = Omit<StoredMemory, "tags"> & {
	tags: string;
	status: "draft" | "active";
	embedding: Buffer | null;
	embedding_model: string | null;
	embedding_dim: number | null;
	hash: string;
	lexical: string;
	title: string;
	namespace: string;
	token_count: number;
	valid_from: number | null;
	valid_until: number | null;
	superseded_by: string | null;
	deleted_at: number | null;
	confidence: number;
	file_path: string | null;
	git_commit: string | null;
	source_ref: string | null;
};

export type PublicRow = Omit<
	Row,
	"embedding" | "embedding_model" | "embedding_dim" | "hash" | "lexical"
>;

export const publicColumns = (alias: string): string =>
	[
		"id",
		"content",
		"category",
		"tags",
		"scope",
		"importance",
		"access_count",
		"created_at",
		"updated_at",
		"last_accessed_at",
		"revision",
		"title",
		"namespace",
		"token_count",
		"valid_from",
		"valid_until",
		"superseded_by",
		"deleted_at",
		"confidence",
		"file_path",
		"git_commit",
		"source_ref",
		"status",
	]
		.map((column) => `${alias}.${column}`)
		.join(", ");

export const contentHash = (content: string) =>
	createHash("sha256").update(content.trim()).digest("hex");

export const cleanTags = (tags: string[]) =>
	[...new Set(tags.map((tag) => tag.trim()).filter(Boolean))].slice(0, 10);

export function publicRow(row: Row | PublicRow): StoredMemory {
	// Do not expose the vector payload or internal search columns in API responses.
	const { tags, ...data } = row;
	const clean = { ...data } as Partial<Row>;
	delete clean.embedding;
	delete clean.embedding_model;
	delete clean.embedding_dim;
	delete clean.hash;
	delete clean.lexical;
	return {
		...clean,
		tags: JSON.parse(tags) as string[],
		origin: row.scope === "global" ? "legacy-global" : "project",
	} as StoredMemory;
}

export function buildFilter(filter: StorageFilter, alias = "", options = { temporal: true }) {
	const prefix = alias ? `${alias}.` : "";
	const conditions: string[] = [];
	const values: Array<string | number> = [];
	if (filter.category) {
		conditions.push(`${prefix}category=?`);
		values.push(filter.category);
	}
	if (filter.scope && filter.scope !== "all") {
		conditions.push(`${prefix}scope=?`);
		values.push(filter.scope);
	}
	if (filter.origin === "global") conditions.push("0=1"); // single database has no shared-global origin
	if (filter.origin === "project" || filter.origin === "legacy-global") {
		conditions.push(`${prefix}scope=?`);
		values.push(filter.origin === "project" ? "project" : "global");
	}
	if (filter.namespace) {
		conditions.push(`${prefix}namespace=?`);
		values.push(filter.namespace);
	}
	if (filter.deleted_only) conditions.push(`${prefix}deleted_at IS NOT NULL`);
	else if (!filter.include_deleted) conditions.push(`${prefix}deleted_at IS NULL`);
	const status = filter.status ?? (filter.include_drafts || filter.deleted_only ? "all" : "active");
	if (status !== "all") {
		conditions.push(`${prefix}status=?`);
		values.push(status);
	}
	if (filter.query?.trim()) {
		const match = queryTiers(filter.query).broad;
		if (match) {
			conditions.push(
				`${prefix}rowid IN (SELECT rowid FROM memories_fts WHERE memories_fts MATCH ?)`,
			);
			values.push(match);
		} else conditions.push("0=1");
	}
	if (!filter.include_superseded) conditions.push(`${prefix}superseded_by IS NULL`);
	if (options.temporal && !filter.include_expired) {
		const now = Date.now();
		conditions.push(`(${prefix}valid_from IS NULL OR ${prefix}valid_from<=?)`);
		conditions.push(`(${prefix}valid_until IS NULL OR ${prefix}valid_until>?)`);
		values.push(now, now);
	}
	return { sql: conditions.length ? ` AND ${conditions.join(" AND ")}` : "", values };
}
