import type Database from "better-sqlite3";
import type { StoragePort } from "../ports/storage.js";
import { MemoryRepository } from "./memory-repo.js";
import { GraphRepository } from "./graph-repo.js";
import { SessionRepository } from "./session-repo.js";
import type { VectorIndexOptions } from "./vector-index.js";

export { contentHash, cleanTags } from "./memory-model.js";
export type RepositoryOptions = VectorIndexOptions;

/** Public storage facade preserving the existing repository API. */
export class Repository implements StoragePort {
	private readonly memories: MemoryRepository;
	private readonly graph: GraphRepository;
	private readonly session: SessionRepository;
	constructor(
		readonly db: Database.Database,
		options: RepositoryOptions = {},
	) {
		this.session = new SessionRepository(db);
		this.memories = new MemoryRepository(db, this.session, options);
		this.graph = new GraphRepository(db, this.memories);
	}
	get vectorBackend() {
		return this.memories.vectorBackend;
	}
	transaction<T>(fn: () => T): T {
		return this.memories.transaction(fn);
	}
	row(...args: Parameters<MemoryRepository["row"]>) {
		return this.memories.row(...args);
	}
	get(...args: Parameters<MemoryRepository["get"]>) {
		return this.memories.get(...args);
	}
	getByIds(...args: Parameters<MemoryRepository["getByIds"]>) {
		return this.memories.getByIds(...args);
	}
	exact(...args: Parameters<MemoryRepository["exact"]>) {
		return this.memories.exact(...args);
	}
	create(...args: Parameters<MemoryRepository["create"]>) {
		return this.memories.create(...args);
	}
	update(...args: Parameters<MemoryRepository["update"]>) {
		return this.memories.update(...args);
	}
	deduplicate(...args: Parameters<MemoryRepository["deduplicate"]>) {
		return this.memories.deduplicate(...args);
	}
	delete(...args: Parameters<MemoryRepository["delete"]>) {
		return this.memories.delete(...args);
	}
	softDelete(...args: Parameters<MemoryRepository["softDelete"]>) {
		return this.memories.softDelete(...args);
	}
	restore(...args: Parameters<MemoryRepository["restore"]>) {
		return this.memories.restore(...args);
	}
	purge(...args: Parameters<MemoryRepository["purge"]>) {
		return this.memories.purge(...args);
	}
	confirmDraft(...args: Parameters<MemoryRepository["confirmDraft"]>) {
		return this.memories.confirmDraft(...args);
	}
	touch(...args: Parameters<MemoryRepository["touch"]>) {
		return this.memories.touch(...args);
	}
	list(...args: Parameters<MemoryRepository["list"]>) {
		return this.memories.list(...args);
	}
	count(...args: Parameters<MemoryRepository["count"]>) {
		return this.memories.count(...args);
	}
	keyword(...args: Parameters<MemoryRepository["keyword"]>) {
		return this.memories.keyword(...args);
	}
	semantic(...args: Parameters<MemoryRepository["semantic"]>) {
		return this.memories.semantic(...args);
	}
	stats(...args: Parameters<MemoryRepository["stats"]>) {
		return this.memories.stats(...args);
	}
	history(...args: Parameters<MemoryRepository["history"]>) {
		return this.memories.history(...args);
	}
	missingCount(...args: Parameters<MemoryRepository["missingCount"]>) {
		return this.memories.missingCount(...args);
	}
	missing(...args: Parameters<MemoryRepository["missing"]>) {
		return this.memories.missing(...args);
	}
	setEmbedding(...args: Parameters<MemoryRepository["setEmbedding"]>) {
		return this.memories.setEmbedding(...args);
	}
	recent(...args: Parameters<MemoryRepository["recent"]>) {
		return this.memories.recent(...args);
	}
	exportRows(...args: Parameters<MemoryRepository["exportRows"]>) {
		return this.memories.exportRows(...args);
	}
	backup(...args: Parameters<MemoryRepository["backup"]>) {
		return this.memories.backup(...args);
	}
	dbSize(...args: Parameters<MemoryRepository["dbSize"]>) {
		return this.memories.dbSize(...args);
	}
	diagnostics(...args: Parameters<MemoryRepository["diagnostics"]>) {
		return this.memories.diagnostics(...args);
	}
	prepareSq8(...args: Parameters<MemoryRepository["prepareSq8"]>) {
		return this.memories.prepareSq8(...args);
	}
	changeVersion(...args: Parameters<MemoryRepository["changeVersion"]>) {
		return this.memories.changeVersion(...args);
	}
	graphList(...args: Parameters<GraphRepository["graphList"]>) {
		return this.graph.graphList(...args);
	}
	link(...args: Parameters<GraphRepository["link"]>) {
		return this.graph.link(...args);
	}
	unlink(...args: Parameters<GraphRepository["unlink"]>) {
		return this.graph.unlink(...args);
	}
	edges(...args: Parameters<GraphRepository["edges"]>) {
		return this.graph.edges(...args);
	}
	graphNeighbors(...args: Parameters<GraphRepository["graphNeighbors"]>) {
		return this.graph.graphNeighbors(...args);
	}
	context(...args: Parameters<GraphRepository["context"]>) {
		return this.graph.context(...args);
	}
	hasEdges(...args: Parameters<GraphRepository["hasEdges"]>) {
		return this.graph.hasEdges(...args);
	}
	ensureSession(...args: Parameters<SessionRepository["ensureSession"]>) {
		return this.session.ensureSession(...args);
	}
	attachSession(...args: Parameters<SessionRepository["attachSession"]>) {
		return this.session.attachSession(...args);
	}
	sessions(...args: Parameters<SessionRepository["sessions"]>) {
		return this.session.sessions(...args);
	}
}
