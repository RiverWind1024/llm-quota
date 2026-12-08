import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { fileExists, home, tildify } from "../lib/credentials.js";
import { emptyStats, type DailyPoint, type DaySessionsResult, type SessionRow, type StatsDimension, type StatsRange, type StatsSnapshot, type UsageRow, type UsageTotals } from "./types.js";

interface Msg {
  sessionId: string;
  title: string;
  ts: number;
  providerID: string;
  modelID: string;
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
}

function n(v: unknown): number { return typeof v === "number" && Number.isFinite(v) ? v : 0; }
function rangeCutoff(range: StatsRange): number | null {
  if (range === "all") return null;
  const days = range === "7d" ? 7 : 30;
  return Date.now() - days * 24 * 60 * 60 * 1000;
}
function dayOf(ts: number): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const da = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${da}`;
}
function splitModel(provider: string | undefined, model: string | undefined): { providerID: string; modelID: string } {
  const p = (provider || "").trim();
  const m = (model || "").trim();
  if (p && m) return { providerID: p, modelID: m };
  if (!p && m) {
    const idx = m.indexOf("/");
    if (idx > 0) return { providerID: m.slice(0, idx), modelID: m.slice(idx + 1) || m };
    return { providerID: "dsh", modelID: m };
  }
  if (p && !m) return { providerID: p, modelID: "unknown" };
  return { providerID: "unknown", modelID: "unknown" };
}
function keyOf(dimension: StatsDimension, providerID: string, modelID: string): string {
  return dimension === "provider" ? providerID : `${providerID}/${modelID}`;
}

function* walkSessionFiles(root: string): Generator<string> {
  let entries: fs.Dirent[] = [];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = path.join(root, e.name);
    if (e.isDirectory()) yield* walkSessionFiles(p);
    else if (e.isFile() && e.name === "session.v4.jsonl.zstd") yield p;
  }
}

function parseSessionFile(file: string): Msg[] {
  const r = spawnSync("zstdcat", [file], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error((r.stderr || "").trim() || `zstdcat exited ${r.status}`);
  const text = r.stdout || "";
  let sessionId = path.basename(path.dirname(file));
  let title = "";
  const out: Msg[] = [];

  for (const line of text.split("\n")) {
    if (!line) continue;
    let obj: any;
    try { obj = JSON.parse(line); } catch { continue; }
    const t = obj?.type;
    if (t === "session") {
      if (typeof obj.id === "string" && obj.id) sessionId = obj.id;
      if (typeof obj.title === "string" && obj.title) title = obj.title;
      continue;
    }
    if (t === "session/title") {
      const d = obj?.data;
      const tt = typeof d?.title === "string" ? d.title : (typeof d === "string" ? d : "");
      if (tt) title = tt;
      continue;
    }
    if (t !== "assistant/message") continue;
    const usage = obj?.data?.usage;
    if (!usage || typeof usage !== "object") continue;
    const source = obj?.data?.message?.source ?? {};
    const sm = splitModel(typeof source.provider === "string" ? source.provider : undefined, typeof source.model === "string" ? source.model : undefined);
    const ts = n(obj?.time);
    out.push({
      sessionId,
      title,
      ts,
      providerID: sm.providerID,
      modelID: sm.modelID,
      input: n(usage.inputTokens),
      output: n(usage.outputTokens),
      reasoning: n(usage.reasoningTokens ?? usage.reasoning_tokens),
      cacheRead: n(usage.cacheReadTokens ?? usage.cache_read_tokens),
      cacheWrite: n(usage.cacheWriteTokens ?? usage.cache_write_tokens),
      cost: n(usage.cost ?? usage.costUsd ?? usage.cost_usd),
    });
  }

  // fill title fallback
  const finalTitle = title || "(无标题)";
  for (const m of out) m.title = finalTitle;
  return out;
}

function collectMessages(root: string, cutoff: number | null): { messages: Msg[]; files: number } {
  const messages: Msg[] = [];
  let files = 0;
  for (const file of walkSessionFiles(root)) {
    files++;
    let msgs: Msg[] = [];
    try { msgs = parseSessionFile(file); } catch { continue; }
    for (const m of msgs) {
      if (cutoff != null && m.ts < cutoff) continue;
      messages.push(m);
    }
  }
  return { messages, files };
}

function aggregate(messages: Msg[], dimension: StatsDimension): Omit<StatsSnapshot, "sourceId"|"sourceLabel"|"sourcePath"|"range"|"dimension"|"fetchedAt"|"error"> {
  const totals: UsageTotals = { input:0, output:0, reasoning:0, cacheRead:0, cacheWrite:0, cost:0, messages:0, sessions:0 };
  const sessions = new Set<string>();
  const daySet = new Set<string>();
  const byKey = new Map<string, UsageRow>();
  const dailyByKey: Record<string, DailyPoint[]> = {};
  const dayTotals = new Map<string, DailyPoint>();

  for (const m of messages) {
    totals.input += m.input; totals.output += m.output; totals.reasoning += m.reasoning; totals.cacheRead += m.cacheRead; totals.cacheWrite += m.cacheWrite; totals.cost += m.cost; totals.messages += 1;
    sessions.add(m.sessionId);
    const day = dayOf(m.ts);
    daySet.add(day);
    const key = keyOf(dimension, m.providerID, m.modelID);
    const label = key;
    let row = byKey.get(key);
    if (!row) {
      row = { key, label, providerID: m.providerID, modelID: dimension === "provider" ? "" : m.modelID, input:0, output:0, reasoning:0, cacheRead:0, cacheWrite:0, cost:0, messages:0, sessions:0 };
      byKey.set(key, row);
    }
    row.input += m.input; row.output += m.output; row.reasoning += m.reasoning; row.cacheRead += m.cacheRead; row.cacheWrite += m.cacheWrite; row.cost += m.cost; row.messages += 1;

    // daily totals
    let dt = dayTotals.get(day);
    if (!dt) { dt = { day, totalTokens:0, input:0, output:0, reasoning:0, cacheRead:0, cacheWrite:0, messages:0 }; dayTotals.set(day, dt); }
    dt.input += m.input; dt.output += m.output; dt.reasoning += m.reasoning; dt.cacheRead += m.cacheRead; dt.cacheWrite += m.cacheWrite; dt.messages += 1; dt.totalTokens = dt.input + dt.output + dt.reasoning + dt.cacheRead + dt.cacheWrite;

    // daily by key
    const arr = (dailyByKey[key] ??= []);
    let dk = arr.find((x) => x.day === day);
    if (!dk) { dk = { day, totalTokens:0, input:0, output:0, reasoning:0, cacheRead:0, cacheWrite:0, messages:0 }; arr.push(dk); }
    dk.input += m.input; dk.output += m.output; dk.reasoning += m.reasoning; dk.cacheRead += m.cacheRead; dk.cacheWrite += m.cacheWrite; dk.messages += 1; dk.totalTokens = dk.input + dk.output + dk.reasoning + dk.cacheRead + dk.cacheWrite;
  }
  totals.sessions = sessions.size;
  // sessions per row
  const sessionsByKey = new Map<string, Set<string>>();
  for (const m of messages) {
    const key = keyOf(dimension, m.providerID, m.modelID);
    let s = sessionsByKey.get(key);
    if (!s) { s = new Set(); sessionsByKey.set(key, s); }
    s.add(m.sessionId);
  }
  for (const [k, row] of byKey) row.sessions = sessionsByKey.get(k)?.size ?? 0;

  const rows = [...byKey.values()].sort((a, b) => (b.input+b.output+b.reasoning+b.cacheRead+b.cacheWrite) - (a.input+a.output+a.reasoning+a.cacheRead+a.cacheWrite));
  const daily = [...dayTotals.values()].sort((a, b) => a.day.localeCompare(b.day));
  for (const k of Object.keys(dailyByKey)) dailyByKey[k].sort((a, b) => a.day.localeCompare(b.day));
  const denom = totals.cacheRead + totals.input;
  return { totals, activeDays: daySet.size, cacheHitRate: denom > 0 ? totals.cacheRead / denom : null, rows, daily, dailyByKey };
}

export async function fetchDshStats(range: StatsRange = "7d", dimension: StatsDimension = "model"): Promise<StatsSnapshot> {
  const root = path.join(home(), ".dsh", "sessions");
  if (!(await fileExists(root))) return emptyStats("dsh", "dsh", tildify(root), range, dimension, "未找到 dsh sessions（~/.dsh/sessions）");
  // check zstdcat
  const z = spawnSync("zstdcat", ["--version"], { encoding: "utf8" });
  if (z.error) return emptyStats("dsh", "dsh", tildify(root), range, dimension, "未找到 zstdcat（dsh 会话为 .zstd，需要 zstd）");
  try {
    const cutoff = rangeCutoff(range);
    const { messages } = collectMessages(root, cutoff);
    return { ...aggregate(messages, dimension), sourceId: "dsh", sourceLabel: "dsh", sourcePath: tildify(root), range, dimension, fetchedAt: new Date() };
  } catch (err) {
    return emptyStats("dsh", "dsh", tildify(root), range, dimension, `读取 dsh 统计失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

