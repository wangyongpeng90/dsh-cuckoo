---
id: 270102-k3m9xw
type: feat
title: 会话面板「环境」区块展示当前会话的 Magpie 账号列表（按轮询排序、最多 3 条折叠）
status: done
branch: feat/270102-session-accounts
created: 2026-01-02
updated: 2026-01-02
---

## 背景

服务商详情的账号列表已经能看到每个账号的状态环、账号名、使用中/空闲、套餐（免费版）标签。用户希望把这份信息也展示到 DSH 右侧会话面板的「环境」区块（与「dsh-cuckoo / 项目目录 / 本地变更」同一块），方便在对话时直接看到当前 Magpie 服务商下有哪些账号、当前用的是哪个。

要求：
- 最多展示 3 条，其余折叠；
- 第一条是当前使用的账号（模型）；
- 顺序按当前路由的轮询机制来。

## 目标

1. 在会话面板「环境」区块里新增一个 Magpie 账号列表行，只对当前会话走过 Magpie 路由时显示；没有数据时不占位。
2. 列表顺序与服务端选号/账号详情的轮询机制一致：quota（额度优先）、drain（用尽再换）、rotate（每条消息轮换）、order（按账号拆路由）与单账号各自正确。
3. 当前账号（本会话正在用/上次用的账号）排在第一位并带「当前」标记。
4. 每行展示：状态环（按主窗口已用比例着色）、账号名、使用中 · N / 空闲、套餐标签（如「免费版」）。
5. 默认只显示前 3 条，其余折叠为「展开全部 N 个 / 收起」；展开状态在 15 秒轮询刷新时不丢失。
6. 通用性：不按插件名/provider id 写死；只读 status/usage 快照，不调用会写指针的 pick*。

## 方案

### 宿主侧（lib/magpie/session-accounts.js + lib/magpie/service.js）

- 新增纯逻辑模块 `lib/magpie/session-accounts.js`：
  - `SESSION_ACCOUNT_LIMIT = 3`；
  - `orderSessionAccounts(accounts, provider, routing, status, usageByAccount, now, quotaLimit, { sessionId, servingAccount })`：
    - `quota`：与服务端 `pickQuotaAccount` / 账号详情 `detailAccountOrder` 同一套排序键（紧迫度 → 已用百分比 → 重置时间 → 在途数 → 原顺序）；达到额度上限（默认 80）/已用尽/余额 0 且有重置时间的账号排后；全部被挡时回退到已用比例最低的账号；休息中的账号按恢复时间排最后；
    - `drain`：本会话当前账号（本会话 `serving`，缺失时回退 `status.drains[provider].account`）在最前，之后按账号列表顺序绕回，休息中的排最后；
    - `rotate`：本会话上次使用的账号（本会话 `serving`，缺失时回退 `status.sticks[provider][sessionId].account`）在最前，之后按列表顺序绕回，休息中的排最后；
    - `order` / 单账号：保持账号列表相对顺序，但本会话 `serving` 账号排第一并标 `current`；`serving` 为空时保持原顺序、无 `current`；
- `currentSessionAccountKey(status, provider, routing, servingAccount, { sessionId, accounts })`：**本会话 `servingAccount` 优先**（与状态栏胶囊 `MagpieAccountBadge` 显示的 `data.account` 同源）：`servingAccount` 非空且属于该 provider 账号列表（`accounts` 校验）时，对所有路由（含 `order` / 单账号）都返回它；仅当 `servingAccount` 为空或已不在账号列表里才回退路由指针（quota → `quotaPicks`；drain → `drains`；rotate → 本会话 `sticks`；order / 单账号 / 未知路由无指针返回空串）。**修复记录（270102-cur7nt）**：原实现在 quota 下取全局 `quotaPicks[provider]`、drain 下取全局 `drains[provider]`，多会话并行时会指向别的会话的账号，导致面板「当前」与胶囊不一致；现已统一以本会话 `serving` 为准。
  - `foldSessionAccounts(ordered, limit = 3)`：返回 `{ shown, rest, total, hiddenCount }`。
- `MagpieService.sessionAccount(sessionId)` 扩展返回字段（保留旧字段兼容状态栏胶囊）；`orderedAccounts[].current` 与顶层 `account`（本会话 `serving`）同源，所有路由（含 `order` / 单账号）都把 `current` 账号排第一：
  - `quotaLimit`（当前生效的额度上限，与 status() 同口径）；
  - `currentAccountKey`；
  - `orderedAccounts`：每项 `{ key, label, resting, until, inFlight, current, usage, usageError? }`，已按轮询机制排序并把 current 账号移到第一位；
  - 每个账号的 `usage` 优先取 `cachedUsage`（不触发网络），缺失时对需要展示的账号并发调用 `accountUsage`（60s 缓存）；失败/异常记 `usageError`，不影响接口。
- 路由 `GET /cuckoo/magpie/session-account` 不变，返回上述对象。

### 客户端（src/client/MagpieSessionAccounts.tsx + entry.tsx + cuckoo.css）

