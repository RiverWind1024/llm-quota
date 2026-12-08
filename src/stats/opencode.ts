import path from "node:path";

import { fileExists, opencodeDataDirs, tildify } from "../lib/credentials.js";
import { emptyStats, type DailyPoint, type DaySessionsResult, type SessionRow, type StatsDimension, type StatsRange, type StatsSnapshot, type UsageRow, type UsageTotals } from "./types.js";

interface TotalsRow { input:number|null; output:number|null; reasoning:number|null; cacheRead:number|null; cacheWrite:number|null; cost:number|null; messages:number|null; sessions:number|null; activeDays:number|null; }
interface AggRow extends TotalsRow { k1:string|null; k2:string|null; }
interface DayRow { day:string|null; input:number|null; output:number|null; reasoning:number|null; cacheRead:number|null; cacheWrite:number|null; messages:number|null; }
interface DayKeyRow extends DayRow { k1:string|null; k2:string|null; }

function n(v: number | null | undefined): number { return typeof v === "number" && Number.isFinite(v) ? v : 0; }
function hasTable(db: import("node:sqlite").DatabaseSync, name: string): boolean {
  const row = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name) as { name?: string } | undefined;
  return !!row?.name;
}
function rangeCutoff(range: StatsRange): number | null {
  if (range === "all") return null;
  const days = range === "7d" ? 7 : 30;
  return Date.now() - days * 24 * 60 * 60 * 1000;
}
function toTotals(r: TotalsRow | undefined): UsageTotals {
  return { input:n(r?.input), output:n(r?.output), reasoning:n(r?.reasoning), cacheRead:n(r?.cacheRead), cacheWrite:n(r?.cacheWrite), cost:n(r?.cost), messages:n(r?.messages), sessions:n(r?.sessions) };
}

function makeRow(key: string, label: string, providerID: string, modelID: string, r: AggRow): UsageRow {
  return { key, label, providerID, modelID, input:n(r.input), output:n(r.output), reasoning:n(r.reasoning), cacheRead:n(r.cacheRead), cacheWrite:n(r.cacheWrite), cost:n(r.cost), messages:n(r.messages), sessions:n(r.sessions) };
}

function toDaily(r: DayRow): DailyPoint {
  const input=n(r.input), output=n(r.output), reasoning=n(r.reasoning), cacheRead=n(r.cacheRead), cacheWrite=n(r.cacheWrite);
  return { day: r.day || "", totalTokens: input+output+reasoning+cacheRead+cacheWrite, input, output, reasoning, cacheRead, cacheWrite, messages:n(r.messages) };
}

