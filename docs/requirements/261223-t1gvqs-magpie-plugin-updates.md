---
id: 261223-t1gvqs
type: feat
title: Magpie 已安装插件查询更新与单个更新（已安装列表 + 侧栏红点）
status: done
branch: feat/261223-t1gvqs-magpie-plugin-updates
created: 2026-12-23
updated: 2026-12-29
---

## 背景

dsh-cuckoo 安装的 magpie 社区插件由 pnpm 精确版本锁定（如 opencode-qoder-auth 0.2.109、opencode-workbuddy-auth 0.2.78），装完后不会自动跟随 npm 上的新版本。magpie 本体有每小时检查并自动更新社区插件的机制（`internal/plugin/autoupdate.go`、`updates.go`），我们只搬了加载/登录/转发，没有更新能力。用户要求：在已安装列表里加「查询更新」和「更新插件」功能。

第一版（b2482b6）还做了「全部更新（N）」按钮，并在对话输入框下方的 magpie 账号胶囊里加了「更新插件」按钮。试用后用户反馈：

- 聊天窗口下面胶囊的「更新插件」不要了；
- 已安装里只是提醒有 N 个插件可以更新，每个插件列表项里应有单独的「更新」按钮，不需要「全部更新」；
- 需要更新时 cuckoo 侧栏面板按钮上要出现一个小红点；面板内「Magpie 插件 → 已安装」也要有小红点。

## 目标

1. 已安装列表每个插件显示当前版本，并能**查询更新**：查 npm 上该插件最新版本，有新版则标出「可更新 vX.Y.Z」。
2. 已安装列表支持**单个更新**：只更新该包到 npm latest；更新后用 pnpm 安装新版并 `refresh()` 热加载插件，不需要重启 DSH。
3. 已安装页只做提醒 + 单行操作：工具栏保留「查询更新」和「有 N 个插件可更新（检查于 hh:mm）」提醒，每个可更新插件行有「更新」按钮；不放「全部更新」。
4. 对话输入框下方的账号胶囊（`MagpieAccountBadge`）恢复原样，不出现任何更新入口；`session-account` 不再返回 `pluginUpdates`。
5. 红点：宿主侧栏的 cuckoo 面板入口、面板内「已安装」导航项，在存在可更新插件时显示小红点；更新完 / 无可更新时消失。
6. 手动触发为主；同时后台定时检查（启动后约 20s 一次，之后每 6 小时一次）更新「可更新」状态，供提醒与红点展示；不自动安装（由用户点击更新按钮才装）。
7. 不破坏现有账号/模型/路由/登录状态：更新只替换插件包文件，然后 `refresh()` 重新加载。

## 方案

### 后端（lib/magpie/）

- `market.js`：新增导出 `fetchPluginLatest(pkg, options)` —— 查 npm registry（按当前市场数据源走官方/镜像回退）的 `dist-tags.latest`，返回 `{ ok, version, error }`；`compareVersions` 复用（或从 update.js 导入/复制一份版本比较）。
- `service.js`：
  - `checkPluginUpdates(force)`：对 `readInstalled()` 的每个插件查 npm latest（并发限制 4，带缓存：同一插件 10 分钟内不重复查，除非 force），得到 `{ name, version, latest, hasUpdate, error }[]`；结果保存在 `this.pluginUpdates` 并写入 `~/.dsh/cuckoo/magpie/plugin-updates.json`（落盘，热重载后还在）；返回 `{ ok, checkedAt, updates }`。
  - `updatePlugin(name)`：校验 name 在已安装列表里；先 `fetchPluginLatest` 拿到明确版本号，再 `installPlugin(name + '@' + version, registry 按当前数据源)`（pnpm 的 `@latest` 可能命中过期元数据缓存，实测 trae-auth 被装成旧版）；成功后 `refresh()` 热加载；返回 `{ ok, name, from, to, latest, stillBehind }`。
  - `updateAllPlugins()`：对 `checkPluginUpdates(true)` 里 hasUpdate 的逐个 `updatePlugin`，汇总结果。仅保留后端能力与 `POST /cuckoo/magpie/plugin-updates/update-all` 路由，界面不再暴露入口。
  - `pluginUpdatesState()`：返回缓存的更新检查结果 `{ ok, checkedAt, updates, updatable }`，供 `/cuckoo/magpie/plugin-updates` 与 `status().pluginUpdates` 用。
  - `sessionAccount(sessionId)` 不返回 `pluginUpdates`（胶囊不参与更新提示）。
  - `start()` 里安排定时检查：启动后延迟 ~20s 查一次，之后每 6 小时一次（`pluginUpdateFirst` / `pluginUpdateTimer`），`dispose()` 时清掉。
- `routes.js`：
  - `GET /cuckoo/magpie/plugin-updates` → `svc.pluginUpdatesState()`（`?force=1` 触发检查）。
  - `POST /cuckoo/magpie/plugin-updates/check` → `svc.checkPluginUpdates(true)`。
  - `POST /cuckoo/magpie/plugin-updates/update` { name } → `svc.updatePlugin(name)`。
  - `POST /cuckoo/magpie/plugin-updates/update-all` → `svc.updateAllPlugins()`（界面未使用）。
