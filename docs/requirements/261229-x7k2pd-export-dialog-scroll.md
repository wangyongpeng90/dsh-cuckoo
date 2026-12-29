---
id: 261229-x7k2pd
type: fix
title: 导出/导入账号弹窗内容超出时中间列表区出现纵向滚动条，并整理「全选 / 全不选」按钮
status: done
branch: fix/261229-x7k2pd-export-dialog-scroll
created: 2026-12-29
updated: 2026-12-30
---

## 背景

用户反馈两个 UI 问题：

1. 导出账号弹窗在账号较多时没有滚动条：内容被弹窗裁掉，下面账号看不到也滚不动。
2. 导出弹窗的批量选择按钮是「全选 / 清空」，用户希望是明确的「全选 / 全不选」。

无头 Chrome 实测（1280×800 视口、40 个账号、修复前）：

- `Dialog` 未传 `maxHeight`，走 Astryx 默认 `75dvh`，实际高 529px（`max-height: 528.75px`）；
- Dialog 内部 Astryx inner 容器 `overflow-y: hidden`，内容高 2025px，被直接裁掉；
- 外层 `<VStack gap={4}>` 是普通 Stack（`flex: 0 1 auto; min-height: auto`），被内容撑到 1924px；
- 内层 `.cuckoo-dialog-scroll` 虽写了 `flex: 1 1 auto; min-height: 0; overflow-y: auto`，但父级不可收缩，自身被撑到 1872px（`scrollHeight = clientHeight = 1872`），`scrollTop` 无法滚动。

根因是 **Dialog 内层到滚动区之间的 flex 高度约束链断了**：Astryx `Dialog` 的 inner 容器本身是 `display: flex; flex-direction: column; overflow: hidden`，但直接子元素没有 `flex: 1 1 auto; min-height: 0` 就不会收缩，滚动区也就没有可滚动的高度。同文件里「服务商详情」弹窗之所以能滚，是因为它用了 `maxHeight="85dvh"` + `.cuckoo-detail-panes`（`display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0`）+ pane（`flex: 1 1 auto; min-height: 0; overflow-y: auto`）。

「从文件导入账号」弹窗结构相同（外层普通 `<VStack>` + `.cuckoo-dialog-scroll`），同样存在该问题，一并修复。

## 目标

- 导出账号弹窗（及从文件导入账号弹窗）内容超出 Dialog 高度时，中间列表区出现可见的纵向滚动条，可滚到最底部看到所有账号与「导出文件含登录令牌，请妥善保管」Banner；`DialogHeader` 与底部按钮区固定，不随内容滚走。
- 导出弹窗的批量选择按钮明确为「全选」和「全不选」两个，不保留语义重复的「清空」；「全选」选中所有 provider 的全部账号，「全不选」清空选择；未选任何账号时「导出并下载」保持禁用；provider 级复选框状态与全选/全不选一致。
- 只修这两个弹窗的滚动与按钮文案，不改其它弹窗、不改业务逻辑/接口。
- 在 `scripts/acceptance/ui-magpie-view.mjs` 补充无头 Chrome 断言覆盖多账号滚动与全选/全不选行为。

## 方案

- `src/client/MagpieView.tsx`：
  - 导出账号、从文件导入账号两个 `<Dialog>` 传 `maxHeight="85dvh"`（与详情弹窗一致，给长列表更多可见高度）；
  - 给两个弹窗的外层 `<VStack gap={4}>` 加 `className="cuckoo-dialog-body"`，形成 Dialog inner → 正文列 → `.cuckoo-dialog-scroll` → 底部 actions 的可收缩 flex 链；
  - 导出弹窗底部按钮「清空」改名为「全不选」，逻辑不变（`selected: []`）；「全选」逻辑不变（`allExportKeys(prev.providers || [])`）。
- `src/client/cuckoo.css`（限定在 `.cuckoo-root` 下）：
  - 新增 `.cuckoo-dialog-body { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; overflow: hidden; }`；
  - `.cuckoo-dialog-actions` 增加 `flex: none;`，固定底部操作区；
  - `.cuckoo-dialog-scroll` 保留 `flex: 1 1 auto; min-height: 0; overflow-y: auto;` 并补 `overscroll-behavior: contain;`（与 `.cuckoo-detail-pane` 一致）。
- 不新增依赖/图标库，不写死 hex/px，颜色与间距均沿用现有主题 token / 布局类。
- 重建 `client/client.js` 并随源码一起提交。

### 被否方案

- **只给 `.cuckoo-dialog-scroll` 加 `max-height` 或改 `Dialog` 的 `overflow`**：不解决 flex 链断开，且写死高度在窄视口/小窗口下不通用；否。
- **把整个弹窗内容（含 Banner、底部按钮）都放进滚动区**：`DialogHeader` 与底部操作会随内容滚走，用户需要滚到底才能点按钮，体验差；否。
- **把导出/导入弹窗改成 `cuckoo-detail-panes` 结构**：可行但需额外页签/panes 语义，现有 `.cuckoo-dialog-scroll` 只需补外层 flex 列即可，改动更小；否。

## 验收标准

- [x] 导出弹窗（40 个账号，1280×800 视口）`.cuckoo-dialog-scroll` 计算样式 `overflow-y: auto`，`scrollHeight (1872) > clientHeight (531)`，`scrollTop` 可滚到 1341（到底）；滚到底后「导出文件含登录令牌，请妥善保管」Banner 在滚动区可视范围内。
- [x] 导出弹窗滚动时 `DialogHeader` 与底部 `.cuckoo-dialog-actions`（含「导出并下载」按钮）固定可见，弹窗高 684px（`85dvh` 上限 684.25px）。
- [x] 导出弹窗按钮为「全选」「全不选」，不再出现「清空」；点「全不选」后已选 0、provider 级复选框取消勾选、已选计数为 `已选 0 / 40 个账号`、`导出并下载` 禁用；点「全选」后恢复 41 个复选框全选（1 个 provider 级 + 40 个账号）、`已选 40 / 40 个账号`、导出按钮可用。
- [x] 从文件导入弹窗（40 条预览）`.cuckoo-dialog-scroll` 可滚动（`scrollHeight 1410 > clientHeight 531`，`scrollTop` 可到 879），滚到底可看到最后一个账号 `user39@example.test`；`DialogHeader` 与底部「确认导入」按钮固定可见。
- [x] `scripts/acceptance/ui-magpie-view.mjs` 新增 6 条断言（导出多账号滚动 + 固定头部/底部、全不选、全选、导入多账号滚动 + 固定头部/底部），共 22/22 通过；`scripts/acceptance/ui-headless.mjs` 9/9 通过。
- [x] `node --test scripts/test-magpie-*.mjs` 112/112 全部通过；`npm run build:client` 成功并提交 `client/client.js`。
- [x] 未修改主 worktree `C:/d/SourceCode/2027/dsh-cuckoo`，未重启主 DSH，未写 `~/.dsh` 数据，未 push、未合并 dev；`tmp/` 下复现脚本未提交。

发布：0.0.20
