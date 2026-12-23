import { expect, it } from "vitest";
import { LivePulse } from "../../src/live-pulse.js";
const decoder = new TextDecoder();
type Reader = ReadableStreamDefaultReader<Uint8Array>;

async function nextEvent(reader: Reader) {
	// Each emitted event is one frame. Ignore retry and heartbeat comments.
	for (let i = 0; i < 8; i++) {
		const result = await reader.read();
		if (result.done) throw Error("Pulse unexpectedly closed");
		const line = decoder
			.decode(result.value)
			.split("\n")
			.find((line) => line.startsWith("data: "));
		if (line) return JSON.parse(line.slice(6));
	}
	throw Error("No pulse event received");
}

it("emits only metadata, immediate successful local notifications and polled database changes", async () => {
	let version = "0";
	const feed = new LivePulse(() => version, 2, 25, 1000),
		reader = feed.subscribe()!.getReader();
	try {
		const ready = await nextEvent(reader);
		expect(ready.type).toBe("ready");
		expect(Object.keys(ready).sort()).toEqual(["id", "origin", "time", "type"]);
		version = "1";
		const start = performance.now();
		feed.notifyHttp();
		const local = await nextEvent(reader);
		expect(local).toMatchObject({ type: "memory.changed", origin: "http" });
		expect(Object.keys(local).sort()).toEqual(["id", "origin", "time", "type"]);
		expect(performance.now() - start).toBeLessThan(200);
		expect(local.id).not.toBe(ready.id);
		feed.notifyHttp(); // unchanged, no duplicate
		version = "2";
		const observed = await nextEvent(reader);
		expect(observed).toMatchObject({ type: "memory.changed", origin: "database" });
		expect(observed.id).not.toBe(local.id);
	} finally {
		await reader.cancel();
		feed.close();
	}
});

it("bounds subscriber count and slow readers, supports abort/close/reconnect", async () => {
	let version = "0";
	const feed = new LivePulse(() => version, 1, 25, 1000);
	const abort = new AbortController(),
		first = feed.subscribe(abort.signal)!.getReader();
	expect(feed.subscribe()).toBeNull();
	await nextEvent(first);
	abort.abort();
	expect((await first.read()).done).toBe(true);
	const second = feed.subscribe()!.getReader(),
		ready = await nextEvent(second);
	expect(ready.type).toBe("ready");
	// Fill the bounded queue without reading; the subscriber is closed.
	for (let i = 0; i < 12; i++) {
		version = String(i + 1);
		feed.notifyHttp();
	}
	let observed = 0;
	for (let i = 0; i < 12; i++) {
		const item = await second.read();
		if (item.done) break;
		observed++;
	}
	expect(observed).toBeLessThanOrEqual(8);
	const third = feed.subscribe()!.getReader();
	expect((await nextEvent(third)).type).toBe("ready");
	feed.close();
	expect((await third.read()).done).toBe(true);
	expect(feed.subscribe()).toBeNull();
});

it("sends keepalive comments, not payload data, while idle", async () => {
	const feed = new LivePulse(() => "0", 1, 25, 30),
		reader = feed.subscribe()!.getReader();
	try {
		await nextEvent(reader);
		const frame = await reader.read();
		expect(decoder.decode(frame.value)).toBe(": keepalive\n\n");
	} finally {
		await reader.cancel();
		feed.close();
	}
});
