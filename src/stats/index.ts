import { Worker } from "node:worker_threads";

import { emptyStats, type DaySessionsResult, type StatsDimension, type StatsRange, type StatsSnapshot, type StatsSourceId } from "./types.js";

export const STATS_SOURCES: { id: StatsSourceId; label: string }[] = [
  { id: "opencode", label: "OpenCode" },
  { id: "mcode", label: "mcode" },
  { id: "dsh", label: "dsh" },
  { id: "codex", label: "Codex" },
];

let currentStatsWorker: Worker | null = null;
let currentDayWorker: Worker | null = null;

function runWorker<T>(workerData: unknown, current: "stats" | "day", timeoutMs: number, onFail: (msg: string) => T, onOk: (msg: any) => T): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false;
    const getCur = () => (current === "stats" ? currentStatsWorker : currentDayWorker);
    const setCur = (w: Worker | null) => { if (current === "stats") currentStatsWorker = w; else currentDayWorker = w; };

    const prev = getCur();
    if (prev) { void prev.terminate(); setCur(null); }

    const finish = (v: T) => { if (settled) return; settled = true; if (getCur() === w) setCur(null); resolve(v); };
    const fail = (msg: string) => finish(onFail(msg));

    let w: Worker;
    try {
      const isTs = import.meta.url.endsWith(".ts");
      const url = new URL(isTs ? "./worker.ts" : "./worker.js", import.meta.url);
      w = new Worker(url, { workerData, ...(isTs ? { execArgv: ["--import", "tsx"] } : {}) });
      setCur(w);
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err));
      return;
    }

    const timer = setTimeout(() => { void w.terminate(); fail("统计查询超时（>45s），可尝试切换到 7天/30天"); }, timeoutMs);
    const clear = () => clearTimeout(timer);

    w.once("message", (msg: any) => {
      clear();
      void w.terminate();
      if (msg && typeof msg === "object" && "__error" in msg) fail(String((msg as any).__error));
      else finish(onOk(msg));
    });
    w.once("error", (err) => { clear(); void w.terminate(); fail(err.message); });
    w.once("exit", (code) => { clear(); if (code !== 0) fail(`统计进程异常退出 (${code})`); });
  });
}

const LABEL: Record<StatsSourceId, string> = { opencode: "OpenCode", mcode: "mcode", dsh: "dsh", codex: "Codex" };

async function runDirect<T>(fn: () => Promise<T>, onFail: (msg: string) => T): Promise<T> {
  try { return await fn(); } catch (err) { return onFail(err instanceof Error ? err.message : String(err)); }
}

const isDevTs = import.meta.url.endsWith(".ts");

export async function fetchStats(source: StatsSourceId, range: StatsRange, dimension: StatsDimension): Promise<StatsSnapshot> {
  const label = LABEL[source] ?? source;
  if (isDevTs) {
    return await runDirect(async () => {
      const ext = ".ts";
      const codex = await import(`./codex${ext}`) as typeof import("./codex.js");
      const dsh = await import(`./dsh${ext}`) as typeof import("./dsh.js");
      const mcode = await import(`./mcode${ext}`) as typeof import("./mcode.js");
      const opencode = await import(`./opencode${ext}`) as typeof import("./opencode.js");
      return source === "mcode" ? await mcode.fetchMcodeStats(range, dimension)
        : source === "dsh" ? await dsh.fetchDshStats(range, dimension)
        : source === "codex" ? await codex.fetchCodexStats(range, dimension)
        : await opencode.fetchOpenCodeStats(range, dimension);
    }, (msg) => emptyStats(source, label, "", range, dimension, msg));
  }
  return await runWorker<StatsSnapshot>(
    { kind: "stats", source, range, dimension },
    "stats",
    45_000,
    (msg) => emptyStats(source, label, "", range, dimension, msg),
    (msg) => ({ ...(msg as StatsSnapshot), fetchedAt: new Date((msg as StatsSnapshot).fetchedAt) }),
  );
}

export async function fetchDaySessions(source: StatsSourceId, dimension: StatsDimension, key: string, day: string): Promise<DaySessionsResult> {
  if (isDevTs) {
    return await runDirect(async () => {
      const ext = ".ts";
      const codex = await import(`./codex${ext}`) as typeof import("./codex.js");
      const dsh = await import(`./dsh${ext}`) as typeof import("./dsh.js");
      const mcode = await import(`./mcode${ext}`) as typeof import("./mcode.js");
      const opencode = await import(`./opencode${ext}`) as typeof import("./opencode.js");
      return source === "mcode" ? await mcode.fetchMcodeDaySessions(dimension, key, day)
        : source === "dsh" ? await dsh.fetchDshDaySessions(dimension, key, day)
        : source === "codex" ? await codex.fetchCodexDaySessions(dimension, key, day)
        : await opencode.fetchOpenCodeDaySessions(dimension, key, day);
    }, (msg) => ({ sourceId: source, sourcePath: "", day, key, dimension, rows: [], fetchedAt: new Date(), error: msg }));
  }
  return await runWorker<DaySessionsResult>(
    { kind: "daySessions", source, dimension, key, day },
    "day",
    30_000,
    (msg) => ({ sourceId: source, sourcePath: "", day, key, dimension, rows: [], fetchedAt: new Date(), error: msg }),
    (msg) => ({ ...(msg as DaySessionsResult), fetchedAt: new Date((msg as DaySessionsResult).fetchedAt) }),
  );
}
