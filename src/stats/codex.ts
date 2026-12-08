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
function keyOf(dimension: StatsDimension, providerID: string, modelID: string): string {
  return dimension === "provider" ? providerID : `${providerID}/${modelID}`;
}
function codexHome(): string { return process.env.CODEX_HOME || path.join(home(), ".codex"); }

function walkJsonl(root: string): string[] {
  const out: string[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const p = path.join(cur, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile() && e.name.endsWith(".jsonl")) out.push(p);
    }
  }
  return out;
}

function parseTs(v: unknown): number {
  if (typeof v === "number" && Number.isFinite(v)) return v > 1_000_000_000_000 ? v : v * 1000;
  if (typeof v === "string" && v) {
    const ms = Date.parse(v);
    if (Number.isFinite(ms)) return ms;
  }
  return 0;
}

function pickUsage(obj: any): { input:number; output:number; reasoning:number; cacheRead:number; cacheWrite:number; total:number } | null {
  if (!obj || typeof obj !== "object") return null;
  const input = n(obj.input_tokens ?? obj.inputTokens);
  const output = n(obj.output_tokens ?? obj.outputTokens);
  const reasoning = n(obj.reasoning_output_tokens ?? obj.reasoningTokens ?? obj.reasoning_tokens);
  const cacheRead = n(obj.cached_input_tokens ?? obj.cache_read_input_tokens ?? obj.cacheReadTokens ?? obj.cache_read_tokens);
  const cacheWrite = n(obj.cache_write_input_tokens ?? obj.cacheWriteTokens);
  const total = n(obj.total_tokens ?? obj.totalTokens);
  if (input === 0 && output === 0 && reasoning === 0 && cacheRead === 0 && cacheWrite === 0 && total === 0) return null;
  return { input, output, reasoning, cacheRead, cacheWrite, total };
}

function normalizeUsage(u: { input:number; output:number; reasoning:number; cacheRead:number; cacheWrite:number; total:number }): { input:number; output:number; reasoning:number; cacheRead:number; cacheWrite:number } {
  // some formats give total_tokens only; map to input so total displays correctly
  if (u.input === 0 && u.output === 0 && u.reasoning === 0 && u.cacheRead === 0 && u.cacheWrite === 0 && u.total > 0) {
    return { input: u.total, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 };
  }
  // Codex/OpenAI: input_tokens includes cached_input_tokens; reasoning_output_tokens is subset of output_tokens.
  // Normalize to our buckets: non-cached input + cacheRead + non-reasoning output + reasoning = total.
  const cacheRead = Math.min(u.cacheRead, u.input > 0 ? u.input : u.cacheRead);
  const input = Math.max(0, u.input - (u.input > 0 ? cacheRead : 0));
  const reasoning = Math.min(u.reasoning, u.output > 0 ? u.output : u.reasoning);
  const output = Math.max(0, u.output - (u.output > 0 ? reasoning : 0));
  return { input, output, reasoning, cacheRead, cacheWrite: u.cacheWrite };
}

