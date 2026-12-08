import "./lib/check-node.js";
import { render } from "ink";
import { App } from "./app.js";
import { runAuth } from "./auth.js";
import { loadEnvFile } from "./config.js";
import { runInit } from "./init.js";
import { findProvider, providers } from "./providers/registry.js";
import type { ProviderSnapshot } from "./providers/types.js";
import { formatAmount, formatMoney, progressBar } from "./lib/ui.js";
import { formatUntil } from "./lib/time.js";
import { fetchDaySessions, fetchStats } from "./stats/index.js";
import type { DaySessionsResult, StatsDimension, StatsRange, StatsSnapshot, StatsSourceId } from "./stats/types.js";

const VERSION = "0.1.0";

interface Options {
  providerId?: string;
  json: boolean;
  once: boolean;
  help: boolean;
  version: boolean;
  init: boolean;
}

function parseArgs(argv: string[]): Options {
  const options: Options = { json: false, once: false, help: false, version: false, init: false };
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case "--provider":
      case "-p":
        options.providerId = argv[++i];
        break;
      case "--json":
        options.json = true;
        options.once = true;
        break;
      case "--once":
      case "--text":
        options.once = true;
        break;
      case "--init":
        options.init = true;
        break;
      case "--help":
      case "-h":
        options.help = true;
        break;
      case "--version":
      case "-v":
        options.version = true;
        break;
      default:
        if (!arg.startsWith("-")) positional.push(arg);
        break;
    }
  }

  if (!options.providerId && positional.length > 0) {
    options.providerId = positional[0];
  }
  return options;
}

function helpText(): string {
  return [
    "llm-quota — 查看 AI 编程工具订阅的 5 小时 / 周限额",
    "",
    "用法:",
    "  llm-quota                    进入交互界面",
    "  llm-quota <provider>         直接打开指定 provider",
    "  llm-quota <provider> --once  打印一次文本后退出",
    "  llm-quota --init             全局安装并扫描各 provider 凭据",
    "  llm-quota --json             以 JSON 输出所有 provider 的配额",
    "  llm-quota stats --once       打印本地用量统计（OpenCode/mcode）",
    "",
    "认证:",
    "  llm-quota auth <provider> <api-key>   保存 API Key",
    "  llm-quota auth minimax <key> --region cn",
    "  llm-quota auth list                   列出已保存的 Key",
    "  llm-quota auth remove <provider>      删除 Key",
    "",
    `provider: ${providers.map((provider) => provider.id).join(", ")}`,
    "",
    "选项:",
    "  -p, --provider <id>  指定 provider",
    "      --init           全局安装并扫描凭据",
    "      --once           非交互模式，打印文本",
    "      --json           JSON 输出（隐含 --once）",
    "  -h, --help           帮助",
    "  -v, --version        版本",
    "",
    "统计选项 (llm-quota stats):",
    "      --source <opencode|mcode|dsh|codex>  数据源（默认 opencode）",
    "      --range <7d|30d|all>               时间范围（默认 7d）",
    "      --dimension <model|provider>       维度（默认 model）",
    "      --day <YYYY-MM-DD> --key <key>     查看某天 session 明细",
    "      --json / --once                    输出后退出",
    "",
    "环境变量:",
    "  MINIMAX_API_KEY / MINIMAX_CN_API_KEY",
    "  ZAI_API_KEY（中国区加 ZAI_REGION=cn）",
    "  OPENCODE_API_KEY",
    "  KIMI_CREDENTIALS_PATH、CODEX_HOME",
  ].join("\n");
}

