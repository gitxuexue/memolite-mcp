import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";
import { clients, type InitOptions, runInit } from "./init.js";

/**
 * Optional TTY wizard. Discovery and preview are always read-only, and a
 * separate affirmative response is required before applying. No client
 * installation or execution is attempted by this wizard.
 */
export async function runInteractiveInit(options: InitOptions = {}) {
	if (!stdin.isTTY || !stdout.isTTY)
		throw new Error("Interactive init requires a terminal; use --client and --apply for scripts.");
	const terminal = createInterface({ input: stdin, output: stdout });
	try {
		const detected = runInit({
			...options,
			client: [],
			rules: false,
			apply: false,
		});
		stdout.write("MemoLite client setup\n");
		for (const [index, client] of clients.entries()) {
			const item = detected.results.find((entry) => entry.client === client);
			stdout.write(
				`  ${index + 1}. ${client}${item?.detected ? " (configuration detected)" : ""}\n`,
			);
		}
		const response = await terminal.question(
			"Select client numbers separated by commas, or Enter to cancel: ",
		);
		if (!response.trim()) return detected;
		const selection = [
			...new Set(
				response.split(",").map((input) => {
					const index = Number(input.trim());
					const client = clients[index - 1];
					if (!Number.isInteger(index) || !client) throw new Error("Invalid client selection.");
					return client;
				}),
			),
		];
		const preview = runInit({ ...options, client: selection, apply: false });
		const changed = preview.results.filter((item) => item.status === "preview");
		stdout.write(`Database and launch: ${JSON.stringify(preview.launch)}\n`);
		for (const item of preview.results.filter((item) =>
			["preview", "skipped", "unchanged"].includes(item.status),
		)) {
			stdout.write(`  ${item.client}: ${item.status} — ${item.path}\n`);
		}
		stdout.write(`${preview.notice}\n`);
		if (!changed.length) return preview;
		const confirmed = await terminal.question(
			"Apply these configuration changes and create backups? [y/N] ",
		);
		if (!["y", "yes"].includes(confirmed.trim().toLowerCase())) return preview;
		return runInit({ ...options, client: selection, apply: true });
	} finally {
		terminal.close();
	}
}