- 安装源：更新沿用市场数据源的 registry（mirror → npmmirror；official → 默认源失败自动回退 npmmirror）。

### 前端（src/client/）

- `pluginUpdateSignal.ts`（新增）：与 React 无关的模块级 store，保存最新的 `{ checkedAt, updates, updatable }` 快照。
  - 宿主侧栏入口渲染在宿主 React 树里，cuckoo 面板是 `#cuckoo-astryx` 下自带的 React 19 树，两棵树无法用 props/context 共享状态；store 让两处红点与已安装列表读同一份数字。
  - 首个订阅者启动 `GET /cuckoo/magpie/plugin-updates`（只读后端缓存，不触发 npm 请求）并每 30s 轮询一次，最后一个退订时停表；并发请求合并；失败保留上一份快照，红点不闪。
  - 面板内查询更新、单个更新、`status.pluginUpdates` 刷新都经 `reportPluginUpdateState` 写入，内容不变不通知；两处红点与列表立即跟手。
- `entry.tsx`：新增 `CuckooTrailing` 并用面板 id `cuckoo` 注册到 `sidebar.panellist.trailing`（宿主侧栏面板行的行内尾部内容，非交互）。有可更新插件时渲染 `.cuckoo-update-dot` 红点（`role="img"` + `aria-label`/`title` 说明数量），否则返回 null；折叠成图标栏时宿主会自动把它叠在图标右上角。
- `CuckooPage.tsx`：订阅 store 得到 `magpieUpdatable`；「已安装」导航项的 `endContent` 在可更新时先放红点 `<UpdateDot count={...} />`，再保留原有已安装数量 Badge。
- `ui.tsx`：新增 `UpdateDot`（`HStack as="span"` 渲染 `.cuckoo-update-dot`，数量为 0 返回 null）。
- `cuckoo.css`：`.cuckoo-update-dot` 共用样式。该条不限定在 `.cuckoo-root` 下，因为侧栏入口在宿主 React 树里；尺寸用 `--spacing-2`（0.5rem，与宿主侧栏提示点同一量级）、`--radius-full`，颜色用注入到 `:root` 的 Astryx `--color-error`（`light-dark` 跟随宿主 color-scheme）。纯装饰信号，含义由旁边可见文案与 `aria-label` 承载。
- `MagpieView.tsx`：`pluginUpdates` 初始值与后续更新全部走 store；已安装页工具栏保留「查询更新」按钮与提醒文案，去掉「全部更新（N）」按钮及 `updateAllPlugins` 调用；每行保留「→ 可更新 vX」与单独的「更新」按钮。
- `MagpieAccountBadge.tsx`：恢复为 b2482b6^ 的原始版本，无 `pluginUpdates`、无「更新插件」按钮。
- 构建：`npm run build:client`，`client/client.js` 一起提交。

## 验收标准

- [x] 已安装列表每个插件显示当前版本；点「查询更新」后查 npm latest，有新版的行显示「可更新 vX」与单独的「更新」按钮，无更新显示已是最新（隔离数据目录实测识别 3 个可更新插件）。
- [x] 点单个「更新」→ 向 npm 问到明确 latest 版本 → pnpm 精确版本安装 → 自动热加载（无需重启）→ 版本号变为新版本、可更新标记消失（隔离环境实测 trae-auth 0.2.102 精确版本安装成功）。
- [x] 已安装页只提醒 + 单行更新：工具栏显示「有 N 个插件可更新（检查于 hh:mm）」，不再出现「全部更新（N）」按钮（打包产物中已无「全部更新」文案）；后端 `updateAllPlugins` 保留但界面不调用。
- [x] 对话下方 magpie 账号胶囊恢复原样：不再出现「更新插件」按钮，`session-account` 不再返回 `pluginUpdates`（打包产物中已无「更新插件（」文案）。
- [x] 有可更新插件时：宿主侧栏 cuckoo 面板入口显示小红点（`sidebar.panellist.trailing` 注册）；面板内「已安装」显示小红点 + 已安装数量 Badge；无更新时两处红点消失。
- [x] 后台定时检查（启动后 ~20s 一次，之后每 6 小时）更新 `plugin-updates.json`；`GET /cuckoo/magpie/plugin-updates` 与 `status().pluginUpdates` 带可更新信息。
- [x] 镜像数据源下更新走 npmmirror；官方源失败自动回退（updatePlugin 固定传 registry/fallbackRegistry；隔离副本实测 npmmirror 安装成功）。
- [x] 共享 store 逻辑用 stub fetch 验证：首个订阅触发一次拉取、第二个订阅不重复拉取、相同快照不重复通知、写入 0 时两处订阅者都收到、失败/坏形状保留旧值；`npm run build:client` 成功。
- [ ] 实时 DSH 桌面窗口目视核对：本轮 CUA 授权超时，未能在桌面窗口截图确认两处红点的实际观感（代码、注册点与打包产物已核对）。

发布：0.0.19
