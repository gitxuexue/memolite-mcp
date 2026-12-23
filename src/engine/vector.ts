/** Validate and normalize an embedding before storing it. */
export function normalize(vector: Float32Array): Float32Array {
	if (!vector.length || vector.some((value) => !Number.isFinite(value)))
		throw new Error("Invalid embedding");
	let squaredNorm = 0;
	for (const value of vector) squaredNorm += value * value;
	if (squaredNorm === 0) throw new Error("Zero embedding");
	const norm = Math.sqrt(squaredNorm);
	return Float32Array.from(vector, (value) => value / norm);
}

/** A portable little-endian Float32 SQLite BLOB. */
export function encode(vector: Float32Array): Buffer {
	const bytes = Buffer.alloc(vector.length * 4);
	vector.forEach((value, index) => {
		bytes.writeFloatLE(value, index * 4);
	});
	return bytes;
}
export function decode(bytes: Buffer): Float32Array {
	if (!bytes.length || bytes.length % 4 !== 0) throw new Error("Invalid vector blob");
	const vector = new Float32Array(bytes.length / 4);
	for (let index = 0; index < vector.length; index++) vector[index] = bytes.readFloatLE(index * 4);
	return vector;
}
export function cosine(left: Float32Array, right: Float32Array): number {
	if (!left.length || left.length !== right.length) return -1;
	let dot = 0,
		leftNorm = 0,
		rightNorm = 0;
	for (let index = 0; index < left.length; index++) {
		const a = left[index]!,
			b = right[index]!;
		dot += a * b;
		leftNorm += a * a;
		rightNorm += b * b;
	}
	return leftNorm && rightNorm && Number.isFinite(dot)
		? Math.max(-1, Math.min(1, dot / Math.sqrt(leftNorm * rightNorm)))
		: 0;
}
