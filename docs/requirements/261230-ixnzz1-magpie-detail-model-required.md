---
id: 261230-ixnzz1
type: feat
title: 服务商详情未选择模型时阻止关闭并提示切到模型页签
status: done
branch: feat/261230-ixnzz1-magpie-detail-model-required
created: 2026-12-30
updated: 2026-12-31
---

> **后续调整（2026-12-31）**：用户要求改为可关闭但提醒，见 `docs/requirements/261231-njdbzx-magpie-detail-model-warn-close.md`。本文档保留为历史记录，下方「阻止关闭 / 弹出提示框」相关验收项已被 261231-njdbzx 取代（改为关闭后页面顶部提醒，不再拦截关闭）。

## 背景

用户新需求（原话）：「是我忘记 选模型了 如果 在详情 页面 没选模型  那么 就弹出提示框 提示应该选择一个模型 然后  切换到模型标签页 如果不选 不然他关闭」。

- 现状：在「已安装插件」打开服务商详情弹窗（`src/client/MagpieView.tsx`），provider 的模型默认一个都不选中（`selectedModels: []`），用户以为已经可用，结果 DSH 的模型菜单里没有可用模型。
- 详情弹窗的关闭路径有：底部「关闭」按钮、`DialogHeader` 的关闭（X）、`purpose="form"` 下按 Escape（`Dialog onOpenChange(false)`），以及账号页的「添加账号」先关闭详情再打开登录方式选择框。这些路径此前都直接 `setProviderDetail(null)`，不检查模型选择。
- 模型勾选逻辑：模型页的 `ToggleButton` 调 `setModels(providerId, ids)`，乐观更新 `status.providers[].selectedModels` 并 `POST /cuckoo/magpie/models`，后端 `setModelSelection` 把选中 id 写进 `prefs.modelSelection` 并重建路由；详情渲染用 `prov.selectedModels`。
- 现有通用确认弹窗 `confirm` 用 `Dialog`；`@astryxdesign/core/AlertDialog` 已随 Astryx v0.7.20 提供（`role="alertdialog"`、标题/正文/确认/取消、Escape 取消、不点遮罩关闭）。

## 目标

- 服务商详情弹窗内，当前 provider 的 `selectedModels` 为空即视为「没选模型」。此时任何关闭详情的尝试都不关闭详情，而是弹出提示框提示应选择一个模型，并在确认（或关闭提示框）后切到「模型」标签页，让用户直接看到模型目录。
- 提示框的任何关闭方式（确认「去选择模型」、次要按钮「留在这里」、Escape）都不关闭详情；用户必须选到至少一个模型才能离开详情。
- 一旦 `selectedModels` 非空，所有关闭路径恢复正常，不再弹提示框。
- 只作用于详情弹窗；其它弹窗（模型设置、确认、登录、导出/导入等）和嵌套的「模型设置」子弹窗不受影响。
- 通用逻辑：只看 provider 的 `selectedModels` 与模型目录，不针对任何插件/provider/模型写特判；不新增依赖；不改模型保存、路由、用量等业务逻辑。

## 方案

### 纯逻辑：`src/client/magpieDetailGuard.ts`

- `DETAIL_GUARD_TAB = 'models'`：拦截后引导切到的页签。
- `detailSelectedModels(prov)`：只保留非空字符串；空数组 / `undefined` / 非数组 → `[]`。
- `detailModelMissing(prov)`：provider 不存在/非对象 → `false`；否则 `selectedModels.length === 0`。
- `shouldBlockDetailClose(prov)`：`detailModelMissing(prov)`，即 provider 存在且未选模型。
- `detailModelCatalog(prov)`：与详情「模型」页同一口径——优先 `prov.allModels`，为空时退回 `accounts[].models` 去重并集；不修改入参，结构异常返回 `[]`。
- `detailModelGuardCopy(prov, catalog?)`：返回提示框 `{ title, description, actionLabel, catalogEmpty }`。

**取舍**：

