---
id: 261231-3h8mfg
type: feat
title: 状态栏 Magpie 额度详情卡片视觉改版（对齐账号页用量区风格）
status: done
branch: feat/261231-3h8mfg-magpie-badge-detail-restyle
created: 2026-12-31
updated: 2026-12-31
---

## 背景

输入框下方状态栏 Magpie 账号胶囊点击后弹出的「额度详情」卡片（见 261229-uz1caq）当前是宿主上下文 popover 风格：标题行 + 状态行 + 4px 细进度条 + 8px 色块明细行 + 底部纯文字元信息。用户发来截图反馈卡片不够好看，希望「类似我们账号页面的风格」。

服务商详情弹窗的账号页用量区（`src/client/MagpieDetailUsage.tsx` + `cuckoo.css` 的 `.cuckoo-quota-*` / `.cuckoo-detail-ring-*`）已有一套成熟的视觉语言：圆角渐变用量条、56px 大圆环 + 环心百分比、大号读数 + 次要上限、带时钟图标的重置时间、细进度条、底部套餐 pill。本次把状态栏的详情卡片对齐到这套语言，同时保留浮层场景（300–340px 宽、可滚动、带箭头、浅/深色跟随宿主）的全部约束。

## 目标

1. 重新设计「额度详情」卡片，使其明显更像账号页的用量区：
   - 外壳：圆角 20px 渐变卡片（顶部轻染宿主 business 蓝，向下过渡到卡片底色）+ 细边 + 浮起阴影，保留指向胶囊的箭头。
   - 标题行：品牌色小图标 + 「额度详情」+ 右侧主窗口汇总 pill（「已用 xx%」/ 读取失败）。
   - 账号行：状态点 + 账号名 + provider 次要文字 + 右侧状态胶囊（正常/休息中/额度读取失败）。
   - 主窗口 hero：56px 大圆环（环心百分比，无比例时显示减号）+ 窗口名（含「· 已用 / · 已用完」）+ 大号读数（数值加粗 + 「/ 上限」次要）+ 时钟图标重置时间。
   - 其余窗口：每项「名称 + 右上百分比」/「读数 + 重置时间」/ 底部 6px 圆角进度条，各项之间细分隔线；无比例窗口不画进度条、不显示百分比。
   - 底部元信息：套餐/余额/有效期改为小 chips，上方细分隔线；套餐用品牌色轻染。
2. 保留全部信息与行为：标题「额度详情」、主窗口汇总、账号状态行、所有窗口明细（短名、数值、百分比、重置时间）、底部元信息、0 窗口/读取失败/休息中状态、`role=dialog`、`aria-label`、进度条 `role=progressbar`、点击外部/Escape 关闭并还焦点、箭头定位、portal 到 body、`POPOVER_MIN_SPACE`/`placementOf` 逻辑；胶囊本身布局/轮播/悬停黑色 tooltip 不变。
3. 颜色/圆角/间距在 body portal 下真实可用，浅色和深色都正常，不出现「变量未定义 → 透明/黑色」；不依赖 Astryx 组件或 cuckoo 主题 token。
4. 不针对任何插件/provider/窗口名写特判；不改 `lib/` 既有语义，不引入新依赖。
5. 更新无头验收、单元测试与文档；`client/client.js` 重建并一起提交。

## 方案

### 为什么不用 Astryx `--color-*` token

卡片通过 `createPortal` 挂在 `document.body` 下，不在 `.cuckoo-root` / `[data-astryx-theme="cuckoo"]` 内。实测（无头 Chrome 探测）：

