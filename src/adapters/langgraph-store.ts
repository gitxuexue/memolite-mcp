import type Database from "better-sqlite3";
import { redactInput } from "../plugins/secret-redactor.js";
import { lexicalText, safeMatch } from "../utils/fts-sanitize.js";

// Upstream BaseStore deliberately types arbitrary JSON as Record<string, any>.
type JsonObject = Record<string, any>;
export interface LangGraphStoreOptions {
	/** Host-defined isolation key. Defaults to "default"; set per application. */
	tenant?: string;
	/** A host may provide a separate, read-only logical capability. */
	readOnly?: boolean;
}
type Item = {
	value: JsonObject;
	key: string;
	namespace: string[];
	createdAt: Date;
	updatedAt: Date;
};
type SearchItem = Item & { score?: number };
type GetOperation = { namespace: string[]; key: string };
type PutOperation = GetOperation & { value: JsonObject | null; index?: false | string[] };
type SearchOperation = {
	namespacePrefix: string[];
	filter?: JsonObject;
	limit?: number;
	offset?: number;
	query?: string;
};
type MatchCondition = { matchType: "prefix" | "suffix"; path: string[] };
type ListNamespacesOperation = {
	matchConditions?: MatchCondition[];
	maxDepth?: number;
	limit: number;
	offset: number;
};
type Operation = GetOperation | PutOperation | SearchOperation | ListNamespacesOperation;
type OperationResults<Tuple extends readonly Operation[]> = {
	[K in keyof Tuple]: Tuple[K] extends PutOperation
		? undefined
		: Tuple[K] extends SearchOperation
			? SearchItem[]
			: Tuple[K] extends GetOperation
				? Item | null
				: Tuple[K] extends ListNamespacesOperation
					? string[][]
					: never;
};
type Row = {
	namespace: string;
	item_key: string;
	value_json: string;
	created_at: number;
	updated_at: number;
	rank?: number;
};
const maxScanRows = 10000;

