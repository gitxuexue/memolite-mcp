import type Database from "better-sqlite3";
import type { ListInput } from "../types.js";
import type {
	GraphNeighbor,
	MemoryContext,
	MemoryEdge,
	Relation,
	StorageFilter,
} from "../ports/storage.js";
import { relations } from "../ports/storage.js";
import { buildFilter, publicColumns, publicRow, type PublicRow } from "./memory-model.js";
import type { MemoryRepository } from "./memory-repo.js";

/** Relationship and bounded graph-query adapter. */
export class GraphRepository {
	constructor(
		private readonly db: Database.Database,
		private readonly memory: MemoryRepository,
	) {}
	graphList(input: ListInput & StorageFilter) {
		const nodes = this.memory.list(input);
		const ids = nodes.map((node) => node.id);
		const edges = !ids.length
			? []
			: (this.db
					.prepare(`SELECT * FROM memory_edges
			WHERE from_id IN (SELECT value FROM json_each(?)) AND to_id IN (SELECT value FROM json_each(?))
			ORDER BY created_at DESC,from_id,to_id,relation LIMIT 1000`)
					.all(JSON.stringify(ids), JSON.stringify(ids)) as MemoryEdge[]);
		return {
			nodes,
			edges,
			total: this.memory.count(input),
			offset: input.offset,
			limit: input.limit,
		};
	}

	/** Link new -> old for supersedes; the old memory is excluded from default search. */
	link(fromId: string, toId: string, relation: Relation): MemoryEdge {
		if (fromId === toId) throw new Error("Cannot link a memory to itself");
		if (!relations.includes(relation)) throw new Error("Invalid relation");
		return this.memory.transaction(() => {
			const [from, to] = this.memory.getByIds([fromId, toId]);
			if (!from || !to) throw new Error("Memory not found");
			if (from.deleted_at != null || to.deleted_at != null)
				throw new Error("Cannot link trashed memories");
			if (from.namespace !== to.namespace)
				throw new Error("Cannot link memories across namespaces");
			if (relation === "supersedes") {
				const cycle = this.db
					.prepare(`WITH RECURSIVE descendants(id) AS (
          SELECT to_id FROM memory_edges WHERE from_id=? AND relation='supersedes'
          UNION SELECT e.to_id FROM memory_edges e JOIN descendants d ON e.from_id=d.id WHERE relation='supersedes'
        ) SELECT 1 FROM descendants WHERE id=? LIMIT 1`)
					.get(toId, fromId);
				if (cycle) throw new Error("Supersedes relation would create a cycle");
			}
			const inserted = this.db
				.prepare(
					"INSERT OR IGNORE INTO memory_edges(from_id,to_id,relation,created_at) VALUES(?,?,?,?)",
				)
				.run(fromId, toId, relation, Date.now());
			if (relation === "supersedes" && inserted.changes) {
				this.memory.reconcileSupersession(toId);
			}
			return this.db
				.prepare("SELECT * FROM memory_edges WHERE from_id=? AND to_id=? AND relation=?")
				.get(fromId, toId, relation) as MemoryEdge;
		});
	}

	unlink(fromId: string, toId: string, relation: Relation): boolean {
		return this.memory.transaction(() => {
			const result = this.db
				.prepare("DELETE FROM memory_edges WHERE from_id=? AND to_id=? AND relation=?")
				.run(fromId, toId, relation);
			if (relation === "supersedes" && result.changes) this.memory.reconcileSupersession(toId);
			return result.changes === 1;
		});
	}

	edges(ids?: string[], limit = 300, input: StorageFilter = {}): MemoryEdge[] {
		const bounded = Math.min(Math.max(0, Math.trunc(limit)), 1000);
		if (ids && !ids.length) return [];
		const policy = {
			status: "all" as const,
			include_deleted: true,
			include_expired: true,
			include_superseded: true,
			...input,
		};
		const from = buildFilter(policy, "a");
		const to = buildFilter(policy, "b");
		const condition = ids
			? ` AND (e.from_id IN (SELECT value FROM json_each(?)) ${input.induced_edges ? "AND" : "OR"} e.to_id IN (SELECT value FROM json_each(?)))`
			: "";
		const args = ids ? [JSON.stringify(ids), JSON.stringify(ids)] : [];
		return this.db
			.prepare(`SELECT e.* FROM memory_edges e
			JOIN memories a ON a.id=e.from_id JOIN memories b ON b.id=e.to_id
			WHERE 1=1${from.sql}${to.sql}${condition}
			ORDER BY e.created_at DESC,e.from_id,e.to_id,e.relation LIMIT ?`)
			.all(...from.values, ...to.values, ...args, bounded) as MemoryEdge[];
	}

