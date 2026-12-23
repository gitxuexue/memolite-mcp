/** Same-origin authenticated SSE reader. No tokens in URLs, storage or event bodies. */
import { $ } from "./dom.js";
const eventTypes = new Set(["ready", "memory.changed"]);
const origins = new Set(["connection", "http", "database"]);

function parseEvent(block) {
	const lines = block.split("\n"),
		data = [];
	for (const line of lines) if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
	if (!data.length) return null;
	try {
		const parsed = JSON.parse(data.join("\n"));
		if (
			!parsed ||
			Object.keys(parsed).length !== 4 ||
			typeof parsed.id !== "string" ||
			parsed.id.length > 100 ||
			!eventTypes.has(parsed.type) ||
			!origins.has(parsed.origin) ||
			typeof parsed.time !== "number" ||
			!Number.isFinite(parsed.time)
		)
			return null;
		return parsed;
	} catch {
		return null;
	}
}

export function createPulse({ getToken, onChange, onReady }) {
	let controller,
		timer,
		generation = 0,
		failures = 0,
		lastId = "",
		closed = false,
		connectedOnce = false,
		changes = 0;
	const update = (status, message) => {
		const badge = $("pulse-status");
		badge.dataset.state = status;
		$("pulse-label").textContent = message;
	};
	function clearConnection() {
		controller?.abort();
		controller = undefined;
		if (timer) clearTimeout(timer);
		timer = undefined;
	}
	function reconnect(ticket) {
		if (closed || ticket !== generation) return;
		update("waiting", "Live pulse reconnecting");
		const interval = Math.min(15_000, 1000 * 2 ** Math.min(failures++, 4));
		timer = setTimeout(() => connect(ticket), interval);
	}
	async function connect(ticket) {
		if (closed || generation !== ticket) return;
		controller = new AbortController();
		const ownController = controller;
		update("waiting", "Live pulse connecting");
		let watchdog;
		const armWatchdog = (delay) => {
			clearTimeout(watchdog);
			watchdog = setTimeout(() => {
				if (generation === ticket && !ownController.signal.aborted) {
					ownController.abort();
					reconnect(ticket);
				}
			}, delay);
		};
		armWatchdog(12000);
		const headers = { Accept: "text/event-stream" };
		const token = getToken();
		if (token) headers.Authorization = "Bearer " + token;
		try {
			const response = await fetch("/api/events", {
				method: "GET",
				headers,
				credentials: "same-origin",
				redirect: "error",
				cache: "no-store",
				referrerPolicy: "no-referrer",
				signal: ownController.signal,
			});
			if (generation !== ticket) return;
			armWatchdog(45000);
			if (response.status === 401 || response.status === 403) {
				await response.body?.cancel();
				update("locked", "Live pulse locked");
				return;
			}
			if (response.status === 404) {
				await response.body?.cancel();
				update("offline", "Live pulse unavailable");
				return;
			}
			if (
				!response.ok ||
				!response.body ||
				!response.headers.get("content-type")?.includes("text/event-stream")
			) {
				await response.body?.cancel();
				reconnect(ticket);
				return;
			}
			const reader = response.body.getReader(),
				decoder = new TextDecoder();
			let buffer = "";
			try {
				while (!ownController.signal.aborted && generation === ticket) {
					const { done, value } = await reader.read();
					if (done) break;
					armWatchdog(45000);
					buffer += decoder.decode(value, { stream: true }).replaceAll("\r\n", "\n");
					if (buffer.length > 16384) throw new Error("Unexpected pulse frame");
					while (true) {
						const index = buffer.indexOf("\n\n");
						if (index === -1) break;
						const block = buffer.slice(0, index);
						buffer = buffer.slice(index + 2);
						const event = parseEvent(block);
						if (!event || event.id === lastId) continue;
						lastId = event.id;
						if (event.type === "ready") {
							failures = 0;
							update("live", "Live pulse on");
							// Refetch after every ready frame to close the initial-read/reconnect gap.
							onReady(connectedOnce);
							connectedOnce = true;
						} else {
							changes++;
							update("live", "Live pulse on");
							$("pulse-count").textContent = String(changes);
							$("pulse-details").textContent =
								(event.origin === "http" ? "Local API update" : "Database update") +
								" · " +
								new Date(event.time).toLocaleTimeString([], {
									hour: "2-digit",
									minute: "2-digit",
									second: "2-digit",
								});
							onChange(event);
						}
					}
				}
			} finally {
				try {
					await reader.cancel();
				} catch {
					/* connection closed */
				}
			}
			if (!ownController.signal.aborted) reconnect(ticket);
		} catch {
			if (!ownController.signal.aborted && generation === ticket) reconnect(ticket);
		} finally {
			clearTimeout(watchdog);
		}
	}
	function start() {
		if (closed) return;
		generation++;
		clearConnection();
		failures = 0;
		connect(generation);
	}
	function stop() {
		closed = true;
		generation++;
		clearConnection();
		update("offline", "Live pulse off");
	}
	window.addEventListener("pagehide", stop, { once: true });
	return { start, stop };
}