function query(db: import("node:sqlite").DatabaseSync, mode: "v2"|"v1", range: StatsRange, dimension: StatsDimension): Omit<StatsSnapshot, "sourceId"|"sourceLabel"|"sourcePath"|"range"|"dimension"|"fetchedAt"|"error"> {
  const isV2 = mode === "v2";
  const table = isV2 ? "session_message" : "message";
  const roleFilter = isV2 ? "type = 'assistant'" : "json_extract(data,'$.role') = 'assistant'";
  const providerExpr = isV2 ? "json_extract(data,'$.model.providerID')" : "json_extract(data,'$.providerID')";
  const modelExpr = isV2 ? "json_extract(data,'$.model.id')" : "json_extract(data,'$.modelID')";
  const cutoff = rangeCutoff(range);
  const timeFilter = cutoff == null ? "" : " AND time_created >= ?";
  const params = cutoff == null ? [] : [cutoff];
  const where = `WHERE ${roleFilter}${timeFilter}`;

  const totals = db.prepare(`SELECT
    COALESCE(SUM(json_extract(data,'$.tokens.input')),0) as input,
    COALESCE(SUM(json_extract(data,'$.tokens.output')),0) as output,
    COALESCE(SUM(json_extract(data,'$.tokens.reasoning')),0) as reasoning,
    COALESCE(SUM(json_extract(data,'$.tokens.cache.read')),0) as cacheRead,
    COALESCE(SUM(json_extract(data,'$.tokens.cache.write')),0) as cacheWrite,
    COALESCE(SUM(json_extract(data,'$.cost')),0) as cost,
    COUNT(*) as messages,
    COUNT(DISTINCT session_id) as sessions,
    COUNT(DISTINCT date(time_created/1000,'unixepoch','localtime')) as activeDays
    FROM ${table} ${where}`).get(...params) as TotalsRow | undefined;

  const groupExpr = dimension === "provider" ? providerExpr : `${providerExpr}, ${modelExpr}`;
  const selectKeys = dimension === "provider"
    ? `COALESCE(${providerExpr},'unknown') as k1, '' as k2`
    : `COALESCE(${providerExpr},'unknown') as k1, COALESCE(${modelExpr},'unknown') as k2`;

  const rows = db.prepare(`SELECT ${selectKeys},
    COALESCE(SUM(json_extract(data,'$.tokens.input')),0) as input,
    COALESCE(SUM(json_extract(data,'$.tokens.output')),0) as output,
    COALESCE(SUM(json_extract(data,'$.tokens.reasoning')),0) as reasoning,
    COALESCE(SUM(json_extract(data,'$.tokens.cache.read')),0) as cacheRead,
    COALESCE(SUM(json_extract(data,'$.tokens.cache.write')),0) as cacheWrite,
    COALESCE(SUM(json_extract(data,'$.cost')),0) as cost,
    COUNT(*) as messages,
    COUNT(DISTINCT session_id) as sessions
    FROM ${table} ${where}
    GROUP BY ${groupExpr}
    ORDER BY (COALESCE(SUM(json_extract(data,'$.tokens.input')),0)+COALESCE(SUM(json_extract(data,'$.tokens.output')),0)+COALESCE(SUM(json_extract(data,'$.tokens.reasoning')),0)+COALESCE(SUM(json_extract(data,'$.tokens.cache.read')),0)+COALESCE(SUM(json_extract(data,'$.tokens.cache.write')),0)) DESC`
  ).all(...params) as unknown as AggRow[];

  const dayRows = db.prepare(`SELECT date(time_created/1000,'unixepoch','localtime') as day,
    COALESCE(SUM(json_extract(data,'$.tokens.input')),0) as input,
    COALESCE(SUM(json_extract(data,'$.tokens.output')),0) as output,
    COALESCE(SUM(json_extract(data,'$.tokens.reasoning')),0) as reasoning,
    COALESCE(SUM(json_extract(data,'$.tokens.cache.read')),0) as cacheRead,
    COALESCE(SUM(json_extract(data,'$.tokens.cache.write')),0) as cacheWrite,
    COUNT(*) as messages
    FROM ${table} ${where} GROUP BY day ORDER BY day ASC`).all(...params) as unknown as DayRow[];

  const dayKeyRows = db.prepare(`SELECT ${selectKeys}, date(time_created/1000,'unixepoch','localtime') as day,
    COALESCE(SUM(json_extract(data,'$.tokens.input')),0) as input,
    COALESCE(SUM(json_extract(data,'$.tokens.output')),0) as output,
    COALESCE(SUM(json_extract(data,'$.tokens.reasoning')),0) as reasoning,
    COALESCE(SUM(json_extract(data,'$.tokens.cache.read')),0) as cacheRead,
    COALESCE(SUM(json_extract(data,'$.tokens.cache.write')),0) as cacheWrite,
    COUNT(*) as messages
    FROM ${table} ${where} GROUP BY ${groupExpr}, day ORDER BY day ASC`).all(...params) as unknown as DayKeyRow[];

  const t = toTotals(totals);
  const denom = t.cacheRead + t.input;
  const mappedRows: UsageRow[] = rows.map((r) => {
    const providerID = r.k1 || "unknown";
    const modelID = dimension === "provider" ? "" : (r.k2 || "unknown");
    const key = dimension === "provider" ? providerID : `${providerID}/${modelID}`;
    const label = key;
    return makeRow(key, label, providerID, modelID, r);
  });
  const dailyByKey: Record<string, DailyPoint[]> = {};
  for (const r of dayKeyRows) {
    const providerID = r.k1 || "unknown";
    const modelID = dimension === "provider" ? "" : (r.k2 || "unknown");
    const key = dimension === "provider" ? providerID : `${providerID}/${modelID}`;
    (dailyByKey[key] ??= []).push(toDaily(r));
  }

  return { totals: t, activeDays: n(totals?.activeDays), cacheHitRate: denom > 0 ? t.cacheRead / denom : null, rows: mappedRows, daily: dayRows.map(toDaily), dailyByKey };
}

