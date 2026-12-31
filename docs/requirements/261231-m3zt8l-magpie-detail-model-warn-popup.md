---
id: 261231-m3zt8l
type: feat
title: 服务商详情未选择模型时关闭前弹窗提醒（去选择模型 / 暂不设置）
status: done
branch: feat/261231-m3zt8l-magpie-detail-model-warn-popup
created: 2026-12-31
updated: 2026-12-31
---

## 背景

用户对 #17（`261231-njdbzx`）的修改要求（原话）：「我的意思是 如果没选模型 还是要 弹窗提醒的 但是有个 展示不设置的 按钮 现在我看不选模型关闭 都不提醒了」。

- #17 的实现：服务商详情弹窗内当前 provider 的 `selectedModels` 为空时，底部「关闭」、标题栏 X、Escape 仍直接关闭详情，只在关闭后于页面顶部显示一条 warning `Banner`（标题「已关闭：<展示名> 还没有选择模型」），并带「去选择模型」按钮（重新打开详情并落到模型页）。
- 用户反馈：不选模型关闭时还是要**先弹窗提醒**，并且弹窗里要有一个「暂不设置」按钮；#17 的关闭后 Banner 提醒让用户觉得「不选模型关闭都不提醒了」。
- 本档案是对 `docs/requirements/261231-njdbzx-magpie-detail-model-warn-close.md` 的再次调整（#17 的 Banner 提醒方案已被本档案取代，原档案保留作为历史记录）；也承接 #16（`261230-ixnzz1`）「未选模型关闭前要提醒」的原始意图，但不再强制拦截到用户选模型为止。

## 目标

- 未选模型时关闭详情前先弹提醒弹窗：底部「关闭」、标题栏 X、详情内 Escape 都先弹提醒，**不立即关闭详情**。
- 提醒弹窗有两个明确按钮：
  - 主按钮「去选择模型」：关闭提醒弹窗，**详情保持打开**并切到「模型」标签页（从顶部展示、不重新请求详情）。
  - 次要按钮「暂不设置」：关闭提醒弹窗并**真正关闭详情**，页面顶部不再出现 Banner 或其它残留提醒。
- 提醒弹窗按 Escape / 点遮罩 / 关闭它本身：视为取消，只关闭提醒弹窗、**留在详情**，不误关详情。
- 已选模型（`selectedModels` 非空）时关闭直接关闭详情、不弹提醒；选了至少一个模型后再关闭也不再提醒；若仍未选就再点关闭则再次弹提醒。
- 「添加账号」保持 #17 的取舍：未选模型也允许直接关闭详情并打开登录方式选择框，不弹未选模型提醒。
- 清理 #17 的页面顶部 Banner 提醒（渲染、state/effect、纯逻辑旧文案与样式），不留下未使用代码；通用逻辑，不针对任何插件/provider 写特判；不新增依赖。

## 方案

### 提醒形式：关闭前弹窗（Astryx `Dialog` + `role="alertdialog"`）

为什么不用 `AlertDialog`：Astryx v0.7.20 的 `AlertDialog` 把次要按钮「取消」与 Escape / 遮罩都映射到同一个 `onOpenChange(false)` 回调，无法区分「暂不设置」（应关闭详情）与「Escape/点遮罩」（应留在详情）。因此改用 Astryx `Dialog` 显式渲染两个按钮，并给外层加 `role="alertdialog"` 保持警告语义；不自己写按钮/弹窗/遮罩，全部沿用 Astryx 组件与主题 token。

