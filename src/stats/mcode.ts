import path from "node:path";

import { fileExists, home, tildify } from "../lib/credentials.js";
import { emptyStats, type DailyPoint, type DaySessionsResult, type SessionRow, type StatsDimension, type StatsRange, type StatsSnapshot, type UsageRow, type UsageTotals } from "./types.js";

interface TotalsRow { input:number|null; output:number|null; reasoning:number|null; cacheRead:number|null; cacheWrite:number|null; cost:number|null; messages:number|null; sessions:number|null; activeDays:number|null; }
interface AggRow extends TotalsRow { model:string|null; }
interface DayRow { day:string|null; input:number|null; output:number|null; reasoning:number|null; cacheRead:number|null; cacheWrite:number|null; messages:number|null; }
interface DayKeyRow extends DayRow { model:string|null; }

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
function splitModel(model: string | null | undefined): { providerID: string; modelID: string; keyModel: string; keyProvider: string } {
  const raw = (model || "unknown").trim() || "unknown";
  const idx = raw.indexOf("/");
  if (idx > 0) {
    const providerID = raw.slice(0, idx);
    const modelID = raw.slice(idx + 1) || raw;
    return { providerID, modelID, keyModel: `${providerID}/${modelID}`, keyProvider: providerID };
  }
  return { providerID: "mcode", modelID: raw, keyModel: `mcode/${raw}`, keyProvider: "mcode" };
}
function toDaily(r: DayRow): DailyPoint {
  const input=n(r.input), output=n(r.output), reasoning=n(r.reasoning), cacheRead=n(r.cacheRead), cacheWrite=n(r.cacheWrite);
  return { day: r.day || "", totalTokens: input+output+reasoning+cacheRead+cacheWrite, input, output, reasoning, cacheRead, cacheWrite, messages:n(r.messages) };
}

function query(db: import("node:sqlite").DatabaseSync, range: StatsRange, dimension: StatsDimension): Omit<StatsSnapshot,"sourceId"|"sourceLabel"|"sourcePath"|"range"|"dimension"|"fetchedAt"|"error"> {
  const cutoff = rangeCutoff(range);
  const where = cutoff == null ? "" : "WHERE ts >= ?";
  const params = cutoff == null ? [] : [cutoff];

  const totals = db.prepare(`SELECT
    COALESCE(SUM(input_tokens),0) as input,
    COALESCE(SUM(output_tokens),0) as output,
    COALESCE(SUM(reasoning_tokens),0) as reasoning,
    COALESCE(SUM(cache_read_tokens),0) as cacheRead,
    COALESCE(SUM(cache_write_tokens),0) as cacheWrite,
    COALESCE(SUM(cost_usd),0) as cost,
    COUNT(*) as messages,
    COUNT(DISTINCT session_id) as sessions,
    COUNT(DISTINCT date(ts/1000,'unixepoch','localtime')) as activeDays
    FROM local_runtime_token_usage ${where}`).get(...params) as TotalsRow | undefined;

  // model 维度直接按 model 分组；provider 维度需要按拆分后的 provider 分组，用 SQL 近似：substr+instr
  const groupExpr = dimension === "provider"
    ? "CASE WHEN instr(COALESCE(model,'unknown'),'/')>0 THEN substr(model,1,instr(model,'/')-1) ELSE 'mcode' END"
    : "COALESCE(model,'unknown')";
  const keySelect = dimension === "provider" ? `${groupExpr} as model` : "COALESCE(model,'unknown') as model";

  const rows = db.prepare(`SELECT ${keySelect},
    COALESCE(SUM(input_tokens),0) as input,
    COALESCE(SUM(output_tokens),0) as output,
    COALESCE(SUM(reasoning_tokens),0) as reasoning,
    COALESCE(SUM(cache_read_tokens),0) as cacheRead,
    COALESCE(SUM(cache_write_tokens),0) as cacheWrite,
    COALESCE(SUM(cost_usd),0) as cost,
    COUNT(*) as messages,
    COUNT(DISTINCT session_id) as sessions
    FROM local_runtime_token_usage ${where}
    GROUP BY ${groupExpr}
    ORDER BY (COALESCE(SUM(input_tokens),0)+COALESCE(SUM(output_tokens),0)+COALESCE(SUM(reasoning_tokens),0)+COALESCE(SUM(cache_read_tokens),0)+COALESCE(SUM(cache_write_tokens),0)) DESC`
  ).all(...params) as unknown as AggRow[];

  const dayRows = db.prepare(`SELECT date(ts/1000,'unixepoch','localtime') as day,
    COALESCE(SUM(input_tokens),0) as input,
    COALESCE(SUM(output_tokens),0) as output,
    COALESCE(SUM(reasoning_tokens),0) as reasoning,
    COALESCE(SUM(cache_read_tokens),0) as cacheRead,
    COALESCE(SUM(cache_write_tokens),0) as cacheWrite,
    COUNT(*) as messages
    FROM local_runtime_token_usage ${where} GROUP BY day ORDER BY day ASC`).all(...params) as unknown as DayRow[];

  const dayKeyRows = db.prepare(`SELECT ${keySelect}, date(ts/1000,'unixepoch','localtime') as day,
    COALESCE(SUM(input_tokens),0) as input,
    COALESCE(SUM(output_tokens),0) as output,
    COALESCE(SUM(reasoning_tokens),0) as reasoning,
    COALESCE(SUM(cache_read_tokens),0) as cacheRead,
    COALESCE(SUM(cache_write_tokens),0) as cacheWrite,
    COUNT(*) as messages
    FROM local_runtime_token_usage ${where}
    GROUP BY ${groupExpr}, day ORDER BY day ASC`).all(...params) as unknown as DayKeyRow[];

  const t = toTotals(totals);
  const denom = t.cacheRead + t.input;
  const mappedRows: UsageRow[] = rows.map((r) => {
    if (dimension === "provider") {
      const providerID = r.model || "unknown";
      return { key: providerID, label: providerID, providerID, modelID: "", input:n(r.input), output:n(r.output), reasoning:n(r.reasoning), cacheRead:n(r.cacheRead), cacheWrite:n(r.cacheWrite), cost:n(r.cost), messages:n(r.messages), sessions:n(r.sessions) };
    }
    const p = splitModel(r.model);
    return { key: p.keyModel, label: p.keyModel, providerID: p.providerID, modelID: p.modelID, input:n(r.input), output:n(r.output), reasoning:n(r.reasoning), cacheRead:n(r.cacheRead), cacheWrite:n(r.cacheWrite), cost:n(r.cost), messages:n(r.messages), sessions:n(r.sessions) };
  });

  const dailyByKey: Record<string, DailyPoint[]> = {};
  for (const r of dayKeyRows) {
    const key = dimension === "provider" ? (r.model || "unknown") : splitModel(r.model).keyModel;
    (dailyByKey[key] ??= []).push(toDaily(r));
  }

  return { totals: t, activeDays: n(totals?.activeDays), cacheHitRate: denom > 0 ? t.cacheRead / denom : null, rows: mappedRows, daily: dayRows.map(toDaily), dailyByKey };
}

