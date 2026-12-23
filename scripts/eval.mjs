#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { runEvaluation, evaluateMerges } from "../benchmarks/coding-memory-eval/runner.mjs";
import { memories, queries } from "../benchmarks/coding-memory-eval/corpus.mjs";

const ownPath = fileURLToPath(import.meta.url);
const { values } = parseArgs({
	options: {
		help: { type: "boolean" },
		onnx: { type: "boolean" },
		scale: { type: "string" },
		queries: { type: "string" },
		"scale-only": { type: "string" },
		"quality-only": { type: "boolean" },
		strict: { type: "boolean" },
	},
});
if (values.help) {
	console.log(
		[
			"MemoLite coding-memory evaluation (run npm run build first)",
			`  node scripts/eval.mjs                     all ${queries.length} curated questions + 1,000-row scale run`,
			"  node scripts/eval.mjs --quality-only      curated fixture, all routes + token and merge checks",
			"  node scripts/eval.mjs --onnx --quality-only  use real locally cached ONNX, no downloads/network",
			"  node scripts/eval.mjs --scale 1000,10000,50000 --queries 30   independent scale processes",
			"  --strict  fail if a forbidden old decision is retrieved or if safety merge regression fails",
			"All data are fictional, database in memory, no external service.",
		].join("\n"),
	);
} else {
	const sampleCount = Number(values.queries ?? 30);
	if (!Number.isSafeInteger(sampleCount) || sampleCount < 5 || sampleCount > queries.length)
		throw new Error(`--queries must select 5–${queries.length} authored questions.`);
	if (values["scale-only"]) {
		const count = Number(values["scale-only"]);
		const output = await runEvaluation({
			count,
			queryCount: sampleCount,
			repetitions: 2,
			details: false,
			disclosure: false,
		});
		console.log(JSON.stringify(output));
	} else {
		const scales = values["quality-only"] ? [] : (values.scale ?? "1000").split(",").map(Number);
		if (scales.some((count) => ![1000, 10000, 50000].includes(count)))
			throw new Error("--scale supports 1000,10000,50000.");
		const quality = await runEvaluation({
			count: memories.length,
			queryCount: queries.length,
			useOnnx: values.onnx,
			repetitions: 1,
		});
		const core = await import("../dist/index.js");
		const falseMerge = await evaluateMerges(core);
		const scaleResults = scales.map((count) =>
			JSON.parse(
				execFileSync(
					process.execPath,
					[ownPath, "--scale-only", String(count), "--queries", String(sampleCount)],
					{
						encoding: "utf8",
						maxBuffer: 16 * 1024 * 1024,
						timeout: 10 * 60 * 1000,
					},
				),
			),
		);
		const output = {
			evaluation: "MemoLite Coding Memory Eval v1",
			note: "Synthetic curated task queries plus generated distractors; no private data; deterministic vector metrics are routing evidence, not model accuracy.",
			quality,
			merge_guard: falseMerge,
			scales: scaleResults,
		};
		console.log(JSON.stringify(output, null, 2));
		if (
			values.strict &&
			(falseMerge.false_merges > 0 ||
				falseMerge.exact_duplicate_controls_passed !== falseMerge.exact_duplicate_controls ||
				[quality, ...scaleResults].some((run) =>
					Object.values(run.routes).some((route) => route.quality.forbidden_hits_at_5 > 0),
				))
		)
			process.exitCode = 1;
	}
}
