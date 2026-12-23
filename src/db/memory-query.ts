import type Database from "better-sqlite3";
import type { ListInput } from "../types.js";
import type { StorageFilter, StoreData, StoredMemory } from "../ports/storage.js";
import { queryTiers } from "../utils/fts-sanitize.js";
import {
	buildFilter,
	contentHash,
	publicColumns,
	publicRow,
	type Row,
	type PublicRow,
} from "./memory-model.js";

/** Bounded indexed queries, batch hydration and coherent aggregate statistics. */
export class MemoryQueryRepository {
	constructor(private readonly db: Database.Database) {}
	row(id: string): Row | undefined {
		return this.db.prepare("SELECT * FROM memories WHERE id=?").get(id) as Row | undefined;
	}

	get(id: string): StoredMemory | undefined {
		const row = this.db
			.prepare(`SELECT ${publicColumns("m")},
      (SELECT session_id FROM session_memories WHERE memory_id=m.id ORDER BY session_id LIMIT 1) AS session_id
      FROM memories m WHERE m.id=?`)
			.get(id) as PublicRow | undefined;
		return row ? publicRow(row) : undefined;
	}

	/** Batch hydrate ranked candidates in a single statement; excludes vector blobs. */
	getByIds(ids: string[]): StoredMemory[] {
		if (!ids.length) return [];
		const rows = this.db
			.prepare(`SELECT ${publicColumns("m")},
      (SELECT session_id FROM session_memories WHERE memory_id=m.id ORDER BY session_id LIMIT 1) AS session_id
      FROM json_each(?) AS ids JOIN memories m ON m.id=ids.value
      ORDER BY CAST(ids.key AS INTEGER)`)
			.all(JSON.stringify([...new Set(ids)])) as PublicRow[];
		return rows.map(publicRow);
	}

	exact(input: StoreData): StoredMemory | undefined {
		const row = this.db
			.prepare(`SELECT ${publicColumns("m")} FROM memories m
      WHERE m.namespace=? AND m.scope=? AND m.category=? AND m.hash=? AND m.deleted_at IS NULL AND m.status=?`)
			.get(
				input.namespace ?? "default",
				input.scope,
				input.category,
				contentHash(input.content),
				input.status ?? "active",
			) as PublicRow | undefined;
		return row ? publicRow(row) : undefined;
	}

	list(input: ListInput & StorageFilter): StoredMemory[] {
		const filter = buildFilter(input, "m");
		const sort = {
			updated_at: "m.updated_at DESC",
			importance: "m.importance DESC,m.updated_at DESC",
			access_count: "m.access_count DESC,m.updated_at DESC",
		}[input.sortBy];
		return (
			this.db
				.prepare(`SELECT ${publicColumns("m")} FROM memories m WHERE 1=1${filter.sql}
      ORDER BY ${sort},m.id LIMIT ? OFFSET ?`)
				.all(...filter.values, input.limit, input.offset) as PublicRow[]
		).map(publicRow);
	}

	count(input: StorageFilter = {}): number {
		const filter = buildFilter(input, "m");
		return (
			this.db
				.prepare(`SELECT COUNT(*) AS n FROM memories m WHERE 1=1${filter.sql}`)
				.get(...filter.values) as { n: number }
		).n;
	}

	/** FTS5 tiers only. Literal priority is evaluated on a bounded indexed candidate set. */
	keyword(query: string, filter: StorageFilter, limit = 30): string[] {
		if (!Number.isFinite(limit) || limit <= 0) return [];
		limit = Math.min(200, Math.trunc(limit));
		const tiers = queryTiers(query);
		if (!tiers.broad) return [];
		const conditions = buildFilter({ ...filter, query: undefined }, "m");
		const statement =
			this.db.prepare(`SELECT m.id, m.content, m.title FROM memories_fts JOIN memories m ON m.rowid=memories_fts.rowid
      WHERE memories_fts MATCH ?${conditions.sql}
      ORDER BY bm25(memories_fts,3.0,1.0,2.5,0.5),m.id LIMIT ?`);
		type Candidate = { id: string; content: string; title: string };
		const normalized = query.normalize("NFKC").toLowerCase().trim();
		const result = new Set<string>();
		function take(expression: string | null): void {
			if (!expression) return;
			const rows = statement.all(
				expression,
				...conditions.values,
				Math.max(limit * 2, 20),
			) as Candidate[];
			// Stable sort: matching the actual literal outranks weaker token/n-gram overlap.
			const literal = (row: Candidate) =>
				`${row.title}\n${row.content}`.normalize("NFKC").toLowerCase().includes(normalized);
			rows.sort((left, right) => Number(literal(right)) - Number(literal(left)));
			for (const row of rows) {
				if (result.size === limit) break;
				result.add(row.id);
			}
		}
		take(tiers.precise);
		// Exact identifier queries intentionally avoid polluting results with every
		// record that shares a generic identifier component (e.g. module_).
		if (
			result.size < limit &&
			!(tiers.exactCode && result.size > 0) &&
			tiers.broad !== tiers.precise
		)
			take(tiers.broad);
		return [...result];
	}