interface DaySessionRow { sessionId:string|null; title:string|null; input:number|null; output:number|null; reasoning:number|null; cacheRead:number|null; cacheWrite:number|null; cost:number|null; messages:number|null; }

function keyExpr(dimension: StatsDimension): string {
  return dimension === "provider"
    ? "CASE WHEN instr(COALESCE(u.model,'unknown'),'/')>0 THEN substr(u.model,1,instr(u.model,'/')-1) ELSE 'mcode' END"
    : "CASE WHEN instr(COALESCE(u.model,'unknown'),'/')>0 THEN COALESCE(u.model,'unknown') ELSE 'mcode/' || COALESCE(u.model,'unknown') END";
}

function queryDaySessions(db: import("node:sqlite").DatabaseSync, dimension: StatsDimension, key: string, day: string): SessionRow[] {
  const expr = keyExpr(dimension);
  const rows = db.prepare(`SELECT u.session_id as sessionId, COALESCE(s.title,'') as title,
    COALESCE(SUM(u.input_tokens),0) as input,
    COALESCE(SUM(u.output_tokens),0) as output,
    COALESCE(SUM(u.reasoning_tokens),0) as reasoning,
    COALESCE(SUM(u.cache_read_tokens),0) as cacheRead,
    COALESCE(SUM(u.cache_write_tokens),0) as cacheWrite,
    COALESCE(SUM(u.cost_usd),0) as cost,
    COUNT(*) as messages
    FROM local_runtime_token_usage u
    LEFT JOIN local_runtime_sessions s ON s.session_id = u.session_id
    WHERE date(u.ts/1000,'unixepoch','localtime') = ? AND ${expr} = ?
    GROUP BY u.session_id
    ORDER BY (COALESCE(SUM(u.input_tokens),0)+COALESCE(SUM(u.output_tokens),0)+COALESCE(SUM(u.reasoning_tokens),0)+COALESCE(SUM(u.cache_read_tokens),0)+COALESCE(SUM(u.cache_write_tokens),0)) DESC`
  ).all(day, key) as unknown as DaySessionRow[];

  return rows.map((r) => {
    const input=n(r.input), output=n(r.output), reasoning=n(r.reasoning), cacheRead=n(r.cacheRead), cacheWrite=n(r.cacheWrite);
    return { sessionId: r.sessionId || "unknown", title: (r.title || "").trim() || "(无标题)", input, output, reasoning, cacheRead, cacheWrite, cost:n(r.cost), messages:n(r.messages), totalTokens: input+output+reasoning+cacheRead+cacheWrite };
  });
}

