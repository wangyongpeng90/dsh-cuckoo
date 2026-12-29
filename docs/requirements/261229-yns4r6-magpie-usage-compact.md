---
id: 261229-yns4r6
type: feat
title: Magpie 插件详情账号额度区紧凑化
status: done
branch: feat/261229-yns4r6-magpie-usage-compact
created: 2026-12-29
updated: 2026-12-30
---

## 背景

用户反馈 Magpie 插件详情弹窗里的账号额度区太占高度：每个账号的 3 个积分窗口（积分 / 额外积分 / 总积分）各占「标题 + 用量 + 已用% + 重置时间」一行文字，下面再跟一条 8px 粗的进度条；`deepseek-v4.1-flash token（估算）` 这类长名称窗口又单独占一行；再加上独立的「有效期至 / 余额」一行，单账号额度区约 100px，含账号头整体约 150–175px。账号一多，弹窗里要滚动很久才能看到下面的模型列表。

### 现状证据（用户截图 + 基线源码）

- 用户截图 `862b567d-ea21-4ba2-8535-bd90407f4c91.png` 里 `wangyongpeng90` 账号：账号头一行、独立的有效期/余额一行、积分三列（每列两行：标题+进度条）、token 估算一行；红框标出的正是这一大块额度区域。
- 基线 `src/client/MagpieView.tsx`（`d350d27`）：`<Grid columns={3} gap={2}>` 里每个窗口一个 `VStack`（标题 `HStack` + `ProgressBar`），token 估算也塞在 3 列网格里换行；`ProgressBar` 默认 track 高度 8px，无法通过 prop 改。
- 隔离渲染基线实测（mock 同一份 WorkBuddy 4 窗口数据，Chrome headless 1400×1100）：单个账号块高度 **174.5px**（含账号头），弹窗高 596.7px。

## 目标

- 把单账号额度区从「每个窗口两行 + token 另起一行 + 独立有效期/余额行」压成「一行文字 + 一条细进度条」：3 个积分窗口共用一行 3 列，token 估算等长名称窗口独占一行；有效期/余额合并进账号头行。
- 不丢信息：窗口名、用量（`100/100`、`53.2M/~50M`）、已用百分比（100% 显示「已用完」）、重置时间、余额、有效期、套餐、签到状态、休息中/429 原因、用量读取失败提示都保留。
- 不牺牲可读性与可访问性：进度条细到 4px 但颜色/百分比文字仍清晰；已用 ≥ 90% 时百分比文字加重并转警示色、进度条转 `warning`；颜色不是唯一信号（文案已写明「已用完 / 已用 N%」）；每个窗口保留完整 `title` 悬停文本与 `ProgressBar` 的无障碍 label。
- 窄宽度不横向溢出、不截断关键信息；浅色/深色都跟随宿主 `color-scheme`。
- 只改 UI 层（`src/client/`），不动 `lib/`、不改全局 `ProgressBar` 主题（避免影响其他页面）。

## 方案

### 1. 抽纯格式化模块 `src/client/magpieUsage.ts`

把窗口名映射、重置时间、余额中文化、套餐名、用量文案、窗口视图/分组、账号头元信息从 `MagpieView.tsx` 抽成不依赖 React/Astryx 的纯模块，便于用 `node --test` 直接回归：

- `windowName` / `WINDOW_NAME_ZH` / `resetText` / `zhBalance` / `planLabel`：从原 `MagpieView.tsx` 原样迁移，文案不变。
- `windowAmountText`：优先用插件给的 `display` 并去掉斜杠两侧空格（`100 / 100` → `100/100`），没有 `display` 时按 `amount / limit unit` 兜底并做中文单位转换。
- `usageWindowView`：算出 `hasMeter`、`barValue`、`high`（`used >= 90`）、`tone`（`warning`/`accent`）、`percentText`（四舍五入后 ≥100 显示「已用完」，否则「已用 N%」）、`amountText`、`resetText`、`detailText`。
  - `hasMeter = used != null && (limit > 0 || used >= 100)`：保留原逻辑（无 limit 不画条），同时覆盖插件只给厂商拒答的窗口（WorkBuddy token 窗口用尽时 `used: 100, display: '', 无 limit`）——这种窗口现在也画满条并显示「已用完」，不再是一片空白。
  - 无 `used` 的窗口不画条、不显示百分比，只显示名称/用量/重置时间（与原逻辑一致）。
