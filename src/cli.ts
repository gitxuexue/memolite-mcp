#!/usr/bin/env node
import { resolve } from "node:path";
import { VERSION } from "./version.js";
import { parse, help, print, integer } from "./cli/args.js";
import { validate } from "./cli/validate.js";
import { prepareCapture } from "./cli/capture.js";
import { openRuntime } from "./cli/runtime.js";
import { runServer } from "./cli/serve.js";
import { runOperations } from "./cli/operations.js";
async function main(): Promise<void> {
	const { values, positionals } = parse();
	if (values.help) {
		print(help);
		return;
	}
	if (values.version) {
		print(VERSION);
		return;
	}

	if (values.db === "" || values.root === "")
		throw new Error("Database and root paths must not be empty.");
	const command = positionals[0] ?? "serve";
	const subcommand = positionals[1];
	const root = resolve(values.root ?? process.cwd());
	const apply = values.apply === true;

	if (command === "vacuum") {
		const { runVacuum } = await import("./cli/vacuum.js");
		runVacuum(root, values, positionals);
		return;
	}
	const context = { command, subcommand, root, values, positionals, apply };
	if (!(await validate(context))) return;
	const port = integer(values.port, 3777, 0, 65535, "--port");
	const limit = integer(values.limit, 100, 1, 1000, "--limit");
	const minImportance = integer(values["min-importance"], 4, 1, 5, "--min-importance");
	const isCapture = command === "capture" || (command === "sync" && subcommand === "rules");
	const prepared = await prepareCapture({ ...context, isCapture });
	if (!prepared) return;
	const runtime = await openRuntime({ ...context, isCapture });
	if (command === "serve" || command === "ui") await runServer({ ...context, port }, runtime);
	else await runOperations({ ...context, limit, minImportance }, runtime, prepared);
}
main().catch(async (error) => {
	let message = "Unexpected error";
	try {
		const { redactText } = await import("./plugins/secret-redactor.js");
		message = error instanceof Error ? redactText(error.message).value.slice(0, 300) : message;
	} catch {
		/* never print raw errors if redaction is unavailable */
	}
	process.stderr.write(`MemoLite: ${message}\n`);
	process.exitCode = 1;
});
