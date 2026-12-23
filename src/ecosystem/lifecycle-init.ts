import { randomUUID } from "node:crypto";
import { lstat, realpath, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
	projectArtifact,
	replaceArtifact,
	snapshotArtifact,
	withArtifactLock,
} from "../ingestion/lifecycle-fs.js";

import { CLAUDE_EVENT_MAP, CURSOR_EVENT_MAP } from "../ingestion/hook-adapters.js";

type JsonObject = Record<string, unknown>;
export interface LifecycleInitOptions {
	root: string;
	client?: string | readonly string[];
	apply?: boolean;
}

export interface LifecycleInitResult {
	client: string;
	path?: string;
	detected: boolean;
	status: "not-detected" | "preview" | "applied" | "unchanged" | "skipped" | "conflict";
	events?: string[];
	backup?: string;
	message: string;
}

const settingsLimit = 2 * 1024 * 1024;
const eventCommands = CLAUDE_EVENT_MAP;
export const CLAUDE_LIFECYCLE_EVENTS = Object.keys(eventCommands);
export const CURSOR_LIFECYCLE_EVENTS = Object.keys(CURSOR_EVENT_MAP);

function object(value: unknown): JsonObject {
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw new Error("Existing lifecycle configuration is not a JSON object.");
	return value as JsonObject;
}

function nativeEntry(event: keyof typeof eventCommands) {
	// Official Claude Code command hook shell-form project-root placeholder
	// resolves on Bash and PowerShell. No npx/download, arbitrary binary
	// interpolation, background processes, or output pipe.
	const command =
		"memolite-mcp hook claude-code " +
		eventCommands[event] +
		' --root "${CLAUDE_PROJECT_DIR}" --apply --no-embedding';
	const hook = { type: "command", command, timeout: 5, onFailure: "continue" };
	return event === "PostToolUse" || event === "PostToolUseFailure"
		? { matcher: "Bash", hooks: [hook] }
		: { hooks: [hook] };
}

/** Construct the documented Claude Code project hook settings; no filesystem mutation. */
export function mergeClaudeLifecycleSettings(existing: Buffer | null): {
	text: string;
	changed: boolean;
} {
	const previous = existing
		? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(existing)
		: "";
	const settings = previous.trim() ? object(JSON.parse(previous.replace(/^\uFEFF/, ""))) : {};
	if (settings.disableAllHooks === true)
		throw new Error("Claude Code hooks are explicitly disabled; refusing override.");
	const hooks = Object.hasOwn(settings, "hooks") ? object(settings.hooks) : {};
	let changed = false;
	for (const event of Object.keys(eventCommands) as (keyof typeof eventCommands)[]) {
		const desired = nativeEntry(event);
		const group = hooks[event] ?? [];
		if (!Array.isArray(group)) throw new Error("Existing lifecycle hook event is not an array.");
		const existingCommands: JsonObject[] = [];
		for (const entry of group) {
			const envelope = object(entry);
			if (!Array.isArray(envelope.hooks))
				throw new Error("Existing lifecycle hook group has invalid shape.");
			for (const item of envelope.hooks) {
				const handler = object(item);
				if (
					typeof handler.command === "string" &&
					/\bmemolite(?:-mcp)?\b[^\n]*\bhook\b/.test(handler.command)
				) {
					existingCommands.push(envelope);
				}
			}
		}
		if (existingCommands.length) {
			const exact =
				existingCommands.length === 1 &&
				JSON.stringify(existingCommands[0]) === JSON.stringify(desired);
			if (!exact)
				throw new Error(
					"Existing MemoLite lifecycle hook differs; refusing overwrite or duplicate.",
				);
			continue;
		}
		hooks[event] = [...group, desired];
		changed = true;
	}
	settings.hooks = hooks;
	return { text: changed ? JSON.stringify(settings, null, 2) + "\n" : previous, changed };
}