function parseCodexJsonl(file: string): Msg[] {
  let text = "";
  try { text = fs.readFileSync(file, "utf8"); } catch { return []; }
  let sessionId = path.basename(file).replace(/\.jsonl$/i, "");
  let title = "";
  let providerID = "codex";
  let modelID = "unknown";
  const out: Msg[] = [];

  for (const line of text.split("\n")) {
    if (!line) continue;
    let obj: any;
    try { obj = JSON.parse(line); } catch { continue; }

    const type = obj?.type;
    const payload = obj?.payload && typeof obj.payload === "object" ? obj.payload : undefined;
    const payloadType = payload?.type;

    // session/meta
    if (type === "session_meta" || payloadType === "session_meta") {
      const meta = payload ?? obj?.session ?? obj?.data ?? obj;
      if (typeof meta?.id === "string" && meta.id) sessionId = meta.id;
      if (typeof meta?.session_id === "string" && meta.session_id) sessionId = meta.session_id;
      if (typeof meta?.title === "string" && meta.title) title = meta.title;
      const model = meta?.model ?? meta?.model_name;
      if (typeof model === "string" && model) modelID = model;
      const provider = meta?.model_provider ?? meta?.provider;
      if (typeof provider === "string" && provider) providerID = provider;
      continue;
    }

    // turn context may carry model/provider
    if (type === "turn_context" || payloadType === "turn_context") {
      const ctx = payload ?? obj;
      const model = ctx?.model ?? ctx?.model_name;
      if (typeof model === "string" && model) modelID = model;
      const provider = ctx?.model_provider ?? ctx?.provider;
      if (typeof provider === "string" && provider) providerID = provider;
      continue;
    }

    // token count events (various shapes)
    const isTokenCount = type === "token_count" || payloadType === "token_count" || type === "event_msg" && payloadType === "token_count";
    if (!isTokenCount) continue;

    const info = payload?.info ?? obj?.info ?? payload ?? obj;
    const usageRaw = pickUsage(info?.last_token_usage) ?? pickUsage(info?.delta) ?? pickUsage(payload?.usage) ?? pickUsage(obj?.usage);
    if (!usageRaw) continue;
    const u = normalizeUsage(usageRaw);
    const ts = parseTs(obj?.timestamp ?? obj?.time ?? obj?.ts ?? payload?.timestamp ?? payload?.time);
    out.push({ sessionId, title: title || "(无标题)", ts, providerID: providerID || "codex", modelID: modelID || "unknown", ...u, cost: 0 });
  }
  const finalTitle = title || "(无标题)";
  for (const m of out) if (!m.title || m.title === "(无标题)") m.title = finalTitle;
  return out;
}

function collectCodexMessages(root: string, cutoff: number | null): { messages: Msg[]; files: number } {
  const dirs = [path.join(root, "sessions"), path.join(root, "archived_sessions")];
  const files: string[] = [];
  for (const d of dirs) if (fs.existsSync(d)) files.push(...walkJsonl(d));
  const messages: Msg[] = [];
  for (const file of files) {
    const msgs = parseCodexJsonl(file);
    for (const m of msgs) {
      if (cutoff != null && m.ts > 0 && m.ts < cutoff) continue;
      // if no timestamp, keep it (can't filter reliably)
      messages.push(m);
    }
  }
  return { messages, files: files.length };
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
    const day = m.ts > 0 ? dayOf(m.ts) : "unknown";
    daySet.add(day);
    const key = keyOf(dimension, m.providerID, m.modelID);
    let row = byKey.get(key);
    if (!row) {
      row = { key, label: key, providerID: m.providerID, modelID: dimension === "provider" ? "" : m.modelID, input:0, output:0, reasoning:0, cacheRead:0, cacheWrite:0, cost:0, messages:0, sessions:0 };
      byKey.set(key, row);
    }
    row.input += m.input; row.output += m.output; row.reasoning += m.reasoning; row.cacheRead += m.cacheRead; row.cacheWrite += m.cacheWrite; row.cost += m.cost; row.messages += 1;

    let dt = dayTotals.get(day);
    if (!dt) { dt = { day, totalTokens:0, input:0, output:0, reasoning:0, cacheRead:0, cacheWrite:0, messages:0 }; dayTotals.set(day, dt); }
    dt.input += m.input; dt.output += m.output; dt.reasoning += m.reasoning; dt.cacheRead += m.cacheRead; dt.cacheWrite += m.cacheWrite; dt.messages += 1; dt.totalTokens = dt.input + dt.output + dt.reasoning + dt.cacheRead + dt.cacheWrite;

    const arr = (dailyByKey[key] ??= []);
    let dk = arr.find((x) => x.day === day);
    if (!dk) { dk = { day, totalTokens:0, input:0, output:0, reasoning:0, cacheRead:0, cacheWrite:0, messages:0 }; arr.push(dk); }
    dk.input += m.input; dk.output += m.output; dk.reasoning += m.reasoning; dk.cacheRead += m.cacheRead; dk.cacheWrite += m.cacheWrite; dk.messages += 1; dk.totalTokens = dk.input + dk.output + dk.reasoning + dk.cacheRead + dk.cacheWrite;
  }
  totals.sessions = sessions.size;
  const sessionsByKey = new Map<string, Set<string>>();
  for (const m of messages) {
    const key = keyOf(dimension, m.providerID, m.modelID);
    let s = sessionsByKey.get(key); if (!s) { s = new Set(); sessionsByKey.set(key, s); } s.add(m.sessionId);
  }
  for (const [k, row] of byKey) row.sessions = sessionsByKey.get(k)?.size ?? 0;
  const rows = [...byKey.values()].sort((a,b)=>(b.input+b.output+b.reasoning+b.cacheRead+b.cacheWrite)-(a.input+a.output+a.reasoning+a.cacheRead+a.cacheWrite));
  const daily = [...dayTotals.values()].filter(d=>d.day!=="unknown").sort((a,b)=>a.day.localeCompare(b.day));
  for (const k of Object.keys(dailyByKey)) dailyByKey[k] = dailyByKey[k].filter(d=>d.day!=="unknown").sort((a,b)=>a.day.localeCompare(b.day));
  const denom = totals.cacheRead + totals.input;
  return { totals, activeDays: new Set([...daySet].filter(x=>x!=="unknown")).size, cacheHitRate: denom > 0 ? totals.cacheRead / denom : null, rows, daily, dailyByKey };
}