- 提醒弹窗作为兄弟节点渲染在详情 `Dialog` 之后（`detailModelWarn` state 控制），叠在详情之上；Astryx 的图层栈保证 Escape 只命中当前最上层弹窗，不会同时关掉详情。
- `purpose="info"`：Escape 与点击遮罩都触发 `onOpenChange(false)` → 只执行 `setDetailModelWarn(false)`（取消、留在详情）。点击遮罩不会穿透到下面的详情（详情是 `purpose="form"`，遮罩点击本就不关闭）。
- 不传 `DialogHeader` 的 `onOpenChange`：提醒弹窗不额外给标题栏 X，只有「去选择模型」「暂不设置」两个明确动作；Escape/遮罩/关闭它本身都按取消处理。
- 主按钮「去选择模型」：`goToDetailModelsTab()` 关闭提醒弹窗、记录当前页签滚动位置、`detailScrollRef.current.models = 0`、`setDetailTab(DETAIL_MODELS_TAB)` 并把模型页滚到顶部；**不关闭详情、不重新请求 `/cuckoo/magpie/usage`**。同一 provider 的 `providerDetail?.id` 未变化，不会触发页签复位 effect。
- 次要按钮「暂不设置」：`closeProviderDetailWithoutModels()` → `setDetailModelWarn(false)` + `setProviderDetail(null)`；不显示页面顶部 Banner、不留其它提醒。
- 已选模型时：`requestCloseProviderDetail()` 直接 `setProviderDetail(null)`，不弹提醒。
- 详情关闭或切换 provider（`providerDetail?.id` 变化 effect）时复位页签为「账号」并收起提醒弹窗；provider 被移除或已选到模型时由 effect 自动收起提醒弹窗，避免残留孤立弹窗。
- 「添加账号」：保持 #17 的取舍——用户未特别要求这个入口提醒，直接 `setDetailModelWarn(false)`、`setProviderDetail(null)`、`setChooser(prov)` 打开登录方式选择框，不弹未选模型提醒。
- 「刷新用量」等不关闭详情的操作不受影响；`openProviderDetail` 不再有 `tab` 参数（#17 为「关闭后重开落模型页」加的 `pendingDetailTabRef` 已删除），同 provider 刷新用量不会重置当前页签；其它弹窗（模型设置、确认、登录、导出/导入等）行为不变。

### 纯逻辑：`src/client/magpieDetailGuard.ts`

- 保留 `DETAIL_MODELS_TAB = 'models'`、`detailSelectedModels(prov)`、`detailModelCatalog(prov)`（优先 `allModels`，空时退回账号 `models` 去重并集，不改入参）、`detailModelMissing(prov)`（仅 `selectedModels` 为空时为 true；仅含失效旧 id 仍算已选，与后端保存结果一致）。
- 删除 `detailModelCloseNotice`（「已关闭：…」措辞不再使用），新增 `detailModelWarnCopy(prov, catalog?)` → `{ title: '还没有选择模型', description, actionLabel: '去选择模型', cancelLabel: '暂不设置', catalogEmpty }`；provider 不存在或已选模型时返回 `null`（不提醒）。
- 文案区分两种情形（都不带「已关闭」措辞）：
  - 有模型但没选：「这个服务商还没有启用任何模型，不会出现在 DSH 模型菜单里。请先在「模型」标签页至少勾选一个模型。」
  - 模型目录为空：「这个服务商目前没有可用的模型目录，不会出现在 DSH 模型菜单里。请先在「模型」标签页点「重新获取模型」，或检查插件和账号状态后再选择模型。」

### 前端：`src/client/MagpieView.tsx`

- 状态 `detailModelNotice: string | null` 改为 `detailModelWarn: boolean`（提醒弹窗是否打开）；删除 #17 的 `pendingDetailTabRef`、`openProviderDetail` 的 `tab` 参数、`detailModelCloseNotice` 相关逻辑与页面顶部 Banner 渲染（`isDismissable`/`dismissLabel="关闭提醒"`/「去选择模型」Banner 按钮）。
- `requestCloseProviderDetail()`：当前 provider `detailModelMissing(current)` 为 true 时 `setDetailModelWarn(true)` 并 return（不关闭详情）；否则清提醒并 `setProviderDetail(null)`。
- 新增 `goToDetailModelsTab()`、`closeProviderDetailWithoutModels()` 与提醒弹窗渲染（见上）。
- 未使用原生 `<div>`/`<span>`，未新增写死 hex/px，未改 `cuckoo.css`，未新增依赖，未改 `lib/`。

### 验收与测试

