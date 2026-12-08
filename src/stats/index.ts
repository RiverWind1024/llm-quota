import { Worker } from "node:worker_threads";

import { emptyStats, type StatsDimension, type StatsRange, type StatsSnapshot, type StatsSourceId } from "./types.js";

export const STATS_SOURCES: { id: StatsSourceId; label: string }[] = [
  { id: "opencode", label: "OpenCode" },
  { id: "mcode", label: "mcode" },
];

let currentWorker: Worker | null = null;

export async function fetchStats(source: StatsSourceId, range: StatsRange, dimension: StatsDimension): Promise<StatsSnapshot> {
  const label = source === "mcode" ? "mcode" : "OpenCode";

  // 取消上一条仍在执行的统计查询（结果已被 UI 忽略时，避免后台继续扫库）
  if (currentWorker) {
    void currentWorker.terminate();
    currentWorker = null;
  }

  return await new Promise<StatsSnapshot>((resolve) => {
    let settled = false;
    const finish = (snap: StatsSnapshot) => {
      if (settled) return;
      settled = true;
      if (currentWorker === w) currentWorker = null;
      resolve({ ...snap, fetchedAt: new Date(snap.fetchedAt) });
    };
    const fail = (msg: string) => {
      if (settled) return;
      settled = true;
      if (currentWorker === w) currentWorker = null;
      resolve(emptyStats(source, label, "", range, dimension, msg));
    };

    let w: Worker;
    try {
      w = new Worker(new URL("./worker.js", import.meta.url), { workerData: { source, range, dimension } });
      currentWorker = w;
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err));
      return;
    }

    const timer = setTimeout(() => { void w.terminate(); fail("统计查询超时（>45s），可尝试切换到 7天/30天"); }, 45_000);
    const clear = () => clearTimeout(timer);

    w.once("message", (msg: any) => {
      clear();
      void w.terminate();
      if (msg && typeof msg === "object" && "__error" in msg) fail(String((msg as any).__error));
      else finish(msg as StatsSnapshot);
    });
    w.once("error", (err) => { clear(); void w.terminate(); fail(err.message); });
    w.once("exit", (code) => { clear(); if (code !== 0) fail(`统计进程异常退出 (${code})`); });
  });
}