async function markerExists(root: string, name: string): Promise<boolean> {
	try {
		const marker = await lstat(join(root, name));
		if (marker.isSymbolicLink())
			throw new Error("Claude Code project marker cannot be a symbolic link.");
		return name === ".claude" || name === ".cursor" ? marker.isDirectory() : marker.isFile();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
		throw error;
	}
}

async function configureClaude(options: LifecycleInitOptions): Promise<LifecycleInitResult> {
	const root = await realpath(options.root);
	const detected = (await markerExists(root, ".claude")) || (await markerExists(root, ".mcp.json"));
	const pathname = join(root, ".claude", "settings.local.json");
	const base = { client: "claude-code", detected, path: pathname, events: CLAUDE_LIFECYCLE_EVENTS };
	if (!detected)
		return {
			...base,
			status: "not-detected",
			message:
				"No project-local Claude Code marker detected. Configure the client first; no changes made.",
		};
	const path = await projectArtifact(root, ".claude/settings.local.json", !!options.apply);
	const inspect = async (): Promise<LifecycleInitResult> => {
		const previous = await snapshotArtifact(path, settingsLimit);
		let desired: { text: string; changed: boolean };
		try {
			desired = mergeClaudeLifecycleSettings(previous?.bytes ?? null);
		} catch {
			return {
				...base,
				status: "conflict",
				message:
					"Existing settings are malformed, disabled, or a MemoLite hook differs; no changes made.",
			};
		}
		if (!desired.changed)
			return {
				...base,
				status: "unchanged",
				message: "Matching project-local lifecycle hooks are already configured.",
			};
		if (!options.apply)
			return {
				...base,
				status: "preview",
				message:
					"Would append four local lifecycle hooks; existing settings stay intact. Apply explicitly; install the MemoLite CLI locally before using hooks.",
			};
		let backup: string | undefined;
		if (previous) {
			// Backup is private and exclusive, stored under MemoLite's local artifact directory.
			const hidden = dirname(await projectArtifact(root, ".memolite/compiler.lock", true));
			backup = join(hidden, `claude-settings-${randomUUID()}.json.bak`);
			await writeFile(backup, previous.bytes, { flag: "wx", mode: 0o600 });
		}
		await replaceArtifact(path, previous, Buffer.from(desired.text), settingsLimit);
		return {
			...base,
			status: "applied",
			backup,
			message:
				"Project-local Claude hooks added. Install memolite-mcp on PATH; keep local settings and .memolite backups out of Git. Client restart/review may be required.",
		};
	};
	if (!options.apply) return inspect();
	const lock = await projectArtifact(root, ".claude/.memolite-hooks.lock", true);
	return withArtifactLock(lock, inspect);
}

/** Current Cursor-compatible Agents Window project hook schema (version 1).
 * Only the documented events we normalize, with a Shell matcher. Project
 * command hooks execute from project root; --root . avoids shell-specific
 * environment expansion (the incoming workspace root is still verified).
 */
function cursorEntry(event: keyof typeof CURSOR_EVENT_MAP) {
	const base = {
		command: `memolite-mcp hook cursor ${CURSOR_EVENT_MAP[event]} --root . --apply --no-embedding`,
		timeout: 5,
		failClosed: false,
	};
	return event === "postToolUse" || event === "postToolUseFailure"
		? { ...base, matcher: "Shell" }
		: base;
}
export function mergeCursorLifecycleSettings(existing: Buffer | null): {
	text: string;
	changed: boolean;
} {
	const previous = existing
		? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(existing)
		: "";
	const settings = previous.trim()
		? object(JSON.parse(previous.replace(/^\uFEFF/, "")))
		: { version: 1 };
	if (settings.version !== 1) throw new Error("Unsupported Cursor lifecycle settings version.");
	const hooks = Object.hasOwn(settings, "hooks") ? object(settings.hooks) : {};
	let changed = false;
	for (const event of Object.keys(CURSOR_EVENT_MAP) as (keyof typeof CURSOR_EVENT_MAP)[]) {
		const desired = cursorEntry(event);
		const group = hooks[event] ?? [];
		if (!Array.isArray(group)) throw new Error("Existing Cursor hook event is not an array.");
		const existingCommands = group
			.map(object)
			.filter(
				(handler) =>
					typeof handler.command === "string" &&
					/\bmemolite(?:-mcp)?\b[^\n]*\bhook\b/.test(handler.command),
			);
		if (existingCommands.length) {
			if (
				existingCommands.length !== 1 ||
				JSON.stringify(existingCommands[0]) !== JSON.stringify(desired)
			) {
				throw new Error("Existing MemoLite Cursor hook differs; refusing duplicate.");
			}
			continue;
		}
		hooks[event] = [...group, desired];
		changed = true;
	}
	settings.hooks = hooks;
	return { text: changed ? JSON.stringify(settings, null, 2) + "\n" : previous, changed };
}

