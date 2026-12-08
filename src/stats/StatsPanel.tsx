import { Box, Text } from "ink";

import { totalTokensOf, type DailyPoint, type DaySessionsResult, type SessionRow, type StatsDimension, type StatsRange, type StatsSnapshot, type StatsSourceId, type UsageRow } from "./types.js";

const RANGE_LABEL: Record<StatsRange, string> = { "7d": "7 天", "30d": "30 天", all: "全部" };
export function fmtTokens(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}
function fmtCost(n: number): string { return `$${n.toFixed(2)}`; }
function fmtPct(n: number | null): string { return n == null ? "—" : `${(n * 100).toFixed(1)}%`; }
function charWidth(code: number): number {
  if (code >= 0x1100 && (code <= 0x115f || (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) || (code >= 0xac00 && code <= 0xd7a3) || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe10 && code <= 0xfe6f) || (code >= 0xff00 && code <= 0xff60) || (code >= 0xffe0 && code <= 0xffe6) || (code >= 0x20000 && code <= 0x3fffd))) return 2;
  return 1;
}
function dw(s: string): number { let w = 0; for (const ch of s) w += charWidth(ch.codePointAt(0) ?? 0); return w; }
function padEndW(s: string, width: number): string { const w = dw(s); return w >= width ? s : s + " ".repeat(width - w); }
function padStartW(s: string, width: number): string { const w = dw(s); return w >= width ? s : " ".repeat(width - w) + s; }
function truncW(s: string, width: number): string {
  if (dw(s) <= width) return s;
  let out = ""; let w = 0;
  for (const ch of s) { const cw = charWidth(ch.codePointAt(0) ?? 0); if (w + cw > width - 1) break; out += ch; w += cw; }
  return out + "…";
}
function shortId(id: string): string { return id.length <= 12 ? id : id.slice(0, 8) + "…" + id.slice(-4); }

function Tab<T extends string>({ items, value }: { items: { key: T; label: string }[]; value: T }) {
  return <Box>{items.map((it) => {
    const selected = it.key === value;
    return <Box key={it.key} marginRight={1}><Text color={selected ? "cyan" : "gray"} bold={selected} inverse={selected}> {it.label} </Text></Box>;
  })}</Box>;
}

function BarChart({ points, selectedDay }: { points: DailyPoint[]; selectedDay?: string }) {
  if (points.length === 0) return <Text dimColor>无日数据</Text>;
  const max = Math.max(1, ...points.map((p) => p.totalTokens));
  const height = 8;
  const colW = 6;
  const data = points.slice(-Math.max(7, Math.min(points.length, 24)));
  const rows: { bar: string; label: string }[] = [];
  for (let row = height; row >= 1; row--) {
    let line = "";
    for (const p of data) {
      const level = Math.round((p.totalTokens / max) * height);
      const full = level >= row;
      const partial = !full && level === row - 1 && p.totalTokens > 0;
      if (full) line += "██    ".slice(0, colW);
      else if (partial) line += "▄▄    ".slice(0, colW);
      else line += " ".repeat(colW);
    }
    const showLabel = row === height || row === 1 || row === Math.ceil(height / 2);
    const v = (max * row) / height;
    rows.push({ bar: line, label: showLabel ? fmtTokens(v) : "" });
  }
  const yWidth = Math.max(4, ...rows.map((r) => dw(r.label)));
  let labels2 = "";
  for (let i = 0; i < data.length; i++) {
    const d = data[i].day.slice(5) || data[i].day;
    const show = data.length <= 12 || i === 0 || i === data.length - 1 || i % Math.ceil(data.length / 8) === 0;
    const mark = data[i].day === selectedDay ? d : (show ? d : "");
    labels2 += padEndW(mark, colW);
  }
  return (
    <Box flexDirection="column">
      <Text dimColor>Tokens/天</Text>
      {rows.map((r, i) => (
        <Box key={i}>
          <Text dimColor>{padStartW(r.label, yWidth)}</Text>
          <Text dimColor> │</Text>
          <Text color="cyan">{r.bar}</Text>
        </Box>
      ))}
      <Box>
        <Text dimColor>{padStartW("0", yWidth)}</Text>
        <Text dimColor> └</Text>
        <Text dimColor>{labels2}</Text>
      </Box>
    </Box>
  );
}

interface Props {
  snapshot?: StatsSnapshot;
  loading: boolean;
  source: StatsSourceId;
  range: StatsRange;
  dimension: StatsDimension;
  selected: number;
  mode: "list" | "detail" | "daySessions";
  daySelected: number;
  sessionSelected: number;
  daySessions?: DaySessionsResult;
  daySessionsLoading: boolean;
  sources: { id: StatsSourceId; label: string }[];
}