	graphNeighbors(ids: string[], depth = 1, limit = 30, input: StorageFilter = {}): GraphNeighbor[] {
		if (!ids.length || limit <= 0) return [];
		const boundedDepth = Math.min(2, Math.max(1, Math.trunc(depth)));
		const policy = { ...input, query: undefined, include_expired: true, include_superseded: true };
		const seedFilter = buildFilter(policy, "seed");
		const candidate = buildFilter(policy, "candidate");
		// UNION ALL includes different routes, then the shortest route per neighbor is kept.
		// LIMIT 10000 caps the recursive CTE's expansion in dense graphs.
		return this.db
			.prepare(`WITH RECURSIVE
      seeds(id) AS (SELECT seed.id FROM json_each(?) j JOIN memories seed ON seed.id=j.value WHERE 1=1${seedFilter.sql}),
      walk(id,depth,via,visited) AS (
        SELECT id,0,'relates_to','|'||id||'|' FROM seeds
        UNION ALL
        SELECT e.to_id,w.depth+1,e.relation,w.visited||e.to_id||'|' FROM walk w
          JOIN memory_edges e ON e.from_id=w.id JOIN memories candidate ON candidate.id=e.to_id
          WHERE w.depth<? AND instr(w.visited,'|'||e.to_id||'|')=0${candidate.sql}
        UNION ALL
        SELECT e.from_id,w.depth+1,e.relation,w.visited||e.from_id||'|' FROM walk w
          JOIN memory_edges e ON e.to_id=w.id JOIN memories candidate ON candidate.id=e.from_id
          WHERE w.depth<? AND instr(w.visited,'|'||e.from_id||'|')=0${candidate.sql}
        LIMIT 10000
      ),
      ranked AS (SELECT id,depth,via,row_number() OVER(PARTITION BY id ORDER BY depth,via) AS n FROM walk
        WHERE depth>0 AND id NOT IN (SELECT id FROM seeds))
      SELECT id,depth,via FROM ranked WHERE n=1 ORDER BY depth,id LIMIT ?`)
			.all(
				JSON.stringify(ids.slice(0, 100)),
				...seedFilter.values,
				boundedDepth,
				...candidate.values,
				boundedDepth,
				...candidate.values,
				Math.min(limit, 100),
			) as GraphNeighbor[];
	}

	context(id: string, limit = 20): MemoryContext {
		const target = this.memory.get(id);
		if (!target) throw new Error("Memory not found");
		const policy: StorageFilter = {
			scope: target.scope,
			namespace: target.namespace,
			include_superseded: true,
			include_expired: true,
			status: target.status ?? "active",
		};
		const neighbors = this.graphNeighbors([id], 2, limit, policy);
		const ids = [id, ...neighbors.map((neighbor) => neighbor.id)];
		const timeline = this.db
			.prepare(`WITH anchors AS (SELECT session_id,seq FROM session_memories WHERE memory_id=?),
      ranked AS (SELECT sm.memory_id,MIN(abs(sm.seq-a.seq)) distance,MIN(sm.seq) seq
        FROM anchors a JOIN session_memories sm ON sm.session_id=a.session_id
        JOIN memories candidate ON candidate.id=sm.memory_id
        WHERE sm.memory_id<>? AND candidate.namespace=? AND candidate.scope=? AND candidate.deleted_at IS NULL AND candidate.status=? GROUP BY sm.memory_id ORDER BY distance,seq,sm.memory_id LIMIT ?)
      SELECT ${publicColumns("m")} FROM ranked r JOIN memories m ON m.id=r.memory_id
      ORDER BY r.seq,m.id`)
			.all(
				id,
				id,
				target.namespace ?? "default",
				target.scope,
				target.status ?? "active",
				Math.min(limit, 50),
			) as PublicRow[];
		return {
			neighbors: this.memory.getByIds(neighbors.map((neighbor) => neighbor.id)),
			edges: this.edges(ids, limit * 4, policy),
			timeline: timeline.map(publicRow),
		};
	}

	/** Always read current database state; another process may create an edge at any time. */
	hasEdges(filter?: StorageFilter): boolean {
		if (!this.db.prepare("SELECT 1 FROM memory_edges LIMIT 1").get()) return false;
		if (!filter) return true;
		const policy = { ...filter, query: undefined, include_expired: true, include_superseded: true };
		const from = buildFilter(policy, "a"),
			to = buildFilter(policy, "b");
		return Boolean(
			this.db
				.prepare(`SELECT 1 FROM memory_edges e
			JOIN memories a ON a.id=e.from_id JOIN memories b ON b.id=e.to_id
			WHERE 1=1${from.sql}${to.sql} LIMIT 1`)
				.get(...from.values, ...to.values),
		);
	}
}
