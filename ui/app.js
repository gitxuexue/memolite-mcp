/** Same-origin workbench: no remote assets, no persisted authentication, no HTML injection. */
const $ = (id) => document.getElementById(id);
const state = {
	stats: {},
	memories: [],
	nodes: [],
	edges: [],
	replay: {},
	token: "",
	zoom: 1,
	active: null,
	view: "overview",
	refreshId: 0,
	searchId: 0,
	detailId: 0,
	connected: false,
};
const categories = {
	architecture: "#62e0cb",
	pitfall: "#f7ab7b",
	preference: "#b39df8",
	convention: "#84baff",
	general: "#9aadd2",
};
const palette = Object.values(categories);
const fmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const integer = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const isRecord = (value) => value && typeof value === "object" && !Array.isArray(value);
const list = (value) => (Array.isArray(value) ? value : []);
const records = (value) => list(value).filter(isRecord);
const text = (value, fallback = "—") =>
	typeof value === "string" && value.trim() ? value : fallback;
const finite = (value) => (typeof value === "number" && Number.isFinite(value) ? value : null);
const count = (value) => (finite(value) === null ? "—" : integer.format(value));
const num = (value) => (finite(value) === null ? "—" : fmt.format(value));
const date = (value) => {
	if (!value) return "—";
	const d = new Date(value);
	return Number.isFinite(d.valueOf())
		? d.toLocaleDateString(undefined, {
				month: "short",
				day: "numeric",
				year: "numeric",
			})
		: "—";
};
const title = (m) =>
	text(m?.title, text(m?.content, "Untitled memory").split("\n")[0]).slice(0, 120);
const category = (m) => text(m?.category, "general");
const color = (name) =>
	categories[name] ||
	palette[[...String(name)].reduce((n, c) => n + c.charCodeAt(0), 0) % palette.length];
const idOf = (m) => (typeof m?.id === "string" ? m.id : "");
const el = (tag, cls, value) => {
	const n = document.createElement(tag);
	if (cls) n.className = cls;
	if (value !== undefined) n.textContent = String(value);
	return n;
};
const svg = (tag, attrs = {}) => {
	const n = document.createElementNS("http://www.w3.org/2000/svg", tag);
	for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
	return n;
};
const clear = (parent, ...children) => parent.replaceChildren(...children);
const visible = (node, yes = true) => node.classList.toggle("hidden", !yes);
const empty = (heading, description) => {
	const e = el("div", "empty");
	e.append(el("strong", "", heading), el("p", "", description));
	return e;
};
const tag = (value) => el("span", "tag", value);
const dot = (value) => {
	const d = el("span", "category-dot");
	d.style.backgroundColor = color(value);
	d.setAttribute("aria-hidden", "true");
	return d;
};
const metric = (heading, value, sub, symbol, status = false) => {
	const m = el("article", "metric");
	const h = el("div", "metric-top");
	h.append(el("span", "metric-label", heading), el("span", "metric-symbol", symbol));
	m.append(
		h,
		el("div", "metric-value" + (status ? " status" : ""), value),
		el("div", "metric-sub", sub),
	);
	return m;
};
const details = (parent, pairs) =>
	clear(parent, ...pairs.flatMap(([k, v]) => [el("dt", "", k), el("dd", "", v)]));
