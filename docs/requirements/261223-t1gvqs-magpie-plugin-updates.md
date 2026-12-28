---
id: 261223-t1gvqs
type: feat
title: Magpie 已安装插件查询更新与更新插件（已安装列表 + 对话下方账号胶囊）
status: active
branch: feat/261223-t1gvqs-magpie-plugin-updates
created: 2026-12-23
updated: 2026-12-23
---

## 背景

dsh-cuckoo 安装的 magpie 社区插件由 pnpm 精确版本锁定（如 opencode-qoder-auth 0.2.109、opencode-workbuddy-auth 0.2.78），装完后不会自动跟随 npm 上的新版本。magpie 本体有每小时检查并自动更新社区插件的机制（`internal/plugin/autoupdate.go`、`updates.go`），我们只搬了加载/登录/转发，没有更新能力。用户要求：在已安装列表里加「查询更新」和「更新插件」功能，同时在对话窗口下方的 magpie 账号胶囊里也加上更新插件按钮。

## 目标

1. 已安装列表每个插件显示当前版本，并能**查询更新**：查 npm 上该插件最新版本，有新版则标出「可更新 vX.Y.Z」。
2. 已安装列表支持**更新插件**：单个更新（只更新该包到 latest）和全部更新（有更新的逐个更新）；更新后用 pnpm 安装新版并 `refresh()` 热加载插件，不需要重启 DSH。
3. 对话输入框下方的 magpie 账号胶囊（`MagpieAccountBadge`）里也加**更新插件**按钮：当有可更新的 magpie 插件时显示，点击后更新并热加载；无更新时不显示。
4. 手动触发为主；同时后台定时检查（与 magpie 本体类似，每 6 小时一次）更新「可更新」状态，供胶囊按钮与已安装列表展示；不自动安装（由用户点击更新按钮才装）。
5. 不破坏现有账号/模型/路由/登录状态：更新只替换插件包文件，然后 `refresh()` 重新加载。

## 方案

### 后端（lib/magpie/）

- `market.js`：新增导出 `fetchPluginLatest(pkg, options)` —— 查 npm registry（按当前市场数据源走官方/镜像回退）的 `dist-tags.latest`，返回 `{ ok, version, error }`；`compareVersions` 复用（或从 update.js 导入/复制一份版本比较）。
- `service.js`：
  - `checkPluginUpdates(force)`：对 `readInstalled()` 的每个插件查 npm latest（并发限制 4，带缓存：同一插件 10 分钟内不重复查，除非 force），得到 `{ name, version, latest, hasUpdate, error }[]`；结果保存在 `this.pluginUpdates` 并写入 `~/.dsh/cuckoo/magpie/plugin-updates.json`（落盘，热重载后还在）；返回 `{ ok, checkedAt, updates }`。
  - `updatePlugin(name)`：校验 name 在已安装列表里；执行 `installPlugin(name + '@latest', registry 按当前数据源)`；成功后 `refresh()` 热加载；更新该插件在 `pluginUpdates` 里的版本为 latest（hasUpdate=false）；返回 `{ ok, name, from, to }` 或错误。
  - `updateAllPlugins()`：对 `checkPluginUpdates(true)` 里 hasUpdate 的逐个 `updatePlugin`，汇总结果。
  - `pluginUpdatesState()`：返回缓存的更新检查结果（`{ checkedAt, updates }`），供 status / session-account 用。
  - `sessionAccount(sessionId)` 返回值里增加 `pluginUpdates: { count, names, checkedAt }`（有可更新插件时 count>0），供胶囊显示「更新插件」按钮。
  - `start()` 里安排定时检查：启动后延迟 ~20s 查一次，之后每 6 小时一次（`this.updateTimer`），dispose 时清掉。
- `routes.js`：
  - `GET /cuckoo/magpie/plugin-updates` → `svc.pluginUpdatesState()`（或 `?force=1` 触发检查）。
  - `POST /cuckoo/magpie/plugin-updates/check` → `svc.checkPluginUpdates(true)`。
  - `POST /cuckoo/magpie/plugin-updates/update` { name } → `svc.updatePlugin(name)`。
  - `POST /cuckoo/magpie/plugin-updates/update-all` → `svc.updateAllPlugins()`。
- 安装源：更新沿用市场数据源的 registry（mirror → npmmirror；official → 默认源失败自动回退 npmmirror）。

### 前端

- `src/client/MagpieView.tsx` 已安装列表：
  - 已安装插件区块头部加「查询更新」按钮（`/cuckoo/magpie/plugin-updates/check`），有可更新时显示「全部更新（N）」按钮。
  - 每个插件行版本号旁：有更新时显示 `可更新 v0.2.82` 标签/文字；操作区加「更新」按钮（busy 状态 `update:<name>`），点击调 `/cuckoo/magpie/plugin-updates/update`。
  - 查询结果显示在区块下方：例如「有 2 个插件可更新」「全部已是最新（检查于 hh:mm）」。
- `src/client/MagpieAccountBadge.tsx`：
  - `session-account` 返回值带 `pluginUpdates.count`；count>0 时在胶囊里渲染一个小的「更新插件」按钮（可点击的 `<button>` 或 `<a>` 样式与胶囊协调，不破坏原有 title 悬停提示）。
  - 点击后调 `POST /cuckoo/magpie/plugin-updates/update-all`（或逐个更新），更新中显示 loading 文本，完成后刷新胶囊并短暂显示「已更新」。
  - 无更新时不显示按钮，胶囊外观与原来一致。
  - 注意：胶囊现在整行有 `title` 悬停提示，按钮要 `stopPropagation` 并单独 title；点击不能触发宿主输入框焦点。
- 构建：`npm run build:client`，`client/client.js` 一起提交。

## 验收标准

- [ ] 已安装列表每个插件显示当前版本；点「查询更新」后查 npm latest，有新版的行显示「可更新 vX」与「更新」按钮，无更新显示已是最新。
- [ ] 点单个「更新」→ pnpm 安装 latest → 自动热加载（无需重启）→ 版本号变为新版本、可更新标记消失；账号/模型仍正常。
- [ ] 「全部更新（N）」逐个更新所有可更新插件并汇总结果。
- [ ] 后台定时检查（启动后 ~20s 一次，之后每 6 小时）更新 `plugin-updates.json`，status / session-account 带可更新信息。
- [x] 对话下方 magpie 账号胶囊：有可更新插件时显示「更新插件」按钮，点击后更新并热加载；无更新时不显示。
- [x] 镜像数据源下更新走 npmmirror；官方源失败自动回退（updatePlugin 固定传 registry/fallbackRegistry；隔离副本实测 npmmirror 安装成功）。
- [x] 单测 / mock 验证版本比较与更新结果（隔离数据目录实测 checkPluginUpdates 识别 3 个可更新插件、pnpm 升级 workbuddy-auth 0.2.78→0.2.91、显式版本安装 trae-auth 0.2.102 成功）；`npm run build:client` 成功；实时 DSH 已由用户/后台触发更新并热加载。
