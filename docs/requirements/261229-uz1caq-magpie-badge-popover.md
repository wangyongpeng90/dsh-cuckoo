---
id: 261229-uz1caq
type: feat
title: 状态栏 Magpie 账号胶囊：纯数值轮播、悬停气泡与点击额度详情卡片
status: done
branch: feat/261229-uz1caq-magpie-badge-popover
created: 2026-12-29
updated: 2026-12-30
---

## 背景

输入框下方状态栏最右侧的 Magpie 账号胶囊在上一轮（`261229-q5sjmh`）已改成多额度窗口轮播，当前形态为：`● fernlilac-nph  额外积分 412.49 / 525 · 79%   正常`（绿点 + 账号名 + 轮播的「窗口名 + 数值 + 百分比」+ 状态文字「正常」）。用户最新反馈与三张截图：

1. **「正常」文字与状态点重复**（用户原话：「那个 正常 和 前面的 带颜色的小点 是否是一个意思 ?」）。当前代码里状态点颜色与状态文字来自同一个状态：绿点 = 正常、黄点 = 休息中、灰点 = 额度读取失败，所以二者确实是同一个意思，正常状态下「正常」二字冗余。
2. **轮播只展示数值**（用户原话：「滚动 只展示 xxx / xxx xxx %」）。胶囊空间有限，窗口名（额外积分/总积分/deepseek 估算）占了大半宽度；用户希望胶囊只滚动 `412.49 / 525 · 79%` 这类数值，窗口名放到悬停/详情里。
3. **悬停效果参考图 1 红框**：宿主「上下文已用 44%」圆环悬停时出现的**黑色圆角小气泡**（深色底、浅色字、小号、带小箭头），替代现在只能靠原生 `title` 的延迟提示。
4. **点击后看详情，参考图 2 绿框**：宿主上下文圆环点击后的**白色圆角卡片**（带小箭头指向锚点、浅阴影/细边；标题行「上下文已用 44%」右侧「~440K / 1M」；下面一条细进度条；再下面带灰色/紫色/蓝色小方块的明细行）。用户希望点胶囊弹出类似卡片，内容换成我们的积分/额度窗口明细。

## 目标

1. **只展示数值**：胶囊轮播每项只显示 `xxx / xxx · xx%`（`display` 或回退的 `amount / limit` + 已用%），不再带窗口名；宽度更省且不抖动。
2. **去掉冗余的「正常」文字**：正常状态只显示绿点 + 账号名 + 数值轮播；休息中（黄点 +「休息中 · HH:mm 恢复」）、额度读取失败（灰点 +「额度读取失败」）保留文字提示，不悬停也能察觉异常。
3. **悬停黑色气泡**：悬停/键盘聚焦胶囊时，在胶囊上方（空间不足则下方）显示与宿主上下文 tooltip 同风格的深色小气泡，内容为当前轮播窗口的「短窗口名 + 数值 + 百分比」+ 重置时间/「点击查看详情」；悬停仍暂停轮播；不再用原生 `title`（避免双重提示）。
4. **点击白色详情卡片**：点击胶囊打开参考宿主上下文 popover 的白色圆角卡片，带箭头指向胶囊；结构为「标题行（额度详情 + 主窗口已用%）→ 状态行（状态点 + 账号 + provider + 状态）→ 细进度条（主窗口已用%）→ 按窗口列出的明细行（色块 + 窗口短名 + 数值 + 百分比 + 重置时间）→ 底部元信息（套餐/余额/有效期）」。
5. **关闭与无障碍**：点击卡片外部、按 Escape（并把焦点还给胶囊）、再次点击胶囊均可关闭；胶囊是 `<button>`，带 `aria-haspopup="dialog"` / `aria-expanded` / `aria-controls` / `aria-label`；浮层用 portal 挂到 `document.body`，不被宿主 `will-change: transform` / `overflow` 裁剪。
6. **兼容所有状态**：单窗口、0 窗口、休息中、额度读取失败、未知窗口名、15s 刷新窗口数变化都不出错；15s 刷新不重置轮播索引、不关闭已打开的卡片。
7. 不改后端接口/字段，不引入新依赖，不污染宿主样式；`client/client.js` 重建并一起提交。

## 方案

### 状态点与「正常」文字：是同一个意思，正常时只留点