- **判定用 `selectedModels` 长度，不看与目录的交集**：后端 `setModelSelection` 只保存目录内 id，`status.providers[].selectedModels` 是保存后的结果；若插件刷新后目录变化导致旧 id 残留，仍以 `selectedModels` 非空为准，避免与后端「已保存」状态不一致。纯逻辑测试覆盖了「仅含失效 id」仍算已选。
- **模型目录为空（插件没有返回任何模型）时仍阻止关闭**：若此时放行，用户仍会带着一个在 DSH 模型菜单里不可用的 provider 离开，正是本次要解决的问题；因此同样阻止并切到模型页（页面显示「没有可用模型」空状态），但文案区分：标题同为「还没有选择模型」，正文改为「这个服务商目前没有可用的模型目录……请先在「模型」标签页点「重新获取模型」，或检查插件和账号状态后再选择模型。」。
- **提示框用 `AlertDialog`**：Astryx 自带 `role="alertdialog"`、标题/正文关联、遮罩、Escape 取消；`actionVariant="primary"`（不是破坏性操作），确认按钮「去选择模型」，次要按钮「留在这里」。它作为嵌套图层叠在详情 `Dialog` 之上：Escape 由 Astryx 图层栈只交给最上层，因此只关闭提示框本身；`onOpenChange(false)`（Escape/取消）与 `onAction` 都走 `goToDetailModelsTab()`，不会关闭详情。

### 前端：`src/client/MagpieView.tsx`

- 新增状态 `detailModelGuard: string | null`（只存被拦截的 provider id，渲染时按当前 `status.providers` 重新取，刷新后文案/状态不过期）。
- 统一关闭入口 `requestCloseProviderDetail()`：当前 provider 满足 `shouldBlockDetailClose` 时不关闭详情、`setDetailModelGuard(id)`；否则 `setDetailModelGuard(null)` 并 `setProviderDetail(null)`。接到底部「关闭」、`Dialog onOpenChange(false)`（Escape）、`DialogHeader onOpenChange`（X）。
- 「添加账号」按钮：未选模型时同样被守卫拦下（不关闭详情、不打开登录方式选择框，只弹提示框并切到模型页）；已选模型时保持原行为（先关详情再开选择框）。
- `goToDetailModelsTab()`：记录/清空滚动记忆（模型页置 0，切回时从顶部展示）、关闭提示框、切 `setDetailTab('models')`，并递增 `detailModelsFocusTick` 触发一次聚焦效果——等提示框卸载后把 `#cuckoo-detail-panel-models` 滚到顶部，并把焦点放到模型页工具条（`.cuckoo-detail-models-toolbar`，`role="region" aria-label="模型目录" tabIndex={-1}`）。
- 守卫 effect：提示框只针对当前打开的详情；详情关闭/切换 provider 或 provider 被移除（`status.providers` 不再含该 id）时自动收起，避免孤立提示框。
- 详情内 `catalog` 改用 `detailModelCatalog(prov)`（行为不变）；`selectedModels` 仍沿用原归一化只做页签计数与勾选态；守卫判定只看 `magpieDetailGuard.ts`。
- 其它弹窗（`modelEdit` 模型设置、`confirm`、`login`、导出/导入等）的 `onOpenChange` 不变；嵌套的「模型设置」子弹窗按 Escape 由图层栈只关闭最上层子弹窗，不触发详情守卫。
- 未使用原生 `<div>`/`<span>`，未新增写死 hex/px，未改 `cuckoo.css`，未新增依赖，未改 `lib/`。

### 验收与测试

