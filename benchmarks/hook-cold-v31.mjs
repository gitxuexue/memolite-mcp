// Fresh isolated project and a fresh process each trial; includes startup and I/O.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
const cli = resolve("dist/cli.js");
const sampleCount = 30;
const samples = [];
const env = Object.fromEntries(
	Object.entries(process.env).filter(([key]) => !key.startsWith("MEMOLITE_")),
);
for (let i = 0; i < sampleCount; i++) {
	const root = mkdtempSync(join(tmpdir(), "memolite-cold-hook-"));
	try {
		const payload = {
			kind: "post-tool-failure",
			sessionId: "benchmark-fixture",
			command: "npm test",
			exitStatus: 7,
		};
		const before = performance.now();
		const result = spawnSync(
			process.execPath,
			[cli, "hook", "generic", "post-tool-failure", "--root", root, "--apply", "--no-embedding"],
			{ env, input: JSON.stringify(payload), encoding: "utf8" },
		);
		const elapsed = performance.now() - before;
		if (
			result.status !== 0 ||
			JSON.parse(result.stdout).state !== "recorded" ||
			existsSync(join(root, ".memolite.db"))
		)
			throw Error("Cold failure fixture did not complete without SQLite");
		samples.push(elapsed);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}
samples.sort((a, b) => a - b);
const percentile = (p) => Number(samples[Math.ceil(samples.length * p) - 1].toFixed(2));
console.log(
	JSON.stringify(
		{
			node: process.version,
			platform: process.platform,
			arch: process.arch,
			n: sampleCount,
			p50_ms: percentile(0.5),
			p95_ms: percentile(0.95),
			max_ms: percentile(1),
			sqlite_created: false,
		},
		null,
		2,
	),
);