export async function fetchMcodeDaySessions(dimension: StatsDimension, key: string, day: string): Promise<DaySessionsResult> {
  const base = { sourceId: "mcode" as const, sourcePath: "~/.minimax/v2/sqlite/runtime-state.sqlite", day, key, dimension, rows: [] as SessionRow[], fetchedAt: new Date() };
  let sqlite: typeof import("node:sqlite");
  try { sqlite = await import("node:sqlite"); } catch { return { ...base, error: "当前 Node 不支持 node:sqlite" }; }
  const dbPath = path.join(home(), ".minimax", "v2", "sqlite", "runtime-state.sqlite");
  if (!(await fileExists(dbPath))) return { ...base, error: "未找到 mcode 数据（~/.minimax/v2/sqlite/runtime-state.sqlite）" };
  let db: import("node:sqlite").DatabaseSync | undefined;
  try {
    db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    if (!hasTable(db, "local_runtime_token_usage")) return { ...base, sourcePath: tildify(dbPath), error: "runtime-state.sqlite 中未找到 local_runtime_token_usage 表" };
    // title join is best-effort; table may not exist in odd setups
    const hasSessionTable = hasTable(db, "local_runtime_sessions");
    if (!hasSessionTable) {
      // fallback: query without join
      const rows = db.prepare(`SELECT u.session_id as sessionId, '' as title,
        COALESCE(SUM(u.input_tokens),0) as input, COALESCE(SUM(u.output_tokens),0) as output,
        COALESCE(SUM(u.reasoning_tokens),0) as reasoning, COALESCE(SUM(u.cache_read_tokens),0) as cacheRead,
        COALESCE(SUM(u.cache_write_tokens),0) as cacheWrite, COALESCE(SUM(u.cost_usd),0) as cost, COUNT(*) as messages
        FROM local_runtime_token_usage u
        WHERE date(u.ts/1000,'unixepoch','localtime') = ? AND ${keyExpr(dimension)} = ?
        GROUP BY u.session_id ORDER BY (COALESCE(SUM(u.input_tokens),0)+COALESCE(SUM(u.output_tokens),0)+COALESCE(SUM(u.reasoning_tokens),0)+COALESCE(SUM(u.cache_read_tokens),0)+COALESCE(SUM(u.cache_write_tokens),0)) DESC`
      ).all(day, key) as unknown as DaySessionRow[];
      return { ...base, sourcePath: tildify(dbPath), rows: rows.map((r) => { const input=n(r.input), output=n(r.output), reasoning=n(r.reasoning), cacheRead=n(r.cacheRead), cacheWrite=n(r.cacheWrite); return { sessionId: r.sessionId || "unknown", title: "(无标题)", input, output, reasoning, cacheRead, cacheWrite, cost:n(r.cost), messages:n(r.messages), totalTokens: input+output+reasoning+cacheRead+cacheWrite }; }) };
    }
    return { ...base, sourcePath: tildify(dbPath), rows: queryDaySessions(db, dimension, key, day) };
  } catch (err) {
    return { ...base, sourcePath: tildify(dbPath), error: `读取失败：${err instanceof Error ? err.message : String(err)}` };
  } finally { db?.close(); }
}

export async function fetchMcodeStats(range: StatsRange = "7d", dimension: StatsDimension = "model"): Promise<StatsSnapshot> {
  let sqlite: typeof import("node:sqlite");
  try { sqlite = await import("node:sqlite"); } catch {
    return emptyStats("mcode", "mcode", "runtime-state.sqlite", range, dimension, "当前 Node 不支持 node:sqlite，无法读取 mcode 统计");
  }
  const candidates = [path.join(home(), ".minimax", "v2", "sqlite", "runtime-state.sqlite")];
  for (const dbPath of candidates) {
    if (!(await fileExists(dbPath))) continue;
    let db: import("node:sqlite").DatabaseSync | undefined;
    try {
      db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
      if (!hasTable(db, "local_runtime_token_usage")) return emptyStats("mcode", "mcode", tildify(dbPath), range, dimension, "runtime-state.sqlite 中未找到 local_runtime_token_usage 表");
      const stats = query(db, range, dimension);
      return { ...stats, sourceId: "mcode", sourceLabel: "mcode", sourcePath: tildify(dbPath), range, dimension, fetchedAt: new Date() };
    } catch (err) {
      return emptyStats("mcode", "mcode", tildify(dbPath), range, dimension, `读取统计失败：${err instanceof Error ? err.message : String(err)}`);
    } finally { db?.close(); }
  }
  return emptyStats("mcode", "mcode", "~/.minimax/v2/sqlite/runtime-state.sqlite", range, dimension, "未找到 mcode 数据（~/.minimax/v2/sqlite/runtime-state.sqlite）");
}