async function fallbackFromStateDb(root: string, range: StatsRange, dimension: StatsDimension): Promise<StatsSnapshot | null> {
  let sqlite: typeof import("node:sqlite");
  try { sqlite = await import("node:sqlite"); } catch { return null; }
  // find newest state_*.sqlite
  let files: string[] = [];
  try { files = fs.readdirSync(root).filter((f) => /^state_\d+\.sqlite$/.test(f)).map((f) => path.join(root, f)); } catch { return null; }
  files.sort().reverse();
  const dbPath = files[0];
  if (!dbPath) return null;
  let db: import("node:sqlite").DatabaseSync | undefined;
  try {
    db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    const hasThreads = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='threads'").get() as any;
    if (!hasThreads?.name) return null;
    const cutoff = rangeCutoff(range);
    const where = cutoff == null ? "" : "WHERE COALESCE(updated_at, created_at, 0) * 1000 >= ?";
    const params = cutoff == null ? [] : [cutoff];
    interface R { provider:string|null; model:string|null; tokens:number|null; sessions:number|null; day:string|null }
    const groupExpr = dimension === "provider" ? "COALESCE(model_provider,'codex')" : "COALESCE(model_provider,'codex'), COALESCE(model,'unknown')";
    const sel = dimension === "provider" ? "COALESCE(model_provider,'codex') as provider, '' as model" : "COALESCE(model_provider,'codex') as provider, COALESCE(model,'unknown') as model";
    const rows = db.prepare(`SELECT ${sel}, COALESCE(SUM(tokens_used),0) as tokens, COUNT(*) as sessions FROM threads ${where} GROUP BY ${groupExpr} ORDER BY tokens DESC`).all(...params) as unknown as R[];
    const dayRows = db.prepare(`SELECT date(COALESCE(updated_at,created_at,0),'unixepoch','localtime') as day, COALESCE(SUM(tokens_used),0) as tokens, COUNT(*) as sessions FROM threads ${where} GROUP BY day ORDER BY day ASC`).all(...params) as unknown as R[];
    const totals: UsageTotals = { input:0, output:0, reasoning:0, cacheRead:0, cacheWrite:0, cost:0, messages:0, sessions:0 };
    for (const r of rows) { totals.input += n(r.tokens); totals.sessions += n(r.sessions); totals.messages += n(r.sessions); }
    const mapped: UsageRow[] = rows.map((r) => {
      const providerID = r.provider || "codex";
      const modelID = dimension === "provider" ? "" : (r.model || "unknown");
      const key = dimension === "provider" ? providerID : `${providerID}/${modelID}`;
      const tokens = n(r.tokens);
      return { key, label: key, providerID, modelID, input: tokens, output:0, reasoning:0, cacheRead:0, cacheWrite:0, cost:0, messages:n(r.sessions), sessions:n(r.sessions) };
    });
    const daily: DailyPoint[] = dayRows.map((r) => ({ day: r.day || "", totalTokens:n(r.tokens), input:n(r.tokens), output:0, reasoning:0, cacheRead:0, cacheWrite:0, messages:n(r.sessions) })).filter(d=>d.day);
    const denom = totals.cacheRead + totals.input;
    return {
      sourceId: "codex", sourceLabel: "Codex", sourcePath: tildify(dbPath), range, dimension,
      totals, activeDays: new Set(daily.map(d=>d.day)).size, cacheHitRate: denom > 0 ? totals.cacheRead/denom : null,
      rows: mapped, daily, dailyByKey: {}, fetchedAt: new Date(),
      error: mapped.length === 0 ? "未找到 Codex 可统计用量记录（threads 为空，且无可解析 session jsonl）" : "仅来自 state DB 的 threads.tokens_used 总量（无 input/output/cache 拆分）",
    };
  } catch {
    return null;
  } finally { db?.close(); }
}