export async function fetchDshDaySessions(dimension: StatsDimension, key: string, day: string): Promise<DaySessionsResult> {
  const root = path.join(home(), ".dsh", "sessions");
  const base = { sourceId: "dsh" as const, sourcePath: tildify(root), day, key, dimension, rows: [] as SessionRow[], fetchedAt: new Date() };
  if (!(await fileExists(root))) return { ...base, error: "未找到 dsh sessions（~/.dsh/sessions）" };
  const z = spawnSync("zstdcat", ["--version"], { encoding: "utf8" });
  if (z.error) return { ...base, error: "未找到 zstdcat（dsh 会话为 .zstd，需要 zstd）" };
  try {
    const { messages } = collectMessages(root, null);
    const bySession = new Map<string, SessionRow>();
    for (const m of messages) {
      if (dayOf(m.ts) !== day) continue;
      const k = keyOf(dimension, m.providerID, m.modelID);
      if (k !== key) continue;
      let row = bySession.get(m.sessionId);
      if (!row) {
        row = { sessionId: m.sessionId, title: m.title || "(无标题)", input:0, output:0, reasoning:0, cacheRead:0, cacheWrite:0, cost:0, messages:0, totalTokens:0 };
        bySession.set(m.sessionId, row);
      }
      row.input += m.input; row.output += m.output; row.reasoning += m.reasoning; row.cacheRead += m.cacheRead; row.cacheWrite += m.cacheWrite; row.cost += m.cost; row.messages += 1;
      row.totalTokens = row.input + row.output + row.reasoning + row.cacheRead + row.cacheWrite;
      if (row.title === "(无标题)" && m.title) row.title = m.title;
    }
    const rows = [...bySession.values()].sort((a, b) => b.totalTokens - a.totalTokens);
    return { ...base, rows };
  } catch (err) {
    return { ...base, error: `读取失败：${err instanceof Error ? err.message : String(err)}` };
  }
}