function pathValue(path: string[], allowEmpty = false, write = false) {
	if (
		!Array.isArray(path) ||
		path.length > 20 ||
		(!allowEmpty && !path.length) ||
		path.some(
			(label) =>
				typeof label !== "string" ||
				label.length > 128 ||
				label.includes(".") ||
				label.includes(":") ||
				label.includes("\0"),
		)
	) {
		throw new Error("Invalid LangGraph namespace.");
	}
	if (write && path[0] === "langgraph") throw new Error("Reserved LangGraph namespace.");
	redactInput(path, "reject");
	return JSON.stringify(path);
}
function keyValue(key: string) {
	if (typeof key !== "string" || !key.length || key.length > 256 || key.includes("\0"))
		throw new Error("Invalid LangGraph key.");
	redactInput(key, "reject");
	return key;
}
function integer(value: number | undefined, fallback: number, max: number) {
	const result = value ?? fallback;
	if (!Number.isInteger(result) || result < 0 || result > max)
		throw new Error("Invalid LangGraph pagination bounds.");
	return result;
}
function cloneJson(value: unknown, depth = 0, count = { n: 0 }): unknown {
	if (++count.n > 10000 || depth > 30)
		throw new Error("LangGraph state exceeds structural limits.");
	if (value === null || typeof value === "string" || typeof value === "boolean") return value;
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value !== "object" || value === null)
		throw new Error("LangGraph value must be JSON-compatible.");
	const prototype = Object.getPrototypeOf(value);
	if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null)
		throw new Error("LangGraph value must use plain JSON objects.");
	const descriptors = Object.getOwnPropertyDescriptors(value);
	if (Array.isArray(value)) {
		const output: unknown[] = [];
		if (value.length > 10000) throw new Error("LangGraph array exceeds safety limits.");
		for (let i = 0; i < value.length; i++) {
			const descriptor = descriptors[String(i)];
			if (!descriptor || !("value" in descriptor))
				throw new Error("Sparse or accessor arrays are unsupported.");
			output.push(cloneJson(descriptor.value, depth + 1, count));
		}
		return output;
	}
	const output: JsonObject = Object.create(null);
	for (const [key, descriptor] of Object.entries(descriptors)) {
		if (!descriptor.enumerable) continue;
		if (!("value" in descriptor)) throw new Error("Accessor properties are unsupported.");
		output[key] = cloneJson(descriptor.value, depth + 1, count);
	}
	return output;
}
function serialize(value: JsonObject) {
	if (value == null || typeof value !== "object" || Array.isArray(value))
		throw new Error("LangGraph value must be an object.");
	const clone = cloneJson(value);
	// KV semantics require an exact value round-trip. Reject detected secrets,
	// rather than silently changing keys or data. Historical state is not resanitized.
	redactInput(clone, "reject");
	const text = JSON.stringify(clone);
	if (Buffer.byteLength(text) > 256 * 1024)
		throw new Error("LangGraph value exceeds the 256 KiB limit.");
	return text;
}
function fieldValues(value: unknown, path: string): unknown[] {
	if (path === "$") return [value];
	const expression = /^[A-Za-z0-9_-]+(?:\[(?:\*|\d+)\])*(?:\.[A-Za-z0-9_-]+(?:\[(?:\*|\d+)\])*)*$/u;
	if (path.length > 256 || !expression.test(path))
		throw new Error("Unsupported LangGraph index path.");
	const tokens = path.match(/[A-Za-z0-9_-]+|\[(?:\*|\d+)\]/g) ?? [];
	if (tokens.length > 20) throw new Error("LangGraph index path too deep.");
	let values = [value];
	for (const token of tokens)
		values = values
			.flatMap((entry) => {
				if (token === "[*]") return Array.isArray(entry) ? entry : [];
				if (token.startsWith("[")) {
					const index = Number(token.slice(1, -1));
					return Array.isArray(entry) && index < entry.length ? [entry[index]] : [];
				}
				return entry && typeof entry === "object" && Object.hasOwn(entry, token)
					? [(entry as JsonObject)[token]]
					: [];
			})
			.slice(0, 1000);
	return values;
}
function lexicalValue(text: string, index?: false | string[]) {
	if (index === false) return "";
	const value = JSON.parse(text);
	if (index && (!Array.isArray(index) || index.length > 32))
		throw new Error("Too many LangGraph index paths.");
	const selected = index?.flatMap((path) => fieldValues(value, path)) ?? [value];
	return lexicalText(
		selected
			.map((entry) => (typeof entry === "string" ? entry : JSON.stringify(entry)))
			.join("\n")
			.slice(0, 200000),
	);
}
function item(row: Row): Item {
	return {
		value: JSON.parse(row.value_json),
		key: row.item_key,
		namespace: JSON.parse(row.namespace),
		createdAt: new Date(row.created_at),
		updatedAt: new Date(row.updated_at),
	};
}
function equal(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
	if (Array.isArray(a) !== Array.isArray(b)) return false;
	if (Array.isArray(a) && Array.isArray(b))
		return a.length === b.length && a.every((v, i) => equal(v, b[i]));
	const left = Object.keys(a),
		right = Object.keys(b);
	return (
		left.length === right.length &&
		left.every((k) => Object.hasOwn(b, k) && equal((a as JsonObject)[k], (b as JsonObject)[k]))
	);
}
function filterMatches(value: JsonObject, filter?: JsonObject) {
	if (!filter) return true;
	return Object.entries(filter).every(([key, expected]) => {
		const current = Object.hasOwn(value, key) ? value[key] : undefined;
		if (expected && typeof expected === "object" && !Array.isArray(expected)) {
			const operators = Object.entries(expected);
			if (operators.some(([op]) => op.startsWith("$")))
				return operators.every(([op, operand]) => {
					switch (op) {
						case "$eq":
							return equal(current, operand);
						case "$ne":
							return !equal(current, operand);
						case "$gt":
						case "$gte":
						case "$lt":
						case "$lte": {
							if (
								!(typeof current === "number" && typeof operand === "number") &&
								!(typeof current === "string" && typeof operand === "string")
							)
								return false;
							if (op === "$gt") return (current as number) > (operand as number);
							if (op === "$gte") return (current as number) >= (operand as number);
							if (op === "$lt") return (current as number) < (operand as number);
							return (current as number) <= (operand as number);
						}
						default:
							throw new Error("Unsupported LangGraph filter operator.");
					}
				});
		}
		return equal(current, expected);
	});
}
function prefixSql(prefix: string[]) {
	const exact = pathValue(prefix, true);
	if (!prefix.length) return { where: "", args: [] as unknown[] };
	const descendants = `${exact.slice(0, -1)},`;
	return {
		where: " AND (k.namespace = ? OR substr(k.namespace, 1, length(?)) = ?)",
		args: [exact, descendants, descendants],
	};
}

