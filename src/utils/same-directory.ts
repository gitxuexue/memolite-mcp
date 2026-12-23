import { realpathSync, statSync } from "node:fs";
import { relative } from "node:path";

/**
 * Compare the actual directory rather than the spelling Git and Node used.
 * Windows Git can report a long path while the TEMP environment names the
 * same directory using its 8.3 alias. Never accept a different directory.
 */
export function sameDirectory(left: string, right: string): boolean {
	const a = realpathSync.native(left);
	const b = realpathSync.native(right);
	if (relative(a, b) === "") return true;
	const first = statSync(a, { bigint: true });
	const second = statSync(b, { bigint: true });
	return (
		first.isDirectory() &&
		second.isDirectory() &&
		first.ino !== 0n &&
		first.dev === second.dev &&
		first.ino === second.ino
	);
}
