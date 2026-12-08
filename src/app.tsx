import { Box, Text, useApp, useInput, useStdout } from "ink";
import { useCallback, useEffect, useRef, useState } from "react";

import { providers, sortProvidersByAvailability } from "./providers/registry.js";
import type { ProviderDef, ProviderSnapshot } from "./providers/types.js";
import { formatAgo, formatClock, formatUntil } from "./lib/time.js";
import { balanceColor, barColor, formatAmount, formatMoney, progressBar, statusDot } from "./lib/ui.js";
import { fetchDaySessions, fetchStats, STATS_SOURCES } from "./stats/index.js";
import { StatsPanel } from "./stats/StatsPanel.js";
import type { DaySessionsResult, StatsDimension, StatsRange, StatsSnapshot, StatsSourceId } from "./stats/types.js";

const CACHE_TTL_MS = 30_000;
const AUTO_REFRESH_MS = 60_000;

interface AppProps { initialProviderId?: string; }
function statsKey(source: StatsSourceId, range: StatsRange, dimension: StatsDimension) { return `${source}|${range}|${dimension}`; }
function dayKey(source: StatsSourceId, dimension: StatsDimension, rowKey: string, day: string) { return `${source}|${dimension}|${rowKey}|${day}`; }

export function App({ initialProviderId }: AppProps) {
  const { exit } = useApp();
  const { stdout } = useStdout();
  const columns = (stdout as unknown as { columns?: number })?.columns ?? process.stdout.columns ?? 80;

  const initialIdRef = useRef(providers.find((p) => p.id === initialProviderId)?.id);
  const [order, setOrder] = useState<ProviderDef[]>(providers);
  const [activeId, setActiveId] = useState(initialIdRef.current ?? "");
  const [snapshots, setSnapshots] = useState<Record<string, ProviderSnapshot>>({});
  const [loading, setLoading] = useState(false);

  const [showStats, setShowStats] = useState(false);
  const [statsSource, setStatsSource] = useState<StatsSourceId>("opencode");
  const [statsRange, setStatsRange] = useState<StatsRange>("7d");
  const [statsDim, setStatsDim] = useState<StatsDimension>("model");
  const [statsMode, setStatsMode] = useState<"list" | "detail" | "daySessions">("list");
  const [selected, setSelected] = useState(0);
  const [daySelected, setDaySelected] = useState(0);
  const [sessionSelected, setSessionSelected] = useState(0);
  const [statsCache, setStatsCache] = useState<Record<string, StatsSnapshot>>({});
  const [statsLoading, setStatsLoading] = useState(false);
  const [daySessionCache, setDaySessionCache] = useState<Record<string, DaySessionsResult>>({});
  const [daySessionLoading, setDaySessionLoading] = useState(false);

  const snapshotsRef = useRef(snapshots); snapshotsRef.current = snapshots;
  const requestToken = useRef(0);
  const statsCacheRef = useRef(statsCache); statsCacheRef.current = statsCache;
  const statsToken = useRef(0);
  const daySessionCacheRef = useRef(daySessionCache); daySessionCacheRef.current = daySessionCache;
  const daySessionToken = useRef(0);

  const load = useCallback(async (providerId: string, force: boolean) => {
    const provider = providers.find((item) => item.id === providerId);
    if (!provider) return;
    const cached = snapshotsRef.current[providerId];
    if (!force && cached && Date.now() - cached.fetchedAt.getTime() < CACHE_TTL_MS) return;
    const token = ++requestToken.current;
    setLoading(true);
    try {
      const snapshot = await provider.fetch();
      if (token !== requestToken.current) return;
      setSnapshots((prev) => ({ ...prev, [providerId]: snapshot }));
    } finally { if (token === requestToken.current) setLoading(false); }
  }, []);

  const loadStats = useCallback(async (source: StatsSourceId, range: StatsRange, dimension: StatsDimension, force: boolean) => {
    const k = statsKey(source, range, dimension);
    const cached = statsCacheRef.current[k];
    if (!force && cached && Date.now() - cached.fetchedAt.getTime() < CACHE_TTL_MS) return;
    const token = ++statsToken.current;
    setStatsLoading(true);
    try {
      const next = await fetchStats(source, range, dimension);
      if (token !== statsToken.current) return;
      setStatsCache((prev) => ({ ...prev, [k]: next }));
    } finally { if (token === statsToken.current) setStatsLoading(false); }
  }, []);

  const loadDaySessions = useCallback(async (source: StatsSourceId, dimension: StatsDimension, rowKey: string, day: string, force: boolean) => {
    const k = dayKey(source, dimension, rowKey, day);
    const cached = daySessionCacheRef.current[k];
    if (!force && cached && Date.now() - cached.fetchedAt.getTime() < CACHE_TTL_MS) return;
    const token = ++daySessionToken.current;
    setDaySessionLoading(true);
    try {
      const next = await fetchDaySessions(source, dimension, rowKey, day);
      if (token !== daySessionToken.current) return;
      setDaySessionCache((prev) => ({ ...prev, [k]: next }));
    } finally { if (token === daySessionToken.current) setDaySessionLoading(false); }
  }, []);

  const activeIndex = activeId ? Math.max(0, order.findIndex((p) => p.id === activeId)) : 0;
  const active = order[activeIndex];
  const snapshot = snapshots[active.id];
  const currentStatsKey = statsKey(statsSource, statsRange, statsDim);
  const stats = statsCache[currentStatsKey];
  const rows = stats?.rows ?? [];
  const selRow = rows[Math.min(selected, Math.max(0, rows.length - 1))];
  const daily = (selRow ? stats?.dailyByKey[selRow.key] : undefined) ?? stats?.daily ?? [];
  const safeDay = Math.min(daySelected, Math.max(0, daily.length - 1));
  const dayPoint = daily[safeDay];
  const currentDayKey = selRow && dayPoint ? dayKey(statsSource, statsDim, selRow.key, dayPoint.day) : "";
  const daySessions = currentDayKey ? daySessionCache[currentDayKey] : undefined;

  useEffect(() => { void load(active.id, false); }, [active.id, load]);
  useEffect(() => { if (showStats) void loadStats(statsSource, statsRange, statsDim, false); }, [showStats, statsSource, statsRange, statsDim, loadStats]);
  useEffect(() => {
    if (!showStats || statsMode !== "daySessions" || !selRow || !dayPoint) return;
    void loadDaySessions(statsSource, statsDim, selRow.key, dayPoint.day, false);
  }, [showStats, statsMode, statsSource, statsDim, selRow?.key, dayPoint?.day, loadDaySessions]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const statuses = await Promise.all(providers.map(async (p) => {
        try { return { id: p.id, available: (await p.detect()).available }; } catch { return { id: p.id, available: false }; }
      }));
      if (cancelled) return;
      const available = new Set(statuses.filter((x) => x.available).map((x) => x.id));
      const sorted = sortProvidersByAvailability(providers, available);
      setOrder(sorted);
      if (!initialIdRef.current) setActiveId(sorted[0].id);
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const timer = setInterval(() => { void load(active.id, true); }, AUTO_REFRESH_MS);
    return () => clearInterval(timer);
  }, [active.id, load]);

  useInput((input, key) => {
    if (key.ctrl && input === "c") { exit(); return; }
    if (input === "q") { exit(); return; }

    if (showStats) {
      if (key.escape) {
        if (statsMode === "daySessions") { setStatsMode("detail"); return; }
        if (statsMode === "detail") { setStatsMode("list"); return; }
        setShowStats(false); return;
      }
      if (input === "s") { setShowStats(false); setStatsMode("list"); return; }
      if (input === "r") {
        if (statsMode === "daySessions" && selRow && dayPoint) { void loadDaySessions(statsSource, statsDim, selRow.key, dayPoint.day, true); return; }
        void loadStats(statsSource, statsRange, statsDim, true); return;
      }
      if (input === "1") { setStatsRange("7d"); setSelected(0); setDaySelected(0); setSessionSelected(0); return; }
      if (input === "2") { setStatsRange("30d"); setSelected(0); setDaySelected(0); setSessionSelected(0); return; }
      if (input === "3") { setStatsRange("all"); setSelected(0); setDaySelected(0); setSessionSelected(0); return; }
      if (input === "d") { setStatsDim((d) => (d === "model" ? "provider" : "model")); setSelected(0); setDaySelected(0); setSessionSelected(0); return; }
      if (key.tab) {
        const idx = STATS_SOURCES.findIndex((s) => s.id === statsSource);
        setStatsSource(STATS_SOURCES[(idx + 1) % STATS_SOURCES.length].id);
        setSelected(0); setDaySelected(0); setSessionSelected(0); return;
      }
      if (statsMode === "list") {
        if (key.rightArrow || input === "l") { const idx = STATS_SOURCES.findIndex((s) => s.id === statsSource); setStatsSource(STATS_SOURCES[(idx + 1) % STATS_SOURCES.length].id); setSelected(0); setDaySelected(0); setSessionSelected(0); return; }
        if (key.leftArrow || input === "h") { const idx = STATS_SOURCES.findIndex((s) => s.id === statsSource); setStatsSource(STATS_SOURCES[(idx - 1 + STATS_SOURCES.length) % STATS_SOURCES.length].id); setSelected(0); setDaySelected(0); setSessionSelected(0); return; }
        if (input === "j" || key.downArrow) { setSelected((i) => Math.min(i + 1, Math.max(0, rows.length - 1))); return; }
        if (input === "k" || key.upArrow) { setSelected((i) => Math.max(i - 1, 0)); return; }
        if (key.return && rows.length > 0) { setStatsMode("detail"); setDaySelected(Math.max(0, daily.length - 1)); setSessionSelected(0); return; }
        return;
      }
      if (statsMode === "detail") {
        if (key.backspace) { setStatsMode("list"); return; }
        if (key.rightArrow || input === "l") { setSelected((i) => Math.min(i + 1, Math.max(0, rows.length - 1))); setDaySelected(0); setSessionSelected(0); return; }
        if (key.leftArrow || input === "h") { setSelected((i) => Math.max(i - 1, 0)); setDaySelected(0); setSessionSelected(0); return; }
        if (input === "j" || key.downArrow) { setDaySelected((i) => Math.min(i + 1, Math.max(0, daily.length - 1))); setSessionSelected(0); return; }
        if (input === "k" || key.upArrow) { setDaySelected((i) => Math.max(i - 1, 0)); setSessionSelected(0); return; }
        if (key.return && dayPoint && selRow) { setStatsMode("daySessions"); setSessionSelected(0); return; }
        return;
      }
      // daySessions mode
      if (key.backspace) { setStatsMode("detail"); return; }
      if (key.rightArrow || input === "l") { setDaySelected((i) => Math.min(i + 1, Math.max(0, daily.length - 1))); setSessionSelected(0); return; }
      if (key.leftArrow || input === "h") { setDaySelected((i) => Math.max(i - 1, 0)); setSessionSelected(0); return; }
      if (input === "j" || key.downArrow) { setSessionSelected((i) => Math.min(i + 1, Math.max(0, (daySessions?.rows.length ?? 1) - 1))); return; }
      if (input === "k" || key.upArrow) { setSessionSelected((i) => Math.max(i - 1, 0)); return; }
      return;
    }

    if (key.escape) { exit(); return; }
    if (key.leftArrow || (key.shift && key.tab) || input === "h") { setActiveId(order[(activeIndex - 1 + order.length) % order.length].id); return; }
    if (key.rightArrow || key.tab || input === "l") { setActiveId(order[(activeIndex + 1) % order.length].id); return; }
    if (/^[1-9]$/.test(input)) { const idx = Number(input) - 1; if (idx < order.length) setActiveId(order[idx].id); return; }
    if (input === "s") { setShowStats(true); setStatsMode("list"); void loadStats(statsSource, statsRange, statsDim, false); return; }
    if (input === "r") { void load(active.id, true); }
  });

  const barWidth = Math.max(12, Math.min(40, columns - 62));

  if (showStats) {
    const help = statsMode === "daySessions"
      ? "j/k 选 session   ←/→ 切日期   1/2/3 范围   d 维度   Tab 数据源   r 刷新   Esc 返回详情   s 配额   q 退出"
      : statsMode === "detail"
        ? "j/k 选日期   Enter 看 session   ←/→ 切模型   1/2/3 范围   d 维度   Tab 数据源   r 刷新   Esc 返回列表   s 配额   q 退出"
        : "j/k 选择   Enter 详情   ←/→/Tab 数据源   1/2/3 范围   d 维度   r 刷新   s/esc 返回配额   q 退出";
    return (
      <Box flexDirection="column" paddingX={1}>
        <Box justifyContent="space-between">
          <Text bold color="cyan">llm-quota</Text>
          <Text dimColor>{statsLoading ? (statsRange === "all" ? "刷新中…(可切换范围取消)" : "刷新中…") : stats ? `更新于 ${formatClock(stats.fetchedAt)}` : ""}</Text>
        </Box>
        <Box marginTop={1}>
          <StatsPanel
            snapshot={stats} loading={statsLoading} source={statsSource} range={statsRange} dimension={statsDim}
            selected={selected} mode={statsMode} daySelected={daySelected} sessionSelected={sessionSelected}
            daySessions={daySessions} daySessionsLoading={daySessionLoading} sources={STATS_SOURCES}
          />
        </Box>
        <Box marginTop={1}>
          <Text dimColor>{help}</Text>
        </Box>
      </Box>
    );
  }

  // quota view (unchanged)
  return (
    <Box flexDirection="column" paddingX={1}>
      <Box justifyContent="space-between">
        <Text bold color="cyan">llm-quota</Text>
        <Text dimColor>{loading ? "刷新中…" : snapshot ? `更新于 ${formatClock(snapshot.fetchedAt)}` : ""}</Text>
      </Box>
      <Box marginTop={1} flexWrap="wrap">
        {order.map((provider, index) => {
          const dot = statusDot(snapshots[provider.id]);
          const selectedTab = index === activeIndex;
          return (
            <Box key={provider.id} marginRight={1}>
              <Text color={selectedTab ? "cyan" : "gray"} bold={selectedTab} inverse={selectedTab}> {index + 1} {dot.symbol} {provider.name} </Text>
            </Box>
          );
        })}
      </Box>
      <Box marginTop={1} flexDirection="column" borderStyle="round" borderColor="gray" paddingX={1} alignSelf="flex-start">
        <Box justifyContent="space-between">
          <Text bold color="white">{active.name}</Text>
          <Text dimColor>{snapshot?.account ? `${snapshot.account} · ` : ""}{snapshot ? formatAgo(snapshot.fetchedAt) : ""}</Text>
        </Box>
        <Box marginTop={1} flexDirection="column">
          {!snapshot ? <Text dimColor>加载中…</Text> : null}
          {snapshot?.balances?.map((balance) => (
            <Box key={balance.currency}>
              <Text>余额     </Text>
              <Text bold color={balanceColor(balance.total)}>{formatMoney(balance)}</Text>
              {balance.granted != null || balance.toppedUp != null ? (
                <Text dimColor>{"  "}赠送 {formatAmount(balance.currency, balance.granted ?? 0)}{"  "}充值 {formatAmount(balance.currency, balance.toppedUp ?? 0)}</Text>
              ) : null}
            </Box>
          ))}
          {snapshot && snapshot.status !== "auth" && snapshot.status !== "error"
            ? snapshot.windows.filter((win) => win.key !== "monthly" || win.usedPct != null).map((win) => {
                if (win.usedPct == null) return <Box key={win.key}><Text dimColor>{win.label.padEnd(6)} —  未返回该窗口</Text></Box>;
                return (
                  <Box key={win.key}>
                    <Text>{win.label.padEnd(6)} <Text color={barColor(win.usedPct)}>{progressBar(win.usedPct, barWidth)}</Text>{"  "}已用 {String(Math.round(win.usedPct)).padStart(3)}%{"  "}剩 {String(100 - Math.round(win.usedPct)).padStart(3)}%{"  "}</Text>
                    <Text dimColor>{win.resetAt ? `重置 ${formatUntil(win.resetAt)}` : ""}</Text>
                  </Box>
                );
              })
            : null}
        </Box>
        {snapshot && snapshot.status === "warn" && snapshot.message ? <Box marginTop={1}><Text color="yellow">! {snapshot.message}</Text></Box> : null}
        {snapshot && snapshot.status === "error" && snapshot.message ? <Box marginTop={1}><Text color="red">! {snapshot.message}</Text></Box> : null}
        {snapshot && (snapshot.status === "auth" || snapshot.status === "error") ? <Box marginTop={snapshot.status === "auth" ? 1 : 0}><Text dimColor>{snapshot.status === "auth" ? (snapshot.message ?? active.authHint) : active.authHint}</Text></Box> : null}
      </Box>
      <Box marginTop={1}>
        <Text dimColor>{`←/→ 切换   r 刷新   s 用量统计   1-${order.length} 直达   q 退出   自动刷新 60s`}</Text>
      </Box>
    </Box>
  );
}
