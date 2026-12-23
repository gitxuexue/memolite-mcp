import { z } from "zod";

export const Category = z.enum(["architecture", "pitfall", "preference", "convention", "general"]);
export const Scope = z.enum(["project", "global"]);
export const ScopeFilter = z.enum(["project", "global", "all"]);
export const Content = z.string().trim().min(1).max(4000);
export const Tags = z.array(z.string().trim().min(1).max(64)).max(10);
export const Importance = z.number().int().min(1).max(5);
export const Id = z.string().uuid();
export const Namespace = z
	.string()
	.trim()
	.min(1)
	.max(80)
	.regex(/^[\p{L}\p{N}_.:/-]+$/u);
export const Status = z.enum(["draft", "active"]);
export const Origin = z.enum(["project", "global", "legacy-global"]);
export const Relation = z.enum(["supersedes", "contradicts", "relates_to", "fixed_by"]);
const timestamp = z.number().int().nonnegative().nullable();
const metadata = {
	title: z.string().trim().min(1).max(240).optional(),
	namespace: Namespace.optional(),
	confidence: z.number().min(0).max(1).optional(),
	valid_from: timestamp.optional(),
	valid_until: timestamp.optional(),
	file_path: z.string().trim().max(512).optional(),
	git_commit: z
		.string()
		.regex(/^[a-f0-9]{7,64}$/i)
		.optional(),
	source_ref: z.string().trim().max(512).optional(),
	session_id: Id.optional(),
	status: Status.optional(),
};
const filters = {
	category: Category.optional(),
	scope: ScopeFilter.default("all"),
	namespace: Namespace.optional(),
	include_superseded: z.boolean().default(false),
	include_expired: z.boolean().default(false),
	include_deleted: z.boolean().default(false),
	include_drafts: z.boolean().default(false),
	deleted_only: z.boolean().default(false),
	status: z.enum(["draft", "active", "all"]).optional(),
	origin: Origin.optional(),
};
export const StoreSchema = z.object({
	content: Content,
	category: Category.default("general"),
	tags: Tags.default([]),
	importance: Importance.default(3),
	scope: Scope.default("project"),
	...metadata,
});
export const SearchSchema = z.object({
	query: z.string().trim().min(1).max(1000),
	limit: z.number().int().min(1).max(20).default(5),
	...filters,
	touch: z.boolean().default(true),
	detail: z.enum(["compact", "standard", "full"]).default("compact"),
	max_tokens: z.number().int().min(100).max(20000).default(3000),
	min_semantic_similarity: z.number().min(0).max(1).optional(),
	graph_mode: z.enum(["auto", "off", "always"]).optional(),
});
export const UpdateSchema = z.object({
	id: Id,
	content: Content.optional(),
	category: Category.optional(),
	tags: Tags.optional(),
	importance: Importance.optional(),
	expected_revision: z.number().int().positive().optional(),
	...metadata,
});
export const ListSchema = z.object({
	limit: z.number().int().min(1).max(100).default(20),
	offset: z.number().int().min(0).max(100000).default(0),
	...filters,
	sortBy: z.enum(["updated_at", "importance", "access_count"]).default("updated_at"),
});
export const GraphSchema = ListSchema.extend({
	limit: z.number().int().min(1).max(500).default(50),
	query: z.string().trim().max(1000).optional(),
});
export const RevisionSchema = z.object({
	id: Id,
	expected_revision: z.number().int().positive().optional(),
});
export const GetSchema = z.object({
	ids: z.array(Id).min(1).max(20),
	max_tokens: z.number().int().min(100).max(20000).default(5000),
});
export const ContextSchema = z.object({
	id: Id,
	limit: z.number().int().min(1).max(30).default(12),
	max_tokens: z.number().int().min(100).max(10000).default(2500),
});
export const LinkSchema = z.object({
	from_id: Id,
	to_id: Id,
	relation: Relation,
	action: z.enum(["create", "delete"]).default("create"),
});
export type StoreInput = z.infer<typeof StoreSchema>;
export type SearchInput = z.infer<typeof SearchSchema>;
export type UpdateInput = z.infer<typeof UpdateSchema>;
export type ListInput = z.infer<typeof ListSchema>;
export interface Memory {
	id: string;
	content: string;
	category: z.infer<typeof Category>;
	tags: string[];
	scope: z.infer<typeof Scope>;
	importance: number;
	access_count: number;
	created_at: number;
	updated_at: number;
	last_accessed_at: number;
	revision: number;
	title?: string;
	namespace?: string;
	token_count?: number;
	confidence?: number;
	valid_from?: number | null;
	valid_until?: number | null;
	superseded_by?: string | null;
	deleted_at?: number | null;
	file_path?: string | null;
	git_commit?: string | null;
	source_ref?: string | null;
	session_id?: string | null;
	status?: z.infer<typeof Status>;
	origin?: z.infer<typeof Origin>;
}
export type Match = Memory & {
	score: number;
	match: { keyword_rank: number | null; semantic_rank: number | null; similarity: number | null };
};
export interface Filter {
	category?: z.infer<typeof Category>;
	scope?: z.infer<typeof ScopeFilter>;
	namespace?: string;
	include_superseded?: boolean;
	include_expired?: boolean;
	include_deleted?: boolean;
	include_drafts?: boolean;
	deleted_only?: boolean;
	status?: "draft" | "active" | "all";
	origin?: z.infer<typeof Origin>;
}
