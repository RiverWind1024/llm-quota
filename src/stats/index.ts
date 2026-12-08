import { fetchMcodeStats } from "./mcode.js";
import { fetchOpenCodeStats } from "./opencode.js";
import type { StatsDimension, StatsRange, StatsSnapshot, StatsSourceId } from "./types.js";

export const STATS_SOURCES: { id: StatsSourceId; label: string }[] = [
  { id: "opencode", label: "OpenCode" },
  { id: "mcode", label: "mcode" },
];

export async function fetchStats(source: StatsSourceId, range: StatsRange, dimension: StatsDimension): Promise<StatsSnapshot> {
  if (source === "mcode") return fetchMcodeStats(range, dimension);
  return fetchOpenCodeStats(range, dimension);
}