function textBlock(snapshot: ProviderSnapshot): string {
  const head = `${snapshot.providerName}${snapshot.account ? ` (${snapshot.account})` : ""}`;
  const lines = [head];

  for (const balance of snapshot.balances ?? []) {
    const extras: string[] = [];
    if (balance.granted != null) extras.push(`赠送 ${formatAmount(balance.currency, balance.granted)}`);
    if (balance.toppedUp != null) extras.push(`充值 ${formatAmount(balance.currency, balance.toppedUp)}`);
    lines.push(`  余额     ${formatMoney(balance)}${extras.length > 0 ? `  ${extras.join("  ")}` : ""}`);
  }

  for (const win of snapshot.windows) {
    if (win.key === "monthly" && win.usedPct == null) continue;
    if (win.usedPct == null) {
      lines.push(`  ${win.label.padEnd(6)} —  未返回该窗口`);
      continue;
    }
    const used = Math.round(win.usedPct);
    const reset = win.resetAt ? `  重置 ${formatUntil(win.resetAt)}` : "";
    lines.push(
      `  ${win.label.padEnd(6)} ${progressBar(win.usedPct, 24)}  已用 ${String(used).padStart(3)}%  剩 ${String(100 - used).padStart(3)}%${reset}`,
    );
  }
  if (snapshot.status !== "ok" && snapshot.message) {
    lines.push(`  ! ${snapshot.message}`);
  }
  return lines.join("\n");
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}
function fmtPct(n: number | null): string { return n == null ? "—" : `${(n * 100).toFixed(1)}%`; }
function fmtUsd(n: number): string { return `$${n.toFixed(2)}`; }

interface StatsOptions {
  source: StatsSourceId;
  range: StatsRange;
  dimension: StatsDimension;
  day?: string;
  key?: string;
  json: boolean;
}

function parseStatsArgs(argv: string[]): StatsOptions | "help" {
  const out: StatsOptions = { source: "opencode", range: "7d", dimension: "model", json: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") { out.json = true; continue; }
    if (arg === "--once" || arg === "--text") continue;
    if (arg === "--help" || arg === "-h") return "help";
    if (arg === "--source") { out.source = (argv[++i] ?? "") as StatsSourceId; continue; }
    if (arg === "--range") { out.range = (argv[++i] ?? "") as StatsRange; continue; }
    if (arg === "--dimension") { out.dimension = (argv[++i] ?? "") as StatsDimension; continue; }
    if (arg === "--day") { out.day = argv[++i]; continue; }
    if (arg === "--key") { out.key = argv[++i]; continue; }
  }
  return out;
}

function statsText(s: StatsSnapshot): string {
  const lines: string[] = [];
  lines.push(`${s.sourceLabel} 用量统计 (${s.range}, ${s.dimension})`);
  lines.push(`  来源      ${s.sourcePath}`);
  const t = s.totals;
  const total = t.input + t.output + t.reasoning + t.cacheRead + t.cacheWrite;
  lines.push(`  Tokens    ${fmtTokens(total)}  (in ${fmtTokens(t.input)} / out ${fmtTokens(t.output)} / reasoning ${fmtTokens(t.reasoning)})`);
  lines.push(`  缓存      命中率 ${fmtPct(s.cacheHitRate)}  (read ${fmtTokens(t.cacheRead)} / write ${fmtTokens(t.cacheWrite)} / input ${fmtTokens(t.input)})`);
  lines.push(`  消息/会话 ${t.messages} / ${t.sessions}    活跃天 ${s.activeDays}    费用 ${t.cost > 0 ? fmtUsd(t.cost) : "未记录/0"}`);
  if (s.error) lines.push(`  ! ${s.error}`);
  if (s.rows.length > 0) {
    lines.push("");
    lines.push("  Top:");
    for (const r of s.rows.slice(0, 15)) {
      const totalR = r.input + r.output + r.reasoning + r.cacheRead + r.cacheWrite;
      const hit = (r.cacheRead + r.input) > 0 ? r.cacheRead / (r.cacheRead + r.input) : null;
      lines.push(`  - ${r.label}  tokens=${fmtTokens(totalR)}  msgs=${r.messages}  cache=${fmtPct(hit)}  cost=${r.cost > 0 ? fmtUsd(r.cost) : "-"}`);
    }
  }
  return lines.join("\n");
}

