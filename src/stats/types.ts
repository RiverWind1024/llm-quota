export type StatsRange = "7d" | "30d" | "all";
export type StatsSourceId = "opencode" | "mcode" | "dsh" | "codex";
export type StatsDimension = "model" | "provider";
export type StatsView = "table" | "chart";

export interface UsageRow {
  key: string;
  label: string;
  providerID: string;
  modelID: string;
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  messages: number;
  sessions: number;
}

export interface UsageTotals {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  messages: number;
  sessions: number;
}

export interface DailyPoint {
  day: string; // YYYY-MM-DD local
  totalTokens: number;
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  messages: number;
}

export interface SessionRow {
  sessionId: string;
  title: string;
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  messages: number;
  totalTokens: number;
}

export interface StatsSnapshot {
  sourceId: StatsSourceId;
  sourceLabel: string;
  sourcePath: string;
  range: StatsRange;
  dimension: StatsDimension;
  totals: UsageTotals;
  activeDays: number;
  cacheHitRate: number | null;
  rows: UsageRow[]; // 当前维度聚合
  daily: DailyPoint[]; // 按天总量（当前范围）
  dailyByKey: Record<string, DailyPoint[]>; // 按维度 key 的日序列
  fetchedAt: Date;
  error?: string;
}

export interface DaySessionsResult {
  sourceId: StatsSourceId;
  sourcePath: string;
  day: string;
  key: string;
  dimension: StatsDimension;
  rows: SessionRow[];
  fetchedAt: Date;
  error?: string;
}

export function emptyStats(sourceId: StatsSourceId, sourceLabel: string, sourcePath: string, range: StatsRange, dimension: StatsDimension, error?: string): StatsSnapshot {
  return {
    sourceId, sourceLabel, sourcePath, range, dimension,
    totals: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, cost: 0, messages: 0, sessions: 0 },
    activeDays: 0, cacheHitRate: null, rows: [], daily: [], dailyByKey: {},
    fetchedAt: new Date(), error,
  };
}

export function totalTokensOf(t: { input: number; output: number; reasoning: number; cacheRead: number; cacheWrite: number }): number {
  return t.input + t.output + t.reasoning + t.cacheRead + t.cacheWrite;
}
