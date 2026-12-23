import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import { compileProjectContext, type ContextMemory } from "../engine/compiler.js";
import { redactText, redactInput, type RedactionWarning } from "../plugins/secret-redactor.js";
import {
	projectArtifact,
	replaceArtifact,
	snapshotArtifact,
	withArtifactLock,
} from "./lifecycle-fs.js";

type BaseEvent = { sessionId: string; workspace?: string };
export type LifecycleEvent =
	| (BaseEvent & { kind: "session-start" })
	| (BaseEvent & { kind: "post-tool-failure" | "post-tool-success"; command: string })
	| (BaseEvent & { kind: "user-prompt"; prompt: string });

export interface DraftCapture {
	content: string;
	title: string;
	category: "pitfall" | "general";
	scope: "project";
	status: "draft" | "active";
	confidence: 0.6 | 1;
	importance: number;
	tags: string[];
	source_ref: string;
}

export interface LifecycleCallbacks {
	root: string;
	event: LifecycleEvent;
	/** Local active reference listing. Callback must not run a model. */
	listActive: () => readonly ContextMemory[] | Promise<readonly ContextMemory[]>;
	/** Local capture storage callback; use the disabled/no-embedding provider. */
	storeDraft: (input: DraftCapture) => unknown | Promise<unknown>;
	now?: number;
}

export interface LifecycleResult {
	kind: LifecycleEvent["kind"];
	state: "context" | "recorded" | "drafted" | "captured" | "ignored";
	additionalContext?: string;
	estimated_tokens?: number;
	matched?: boolean;
	draft?: { id?: string; status: "draft"; confidence: 0.6 };
	capture?: { id?: string; status: "active"; confidence: 1 };
	warnings: RedactionWarning[];
	reason?: string;
}

type Failure = { session: string; command: string; at: number };
type HookState = { version: 1; failures: Failure[] };
const maxFailures = 128;
const maxStateBytes = 64 * 1024;
const failureTTL = 24 * 60 * 60 * 1000;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const hashPattern = /^[a-f0-9]{64}$/;

function validSession(id: string): void {
	if (
		typeof id !== "string" ||
		id.length < 1 ||
		id.length > 256 ||
		redactText(id).warnings.length ||
		/[\p{Cc}\p{Cf}]/u.test(id)
	) {
		throw new Error("Invalid lifecycle session identifier.");
	}
}

async function verifyWorkspace(root: string, workspace?: string): Promise<void> {
	if (workspace === undefined) return;
	if (typeof workspace !== "string" || !isAbsolute(workspace))
		throw new Error("Invalid lifecycle workspace.");
	const project = await realpath(root);
	const current = await realpath(workspace);
	const inside = relative(project, current);
	if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
		throw new Error("Lifecycle workspace is outside the selected project.");
	}
}

/** Adapt the documented Claude Code hook JSON without inspecting transcript_path,
 * command output, tool response text, environment variables or other fields.
 * Unknown clients/events or non-Bash tools are ignored.
 */
export function normalizeClaudeHookEvent(raw: unknown): LifecycleEvent | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const data = raw as Record<string, unknown>;
	if (typeof data.session_id !== "string") return null;
	const common = {
		sessionId: data.session_id,
		workspace: typeof data.cwd === "string" ? data.cwd : undefined,
	};
	switch (data.hook_event_name) {
		case "SessionStart":
			return { ...common, kind: "session-start" };
		case "UserPromptSubmit":
			return typeof data.prompt === "string"
				? { ...common, kind: "user-prompt", prompt: data.prompt }
				: null;
		case "PostToolUseFailure":
		case "PostToolUse": {
			if (data.is_interrupt === true) return null;
			if (data.tool_name !== "Bash" || !data.tool_input || typeof data.tool_input !== "object")
				return null;
			// Managed settings may emit PostToolUse for failed calls. Ignore explicitly
			// failed/interrupted response metadata; never retain the response itself.
			if (
				data.hook_event_name === "PostToolUse" &&
				data.tool_response &&
				typeof data.tool_response === "object"
			) {
				const status = data.tool_response as Record<string, unknown>;
				if (
					status.is_error === true ||
					status.interrupted === true ||
					(typeof status.exit_code === "number" && status.exit_code !== 0) ||
					(typeof status.exitCode === "number" && status.exitCode !== 0)
				)
					return null;
			}
			const command = (data.tool_input as Record<string, unknown>).command;
			return typeof command === "string"
				? {
						...common,
						kind:
							data.hook_event_name === "PostToolUseFailure"
								? "post-tool-failure"
								: "post-tool-success",
						command,
					}
				: null;
		}
		default:
			return null;
	}
}

