import {
	validExitStatus,
	normalizeClaudeHookEvent,
	type LifecycleEvent,
	type LifecycleResult,
} from "./hooks.js";

export type HookClient = "claude-code" | "cursor" | "generic";

export interface HookAdapter {
	readonly client: HookClient;
	readonly native: boolean;
	readonly events: Readonly<Record<string, LifecycleEvent["kind"]>>;
	/** Project a documented wire payload onto the minimal local contract. */
	normalize(payload: unknown): LifecycleEvent | null;
	/** Return only the client response schema; never emit captured raw input. */
	format(result: LifecycleResult | undefined, kind: string, reason?: string): unknown;
}

export const CLAUDE_EVENT_MAP = {
	SessionStart: "session-start",
	UserPromptSubmit: "user-prompt",
	PostToolUse: "post-tool-success",
	PostToolUseFailure: "post-tool-failure",
} as const;

export const CURSOR_EVENT_MAP = {
	sessionStart: "session-start",
	beforeSubmitPrompt: "user-prompt",
	postToolUse: "post-tool-success",
	postToolUseFailure: "post-tool-failure",
} as const;

const GENERIC_EVENT_MAP = {
	"session-start": "session-start",
	"user-prompt": "user-prompt",
	"post-tool-success": "post-tool-success",
	"post-tool-failure": "post-tool-failure",
} as const;

function object(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

/** Generic integration deliberately has no client-specific inferred event fields. */
export function normalizeGenericHookEvent(raw: unknown): LifecycleEvent {
	const data = object(raw);
	if (!data) throw Error("Invalid lifecycle event");
	if (
		typeof data.sessionId !== "string" ||
		(data.workspace !== undefined && typeof data.workspace !== "string") ||
		(data.projectRoot !== undefined && typeof data.projectRoot !== "string")
	)
		throw Error("Invalid lifecycle identity");
	const base = {
		sessionId: data.sessionId,
		...(typeof data.workspace === "string" ? { workspace: data.workspace } : {}),
		...(typeof data.projectRoot === "string" ? { projectRoot: data.projectRoot } : {}),
	};
	if (data.kind === "session-start") return { ...base, kind: data.kind };
	if (
		(data.kind === "post-tool-failure" || data.kind === "post-tool-success") &&
		typeof data.command === "string"
	) {
		if (
			data.exitStatus !== undefined &&
			(!validExitStatus(data.exitStatus) ||
				(data.kind === "post-tool-success" ? data.exitStatus !== 0 : data.exitStatus === 0))
		) {
			throw Error("Exit status conflicts with lifecycle outcome");
		}
		return {
			...base,
			kind: data.kind,
			command: data.command,
			...(typeof data.exitStatus === "number" ? { exitStatus: data.exitStatus } : {}),
		};
	}
	if (data.kind === "user-prompt" && typeof data.prompt === "string") {
		return { ...base, kind: data.kind, prompt: data.prompt };
	}
	throw Error("Invalid lifecycle event payload");
}

/**
 * Cursor-compatible Agents Window hook wire (official current docs redirect to
 * https://docs.grok.com/build/agents-window/hooks). Multi-root/empty identity
 * events are ignored. Only the documented Shell postToolUse JSON result's
 * integer exitCode is read; stdout, other output, transcript and email are
 * never retained, logged or interpreted. afterShellExecution lacks a
 * documented exit code and is intentionally not used.
 */
export function normalizeCursorHookEvent(raw: unknown): LifecycleEvent | null {
	const data = object(raw);
	if (
		!data ||
		typeof data.conversation_id !== "string" ||
		!data.conversation_id.trim() ||
		data.conversation_id.length > 240 ||
		!Array.isArray(data.workspace_roots) ||
		data.workspace_roots.length !== 1 ||
		typeof data.workspace_roots[0] !== "string" ||
		!data.workspace_roots[0]
	)
		return null;
	if (typeof data.session_id === "string" && data.session_id !== data.conversation_id) return null;
	if (data.is_background_agent === true) return null;
	const projectRoot = data.workspace_roots[0];
	const base = {
		sessionId: `cursor:${data.conversation_id}`,
		projectRoot,
		workspace: typeof data.cwd === "string" ? data.cwd : projectRoot,
	};
	switch (data.hook_event_name) {
		case "sessionStart":
			return { ...base, kind: "session-start" };
		case "beforeSubmitPrompt":
			return typeof data.prompt === "string"
				? { ...base, kind: "user-prompt", prompt: data.prompt }
				: null;
		case "postToolUse":
		case "postToolUseFailure": {
			if (data.tool_name !== "Shell" || data.is_interrupt === true) return null;
			const input = object(data.tool_input);
			if (!input || typeof input.command !== "string") return null;
			const workspace =
				typeof input.working_directory === "string" ? input.working_directory : base.workspace;
			if (data.hook_event_name === "postToolUseFailure") {
				// Permission-denied calls may never have run. Timeout or reported
				// execution error is a failure, but no numeric exit code is invented.
				if (data.failure_type !== "error" && data.failure_type !== "timeout") return null;
				return { ...base, workspace, kind: "post-tool-failure", command: input.command };
			}
			// The official Shell success fixture is JSON-stringified with exitCode.
			// Refuse oversized/missing/nonzero results instead of scanning output.
			if (
				typeof data.tool_output !== "string" ||
				Buffer.byteLength(data.tool_output, "utf8") > 48 * 1024
			)
				return null;
			let status: unknown;
			try {
				status = object(JSON.parse(data.tool_output))?.exitCode;
			} catch {
				return null;
			}
			if (!validExitStatus(status) || status !== 0) return null;
			return {
				...base,
				workspace,
				kind: "post-tool-success",
				command: input.command,
				exitStatus: 0,
			};
		}
		default:
			return null;
	}
}

const registry: Readonly<Record<HookClient, HookAdapter>> = Object.freeze({
	"claude-code": Object.freeze({
		client: "claude-code",
		native: true,
		events: CLAUDE_EVENT_MAP,
		normalize: normalizeClaudeHookEvent,
		format: (result: LifecycleResult | undefined) =>
			result?.additionalContext
				? {
						hookSpecificOutput: {
							hookEventName: "SessionStart",
							additionalContext: result.additionalContext,
						},
					}
				: {},
	}),
	cursor: Object.freeze({
		client: "cursor",
		native: true,
		events: CURSOR_EVENT_MAP,
		normalize: normalizeCursorHookEvent,
		format: (result: LifecycleResult | undefined, kind: string) =>
			kind === "user-prompt"
				? { continue: true }
				: result?.additionalContext
					? { additional_context: result.additionalContext }
					: {},
	}),
	generic: Object.freeze({
		client: "generic",
		native: false,
		events: GENERIC_EVENT_MAP,
		normalize: normalizeGenericHookEvent,
		format: (result: LifecycleResult | undefined, _kind: string, reason?: string) =>
			result ?? { state: "ignored", reason: reason ?? "Unsupported or mismatched event" },
	}),
});

export const HOOK_ADAPTERS: Readonly<Record<HookClient, HookAdapter>> = registry;
export function getHookAdapter(client: string): HookAdapter {
	if (!Object.hasOwn(registry, client)) throw Error("Unsupported lifecycle hook client");
	return registry[client as HookClient];
}
