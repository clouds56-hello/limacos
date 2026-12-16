import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { Worker } from "node:worker_threads";
import { deflateSync } from "node:zlib";

if (process.argv.length !== 4) {
  console.error("Use node totals.mjs orders.json totals.z");
  process.exit(1);
}

const orders = JSON.parse(await readFile(process.argv[2], "utf8"));
const rows = await new Promise((resolve, reject) => {
  const worker = new Worker(new URL("./aggregate.cjs", import.meta.url), { workerData: orders });
  worker.once("message", resolve);
  worker.once("error", reject);
});

const report = Buffer.from(JSON.stringify(rows));
await writeFile(process.argv[3], deflateSync(report));
console.log(createHash("sha256").update(report).digest("hex"));