- 在 `entry.tsx apply(ctx)` 注册 `conversation.session.panel.environment.row`（id `cuckoo-magpie-accounts`，order 20），组件自动收到 `sessionId`。
- 组件用 `host-react` 的 `createElement`（渲染在宿主 React 树，不在 `.cuckoo-root` 内，不用 Astryx 组件）；DOM 复用宿主行的 `data-session-panel-row` / `data-row-part=body|icon|content` 结构贴合会话面板样式，颜色/字号用宿主 `--dsw-*` 变量。
- 每 15 秒轮询 `/cuckoo/magpie/session-account?session=...`；`found:false` 或请求失败返回 `null`。
- 每行：状态环（按 `usage` 主窗口比例，ok/warn/full 分档与徽章/账号页一致）、账号名、活跃状态点 + 「使用中 · N」/「空闲」、套餐标签（`plan` 为 free 时显示「免费版」）、当前账号「当前」标记。
- 默认只渲染前 3 条；超过 3 条时底部显示「展开全部 N 个」/「收起」按钮（原生 button，aria-expanded）；展开状态存在组件 state，按 sessionId 切换时重置为折叠；轮询刷新数据不重置展开状态。
- 不自动跳转、不发起任何写操作；纯展示。

## 验收标准

- [x] `orderSessionAccounts`：quota/drain/rotate/order/单账号 排序正确，quota 首选账号与 `MagpieService.pickQuotaAccount` 在构造数据下一致；阻塞账号排后、全被挡回退已用最低；休息账号排最后。（`scripts/test-magpie-session-accounts.mjs` 21/21，含 4 个多会话「当前账号」回归）
- [x] `foldSessionAccounts`：默认最多 3 条，rest/total/hiddenCount 正确；<=3 时 hiddenCount=0。（同上）
- [x] `MagpieService.sessionAccount` 返回 `currentAccountKey`、`quotaLimit`、`orderedAccounts`（current 在第一位且 current:true、含 usage/inFlight/resting/until），旧字段（account/accounts/resting/rest/usage/at）保持兼容；found:false 行为不变。（同上；回归 `test-magpie-quota-limit` 13/13、`test-magpie-detail-order` 3/3、`test-magpie-account-active` 5/5、`test-magpie-compat` 10/10、`test-magpie-manual-usage-refresh` 6/6 通过）
- [x] 会话面板「环境」区块出现 Magpie 账号行：默认 3 条 + 「展开全部 N 个」；展开/收起正常；第一条带「当前」；每行有状态环、账号名、空闲/使用中、免费版标签。（源码/产物静态断言 `scripts/test-magpie-session-accounts-ui.mjs` 16/16；宿主真实渲染的肉眼验收待用户在桌面窗口确认）
- [x] 15s 轮询刷新不重置展开状态；切换会话重置为折叠；无 Magpie 会话不渲染。（组件 state 按 `expandedSession` 比较；`_sessionId` 防止串会话；静态断言覆盖）
- [x] `scripts/test-magpie-session-accounts.mjs` 通过；`client/client.js` 重建并包含新组件与注册。（21/21 + 16/16；`node --check client/client.js` 通过，产物含 `cuckoo-magpie-accounts` / `conversation.session.panel.environment.row` / 折叠文案）
- [x] 通用性：不按插件名/provider id/窗口名写死；未改动状态栏胶囊 `MagpieAccountBadge`。

### 说明
- 本会话沙箱内无法启动无头浏览器（`mojo` 拒绝访问），实时 DSH 窗口的视觉验收未在本轮实跑；组件只复用宿主 `data-session-panel-row`/`data-row-part` 结构与 `--dsw-*` 变量，未在 `.cuckoo-root` 外新增硬编码主题色（fallback 为宿主变量缺省值）。
- 构建：`npm run build:client` 因沙箱 `spawn EPERM` 不可用，改用 `node_modules/@esbuild/win32-x64/esbuild.exe` CLI 等价参数重建 `client/client.js`。
- 客户端 slot 注册现在走 `src/client/slotCompat.ts` 的 `registerSlot` 容错：缺少右侧会话面板等 slot 的旧版 DSH 只 `console.warn` 一次，不影响插件安装与管理页。

发布：0.0.24

### 修复记录（270102-cur7nt）
- 现象：聊天窗口下方状态栏胶囊显示本会话 `serving` 账号，而会话面板「环境」账号列表的「当前」在 quota 路由下取全局 `quotaPicks[provider]`、drain 下取全局 `drains[provider]`；多会话并行时全局指针可能指向别的会话的账号，导致两处「当前」不一致。
- 修复：`currentSessionAccountKey` 改为本会话 `servingAccount` 优先（所有路由，含 order / 单账号），仅 serving 为空或不在账号列表时回退路由指针；`sessionAccount` 把 `current` 账号排第一并标 `current`。`lib/magpie/session-accounts.js`、`lib/magpie/service.js`、`scripts/test-magpie-session-accounts.mjs`；客户端源码未改，`client/client.js` 重建后与 HEAD 字节一致。
- 验证：`test-magpie-session-accounts.mjs` 21/21；回归 `test-magpie-session-accounts-ui.mjs` 16/16、`test-magpie-compat.mjs` 10/10、`test-magpie-detail-order.mjs` 3/3、`test-magpie-quota-limit.mjs` 13/13、`test-magpie-account-active.mjs` 5/5、`test-client-slot-compat.mjs` 9/9、`test-magpie-quota-rotation.mjs` 通过。