async function configureCursor(options: LifecycleInitOptions): Promise<LifecycleInitResult> {
	const root = await realpath(options.root);
	const detected = await markerExists(root, ".cursor");
	const pathname = join(root, ".cursor", "hooks.json");
	const base = { client: "cursor", detected, path: pathname, events: CURSOR_LIFECYCLE_EVENTS };
	if (!detected)
		return {
			...base,
			status: "not-detected",
			message: "No project-local .cursor directory detected; configure the client first.",
		};
	const path = await projectArtifact(root, ".cursor/hooks.json", !!options.apply);
	const inspect = async (): Promise<LifecycleInitResult> => {
		const previous = await snapshotArtifact(path, settingsLimit);
		let desired: { text: string; changed: boolean };
		try {
			desired = mergeCursorLifecycleSettings(previous?.bytes ?? null);
		} catch {
			return {
				...base,
				status: "conflict",
				message:
					"Existing Cursor hooks are malformed, version unsupported, or MemoLite hook differs; no changes made.",
			};
		}
		if (!desired.changed)
			return {
				...base,
				status: "unchanged",
				message: "Matching Cursor lifecycle hooks are already configured.",
			};
		if (!options.apply)
			return {
				...base,
				status: "preview",
				message:
					"Would append four Cursor-compatible project hooks. Explicit apply and an installed local memolite-mcp CLI are required.",
			};
		let backup: string | undefined;
		if (previous) {
			const hidden = dirname(await projectArtifact(root, ".memolite/compiler.lock", true));
			backup = join(hidden, `cursor-hooks-${randomUUID()}.json.bak`);
			await writeFile(backup, previous.bytes, { flag: "wx", mode: 0o600 });
		}
		await replaceArtifact(path, previous, Buffer.from(desired.text), settingsLimit);
		return {
			...base,
			status: "applied",
			backup,
			message:
				"Cursor-compatible project hooks added. Review the hook settings in the client; keep private backups out of Git. Do not share project hooks without review.",
		};
	};
	if (!options.apply) return inspect();
	const lock = await projectArtifact(root, ".cursor/.memolite-hooks.lock", true);
	return withArtifactLock(lock, inspect);
}

/** Native writes only to detected Claude Code or Cursor-compatible project-local settings.
 * Other clients may invoke the generic event adapter explicitly.
 * Official contracts: https://code.claude.com/docs/en/hooks
 * and https://cursor.com/docs/hooks (current redirect: Agents Window hooks).
 */
export async function configureLifecycleHooks(
	options: LifecycleInitOptions,
): Promise<LifecycleInitResult[]> {
	const chosen = typeof options.client === "string" ? [options.client] : (options.client ?? []);
	const clients = [...new Set(chosen.length ? chosen : ["claude-code"])];
	const results: LifecycleInitResult[] = [];
	for (const client of clients) {
		if (client === "claude-code") results.push(await configureClaude(options));
		else if (client === "cursor") results.push(await configureCursor(options));
		else
			results.push({
				client,
				detected: false,
				status: "skipped",
				message:
					"Native lifecycle configuration is not verified for this client; use explicit generic hook JSON commands.",
			});
	}
	return results;
}