- 在 `ui-headless.mjs` 的 mock 页面（不包 Astryx `Theme`）里，`getComputedStyle(card).getPropertyValue('--color-background-surface')` 只取到 `astryx.css` 的 `light-dark(#FFFFFF, #1F1F22)` 默认值，不是 cuckoo 主题值（`#F1F4F7`/`#111112`）；`--color-background-blue` 等 cuckoo 主题色在卡片上未定义。
- 真实 DSH 里 `Theme` 作为根 Theme 会把 `data-astryx-theme` 同步到 `<html>`，但 `Theme` 是否挂载取决于管理页是否打开过；状态栏胶囊与卡片不能假设管理页已渲染，否则首屏/未打开管理页时颜色会退化。而且 `cuckoo.css` 里账号页的 `--color-*` 规则都限定在 `.cuckoo-root` 下，对 body 下的卡片无效。
- 宿主 `--dsw-alias-*` 定义在 `body` 与 `body[data-ds-dark-theme]` 上（已从宿主 asar 核对浅/深值），`--dsw-radius-*`、`--dsw-elevation-*` 定义在 `:root`/`body`，body 下 portal 一定能取到；深色由宿主设置 `body[data-ds-dark-theme]` + `html { color-scheme }` 驱动。

因此卡片全部样式改用宿主 `--dsw-alias-*` / `--dsw-radius-*` / `--dsw-elevation-*` + `color-mix()` 表达，写在 `cuckoo.css` 的非 `.cuckoo-root` 限定规则里（与 `.cuckoo-account-pill` 同层，类名 `.cuckoo-badge-*`），每个变量都带兜底值。这样真实宿主与 mock 页面都能拿到颜色；未打开管理页时也不依赖 Astryx 主题是否注入。

### 视觉与账号页的对应关系

| 账号页（`MagpieDetailUsage.tsx` / `.cuckoo-quota-*`） | 状态栏卡片（`.cuckoo-badge-*`） |
| --- | --- |
| `.cuckoo-quota-strip` 圆角渐变条 | `.cuckoo-badge-hero` 圆角 14px 渐变条（105deg，business 蓝轻染 → 底色） |
| `Ring large` 56px、strokeWidth 2.7、环心百分比 | `ringEl`：56px SVG、strokeWidth 2.7、`pathLength=100` 弧长、环心 `<text>` 百分比；无比例显示减号 |
| `UsageItem main`：环 + 窗口名（supporting）+ `Reading` 大号读数 + `ResetTime` | `.cuckoo-badge-hero`：环 + 窗口名 + `.cuckoo-badge-reading-main` + 时钟图标重置时间 |
| `UsageItem` 非 main：名称 + 右上百分比 + 读数/重置 + `ProgressBar` | `.cuckoo-badge-part`：名称 + 右上百分比 + 读数/重置 + 6px 圆角进度条 |
| `.cuckoo-detail-plan` 套餐 pill | `.cuckoo-badge-chip-plan` 套餐 pill + 余额/有效期中性 chip |
| 账号状态色（teal/橙/红）与告警色 | `data-tone` 分档（见下），圆环/进度条/百分比/汇总 pill 共用一套信号色 |

浮层适配：卡片宽 `POPOVER_WIDTH` 从 300 调到 320（`min(320px, 100vw - 24px)`）；hero 横排（环 56px + 右侧信息），其余窗口纵向排列；所有行 `min-width: 0` + 省略/换行，避免 320px 下横向溢出；内容多时卡片内纵向滚动（`maxHeight` 由 `placementOf` 给出）；箭头 12px 旋转 45°，上方时贴卡片底边（底色与卡片底部纯色一致），下方时用卡片顶部渐变的起始色。

### 颜色 token 与对比度

信号色（圆环、进度条、百分比、汇总 pill、错误文案）：

- `ok`：`color-mix(in srgb, var(--dsw-alias-state-business-primary) 78%, var(--dsw-alias-label-primary))`，与账号页默认强调色（`--color-text-accent` 蓝）同源；进度条填充从信号色渐变到 `chart-messages` 蓝（对应账号页进度条从 accent 到 border-blue 的渐变）。
- `warn`：`color-mix(in srgb, var(--dsw-alias-state-warn-label) 62%, var(--dsw-alias-label-primary))`。
- `full`：`color-mix(in srgb, var(--dsw-alias-state-error-primary) 70%, var(--dsw-alias-label-primary))`。

用 `color-mix` 把纯色信号与主文字色混合，保证在浅色（白卡）与深色（#2c2c2e 卡）下都达到 ≥ 4.5:1；浅/深具体值核对（脚本计算）：