function normalizeEdge(edge) {
	const from = edge.from_id ?? edge.fromId ?? edge.source_id ?? edge.source ?? edge.from;
	const to = edge.to_id ?? edge.toId ?? edge.target_id ?? edge.target ?? edge.to;
	return {
		from: typeof from === "string" ? from : idOf(from),
		to: typeof to === "string" ? to : idOf(to),
		relation: text(edge.relation ?? edge.type, "relates_to"),
	};
}
function normalizeGraph(data) {
	state.nodes = records(data?.nodes ?? data?.items ?? data?.memories)
		.filter((m) => idOf(m))
		.slice(0, 100);
	state.edges = records(data?.edges)
		.map(normalizeEdge)
		.filter((e) => e.from && e.to)
		.slice(0, 300);
}
function objectCounts(value) {
	if (Array.isArray(value))
		return value.flatMap((x) =>
			isRecord(x)
				? [[text(x.category ?? x.name ?? x.scope, "Unknown"), finite(x.count ?? x.total) ?? 0]]
				: [],
		);
	if (isRecord(value)) return Object.entries(value).filter(([, x]) => finite(x) !== null);
	return [];
}
function localCounts(data = state.memories) {
	const map = new Map();
	for (const m of data) map.set(category(m), (map.get(category(m)) ?? 0) + 1);
	return [...map.entries()];
}
async function request(path, body) {
	// Never forward bearer tokens outside this explicitly same-origin /api route.
	if (!path.startsWith("/api/")) throw new Error("Unexpected API route");
	const headers = { Accept: "application/json" };
	if (state.token) headers.Authorization = "Bearer " + state.token;
	if (body !== undefined) headers["Content-Type"] = "application/json";
	const response = await fetch(path, {
		method: body === undefined ? "GET" : "POST",
		headers,
		credentials: "same-origin",
		cache: "no-store",
		referrerPolicy: "no-referrer",
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
		signal: AbortSignal.timeout(20_000),
	});
	if (!response.ok)
		throw new Error(
			response.status === 401 || response.status === 403
				? "Authorization required. Enter the local server bearer token in connection settings."
				: `Local API returned HTTP ${response.status}.`,
		);
	const data = await response.json();
	if (!isRecord(data) && !Array.isArray(data))
		throw new Error("Unexpected response from local API.");
	if (isRecord(data) && data.error && !data.items && !data.results && !data.nodes)
		throw new Error("The local API could not complete the request.");
	return data;
}
function errorMessage(error) {
	return error?.name === "TimeoutError"
		? "The local API did not respond within 20 seconds."
		: text(error?.message, "Unable to connect to the local API.");
}
function status(connected, message = "") {
	state.connected = connected;
	const badge = $("connection-badge");
	badge.classList.toggle("offline", !connected);
	const d = el("span", "dot");
	clear(badge, d, document.createTextNode(connected ? " Local API ready" : " Offline"));
	visible($("error-banner"), !!message);
	$("error-message").textContent = message;
}
function renderStats() {
	const stats = state.stats,
		total = finite(stats.total ?? stats.total_memories ?? stats.memory_count);
	const embedded = finite(stats.embedded ?? stats.embedded_count);
	const graphCount =
		finite(stats.edge_count ?? stats.graph_edges ?? stats.edges_count ?? stats.edges) ??
		state.edges.length;
	const embedding = text(stats.embedding_status, text(stats.embedding?.status, "Unknown"));
	clear(
		$("metrics"),
		metric(
			"Stored memories",
			count(total ?? (state.connected ? state.memories.length : null)),
			"Durable records",
			"◫",
		),
		metric(
			"Embedded",
			count(embedded),
			total && embedded !== null
				? num((100 * embedded) / total) + "% of records"
				: "Local semantic index",
			"◈",
		),
		metric("Relationships", state.connected ? count(graphCount) : "—", "Graph edges", "⌘"),
		metric("Embedding", embedding, "Model availability", "◎", true),
	);
	$("footer-version").textContent = stats.schema_version
		? `Schema v${stats.schema_version} · Local workspace`
		: "Local workspace";
	renderHygiene();
	renderReplay();
}
function renderMemoryButton(m, subtitle) {
	const b = el("button", "memory-button");
	b.type = "button";
	const info = el("span", "");
	info.style.minWidth = "0";
	info.append(
		el("strong", "", title(m)),
		el(
			"small",
			"",
			subtitle ??
				`${category(m)} · ${text(m.namespace, text(m.scope, "project"))} · ${date(m.updated_at)}`,
		),
	);
	const labels = el("span", "memory-labels");
	if (m.superseded_by) labels.append(tag("superseded"));
	if (m.valid_until && new Date(m.valid_until).valueOf() < Date.now())
		labels.append(tag("expired"));
	if (m.revision > 1) labels.append(tag(`rev ${m.revision}`));
	if (labels.childElementCount) info.append(labels);
	const arrow = svg("svg", {
		viewBox: "0 0 24 24",
		fill: "none",
		stroke: "currentColor",
		"stroke-width": 1.7,
		"aria-hidden": true,
	});
	arrow.append(svg("path", { d: "M8 5l7 7-7 7" }));
	b.append(dot(category(m)), info, arrow);
	b.addEventListener("click", () => inspect(idOf(m), m));
	return b;
}
function renderMemories() {
	const value = $("memory-filter").value.trim().toLowerCase();
	const filtered = state.memories.filter((m) =>
		[title(m), m.content, category(m), m.namespace, m.scope, ...list(m.tags)]
			.join(" ")
			.toLowerCase()
			.includes(value),
	);
	clear(
		$("memories"),
		...(filtered.length
			? filtered.slice(0, 8).map((m) => renderMemoryButton(m))
			: [
					empty(
						value ? "No matching displayed memories" : "No stored memories yet",
						value
							? "Try a different filter."
							: "Connect a coding agent and store its first memory.",
					),
				]),
	);
	$("memory-count").textContent = state.connected
		? `Showing ${Math.min(8, filtered.length)} of ${filtered.length} loaded record${filtered.length === 1 ? "" : "s"}${value ? " (filtered)" : ""}.`
		: "Connect to the local API to see records.";
}
function refreshCategoryFilter() {
	const select = $("category-filter"),
		previous = select.value;
	const values = [...new Set(state.nodes.map(category))].sort();
	clear(select, el("option", "", "All categories"));
	select.firstChild.value = "";
	for (const c of values) {
		const o = el("option", "", c);
		o.value = c;
		select.append(o);
	}
	if (values.includes(previous)) select.value = previous;
}
function positions(nodes) {
	// Distribute by category around the centre; deterministic radial arrangement.
	const groups = new Map();
	for (const m of nodes) {
		const k = category(m);
		if (!groups.has(k)) groups.set(k, []);
		groups.get(k).push(m);
	}
	const keys = [...groups.keys()],
		output = new Map();
	keys.forEach((k, g) => {
		const items = groups.get(k);
		const a = keys.length === 1 ? 0 : -Math.PI / 2 + (2 * Math.PI * g) / keys.length;
		const cx = 360 + (keys.length === 1 ? 0 : 206 * Math.cos(a));
		const cy = 200 + (keys.length === 1 ? 0 : 120 * Math.sin(a));
		const spacing = keys.length === 1 ? 85 : 45;
		items.forEach((m, i) => {
			let x = cx,
				y = cy;
			if (items.length > 1) {
				const angle = i * 2.3999632297 - Math.PI / 2;
				const rad = Math.min(keys.length === 1 ? 145 : 85, spacing * Math.sqrt(i + 0.7));
				x += Math.cos(angle) * rad;
				y += Math.sin(angle) * rad * 0.69;
			}
			const id = idOf(m);
			output.set(id, {
				x: Math.round(Math.max(68, Math.min(652, x))),
				y: Math.round(Math.max(38, Math.min(350, y))),
				m,
			});
		});
	});
	return output;
}
function renderGraph() {
	const filter = $("category-filter").value;
	const nodes = state.nodes.filter((m) => !filter || category(m) === filter).slice(0, 64);
	const loc = positions(nodes),
		edges = state.edges.filter((e) => loc.has(e.from) && loc.has(e.to));
	$("graph-count").textContent = `${nodes.length} nodes · ${edges.length} edges`;
	const graph = $("graph");
	const accessibleTitle = svg("title", { id: "graph-svg-title" });
	accessibleTitle.textContent = "Interactive graph of memory relationships";
	clear(graph, accessibleTitle);
	const viewport = svg("g", {
		transform: `translate(360 200) scale(${state.zoom}) translate(-360 -200)`,
	});
	for (const e of edges) {
		const from = loc.get(e.from),
			to = loc.get(e.to);
		const line = svg("line", {
			x1: from.x,
			y1: from.y,
			x2: to.x,
			y2: to.y,
			class: `graph-edge ${e.relation === "contradicts" ? "conflict" : e.relation === "supersedes" ? "supersedes" : ""}`,
		});
		const tip = svg("title");
		tip.textContent = `${title(from.m)} — ${e.relation} → ${title(to.m)}`;
		line.append(tip);
		viewport.append(line);
	}
	for (const [id, point] of loc) {
		const m = point.m,
			c = category(m),
			r = 13 + Math.max(0, Math.min(5, finite(m.importance) ?? 3)) * 1.5;
		const group = svg("g", {
			transform: `translate(${point.x} ${point.y})`,
			class: "graph-node" + (id === state.active ? " active" : ""),
			tabindex: 0,
			role: "button",
			"aria-label": `Inspect ${title(m)}, ${c}`,
		});
		const halo = svg("circle", { r: r + 5, class: "halo" });
		const ring = svg("circle", {
			r: r + 1,
			fill: color(c),
			"fill-opacity": ".12",
			stroke: color(c),
			"stroke-width": "1.4",
		});
		const centre = svg("circle", { r: 6, fill: color(c) });
		const label = svg("text", { y: r + 17 });
		const t = title(m);
		label.textContent = t.length > 22 ? t.slice(0, 21) + "…" : t;
		const tip = svg("title");
		tip.textContent = t;
		group.append(halo, ring, centre, label, tip);
		const open = () => {
			state.active = id;
			renderGraph();
			inspect(id, m);
		};
		group.addEventListener("click", open);
		group.addEventListener("keydown", (e) => {
			if (e.key === "Enter" || e.key === " ") {
				e.preventDefault();
				open();
			}
		});
		viewport.append(group);
	}
	graph.append(viewport);
	visible($("graph-empty"), !nodes.length);
	if (!nodes.length) {
		$("graph-empty").firstElementChild.textContent = filter
			? "No nodes in this category"
			: "No memories to visualize";
	}
	const legend = $("graph-legend");
	clear(
		legend,
		...[...new Set(nodes.map(category))].sort().map((c) => {
			const s = el("span", "");
			const d = el("i");
			d.style.backgroundColor = color(c);
			s.append(d, document.createTextNode(c));
			return s;
		}),
	);
	if (edges.some((e) => e.relation === "contradicts")) {
		const s = el("span", "");
		const d = el("i");
		d.style.backgroundColor = "#ff929b";
		s.append(d, document.createTextNode("contradiction"));
		legend.append(s);
	}
}
function renderHygiene() {
	const loaded = state.memories;
	const expired = loaded.filter(
		(m) => m.valid_until && new Date(m.valid_until).valueOf() < Date.now(),
	);
	const superseded = loaded.filter((m) => m.superseded_by);
	const conflicted = new Set(
		state.edges.filter((e) => e.relation === "contradicts").flatMap((e) => [e.from, e.to]),
	);
	const missing = finite(
		state.stats.missing_embeddings ?? state.stats.missing ?? state.stats.unembedded,
	);
	const total = finite(state.stats.total ?? state.stats.total_memories);
	const embedded = finite(state.stats.embedded ?? state.stats.embedded_count);
	const unresolved = finite(state.stats.conflicts ?? state.stats.conflict_count);
	clear(
		$("hygiene-metrics"),
		metric(
			"Expired",
			state.connected ? count(finite(state.stats.expired) ?? expired.length) : "—",
			"Validity dates",
			"◷",
		),
		metric(
			"Superseded",
			state.connected ? count(finite(state.stats.superseded) ?? superseded.length) : "—",
			"Replaced knowledge",
			"↻",
		),
		metric(
			"Conflict nodes",
			state.connected ? count(unresolved ?? conflicted.size) : "—",
			"Conflicting relations",
			"◈",
		),
		metric(
			"Missing vectors",
			state.connected
				? count(
						missing ?? (total !== null && embedded !== null ? Math.max(0, total - embedded) : null),
					)
				: "—",
			"Embedding coverage",
			"◎",
		),
	);
	const flagged = new Map(
		[...expired, ...superseded, ...loaded.filter((m) => conflicted.has(idOf(m)))].map((m) => [
			idOf(m),
			m,
		]),
	);
	clear(
		$("hygiene-items"),
		...(flagged.size
			? [...flagged.values()].map((m) =>
					renderMemoryButton(
						m,
						[
							m.superseded_by ? "Superseded" : null,
							m.valid_until && new Date(m.valid_until).valueOf() < Date.now() ? "Expired" : null,
							conflicted.has(idOf(m)) ? "Conflict" : null,
						]
							.filter(Boolean)
							.join(" · "),
					),
				)
			: [
					empty(
						"No flagged records in loaded data",
						"This is a partial inspection, not a comprehensive security scan. Records not loaded here may have other flags.",
					),
				]),
	);
	details($("privacy"), [
		["Connection", state.connected ? "Same-origin local API" : "Unavailable"],
		["Bearer token", state.token ? "In memory only" : "Not supplied"],
		["Storage", text(state.stats.storage, "SQLite")],
		["Embedding mode", text(state.stats.embedding_status, "Unknown")],
		[
			"Embedding provider",
			text(
				state.stats.embedding_provider ??
					state.stats.embedding?.provider ??
					state.stats.embedding_diagnostics?.provider,
				"Not reported",
			),
		],
		["Schema", state.stats.schema_version ? `v${state.stats.schema_version}` : "Unknown"],
		["Remote UI assets", "None"],
		["Automatic telemetry", "None in UI"],
	]);
}
function tokenSavings(data) {
	const raw = data?.token_budget ?? data?.token_savings ?? data?.tokens;
	const candidates = [
		data?.saved_tokens,
		data?.estimated_saved_tokens,
		raw?.saved_tokens,
		raw?.estimated_saved_tokens,
		raw?.saved,
	];
	return candidates.find((v) => finite(v) !== null) ?? null;
}
function renderReplay() {
	const data = state.replay,
		stats = state.stats;
	const total = finite(data.total ?? data.total_memories ?? data.memory_count ?? stats.total);
	const sessions = finite(data.sessions ?? data.session_count ?? stats.sessions);
	const links =
		finite(data.edge_count ?? data.graph_edges ?? data.edges ?? stats.edge_count ?? stats.edges) ??
		state.edges.length;
	const tokens = tokenSavings(data) ?? tokenSavings(stats);
	const top = el("div", "replay-number", count(total));
	const mini = el("div", "replay-mini");
	for (const [value, label] of [
		[count(sessions), "SESSIONS"],
		[state.connected ? count(links) : "—", "RELATIONSHIPS"],
		[count(tokens), "EST. SAVED TOKENS"],
		[date(data.generated_at ?? Date.now()), "SNAPSHOT DATE"],
	]) {
		const m = el("div", "");
		m.append(el("b", "", value), el("span", "", label));
		mini.append(m);
	}
	clear(
		$("replay-card"),
		top,
		el("h3", "", "Memories retained"),
		el("p", "", "Architecture, conventions and lessons. One portable store."),
		mini,
	);
	$("copy-replay").disabled = !state.connected || total === null;
	const chart = objectCounts(data.categories ?? stats.categories);
	const entries = chart.length ? chart : localCounts();
	const max = Math.max(1, ...entries.map(([, v]) => v));
	clear(
		$("category-chart"),
		...(entries.length
			? entries
					.sort((a, b) => b[1] - a[1])
					.map(([name, countValue]) => {
						const row = el("div", "chart-row");
						row.append(el("span", "", name), el("span", "", count(countValue)));
						const track = el("div", "chart-track");
						const fill = el("i");
						fill.style.width = `${Math.max(0, Math.min(100, (countValue / max) * 100))}%`;
						fill.style.backgroundColor = color(name);
						track.append(fill);
						row.append(track);
						return row;
					})
			: [empty("No category data", "New memories will populate this distribution.")]),
	);
}
function signal(name, value, bars = false) {
	const row = el("div", "signal");
	row.append(
		el("span", "", name),
		el(
			"b",
			"",
			typeof value === "number"
				? Math.abs(value) < 0.1 && value !== 0
					? value.toFixed(5)
					: num(value)
				: text(value),
		),
	);
	if (bars && finite(value) !== null) {
		const track = el("div", "signal-bar");
		const i = el("i");
		i.style.width = `${Math.max(0, Math.min(100, value * 100))}%`;
		track.append(i);
		row.append(track);
	}
	return row;
}
function renderResults(data) {
	const rows = records(data.results ?? data.items ?? data.matches);
	const summary = $("search-summary"),
		budget = data.token_budget ?? data.budget ?? {};
	const used = finite(
		budget.returned_tokens ??
			budget.estimated_tokens ??
			budget.used_tokens ??
			budget.used ??
			data.estimated_tokens,
	);
	const saved = tokenSavings(data) ?? finite(budget.saved_tokens);
	clear(
		summary,
		el("b", "", `${rows.length} match${rows.length === 1 ? "" : "es"}`),
		el("span", "", text(data.mode, "search") + ` mode`),
		el("span", "", count(used) + " est. tokens"),
		el("span", "", saved === null ? "Savings not reported" : count(saved) + " est. tokens saved"),
	);
	visible(summary, true);
	clear(
		$("search-results"),
		...(rows.length
			? rows.map((raw, i) => {
					const m = isRecord(raw.memory) ? { ...raw.memory, ...raw } : raw;
					const rank = { ...m.match, ...m.ranking, ...m.score_breakdown };
					const r = el("article", "result");
					const left = el("div", "");
					const top = el("div", "result-top");
					top.append(dot(category(m)), tag(category(m)), el("span", "muted", `#${i + 1}`));
					left.append(
						top,
						el("h3", "", title(m)),
						el(
							"p",
							"",
							text(
								m.content ?? m.excerpt ?? m.snippet,
								"Compact result. Inspect the record for full content.",
							),
						),
					);
					const btn = el("button", "button", "Inspect record ↗");
					btn.type = "button";
					btn.addEventListener("click", () => inspect(idOf(m), m));
					left.append(btn);
					const signals = el("div", "signal-list");
					signals.append(
						signal("Final score", m.score ?? rank.final_score ?? rank.score),
						signal("Keyword rank", rank.keyword_rank ?? rank.lexical_rank ?? rank.lex_rank),
						signal("Semantic rank", rank.semantic_rank ?? rank.vector_rank ?? rank.vec_rank),
						signal(
							"Similarity",
							rank.semantic_similarity ?? rank.similarity ?? rank.cosine_similarity,
							true,
						),
						signal("Graph rank", rank.graph_rank),
						signal("Keyword contribution", rank.keyword_score),
						signal("Vector contribution", rank.vector_score),
						signal("Graph contribution", rank.graph_boost),
						signal("Decay factor", rank.decay_factor ?? rank.decay, true),
						signal("Importance multiplier", rank.importance_factor),
						signal("Record confidence", rank.confidence),
					);
					r.append(left, signals);
					return r;
				})
			: [
					empty(
						"No results matched your query",
						"Try a more specific architecture term, source path or code identifier.",
					),
				]),
	);
}
function diffLines(before, after) {
	// Bounded line-level LCS. Fall back to separate snapshots for unusually long files.
	const a = String(before ?? "").split("\n"),
		b = String(after ?? "").split("\n"),
		out = [];
	if (a.length * b.length > 40000)
		return [
			...a.slice(0, 200).map((v) => ["removed", "− " + v]),
			...b.slice(0, 200).map((v) => ["added", "+ " + v]),
		];
	const l = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
	for (let i = a.length - 1; i >= 0; i--)
		for (let j = b.length - 1; j >= 0; j--)
			l[i][j] = a[i] === b[j] ? 1 + l[i + 1][j + 1] : Math.max(l[i + 1][j], l[i][j + 1]);
	let i = 0,
		j = 0;
	while (i < a.length || j < b.length) {
		if (i < a.length && j < b.length && a[i] === b[j]) {
			out.push(["", "  " + a[i]]);
			i++;
			j++;
		} else if (j < b.length && (i === a.length || l[i][j + 1] > l[i + 1][j]))
			out.push(["added", "+ " + b[j++]]);
		else out.push(["removed", "− " + a[i++]]);
	}
	return out;
}
function parseSnapshot(revision) {
	const raw = revision.snapshot ?? revision.memory ?? revision.previous ?? revision;
	if (isRecord(raw)) return raw;
	if (typeof raw === "string") {
		try {
			const parsed = JSON.parse(raw);
			if (isRecord(parsed)) return parsed;
		} catch {
			/* A non-JSON snapshot is displayed as text. */
		}
		return { content: raw };
	}
	return {};
}
function renderInspector(data, fallback) {
	const m = isRecord(data?.memory)
		? data.memory
		: isRecord(data?.record)
			? data.record
			: { ...fallback, ...data };
	const history = records(data?.history ?? data?.revisions);
	const body = $("inspector-body");
	$("inspector-title").textContent = "Inspect memory";
	const labels = el("div", "memory-labels");
	labels.append(
		dot(category(m)),
		tag(category(m)),
		tag(text(m.scope, "project")),
		...list(m.tags)
			.filter((v) => typeof v === "string")
			.slice(0, 10)
			.map(tag),
	);
	const metadata = el("dl", "details-list");
	details(metadata, [
		["Record ID", text(idOf(m))],
		["Namespace", text(m.namespace, "default")],
		["Importance", count(m.importance)],
		["Revision", count(m.revision)],
		["Updated", date(m.updated_at)],
		["Estimated tokens", count(m.token_count)],
		["Valid until", date(m.valid_until)],
		["Confidence", num(m.confidence ?? m.confidence_score)],
		["Source", text(m.file_path ?? m.source_ref ?? m.git_commit)],
	]);
	clear(
		body,
		el("h3", "record-title", title(m)),
		labels,
		el("div", "record-content", text(m.content, "Full record content was not returned.")),
		metadata,
	);
	const sec = el("section", "record-section");
	sec.append(el("h3", "", "Revision history"));
	if (!history.length) sec.append(el("p", "muted", "No earlier revisions were returned."));
	else {
		const sorted = [...history].sort(
			(a, b) => (finite(b.revision ?? b.version) ?? 0) - (finite(a.revision ?? a.version) ?? 0),
		);
		sorted.slice(0, 30).forEach((r, i) => {
			const snap = parseSnapshot(r),
				next = i === 0 ? m : parseSnapshot(sorted[i - 1]);
			const d = el("details", "revision");
			d.append(
				el(
					"summary",
					"",
					`Revision ${count(r.revision ?? snap.revision ?? r.version)} · ${date(r.changed_at ?? r.updated_at ?? r.created_at ?? r.timestamp ?? snap.updated_at)}`,
				),
			);
			const diff = el("div", "diff");
			for (const [cls, line] of diffLines(snap.content, next.content))
				diff.append(el("span", "diff-line " + cls, line));
			d.append(diff);
			sec.append(d);
		});
	}
	body.append(sec);
}
async function inspect(id, fallback = {}) {
	const dialog = $("inspector");
	if (!dialog.open) dialog.showModal();
	const ticket = ++state.detailId;
	clear(
		$("inspector-body"),
		empty("Loading memory…", "Fetching full content and revision history."),
	);
	if (!id) {
		renderInspector({}, fallback);
		return;
	}
	try {
		const data = await request("/api/memories/" + encodeURIComponent(id));
		if (ticket === state.detailId) renderInspector(data, fallback);
	} catch (err) {
		if (ticket !== state.detailId) return;
		renderInspector({}, fallback);
		const n = el("div", "notice", "Full detail unavailable. " + errorMessage(err));
		$("inspector-body").prepend(n);
	}
}
async function refresh() {
	const ticket = ++state.refreshId;
	$("refresh").disabled = true;
	const requests = [
		request("/api/stats"),
		request("/api/memories?limit=50"),
		request("/api/graph"),
		request("/api/replay"),
	];
	const result = await Promise.allSettled(requests);
	if (ticket !== state.refreshId) return;
	$("refresh").disabled = false;
	const [stats, memories, graph, replay] = result;
	if (stats.status === "fulfilled") state.stats = stats.value;
	if (memories.status === "fulfilled")
		state.memories = records(
			memories.value.items ?? memories.value.memories ?? memories.value,
		).filter((m) => idOf(m));
	if (graph.status === "fulfilled") normalizeGraph(graph.value);
	else if (memories.status === "fulfilled") {
		state.nodes = state.memories;
		state.edges = [];
	}
	if (replay.status === "fulfilled") state.replay = replay.value;
	const firstError = result.find((r) => r.status === "rejected");
	status(stats.status === "fulfilled", firstError ? errorMessage(firstError.reason) : "");
	refreshCategoryFilter();
	renderStats();
	renderMemories();
	renderGraph();
}
function selectView(view) {
	if (!["overview", "search", "hygiene", "replay"].includes(view)) view = "overview";
	state.view = view;
	const names = {
		overview: "Overview",
		search: "Search X-Ray",
		hygiene: "Memory hygiene",
		replay: "Replay",
	};
	for (const node of document.querySelectorAll(".view")) visible(node, node.id === view);
	for (const node of document.querySelectorAll("[data-view]")) {
		const yes = node.dataset.view === view;
		node.classList.toggle("selected", yes);
		if (yes) node.setAttribute("aria-current", "page");
		else node.removeAttribute("aria-current");
	}
	$("crumb").textContent = names[view];
	if (location.hash.slice(1) !== view) history.replaceState(null, "", "#" + view);
}
document.querySelectorAll("[data-view]").forEach((button) => {
	button.addEventListener("click", () => selectView(button.dataset.view));
});
window.addEventListener("hashchange", () => selectView(location.hash.slice(1)));
$("refresh").addEventListener("click", refresh);
$("error-retry").addEventListener("click", () => {
	if ($("error-message").textContent.includes("Authorization")) $("auth-dialog").showModal();
	else refresh();
});
$("memory-filter").addEventListener("input", renderMemories);
$("category-filter").addEventListener("change", renderGraph);
$("zoom-in").addEventListener("click", () => {
	state.zoom = Math.min(2, state.zoom + 0.2);
	renderGraph();
});
$("zoom-out").addEventListener("click", () => {
	state.zoom = Math.max(0.6, state.zoom - 0.2);
	renderGraph();
});
$("zoom-reset").addEventListener("click", () => {
	state.zoom = 1;
	renderGraph();
});
$("auth-open").addEventListener("click", () => $("auth-dialog").showModal());
$("auth-cancel").addEventListener("click", () => $("auth-dialog").close());
$("auth-form").addEventListener("submit", (e) => {
	e.preventDefault();
	state.token = $("auth-token").value.trim();
	$("auth-token").value = "";
	$("auth-dialog").close();
	refresh();
});
$("close-inspector").addEventListener("click", () => $("inspector").close());
$("inspector").addEventListener("click", (e) => {
	if (e.target === $("inspector")) $("inspector").close();
});
$("inspector").addEventListener("close", () => {
	state.detailId++;
});
$("search-form").addEventListener("submit", async (e) => {
	e.preventDefault();
	const query = $("query").value.trim();
	if (!query) return;
	const ticket = ++state.searchId;
	const button = e.submitter;
	if (button) button.disabled = true;
	const max = Number($("max-tokens").value);
	const body = {
		query,
		detail: $("detail").value,
		limit: Number($("limit").value),
		touch: false,
		...(max >= 100 && max <= 20000 ? { max_tokens: max } : {}),
	};
	visible($("search-summary"), false);
	clear(
		$("search-results"),
		empty("Retrieving memories…", "Comparing available local retrieval signals."),
	);
	try {
		const data = await request("/api/search", body);
		if (ticket === state.searchId) renderResults(data);
	} catch (err) {
		if (ticket === state.searchId)
			clear($("search-results"), empty("Search unavailable", errorMessage(err)));
	} finally {
		if (button) button.disabled = false;
	}
});
$("copy-replay").addEventListener("click", async () => {
	const data = state.replay,
		stats = state.stats;
	const summary = `MemoLite memory snapshot\nMemories: ${count(data.total ?? data.total_memories ?? data.memory_count ?? stats.total)}\nRelationships: ${count(data.edge_count ?? data.graph_edges ?? data.edges ?? stats.edge_count ?? stats.edges ?? state.edges.length)}\nEstimated tokens saved: ${count(tokenSavings(data) ?? tokenSavings(stats))}\nGenerated: ${new Date().toISOString()}\nNo record content included.`;
	try {
		await navigator.clipboard.writeText(summary);
		$("replay-status").textContent = "Anonymous summary copied.";
	} catch {
		$("replay-status").textContent = "Clipboard unavailable in this browser.";
	}
});
selectView(location.hash.slice(1));
renderStats();
renderMemories();
renderGraph();
refresh();