export async function fetchOpenCodeStats(range: StatsRange = "7d", dimension: StatsDimension = "model"): Promise<StatsSnapshot> {
  let sqlite: typeof import("node:sqlite");
  try { sqlite = await import("node:sqlite"); } catch {
    return emptyStats("opencode", "OpenCode", "opencode.db", range, dimension, "当前 Node 不支持 node:sqlite，无法读取 OpenCode 统计");
  }
  for (const dir of opencodeDataDirs()) {
    const dbPath = path.join(dir, "opencode.db");
    if (!(await fileExists(dbPath))) continue;
    let db: import("node:sqlite").DatabaseSync | undefined;
    try {
      db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
      const mode = hasTable(db, "session_message") ? "v2" : hasTable(db, "message") ? "v1" : null;
      if (!mode) return emptyStats("opencode", "OpenCode", tildify(dbPath), range, dimension, "opencode.db 中未找到 message/session_message 表");
      const stats = query(db, mode, range, dimension);
      return { ...stats, sourceId: "opencode", sourceLabel: "OpenCode", sourcePath: tildify(dbPath), range, dimension, fetchedAt: new Date() };
    } catch (err) {
      return emptyStats("opencode", "OpenCode", tildify(dbPath), range, dimension, `读取统计失败：${err instanceof Error ? err.message : String(err)}`);
    } finally { db?.close(); }
  }
  return emptyStats("opencode", "OpenCode", "opencode.db", range, dimension, "未找到 opencode.db（~/.local/share/opencode/opencode.db）");
}

// 兼容旧测试/调用
interface DaySessionRow { sessionId:string|null; title:string|null; input:number|null; output:number|null; reasoning:number|null; cacheRead:number|null; cacheWrite:number|null; cost:number|null; messages:number|null; }

function parseKey(dimension: StatsDimension, key: string): { providerID: string; modelID: string } {
  if (dimension === "provider") return { providerID: key, modelID: "" };
  const idx = key.indexOf("/");
  if (idx <= 0) return { providerID: key, modelID: "unknown" };
  return { providerID: key.slice(0, idx), modelID: key.slice(idx + 1) || "unknown" };
}

function queryDaySessions(db: import("node:sqlite").DatabaseSync, mode: "v2"|"v1", dimension: StatsDimension, key: string, day: string): SessionRow[] {
  const isV2 = mode === "v2";
  const table = isV2 ? "session_message" : "message";
  const sessionTable = isV2 ? "session_v2" : "session";
  const roleFilter = isV2 ? "m.type = 'assistant'" : "json_extract(m.data,'$.role') = 'assistant'";
  const providerExpr = isV2 ? "json_extract(m.data,'$.model.providerID')" : "json_extract(m.data,'$.providerID')";
  const modelExpr = isV2 ? "json_extract(m.data,'$.model.id')" : "json_extract(m.data,'$.modelID')";
  const { providerID, modelID } = parseKey(dimension, key);

  const keyFilter = dimension === "provider"
    ? `AND COALESCE(${providerExpr},'unknown') = ?`
    : `AND COALESCE(${providerExpr},'unknown') = ? AND COALESCE(${modelExpr},'unknown') = ?`;
  const params: (string | number)[] = [day, providerID];
  if (dimension === "model") params.push(modelID);

  const rows = db.prepare(`SELECT m.session_id as sessionId, COALESCE(s.title,'') as title,
    COALESCE(SUM(json_extract(m.data,'$.tokens.input')),0) as input,
    COALESCE(SUM(json_extract(m.data,'$.tokens.output')),0) as output,
    COALESCE(SUM(json_extract(m.data,'$.tokens.reasoning')),0) as reasoning,
    COALESCE(SUM(json_extract(m.data,'$.tokens.cache.read')),0) as cacheRead,
    COALESCE(SUM(json_extract(m.data,'$.tokens.cache.write')),0) as cacheWrite,
    COALESCE(SUM(json_extract(m.data,'$.cost')),0) as cost,
    COUNT(*) as messages
    FROM ${table} m
    LEFT JOIN ${sessionTable} s ON s.id = m.session_id
    WHERE ${roleFilter} AND date(m.time_created/1000,'unixepoch','localtime') = ? ${keyFilter}
    GROUP BY m.session_id
    ORDER BY (COALESCE(SUM(json_extract(m.data,'$.tokens.input')),0)+COALESCE(SUM(json_extract(m.data,'$.tokens.output')),0)+COALESCE(SUM(json_extract(m.data,'$.tokens.reasoning')),0)+COALESCE(SUM(json_extract(m.data,'$.tokens.cache.read')),0)+COALESCE(SUM(json_extract(m.data,'$.tokens.cache.write')),0)) DESC`
  ).all(...params) as unknown as DaySessionRow[];

  return rows.map((r) => {
    const input=n(r.input), output=n(r.output), reasoning=n(r.reasoning), cacheRead=n(r.cacheRead), cacheWrite=n(r.cacheWrite);
    return { sessionId: r.sessionId || "unknown", title: (r.title || "").trim() || "(无标题)", input, output, reasoning, cacheRead, cacheWrite, cost:n(r.cost), messages:n(r.messages), totalTokens: input+output+reasoning+cacheRead+cacheWrite };
  });
}

