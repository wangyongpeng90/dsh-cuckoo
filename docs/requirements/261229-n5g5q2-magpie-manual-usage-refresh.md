---
id: 261229-n5g5q2
type: feat
title: Magpie 服务商详情默认不自动刷新用量，刷新按钮后显示上次刷新时间
status: done
branch: feat/261229-n5g5q2-magpie-manual-usage-refresh
created: 2026-12-29
updated: 2026-12-30
---

## 背景

用户反馈：「现在每次进去都会自动刷新积分，改成默认不自动刷新，但是刷新按钮后面加个上次刷新时间」。
原因是 `MagpieView.tsx` 的 `openProviderDetail(id)` 每次打开详情都会 `POST /cuckoo/magpie/usage { provider }`，后端 `service.usage(provider)` 对每个账号实时 `host.request("usage")` 读上游；详情弹窗的「刷新用量」按钮也复用了这个函数。积分读数是上游调用，打开详情只是查看不应触发刷新。

## 目标

- 打开服务商详情默认不自动刷新：只读取后端保存的上次用量快照，不请求上游。
- 详情顶部「刷新用量」按钮是唯一的手动刷新入口；点击后才实时读取上游，并更新「上次刷新」时间。
- 在「刷新用量」按钮后面显示上次成功读取/刷新用量的本地时间；从未刷新过显示「尚未刷新」。
- 不改变状态栏账号胶囊的 15s 轮询、`refreshQuotaUsage` 后台额度刷新（额度优先选号需要）、账号列表倒计时和详情布局。

## 方案

### 后端：用量快照落盘

- `lib/magpie/store.js` 新增 `usageSnapshotPath()` / `readUsageSnapshot()` / `writeUsageSnapshot()`：快照写到 `magpieDir()/usage-snapshot.json`（`~/.dsh/cuckoo/magpie/usage-snapshot.json`），形如 `{ version: 1, providers: { [providerId]: { accounts, at, lastRefreshAt } } }`。用现有 `writeJson` 原子替换（临时文件 + rename），坏 JSON / 字段不合法按没有快照处理；不写进 `auth.json`，避免和凭据混在一起。
- `lib/magpie/service.js` 构造时读入 `this.usageSnapshots`（热重载/重启后保留）。`usage(provider, options)`：
  - 默认（`options.refresh !== true`）不调用 `host.request`，直接返回快照：`{ ok, provider, accounts, at, lastRefreshAt, cached, refreshed }`；从未刷新过返回 `accounts: []`、`at: ""`、`lastRefreshAt: ""`、`cached: false`；刷新过但没有账号返回空 `accounts` + 非空时间，前端可区分两种情况。
  - `refresh === true` 时才实时读上游；只要有任一账号成功（或 provider 本身没有账号）就把 `{ accounts, at, lastRefreshAt }` 写入快照并落盘，返回 `at`（数据时间，作为相对重置秒数的换算基准）与 `lastRefreshAt`（上次成功刷新时间）。全部账号都失败时不覆盖上次成功的快照，返回本次失败结果并带 `refreshFailed: true`，保留旧的 `at` / `lastRefreshAt`。
  - `usageAction`（用量卡按钮）执行后重读该账号用量，成功时把该账号合并进该 provider 的快照并更新 `lastRefreshAt`（失败不覆盖）。
  - `accountUsage`（状态栏胶囊 15s 轮询，60s 缓存）与 `refreshQuotaUsage`（后台每 60s 为 `routing === "quota"` 的 provider 刷额度供选号）**不更新**详情快照：后台刷新若计入「上次刷新」，用户没点刷新时间却在变会困惑；选号和胶囊继续读 `usageCache`，行为不变。
- `lib/magpie/routes.js`：`POST /cuckoo/magpie/usage` 透传 `{ refresh: body.refresh === true }`；不传 refresh 默认 false，向后兼容。

### 前端：打开只读快照、手动刷新、显示时间

- `MagpieView.tsx` 的 `openProviderDetail(id, { refresh })`：打开详情（「详情」按钮、登录成功后自动打开）传 `refresh: false`；「刷新用量」按钮传 `refresh: true`。保留 `detailRequest` 竞态保护与「刷新时保留旧数据不闪空」。
- 「刷新用量」按钮同一工具区后面（`prov.usage` 为真时）加 `Text`：「上次刷新：<时间>」；时间取后端返回的 `lastRefreshAt || at`，从未刷新显示「上次刷新：尚未刷新」，悬停 title 为完整本地日期时间。时间用 `src/client/magpieDetail.ts` 的 `formatLastRefresh` / `formatLastRefreshFull` 格式化：今天只显示时分秒，同年显示 `MM-DD HH:mm:ss`，跨年显示 `YYYY-MM-DD HH:mm:ss`；不用客户端当前时间冒充刷新时间。
- 无快照打开时 `at` 为空，`useAccountWindows` 仍以 `Date.now()` 兜底但没有任何窗口数据，因此不显示假进度环/假倒计时；展开区提示「尚未刷新用量，点击「刷新用量」读取。」。
- 用量卡按钮执行后前端只重读快照（`refresh: false`），后端 `usageAction` 已更新快照，不重复请求上游。
- `src/client/cuckoo.css` 仅加 `.cuckoo-detail-last-refresh { white-space: nowrap; }`，沿用现有 token，无硬编码颜色/像素。

### 取舍

- 快照存 `magpie/usage-snapshot.json` 而不是内存 Map：热重载/重启后仍能显示上次数据与时间；也不复用 `usageCache`（60s 过期、只按账号存、不落盘）。
- 后台额度刷新不计入「上次刷新」：用户预期「上次刷新」对应自己点刷新或用量卡按钮带来的数据时间；后台刷新只服务选号与胶囊。
- 全部账号刷新失败不覆盖旧快照：避免一次上游抖动把上次成功读数与时间抹掉；页面仍显示本次失败结果。

## 验收标准

- [x] 打开详情默认不自动刷新：请求体 `refresh: false`，后端不调用 `host.request("usage")`；无 `refresh: true` 的 usage 请求。
- [x] 点「刷新用量」才发送 `refresh: true`，实时读取并更新快照与「上次刷新」时间；刷新时保留旧数据不闪空。
- [x] 「刷新用量」按钮后显示「上次刷新」本地时间；从未刷新显示「上次刷新：尚未刷新」；时间来自后端快照而非客户端当前时间。
- [x] 快照持久化：新 service 实例（热重载/重启）能读回上次数据与时间；坏文件容错；不写 `auth.json`。
- [x] 全失败不覆盖上次成功快照；无账号 provider 刷新也记录时间；`usageAction` 重读成功更新快照。
- [x] 路由默认 `refresh: false`，只有布尔 `true` 才刷新。
- [x] 状态栏胶囊 15s 轮询与 `refreshQuotaUsage` 后台额度刷新行为不变。
- [x] 新增 `scripts/test-magpie-manual-usage-refresh.mjs`；`node --test --test-timeout=30000 scripts/test-magpie-*.mjs` 121/121 通过。
- [x] `scripts/acceptance/ui-magpie-view.mjs` 33/33 通过；`ui-headless.mjs` 9/9 通过。
- [x] `npm run build:client` 成功并提交 `client/client.js`。

发布：0.0.20