	stats(input: StorageFilter = {}) {
		// Aggregates all live active memories (including expired/superseded) unless
		// the caller explicitly requests a narrower population. Every group uses
		// precisely the same SQL predicates so totals remain coherent.
		const base = {
			...input,
			status: "all" as const,
			include_drafts: true,
			include_deleted: true,
			deleted_only: false,
			include_expired: true,
			include_superseded: true,
		};
		const selectedPolicy = {
			...input,
			include_expired: input.include_expired ?? true,
			include_superseded: input.include_superseded ?? true,
		};
		const selected = buildFilter(selectedPolicy, "m");
		const counts = this.db
			.prepare(`SELECT COUNT(*) AS total,COALESCE(SUM(embedding IS NOT NULL),0) AS embedded,
			COALESCE(SUM(superseded_by IS NOT NULL),0) AS superseded,
			COALESCE(SUM(valid_until IS NOT NULL AND valid_until<=?),0) AS expired
			FROM memories m WHERE 1=1${selected.sql}`)
			.get(Date.now(), ...selected.values) as {
			total: number;
			embedded: number;
			superseded: number;
			expired: number;
		};
		const group = (field: "category" | "scope" | "namespace") =>
			this.db
				.prepare(
					`SELECT ${field},COUNT(*) count FROM memories m WHERE 1=1${selected.sql} GROUP BY ${field} ORDER BY ${field}`,
				)
				.all(...selected.values);
		const all = buildFilter(base, "m");
		const lifecycle = this.db
			.prepare(`SELECT
			COALESCE(SUM(status='draft' AND deleted_at IS NULL),0) AS drafts,
			COALESCE(SUM(deleted_at IS NOT NULL),0) AS deleted
			FROM memories m WHERE 1=1${all.sql}`)
			.get(...all.values) as { drafts: number; deleted: number };
		const edgeFrom = buildFilter(selectedPolicy, "a");
		const edgeTo = buildFilter(selectedPolicy, "b");
		const edgeCount = this.db
			.prepare(`SELECT COUNT(*) n FROM memory_edges e
			JOIN memories a ON a.id=e.from_id JOIN memories b ON b.id=e.to_id
			WHERE 1=1${edgeFrom.sql}${edgeTo.sql}`)
			.get(...edgeFrom.values, ...edgeTo.values) as { n: number };
		const scopes = group("scope") as Array<{ scope: string; count: number }>;
		const sessionScope =
			input.origin === "project"
				? "project"
				: input.origin === "legacy-global"
					? "global"
					: input.scope;
		const sessionCount =
			input.origin === "global"
				? 0
				: sessionScope && sessionScope !== "all"
					? (
							this.db
								.prepare(`SELECT COUNT(*) n FROM sessions s WHERE
				EXISTS(SELECT 1 FROM session_memories sm JOIN memories m ON m.id=sm.memory_id WHERE sm.session_id=s.id AND m.scope=?)
				AND NOT EXISTS(SELECT 1 FROM session_memories sm JOIN memories m ON m.id=sm.memory_id WHERE sm.session_id=s.id AND m.scope<>?)`)
								.get(sessionScope, sessionScope) as { n: number }
						).n
					: (this.db.prepare("SELECT COUNT(*) n FROM sessions").get() as { n: number }).n;
		return {
			...counts,
			...lifecycle,
			visible: this.count(input),
			categories: group("category") as Array<{ category: string; count: number }>,
			scopes,
			origins: scopes.map((row) => ({
				origin: row.scope === "global" ? "legacy-global" : "project",
				count: row.count,
			})),
			namespaces: group("namespace") as Array<{ namespace: string; count: number }>,
			edges: edgeCount.n,
			sessions: sessionCount,
		};
	}

	history(id: string): Array<{ revision: number; snapshot: unknown; changed_at: number }> {
		return (
			this.db
				.prepare(
					"SELECT revision,snapshot,changed_at FROM revisions WHERE memory_id=? ORDER BY revision DESC LIMIT 50",
				)
				.all(id) as Array<{ revision: number; snapshot: string; changed_at: number }>
		).map((row) => ({ ...row, snapshot: JSON.parse(row.snapshot) as unknown }));
	}

	missingCount(model: string, input: StorageFilter = {}): number {
		const filter = buildFilter({ ...input, include_superseded: true, include_expired: true }, "m");
		return (
			this.db
				.prepare(
					`SELECT COUNT(*) n FROM memories m WHERE (embedding_model IS NULL OR embedding_model<>?)${filter.sql}`,
				)
				.get(model, ...filter.values) as { n: number }
		).n;
	}

	missing(
		model: string,
		limit: number,
		input: StorageFilter = {},
	): Array<{ id: string; content: string; revision: number }> {
		const filter = buildFilter({ ...input, include_superseded: true, include_expired: true }, "m");
		return this.db
			.prepare(`SELECT id,content,revision FROM memories m WHERE (embedding_model IS NULL OR embedding_model<>?)${filter.sql}
			ORDER BY updated_at DESC,id LIMIT ?`)
			.all(model, ...filter.values, limit) as Array<{
			id: string;
			content: string;
			revision: number;
		}>;
	}

	recent(input: StorageFilter = {}): StoredMemory[] {
		const filter = buildFilter(input, "m");
		return (
			this.db
				.prepare(`SELECT ${publicColumns("m")} FROM memories m WHERE m.importance>=3${filter.sql}
			ORDER BY m.updated_at DESC,m.id LIMIT 10`)
				.all(...filter.values) as PublicRow[]
		).map(publicRow);
	}

	exportRows(input: StorageFilter = {}): StoredMemory[] {
		const filter = buildFilter(
			{
				include_deleted: true,
				include_expired: true,
				include_superseded: true,
				status: "all",
				...input,
			},
			"m",
		);
		return (
			this.db
				.prepare(
					`SELECT ${publicColumns("m")} FROM memories m WHERE 1=1${filter.sql} ORDER BY m.created_at,m.id`,
				)
				.all(...filter.values) as PublicRow[]
		).map(publicRow);
	}
}
