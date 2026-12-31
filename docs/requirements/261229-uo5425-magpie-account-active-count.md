---
id: 261229-uo5425
type: feat
title: 账号详情显示每个账号是否正在使用中以及正在使用的对话/请求数
status: done
branch: feat/261229-uo5425-magpie-account-active-count
created: 2026-12-30
updated: 2026-12-31
---

## 背景

用户新需求（原话）：「账号详情里 再加个 每个账号是否 有对话在使用中 有几个」。

- 现状：账号详情弹窗（`src/client/MagpieView.tsx` 服务商详情的「账号」页签）每行只有状态环、名字、套餐、重置倒计时和操作按钮；用户无法从界面看出某个账号此刻是否正在被对话使用、有几个请求在途。
- 后端已有真实、实时的内存态信号：`lib/magpie/service.js` 的 `inFlight`（Map，key `provider|account` → 进行中的请求数）。`generate.js` 在每次真实对话尝试 `fetchStream` 前 `beginAccountUse`，`finally` 里 `endAccountUse`，覆盖成功、失败、429、取消与流中断。`status()` 原本只输出扁平 `inFlight`，前端未使用。
- `serving.json`（`this.serving`：`sessionId → { provider, account, at }`）记录每个会话最近一次主请求由哪个账号回答；但它是落盘的历史记录（含很旧的会话），不能直接当「使用中」。
- 插件侧（DSH ctx）拿不到可靠的「DSH 会话活跃列表」；不调用未公开/不稳定的宿主内部 API。

## 目标

- 账号详情弹窗的每个账号行显示「使用中 · N」或「空闲」，并带悬停说明，让用户一眼看出该账号此刻是否有对话在使用、有几个请求在途。
- 信号必须真实：以 `inFlight`（当前在途请求数）为主信号；`serving` 只按时间窗口统计「最近活跃会话数」作悬停参考，不参与是否「使用中」的判定。
- 弹窗打开期间实时刷新（轮询 `status`），关闭/卸载时停止；不影响现有 `isReady` 前的 2 秒轮询与其它功能。
- 通用逻辑：按 provider / account / 通用字段判断，不针对任何插件、provider 或模型写特判；不改选号、休息、额度等业务逻辑。

## 方案

### 后端：`lib/magpie/service.js`

- 导出 `RECENT_SESSION_WINDOW_MS = 5 * 60 * 1000`（最近活跃会话参考窗口，5 分钟）。
- `status()` 新增字段（原 `inFlight` 保留不变）：
  - `activeUse`：`{ [providerId]: { [accountKey]: number } }`，按 provider/account 归组的当前在途请求数（只列 > 0）。`inFlight` 是扁平 `provider|account` 键，`activeUse` 是同一份内存计数的归组视图，便于前端/测试直接读。
  - `recentSessions`：`{ [providerId]: { [accountKey]: number } }`，`serving` 中记录了 `account` 且 `at >= now - RECENT_SESSION_WINDOW_MS` 的会话数（只列 > 0；`noteSessionUse` 只记 provider 不记 account 的条目不算；其他 provider 单列）。
  - `recentSessionWindowMs`：`RECENT_SESSION_WINDOW_MS`，让前端悬停说明里的窗口与后端同源。
- 新增纯方法：`activeUse()`（全部 provider 归组）、`activeUseByAccount(providerId)`（某 provider 下各账号在途数）、`recentSessions(windowMs = 默认, now = Date.now())`、`recentSessionsByAccount(providerId, windowMs, now)`；无数据/无账号返回空对象。
- **「使用中」的定义**：`activeUse[provider][account] > 0` ⇔ 当前有在途请求。语义是「当前在途请求数」而不是「DSH 会话数」——同一会话同一时刻通常 1 个主请求，可能另有标题/压缩等辅助请求（`generate.js` 里 `beginAccountUse` 不区分 `purpose`，辅助请求也计入），因此界面文案用「使用中 · N 个请求」并在悬停说明写明「含正在进行的对话/辅助请求」。
- **为什么不用 `serving.json` 直接当活跃会话**：`serving.json` 落盘、热重载/重启后仍在，含 51 条历史会话（含很旧的）；且只记每个会话「最近一次主请求」回答的账号，不能证明此刻有请求在途。因此只按 5 分钟窗口统计作参考（`recentSessions`），且只有 `account` 已记录的会话才计入；「刚才有对话、现在空闲」时账号仍显示「空闲」，悬停说明里补充「最近 5 分钟有 N 个对话由它回答（仅供参考，不代表当前在途）」。

### 前端：`src/client/MagpieView.tsx`、`src/client/magpieDetail.ts`、`src/client/cuckoo.css`

- `magpieDetail.ts` 新增纯函数（不依赖 React，`node --test` 可直接导入）：
  - `normalizeActiveCount(value)`：非负整数归一，缺失/非法按 0（未知不当作繁忙）；
  - `accountInFlightCount(inFlight, providerId, accountKey)`：按 `provider|account` 读在途数；
  - `accountRecentSessions(recentSessions, providerId, accountKey)`：读最近活跃会话参考数；
  - `accountActiveView({ inFlight, recentSessions, providerId, accountKey, windowMs })`：返回 `{ count, recent, active, label, title }`；`active` 只看 `count > 0`；`label` 为 `使用中 · N` / `空闲`；`title` 为悬停说明（含在途请求数、含辅助请求、最近窗口参考、空闲含义）。
