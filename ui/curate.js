/** Explicit, opt-in curation. The application token is never stored by this module. */
import {
	$,
	categories,
	records,
	text,
	count,
	date,
	title,
	category,
	idOf,
	el,
	clear,
	visible,
	empty,
	tag,
	dot,
} from "./dom.js";

function button(label, cls = "button") {
	const b = el("button", cls, label);
	b.type = "button";
	return b;
}
function labelInput(label, type, value = "", attrs = {}) {
	const container = el("label", "field");
	container.append(el("span", "", label));
	const input = el(type === "textarea" ? "textarea" : "input");
	if (type !== "textarea") input.type = type;
	input.value = String(value ?? "");
	for (const [key, val] of Object.entries(attrs)) input.setAttribute(key, String(val));
	container.append(input);
	return { container, input };
}
function labelSelect(label, options, selected) {
	const container = el("label", "field"),
		select = el("select");
	container.append(el("span", "", label));
	for (const [value, name] of options) {
		const option = el("option", "", name);
		option.value = value;
		select.append(option);
	}
	select.value = selected ?? options[0]?.[0] ?? "";
	container.append(select);
	return { container, input: select };
}
function tags(value) {
	const result = [
		...new Set(
			value
				.split(",")
				.map((t) => t.trim())
				.filter(Boolean),
		),
	];
	if (result.length > 10 || result.some((t) => t.length > 64))
		throw new Error("Use at most ten tags, each up to 64 characters.");
	return result;
}
export function createCurator({ state, request, inspect, refresh, errorMessage }) {
	let enabled = false,
		loadId = 0;
	const pendingSuggestions = new Map();
	const canWrite = () =>
		enabled &&
		state.connected &&
		state.capabilities?.writable === true &&
		state.capabilities?.write_authorized !== false &&
		!!state.token;
	const hasAuthorization = () =>
		state.connected &&
		state.capabilities?.writable === true &&
		state.capabilities?.write_authorized !== false &&
		!!state.token;
	function clearAuthorization() {
		enabled = false;
		updateMode();
	}
	function updateMode() {
		if (!hasAuthorization()) enabled = false;
		const mode = $("curate-mode"),
			toggle = $("curate-toggle");
		mode.textContent = enabled
			? "Curate enabled"
			: state.capabilities?.writable
				? "Write server available • locked"
				: "Read-only server";
		mode.classList.toggle("connection", enabled);
		toggle.textContent = enabled ? "Disable curate actions" : "Enable curate actions";
		toggle.disabled = !hasAuthorization();
		$("curate-description").textContent = enabled
			? "Writes require explicit confirmation. Edits are guarded by the last observed revision."
			: state.capabilities?.writable
				? "Enter the local CLI bearer token in Connection settings, then explicitly enable curation."
				: "Start MemoLite UI with --writable to allow memory changes. The normal workbench is read-only.";
		visible($("curate-create"), canWrite());
		$("reindex-button").disabled = !canWrite();
	}
	function operation(button, slot, method, path, body, after) {
		// Re-evaluate authorization immediately before each mutation.
		if (!canWrite()) {
			slot.textContent = "Curate mode is locked. No change made.";
			return;
		}
		button.disabled = true;
		slot.textContent = "Applying explicit change…";
		slot.classList.remove("failure");
		return request(path, body, method)
			.then(async (result) => {
				slot.textContent = "Change saved. Reloading current data…";
				await after?.(result);
				await refresh();
				if (state.view === "curate") await load();
			})
			.catch((error) => {
				slot.classList.add("failure");
				slot.textContent = errorMessage(error);
			})
			.finally(() => {
				if (button.isConnected) button.disabled = !canWrite();
			});
	}
	function recordCard(m) {
		const card = button("", "memory-button"),
			content = el("span"),
			bold = el("strong", "", title(m));
		const badges = el("span", "memory-labels");
		badges.append(
			tag(m.deleted_at != null ? "trashed" : text(m.status, "active")),
			tag(text(m.namespace, "default")),
			tag("rev " + count(m.revision)),
		);
		content.append(
			bold,
			el("small", "", `${category(m)} · ${text(m.scope, "project")} · ${date(m.updated_at)}`),
			badges,
		);
		card.dataset.memoryId = idOf(m);
		card.append(dot(category(m)), content);
		card.addEventListener("click", () => inspect(idOf(m), m));
		return card;
	}
	async function load() {
		if (state.view !== "curate") return;
		const ticket = ++loadId,
			filter = $("curate-filter").value;
		clear($("curate-list"), empty("Loading records…", "Reading local memory."));
		try {
			const params = new URLSearchParams({ limit: "50", include_drafts: "true" });
			if (filter === "trash") params.set("deleted_only", "true");
			else params.set("status", filter);
			const data = await request("/api/memories?" + params);
			if (ticket !== loadId) return;
			const items = records(data.items ?? data.memories ?? data);
			clear(
				$("curate-list"),
				...(items.length
					? items.map(recordCard)
					: [empty("No records in this view", "Choose another status or store a new draft.")]),
			);
			$("curate-count").textContent =
				`${items.length} record${items.length === 1 ? "" : "s"} shown (up to 50).`;
		} catch (error) {
			if (ticket === loadId)
				clear($("curate-list"), empty("Records unavailable", errorMessage(error)));
		}
	}
	function fields(memory = {}) {
		const titleField = labelInput("Title", "text", memory.title ?? "", { maxlength: 120 });
		const content = labelInput("Memory content", "textarea", memory.content ?? "", {
			required: "",
			maxlength: 4000,
			rows: 5,
		});
		const tagField = labelInput("Tags (comma-separated)", "text", (memory.tags ?? []).join(", "), {
			maxlength: 650,
		});
		const importance = labelSelect(
			"Importance",
			[
				["1", "1 · Low"],
				["2", "2"],
				["3", "3 · Normal"],
				["4", "4 · High"],
				["5", "5 · Critical"],
			],
			String(memory.importance ?? 3),
		);
		return {
			titleField,
			content,
			tagField,
			importance,
			payload: () => ({
				title: titleField.input.value.trim() || undefined,
				content: content.input.value.trim(),
				tags: tags(tagField.input.value),
				importance: Number(importance.input.value),
			}),
		};
	}
	function appendReadOnlyConflicts(body, m, data) {
		const id = idOf(m),
			edges = state.edges.filter(
				(e) => e.relation === "contradicts" && (e.from === id || e.to === id),
			);
		const suggestions = records(
			data?.suggestions ?? data?.conflicts ?? data?.suggested_links ?? pendingSuggestions.get(id),
		);
		if (!edges.length && !suggestions.length) return;
		const section = el("section", "record-section conflict-card");
		section.append(
			el("h3", "", "Conflict review"),
			el(
				"p",
				"muted",
				"These relationships or suggestions require human interpretation. Nothing is resolved automatically.",
			),
		);
		for (const edge of edges) {
			const other = edge.from === id ? edge.to : edge.from,
				record = state.nodes.find((n) => idOf(n) === other);
			const b = button(record ? title(record) : other, "button ghost");
			b.addEventListener("click", () => inspect(other, record ?? {}));
			section.append(b);
		}
		for (const suggestion of suggestions.slice(0, 10)) {
			const proposed = text(suggestion.relation, "relates_to");
			const target = text(suggestion.target_id, "");
			const other =
				state.nodes.find((n) => idOf(n) === target) ??
				state.memories.find((n) => idOf(n) === target);
			const card = el("div", "notice");
			card.append(
				el("strong", "", `Proposed ${proposed.replaceAll("_", " ")}`),
				el(
					"p",
					"",
					`${text(suggestion.reason ?? suggestion.message, "Requires human confirmation")} · ${other ? title(other) : target || "Unknown target"}`,
				),
			);
			if (target) {
				const inspectTarget = button("Inspect proposed target", "button ghost");
				inspectTarget.addEventListener("click", () => inspect(target, other ?? {}));
				card.append(inspectTarget);
				if (
					canWrite() &&
					m.status !== "draft" &&
					m.deleted_at == null &&
					["supersedes", "contradicts", "relates_to", "fixed_by"].includes(proposed)
				) {
					const accept = button("Create proposed relation", "button primary"),
						slot = el("p", "operation-status");
					slot.setAttribute("role", "status");
					accept.addEventListener("click", () => {
						if (
							!window.confirm(
								`Create the proposed ${proposed} relation after reviewing both records?`,
							)
						)
							return;
						operation(
							accept,
							slot,
							"POST",
							"/api/links",
							{ from_id: id, to_id: target, relation: proposed, action: "create" },
							() => {
								pendingSuggestions.set(
									id,
									suggestions.filter((s) => s.target_id !== target || s.relation !== proposed),
								);
								return inspect(id, m);
							},
						);
					});
					card.append(accept, slot);
				} else if (m.status === "draft")
					card.append(el("p", "muted", "Confirm this draft before creating a proposed relation."));
			}
			section.append(card);
		}
		body.append(section);
	}
	function renderInspector(body, m, data) {
		appendReadOnlyConflicts(body, m, data);
		if (!canWrite()) return;
		if (!idOf(m) || !Number.isInteger(m.revision)) return;
		const id = idOf(m),
			path = "/api/memories/" + encodeURIComponent(id),
			revision = m.revision;
		const section = el("section", "record-section mutate-section");
		section.append(
			el("h3", "", "Curate record"),
			el("p", "muted", `Changes will use expected revision ${revision}.`),
		);
		const slot = el("p", "operation-status");
		slot.setAttribute("role", "status");
		section.append(slot);
		const reload = button("Reload latest revision", "button ghost");
		reload.addEventListener("click", () => inspect(id, m));
		section.append(reload);
		if (m.deleted_at != null) {
			const restore = button("Restore memory", "button primary");
			restore.addEventListener("click", () => {
				if (!window.confirm("Restore this specific memory from the local trash?")) return;
				operation(restore, slot, "POST", path + "/restore", { expected_revision: revision }, () =>
					inspect(id, m),
				);
			});
			section.append(restore);
			body.prepend(section);
			return;
		}
		const form = el("form", "editor-form");
		const f = fields(m);
		form.append(
			f.titleField.container,
			f.content.container,
			f.tagField.container,
			f.importance.container,
		);
		const save = button("Save revision", "button primary");
		save.type = "submit";
		form.append(save);
		form.addEventListener("submit", (e) => {
			e.preventDefault();
			try {
				const payload = f.payload();
				if (!payload.content) throw new Error("Memory content is required.");
				operation(save, slot, "PATCH", path, { ...payload, expected_revision: revision }, () => {
					pendingSuggestions.delete(id);
					return inspect(id, m);
				});
			} catch (error) {
				slot.textContent = errorMessage(error);
			}
		});
		section.append(form);
		const actions = el("div", "curate-actions");
		if (m.status === "draft") {
			const confirm = button("Confirm draft", "button primary");
			confirm.addEventListener("click", () => {
				if (!window.confirm("Confirm this draft as active memory?")) return;
				operation(confirm, slot, "POST", path + "/confirm", { expected_revision: revision }, () =>
					inspect(id, m),
				);
			});
			actions.append(confirm);
		}
		const trash = button("Move to trash", "button danger");
		trash.addEventListener("click", () => {
			if (!window.confirm("Move this memory to trash? This is reversible.")) return;
			operation(trash, slot, "DELETE", path, { expected_revision: revision }, () => inspect(id, m));
		});
		actions.append(trash);
		section.append(actions);
		const linkForm = el("form", "editor-form relationship-form");
		linkForm.append(
			el("h3", "", "Explicit relationship"),
			el("p", "muted", "Choose a target and link type. No automatic merge or conflict resolution."),
		);
		const candidates = [
			...new Map([...state.nodes, ...state.memories].map((r) => [idOf(r), r])).values(),
		].filter(
			(r) =>
				idOf(r) &&
				idOf(r) !== id &&
				r.deleted_at == null &&
				(!m.namespace || !r.namespace || r.namespace === m.namespace),
		);
		const target = labelSelect(
			"Target memory",
			[["", "Choose a loaded memory"], ...candidates.map((r) => [idOf(r), title(r).slice(0, 100)])],
			"",
		);
		const manual = labelInput("Or exact target ID", "text", "", {
			maxlength: 80,
			placeholder: "UUID for an unloaded memory",
		});
		const relation = labelSelect(
			"Relation",
			[
				["relates_to", "Relates to"],
				["contradicts", "Contradicts"],
				["supersedes", "Supersedes"],
				["fixed_by", "Fixed by"],
			],
			"relates_to",
		);
		const action = labelSelect(
			"Action",
			[
				["create", "Create edge"],
				["delete", "Remove edge"],
			],
			"create",
		);
		const linkSave = button("Apply relationship", "button");
		linkSave.type = "submit";
		linkForm.append(
			target.container,
			manual.container,
			relation.container,
			action.container,
			linkSave,
		);
		linkForm.addEventListener("submit", (e) => {
			e.preventDefault();
			const to = manual.input.value.trim() || target.input.value;
			if (!to || to === id) {
				slot.textContent = "Choose another record.";
				return;
			}
			if (
				!window.confirm(
					`${action.input.value === "delete" ? "Remove" : "Create"} explicit ${relation.input.value} relationship for this memory?`,
				)
			)
				return;
			operation(
				linkSave,
				slot,
				"POST",
				"/api/links",
				{ from_id: id, to_id: to, relation: relation.input.value, action: action.input.value },
				() => inspect(id, m),
			);
		});
		section.append(linkForm);
		body.append(section);
	}
	function initCreate() {
		const form = $("curate-create-form"),
			f = fields();
		const cat = labelSelect(
			"Category",
			Object.keys(categories).map((c) => [c, c]),
			"general",
		);
		const scope = labelSelect(
			"Scope",
			[
				["project", "Project"],
				["global", "Global"],
			],
			"project",
		);
		const namespace = labelInput("Namespace", "text", "default", { required: "", maxlength: 80 });
		const status = labelSelect(
			"Status",
			[
				["draft", "Draft • review before activation"],
				["active", "Active"],
			],
			"draft",
		);
		const save = button("Store memory", "button primary");
		save.type = "submit";
		form.append(
			f.titleField.container,
			f.content.container,
			f.tagField.container,
			cat.container,
			scope.container,
			namespace.container,
			f.importance.container,
			status.container,
			save,
		);
		form.addEventListener("submit", (e) => {
			e.preventDefault();
			const slot = $("curate-create-status");
			try {
				const memory = f.payload();
				if (!memory.content) throw new Error("Memory content is required.");
				operation(
					save,
					slot,
					"POST",
					"/api/memories",
					{
						...memory,
						category: cat.input.value,
						scope: scope.input.value,
						namespace: namespace.input.value.trim(),
						status: status.input.value,
					},
					(result) => {
						form.reset();
						slot.textContent = "Memory stored.";
						if (result?.memory?.id || result?.id) {
							const id = result.memory?.id ?? result.id;
							if (records(result.suggested_links).length) {
								pendingSuggestions.set(id, records(result.suggested_links).slice(0, 10));
								if (pendingSuggestions.size > 50)
									pendingSuggestions.delete(pendingSuggestions.keys().next().value);
							}
							inspect(id, result.memory ?? {});
						}
					},
				);
			} catch (error) {
				slot.textContent = errorMessage(error);
			}
		});
	}
	$("curate-toggle").addEventListener("click", () => {
		enabled = hasAuthorization() && !enabled;
		updateMode();
	});
	$("curate-auth").addEventListener("click", () => $("auth-dialog").showModal());
	$("curate-filter").addEventListener("change", load);
	$("curate-reload").addEventListener("click", load);
	$("reindex-button").addEventListener("click", () => {
		if (!window.confirm("Run a bounded local embedding reindex for up to 50 memories?")) return;
		operation(
			$("reindex-button"),
			$("curate-reindex-status"),
			"POST",
			"/api/reindex",
			{ limit: 50 },
			(result) => {
				$("curate-reindex-status").textContent =
					`Indexed ${count(result?.indexed)} · skipped ${count(result?.skipped)} · remaining ${count(result?.remaining)}.`;
			},
		);
	});
	initCreate();
	updateMode();
	return { renderInspector, updateMode, clearAuthorization, load };
}