- 二者都来自同一个状态：`resting` → 黄点 + `休息中 · HH:mm 恢复`；`usage.error` → 灰点 + `额度读取失败`；否则绿点 +「正常」。
- 正常状态去掉「正常」文字：绿点已表达「账号可用」，状态栏是次要信息区，少两个字更安静，也给数值轮播让出宽度。
- 异常状态保留文字：只靠颜色不满足无障碍（颜色不能是唯一信号），休息中/读取失败必须让用户不悬停也能看出来。休息中文字用 `--dsw-alias-state-warn-label`，读取失败用 `--dsw-alias-state-error-primary`。
- 状态语义也写进 `aria-label`（如「Magpie 账号 fernlilac-nph，正常，已用 100%，点击查看额度详情」）和详情卡片状态行，读屏/点击都能获得完整状态。

### 滚动区只显示数值

- 轮播数据由 `badgeSlidesOf(usage)`（`lib/magpie/badge-quota.js`）产出：第 0 项仍是 `pickMainWindow` 选出的主窗口，其余按 `windowRatio` 降序；每项带 `value`（`display` 或回退的 `amount / limit` + 已用%）、`valueText`、`pct`、`name`（短名）、`fullName`、`resetText`。
- 胶囊只渲染 `s.value`（如 `412.49 / 525 · 79%`）；`TICKER_MAX_WIDTH` 从 `20em` 收到 `15em`（13px 字号约 195px），实测 4 个窗口时滚动区 116.89px、胶囊 227px，全程 0 抖动。
- 轮播节奏 4s、悬停/聚焦/卡片打开时暂停、淡入 + 6px 轻位移、reduced-motion 降级为直接切换：均沿用上一轮实现。

### 悬停黑色气泡（参考图 1 红框）

- 自绘 `role="tooltip"` 气泡，样式取宿主 tooltip 变量：`--dsw-alias-tooltip-bg` / `--dsw-alias-tooltip-label` / `--dsw-radius-sm` / 12px 字 / `--dsw-elevation-prominent`，底部小菱形箭头（8px 旋转 45°）。
- 内容跟随当前轮播项：第一行「短窗口名 + 数值 + 百分比」（如 `额外积分 412.49 / 525 · 79%`），第二行「重置时间 · 点击查看详情」（无重置时间时只显示「点击查看详情」）；读取失败时显示「额度读取失败」。
- 120ms 延迟出现（掠过不闪）；键盘 `:focus-visible` 也会显示（不依赖鼠标）；卡片打开时不出气泡（避免与详情重复）；原生 `title` 已移除。
- 定位：`position: fixed` + `getBoundingClientRect` 计算，默认放胶囊上方（阈值 0，状态栏贴近窗口底部时也优先上方，空间不够再翻到下方），左右夹在视口内，箭头对准胶囊中心并随夹紧后的位置调整；`pointer-events: none` 不挡点击。

### 点击白色详情卡片（参考图 2 绿框）

- 结构：
  - 标题行：左侧「额度详情」，右侧主窗口汇总（`已用 100%`，无百分比时显示主窗口数值；读取失败显示「读取失败」）。
  - 状态行：状态点 + 账号名 + `· provider 显示名`，右侧状态文字（正常/休息中/额度读取失败）。
  - 细进度条：4px 圆角，填充为主窗口已用比例，底色 `--dsw-alias-interactive-bg-hover`，`role="progressbar"` + `aria-valuenow`；读取失败或无窗口时不渲染。
  - 明细行：每行左侧 8px 色块（`--dsw-alias-chart-system` 灰 / `--dsw-alias-chart-tools` 紫 / `--dsw-alias-chart-messages` 蓝 / `--dsw-alias-state-business-primary` 循环），中间窗口短名（`title` 给全名，超长省略），右侧数值（`--dsw-alias-label-secondary`）+ 百分比（`--dsw-alias-label-primary` 加粗，`tabular-nums`）；下一行 11px 次要文字显示「N 小时后重置」；数值和百分比都缺失时显示 `—`。
  - 底部元信息（有值才显示）：`套餐：免费版` / `余额：…` / `有效期至 YYYY-MM-DD`，上方 0.5px 分隔线。
  - 读取失败时在状态行下显示错误原文；0 窗口且无错误时显示「没有可展示的额度窗口」。