- 浅色：ok `#3660b8` on 卡片 `#fff` 5.96、on 渐变条 `#f4f7fe` 5.56；warn `#8f5a21` 5.75 / 5.36；full `#aa1214` 7.48 / 6.98；次要文字 `#61666b` on 卡片 5.80 / on 渐变条 5.41。
- 深色：ok `#96bcfe` on `#2c2c2e` 8.36 / on 渐变条 `#2f3541` 6.40；warn `#e8b279` 8.48 / 6.49；full `#f48a8a` 6.77 / 5.19；次要文字 `#cfd3d6` 10.67 / 8.17。
- 状态胶囊：正常绿字 `#196f3b` on `#e4f8ec` 5.61（深色 `#89dea9` on `#2b3e34` 7.11）；休息中 `#8f5a21` on 14% 橙底 5.16（深色 `#e8b279` 5.67）；失败 `#bb1313` on `#fde3e3` 5.37（深色 `#f47d7d` on `#443233` 4.62）。

底色只用同色 9–16% 轻染 + 宿主 `--dsw-alias-bg-layer-2` / `--dsw-alias-bg-base` 混合，浅色白卡、深色深卡由宿主 token 自动切换。所有颜色成对走宿主 token，不写 hex 主题色（仅变量缺失时兜底）。

### tone 规则

在 `lib/magpie/badge-quota.js` 新增纯函数 `usageToneOf(ratio)`：`ratio < 0` 或非数 → `ok`；`>= 100` → `full`（已用完）；`>= 90` → `warn`（接近上限，与账号页 `USAGE_WARN_PCT = 90` 同口径）；其余 `ok`。阈值只在 badge-quota 维护一份，卡片/圆环/进度条/汇总共用；`data-tone="ok|warn|full"` 同时作为样式钩子与验收断言锚点。主窗口 tone 决定整卡 `data-tone` 与汇总 pill；读取失败时整卡按 `full` 红色处理；其余窗口各自按比例分档。颜色不是唯一信号：百分比数字、状态文字、窗口名始终可见。

### 改动文件

- `src/client/MagpieAccountBadge.tsx`：popover 结构重写为 `cuckoo-badge-*` 类名 + 纯展示小部件（`splitReading`/`ringEl`/`readingEl`/`resetEl`/`barEl`）；`POPOVER_WIDTH` 300→320；接入 `usageToneOf`；胶囊、轮播、tooltip、定位/关闭逻辑不动。
- `src/client/cuckoo.css`：新增非 `.cuckoo-root` 限定的 `.cuckoo-badge-*` 规则（卡片、标题、账号行、hero、读数、part、进度条、chips、错误/空态、箭头、tone 变量）；不改既有 `.cuckoo-account-pill` 与 `.cuckoo-root` 规则。
- `lib/magpie/badge-quota.js`：新增 `usageToneOf`（不改 `badgeSlidesOf` 等既有语义）。
- `scripts/test-magpie-compat.mjs`：新增 `usageToneOf` 分档与 `badgeSlidesOf` 配合用例。
- `scripts/acceptance/ui-headless.mjs`：mock 补齐宿主 `--dsw-radius-*`/`--dsw-elevation-*` 与深色 `body[data-ds-dark-theme]` token；卡片宽度断言 300→320 并检查横向滚动；新增 5 条断言（hero 大圆环与 full 分档、其余窗口进度条与分档、chips/渐变/圆角/阴影/进度条高度、深色 token 跟随、92% 窗口 warn 分档）。
- `client/client.js`：重建。
- 需求档案与本索引行；`261229-uz1caq-magpie-badge-popover.md` 末尾补后续调整说明。

### 被否方案