- 新增 `scripts/test-magpie-detail-guard.mjs`（`node --test`，5 个用例）：页签常量与未选判定（空数组 / undefined / null / 非数组 / 空字符串 / 已选 / 仅含失效 id）；provider 不存在/非对象不拦截；`shouldBlockDetailClose` 与 `detailModelMissing` 一致；目录优先 `allModels`、空时退回账号 `models` 去重且不改入参；提示框文案（普通目录提示至少勾选一个模型；空目录文案区分并提示重新获取模型）。
- `scripts/acceptance/ui-magpie-view.mjs`：mock 新增 `POST /cuckoo/magpie/models`（按 provider 更新 `selectedModels` 与 `accounts[].models`，返回 `{ ok, provider, selectedModels }`）与 `POST /cuckoo/magpie/refresh`；新增 14 条断言（未选模型打开详情不弹框；点底部「关闭」被拦截并弹提示框；确认后切到模型页、模型目录可见、滚到顶部且焦点在模型目录；再次点「关闭」仍被拦截；提示框 Escape 只关提示框；详情内 Escape 被拦截；「留在这里」不关闭详情；标题栏 X 被拦截；模型页「重新获取模型」后仍为空时关闭仍被拦截；模型页勾选一个模型发出正确 POST 并更新勾选态/页签计数；选了模型后「关闭」正常关闭不再弹框；已选模型的 provider 直接关闭回归；「模型设置」子弹窗 Escape 只关子弹窗、不触发详情拦截；未选模型点「添加账号」被拦截且不打开选择框）。原 57 条全部保留，共 71/71。
- `node scripts/acceptance/ui-headless.mjs` 9/9；全量 `node --test --test-timeout=30000 scripts/test-magpie-*.mjs` 163/163 通过（原 158 + 新增 5）；`npm run build:client` 重建并提交 `client/client.js`。

## 验收标准

- [x] ~~详情弹窗内当前 provider `selectedModels` 为空时，底部「关闭」、标题栏 X、Escape 都被拦截：详情不关闭，弹出提示框（`role="alertdialog"`，文案含「还没有选择模型」「选择模型」「模型菜单」「去选择模型」）。~~（已被 261231-njdbzx 取代：改为正常关闭并关闭后提醒）
- [x] ~~提示框确认「去选择模型」、次要按钮「留在这里」、Escape 都只关闭提示框并切到「模型」页签；详情保持打开，模型目录可见、滚到顶部、焦点落在模型目录工具条。~~（已被 261231-njdbzx 取代：提醒里的「去选择模型」重新打开详情并落到模型页）
- [x] ~~仍未选模型时再次尝试关闭仍被拦截；「重新获取模型」刷新后仍为空时关闭仍被拦截；「添加账号」在未选模型时也不关闭详情、不打开登录方式选择框。~~（已被 261231-njdbzx 取代：关闭仍提醒；「添加账号」不再被拦截）
- [x] 在模型页勾选至少一个模型后，`selectedModels` 非空，所有关闭路径恢复正常，不再弹提示框。（仍成立，见 261231-njdbzx）
- [x] 仅作用于详情弹窗；「模型设置」嵌套子弹窗按 Escape 只关闭子弹窗；已选模型的 provider 关闭行为无回归。（仍成立，见 261231-njdbzx）
- [x] ~~模型目录为空时仍阻止关闭并切到模型页，提示框文案区分并提示重新获取模型。~~（已被 261231-njdbzx 取代：关闭后提醒文案仍区分空目录并提示重新获取模型）
- [x] 纯逻辑 `scripts/test-magpie-detail-guard.mjs` 5/5 通过；全量 `test-magpie-*.mjs` 163/163 通过。
- [x] ~~`ui-magpie-view.mjs` 71/71 通过（原 57 + 新增 14）~~（261231-njdbzx 后改为 69/69：原 57 + 新的关闭提醒 12）；`ui-headless.mjs` 9/9 通过。
- [x] `npm run build:client` 成功并提交 `client/client.js`；未新增依赖、未针对任何插件/provider 写特判。

## 遗留 / 已知限制

- 拦截以 `selectedModels` 是否为空为准：如果 `selectedModels` 里只剩已不在当前模型目录中的旧 id，详情页签会显示「已启用 0 个」但关闭不会被拦截（与后端保存结果一致）；这类残留 id 由用户在模型页重新勾选/全不选处理。
- 模型目录为空（插件未返回模型）时提示框文案引导「重新获取模型」或检查插件/账号状态，用户仍需要让插件返回模型后才能选到模型；在此之前详情不能关闭（符合「不选不让他关闭」）。（已被 261231-njdbzx 取代：现在允许关闭，只在关闭后提醒并提示重新获取模型）
- 未在实时 DSH 桌面窗口逐页目检（按约束不重启主 DSH、不写 `~/.dsh`）；视觉与交互由真实 `client/client.js` 的无头 Chrome 验收覆盖。

发布：0.0.21
