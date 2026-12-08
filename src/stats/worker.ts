import { parentPort, workerData } from "node:worker_threads";

import type { StatsDimension, StatsRange, StatsSourceId } from "./types.js";

type Req =
  | { kind?: "stats"; source: StatsSourceId; range: StatsRange; dimension: StatsDimension }
  | { kind: "daySessions"; source: StatsSourceId; dimension: StatsDimension; key: string; day: string };

async function main() {
  const req = workerData as Req;
  const ext = import.meta.url.endsWith(".ts") ? ".ts" : ".js";
  const codex = await import(`./codex${ext}`) as typeof import("./codex.js");
  const dsh = await import(`./dsh${ext}`) as typeof import("./dsh.js");
  const mcode = await import(`./mcode${ext}`) as typeof import("./mcode.js");
  const opencode = await import(`./opencode${ext}`) as typeof import("./opencode.js");

  if (req.kind === "daySessions") {
    const res = req.source === "mcode" ? await mcode.fetchMcodeDaySessions(req.dimension, req.key, req.day)
      : req.source === "dsh" ? await dsh.fetchDshDaySessions(req.dimension, req.key, req.day)
      : req.source === "codex" ? await codex.fetchCodexDaySessions(req.dimension, req.key, req.day)
      : await opencode.fetchOpenCodeDaySessions(req.dimension, req.key, req.day);
    parentPort?.postMessage(res);
    return;
  }
  const snap = req.source === "mcode" ? await mcode.fetchMcodeStats(req.range, req.dimension)
    : req.source === "dsh" ? await dsh.fetchDshStats(req.range, req.dimension)
    : req.source === "codex" ? await codex.fetchCodexStats(req.range, req.dimension)
    : await opencode.fetchOpenCodeStats(req.range, req.dimension);
  parentPort?.postMessage(snap);
}

main().catch((err) => {
  parentPort?.postMessage({ __error: err instanceof Error ? err.message : String(err) });
});
