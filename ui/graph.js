/** Paged graph rendering. Dense pages use a deterministic grid, no N² force simulation. */
import {
	$,
	categories,
	records,
	finite,
	title,
	category,
	color,
	idOf,
	text,
	svg,
	el,
	clear,
	visible,
} from "./dom.js";

function normalizeEdge(edge) {
	const from = edge.from_id ?? edge.fromId ?? edge.source_id ?? edge.source ?? edge.from;
	const to = edge.to_id ?? edge.toId ?? edge.target_id ?? edge.target ?? edge.to;
	return {
		from: typeof from === "string" ? from : idOf(from),
		to: typeof to === "string" ? to : idOf(to),
		relation: text(edge.relation ?? edge.type, "relates_to"),
	};
}

export function normalizeGraph(state, data) {
	state.nodes = records(data?.nodes ?? data?.items ?? data?.memories)
		.filter((m) => idOf(m))
		.slice(0, 500);
	state.edges = records(data?.edges)
		.map(normalizeEdge)
		.filter((e) => e.from && e.to)
		.slice(0, 2500);
	state.graphPage = {
		total: finite(data?.total) ?? state.nodes.length,
		serverPaged: finite(data?.total) !== null,
		offset: finite(data?.offset) ?? state.graphPage.offset,
		limit: finite(data?.limit) ?? Number($("graph-page-size").value),
	};
}
export function graphPath(state) {
	const limit = Math.min(500, Math.max(10, Number($("graph-page-size").value) || 50));
	state.graphPage.limit = limit;
	const parameters = new URLSearchParams({
		limit: String(limit),
		offset: String(state.graphPage.offset),
	});
	for (const [key, id] of [
		["scope", "graph-scope"],
		["namespace", "graph-namespace"],
		["category", "category-filter"],
		["query", "graph-query"],
	]) {
		const value = $(id).value.trim();
		if (value) parameters.set(key, value);
	}
	return "/api/graph?" + parameters;
}
export function refreshGraphFilters(state) {
	const select = $("category-filter"),
		previous = select.value;
	const values = [...new Set([...Object.keys(categories), ...state.nodes.map(category)])].sort();
	clear(select, el("option", "", "All categories"));
	select.firstChild.value = "";
	for (const c of values) {
		const option = el("option", "", c);
		option.value = c;
		select.append(option);
	}
	if (values.includes(previous)) select.value = previous;
	const namespaces = [...new Set(state.nodes.map((n) => text(n.namespace, "default")))].sort();
	clear(
		$("namespace-options"),
		...namespaces.map((name) => {
			const o = el("option");
			o.value = name;
			return o;
		}),
	);
}
function positions(nodes) {
	const output = new Map(),
		sorted = [...nodes].sort(
			(a, b) => category(a).localeCompare(category(b)) || idOf(a).localeCompare(idOf(b)),
		);
	if (nodes.length > 40) {
		// Grid keeps every node selectable, even at 500-record pages; O(n log n).
		const cols = Math.ceil(Math.sqrt(nodes.length * 1.8)),
			rows = Math.ceil(nodes.length / cols);
		const dx = 670 / Math.max(1, cols - 1),
			dy = 350 / Math.max(1, rows - 1);
		sorted.forEach((m, i) => {
			output.set(idOf(m), { x: 25 + (i % cols) * dx, y: 25 + Math.floor(i / cols) * dy, m });
		});
		return output;
	}
	const groups = new Map();
	for (const m of nodes) {
		const k = category(m);
		if (!groups.has(k)) groups.set(k, []);
		groups.get(k).push(m);
	}
	const keys = [...groups.keys()];
	keys.forEach((k, g) => {
		const items = groups.get(k),
			a = keys.length === 1 ? 0 : -Math.PI / 2 + (2 * Math.PI * g) / keys.length;
		const cx = 360 + (keys.length === 1 ? 0 : 206 * Math.cos(a)),
			cy = 200 + (keys.length === 1 ? 0 : 120 * Math.sin(a));
		const spacing = keys.length === 1 ? 85 : 45;
		items.forEach((m, i) => {
			let x = cx,
				y = cy;
			if (items.length > 1) {
				const angle = i * 2.3999632297 - Math.PI / 2,
					rad = Math.min(keys.length === 1 ? 145 : 85, spacing * Math.sqrt(i + 0.7));
				x += Math.cos(angle) * rad;
				y += Math.sin(angle) * rad * 0.69;
			}
			output.set(idOf(m), {
				x: Math.round(Math.max(68, Math.min(652, x))),
				y: Math.round(Math.max(38, Math.min(350, y))),
				m,
			});
		});
	});
	return output;
}
export function updateGraphZoom(state) {
	const viewport = $("graph-viewport");
	if (!viewport) return;
	const pan = state.pan ?? { x: 0, y: 0 };
	viewport.setAttribute(
		"transform",
		`translate(${360 + pan.x} ${200 + pan.y}) scale(${state.zoom}) translate(-360 -200)`,
	);
	$("zoom-reset").textContent = state.zoom === 1 ? "1:1" : Math.round(state.zoom * 100) + "%";
}
let eventsBound = false;
let currentState, currentInspect;
function bindGraph(graph, state, inspect) {
	currentState = state;
	currentInspect = inspect;
	if (eventsBound) return;
	eventsBound = true;
	const open = (target) => {
		const node = target?.closest?.(".graph-node");
		if (!node) return;
		const record = currentState.nodes.find((m) => idOf(m) === node.dataset.id);
		if (!record) return;
		graph.querySelector(".graph-node.active")?.classList.remove("active");
		node.classList.add("active");
		currentState.active = idOf(record);
		currentInspect(idOf(record), record);
	};
	graph.addEventListener("click", (e) => open(e.target));
	graph.addEventListener("keydown", (e) => {
		const n = e.target.closest?.(".graph-node");
		if (!n) return;
		if (e.key === "Enter" || e.key === " ") {
			e.preventDefault();
			open(n);
		}
		if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
			e.preventDefault();
			const nodes = [...graph.querySelectorAll(".graph-node")],
				i = nodes.indexOf(n);
			const next = nodes[(i + (e.key === "ArrowRight" ? 1 : nodes.length - 1)) % nodes.length];
			if (next) {
				n.setAttribute("tabindex", "-1");
				next.setAttribute("tabindex", "0");
				next.focus();
			}
		}
	});
	let drag;
	graph.addEventListener("pointerdown", (e) => {
		if (e.target.closest?.(".graph-node")) return;
		drag = { x: e.clientX, y: e.clientY, pan: { ...(currentState.pan ?? { x: 0, y: 0 }) } };
		graph.setPointerCapture(e.pointerId);
	});
	graph.addEventListener("pointermove", (e) => {
		if (!drag) return;
		const bounds = graph.getBoundingClientRect();
		currentState.pan = {
			x: drag.pan.x + ((e.clientX - drag.x) * 720) / bounds.width,
			y: drag.pan.y + ((e.clientY - drag.y) * 400) / bounds.height,
		};
		updateGraphZoom(currentState);
	});
	for (const event of ["pointerup", "pointercancel", "lostpointercapture"])
		graph.addEventListener(event, () => {
			drag = null;
		});
}
export function renderGraph(state, inspect) {
	const filter = $("category-filter").value,
		scope = $("graph-scope").value,
		namespace = $("graph-namespace").value.trim(),
		query = $("graph-query").value.trim().toLowerCase();
	// Compatibility for fixture/older servers; server-side paging remains authoritative.
	const nodes = state.graphPage.serverPaged
		? state.nodes
		: state.nodes.filter(
				(m) =>
					(!filter || category(m) === filter) &&
					(!scope || scope === "all" || m.scope === scope) &&
					(!namespace || m.namespace === namespace) &&
					(!query ||
						[title(m), m.content, ...(m.tags ?? [])].join(" ").toLowerCase().includes(query)),
			);
	const loc = positions(nodes),
		edges = state.edges.filter((e) => loc.has(e.from) && loc.has(e.to)),
		dense = nodes.length > 40;
	$("graph-count").textContent = `${nodes.length} nodes · ${edges.length} edges`;
	const page = state.graphPage,
		start = nodes.length ? page.offset + 1 : 0,
		end = Math.min(page.total, page.offset + nodes.length);
	$("graph-page-label").textContent = page.total
		? `${start}–${end} of ${page.total} records`
		: "No records";
	$("graph-prev").disabled = page.offset <= 0;
	$("graph-next").disabled = page.offset + page.limit >= page.total;
	const graph = $("graph"),
		accessibleTitle = svg("title", { id: "graph-svg-title" });
	accessibleTitle.textContent =
		"Interactive memory graph. Use arrow keys to move between nodes and Enter to inspect.";
	clear(graph, accessibleTitle);
	const viewport = svg("g", { id: "graph-viewport" });
	const edgeGroup = svg("g", { "aria-hidden": "true" });
	for (const e of edges) {
		const from = loc.get(e.from),
			to = loc.get(e.to);
		const line = svg("line", {
			x1: from.x,
			y1: from.y,
			x2: to.x,
			y2: to.y,
			class: `graph-edge ${dense ? "dense" : ""} ${e.relation === "contradicts" ? "conflict" : e.relation === "supersedes" ? "supersedes" : ""}`,
		});
		edgeGroup.append(line);
	}
	viewport.append(edgeGroup);
	let first = true;
	for (const [id, point] of loc) {
		const m = point.m,
			c = category(m),
			r = dense ? 4 : 13 + Math.max(0, Math.min(5, finite(m.importance) ?? 3)) * 1.5;
		const group = svg("g", {
			transform: `translate(${point.x} ${point.y})`,
			class:
				"graph-node" +
				(id === state.active ? " active" : "") +
				(state.pulseIds?.has(id) ? " recent-pulse" : ""),
			tabindex: first ? 0 : -1,
			role: "button",
			"data-id": id,
			"aria-label": `Inspect ${title(m)}, ${c}`,
		});
		first = false;
		const halo = svg("circle", { r: r + 4, class: "halo" });
		const ring = svg("circle", {
			r: r + 1,
			fill: color(c),
			"fill-opacity": ".12",
			stroke: color(c),
			"stroke-width": dense ? ".8" : "1.4",
		});
		const centre = svg("circle", { r: dense ? 3 : 6, fill: color(c) });
		const tip = svg("title");
		tip.textContent = title(m);
		group.append(halo, ring, centre, tip);
		if (!dense) {
			const label = svg("text", { y: r + 17 });
			const t = title(m);
			label.textContent = t.length > 22 ? t.slice(0, 21) + "…" : t;
			group.append(label);
		}
		viewport.append(group);
	}
	graph.append(viewport);
	updateGraphZoom(state);
	bindGraph(graph, state, inspect);
	visible($("graph-empty"), !nodes.length);
	if (!nodes.length)
		$("graph-empty").firstElementChild.textContent =
			filter || namespace || query ? "No records match these filters" : "No memories to visualize";
	const legend = $("graph-legend");
	clear(
		legend,
		...[...new Set(nodes.map(category))].sort().map((c) => {
			const s = el("span");
			const d = el("i");
			d.style.backgroundColor = color(c);
			s.append(d, document.createTextNode(c));
			return s;
		}),
	);
	if (edges.some((e) => e.relation === "contradicts")) {
		const s = el("span");
		const d = el("i");
		d.style.backgroundColor = "#ff929b";
		s.append(d, document.createTextNode("contradiction"));
		legend.append(s);
	}
	if (dense)
		legend.append(
			el("span", "muted", "Dense page • drag to pan, zoom to explore, arrows to select"),
		);
}
