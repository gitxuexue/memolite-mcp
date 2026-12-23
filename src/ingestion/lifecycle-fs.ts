import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { chmod, lstat, mkdir, open, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export type ProjectArtifact =
	| ".memolite/lifecycle.json"
	| ".memolite/lifecycle.lock"
	| ".memolite/compiler.lock"
	| ".memolite/CONTEXT.md"
	| ".claude/settings.local.json"
	| ".claude/.memolite-hooks.lock"
	| ".cursor/hooks.json"
	| ".cursor/.memolite-hooks.lock"
	| "AGENTS.md"
	| "CLAUDE.md";

const allowed = new Set<ProjectArtifact>([
	".memolite/lifecycle.json",
	".memolite/lifecycle.lock",
	".memolite/compiler.lock",
	".memolite/CONTEXT.md",
	".claude/settings.local.json",
	".claude/.memolite-hooks.lock",
	".cursor/hooks.json",
	".cursor/.memolite-hooks.lock",
	"AGENTS.md",
	"CLAUDE.md",
]);

async function optionalStat(path: string) {
	try {
		return await lstat(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
}

/** Only fixed project-relative lifecycle paths. Never create directories in preview mode. */
export async function projectArtifact(root: string, target: ProjectArtifact, createParent = false) {
	if (!allowed.has(target)) throw new Error("Unsupported project artifact.");
	const project = await realpath(root);
	const rootStat = await lstat(project);
	if (!rootStat.isDirectory()) throw new Error("Project root must be a directory.");
	const path = join(project, ...target.split("/"));
	if (target.includes("/")) {
		const parent = dirname(path);
		const stat = await optionalStat(parent);
		if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) {
			throw new Error("MemoLite artifact directory must be a real project-local directory.");
		}
		if (!stat && createParent) {
			try {
				await mkdir(parent, { mode: 0o700 });
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			}
			const check = await lstat(parent);
			if (!check.isDirectory() || check.isSymbolicLink()) {
				throw new Error("MemoLite artifact directory changed unexpectedly.");
			}
		}
	}
	return path;
}

export interface ArtifactSnapshot {
	bytes: Buffer;
	mode: number;
}

/** Bounded read, never follow a final-component symlink or non-regular file. */
export async function snapshotArtifact(
	path: string,
	maxBytes: number,
): Promise<ArtifactSnapshot | null> {
	const probe = await optionalStat(path);
	if (!probe) return null;
	if (!probe.isFile() || probe.isSymbolicLink() || probe.nlink > 1)
		throw new Error("MemoLite artifact must be a regular file.");
	const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
	try {
		const stat = await handle.stat();
		if (!stat.isFile() || stat.nlink > 1 || stat.size > maxBytes)
			throw new Error("MemoLite artifact exceeds size limit.");
		const buffer = Buffer.alloc(maxBytes + 1);
		let offset = 0;
		while (offset < buffer.length) {
			const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
			if (!bytesRead) break;
			offset += bytesRead;
		}
		if (offset > maxBytes) throw new Error("MemoLite artifact exceeds size limit.");
		return { bytes: buffer.subarray(0, offset), mode: stat.mode & 0o777 };
	} finally {
		await handle.close();
	}
}

/** Preserve original bytes and modes where possible. Never silently overwrite a changed snapshot. */
export async function replaceArtifact(
	path: string,
	prior: ArtifactSnapshot | null,
	next: Buffer,
	maxBytes: number,
): Promise<void> {
	if (next.length > maxBytes) throw new Error("Generated artifact exceeds size limit.");
	if (!prior) {
		await writeFile(path, next, { flag: "wx", mode: 0o600 });
		return;
	}
	const temporary = join(dirname(path), `.memolite-${randomUUID()}.tmp`);
	try {
		await writeFile(temporary, next, { flag: "wx", mode: 0o600 });
		if (process.platform !== "win32") await chmod(temporary, prior.mode);
		const current = await snapshotArtifact(path, maxBytes);
		if (!current || !current.bytes.equals(prior.bytes)) {
			throw new Error("Artifact changed after inspection; refusing overwrite.");
		}
		await rename(temporary, path);
	} finally {
		await unlink(temporary).catch((error) => {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		});
	}
}

/** Short-lived exclusive lock; an interrupted stale lock is never auto-deleted. */
export async function withArtifactLock<T>(path: string, action: () => Promise<T>): Promise<T> {
	let handle: Awaited<ReturnType<typeof open>> | undefined;
	for (let attempt = 0; attempt < 20; attempt++) {
		try {
			handle = await open(path, "wx", 0o600);
			break;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			const existing = await lstat(path).catch(() => null);
			if (existing && (!existing.isFile() || existing.isSymbolicLink()))
				throw new Error("Unsafe lifecycle lock path.");
			await new Promise<void>((resolve) => setTimeout(resolve, 25));
		}
	}
	if (!handle) throw new Error("MemoLite artifact is locked; retry or inspect a stale lock.");
	try {
		return await action();
	} finally {
		await handle.close();
		await unlink(path);
	}
}
