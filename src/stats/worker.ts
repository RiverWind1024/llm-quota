import { parentPort, workerData } from "node:worker_threads";

import { fetchCodexDaySessions, fetchCodexStats } from "./codex.js";
import { fetchDshDaySessions, fetchDshStats } from "./dsh.js";
import { fetchMcodeDaySessions, fetchMcodeStats } from "./mcode.js";
import { fetchOpenCodeDaySessions, fetchOpenCodeStats } from "./opencode.js";
import type { StatsDimension, StatsRange, StatsSourceId } from "./types.js";

type Req =
  | { kind?: "stats"; source: StatsSourceId; range: StatsRange; dimension: StatsDimension }
  | { kind: "daySessions"; source: StatsSourceId; dimension: StatsDimension; key: string; day: string };

async function main() {
  const req = workerData as Req;
  if (req.kind === "daySessions") {
    const res = req.source === "mcode" ? await fetchMcodeDaySessions(req.dimension, req.key, req.day)
      : req.source === "dsh" ? await fetchDshDaySessions(req.dimension, req.key, req.day)
      : req.source === "codex" ? await fetchCodexDaySessions(req.dimension, req.key, req.day)
      : await fetchOpenCodeDaySessions(req.dimension, req.key, req.day);
    parentPort?.postMessage(res);
    return;
  }
  const snap = req.source === "mcode" ? await fetchMcodeStats(req.range, req.dimension)
    : req.source === "dsh" ? await fetchDshStats(req.range, req.dimension)
    : req.source === "codex" ? await fetchCodexStats(req.range, req.dimension)
    : await fetchOpenCodeStats(req.range, req.dimension);
  parentPort?.postMessage(snap);
}

main().catch((err) => {
  parentPort?.postMessage({ __error: err instanceof Error ? err.message : String(err) });
});
