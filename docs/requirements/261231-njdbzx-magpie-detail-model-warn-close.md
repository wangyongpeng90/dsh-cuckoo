---
id: 261231-njdbzx
type: feat
title: 服务商详情未选择模型时允许关闭并提醒
status: done
branch: feat/261231-njdbzx-magpie-detail-model-warn-close
created: 2026-12-31
updated: 2026-12-31
---

> 后续调整（2026-12-31）：用户要求改为关闭前弹窗提醒（去选择模型 / 暂不设置），见 261231-m3zt8l；本文档的 Banner 提醒方案已被取代。

## 背景

用户对 #16（`261230-ixnzz1`）的行为调整要求（原话）：「然后之前做的 没选模型就不能关闭 改成 可以关闭 但是要提醒没选择模型」。

- #16 的实现：服务商详情弹窗内当前 provider 的 `selectedModels` 为空时，底部「关闭」、标题栏 X、Escape、「添加账号」全部被拦截；详情不关闭，弹出 `AlertDialog` 提示框，确认/取消/Escape 都只把详情切到「模型」页签，用户必须选到至少一个模型才能离开。
- 用户反馈：希望详情仍然可以关闭，只是关闭时提醒「还没选择模型」，让用户知道这个服务商目前不会出现在 DSH 模型菜单里；强制拦截关闭不符合使用直觉。
- 本档案是对 `docs/requirements/261230-ixnzz1-magpie-detail-model-required.md` 的行为调整（原档案保留作为历史记录，相关验收项已标注被本档案取代/调整）。

## 目标

- 未选模型时不再阻止关闭：详情弹窗内当前 provider 的 `selectedModels` 为空时，底部「关闭」、标题栏 X、Escape 都正常关闭详情；「添加账号」也正常关闭详情并打开登录方式选择框。
- 但关闭后要给出明确、非阻塞的提醒：告诉用户这个服务商「还没有选择模型」，不会出现在 DSH 模型菜单里，并给出下一步（去「模型」页勾选，或空目录时重新获取模型）。
- 提醒带「去选择模型」引导动作：点击后重新打开该 provider 的详情并直接停在「模型」标签页。
- 已选模型时关闭不出现未选模型提醒；提醒只在用户主动关闭详情且当前 provider 未选模型时触发；切换 provider、provider 被移除、详情内其它子弹窗（模型设置等）的关闭不触发。
- 通用逻辑：只看 provider 的 `selectedModels` 与模型目录，不针对任何插件/provider/模型写特判；不新增依赖；不改模型保存、路由、用量等业务逻辑。

## 方案

### 提醒形式：关闭后页面顶部非阻塞 Banner（不弹确认框）

选择「关闭后提醒」而非「关闭前确认框」：用户要求「可以关闭 但是要提醒」，若关闭前再弹一次确认框，用户点关闭还要再点一次才能关，不符合「可以关闭」的直觉。关闭后提醒不拦流程、不改变原有 `notice`/`error` 的展示位置，复用已安装页顶部现有的 `Banner` 区域（与 `error`、`notice` 同一处），不另起一套提示组件。

- 提醒用 Astryx `Banner`，`status="warning"`（提醒但不阻塞），`isDismissable` + `dismissLabel="关闭提醒"`（可手动收起），`endContent` 放「去选择模型」按钮（`variant="secondary" size="sm"`）。
- 提醒标题：「已关闭：<provider 展示名> 还没有选择模型」（展示名取 `displayName || name || id`，都缺省时回退「这个服务商」）。
- 正文区分两种情形（复用/改造原 `detailModelGuardCopy` 的 `catalogEmpty` 逻辑）：
  - 有模型但没选：「这个服务商还没有启用任何模型，不会出现在 DSH 模型菜单里。点「详情」→「模型」勾选至少一个模型后即可使用。」
  - 模型目录为空：「这个服务商目前没有可用的模型目录，不会出现在 DSH 模型菜单里。请重新打开「详情」→「模型」点「重新获取模型」，或检查插件和账号状态后再选择模型。」
- 提醒只存刚关闭的 provider id（`detailModelNotice: string | null`），渲染时按当前 `status.providers` 重新取并走纯逻辑 `detailModelCloseNotice`；provider 被移除或已选到模型时由 effect 自动收起。

