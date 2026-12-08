# llm-quota

查看 AI 编程工具订阅额度的终端小工具：一个界面里切换 provider，直接看 **5 小时** 和 **周** 限额，附带重置倒计时；也支持查看本地 OpenCode / mcode / dsh / Codex 的 token 用量统计。

灵感来自 [openusage](https://github.com/janekbaraniewski/openusage)、`mmx quota show` 和 `oc-stats`。

```
 llm-quota                                                          刚刚

  1 ● MiniMax   2 ● OpenCode Go   3 ● DeepSeek   4 ○ Z.AI GLM   5 ○ Kimi Code   6 ○ Codex

 ╭──────────────────────────────────────────────────────────────────────╮
 │ MiniMax                                          minimax-cn · 刚刚    │
 │                                                                      │
 │ 5 小时   ██░░░░░░░░░░░░░░░░░░░░░░  已用   8%  剩  92%  重置 4 小时 33 分
 │ 本周     ████████████░░░░░░░░░░░░  已用  67%  剩  33%  重置 3 天 2 小时
 ╰──────────────────────────────────────────────────────────────────────╯

 ←/→ 切换   r 刷新   1-6 直达   q 退出   自动刷新 60s
```

启动时会本地检测各 provider 凭据（同 `--init`，不发网络请求），把有凭据的 provider 排在前面，减少切换次数；顺序在会话内固定。

## 快速开始

```bash
git clone https://github.com/RiverWind1024/llm-quota.git
cd llm-quota
./install.sh
```

脚本会安装依赖、全局安装并扫描本机凭据。完成后在任意目录运行 `llm-quota`。

不想用脚本，就手动执行：

```bash
npm install
npm run dev -- --init
```

`--init` 会自动完成全局安装并检测各 provider 的凭据。首次配置 Key：

```bash
llm-quota auth minimax sk-...
```

## 支持情况

| # | Provider | 类型 | 5 小时 | 周 | 月 | 凭据来源 | 验证状态 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | MiniMax | 窗口 | ✅ | ✅ | — | `MINIMAX_*_API_KEY`、`~/.mmx/config.json`、opencode 凭据 | ✅ 已验证 |
| 2 | Z.AI GLM | 窗口 | ✅ | ✅ | — | `ZAI_API_KEY` | ⏳ 未验证 |
| 3 | Kimi Code | 窗口 | ✅ | ✅ | ✅ | `~/.kimi-code/credentials` | ⏳ 未验证 |
| 4 | Codex | 窗口 | ✅ | ✅ | — | `~/.codex/auth.json` | ✅ 已验证 |
| 5 | OpenCode Go | 窗口 | ✅ | ✅ | ✅ | `OPENCODE_API_KEY`、`opencode.db` | ✅ 已验证 |
| 6 | DeepSeek | 余额 | — | — | — | `DEEPSEEK_API_KEY`、opencode 凭据 | ✅ 已验证 |

窗口型 provider 展示 5 小时 / 周 / 月配额；余额型 provider（DeepSeek）展示账户余额，没有窗口概念。

“✅ 已验证”表示用真实账号跑通了请求和解析；“⏳ 未验证”表示已按接口实现，但还没有真实账号验证，实际响应有出入时可能需要微调。

月度窗口只有 provider 返回时才显示，后续再扩展。

## 安装

需要 Node.js 20+（推荐 22+）。统计功能与 OpenCode 凭据读取使用 `node:sqlite`，建议 Node 22+；低版本可能无法读取部分 SQLite 数据，Node 低于 20 时命令会直接提示升级。

### 全局安装（推荐）

首次在项目目录执行：

```bash
cd ~/Project/llm-quota
npm install
npm run dev -- --init
```

`--init` 会做两件事：全局安装（`npm install -g`）和扫描本机各 provider 的凭据。完成后在任意目录都能直接使用 `llm-quota`。

已经安装后，想重新扫描凭据或更新全局链接：

```bash
llm-quota --init
```

`prepare` 脚本会在安装时自动编译 `dist/`，不需要手动 build。

### 不安装

```bash
npm run dev -- minimax        # 开发模式
# 或
node bin/llm-quota.mjs        # 使用已编译产物
```

程序里的凭据和配置都走绝对路径（`~/.mmx`、`~/.codex`、OpenCode 的 `$XDG_DATA_HOME` / `$XDG_CONFIG_HOME` 等），所以在哪个目录运行结果都一样。

## 使用

```bash
llm-quota                    # 交互界面
llm-quota minimax            # 直接打开 MiniMax
llm-quota minimax --once     # 打印一次文本
llm-quota --init             # 全局安装 + 扫描各 provider 凭据
llm-quota --json             # 输出所有 provider 的 JSON
llm-quota stats --once       # 本地用量统计（默认 OpenCode/7d/model）
llm-quota stats --source mcode --range 30d --json
llm-quota stats --source dsh --range all --once
llm-quota stats --source codex --range 30d --once
llm-quota stats --day 2026-12-08 --key opencode-go/glm-5.3 --json
llm-quota auth minimax sk-...  # 保存 API Key
```

快捷键：

| 按键 | 作用 |
| --- | --- |
| `←` / `→`（或 `h` / `l`、`Tab`） | 切换 provider |
| `1`-`5` | 直达对应 provider |
| `r` | 立即刷新当前 provider |
| `s` | 进入/退出用量统计视图 |
| `q` / `Esc` / `Ctrl-C` | 退出 |

切换 provider 时有 30 秒缓存；当前 provider 每 60 秒自动刷新。

## 用量统计

按 `s` 进入独立的用量统计视图（再按 `s` / `Esc` 返回配额页）。

- 数据源：`OpenCode`（`~/.local/share/opencode/opencode.db`）、`mcode`（`~/.minimax/v2/sqlite/runtime-state.sqlite`）、`dsh`（`~/.dsh/sessions/**/*.session.v4.jsonl.zstd`）、`Codex`（`$CODEX_HOME` / `~/.codex`，best-effort）
- 统计项：Total Tokens / Input / Output / Reasoning / CacheRead / CacheWrite / 缓存命中率 / 消息数 / 会话数 / 活跃天 / 费用（按本地记录）
- 维度：模型 / Provider（`d` 切换）
- 范围：7 天 / 30 天 / 全部（`1/2/3`）
- 详情：列表页 `Enter` 进入模型/Provider 详情，详情页可再按 `Enter` 进入某天的 session 统计（含 session 标题）

统计视图快捷键：

| 按键 | 作用 |
| --- | --- |
| `Tab` / `←` / `→` | 切换数据源（OpenCode / mcode / dsh / Codex） |
| `1` / `2` / `3` | 切换 7 天 / 30 天 / 全部 |
| `d` | 切换维度（模型 / Provider） |
| `j` / `k`（或 `↑` / `↓`） | 选择行 / 选择日期 / 选择 session |
| `Enter` | 进入详情 / 进入某天 session |
| `Esc` | 返回上一层 / 返回配额页 |
| `r` | 刷新当前统计 |

> 说明：OpenCode 的 `opencode.db` 里同时存在 v1（`message`）和 v2（`session_message`）两套表。当前统计在检测到 v2 表时**只读取 v2**（避免与 v1 重复统计）；v2 覆盖到最新数据。`全部` 范围在大库上会较慢，查询在后台 worker 执行，UI 不会阻塞，可切换范围取消。
>
> dsh：读取 `~/.dsh/sessions/**/*.session.v4.jsonl.zstd`（通过 `zstdcat`），统计 `assistant/message.data.usage`；无 reasoning/cacheWrite/cost 字段时按 0 处理。
>
> Codex：best-effort。优先扫描 `$CODEX_HOME`/`~/.codex` 下 `sessions/**/*.jsonl` 与 `archived_sessions/**/*.jsonl` 的 `token_count` 事件；若没有可解析 jsonl，则回退到 `state_*.sqlite` 的 `threads.tokens_used` 总量（无拆分）。Codex 的 `input_tokens` 含 `cached_input_tokens`、`reasoning_output_tokens` 为 `output_tokens` 子集，统计时会归一化为不重复计数的桶。

## 保存 API Key

用 `auth` 子命令把 key 存到 `~/.config/llm-quota/.env`（权限 0600），启动时自动加载：

```bash
llm-quota auth minimax sk-...                # 国际区
llm-quota auth minimax sk-... --region cn    # 中国区
llm-quota auth zai sk-...
llm-quota auth opencode sk-...
llm-quota auth deepseek sk-...

llm-quota auth list                          # 查看已保存的 key（打码）
llm-quota auth remove minimax                # 删除
```

真实环境变量优先级高于这个文件。Kimi / Codex 使用 OAuth，请执行各自的登录命令。

## 环境变量

| 变量 | 说明 |
| --- | --- |
| `MINIMAX_CN_API_KEY` / `MINIMAX_API_KEY` | MiniMax 中国区 / 国际区 key |
| `ZAI_API_KEY` | Z.AI key；中国区加 `ZAI_REGION=cn` |
| `ZAI_BASE_URL` | 覆盖 Z.AI 接口域名 |
| `OPENCODE_API_KEY` | OpenCode Go key |
| `KIMI_CREDENTIALS_PATH` | 指定 Kimi 凭据文件 |
| `KIMI_BASE_URL` | 覆盖 Kimi 接口域名 |
| `CODEX_HOME` | Codex 配置目录 |
| `CODEX_CHATGPT_BASE_URL` | 覆盖 Codex 接口域名 |

各接口的请求、响应和字段映射固定在 [`docs/providers.md`](docs/providers.md)。

### 配置 MiniMax

除了 `llm-quota auth minimax <key>`，也可以直接设置环境变量：

```bash
# 中国区（platform.minimaxi.com）
export MINIMAX_CN_API_KEY="sk-..."

# 国际区（platform.minimax.io）
export MINIMAX_API_KEY="sk-..."
```

也可以先登录 mmx CLI，程序会自动读取 `~/.mmx/config.json`：

```bash
mmx auth login
```

注意：只有 M Plan 订阅 key 才能查到 5 小时/周配额；两个区的 key 不通用。

## 开发

```bash
npm run dev       # tsx 直接跑源码
npm run build     # tsc 编译到 dist/
npm run typecheck # 只做类型检查
npm run test      # 类型检查 + 单元测试
npm run start     # 运行编译产物
```

结构：

```
src/
  cli.tsx                 参数解析、交互/一次性两种入口
  app.tsx                 Ink 界面
  lib/
    credentials.ts        本地凭据读取
    http.ts               fetch 封装
    parse.ts              时间/数字字段解析
    time.ts               倒计时格式化
    ui.ts                 进度条、颜色
  providers/
    types.ts              统一快照模型
    registry.ts           provider 列表
    minimax.ts / zai.ts / kimi.ts / codex.ts / opencode.ts / deepseek.ts
test/
  core.test.mjs           解析、格式化、颜色阈值等单元测试
```

## 扩展 provider

新增一个 provider 只需要“新建一个文件 + 注册”，不用改界面。完整步骤和模板见 [`docs/adding-provider.md`](docs/adding-provider.md)。

简版：

1. 在 `docs/providers.md` 固定接口（端点、认证、响应字段）。
2. 新建 `src/providers/<id>.ts`，实现 `ProviderDef`。
3. 在 `src/providers/registry.ts` 的 `providers` 数组里加入。
4. `npm run dev -- <id> --once` 验证。

## 说明

- 只读取凭据，不写回、不打印 key。
- 除 MiniMax 和 OpenCode Go 外的额度接口来自各 CLI 的内部实现，厂商调整后可能需要更新解析逻辑。
- 本项目只做额度展示，不做 token / 费用统计。

## License

MIT
