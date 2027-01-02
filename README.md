# dsh-usage-vendor-stats

[English](#english) · [中文](#中文)

---

## English

DeepSeek Harness usage statistics plugin: aggregates API usage **by vendor (subscription / official API) × KPI**, with a GitHub-style calendar heatmap and daily / monthly dashboards.

> Distinct from [`dsh-usage-stats`](https://github.com/Make0209/dsh-usage-stats) (which aggregates by workspace): this plugin uses the **vendor (provider)** as the primary dimension, auto-detecting `message.source.provider` and `message.source.model` from `assistant/message` events, and splits KPIs into tokens / cache hits / output / reasoning.

### Features

- **Vendor dimension**: auto-discovers every vendor used (e.g. `huoshan`, `hebox`, `deepseek-official`, `tokenrhythm`, `opencode`), with manual labels for **subscription / official API** and aliases (persisted to a KV unit under `$DSH_HOME/storages`).
- **KPI cards**: total tokens (input / cache hit / output / reasoning breakdown), cache hit rate, model calls, turns, sessions, vendor count, with a multi-color token composition ratio bar.
- **53-week heatmap**: GitHub-green style, intensity by daily model calls; click a vendor chip to filter; hover for per-vendor and per-token details.
- **Trend line chart**: Token / Calls dual-axis trend, per-day by default and **per-hour for "today"** (hourly aggregation).
- **Vendor model drilldown**: click a vendor row to expand its per-model consumption.
- **Daily detail**: per-day tokens / cache / output / reasoning / hit rate / turns (last 30 days).
- **Monthly summary**: all history aggregated by month.
- **Vendor KPI table**: sorted by total tokens, with hit rate, model count, type badge; click a row to drill into models.
- **Time presets**: today / 7d / 14d / 30d / 90d / all.
- **Market-price estimate (not actual credit billing)**: converts recorded tokens to a CNY list-price equivalent per model. Uncached input, cache-hit input, cache-write and output have separate rates; the vendor table, model drilldown and CSV export show peak / off-peak / flat / total cost. Unknown models are marked unpriced (`—`) instead of being guessed as free.
- **Runtime-editable price book (hot)**: a built-in market price book (DeepSeek, GLM, MiMo, Qwen benchmarks) can be overridden in the dashboard or through `POST /api/usage-vendor-stats/prices`. Changes are validated, persisted to KV, and the next snapshot recalculates all ranges immediately — no DSH restart. Adding the feature itself / changing Host source files still requires one reload.
- **CSV export**: export daily / monthly / vendor tables to CSV.
- **Health / performance cards**: average TTFT (time to first token), generation speed (`tok/s`), peak context size, request error rate, and total model / tool wall time. On DSH 0.3+ the Host folds durable events directly with the same boundaries as DSH's `sessionStats` projection, instead of calling the removed `sessionProjections.restore()` API.
- **Per-vendor / per-model `tok/s`**: the vendor KPI table and vendor management cards show generation speed for the selected time range; expand a vendor to see each model's `tok/s`; vendor CSV export includes the speed column. Speed = provider-reported output tokens ÷ decode wall time after the first token (the DSH `decodeTokens / decodeMs` definition), so it is not diluted by TTFT or tool time. Rows without a recorded first token / usage show `—`.
- Range switching, animations, light/dark theme adaptation.
- **Sortable model speed ranking**: a dedicated ranking panel rolls up each provider × model in the selected time range and shows calls, average TTFT, and generation speed. Switch between **TTFT ↑** (fastest first-token first) and **Speed ↓** (fastest `tok/s` first); rows missing the active metric sort last. TTFT needs a streamed first token, and `tok/s` additionally needs reported output tokens.

### Screenshots

![Dashboard](assets/screenshot-dashboard.png)

![Heatmap & tables](assets/screenshot-heatmap.png)

### Data source

- All data comes from DSH durable session logs: `assistant/message` events carry `usage` (token accounting) and `message.source.{provider,model}` (vendor/model provenance).
- Token accounting (consistent with DSH): `inputTokens` = uncached input, `cacheReadTokens` = cached input, `outputTokens` = output, `reasoningTokens` = reasoning, `cacheWriteTokens` = cache write.
- Cache hit rate = hits / (hits + uncached input) × 100%.
- History is backfilled automatically on activation; data survives plugin uninstall / restart.

### Market-price estimate

> This is a **counterfactual list-price estimate** from tokens DSH actually recorded. WorkBuddy / QwenWork / subscription plans may settle in credits or a plan fee; the estimate is **not** your invoice and does not convert credits.

- Formula per call: `uncachedInput × cacheMissPrice + cacheRead × cacheHitPrice + cacheWrite × cacheWritePrice + output × outputPrice`, with prices in CNY per 1M tokens. Reasoning tokens are already included in provider-reported output and are not charged twice.
- **Peak / off-peak**: only rules with a published time-of-use schedule are split. DeepSeek's official calendar (Beijing time) is peak Mon–Fri excluding Chinese statutory holidays, 09:00–12:00 and 14:00–18:00; weekends/holidays and all other hours are off-peak. Peak = 2× off-peak. Calls are assigned by the durable `assistant/message` timestamp; a call spanning a boundary is not split. GLM / MiMo / Qwen publish no peak discount for standard real-time API calls, so they go to **standard price** rather than being assigned a fake DeepSeek-style peak.
- Default rules verified **2026-12-19** (CNY / 1M tokens; see `lib/pricing.js` for machine-readable rules and sources):

| Rule | Cache hit | Cache miss | Output | Time-of-use | Source |
|---|---:|---:|---:|---|---|
| DeepSeek V4.1 Flash (CN + global aliases, `*-sg`, `deepseek-flash`) | 0.02 off / 0.04 peak | 1 off / 2 peak | 4 off / 8 peak | Beijing calendar above | [DeepSeek API 定价](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/) |
| DeepSeek V4 Pro | 0.15 / 0.30 | 4.5 / 9 | 13.5 / 27 | same | same |
| GLM-5.4, GLM-5.3 | 2 | 8 | 28 | standard | [智谱 API 定价](https://docs.bigmodel.cn/cn/guide/start/pricing) |
| GLM-5.3-Flash | 0.23 | 0.8 | 2.8 | standard | same |
| MiMo-V2.6-Pro | 0.025 | 3 | 6 | standard | [MiMo API 定价](https://mimo.mi.com/docs/zh-CN/price/pay-as-you-go) |
| MiMo-V2.6-Flash / Pro-UltraSpeed | 0.02 / 0.25 | 1 / 30 | 2 / 60 | standard | same |
| Qwen3.8-Max (`qwen3.8-max`, QwenWork `qwen3.8-max-preview`) | 1.5 (implicit) | 12 | 36 | standard | [百炼 Qwen3.8-Max](https://bailian.console.aliyun.com/#/model-market/detail/qwen3.8-max) |
| Qwen4-Max | 0.5 (implicit) | 10 | 30 | standard | [百炼 Qwen4-Max](https://bailian.console.aliyun.com/cn-beijing/model/market/detail/qwen4-max) |

- Cache-write column: GLM/MiMo publish free cache writes (`0`); Qwen3.8-Max explicit cache creation is `15`; DeepSeek/Qwen4 have no separately published write price in the fetched sources, so any reported write is conservatively charged at cache-miss price. Qwen3.8 explicit cache hits have a different price from implicit hits and are not separately distinguishable in DSH usage, so the implicit-hit rate is used.
- **QwenWork**: only `qwen3.8-max-preview` maps to a public model list price. `qwenwork/flash` and `qwenwork/pro` are plan tiers without an unambiguous public API SKU; they stay **unpriced** until you enter a manual price. Other unknown/new models behave the same.
- **Hot update**: expand **市价估算规则（运行时可改，无需重启）**, choose a model, edit its rate(s), save. The Host validates and persists overrides in KV `usage_vendor_stats_prices`; the returned snapshot is recomputed immediately from raw hourly token buckets. `POST /api/usage-vendor-stats/prices` accepts `{ priceKey, price: { timeOfUse, rates } }` or `{ priceKey, reset: true }`. Reset restores the built-in rule (or unpriced for a custom model). A normal price edit does not need a restart; a page refresh is only needed if your browser hasn't loaded the editor UI yet.
- Costs cover the same 53-week daily window as the range tables; tokens are never rewritten when prices change, only re-valued.

### Install

This is a standard DSH community plugin package (declares `dsh.bundle` manifest + web client half).

#### From GitHub (recommended)

```bash
dsh plugin --profile web add "github:kirigayakazima/dsh-usage-vendor-stats"
```

Refresh the page after install — no manual config, no restart.

#### Manual registration (local development)

1. Place this directory anywhere and create a symlink pointing to it under `$DSH_HOME/profiles/node_modules/` (use a junction on Windows):
   ```powershell
   New-Item -ItemType Junction -Path "$env:DSH_HOME\profiles\node_modules\dsh-usage-vendor-stats" -Target "<absolute path to this dir>"
   ```
2. Add a line to `$DSH_HOME/profiles/web/cordis.patch.yml`:
   ```yaml
   - insert:
       - id: usage-vendor-stats
         name: dsh-usage-vendor-stats
   ```
   The user patch layer hot-reloads: save and refresh the page.

### Usage

1. Open **Settings** (sidebar footer) and find the **API Usage Stats** page, or click the **📊 Usage Stats** entry in the sidebar footer to open the fullscreen panel.
2. Heatmap color = daily call count; click a vendor chip or table row to filter / drill down.
3. In **Vendor Management**, set each vendor's alias and type (subscription / official API).
4. Pick **Today** (or another range) to see market-cost cards and per-vendor peak / off-peak / flat / total columns. Expand **市价估算规则** to inspect sources or edit prices. Unpriced calls are called out explicitly and excluded from the estimate.

### Architecture

- **Host half** (`lib/index.js`): scans durable session logs and aggregates usage (`assistant/message.usage` + `message.source`), listens to `session/event` for live folding; serves data routes via the `webServer` service:
  - `GET /api/usage-vendor-stats` — stats snapshot (vendors / models / daily / monthly / hourly / totals)
  - `POST /api/usage-vendor-stats/vendor` — set vendor alias and type (legacy `price` field is ignored by the new estimate)
  - `POST /api/usage-vendor-stats/prices` — validate, persist and hot-apply a per-model price override or reset
- **Pricing engine** (`lib/pricing.js`): dependency-free pure functions for the built-in CNY price book, Beijing peak calendar, cost arithmetic and override validation. `lib/index.js` keeps raw hourly token buckets per day/model and values them on every snapshot.
- **Client half** (`lib/client.js`): `window.__ModuleLoader__` factory-format browser bundle, registering the **API Usage Stats** settings page (`settings.section` slot), a sidebar footer entry (`sidebar.footer.action`), and a fullscreen panel (`shell.overlay`).

### Development

- Changing installed Host / Client source files (`lib/index.js`, `lib/client.js`, `lib/pricing.js`) requires reloading/restarting DSH to load the new code. Once this version is running, **price changes are data, not code**: edits through the price API/dashboard hot-apply on the next snapshot/poll without restart. Overrides survive restarts via KV.
- The plugin has no third-party runtime dependencies: the host half uses only Cordis services, the client half only React (provided by the module table).
- `node --test` (or `npm test`) runs the dependency-free Host fold and Client helper tests in `tests/`.

### License

MIT

---

## 中文

DeepSeek Harness 用量统计插件：**按厂商（订阅 / 官方 API）× KPI** 聚合 API 使用量，带 GitHub 风格日历热力图、趋势折线图与日 / 月 / 小时统计看板。

> 区别于 [`dsh-usage-stats`](https://github.com/Make0209/dsh-usage-stats)（按工作区统计）：本插件以**厂商（provider）**为第一维度，自动识别 `assistant/message` 事件里的 `message.source.provider` 与 `message.source.model`，拆分 token / 缓存命中 / 输出 / 推理等 KPI。

### 功能

- **厂商维度**：自动发现所有使用过的厂商（如 `huoshan`、`hebox`、`deepseek-official`、`tokenrhythm`、`opencode`），可手动标记为「订阅 / 官方API」，设置别名（持久化到 `$DSH_HOME/storages` 的 KV 单元）
- **KPI 卡片**：总花费 Token（输入 / 缓存命中 / 输出 / 推理分项）、缓存命中率、模型调用次数、回合数、会话数、厂商数量，附多色 Token 构成比例条
- **53 周热力图**：GitHub 绿色风格，颜色深浅按当日模型调用次数；点击厂商筛选后仅统计该厂商；悬停查看按厂商明细与 Token 明细
- **趋势折线图**：Token / 调用双轴趋势，默认按日；选「今天」时**按小时**展示（小时级聚合）
- **厂商模型钻取**：点击厂商行展开该厂商的逐模型消耗
- **每日明细**：近 30 天逐日 Token / 缓存 / 输出 / 推理 / 命中率 / 回合
- **每月汇总**：全部历史按月聚合
- **厂商 KPI 表**：按总 Token 排序，含命中率、模型数、类型标签；点击行钻取模型
- **时间预设**：今天 / 7 天 / 14 天 / 30 天 / 90 天 / 全部
- **市价估算（不是实际积分账单）**：把已记录的 token 按模型公开 API 刊例价折算成人民币参考费用。未命中输入、缓存命中、缓存写入、输出分别计价；厂商表、模型钻取和 CSV 展示高峰 / 闲时 / 常规 / 合计。未收录或未定价的模型明确显示 `—` 并统计未定价调用次数，不猜成免费
- **运行时可改价目（热更新）**：内置 DeepSeek、GLM、MiMo、Qwen 的公开价基准，可在看板里改价或调用 `POST /api/usage-vendor-stats/prices`。Host 校验后持久化到 KV，下一次快照立即按新价重算所有区间，不用重启；首次加载本功能 / 修改 Host 源文件仍需重启一次
- **CSV 导出**：每日 / 每月 / 厂商表格均可导出 CSV
- **健康度/性能卡片**：平均首字延迟（TTFT）、生成速度（`tok/s`）、峰值 Context、请求错误率、模型/工具总耗时。DSH 0.3+ 已移除 `sessionProjections.restore()`，Host 现在直接按 DSH `sessionStats` 的同一口径折叠持久化事件，不再依赖该旧接口
- **按厂商 / 按模型的 `tok/s` 显示**：厂商 KPI 表和厂商管理卡片显示当前时间范围的生成速度；展开厂商可看每个模型的 `tok/s`；厂商 CSV 导出也带速度列。速度 = 提供方上报的输出 token ÷ 首 token 之后的解码墙钟时间（即 DSH 的 `decodeTokens / decodeMs` 口径），不含 TTFT 与工具耗时；没有首 token / usage 记录的行显示 `—`
- 时间范围切换、动画、亮暗主题自适应
- **模型速度排行（可排序）**：按当前时间范围汇总每个供应商 × 模型的调用数、平均首字延迟（TTFT）与生成速度，可在 **按 TTFT ↑**（首字最快在前）和 **按速度 ↓**（`tok/s` 最高在前）之间切换；缺少当前排序指标的模型排在最后。TTFT 需要至少一次成功流式的首 token，`tok/s` 还需要提供方上报的输出 token 数

### 截图

![用量看板](assets/screenshot-dashboard.png)

![热力图与表格](assets/screenshot-heatmap.png)

### 数据说明

- 数据全部来自 DSH 持久化会话日志：`assistant/message` 事件携带 `usage`（Token 记账）与 `message.source.{provider,model}`（厂商/模型来源）
- Token 统计口径（与 DSH 一致）：`inputTokens` 为未命中输入，`cacheReadTokens` 为缓存命中输入，`outputTokens` 为输出，`reasoningTokens` 为推理，`cacheWriteTokens` 为缓存写入
- 缓存命中率 = 命中 /（命中 + 未命中输入）× 100%
- 插件激活时自动回填全部历史会话；插件卸载 / 重启后数据不丢
- 生成速度 `tok/s` 与 TTFT 由 `step/start`、`assistant/attempt`、`assistant/message`、`tool/call`、`tool/result`、`step/end` 事件本地折叠；跨 step 的失败尝试不计入，同一 step 内重试前的首 token 时间按 DSH 投影口径保留

### 市价估算口径（v0.3.0）

> 这是按 token 消耗折算的**市价参考值**，不是 WorkBuddy / 千问办公 / 订阅套餐的实际扣费，也不做「积分→人民币」换算。实际扣的是积分或套餐，插件只告诉你这些 token 若按公开 API 刊例价要多少钱。

- 单次公式：`未命中输入 × 未命中价 + 缓存命中 × 命中价 + 缓存写入 × 写入价 + 输出 × 输出价`，单价单位是人民币元 / 百万 tokens。推理内容由上游计入 `outputTokens`，不再重复收费。
- **峰谷**：只对官方公布时段价的模型拆分。DeepSeek 按北京时间，周一至周五（不含中国法定节假日）`09:00–12:00`、`14:00–18:00` 为高峰，其余时段、周末、法定节假日全天为闲时；高峰价为闲时的 2 倍。每条调用按 `assistant/message` 的落盘时间归属，不跨边界拆分单次调用。内置 2026 年法定节假日表；今天 2026-12-19 是周六，所以今天的 DeepSeek 全部是闲时。
- GLM、MiMo、Qwen 的实时标准 API 没有公布峰谷折扣，因此归「标准价」；它们的 Batch API 五折等另行优惠不适用于这里记录的实时调用。没有把其他厂商硬套 DeepSeek 的高峰时段。
- 内置价目（**2026-12-19 核对**，CNY / 百万 tokens；机读规则和来源 URL 在 `lib/pricing.js`）：

| 规则 | 缓存命中 | 未命中输入 | 输出 | 峰谷 | 来源 |
|---|---:|---:|---:|---|---|
| DeepSeek V4.1 Flash（国内/国际 WorkBuddy 别名、`*-sg`、`deepseek-flash`） | 闲 0.02 / 峰 0.04 | 闲 1 / 峰 2 | 闲 4 / 峰 8 | 上述北京时间表 | [DeepSeek 官方定价](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/) |
| DeepSeek V4 Pro | 0.15 / 0.30 | 4.5 / 9 | 13.5 / 27 | 同上 | 同上 |
| GLM-5.4、GLM-5.3 | 2 | 8 | 28 | 标准价 | [智谱官方定价](https://docs.bigmodel.cn/cn/guide/start/pricing) |
| GLM-5.3-Flash | 0.23 | 0.8 | 2.8 | 标准价 | 同上 |
| MiMo-V2.6-Pro | 0.025 | 3 | 6 | 标准价 | [MiMo 官方定价](https://mimo.mi.com/docs/zh-CN/price/pay-as-you-go) |
| MiMo-V2.6-Flash / Pro-UltraSpeed | 0.02 / 0.25 | 1 / 30 | 2 / 60 | 标准价 | 同上 |
| Qwen3.8-Max（含 `qwen3.8-max-preview`） | 1.5（隐式命中） | 12 | 36 | 标准价 | [百炼 Qwen3.8-Max](https://bailian.console.aliyun.com/#/model-market/detail/qwen3.8-max) |
| Qwen4-Max | 0.5（隐式命中） | 10 | 30 | 标准价 | [百炼 Qwen4-Max](https://bailian.console.aliyun.com/cn-beijing/model/market/detail/qwen4-max) |

- 缓存写入：GLM / MiMo 官方缓存写入为 0；Qwen3.8-Max 显式缓存创建价 15，显式命中价与隐式不同，而 DSH usage 无法区分显式/隐式命中，故统一按隐式命中 1.5 估算；DeepSeek / Qwen4 未在核对来源找到独立写入价，若上游上报了缓存写入 token，保守按未命中输入价计。
- **千问办公 QwenWork**：目前只有 `qwen3.8-max-preview` 能明确映射到百炼公开的 Qwen3.8-Max 刊例价。`qwenwork/flash`（标准）与 `qwenwork/pro`（高级）是套餐档位，没有唯一对应的公开 API SKU，**默认标为待定价**，可在看板手动填单价；其他未知模型同样不会被猜价或当成免费。本次统计窗口内今天实际日志中没有发现 Qwen/QwenWork 调用，所以不会凭空出现千问费用。
- **热更新**：展开「市价估算规则（运行时可改，无需重启）」→ 改价 / 定价 →「保存并立即生效」。Host 校验后写入 KV `usage_vendor_stats_prices`，从原始小时 token 桶重算，历史 token 不改写；成功响应直接带新快照，页面即时更新，未手动刷新时最多等 20 秒轮询。`POST /api/usage-vendor-stats/prices` 接受 `{ priceKey, price: { timeOfUse, rates } }` 或 `{ priceKey, reset: true }`。恢复默认会回到内置价（自定义模型回到未定价）。**注意：热更新的是价格数据；首次安装 v0.3.0 的新 Host/Client 代码仍需重启 DSH 一次。**
- 费用覆盖与区间表相同的近 53 周日级窗口；更早的 token 仍计入总 Token 历史，但不在区间费用估算内。

### 安装

本插件是标准的 DSH 社区插件包（声明 `dsh.bundle` manifest + web client 半）。

#### 从 GitHub 直接安装（推荐）

```bash
dsh plugin --profile web add "github:kirigayakazima/dsh-usage-vendor-stats"
```

安装后刷新页面即可，无需手动改配置、无需重启。

#### 手动注册（本地开发）

1. 把本目录放入任意位置，并在 `$DSH_HOME/profiles/node_modules/` 下创建指向本目录的符号链接（Windows 用 junction）：
   ```powershell
   New-Item -ItemType Junction -Path "$env:DSH_HOME\profiles\node_modules\dsh-usage-vendor-stats" -Target "<本目录绝对路径>"
   ```
2. 在 `$DSH_HOME/profiles/web/cordis.patch.yml` 添加一行：
   ```yaml
   - insert:
       - id: usage-vendor-stats
         name: dsh-usage-vendor-stats
   ```
   用户 patch 层会被热重载：保存后刷新页面即可。

### 使用

1. 打开 **设置**（侧边栏底部）找到「**API 用量统计**」页，或点击侧边栏底部的「**📊 用量统计**」入口打开全屏面板
2. 热力图颜色 = 当日调用次数；点击厂商 chip 或表格行可筛选 / 钻取
3. 在「厂商管理」里设置别名与类型（订阅 / 官方API）
4. 点「今天」或其他区间，查看市价估算卡片及厂商行的峰时 / 闲时 / 常规 / 市价列；展开「市价估算规则」可查看依据或改价。带 `*` 的厂商表示还有未定价调用未计入，卡片下方会列出次数

### 架构

- **Host 半**（`lib/index.js`）：扫描持久化会话日志聚合用量（`assistant/message.usage` + `message.source`），监听 `session/event` 实时折叠；通过 `webServer` 服务注册数据路由：
  - `GET /api/usage-vendor-stats` — 统计快照（厂商 / 模型 / 日 / 月 / 小时 / 汇总）
  - `POST /api/usage-vendor-stats/vendor` — 设置厂商别名、类型（旧 `price` 字段保留兼容但新估算不再使用）
  - `POST /api/usage-vendor-stats/prices` — 校验、持久化并热应用模型价目覆盖或恢复默认
- **市价引擎**（`lib/pricing.js`）：零依赖纯函数，负责内置人民币价表、北京时间峰谷日历、费用计算与覆盖校验；`lib/index.js` 按日 / 模型保存原始小时 token 桶，每次快照按当前价目重估。
- **Client 半**（`lib/client.js`）：`window.__ModuleLoader__` 工厂格式的浏览器 bundle，注册设置面板「API 用量统计」页（`settings.section` 槽位）、侧边栏底部入口（`sidebar.footer.action`）与全屏面板（`shell.overlay`）。

### 开发

- 修改已安装的 Host / Client 源文件（`lib/index.js`、`lib/client.js`、`lib/pricing.js`）需要重载/重启 DSH 才会运行新代码；本版运行后，**价格是数据不是代码**，通过看板或价格 API 修改后下一次快照/轮询即生效，无需重启，覆盖值保存在 KV 中，重启后仍在。
- 插件包无第三方运行时依赖：host 半只使用 Cordis 服务，client 半只使用 react（模块表提供）
- `node --test`（或 `npm test`）运行 `tests/` 下零依赖的 Host 折叠与 Client 辅助函数测试

### License

MIT