- 账号行（`orderedAccounts.map` 内，名字之后、套餐之前）渲染 `.cuckoo-detail-active` `HStack`（`title={active.title}`）：`StatusDot`（使用中 `variant="accent"` + `isPulsing`，空闲 `variant="neutral"`，`label` 为可见文案）+ `Text`（`maxLines={1}`、`hasTabularNumbers`；使用中主色 medium，空闲次要色）。`Badge` 只用于计数（此处为状态 + 数字，不使用实心 Badge）。
- 名字 `Text` 加 `className="cuckoo-detail-name"`；`cuckoo.css` 仅新增 `.cuckoo-detail-name { min-width: 0; flex: 0 1 auto; }` 与 `.cuckoo-detail-active { flex: none; white-space: nowrap; }`（全 token，无 hex/px），名字过长时优先截断名字，不挤掉状态与操作；沿用既有 `@container cuckoo-account` 窄屏规则。
- 实时更新：新增 `DETAIL_ACTIVE_POLL_MS = 2000`；`useEffect` 在 `providerDetail` 打开且 `isReady` 时 `setInterval(refreshStatus, 2000)`，关闭弹窗/卸载时 `clearInterval`。未就绪时不重复启动（现有 `isReady` 前 2 秒轮询已在刷新 `status`）。打开弹窗时的 `refreshStatus()`、刷新用量、操作后的刷新等既有刷新点不变。

### 验收与测试

- 新增 `scripts/test-magpie-account-active.mjs`（5 个用例）：`beginAccountUse/endAccountUse` 后 `status().inFlight / activeUse` 正确（同一账号 2 → 1 → 0 消失）；不同 provider/账号互不影响、多余 end 不变负；`recentSessions` 窗口边界（含端点、窗外不计）、不混入其他 provider、无 account 的条目/非法时间不计、窗口可调、`status()` 输出；前端纯函数（`accountActiveView` 使用中/空闲/最近会话参考/非法值兜底）；真实 `generate.js` 链路（流式进行中在途 1、结束后 0；失败重试后归零；消费者提前关闭生成器后归零）。
- `scripts/acceptance/ui-magpie-view.mjs`：mock `status.inFlight` / `activeUse` / `recentSessions`，新增 5 条断言（空闲显示「空闲」+ 悬停说明；弹窗打开后 2 秒轮询让 `acme#b` 显示「使用中 · 2」而另一账号仍「空闲」；悬停说明含在途数/含辅助请求/最近 5 分钟参考/空闲含义；在途降为 1 后轮询更新为「使用中 · 1」；关闭弹窗后 2.6 秒内无额外 `status` 请求）。原 38 条断言不变，共 43/43。
- `ui-headless.mjs` 9/9 通过；全量 `node --test --test-timeout=30000 scripts/test-magpie-*.mjs` 通过（129 + 新增 5 = 134）；`node --check` 改动 lib 通过；`npm run build:client` 重建并提交 `client/client.js`。

## 验收标准

- [x] `status()` 输出 `activeUse`、`recentSessions`、`recentSessionWindowMs`；原 `inFlight` 字段保留且语义不变。
- [x] `activeUseByAccount(providerId)` / `recentSessionsByAccount(...)` 无数据时返回空对象；`beginAccountUse`/`endAccountUse` 计数与归零行为正确，不同 provider/账号互不影响。
- [x] `recentSessions` 只统计窗口内（含端点）且记录了 `account` 的会话，历史残留与其他 provider 不混入。
- [x] 账号详情行显示「使用中 · N」或「空闲」+ `StatusDot` + 可见文字，悬停说明写清定义与最近活跃会话参考窗口；窄视口不溢出。
- [x] 弹窗打开期间每 2 秒轮询 `status` 并实时更新数字；关闭弹窗/卸载后停止轮询（无额外 `status` 请求）。
- [x] 不改选号/休息/额度逻辑，不针对任何插件/provider 写特判，不新增依赖。
- [x] 新增 `scripts/test-magpie-account-active.mjs` 5 个用例通过；全量 `test-magpie-*.mjs` 134/134 通过。
- [x] `ui-magpie-view.mjs` 43/43 通过（原 38 条 + 新增 5 条）；`ui-headless.mjs` 9/9 通过。
- [x] `npm run build:client` 成功并提交 `client/client.js`。

## 遗留风险

- 「使用中 · N」是**在途请求数**，不是严格的 DSH 会话数：同一会话同一时刻通常 1 个主请求，但标题/压缩等辅助请求也会计入（`generate.js` 的 `beginAccountUse` 不区分 `purpose`），极端情况下一个会话可能让 N > 1；界面悬停说明已写明「含正在进行的对话/辅助请求」。
- 插件侧拿不到 DSH 的会话活跃列表；`recentSessions` 只基于 `serving.json` 的最近一次主请求记录按 5 分钟窗口统计，是参考值，不是实时会话数；刚启动或从未成功回答过的会话不会出现在 `serving.json`。
- 在途计数是纯内存态，热重载/重启后归零；弹窗内的数字最多滞后约 2 秒（轮询间隔）。
- 本仓库 `node_modules` 是指向主 worktree 的 Junction，`npm run build:client` 在本 worktree 直接输出 `client/client.js` 时因 esbuild 子进程写入受限报 Access denied；本次通过 esbuild `write:false` 构建后由 Node 写入 `client/client.js`（与 `scripts/build-client.mjs` 同配置、同 banner/footer），并把依赖注释里的 `../dsh-cuckoo/` 前缀还原为相对路径，提交的 `client/client.js` 与源码一致。

发布：0.0.21