### 纯逻辑：`src/client/magpieDetailGuard.ts`

- `DETAIL_MODELS_TAB = 'models'`：「去选择模型」落到的页签（原 `DETAIL_GUARD_TAB` 改名，避免「守卫/拦截」的误导）。
- `detailSelectedModels(prov)`：只保留非空字符串；空数组 / `undefined` / 非数组 → `[]`（沿用）。
- `detailModelMissing(prov)`：provider 不存在/非对象 → `false`；否则 `selectedModels.length === 0`（沿用）。
- `detailModelCatalog(prov)`：与详情「模型」页同一口径——优先 `prov.allModels`，为空时退回 `accounts[].models` 去重并集；不修改入参，结构异常返回 `[]`（沿用）。
- 删除 `shouldBlockDetailClose` 与 `detailModelGuardCopy`（不再阻止关闭，避免留下误导性的导出）。
- 新增 `detailModelCloseNotice(prov, catalog?)`：返回 `{ tone: 'warning', title, text, actionLabel: '去选择模型', catalogEmpty }`；provider 不存在或已选模型（含仅含失效旧 id）时返回 `null`（不提醒）。

### 前端：`src/client/MagpieView.tsx`

- 状态 `detailModelNotice: string | null`（刚关闭且未选模型的 provider id），取代 #16 的 `detailModelGuard`。
- `requestCloseProviderDetail()`：始终 `setProviderDetail(null)` 关闭详情；仅当当前 provider 满足 `detailModelCloseNotice(current)` 时 `setDetailModelNotice(providerDetail.id)`，否则清空。接到底部「关闭」、`Dialog onOpenChange(false)`（Escape）、`DialogHeader onOpenChange`（X）。
- 「添加账号」按钮：恢复原行为——`setDetailModelNotice(null)`、`setProviderDetail(null)`、`setChooser(prov)`；未选模型不再被拦截，也不触发关闭提醒。
- 「去选择模型」按钮：`setDetailModelNotice(null)` 后调用 `openProviderDetail(noticeProv.id, { tab: DETAIL_MODELS_TAB })`。`openProviderDetail` 新增可选 `tab` 参数：打开时先 `pendingDetailTabRef.current = options?.tab || null` 并 `setDetailTab(options?.tab || 'accounts')`；`providerDetail?.id` 变化的 effect 消费一次 `pendingDetailTabRef`（有值则落到该页签并清空，否则回账号页）。这样同 provider 重开（id 未变、effect 不触发）也能落到模型页，直接打开详情仍默认账号页。
- 提醒 effect：`detailModelNotice` 非空时按当前 `status.providers` 查找 provider，若不存在或 `detailModelCloseNotice` 返回 `null`（已选到模型）则收起提醒。
- 已选模型时关闭：`detailModelCloseNotice` 返回 `null`，不显示提醒，原有 `notice` 行为不变；再次未选关闭会刷新同一条提醒。
- 清理 #16 残留：删除 `AlertDialog` import 与提示框渲染、`detailModelGuard`、`detailModelGuardCopy`、`shouldBlockDetailClose`、`DETAIL_GUARD_TAB`、`goToDetailModelsTab`、`detailModelsFocusTick`、`pendingModelsFocusRef`、`detailModelsToolbarRef`、`bindDetailModelsToolbar`、模型页聚焦 effect、`detailTabRef`，以及模型页工具条上仅为聚焦加的 `ref`/`role="region"`/`aria-label="模型目录"`/`tabIndex={-1}`（`className` 与吸顶样式保留）。
- 未使用原生 `<div>`/`<span>`，未新增写死 hex/px，未改 `cuckoo.css`，未新增依赖，未改 `lib/`。

### 验收与测试