- `scripts/test-magpie-detail-guard.mjs`（5 个用例）：页签常量与未选判定；provider 不存在/非对象边界；已选/仅含失效 id 返回 `null`；目录优先 `allModels`、空时退回账号 `models` 去重且不改入参；新弹窗文案（标题不含「已关闭」、两按钮齐全、有模型未选/空目录文案区分）。
- `scripts/acceptance/ui-magpie-view.mjs`：把 #17 的 12 条 Banner 提醒断言替换为弹窗提醒断言（原 57 条保留，共 74/74）：未选模型打开详情不提醒；点底部「关闭」详情保持打开并出现 `role=alertdialog` 提醒弹窗（含「还没有选择模型」「DSH 模型菜单」「至少勾选一个模型」，无「已关闭」措辞、无 Banner）；弹窗带「去选择模型」「暂不设置」两按钮；点「去选择模型」提醒消失、详情保持打开并切到模型页（模型目录可见、滚到顶部、不重新请求详情用量）；仍未选再点关闭再次弹提醒；提醒弹窗 Escape 只关提醒、详情仍在；详情内 Escape 弹提醒、详情不关闭；提醒弹窗点遮罩只关提醒、留在详情；标题栏 X 弹提醒、详情不关闭；「重新获取模型」后仍未选点关闭只弹提醒；点「暂不设置」提醒消失、详情关闭、无残留提醒/Banner；勾选模型后点关闭直接关闭、不弹提醒；已选模型 provider 关闭不提醒（回归）；模型设置子弹窗 Escape 只关自己（含提醒弹窗打开→Escape 关提醒→再开模型设置的回归）；「添加账号」未选模型直接关详情并打开登录方式选择框、不弹提醒；恢复原状后继续原有用例。
- `node --test --test-timeout=30000 scripts/test-magpie-*.mjs` 181/181 通过；`node scripts/acceptance/build-react-browser.mjs && node scripts/acceptance/ui-magpie-view.mjs` 74/74 通过；`node scripts/acceptance/ui-headless.mjs` 14/14 通过；`npm run build:client` 重建并提交 `client/client.js`。

## 验收标准

- [x] 未选模型时点详情底部「关闭」：详情不关闭，弹出提醒弹窗，标题为「还没有选择模型」，正文含「DSH 模型菜单」，不再出现「已关闭：…」措辞或页面顶部 Banner。
- [x] 提醒弹窗有「去选择模型」（主按钮）与「暂不设置」两个按钮。
- [x] 点「去选择模型」：提醒弹窗消失、详情保持打开并切到「模型」页签（模型目录可见、从顶部展示），不重新请求详情/用量。
- [x] 点「暂不设置」：提醒弹窗消失、详情真正关闭，页面顶部不出现 Banner 或其它残留提醒。
- [x] 未选模型时标题栏 X、详情内 Escape 同样弹出提醒弹窗且不关闭详情；提醒弹窗按 Escape / 点遮罩只关闭提醒弹窗（视为取消、留在详情），不误关详情。
- [x] 在模型页勾选至少一个模型后点「关闭」：详情直接关闭、不弹提醒；已选模型的 provider 关闭不弹提醒（回归）。
- [x] 若仍未选模型再次点「关闭」：再次弹出提醒弹窗。
- [x] 模型目录为空时文案区分并提示「重新获取模型」/检查插件与账号状态；纯逻辑单测覆盖。
- [x] 「添加账号」保持未选模型时直接关闭详情并打开登录方式选择框、不弹未选模型提醒。
- [x] 「模型设置」子弹窗、确认、登录、导出/导入等其它弹窗以及「刷新用量」不受影响；提醒弹窗打开/关闭后模型设置 Escape 仍只关自己。
- [x] 清理 #17 的 Banner 渲染、`detailModelNotice`、`pendingDetailTabRef`、`detailModelCloseNotice`（及「已关闭：…」文案、`tone`/`text` 字段）等残留，无未使用 import/state/函数/CSS。
- [x] 纯逻辑 `scripts/test-magpie-detail-guard.mjs` 5/5；全量 `test-magpie-*.mjs` 181/181；`ui-magpie-view.mjs` 74/74；`ui-headless.mjs` 14/14。
- [x] `npm run build:client` 成功并提交 `client/client.js`；未新增依赖、未针对任何插件/provider 写特判。

## 遗留 / 已知限制

- 提醒弹窗不提供标题栏 X（只有「去选择模型」「暂不设置」两个按钮）；Escape、点遮罩与关闭弹窗本身都按「取消、留在详情」处理。
- 判定以 `selectedModels` 是否为空为准：若 `selectedModels` 里只剩已不在当前模型目录中的旧 id，详情页签会显示「已启用 0 个」但关闭不提醒（与后端保存结果一致）；这类残留 id 由用户在模型页重新勾选/全不选处理。
- 模型目录为空（插件未返回模型）时提醒文案引导「重新获取模型」或检查插件/账号状态；用户仍需让插件返回模型后才能选到模型，但可以通过「暂不设置」正常关闭详情。
- 未在实时 DSH 桌面窗口逐页目检（按约束不重启主 DSH、不写 `~/.dsh`）；视觉与交互由真实 `client/client.js` 的无头 Chrome 验收覆盖。

发布：0.0.21