function parseState(bytes: Buffer | null): HookState {
	if (!bytes) return { version: 1, failures: [] };
	try {
		const data: unknown = JSON.parse(bytes.toString("utf8"));
		if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
		const record = data as Record<string, unknown>;
		if (
			record.version !== 1 ||
			Object.keys(record).length !== 2 ||
			!Array.isArray(record.failures) ||
			record.failures.length > maxFailures
		)
			throw new Error();
		const failures = record.failures.map((item) => {
			if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error();
			const value = item as Record<string, unknown>;
			if (
				Object.keys(value).length !== 3 ||
				typeof value.session !== "string" ||
				!hashPattern.test(value.session) ||
				typeof value.command !== "string" ||
				!hashPattern.test(value.command) ||
				typeof value.at !== "number" ||
				!Number.isSafeInteger(value.at) ||
				value.at < 0
			)
				throw new Error();
			return { session: value.session, command: value.command, at: value.at };
		});
		return { version: 1, failures };
	} catch {
		throw new Error("Invalid lifecycle state; no changes made.");
	}
}

function compactCommandName(command: string): string {
	// Only fixed public command family names; never put arbitrary command/arguments
	// into the state file or the automatically captured draft.
	const first = command.trim().split(/\s+/, 1)[0]?.toLowerCase() ?? "";
	const allowed = new Set([
		"npm",
		"pnpm",
		"yarn",
		"bun",
		"git",
		"pytest",
		"python",
		"python3",
		"uv",
		"cargo",
		"go",
		"make",
		"cmake",
		"node",
		"tsc",
		"vitest",
		"docker",
		"kubectl",
		"mvn",
		"gradle",
	]);
	return allowed.has(first) ? first : "a local tool";
}

function resultId(value: unknown): string | undefined {
	return value &&
		typeof value === "object" &&
		"id" in value &&
		typeof value.id === "string" &&
		/^[a-f0-9-]{36}$/i.test(value.id)
		? value.id
		: undefined;
}

function draftResult(
	kind: LifecycleEvent["kind"],
	value: unknown,
	warnings: RedactionWarning[],
	matched?: boolean,
): LifecycleResult {
	let id: string | undefined;
	if (
		value &&
		typeof value === "object" &&
		"id" in value &&
		typeof value.id === "string" &&
		/^[a-f0-9-]{36}$/i.test(value.id)
	)
		id = value.id;
	return {
		kind,
		state: "drafted",
		matched,
		draft: { id, status: "draft", confidence: 0.6 },
		warnings,
	};
}

/**
 * Local, deterministic lifecycle capture. No network/LLM calls, no transcript
 * or command output reads, no execution of captured commands. Only explicit
 * Remember prompts and exact same-session failed→successful command retries
 * may record memory; only inferred retry events propose a draft. Neither raw command nor output is stored.
 */