- `groupUsageWindows`：按插件返回的原始顺序分组，连续的积分/短名称窗口合成 `compact` 组（3 列网格），含 `token` / `估算` / `(est.)` 或中文标签超过 16 字的窗口单独成 `wide` 组（独占一行）。不重排窗口顺序。
- `accountUsageMeta`：把「有效期至 …」和「余额：…」合并成一段，套餐仍由账号名后面单独显示；`zhBalance` 已返回「剩余 X 积分 / 积分已用完」时不再重复拼「余额：」。

### 2. 账号详情渲染（`MagpieView.tsx` 的 `UsageWindowRow` + 账号块）

- 账号头 `HStack`（原本已 `wrap`）尾部追加 `accountUsageMeta(usage)` 的 `Text`（`type="supporting"`、`className="cuckoo-usage-meta"`，`title` 给完整文本）：空间够时靠右，窄屏随头行自然折到下一行；删掉原来独立的有效期/余额 `HStack`。
- 每个窗口渲染为 `UsageWindowRow`：
  - 根 `VStack gap={0.5} className="cuckoo-usage-cell" title={view.detailText}`（整格悬停可看「用量 · 已用% · 重置时间」完整一行）；
  - 第 1 行 `HStack gap={1} vAlign="center" wrap="wrap"`：窗口名（`weight="medium"`、`className="cuckoo-usage-name"`）+ 用量（`supporting`、等宽数字）+ 百分比（`cuckoo-usage-pct`，high 时加 `cuckoo-usage-pct-high` 与 `weight="semibold"`）+ 重置时间（`supporting`）；
  - 第 2 行：`ProgressBar`（`isLabelHidden`、`label={view.name}`、`max={100}`、`variant={view.tone}`、`className="cuckoo-usage-meter"`）。
- `compact` 组用 `<Grid columns={{ minWidth: 150, max: 3 }} gap={2}>`（与旧版固定 3 列不同，极窄时自动折成 2 列/1 列不撑破）；`wide` 组独占一行铺满宽度；组间距 `VStack gap={1.5}`。
- 保留原逻辑：`restReason(rest.error)` 行（429/402 文案不变）、`checkinNote`、加载中/无用量提示、`ua.ok=false` 的 error Banner、`usage.error` warning Banner、无 windows 不渲染窗口区。

### 3. 样式（`src/client/cuckoo.css`，全部限定在 `.cuckoo-root` 下）

- `.cuckoo-root .cuckoo-usage-meter .astryx-progress-bar-track { height: var(--spacing-1); }`：只在额度区把 8px 进度条收细到 4px（`--spacing-1`），不改全局 `ProgressBar` 主题；`astryx.css` 在 `@layer astryx-base` 中，未分层的页面 CSS 优先，实测计算高度 4px。
- `.cuckoo-usage-pct`（`secondary` + `tabular-nums`）与 `.cuckoo-usage-pct-high { color: var(--color-text-warning); }`：警示色用主题成对 token（浅色 `#836700` / 深色 `#eec448`，对各自底色 ≥ 4.5:1），未新增颜色、未写死 hex/px。
- `.cuckoo-usage-meta { margin-inline-start: auto; min-width: 0; max-width: 100%; }`、`.cuckoo-usage-name { min-width: 0; overflow-wrap: anywhere; }`、`.cuckoo-usage-cell { min-width: 0; }`。

### 4. 被否方案

- **只把进度条缩细、保留每项两行**：省下的高度有限（每项仅少 4px），标题行与进度条仍各占一行，token 估算仍另起一行，额度区依旧 ~90px，没解决核心问题。
- **把名称 / 用量 / 百分比 / 重置时间全塞进一行并强制 `maxLines={1}`**：3 列每列仅约 250px，长名称或余额较长时会被截断成省略号，不悬停就看不到重置时间或金额；因此保留 `wrap` 允许极窄时折行，同时用 `title` 提供完整一行。
- **把 token 估算也塞进 3 列网格**：`deepseek-v4.1-flash token（估算）` 名称本身 200px+，在 3 列小格子里必然截断或把整列撑宽；单独一行铺满后名称、金额、百分比、重置时间全部完整可见。
- **改全局 `ProgressBar` 主题的 `progress-bar-track` 高度**：会影响所有使用 `ProgressBar` 的页面/弹窗；只为额度区收细，用页面级 `.cuckoo-usage-meter` 覆盖即可。
- **改 `lib/magpie/usage.js` 归一化字段**：本任务只是表现层紧凑化，不新增/改名后端字段，避免影响状态栏胶囊等其它消费方。

## 验收标准

