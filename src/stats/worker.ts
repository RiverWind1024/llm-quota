import { parentPort, workerData } from "node:worker_threads";

import { fetchMcodeStats } from "./mcode.js";
import { fetchOpenCodeStats } from "./opencode.js";
import type { StatsDimension, StatsRange, StatsSourceId } from "./types.js";

interface Req { source: StatsSourceId; range: StatsRange; dimension: StatsDimension; }

async function main() {
  const req = workerData as Req;
  const snap = req.source === "mcode"
    ? await fetchMcodeStats(req.range, req.dimension)
    : await fetchOpenCodeStats(req.range, req.dimension);
  parentPort?.postMessage(snap);
}

main().catch((err) => {
  parentPort?.postMessage({ __error: err instanceof Error ? err.message : String(err) });
});
