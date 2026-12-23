/** Pure DOM/formatting helpers. Always render user content as text. */
export const $ = (id) => document.getElementById(id);
export const categories = {
	architecture: "#62e0cb",
	pitfall: "#f7ab7b",
	preference: "#b39df8",
	convention: "#84baff",
	general: "#9aadd2",
};
const palette = Object.values(categories);
const fmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const integer = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
export const isRecord = (value) => value && typeof value === "object" && !Array.isArray(value);
export const list = (value) => (Array.isArray(value) ? value : []);
export const records = (value) => list(value).filter(isRecord);
export const text = (value, fallback = "—") =>
	typeof value === "string" && value.trim() ? value : fallback;
export const finite = (value) =>
	typeof value === "number" && Number.isFinite(value) ? value : null;
export const count = (value) => (finite(value) === null ? "—" : integer.format(value));
export const num = (value) => (finite(value) === null ? "—" : fmt.format(value));
export const date = (value) => {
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
export const title = (m) =>
	text(m?.title, text(m?.content, "Untitled memory").split("\n")[0]).slice(0, 120);
export const category = (m) => text(m?.category, "general");
export const color = (name) =>
	categories[name] ||
	palette[[...String(name)].reduce((n, c) => n + c.charCodeAt(0), 0) % palette.length];
export const idOf = (m) => (typeof m?.id === "string" ? m.id : "");
export const el = (tag, cls, value) => {
	const n = document.createElement(tag);
	if (cls) n.className = cls;
	if (value !== undefined) n.textContent = String(value);
	return n;
};
export const svg = (tag, attrs = {}) => {
	const n = document.createElementNS("http://www.w3.org/2000/svg", tag);
	for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
	return n;
};
export const clear = (parent, ...children) => parent.replaceChildren(...children);
export const visible = (node, yes = true) => node.classList.toggle("hidden", !yes);
export const empty = (heading, description) => {
	const e = el("div", "empty");
	e.append(el("strong", "", heading), el("p", "", description));
	return e;
};
export const tag = (value) => el("span", "tag", value);
export const dot = (value) => {
	const d = el("span", "category-dot");
	d.style.backgroundColor = color(value);
	d.setAttribute("aria-hidden", "true");
	return d;
};
export const metric = (heading, value, sub, symbol, status = false) => {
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
export const details = (parent, pairs) =>
	clear(parent, ...pairs.flatMap(([k, v]) => [el("dt", "", k), el("dd", "", v)]));