- 样式：`--dsw-alias-bg-layer-2` 卡片底、`0.5px solid --dsw-alias-border-l2`、`--dsw-radius-lg`（16px）、`--dsw-elevation-prominent`、12px 内边距、12px 字；浅色白卡、深色自动跟随宿主深色面。箭头为 10px 旋转 45° 的方块，带与卡片一致的描边，贴在卡片边缘指向胶囊。
- 定位：`position: fixed` + `getBoundingClientRect`；宽 `min(300px, 100vw - 24px)`；优先放胶囊上方（要求至少 140px 空间，否则翻到下方）；高度受所选方向可用空间限制（`maxHeight`），内容多时卡片内滚动；左右/上下夹在视口 8px 内。
- 生命周期：点击胶囊开/关；打开时监听 `document` 捕获阶段 `pointerdown`（点胶囊与卡片内部不关，其他区域关闭）与 `keydown` Escape（`stopPropagation` 避免连带关掉宿主其他层，并把焦点还给胶囊）；打开/悬停期间监听 `resize`、捕获阶段 `scroll`、`ResizeObserver`（胶囊尺寸变化）与 15s 数据刷新，实时重测锚点。`sessionId` 变化或 `found:false` 时关闭全部浮层并清空锚点。

### 定位与裁剪：为什么用 portal 到 document.body

- 宿主输入框外层 `composerSeat` 带 `will-change: transform` 且是 `position: sticky; bottom: 0` 的层；`will-change: transform` 会为 `position: fixed` 后代建立包含块，`overflow` 也可能裁剪。把气泡/卡片直接渲染在胶囊旁边不可靠。
- 因此用 `react-dom19` 的 `createPortal` 挂到 `document.body`（esbuild 已把 `react-dom` 别名到 `react-dom19`，`createPortal` 在 19.3.1 中可用；与仓库 `react-dom19` 共用同一份 React 实例）。宿主状态栏里的胶囊本身不加 `transform`/`contain`，避免影响定位。
- 气泡/卡片 `z-index: 1100`，与宿主 portalled tooltip/menu 同层。

### 被否方案

- **继续用原生 `title`**：延迟约 1s、样式不可控、与自绘气泡会双重显示，无法做到图 1 的深色气泡观感。
- **气泡/卡片用 CSS `position: absolute` 挂在胶囊内**：会被 `composerSeat` 的 `overflow`/`will-change` 裁剪或定位偏移，且无法跟随视口夹紧；已用无头 Chrome 模拟 `overflow: hidden + will-change: transform` 的容器验证 portal 方案能正常显示在容器外。
- **用宿主内部 Tooltip/Portal 组件或 `useDocumentPortal`**：那是宿主私有模块（`@deepseek-ai/dsh-client-ui-primitives/client` 等），不是本插件可依赖的稳定接口；自己用 `createPortal` 更稳。
- **锚点定位 API（CSS anchor positioning / `position-try`）**：宿主 popover 用了 `position-anchor`/`position-try-fallbacks`，但需要给胶囊设 `anchor-name` 且兼容性依赖较新 Chromium；`getBoundingClientRect` + fixed 定位更可控，也方便算箭头位置。
- **状态点也去掉、只留文字或只留点**：只留点会让色盲用户看不出异常，只留文字又丢掉了用户认可的「带颜色的小点」；保留点 + 异常时加文字是最小改动。
- **窗口名继续放在胶囊里**：用户明确要求滚动只展示数值，窗口名放悬停气泡与详情卡片。

### 文件与改动范围

- `src/client/MagpieAccountBadge.tsx`：重写为 button 胶囊 + 纯数值轮播 + 自绘 tooltip + portal 详情卡片；`shortWindowName`/`pctOf`/`valueText` 等纯逻辑移到 `badge-quota.js`。
- `lib/magpie/badge-quota.js`：新增 `badgeSlidesOf`、`shortWindowName`、`resetInText` 纯函数（`badgeQuotaOf`/`pickMainWindow`/`pctOf`/`windowRatio` 保持兼容）。
- `src/client/cuckoo.css`：`.cuckoo-account-pill` 增加 button 复位、hover/展开浅底、`focus-visible` 焦点环、reduced-motion 降级（不改 `.cuckoo-root` 内其他规则）。
- `scripts/test-magpie-compat.mjs`：新增 `badgeSlidesOf`/短名/重置时间/边界回退测试。
- `client/client.js`：重建。
- 需求档案与本索引行。