- [x] 账号额度区由「每窗口两行 + token 另起一行 + 独立有效期/余额行」改为「一行文字 + 4px 细进度条」；3 个积分窗口并排一行，token 估算独占一行。
- [x] 账号头保留名称、套餐、签到状态/按钮、移除按钮；有效期与余额合并为头行尾部一段（窄屏自然折行）；不再有独立有效期/余额行。
- [x] 窗口名、用量、已用百分比（100% 显示「已用完」）、重置时间、余额、有效期全部保留；整格 `title` 与 `ProgressBar` label 提供完整信息与无障碍名称。
- [x] 已用 ≥ 90% 或已用完：进度条 `variant="warning"`，百分比文字转警示色并 `semibold`；文案本身写明「已用完 / 已用 N%」，颜色非唯一信号。
- [x] 无 limit 但 `used=100` 的厂商拒答窗口画满条并显示「已用完」；无 `used` 窗口不画条不显示百分比；无 windows 不渲染窗口区。
- [x] 保留 429/402 休息原因、签到提示、加载中/无用量提示、`ua.ok=false` error Banner、`usage.error` warning Banner。
- [x] 浅色/深色/窄宽度（760px、620px）隔离渲染无横向溢出、无单元格内容溢出；每视图仍只有 1 个 h1。
- [x] 纯函数单测 `scripts/test-magpie-usage-compact.mjs` 覆盖窗口名/重置时间/余额/用量文案/视图/分组/元信息；既有 Magpie 测试全部通过（31 项）。
- [x] `npm run build:client` 成功，`client/client.js` 已更新并随源码提交；bundle 含新类名与文案。
- [x] 新增/修改文件无原生 `<div>/<span>`、无硬编码 hex/px（新增 CSS 仅用 token）；未改 `lib/`、未改主题源、未改全局 `ProgressBar`。
- [ ] 真实 DSH 桌面窗口逐项视觉验收（主 DSH 正在运行且 link 安装，本分支未合并、未重启主 DSH；需合并后在部署环境补看）。

## 实现记录与验证

- 隔离渲染（系统 Chrome headless + CDP，mock 同一份 WorkBuddy 4 窗口数据，`tmp/usage-review/` 仅本地验收不入库）：
  - 旧布局（`d350d27` 的 `MagpieView.tsx`）：1400px 宽下账号块 **174.5px**、弹窗 596.7px；760px 下 195px；620px 下 238.9px。
  - 新布局：1400px 宽下账号块 **109.3px**（约 −37%）、弹窗 531.5px（约 −11%）；760px 下 137px；620px 下 157px。
  - 4 个窗口各 26.1px 高（文字行 20.1px + 4px 细条 + 2px 间距）；3 列每列 254.7px；`trackHeight` 计算值 `4px`；无横向溢出（`docOverflowX=0`、单元格/网格 `scrollWidth` 未超 `clientWidth`）。
  - 浅色：高用量百分比 `rgb(131,103,0)`/600，普通 `rgb(68,85,100)`/400；深色：高用量 `rgb(238,196,72)`/600，普通 `rgb(176,181,187)`/400。
  - 620px 宽：3 列仍并排（每列 177px），「总积分」单元格的文字折成两行（46px 高），无横向溢出。
  - `ua.ok=false` 错误场景：账号块 112.6px，保留 error Banner，不渲染额度区。
- 单测：`node --test scripts/test-magpie-usage-compact.mjs` 通过；连同既有 `test-magpie-usage-normalize.mjs`、`test-magpie-quota-rotation.mjs`、`test-magpie-account-import.mjs`、`test-magpie-loader-retry.mjs` 共 31 项全部通过。
- 构建：`npm run build:client` 成功（esbuild，`client/client.js` 约 4.4mb）；`theme build` 未运行（主题源未改）。

## 残余风险

- 真实桌面 DSH 窗口内的最终视觉（字体回退、宿主 `color-scheme` 切换、实际弹窗滚动）尚未在本分支直接验收；隔离渲染使用的是同一份 `cuckoo` 主题 CSS 与 `cuckoo.css`，但宿主外层布局与真实数据仍需合并后确认。
- `accountUsageMeta` 在头行 `HStack` 里以 `margin-inline-start: auto` 靠右，窄宽度会折到下一行（620px 时账号块 157px 高），属于预期降级；如后续要求更紧凑可改为 `maxLines={1}` 截断 + `title`，但会隐藏部分余额/有效期文本，本任务未采用。
- 窗口名 `overflow-wrap: anywhere` 允许极窄列内折行，避免长名称撑破网格；正常宽度（≥ 760px）下名称均单行显示。

发布：0.0.20
