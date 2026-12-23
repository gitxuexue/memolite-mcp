import { print, type Values } from "./args.js";
import type { openRuntime } from "./runtime.js";
export async function runServer(
	{ command, values, port }: { command: string; values: Values; port: number },
	{ service, cleanup }: Awaited<ReturnType<typeof openRuntime>>,
) {
	let closeServer: () => Promise<void>;
	try {
		if (command === "ui" || values.transport === "http") {
			const { startHttp } = await import("../http.js");
			const server = await startHttp(service, {
				port,
				token: process.env.MEMOLITE_HTTP_TOKEN,
				uiOnly: command === "ui",
				writable: !!values.writable,
			});
			closeServer = () => server.close();
			print({
				ok: true,
				address: server.address,
				transport: "http",
				ui_only: command === "ui",
				writable: !!values.writable,
				...(server.writeToken ? { write_token: server.writeToken } : {}),
			});
		} else {
			const { serve } = await import("../server.js");
			const server = await serve(service);
			closeServer = () => server.close();
		}
		let stopping = false;
		const stop = () => {
			if (stopping) return;
			stopping = true;
			void closeServer()
				.catch(() => {
					process.exitCode = 1;
				})
				.finally(cleanup);
		};
		if (command === "serve" && (values.transport ?? "stdio") === "stdio")
			process.stdin.once("end", stop);
		process.once("SIGINT", stop);
		process.once("SIGTERM", stop);
		return;
	} catch (error) {
		await cleanup();
		throw error;
	}
}
