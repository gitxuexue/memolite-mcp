/**
 * Metadata-only invalidation channel. The database remains authoritative.
 * No content, record identities, paths, or credentials enter the event stream.
 */
import { randomUUID } from "node:crypto";

export interface PulseEvent {
	id: string;
	type: "ready" | "memory.changed";
	origin: "connection" | "http" | "database";
	time: number;
}

interface Subscriber {
	controller: ReadableStreamDefaultController<Uint8Array>;
	signal?: AbortSignal;
	abort?: () => void;
}
const encoder = new TextEncoder();

export class LivePulse {
	private readonly subscribers = new Set<Subscriber>();
	private readonly epoch = randomUUID();
	private sequence = 0;
	private version: string | undefined;
	private poller?: ReturnType<typeof setInterval>;
	private heartbeat?: ReturnType<typeof setInterval>;
	private closed = false;

	constructor(
		private readonly readVersion: () => string,
		private readonly maxClients = 16,
		private readonly pollMs = 100,
		private readonly heartbeatMs = 15_000,
	) {}

	private snapshot(): string | undefined {
		try {
			return this.readVersion();
		} catch {
			// A transient lock/closed database must not reveal error data to clients.
			return undefined;
		}
	}

	private event(type: PulseEvent["type"], origin: PulseEvent["origin"]): Uint8Array {
		const event: PulseEvent = {
			id: `${this.epoch}:${++this.sequence}`,
			type,
			origin,
			time: Date.now(),
		};
		return encoder.encode(
			`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
		);
	}

	private remove(client: Subscriber): void {
		if (!this.subscribers.delete(client)) return;
		if (client.signal && client.abort) client.signal.removeEventListener("abort", client.abort);
		try {
			client.controller.close();
		} catch {
			// Cancellation may already have closed the stream.
		}
		if (!this.subscribers.size) this.stopTimers();
	}

	private write(client: Subscriber, chunk: Uint8Array): void {
		if (!this.subscribers.has(client)) return;
		// Bound each client to a few metadata-only events; slow clients reconnect.
		if ((client.controller.desiredSize ?? 0) <= 0) {
			this.remove(client);
			return;
		}
		try {
			client.controller.enqueue(chunk);
		} catch {
			this.remove(client);
		}
	}

	private broadcast(chunk: Uint8Array): void {
		for (const client of this.subscribers) this.write(client, chunk);
	}

	private check(origin: "http" | "database"): void {
		if (!this.subscribers.size) return;
		const next = this.snapshot();
		if (next === undefined) return;
		if (this.version !== undefined && next !== this.version)
			this.broadcast(this.event("memory.changed", origin));
		this.version = next;
	}

	/** Call after a successfully completed HTTP mutation; no event if DB is unchanged. */
	notifyHttp(): void {
		this.check("http");
	}

	private startTimers(): void {
		this.version = this.snapshot();
		this.poller = setInterval(() => this.check("database"), this.pollMs);
		this.heartbeat = setInterval(
			() => this.broadcast(encoder.encode(": keepalive\n\n")),
			this.heartbeatMs,
		);
		this.poller.unref();
		this.heartbeat.unref();
	}

	private stopTimers(): void {
		if (this.poller) clearInterval(this.poller);
		if (this.heartbeat) clearInterval(this.heartbeat);
		this.poller = undefined;
		this.heartbeat = undefined;
		this.version = undefined;
	}

	subscribe(signal?: AbortSignal): ReadableStream<Uint8Array> | null {
		if (this.closed || signal?.aborted || this.subscribers.size >= this.maxClients) return null;
		let subscription: Subscriber | undefined;
		return new ReadableStream<Uint8Array>(
			{
				start: (controller) => {
					const client: Subscriber = { controller, signal };
					subscription = client;
					this.subscribers.add(client);
					if (this.subscribers.size === 1) this.startTimers();
					if (signal) {
						client.abort = () => this.remove(client);
						signal.addEventListener("abort", client.abort, { once: true });
					}
					// Fresh baseline after any reconnect; clients refetch instead of replaying
					// historical content or trusting Last-Event-ID as a durable cursor.
					this.write(client, encoder.encode("retry: 1000\n\n"));
					this.write(client, this.event("ready", "connection"));
				},
				cancel: () => {
					if (subscription) this.remove(subscription);
				},
			},
			{ highWaterMark: 8 },
		);
	}

	close(): void {
		this.closed = true;
		for (const client of this.subscribers) this.remove(client);
		this.stopTimers();
	}
}