export function StatsPanel({ snapshot, loading, source, range, dimension, selected, mode, daySelected, sessionSelected, daySessions, daySessionsLoading, sources }: Props) {
  const rows = snapshot?.rows ?? [];
  const safeSel = Math.min(selected, Math.max(0, rows.length - 1));
  const windowSize = 10;
  const start = Math.max(0, Math.min(safeSel - Math.floor(windowSize / 2), rows.length - windowSize));
  const slice = rows.slice(start, start + windowSize);
  const selRow: UsageRow | undefined = rows[safeSel];
  const daily = (selRow ? snapshot?.dailyByKey[selRow.key] : undefined) ?? snapshot?.daily ?? [];
  const safeDay = Math.min(daySelected, Math.max(0, daily.length - 1));
  const daySliceStart = Math.max(0, Math.min(safeDay - 4, daily.length - 8));
  const daySlice = daily.slice(daySliceStart, daySliceStart + 8);
  const dayPoint = daily[safeDay];

  const sessions = daySessions?.rows ?? [];
  const safeSess = Math.min(sessionSelected, Math.max(0, sessions.length - 1));
  const sessWindow = 10;
  const sessStart = Math.max(0, Math.min(safeSess - Math.floor(sessWindow / 2), sessions.length - sessWindow));
  const sessSlice = sessions.slice(sessStart, sessStart + sessWindow);
  const selSess: SessionRow | undefined = sessions[safeSess];

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="cyan" paddingX={1}>
      <Box justifyContent="space-between">
        <Text bold color="cyan">
          用量统计
          {mode !== "list" && selRow ? ` / ${truncW(selRow.label, 34)}` : ""}
          {mode === "daySessions" && dayPoint ? ` / ${dayPoint.day}` : ""}
        </Text>
        <Text dimColor>{loading ? "加载中…" : snapshot ? `来源 ${snapshot.sourcePath}` : ""}</Text>
      </Box>

      <Box marginTop={1} flexDirection="column">
        <Box><Text dimColor>数据源  </Text><Tab items={sources.map(s => ({ key: s.id, label: s.label }))} value={source} /></Box>
        <Box><Text dimColor>范围    </Text><Tab items={[{key:"7d" as const,label:"1 7天"},{key:"30d" as const,label:"2 30天"},{key:"all" as const,label:"3 全部"}]} value={range} />
          <Text dimColor>  维度 </Text><Tab items={[{key:"model" as const,label:"模型"},{key:"provider" as const,label:"Provider"}]} value={dimension} />
        </Box>
      </Box>

      {loading && !snapshot ? <Box marginTop={1}><Text dimColor>{range === "all" ? "加载中…（全部范围数据量大，可能较慢，可切到 7天/30天）" : "加载中…（首次聚合可能需要几秒）"}</Text></Box> : null}
      {loading && snapshot ? <Box marginTop={1}><Text dimColor>{range === "all" ? "正在刷新全部范围…（可切换范围取消）" : "正在刷新…"}</Text></Box> : null}
      {snapshot?.error ? <Box marginTop={1}><Text color="yellow">! {snapshot.error}</Text></Box> : null}

      {snapshot && !snapshot.error && mode === "list" ? (
        <Box marginTop={1} flexDirection="column">
          <Box>
            <Text>{padEndW("Tokens", 9)}</Text><Text bold>{fmtTokens(totalTokensOf(snapshot.totals))}</Text>
            <Text dimColor>{`  (in ${fmtTokens(snapshot.totals.input)} / out ${fmtTokens(snapshot.totals.output)} / reasoning ${fmtTokens(snapshot.totals.reasoning)})`}</Text>
          </Box>
          <Box>
            <Text>{padEndW("缓存", 9)}</Text><Text bold color="green">{fmtPct(snapshot.cacheHitRate)}</Text>
            <Text dimColor>{`  命中率  (read ${fmtTokens(snapshot.totals.cacheRead)} / write ${fmtTokens(snapshot.totals.cacheWrite)} / input ${fmtTokens(snapshot.totals.input)})`}</Text>
          </Box>
          <Box>
            <Text>{padEndW("消息/会话", 9)}</Text><Text bold>{snapshot.totals.messages}</Text>
            <Text dimColor>{` / ${snapshot.totals.sessions}    `}</Text><Text>活跃天 </Text><Text bold>{snapshot.activeDays}</Text>
            <Text dimColor>{"    费用 "}</Text><Text bold color={snapshot.totals.cost > 0 ? "green" : "gray"}>{snapshot.totals.cost > 0 ? fmtCost(snapshot.totals.cost) : "未记录/0"}</Text>
          </Box>
          {rows.length > 0 ? (
            <Box marginTop={1} flexDirection="column">
              <Text dimColor>{padEndW(" ", 2)}{padEndW(dimension === "provider" ? "Provider" : "模型", 34)}{padStartW("消息", 8)}{padStartW("Tokens", 12)}{padStartW("缓存命中", 10)}{padStartW("费用", 10)}</Text>
              {slice.map((r, i) => {
                const idx = start + i; const active = idx === safeSel;
                const name = truncW(r.label, 34);
                const hit = (r.cacheRead + r.input) > 0 ? r.cacheRead / (r.cacheRead + r.input) : null;
                return (
                  <Box key={r.key}>
                    <Text color={active ? "cyan" : "gray"}>{active ? "› " : "  "}</Text>
                    <Text color={active ? "cyan" : undefined} bold={active}>{padEndW(name, 34)}</Text>
                    <Text dimColor={!active}>{padStartW(String(r.messages), 8)}</Text>
                    <Text color={active ? "cyan" : undefined}>{padStartW(fmtTokens(totalTokensOf(r)), 12)}</Text>
                    <Text dimColor={!active}>{padStartW(fmtPct(hit), 10)}</Text>
                    <Text dimColor={!active}>{padStartW(r.cost > 0 ? fmtCost(r.cost) : "-", 10)}</Text>
                  </Box>
                );
              })}
              <Box marginTop={1}><Text dimColor>{`选中 ${safeSel + 1}/${rows.length}   Enter 查看详情`}</Text></Box>
            </Box>
          ) : <Box marginTop={1}><Text dimColor>该时间范围内没有记录</Text></Box>}
          {selRow ? (
            <Box marginTop={1} flexDirection="column" borderStyle="single" borderColor="gray" paddingX={1}>
              <Text bold>{`明细: ${selRow.label}`}</Text>
              <Text dimColor>{`input ${fmtTokens(selRow.input)}   output ${fmtTokens(selRow.output)}   reasoning ${fmtTokens(selRow.reasoning)}   cacheRead ${fmtTokens(selRow.cacheRead)}   cacheWrite ${fmtTokens(selRow.cacheWrite)}   费用 ${selRow.cost > 0 ? fmtCost(selRow.cost) : "未记录/0"}`}</Text>
            </Box>
          ) : null}
        </Box>
      ) : null}

      {snapshot && !snapshot.error && mode === "detail" && selRow ? (
        <Box marginTop={1} flexDirection="column">
          <Box>
            <Text>{padEndW("Tokens", 9)}</Text><Text bold>{fmtTokens(totalTokensOf(selRow))}</Text>
            <Text dimColor>{`  (in ${fmtTokens(selRow.input)} / out ${fmtTokens(selRow.output)} / reasoning ${fmtTokens(selRow.reasoning)})`}</Text>
          </Box>
          <Box>
            <Text>{padEndW("缓存", 9)}</Text><Text bold color="green">{fmtPct((selRow.cacheRead + selRow.input) > 0 ? selRow.cacheRead / (selRow.cacheRead + selRow.input) : null)}</Text>
            <Text dimColor>{`  (read ${fmtTokens(selRow.cacheRead)} / write ${fmtTokens(selRow.cacheWrite)} / input ${fmtTokens(selRow.input)})`}</Text>
          </Box>
          <Box>
            <Text>{padEndW("消息/会话", 9)}</Text><Text bold>{selRow.messages}</Text><Text dimColor>{` / ${selRow.sessions}    `}</Text>
            <Text dimColor>费用 </Text><Text bold color={selRow.cost > 0 ? "green" : "gray"}>{selRow.cost > 0 ? fmtCost(selRow.cost) : "未记录/0"}</Text>
          </Box>
          <Box marginTop={1} flexDirection="column">
            <BarChart points={daily} selectedDay={daily[safeDay]?.day} />
          </Box>
          <Box marginTop={1} flexDirection="column">
            <Text dimColor>{padEndW(" ",2)}{padEndW("日期",12)}{padStartW("Tokens",12)}{padStartW("Input",10)}{padStartW("Output",10)}{padStartW("CacheRead",12)}{padStartW("消息",8)}</Text>
            {daySlice.map((d, i) => {
              const idx = daySliceStart + i;
              const active = idx === safeDay;
              return (
                <Box key={d.day}>
                  <Text color={active ? "cyan" : "gray"}>{active ? "› " : "  "}</Text>
                  <Text color={active ? "cyan" : undefined} bold={active}>{padEndW(d.day, 12)}</Text>
                  <Text color={active ? "cyan" : undefined}>{padStartW(fmtTokens(d.totalTokens), 12)}</Text>
                  <Text dimColor={!active}>{padStartW(fmtTokens(d.input), 10)}</Text>
                  <Text dimColor={!active}>{padStartW(fmtTokens(d.output), 10)}</Text>
                  <Text dimColor={!active}>{padStartW(fmtTokens(d.cacheRead), 12)}</Text>
                  <Text dimColor={!active}>{padStartW(String(d.messages), 8)}</Text>
                </Box>
              );
            })}
            <Box marginTop={1}><Text dimColor>{`日期 ${safeDay + 1}/${daily.length || 0}   j/k 选择日期   Enter 查看 session   ←/→ 切换模型`}</Text></Box>
          </Box>
        </Box>
      ) : null}

      {snapshot && !snapshot.error && mode === "daySessions" && selRow ? (
        <Box marginTop={1} flexDirection="column">
          <Box>
            <Text>{padEndW("日期", 9)}</Text><Text bold>{dayPoint?.day ?? "-"}</Text>
            <Text dimColor>{dayPoint ? `  Tokens ${fmtTokens(dayPoint.totalTokens)}  消息 ${dayPoint.messages}` : ""}</Text>
          </Box>
          {daySessionsLoading && !daySessions ? <Box marginTop={1}><Text dimColor>加载 session 统计中…</Text></Box> : null}
          {daySessionsLoading && daySessions ? <Box marginTop={1}><Text dimColor>正在刷新 session 统计…</Text></Box> : null}
          {daySessions?.error ? <Box marginTop={1}><Text color="yellow">! {daySessions.error}</Text></Box> : null}
          {!daySessionsLoading && daySessions && !daySessions.error && sessions.length === 0 ? <Box marginTop={1}><Text dimColor>该天没有 session 记录</Text></Box> : null}
          {sessions.length > 0 ? (
            <Box marginTop={1} flexDirection="column">
              <Text dimColor>{padEndW(" ",2)}{padEndW("Session / 标题", 42)}{padStartW("消息", 7)}{padStartW("Tokens", 11)}{padStartW("缓存命中", 10)}{padStartW("费用", 9)}</Text>
              {sessSlice.map((r, i) => {
                const idx = sessStart + i; const active = idx === safeSess;
                const title = truncW(r.title || "(无标题)", 26);
                const label = `${shortId(r.sessionId)}  ${title}`;
                const hit = (r.cacheRead + r.input) > 0 ? r.cacheRead / (r.cacheRead + r.input) : null;
                return (
                  <Box key={`${r.sessionId}-${idx}`}>
                    <Text color={active ? "cyan" : "gray"}>{active ? "› " : "  "}</Text>
                    <Text color={active ? "cyan" : undefined} bold={active}>{padEndW(truncW(label, 42), 42)}</Text>
                    <Text dimColor={!active}>{padStartW(String(r.messages), 7)}</Text>
                    <Text color={active ? "cyan" : undefined}>{padStartW(fmtTokens(r.totalTokens), 11)}</Text>
                    <Text dimColor={!active}>{padStartW(fmtPct(hit), 10)}</Text>
                    <Text dimColor={!active}>{padStartW(r.cost > 0 ? fmtCost(r.cost) : "-", 9)}</Text>
                  </Box>
                );
              })}
              <Box marginTop={1}><Text dimColor>{`Session ${safeSess + 1}/${sessions.length}   j/k 选择`}</Text></Box>
            </Box>
          ) : null}
          {selSess ? (
            <Box marginTop={1} flexDirection="column" borderStyle="single" borderColor="gray" paddingX={1}>
              <Text bold>{`Session: ${selSess.title}`}</Text>
              <Text dimColor>{`id ${selSess.sessionId}`}</Text>
              <Text dimColor>{`input ${fmtTokens(selSess.input)}   output ${fmtTokens(selSess.output)}   reasoning ${fmtTokens(selSess.reasoning)}   cacheRead ${fmtTokens(selSess.cacheRead)}   cacheWrite ${fmtTokens(selSess.cacheWrite)}   费用 ${selSess.cost > 0 ? fmtCost(selSess.cost) : "未记录/0"}`}</Text>
            </Box>
          ) : null}
        </Box>
      ) : null}
    </Box>
  );
}
