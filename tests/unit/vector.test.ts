import { describe, it, expect } from "vitest";
import { cosine, encode, decode, normalize } from "../../src/engine/vector.js";
describe("portable vector format", () => {
	it("round-trips float32 little endian", () => {
		const v = Float32Array.from([1, 0.25, -0.01]);
		expect(decode(encode(v))).toEqual(v);
		expect(encode(Float32Array.of(1)).toString("hex")).toBe("0000803f");
	});
	it("handles geometric boundaries", () => {
		expect(cosine(Float32Array.of(1, 0), Float32Array.of(1, 0))).toBe(1);
		expect(cosine(Float32Array.of(1, 0), Float32Array.of(0, 1))).toBe(0);
		expect(cosine(Float32Array.of(1, 0), Float32Array.of(-1, 0))).toBe(-1);
	});
	it("rejects malformed vectors", () => {
		expect(() => decode(Buffer.alloc(3))).toThrow();
		expect(() => normalize(Float32Array.of(0))).toThrow();
		expect(() => normalize(Float32Array.of(NaN))).toThrow();
		expect(cosine(Float32Array.of(1, 0), Float32Array.of(1))).toBe(-1);
	});
});