export async function fetchCodexStats(range: StatsRange = "7d", dimension: StatsDimension = "model"): Promise<StatsSnapshot> {
  const root = codexHome();
  if (!(await fileExists(root))) return emptyStats("codex", "Codex", tildify(root), range, dimension, "未找到 Codex 数据（~/.codex 或 CODEX_HOME）");
  try {
    const cutoff = rangeCutoff(range);
    const { messages, files } = collectCodexMessages(root, cutoff);
    if (messages.length > 0) {
      return { ...aggregate(messages, dimension), sourceId: "codex", sourceLabel: "Codex", sourcePath: tildify(root), range, dimension, fetchedAt: new Date() };
    }
    const fb = await fallbackFromStateDb(root, range, dimension);
    if (fb) return fb;
    return emptyStats("codex", "Codex", tildify(root), range, dimension, `未识别到 Codex 用量记录（扫描 jsonl ${files} 个）`);
  } catch (err) {
    return emptyStats("codex", "Codex", tildify(root), range, dimension, `读取 Codex 统计失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

export async function fetchCodexDaySessions(dimension: StatsDimension, key: string, day: string): Promise<DaySessionsResult> {
  const root = codexHome();
  const base = { sourceId: "codex" as const, sourcePath: tildify(root), day, key, dimension, rows: [] as SessionRow[], fetchedAt: new Date() };
  if (!(await fileExists(root))) return { ...base, error: "未找到 Codex 数据（~/.codex 或 CODEX_HOME）" };
  try {
    const { messages } = collectCodexMessages(root, null);
    const bySession = new Map<string, SessionRow>();
    for (const m of messages) {
      if (m.ts <= 0 || dayOf(m.ts) !== day) continue;
      const k = keyOf(dimension, m.providerID, m.modelID);
      if (k !== key) continue;
      let row = bySession.get(m.sessionId);
      if (!row) { row = { sessionId: m.sessionId, title: m.title || "(无标题)", input:0, output:0, reasoning:0, cacheRead:0, cacheWrite:0, cost:0, messages:0, totalTokens:0 }; bySession.set(m.sessionId, row); }
      row.input += m.input; row.output += m.output; row.reasoning += m.reasoning; row.cacheRead += m.cacheRead; row.cacheWrite += m.cacheWrite; row.cost += m.cost; row.messages += 1;
      row.totalTokens = row.input + row.output + row.reasoning + row.cacheRead + row.cacheWrite;
    }
    return { ...base, rows: [...bySession.values()].sort((a,b)=>b.totalTokens-a.totalTokens) };
  } catch (err) {
    return { ...base, error: `读取失败：${err instanceof Error ? err.message : String(err)}` };
  }
}