const schema = `
CREATE TABLE IF NOT EXISTS memolite_langgraph_kv (
 rowid INTEGER PRIMARY KEY, tenant TEXT NOT NULL, namespace TEXT NOT NULL, item_key TEXT NOT NULL,
 value_json TEXT NOT NULL, lexical TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
 UNIQUE(tenant, namespace, item_key)
);
CREATE INDEX IF NOT EXISTS memolite_langgraph_tenant_ns ON memolite_langgraph_kv(tenant, namespace);
CREATE VIRTUAL TABLE IF NOT EXISTS memolite_langgraph_fts USING fts5(lexical,content='memolite_langgraph_kv',content_rowid='rowid',tokenize='unicode61');
CREATE TRIGGER IF NOT EXISTS memolite_langgraph_ai AFTER INSERT ON memolite_langgraph_kv BEGIN
 INSERT INTO memolite_langgraph_fts(rowid, lexical) VALUES (new.rowid, new.lexical);
END;
CREATE TRIGGER IF NOT EXISTS memolite_langgraph_ad AFTER DELETE ON memolite_langgraph_kv BEGIN
 INSERT INTO memolite_langgraph_fts(memolite_langgraph_fts,rowid,lexical) VALUES ('delete',old.rowid,old.lexical);
END;
CREATE TRIGGER IF NOT EXISTS memolite_langgraph_au AFTER UPDATE OF lexical ON memolite_langgraph_kv BEGIN
 INSERT INTO memolite_langgraph_fts(memolite_langgraph_fts,rowid,lexical) VALUES ('delete',old.rowid,old.lexical);
 INSERT INTO memolite_langgraph_fts(rowid, lexical) VALUES (new.rowid, new.lexical);
END;`;

/**
 * Framework-independent LangGraph KV implementation. Use the factory below
 * to construct a real native BaseStore subclass. Arbitrary KV state uses its own table in the caller-owned project
 * SQLite connection, not the domain memory table. Search is FTS5 lexical
 * ranking, not embedding/vector similarity. Native store calls are explicit.
 */