export async function fetchOpenCodeDaySessions(dimension: StatsDimension, key: string, day: string): Promise<DaySessionsResult> {
  const base = { sourceId: "opencode" as const, sourcePath: "opencode.db", day, key, dimension, rows: [] as SessionRow[], fetchedAt: new Date() };
  let sqlite: typeof import("node:sqlite");
  try { sqlite = await import("node:sqlite"); } catch { return { ...base, error: "当前 Node 不支持 node:sqlite" }; }
  for (const dir of opencodeDataDirs()) {
    const dbPath = path.join(dir, "opencode.db");
    if (!(await fileExists(dbPath))) continue;
    let db: import("node:sqlite").DatabaseSync | undefined;
    try {
      db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
      const mode = hasTable(db, "session_message") ? "v2" : hasTable(db, "message") ? "v1" : null;
      if (!mode) return { ...base, sourcePath: tildify(dbPath), error: "opencode.db 中未找到 message/session_message 表" };
      return { ...base, sourcePath: tildify(dbPath), rows: queryDaySessions(db, mode, dimension, key, day) };
    } catch (err) {
      return { ...base, sourcePath: tildify(dbPath), error: `读取失败：${err instanceof Error ? err.message : String(err)}` };
    } finally { db?.close(); }
  }
  return { ...base, error: "未找到 opencode.db" };
}

export async function fetchOpenCodeStatsFromDb(dbPath: string, range: StatsRange = "7d", dimension: StatsDimension = "model"): Promise<StatsSnapshot> {
  let sqlite: typeof import("node:sqlite");
  try { sqlite = await import("node:sqlite"); } catch { return emptyStats("opencode", "OpenCode", tildify(dbPath), range, dimension, "当前 Node 不支持 node:sqlite，无法读取 OpenCode 统计"); }
  let db: import("node:sqlite").DatabaseSync | undefined;
  try {
    db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    const mode = hasTable(db, "session_message") ? "v2" : hasTable(db, "message") ? "v1" : null;
    if (!mode) return emptyStats("opencode", "OpenCode", tildify(dbPath), range, dimension, "opencode.db 中未找到 message/session_message 表");
    const stats = query(db, mode, range, dimension);
    return { ...stats, sourceId: "opencode", sourceLabel: "OpenCode", sourcePath: tildify(dbPath), range, dimension, fetchedAt: new Date() };
  } catch (err) {
    return emptyStats("opencode", "OpenCode", tildify(dbPath), range, dimension, `读取统计失败：${err instanceof Error ? err.message : String(err)}`);
  } finally { db?.close(); }
}
