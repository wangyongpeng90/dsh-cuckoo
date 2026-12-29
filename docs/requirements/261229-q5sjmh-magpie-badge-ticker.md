---
id: 261229-q5sjmh
type: feat
title: 状态栏 Magpie 账号胶囊轮播展示多个积分窗口
status: done
branch: feat/261229-q5sjmh-magpie-badge-ticker
created: 2026-12-29
updated: 2026-12-30
---

## 背景

输入框下方状态栏最右侧的 Magpie 账号胶囊（`src/client/MagpieAccountBadge.tsx`，注册在 `conversation.composer.dock`）目前只显示一个额度窗口：`● fernlilac-nph 31.2M / ~50M · 62% 正常`。

- `quotaOf(usage)` 只从 `usage.windows` 里挑一个窗口（优先 name 含 token 的，否则 `aside`，否则第一个），其余窗口只放在原生 `title` tooltip 的多行文本里。
- 一个账号/插件通常同时有多个积分窗口：`Credits`（积分）、`Extra credits`（额外积分）、`Total credits`（总积分），以及按模型估算的 token 窗口（如 `deepseek-v4.1-flash tokens (est.)`、`kimi-k3.2-flash tokens (est.)`）。只显示一个时，用户看不到其余窗口的已用比例。
- 用户反馈：「让他变成一个 滚动的效果 因为每个插件 有好几个 积分 让这些积分 滚动展示」。

## 目标

1. 在胶囊里把当前账号 `usage.windows` 的全部窗口轮流展示（一般 3–5 个），每个窗口完整显示「窗口短名 + 数值/display + 已用%」。
2. 账号名、状态点、状态文字（`正常` / `休息中 · HH:mm 恢复` / `额度读取失败`）始终常显，不参与滚动。
3. 不打断状态栏：轮播区域宽度稳定不抖动，胶囊不超出状态栏可用宽度；鼠标悬停暂停轮播，`title` 仍可看全部窗口全名与完整数值。
4. 只有一个窗口时不滚动（静止展示）；0 个窗口时保持旧行为（只显示状态文字）；休息中、额度读取失败时停在主窗口/不显示滚动区。
5. 15s 数据刷新后索引不越界；定时器在卸载、切换 `sessionId`、暂停时清理；`prefers-reduced-motion: reduce` 时不做位移/过渡动画，但仍直接切换窗口（否则看不全）。
6. 不改 `lib/` 后端接口、不引入新依赖、不污染宿主样式；构建产物 `client/client.js` 随源码一起提交。

## 方案

### 滚动方式：定时切换 + 淡入淡出/轻位移（非 marquee）

- 每 4s 切换一个窗口（`ROTATE_MS = 4000`，处于 3–5s 区间）：够读完「窗口名 + 数值 + 百分比」，又不会让状态栏显得一直在动。
- 切换动画只作用于 `opacity` 和 `transform: translateX(±6px)`，时长 220ms（`SLIDE_MS`）；离场项向左淡出、入场项从右侧淡入，只动合成层属性。
- 鼠标悬停在胶囊上时暂停轮播（用户多半正在看 `title`），移开后继续；避免悬停期间窗口跳走。
- 未采用 marquee 连续滚动：状态栏里文字连续移动会干扰阅读，长窗口名（如 token 估算）在 marquee 下容易被截断，且无法停留看清百分比。
- 未采用 Web Animations API：内联 `transition` + 状态切换足够，且无需处理动画句柄清理。

### 布局与宽度稳定

- 滚动区 `span.cuckoo-account-ticker` 用 `display: inline-grid` + `grid-template-columns: minmax(0, 1fr)`，所有窗口叠在同一个 `grid-area: 1 / 1` 单元里：容器宽度取最宽窗口的宽度，切换时宽度不抖动。
- 滚动区 `max-width: 20em`（13px 字号约 260px），超长内容 `text-overflow: ellipsis`，完整信息保留在 `title`。
- 窗口名用 `var(--dsw-alias-label-tertiary)` 弱化，数值用胶囊默认的 `var(--dsw-alias-label-secondary)`；数值启用 `font-variant-numeric: tabular-nums`，切换时不因数字宽度跳动。
- 状态点改用宿主主题状态变量 `--dsw-alias-state-success-primary` / `--dsw-alias-state-warn-primary` / `--dsw-alias-state-idle-primary`（保留旧 hex 作为变量缺失兜底），深色模式自动跟随宿主。

### 窗口内容与顺序

- 第 0 项保持旧版 `quotaOf` 的主窗口优先级（name 含 token → `aside` → 第一个），首次渲染与旧胶囊一致；其余窗口按 `usage.windows` 原顺序跟随，不针对某个插件硬编码窗口名。
- 每项显示：`短名 + 数值/display + 已用%`。
  - 百分比：优先 `amount / limit`；缺失时回退到插件给的 `used`（本身是 0–100 百分比，覆盖 token 被拒窗口只有 `used:100`、`display:''` 的边界）。
  - 数值：优先 `display`；为空时按 `amount / limit` 回退，大数缩写为 M/k；再回退到 `balanceText` / `balance`。
  - 短名：`Credits`→`积分`、`Extra credits`→`额外积分`、`Total credits`→`总积分`、`Prepaid credits`→`预付费积分`；token 窗口保留模型首段 + `估算`（如 `deepseek 估算`、`kimi 估算`），非估算显示 `<模型> token`，无模型名显示 `token 估算`；未知窗口名原样显示。
  - `title` 仍列出全部窗口的完整窗口名 + 数值 + 百分比（最多 8 个，与旧版一致）。

