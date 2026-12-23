#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { runEvaluation, evaluateMerges } from "../benchmarks/coding-memory-eval/runner.mjs";
import { memories, queries } from "../benchmarks/coding-memory-eval/corpus.mjs";
import { round } from "../benchmarks/coding-memory-eval/metrics.mjs";

const ownPath = fileURLToPath(import.meta.url);
const { values } = parseArgs({
	options: {
		help: { type: "boolean" },
		onnx: { type: "boolean" },
		"onnx-model": { type: "string" },
		scale: { type: "string" },
		queries: { type: "string" },
		"scale-only": { type: "string" },
		"quality-only": { type: "boolean" },
		strict: { type: "boolean" },
		"vector-mode": { type: "string" },
	},
});
if (values.help) {
	console.log(
		[
			"MemoLite coding-memory evaluation (run npm run build first)",
			`  node scripts/eval.mjs                     all ${queries.length} curated questions + 1,000-row scale run`,
			"  node scripts/eval.mjs --quality-only      curated fixture, all routes + token and merge checks",
			"  node scripts/eval.mjs --onnx --quality-only  use real locally cached ONNX, no downloads/network",
			"  --onnx-model <id>  select a cached 384-dimensional mean-pooling model",
			"  node scripts/eval.mjs --scale 1000,10000,50000 --queries 30   independent scale processes",
			"  --vector-mode exact|sq8|both   opt-in SQ8 comparison (exact default)",
			"  --strict  fail if a forbidden old decision is retrieved or if safety merge regression fails",
			"All data are fictional, database in memory, no external service.",
		].join("\n"),
	);
} else {
	const vectorMode = values["vector-mode"] ?? "exact";
	if (values["onnx-model"] && !values.onnx) throw new Error("--onnx-model requires --onnx");
	if (values.onnx && (!values["quality-only"] || values["scale-only"] || values.scale))
		throw new Error("--onnx requires --quality-only and cannot be combined with scale options");
	if (!["exact", "sq8", "both"].includes(vectorMode))
		throw new Error("--vector-mode must be exact, sq8 or both");
	const sampleCount = Number(values.queries ?? 30);
	if (!Number.isSafeInteger(sampleCount) || sampleCount < 5 || sampleCount > queries.length)
		throw new Error(`--queries must select 5–${queries.length} authored questions.`);
	if (values["scale-only"]) {
		const count = Number(values["scale-only"]);
		const output = await runEvaluation({
			count,
			useSq8: vectorMode === "sq8",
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
		const useSq8 = vectorMode === "sq8";
		const core = await import("../dist/index.js");
		const falseMerge = await evaluateMerges(core);
		const evaluate = (sq8) =>
			runEvaluation({
				count: memories.length,
				queryCount: queries.length,
				useOnnx: values.onnx,
				onnxModel: values["onnx-model"],
				useSq8: sq8,
				repetitions: 1,
			});
		const scaleRun = (count, mode) =>
			JSON.parse(
				execFileSync(
					process.execPath,
					[
						ownPath,
						"--scale-only",
						String(count),
						"--queries",
						String(sampleCount),
						"--vector-mode",
						mode,
					],
					{ encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 10 * 60 * 1000 },
				),
			);
		const quality = await evaluate(useSq8);
		const scaleResults = scales.map((count) => scaleRun(count, useSq8 ? "sq8" : "exact"));
		const alternateQuality = vectorMode === "both" ? await evaluate(true) : null;
		const alternateScales =
			vectorMode === "both" ? scales.map((count) => scaleRun(count, "sq8")) : [];
		function compareOrdered(a, b) {
			const keys = Object.keys(a);
			const counts = keys.map((key) => {
				const left = a[key] ?? [],
					right = b[key] ?? [];
				const overlap = left.length
					? left.filter((id) => right.includes(id)).length / left.length
					: right.length
						? 0
						: 1;
				return { same: left.join("|") === right.join("|"), overlap };
			});
			return {
				queries: keys.length,
				identical_order: counts.filter((x) => x.same).length,
				exact_top_k_preservation: round(
					counts.reduce((sum, x) => sum + x.overlap, 0) / Math.max(1, counts.length),
				),
			};
		}
		function compareRuns(exact, sq8) {
			return {
				rows: exact.corpus.total_rows,
				vectors: compareOrdered(
					exact.vector_probe.ordered_result_ids,
					sq8.vector_probe.ordered_result_ids,
				),
				routes: Object.fromEntries(
					Object.keys(exact.routes).map((name) => [
						name,
						compareOrdered(
							exact.routes[name].ordered_result_ids,
							sq8.routes[name].ordered_result_ids,
						),
					]),
				),
			};
		}
		const output = {
			evaluation: "MemoLite Coding Memory Eval v1 (v3.1 retrieval policy)",
			vector_mode: vectorMode,
			note: "Synthetic curated task queries plus generated distractors; no private data; deterministic vector metrics are routing evidence, not model accuracy.",
			quality,
			merge_guard: falseMerge,
			scales: scaleResults,
			...(alternateQuality
				? {
						sq8_quality: alternateQuality,
						sq8_scales: alternateScales,
						exact_sq8_comparison: [
							compareRuns(quality, alternateQuality),
							...scaleResults.map((run, i) => compareRuns(run, alternateScales[i])),
						],
					}
				: {}),
		};
		console.log(JSON.stringify(output, null, 2));
		if (
			values.strict &&
			(falseMerge.false_merges > 0 ||
				falseMerge.exact_duplicate_controls_passed !== falseMerge.exact_duplicate_controls ||
				[
					quality,
					...scaleResults,
					...(alternateQuality ? [alternateQuality, ...alternateScales] : []),
				].some((run) =>
					Object.values(run.routes).some((route) => route.quality.forbidden_hits_at_5 > 0),
				))
		)
			process.exitCode = 1;
	}
}