export class MemoLiteLangGraphStore {
	private readonly tenant: string;
	private readonly readOnly: boolean;
	constructor(
		private readonly db: Database.Database,
		options: LangGraphStoreOptions = {},
	) {
		this.tenant = options.tenant ?? "default";
		if (!/^[\p{L}\p{N}_.:/-]{1,80}$/u.test(this.tenant))
			throw new Error("Invalid LangGraph tenant.");
		redactInput(this.tenant, "reject");
		this.readOnly = !!options.readOnly;
		if (!this.readOnly) this.db.transaction(() => this.db.exec(schema))();
		else if (
			!this.db.prepare("SELECT name FROM sqlite_master WHERE name='memolite_langgraph_kv'").get()
		) {
			throw new Error("LangGraph store is not initialized.");
		}
	}
	private read(namespace: string[], key: string): Item | null {
		const row = this.db
			.prepare(
				"SELECT namespace,item_key,value_json,created_at,updated_at FROM memolite_langgraph_kv WHERE tenant=? AND namespace=? AND item_key=?",
			)
			.get(this.tenant, pathValue(namespace, true), keyValue(key)) as Row | undefined;
		return row ? item(row) : null;
	}
	private write(op: PutOperation) {
		if (this.readOnly) throw new Error("LangGraph store is read-only.");
		const ns = pathValue(op.namespace, op.value === null, op.value !== null);
		const key = keyValue(op.key);
		if (op.value === null) {
			this.db
				.prepare("DELETE FROM memolite_langgraph_kv WHERE tenant=? AND namespace=? AND item_key=?")
				.run(this.tenant, ns, key);
			return;
		}
		const serialized = serialize(op.value);
		const lexical = lexicalValue(serialized, op.index);
		const now = Date.now();
		this.db
			.prepare(`INSERT INTO memolite_langgraph_kv(tenant,namespace,item_key,value_json,lexical,created_at,updated_at) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(tenant,namespace,item_key) DO UPDATE SET value_json=excluded.value_json,lexical=excluded.lexical,updated_at=excluded.updated_at`)
			.run(this.tenant, ns, key, serialized, lexical, now, now);
	}
	private scan(op: SearchOperation): SearchItem[] {
		const limit = integer(op.limit, 10, 1000);
		const offset = integer(op.offset, 0, 10000);
		if (!limit) return [];
		if (op.filter) redactInput(cloneJson(op.filter), "reject");
		const prefix = prefixSql(op.namespacePrefix);
		const columns = "k.namespace,k.item_key,k.value_json,k.created_at,k.updated_at";
		let rows: Iterable<Row>;
		if (op.query !== undefined && (typeof op.query !== "string" || op.query.length > 1000))
			throw new Error("Invalid LangGraph query.");
		if (op.query?.trim()) {
			const query = safeMatch(redactInput(op.query, "reject").value);
			if (!query) return [];
			rows = this.db
				.prepare(`SELECT ${columns}, bm25(memolite_langgraph_fts) AS rank
        FROM memolite_langgraph_fts JOIN memolite_langgraph_kv k ON k.rowid=memolite_langgraph_fts.rowid
        WHERE memolite_langgraph_fts MATCH ? AND k.tenant=?${prefix.where}
        ORDER BY rank,k.namespace,k.item_key`)
				.iterate(query, this.tenant, ...prefix.args) as Iterable<Row>;
		} else {
			rows = this.db
				.prepare(`SELECT ${columns} FROM memolite_langgraph_kv k
        WHERE k.tenant=?${prefix.where} ORDER BY k.updated_at DESC,k.namespace,k.item_key`)
				.iterate(this.tenant, ...prefix.args) as Iterable<Row>;
		}
		const result: SearchItem[] = [];
		let scanned = 0,
			skipped = 0;
		for (const row of rows) {
			if (++scanned > maxScanRows)
				throw new Error("LangGraph search exceeds scan safety bound; narrow its namespace/filter.");
			const candidate = item(row);
			if (!filterMatches(candidate.value, op.filter)) continue;
			if (skipped++ < offset) continue;
			// bm25 is lower-is-better, native FTS ranks are not cosine similarities.
			// Omit score rather than misleading the native SDK about its meaning.
			result.push(candidate);
			if (result.length >= limit) break;
		}
		return result;
	}
	private namespaces(op: ListNamespacesOperation) {
		const limit = integer(op.limit, 100, 1000);
		const offset = integer(op.offset, 0, 10000);
		const depth = op.maxDepth === undefined ? undefined : integer(op.maxDepth, 20, 20);
		const conditions = op.matchConditions ?? [];
		if (conditions.length > 20) throw new Error("Too many LangGraph namespace conditions.");
		for (const condition of conditions) {
			if (condition.matchType !== "prefix" && condition.matchType !== "suffix")
				throw new Error("Invalid namespace match type.");
			pathValue(condition.path, true);
		}
		const rows = this.db
			.prepare(
				"SELECT DISTINCT namespace FROM memolite_langgraph_kv WHERE tenant=? ORDER BY namespace",
			)
			.iterate(this.tenant) as Iterable<{ namespace: string }>;
		const result: string[][] = [];
		const unique = new Set<string>();
		let scanned = 0;
		for (const row of rows) {
			if (++scanned > maxScanRows)
				throw new Error("LangGraph namespace listing exceeds safety bound.");
			const path = JSON.parse(row.namespace) as string[];
			if (
				!conditions.every(({ matchType, path: target }) => {
					if (target.length > path.length) return false;
					const start = matchType === "prefix" ? 0 : path.length - target.length;
					return target.every((segment, i) => segment === "*" || path[start + i] === segment);
				})
			)
				continue;
			const sliced = depth === undefined ? path : path.slice(0, depth);
			const key = JSON.stringify(sliced);
			if (!unique.has(key)) {
				unique.add(key);
				result.push(sliced);
			}
		}
		return result.slice(offset, offset + limit);
	}
	async batch<Op extends Operation[]>(operations: Op): Promise<OperationResults<Op>> {
		if (!Array.isArray(operations) || operations.length > 1000)
			throw new Error("LangGraph batch too large.");
		// Execute in order, atomically; an invalid later operation rolls back writes.
		return this.db.transaction(() =>
			operations.map((operation) => {
				if ("namespacePrefix" in operation) return this.scan(operation);
				if ("namespace" in operation) {
					if ("value" in operation) {
						this.write(operation);
						return undefined;
					}
					return this.read(operation.namespace, operation.key);
				}
				if ("limit" in operation || "offset" in operation || "matchConditions" in operation)
					return this.namespaces(operation);
				throw new Error("Unknown LangGraph operation.");
			}),
		)() as OperationResults<Op>;
	}
	async get(namespace: string[], key: string) {
		return (await this.batch([{ namespace, key }]))[0] ?? null;
	}
	async put(namespace: string[], key: string, value: JsonObject, index?: false | string[]) {
		await this.batch([{ namespace, key, value, index }]);
	}
	async delete(namespace: string[], key: string) {
		await this.batch([{ namespace, key, value: null }]);
	}
	async search(namespacePrefix: string[], options: Omit<SearchOperation, "namespacePrefix"> = {}) {
		return (await this.batch([{ ...options, namespacePrefix }]))[0] ?? [];
	}
	async listNamespaces(
		options: {
			prefix?: string[];
			suffix?: string[];
			maxDepth?: number;
			limit?: number;
			offset?: number;
		} = {},
	) {
		const conditions: MatchCondition[] = [];
		if (options.prefix) conditions.push({ matchType: "prefix", path: options.prefix });
		if (options.suffix) conditions.push({ matchType: "suffix", path: options.suffix });
		return (
			(
				await this.batch([
					{
						matchConditions: conditions,
						maxDepth: options.maxDepth,
						limit: options.limit ?? 100,
						offset: options.offset ?? 0,
					},
				])
			)[0] ?? []
		);
	}
	start(): void {}
	stop(): void {} // The host owns the supplied connection.
}

/**
 * Construct a real native LangGraph BaseStore subclass by injecting the SDK's
 * public BaseStore constructor. Conditional batch result types differ subtly
 * between SDK versions, so the subclass uses their own public inherited type
 * rather than making the framework a required package dependency.
 */
export function createMemoLiteLangGraphStore<
	T extends abstract new (
		...args: any[]
	) => { batch: (...args: any[]) => Promise<unknown> },
>(BaseStore: T, db: Database.Database, options?: LangGraphStoreOptions): InstanceType<T> {
	const storage = new MemoLiteLangGraphStore(db, options);
	const NativeBase = BaseStore as unknown as new () => {
		batch(operations: Operation[]): Promise<unknown>;
	};
	class NativeStore extends NativeBase {
		override batch(operations: Operation[]) {
			return storage.batch(operations);
		}
	}
	return new NativeStore() as unknown as InstanceType<T>;
}
