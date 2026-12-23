import { performance } from "node:perf_hooks";
import { openDatabase } from "../dist/db/client.js";
import { Repository } from "../dist/db/repository.js";
import { StoreSchema } from "../dist/types.js";
const count = Number(process.argv[2] ?? 10000);
if (!Number.isInteger(count) || count < 100 || count > 100000) throw Error("count 100–100000");
const db = openDatabase(":memory:");
const repo = new Repository(db);
try {
	const st = performance.now();
	db.transaction(() => {
		for (let i = 0; i < count; i++)
			repo.create(
				StoreSchema.parse({
					content: `Project subsystem ${i}: database transaction architecture caching policy; unique identifier module_${i}`,
					category: "architecture",
					tags: ["synthetic"],
				}),
				null,
				null,
			);
	})();
	const insertMs = performance.now() - st;
	const times = [];
	for (let i = 0; i < 100; i++) {
		const q = `module_${(i * 997) % count}`;
		const t = performance.now();
		repo.keyword(q, {}, 30);
		times.push(performance.now() - t);
	}
	times.sort((a, b) => a - b);
	process.stdout.write(
		JSON.stringify(
			{
				dataset: "synthetic in-memory SQLite",
				node: process.version,
				platform: process.platform,
				rows: count,
				insert_ms: Math.round(insertMs),
				keyword_p50_ms: +times[49].toFixed(3),
				keyword_p95_ms: +times[94].toFixed(3),
			},
			null,
			2,
		) + "\n",
	);
} finally {
	db.close();
}
