import { sameDirectory } from "../utils/same-directory.js";
import { execFile } from "node:child_process";
import { lstat, mkdir, realpath, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { readContainedText } from "./capture.js";

const execute = promisify(execFile);

export interface GitHookOptions {
	root: string;
	/** Defaults to preview. Only an explicit true installs a new hook file. */
	apply?: boolean;
	/** On PATH or an explicitly selected absolute path to MemoLite CLI. */
	binary?: string;
}

export interface GitHookResult {
	state: "would_install" | "installed" | "unchanged" | "conflict";
	path: string;
	instruction: string;
}

const commandNames = new Set([
	"memolite-mcp",
	"memolite",
	"memolite-mcp.cmd",
	"memolite.cmd",
	"memolite-mcp.exe",
	"memolite.exe",
]);

function safeBinary(binary: string): string {
	if (
		typeof binary !== "string" ||
		binary.length > 1024 ||
		[...binary].some((character) => {
			const code = character.charCodeAt(0);
			return code < 32 || code === 127;
		})
	)
		throw new Error("Invalid capture-hook CLI path.");
	if (binary === "memolite-mcp" || binary === "memolite") return binary;
	if (!isAbsolute(binary) || !commandNames.has(basename(binary))) {
		throw new Error("Capture hook requires a known MemoLite binary or absolute MemoLite CLI path.");
	}
	// Git for Windows launches hooks using its POSIX shell. Drive-qualified
	// slash paths are supported there; backslashes in POSIX paths stay literal.
	return process.platform === "win32" ? binary.replace(/\\/g, "/") : binary;
}

const shellQuote = (value: string): string => `'${value.replace(/'/g, "'\"'\"'")}'`;

export function renderGitCaptureHook(binary = "memolite-mcp"): string {
	const command = shellQuote(safeBinary(binary));
	return [
		"#!/bin/sh",
		"# MemoLite managed post-commit capture hook (v1, explicit opt-in)",
		"# No background processes; failures never alter the original Git commit.",
		'worktree="$(git rev-parse --show-toplevel 2>/dev/null)" || exit 0',
		`if ! ${command} capture commit --root "$worktree" --apply --no-embedding </dev/null >/dev/null 2>&1; then`,
		'  printf "%s\\n" "MemoLite: local commit capture did not complete; run capture commit manually." >&2',
		"fi",
		"exit 0",
		"",
	].join("\n");
}

async function statIfPresent(path: string) {
	try {
		return await lstat(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
}

/**
 * Install only a new post-commit hook in the root's ordinary .git/hooks
 * directory. Never replace unmanaged or custom hooks, and never change Git
 * configuration. Worktrees using external Git directories and core.hooksPath
 * require manual integration, preventing accidental shared-directory writes.
 */
export async function installGitCaptureHook(options: GitHookOptions): Promise<GitHookResult> {
	const root = await realpath(options.root);
	const script = renderGitCaptureHook(options.binary);
	const gitDirectory = join(root, ".git");
	const hookDirectory = join(gitDirectory, "hooks");
	const hook = join(hookDirectory, "post-commit");

	const gitDirectoryStat = await statIfPresent(gitDirectory);
	if (!gitDirectoryStat?.isDirectory() || gitDirectoryStat.isSymbolicLink()) {
		throw new Error(
			"Automatic hook installation requires an ordinary project-local .git directory.",
		);
	}

	// Ignore environment overrides that could redirect Git away from the selected
	// repository, but retain normal effective Git config including hooksPath.
	const environment = { ...process.env };
	for (const key of [
		"GIT_DIR",
		"GIT_WORK_TREE",
		"GIT_COMMON_DIR",
		"GIT_CONFIG",
		"GIT_CEILING_DIRECTORIES",
	]) {
		delete environment[key];
	}
	const commandOptions = {
		cwd: root,
		env: environment,
		timeout: 5000,
		maxBuffer: 8192,
		windowsHide: true,
	};
	try {
		const check = await execute("git", ["rev-parse", "--show-toplevel"], commandOptions);
		const detected = await realpath(check.stdout.trim());
		if (!sameDirectory(detected, root))
			throw new Error("Selected directory is not the repository root.");
	} catch {
		throw new Error("Selected directory must be the root of a local Git repository.");
	}
	try {
		await execute("git", ["config", "--get", "core.hooksPath"], commandOptions);
		throw new Error("Custom core.hooksPath is configured; integrate the capture hook manually.");
	} catch (error) {
		// git config exits 1 for an absent key. Any other error is fail-closed,
		// including an explicitly configured empty custom hooksPath.
		if ((error as { code?: unknown }).code !== 1) throw error;
	}
	const directoryStat = await statIfPresent(hookDirectory);
	if (directoryStat && (!directoryStat.isDirectory() || directoryStat.isSymbolicLink())) {
		throw new Error("Git hook directory must be a real directory.");
	}
	const existingStat = await statIfPresent(hook);
	if (existingStat) {
		if (!existingStat.isFile() || existingStat.isSymbolicLink()) {
			return {
				state: "conflict",
				path: hook,
				instruction: "An unmanaged hook exists; no change made. Integrate manually.",
			};
		}
		let existing: string | null;
		try {
			existing = await readContainedText(root, ".git/hooks/post-commit", 32 * 1024);
		} catch {
			return {
				state: "conflict",
				path: hook,
				instruction: "Existing hook was not recognized; no change made.",
			};
		}
		const executable = process.platform === "win32" || (existingStat.mode & 0o100) !== 0;
		if (existing === script && executable) {
			return {
				state: "unchanged",
				path: hook,
				instruction: "Matching MemoLite hook is already installed.",
			};
		}
		return {
			state: "conflict",
			path: hook,
			instruction: "An existing hook differs; no change made. Integrate manually.",
		};
	}
	if (!options.apply) {
		return {
			state: "would_install",
			path: hook,
			instruction: "Preview only. Re-run with --apply to install deterministic local capture.",
		};
	}
	if (!directoryStat) await mkdir(hookDirectory, { mode: 0o700 });
	// Exclusive creation prevents overriding a hook introduced after preview.
	await writeFile(hook, script, { flag: "wx", mode: 0o700, encoding: "utf8" });
	return {
		state: "installed",
		path: hook,
		instruction:
			"Capture will run after future commits containing ADR:, LESSON:, or PITFALL: markers.",
	};
}