- **卡片内包一层 Astryx `<Theme theme={cuckooTheme}>` 或给卡片根加 `data-astryx-theme="cuckoo"`**：badge 是 `host-react` 树，Astryx `Theme` 是 `react19` 组件，混用需要跨 React 实例渲染；且管理页未打开时 cuckoo 主题 CSS 虽在 `#cuckoo-astryx` 里，但依赖主题作用域和 `color-scheme` 配合，风险高、收益仅是复用几个 token；直接用宿主变量更稳。
- **继续用 Astryx `--color-*`**：实测在 body portal 下取到的是 astryx 默认值而非 cuckoo 主题值，且未打开管理页/主题未挂载时不可靠。
- **给卡片加新的 `--cuckoo-*` local token**：`cuckooTheme.ts` 的 local token 同样限定在 `[data-astryx-theme="cuckoo"]`，body 下取不到；且改主题需重跑 `astryx theme build`，与本轮「只改卡片」范围不符。
- **用纯色硬编码浅/深两套 hex**：违背「颜色走主题 token」约定，且宿主换肤/高对比度时不同步。
- **沿用 8px 色块明细行**：用户明确希望像账号页用量区，账号页没有色块，改用进度条 + 大圆环 + 读数层级。

## 验收标准

- [x] 点击胶囊打开 `role=dialog` 卡片（portal 到 body、`aria-expanded=true`），标题含「额度详情」，底部含「套餐：免费版」等元信息；卡片宽 320px、无横向溢出、不超出视口。
- [x] 标题行：品牌色图标 + 「额度详情」+ 主窗口汇总 pill（100% 时 `data-tone=full` 显示「已用 100%」）。
- [x] 账号行：状态点 + 账号名 + provider + 状态胶囊；正常/休息中/读取失败分别 `data-state=ok/resting/error`，文字始终可见（颜色不是唯一信号）。
- [x] 主窗口 hero：56px 大圆环（`role=progressbar`、`aria-valuenow=100`、环心文本「100%」）+ 窗口名「积分 · 已用完」+ 大号读数 `100 / 100` + 时钟图标重置时间；无比例窗口（余额型）圆环显示减号、`role=img`。
- [x] 其余窗口每项有 `role=progressbar` 进度条（6px 圆角），`data-tone` 按比例分档：100%→full、44%/29%→ok；92% 主窗口 hero/汇总 pill/圆环为 warn，其余 40% 窗口为 ok。
- [x] 底部元信息为 3 个 chips（套餐 pill + 余额 + 有效期），套餐用品牌色轻染；0 窗口显示「没有可展示的额度窗口」；读取失败显示错误原文。
- [x] 浅色：卡片渐变背景、20px 圆角、浮起阴影、hero 渐变条、圆环/文字颜色均为有效计算值（非透明/黑色）；深色：`body[data-ds-dark-theme]` 下 `--dsw-alias-bg-layer-2=#2c2c2e`，卡片渐变、圆环、标题、套餐 pill 颜色跟随变深且对比度达标。
- [x] 箭头贴在卡片边缘指向胶囊；窄视口 520×420 下卡片完整落在视口内、内部纵向滚动、无横向溢出。
- [x] Escape 关闭并把焦点还给胶囊、点外部关闭、再次点击胶囊关闭；15s 刷新不关闭卡片、不重置轮播；胶囊/轮播/黑色 tooltip 行为与改版前一致。
- [x] `node --test --test-timeout=30000 scripts/test-magpie-*.mjs` 全过（164/164，含新增 `usageToneOf` 用例）。
- [x] `node scripts/acceptance/build-react-browser.mjs && node scripts/acceptance/ui-magpie-view.mjs` 全过（71/71）。
- [x] `node scripts/acceptance/ui-headless.mjs` 全过（14/14：原有 9 条 + 新增 5 条）。
- [x] `npm run build:client` 成功并提交 `client/client.js`；未修改 `MagpieView.tsx`/`magpieDetailGuard.ts`/`ui-magpie-view.mjs`/`lib/magpie/market.js`；未引入新依赖。
- [x] 截图目视检查（浅色、深色、warn、休息中、读取失败、空窗口、余额型、窄视口）见 `tmp/n19-shots/`（临时目录，未入库）。
- [ ] 实时 DSH 桌面窗口里的最终真实验收（真实账号/插件数据、宿主真实状态栏、深色主题切换）由 lead 合并前后完成。

发布：0.0.21