## 验收标准

- [x] 胶囊轮播只显示 `xxx / xxx · xx%`（如 `100 / 100 · 100%`、`412.49 / 525 · 79%`、`31.2M / ~50M · 62%`），不含窗口名；4 个窗口实测滚动区宽 116.89px、胶囊宽 227px，9s 内 0 抖动；仍每 4s 切换、过渡中抓到中间透明度、悬停暂停/移开恢复。
- [x] 正常状态不渲染「正常」文字（`pill.innerText` 不含「正常」），只保留绿点 + 账号名 + 数值；`aria-label` 仍含「正常」。
- [x] 休息中保留 `休息中 · HH:mm 恢复` + 黄点（`rgb(245, 158, 11)`），固定在主窗口不轮播；额度读取失败保留 `额度读取失败` + 灰点（`rgb(156, 163, 175)`），不渲染滚动区。
- [x] 悬停 120ms 后出现 `role=tooltip` 黑色气泡：`body` 下（portal）、`pointer-events: none`、`z-index: 1100`、深色底 `rgb(43, 48, 59)` / 白字 / 8px 圆角 / 12px 字、带箭头、位于胶囊上方（`tooltip.bottom < pill.top`）；内容跟随当前轮播项（「短窗口名 + 数值 + 百分比」+ 重置时间/「点击查看详情」）；原生 `title` 已移除；移开隐藏并恢复轮播。
- [x] 点击胶囊打开 `role=dialog` 白色卡片：`body` 下（portal）、浅色 `rgb(255, 255, 255)` / 16px 圆角 / 描边 / 阴影、带贴在卡片边缘的旋转 45° 箭头、位于胶囊上方（模拟 `overflow: hidden + will-change: transform` 的宿主容器下仍完整显示、未被裁剪）。
- [x] 卡片含：标题行「额度详情 + 已用 100%」、状态行（`fernlilac-nph · WorkBuddy 国际版` + 正常）、`role=progressbar`（`aria-valuenow=100`）、4 行明细（积分 / 总积分 / 额外积分 / deepseek 估算，每行数值 + 百分比 + 「N 小时后重置」）、4 个色块、底部「套餐：免费版 / 余额：1,234 credits / 有效期至 2027-01-18」。
- [x] 卡片打开时暂停轮播；15s 刷新不关闭卡片、不重置轮播；窗口数 4→2 后卡片行数更新为 2、索引不越界。
- [x] 点卡片外部关闭、按 Escape 关闭且焦点回到胶囊、再次点击胶囊关闭；`aria-expanded` 同步 true/false。
- [x] 单窗口：不轮播、无「正常」文字，仍可点开详情（1 行明细、显示套餐、不显示余额）；0 窗口：胶囊仅显示状态点 + 账号名，点开显示「没有可展示的额度窗口」与套餐；休息中/读取失败卡片显示状态与原因；边界窗口（被拒 token `100%`、预付费 `12.5 credits`、无 display `0 / 200 · 0.00%`、未知窗口名原样）显示正确。
- [x] 深色主题：tooltip 底 `rgb(58, 63, 75)`，卡片底 `rgb(38, 40, 45)`、次要文字 `rgb(207, 211, 214)`，文字清晰可读；浅色/深色截图均核对。
- [x] 窄视口 520×420：tooltip（173×46）与 popover（300×270）均完整落在视口内（popover 底部 412 ≤ 420，右侧 512 ≤ 520），不被裁剪。
- [x] `prefers-reduced-motion: reduce`：轮播项 `transform: none` / `transition: none`，仍直接切换；胶囊 hover 过渡降为 1ms。
- [x] `node --test scripts/test-magpie-*.mjs` 全部通过（80/80，含新增 badgeSlidesOf/短名/重置时间/边界用例）；`npm run build:client` 成功并重建 `client/client.js`。
- [x] 未修改 `lib/` 后端接口/字段、未改 `entry.tsx`、未引入新依赖；工作区无 tmp/ 临时文件入库。
- [ ] 实时 DSH 桌面窗口里的最终真实验收（真实账号/插件数据、宿主真实状态栏与 composer 容器、深色主题、真实上下文圆环旁的位置观感）由 lead 合并前后完成。

发布：0.0.20

后续调整：点击额度详情卡片视觉改版（对齐账号页用量区风格），见 261231-3h8mfg。