- `scripts/test-magpie-detail-guard.mjs`（5 个用例）：页签常量与未选判定；provider 不存在/非对象不提醒；已选/仅含失效 id 返回 `null`；目录优先 `allModels`、空时退回账号 `models` 去重且不改入参；提醒文案（有模型未选、空目录文案区分、展示名/id 回退、`tone`/`actionLabel`/`catalogEmpty`）。
- `scripts/acceptance/ui-magpie-view.mjs`：把 #16 的 14 条「拦截关闭」断言替换为「可以关闭 + 提醒」断言（原 57 条保留，共 69/69）：未选模型打开详情不提醒；点「关闭」详情关闭并出现 warning Banner（含「已关闭：Acme AI 还没有选择模型」「DSH 模型菜单」「勾选至少一个模型」与「去选择模型」按钮）；点「去选择模型」重新打开详情并停在「模型」页签（模型目录可见）；详情内 Escape 正常关闭并再次提醒；标题栏 X 正常关闭并提醒；「重新获取模型」后仍未选时关闭仍提醒；提醒可手动关闭；在模型页勾选一个模型发出正确 POST 并更新勾选态/页签计数；选了模型后关闭不提醒；已选模型 provider 关闭不提醒（回归）；「模型设置」子弹窗 Escape 只关子弹窗且不提醒；未选模型点「添加账号」正常关详情并打开登录方式选择框、不提醒。
- `node --test --test-timeout=30000 scripts/test-magpie-*.mjs` 163/163 通过；`node scripts/acceptance/build-react-browser.mjs && node scripts/acceptance/ui-magpie-view.mjs` 69/69；`node scripts/acceptance/ui-headless.mjs` 9/9；`npm run build:client` 重建并提交 `client/client.js`。

## 验收标准

- [x] 未选模型时详情弹窗底部「关闭」、标题栏 X、Escape 都正常关闭详情，不再拦截、不弹确认框。
- [x] 关闭后页面顶部出现提醒：标题含「已关闭：<展示名> 还没有选择模型」，正文含「DSH 模型菜单」，并带「去选择模型」按钮；提醒可手动关闭。
- [x] 提醒区分「有模型但没选」与「模型目录为空」两种正文，空目录提示「重新获取模型」。
- [x] 点提醒里的「去选择模型」重新打开该 provider 详情并直接停在「模型」页签（模型目录可见），提醒收起。
- [x] 未选模型时按 Escape / 标题栏 X 关闭也提醒；再次打开详情再关闭仍未选模型会再次提醒（同一条提醒刷新）。
- [x] 在模型页勾选至少一个模型后关闭详情不出现未选提醒；已选模型的 provider 关闭不提醒（回归）；原有 `notice` 行为不变。
- [x] 「添加账号」不再被拦截：未选模型也正常关闭详情并打开登录方式选择框，不触发关闭提醒。
- [x] 提醒只在用户主动关闭详情且当前 provider 未选模型时触发；切换 provider、provider 被移除不触发；「模型设置」子弹窗 Escape 只关闭子弹窗。
- [x] 清理 #16 的 `AlertDialog`、`detailModelGuard`、`pendingModelsFocusRef`、`detailModelsFocusTick`、`bindDetailModelsToolbar`、`detailTabRef`、`goToDetailModelsTab` 等残留，无未使用 import/state/函数/CSS。
- [x] 纯逻辑 `scripts/test-magpie-detail-guard.mjs` 5/5 通过；全量 `test-magpie-*.mjs` 163/163 通过。
- [x] `ui-magpie-view.mjs` 69/69 通过；`ui-headless.mjs` 9/9 通过。
- [x] `npm run build:client` 成功并提交 `client/client.js`；未新增依赖、未针对任何插件/provider 写特判。

## 遗留 / 已知限制

- 判定以 `selectedModels` 是否为空为准：若 `selectedModels` 里只剩已不在当前模型目录中的旧 id，详情页签会显示「已启用 0 个」但关闭不提醒（与后端保存结果一致）；这类残留 id 由用户在模型页重新勾选/全不选处理。
- 模型目录为空（插件未返回模型）时提醒文案引导「重新获取模型」或检查插件/账号状态；用户仍需让插件返回模型后才能选到模型，但详情可以正常关闭。
- 未在实时 DSH 桌面窗口逐页目检（按约束不重启主 DSH、不写 `~/.dsh`）；视觉与交互由真实 `client/client.js` 的无头 Chrome 验收覆盖。

发布：0.0.21