export async function runLifecycleHook(options: LifecycleCallbacks): Promise<LifecycleResult> {
	const { event } = options;
	if (
		!["session-start", "post-tool-failure", "post-tool-success", "user-prompt"].includes(event.kind)
	)
		throw new Error("Unknown lifecycle event.");
	validSession(event.sessionId);
	await verifyWorkspace(options.root, event.workspace);
	const now = options.now ?? Date.now();
	if (!Number.isSafeInteger(now) || now < 0) throw new Error("Invalid lifecycle event timestamp.");
	const session = hash(`session:${event.sessionId}`);
	if (event.kind === "session-start") {
		const compiled = compileProjectContext(await options.listActive(), { maxTokens: 400, now });
		return {
			kind: event.kind,
			state: "context",
			additionalContext: compiled.markdown,
			estimated_tokens: compiled.estimated_tokens,
			warnings: compiled.warnings,
		};
	}
	if (event.kind === "user-prompt") {
		if (typeof event.prompt !== "string" || event.prompt.length > 16000)
			return { kind: event.kind, state: "ignored", warnings: [], reason: "invalid-prompt" };
		const match = /^(?:remember(?:\s*[:：]\s*|\s+)|记住(?:\s*[:：]\s*|\s*))([\s\S]+)$/i.exec(
			event.prompt.trim(),
		);
		const fact = match?.[1]?.trim();
		if (!fact || fact.length > 4000)
			return {
				kind: event.kind,
				state: "ignored",
				warnings: [],
				reason: "not-an-explicit-memory-request",
			};
		const hygiene = redactText(fact, "$.remembered_fact");
		if (!hygiene.value.replace(/\[REDACTED:[A-Z_]+\]/g, "").trim())
			return {
				kind: event.kind,
				state: "ignored",
				warnings: hygiene.warnings,
				reason: "empty-after-redaction",
			};
		const safe = redactInput<DraftCapture>({
			content: hygiene.value,
			title: "Explicit remembered fact",
			category: "general",
			scope: "project",
			status: "active",
			confidence: 1,
			importance: 3,
			tags: ["remember", "lifecycle"],
			source_ref: `lifecycle:remember:${session.slice(0, 16)}:${hash(hygiene.value).slice(0, 16)}`,
		});
		const stored = await options.storeDraft(safe.value);
		return {
			kind: event.kind,
			state: "captured",
			capture: { id: resultId(stored), status: "active", confidence: 1 },
			warnings: [...hygiene.warnings, ...safe.warnings],
		};
	}
	if (typeof event.command !== "string" || !event.command.trim() || event.command.length > 8192) {
		return { kind: event.kind, state: "ignored", warnings: [], reason: "invalid-command" };
	}
	const hygiene = redactText(event.command, "$.command");
	// Secret-shaped command inputs are never hashed or captured, even redacted.
	if (hygiene.warnings.length)
		return {
			kind: event.kind,
			state: "ignored",
			warnings: hygiene.warnings,
			reason: "sensitive-command",
		};
	const command = hash(`command:${session}:${hygiene.value.trim()}`);
	const statePath = await projectArtifact(options.root, ".memolite/lifecycle.json", true);
	const lock = await projectArtifact(options.root, ".memolite/lifecycle.lock", true);
	return withArtifactLock(lock, async () => {
		const prior = await snapshotArtifact(statePath, maxStateBytes);
		const state = parseState(prior?.bytes ?? null);
		state.failures = state.failures.filter((item) => item.at <= now && now - item.at <= failureTTL);
		const matched = state.failures.some(
			(item) => item.session === session && item.command === command,
		);
		const save = async () =>
			replaceArtifact(statePath, prior, Buffer.from(JSON.stringify(state) + "\n"), maxStateBytes);
		if (event.kind === "post-tool-failure") {
			state.failures = state.failures.filter(
				(item) => !(item.session === session && item.command === command),
			);
			state.failures.push({ session, command, at: now });
			state.failures = state.failures.sort((a, b) => a.at - b.at).slice(-maxFailures);
			await save();
			return { kind: event.kind, state: "recorded", matched, warnings: [] };
		}
		if (!matched) {
			if (prior) await save();
			return {
				kind: event.kind,
				state: "ignored",
				matched: false,
				warnings: [],
				reason: "no-matching-failure",
			};
		}
		const family = compactCommandName(hygiene.value);
		const sanitized = redactInput<DraftCapture>({
			content: `A ${family} command failed and then succeeded on an exact retry in the same session (observation ${command.slice(0, 12)}). This records an observed retry outcome, not a proven fix. Confirm any durable lesson manually.`,
			title: "Observed successful command retry",
			category: "pitfall",
			scope: "project",
			status: "draft",
			confidence: 0.6,
			importance: 3,
			tags: ["lifecycle-draft", "retry"],
			source_ref: `lifecycle:retry:${session.slice(0, 16)}:${command.slice(0, 16)}`,
		});
		const stored = await options.storeDraft(sanitized.value);
		state.failures = state.failures.filter(
			(item) => !(item.session === session && item.command === command),
		);
		await save();
		return draftResult(event.kind, stored, sanitized.warnings, true);
	});
}