### 边界与状态

- 多窗口且正常：轮播。
- 单窗口：静止显示主窗口，不启动定时器。
- 0 个窗口：不渲染滚动区，只显示账号名 + 状态文字（与旧版一致）。
- 休息中：状态文字 `休息中 · HH:mm 恢复` 常显，滚动区固定显示第 0 项（主窗口），不轮播；恢复后从主窗口继续。
- 额度读取失败（`usage.error`）：状态文字 `额度读取失败` 常显，不渲染滚动区（与旧版一致）。
- 数据刷新：15s 刷新只更新 `data`，不重置当前索引；渲染时若 `i >= windows.length` 则按 `i % count` 取模，窗口数变少不越界、尽量不跳窗。
- 会话切换：`sessionId` 变化时重置到第 0 项并取消悬停暂停。
- 定时器清理：轮播 `useEffect` 依赖 `rotating / paused / count / sessionId`，清理函数 `clearInterval`；数据轮询定时器沿用旧实现，在卸载/切换会话时清理。

### 可访问性与 reduced motion

- 非当前项设 `aria-hidden="true"`，屏幕阅读器只读当前窗口；胶囊整体 `title` 始终提供全部窗口信息。
- 组件用 `matchMedia('(prefers-reduced-motion: reduce)')` 监听系统设置（含变更事件，兼容旧 `addListener`）：开启时去掉 `transition` 与 `translateX`，仍按 4s 直接切换，保证多窗口都能被看到。

### 样式隔离

- 不向 `document.head` 注入新 `<style>`，不加全局 keyframes/标签选择器；滚动区与动画全部使用组件内联 `style`，只复用已有的 `.cuckoo-account-pill` 类做 hover 浅底与 `order:1`。
- 不修改 `src/client/cuckoo.css`、`src/client/entry.tsx` 或 `lib/`。

## 验收标准

- [x] `src/client/MagpieAccountBadge.tsx` 在胶囊内轮播 `usage.windows` 的多个窗口（约 4s 切换，淡入淡出 + 6px 轻位移），账号名/状态点/状态文字常显。
- [x] 无头 Chrome 隔离渲染验证（`tmp/ticker-harness/`，不入库）：4 个窗口（Credits / Extra credits / Total credits / deepseek tokens）按 `deepseek 估算 31.2M / ~50M · 62%` → `积分 100 / 100 · 100%` → `额外积分 108.33 / 375 · 29%` → `总积分 208.33 / 475 · 44%` 切换，实测胶囊宽 346.58px、滚动区宽 204.48px，全程 0 抖动；过渡中抓到中间透明度（动画确实生效）。
- [x] 悬停胶囊 4.7s 轮播暂停，移开后继续。
- [x] 15s 刷新窗口数从 4 变 2 后索引不越界，并继续在 2 个窗口间轮播；`sessionId` 变化重置索引。
- [x] 单窗口静止不切换；0 窗口只显示 `fernlilac-nph 正常`；休息中显示 `休息中 · HH:mm 恢复` 且固定主窗口不轮播；`usage.error` 显示 `额度读取失败` 且不渲染滚动区。
- [x] 边界窗口：被拒 token 窗口（`used:100`、空 `display`、无 amount/limit）显示 `deepseek token 100%`；`Prepaid credits` 显示 `预付费积分 12.5 credits`；无 display 的计数窗口显示 `0 / 200 · 0.00%`；未知窗口名原样显示。
- [x] `title` 含 provider · 账号、状态、套餐与全部 4 个窗口的完整名称/数值/百分比。
- [x] 浅色与深色模拟截图核对：文字、弱化窗口名、状态点与状态文字清晰；无硬编码新颜色（状态点走 `--dsw-alias-state-*` 变量）。
- [x] `prefers-reduced-motion: reduce` 下内联样式为 `transition: none` / `transform: none`，轮播仍以直接切换继续。
- [x] `npm run build:client` 成功并重建 `client/client.js`；bundle 含 `ROTATE_MS`、`cuckoo-account-ticker`、`prefers-reduced-motion` 逻辑。
- [x] `node --test scripts/test-magpie-usage-normalize.mjs scripts/test-magpie-quota-rotation.mjs scripts/test-magpie-account-import.mjs scripts/test-magpie-loader-retry.mjs` 全部通过（30/30）。
- [x] 未修改 `lib/`、`src/client/entry.tsx`、`src/client/cuckoo.css`；未引入新依赖；工作区无 tmp/ 临时文件入库。
- [ ] 实时 DSH 桌面窗口里的最终真实验收（真实账号/插件数据、宿主真实状态栏宽度与深色主题）由 lead 合并前/后完成。

发布：0.0.20