function daySessionsText(r: DaySessionsResult): string {
  const lines: string[] = [];
  lines.push(`${r.sourceId} session 统计 (${r.day}, ${r.dimension}, ${r.key})`);
  if (r.error) lines.push(`  ! ${r.error}`);
  if (r.rows.length === 0 && !r.error) lines.push("  (无记录)");
  for (const s of r.rows.slice(0, 50)) {
    const hit = (s.cacheRead + s.input) > 0 ? s.cacheRead / (s.cacheRead + s.input) : null;
    lines.push(`  - ${s.sessionId.slice(0, 12)}  ${s.title}`);
    lines.push(`    tokens=${fmtTokens(s.totalTokens)} msgs=${s.messages} cache=${fmtPct(hit)} cost=${s.cost > 0 ? fmtUsd(s.cost) : "-"} in=${fmtTokens(s.input)} out=${fmtTokens(s.output)} reasoning=${fmtTokens(s.reasoning)} cacheRead=${fmtTokens(s.cacheRead)}`);
  }
  return lines.join("\n");
}

async function runStats(argv: string[]): Promise<void> {
  const parsed = parseStatsArgs(argv);
  if (parsed === "help") { console.log(helpText()); return; }
  const { source, range, dimension, day, key, json } = parsed;

  if (!["opencode", "mcode", "dsh", "codex"].includes(source)) {
    console.error(`未知 source: ${source}（可选: opencode, mcode, dsh, codex）`);
    process.exitCode = 1; return;
  }
  if (!["7d", "30d", "all"].includes(range)) {
    console.error(`未知 range: ${range}（可选: 7d, 30d, all）`);
    process.exitCode = 1; return;
  }
  if (!["model", "provider"].includes(dimension)) {
    console.error(`未知 dimension: ${dimension}（可选: model, provider）`);
    process.exitCode = 1; return;
  }
  if ((day && !key) || (!day && key)) {
    console.error("--day 和 --key 需要同时提供");
    process.exitCode = 1; return;
  }
  if (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    console.error(`--day 格式应为 YYYY-MM-DD: ${day}`);
    process.exitCode = 1; return;
  }

  if (day && key) {
    const res = await fetchDaySessions(source, dimension, key, day);
    if (json) console.log(JSON.stringify(res, null, 2));
    else console.log(daySessionsText(res));
    if (res.error) process.exitCode = 1;
    return;
  }

  const snap = await fetchStats(source, range, dimension);
  if (json) console.log(JSON.stringify(snap, null, 2));
  else console.log(statsText(snap));
  if (snap.error) process.exitCode = 1;
}

async function runOnce(options: Options): Promise<void> {
  const target = options.providerId ? findProvider(options.providerId) : undefined;
  const targets = options.providerId ? (target ? [target] : []) : providers;

  if (targets.length === 0) {
    console.error(`未知 provider: ${options.providerId}`);
    console.error(`可选值: ${providers.map((provider) => provider.id).join(", ")}`);
    process.exitCode = 1;
    return;
  }

  const snapshots = await Promise.all(targets.map((provider) => provider.fetch()));

  if (options.json) {
    const payload = options.providerId ? snapshots[0] : snapshots;
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  console.log(snapshots.map(textBlock).join("\n\n"));
}

async function runTui(initialProviderId?: string): Promise<void> {
  if (!process.stdout.isTTY) {
    await runOnce({ providerId: initialProviderId, json: false, once: true, help: false, version: false, init: false });
    return;
  }

  process.stdout.write("\x1b[?1049h\x1b[?25l");
  const instance = render(<App initialProviderId={initialProviderId} />, { patchConsole: false });
  try {
    await instance.waitUntilExit();
  } finally {
    process.stdout.write("\x1b[?25h\x1b[?1049l");
  }
}

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);

  if (rawArgs[0] === "auth") {
    await runAuth(rawArgs.slice(1));
    return;
  }

  if (rawArgs[0] === "stats") {
    await runStats(rawArgs.slice(1));
    return;
  }

  await loadEnvFile();
  const options = parseArgs(rawArgs);

  if (options.help) {
    console.log(helpText());
    return;
  }
  if (options.version) {
    console.log(VERSION);
    return;
  }
  if (options.init) {
    await runInit();
    return;
  }

  if (options.providerId && !findProvider(options.providerId)) {
    console.error(`未知 provider: ${options.providerId}`);
    console.error(`可选值: ${providers.map((provider) => provider.id).join(", ")}`);
    process.exitCode = 1;
    return;
  }

  if (options.once) {
    await runOnce(options);
    return;
  }

  await runTui(options.providerId);
}

await main();
