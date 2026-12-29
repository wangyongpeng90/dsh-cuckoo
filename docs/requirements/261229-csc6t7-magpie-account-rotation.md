---
id: 261229-csc6t7
type: feat
title: 重新规划 Magpie 账号轮询
status: done
branch: feat/261229-csc6t7-magpie-account-rotation
created: 2026-12-29
updated: 2026-12-30
---

## 背景

Magpie 的账号路由目前有「用尽再换」（drain，默认）、「轮询」（rotate，按会话/轮次换号）两种合并路由模式，另有「按账号拆路由」（order）。
现有实现把选号、休息/恢复、当次请求内 failover 和指针落盘分散在 `lib/magpie/service.js`、`lib/magpie/generate.js` 与 `src/client/MagpieView.tsx`，存在两个主要问题：

1. **不感知额度窗口**：drain 固定用一个账号直到 429，rotate 只按会话轮次换号；两者都不看 `auth.usage` 返回的额度窗口重置时间。结果可能是「一个 5 小时后才重置的账号被先用完，而 1 小时后就要重置的额度没用掉」。
2. **不感知并发**：多个请求（并行子代理、标题/压缩等辅助请求）可能同时打到同一个账号，或同时占用多个账号；没有在途计数。

经核对 magpie 官方 `Usage` 结构（`magpie/internal/plugin/providers.go`、`host.js`）与社区插件源码（`magpie-community-plugins/packages`，149 个包中 45 个实现 `auth.usage`），**「积分过期时间」不是每个插件都返回的通用字段**：

- `until` + `renew`：套餐/订阅到期时间（`renew: auto` 续费 / `off` 到期），约 37/45 个插件出现；
- `windows[].resetsAt` / `resetSecs`：额度窗口重置时间（5 小时 / 7 天 / 每日 / 每月），约 29/45 个插件出现；
- `windows[].runsOutAt` / `runsOut`：窗口内剩余积分最早失效时间，少数插件（WorkBuddy 等）有；
- `resets.until`：限流重置卡到期时间，很少；
- `agnes-code`、`comate`、`sensenova`、`subq` 既无 `resetsAt` 也无 `until`；`zen-free`、`river`、`subq` 固定返回空 `windows`。

因此轮询只能把额度重置时间当**可选优先级信号**，缺失时回退到现有顺序/并发规则，不能当必备字段。

## 目标

- 新增「额度轮询」模式（`quota`）并设为默认：**优先使用额度窗口重置更早、已用比例更高（剩余额度即将作废）的账号**，把即将重置的额度先用掉。
- **尽量让账号不要并发**：同一账号同一时刻尽量只处理一个在途请求；优先选空闲账号，全部在忙时再退化。
- 保留现有 `order` / `rotate` / `drain` 模式与已有偏好，不破坏账号管理、模型合并、429/5xx 换号、休息、落盘与 UI。
- 额度读取失败或插件不返回时间字段时，轮询仍能正常工作（回退到列表顺序/空闲优先）。

## 方案

### 1. 路由模式

- 新增第 4 种路由 `quota`（额度轮询），默认值从 `drain` 改为 `quota`；`prefs.routing` 已显式存过 `order` / `rotate` / `drain` 的保持原样。
- `rebuild` 对 `quota` 与 `rotate` / `drain` 一样合并成一条路由（routeId 用主账号，`accounts[]` 全量，`routing: "quota"`），名称后缀「· 账号轮询（额度优先）」。
- 单账号 provider 仍走 `order`（不合并）。

### 2. 额度数据来源与刷新

- 复用 `service.accountUsage(provider, account)`（`host.request("usage")`，60s 缓存）。
- **不在请求热路径同步等待 usage**（上游读取可能慢到几十秒）：在 `MagpieService` 里加后台刷新（例如每 60s 对 `routing === "quota"` 的 provider 各账号并发刷新一次；启动后也刷一次），选号只用缓存值。
- 缓存缺失时按「无重置时间」处理（排最后），不阻塞请求。
- 429/5xx 或账号额度用尽后，触发该 provider 的一次刷新。
- `loader-host.js` 的 `normalizeUsage` 补齐 magpie 保留的 `resets`、`actions`、`notRead` 字段（目前漏了），与官方 `Usage` 对齐；`until`、`windows[].resetsAt/resetSecs/runsOutAt/runsOut/outlasts/credits/free/balance/balanceText/marker` 已归一化。

### 3. 选号算法（`pickQuotaAccount`）

对每个账号 `a` 计算：

- **不可用**：在休息中（`rest.until > now`），或存在「阻塞窗口」已用尽（`!aside && !credits` 且 `used >= 100`）或余额为 0（`balance <= 0`）且其 `resetsAt > now` → 本轮候选排除；全部账号都不可用时退回未休息的池（保证有号可用）。
- **`urgency(a)`（越小越优先，即「剩余额度即将过期」的紧迫度）**：
  1. 对每个阻塞窗口（`aside !== true && credits !== true`）：`urgency = max(0, resetsAt - now)/1000 * (1 - used/100)`——重置越近、已用越多（剩余越少）越紧迫；
  2. 已用尽但 `resetsAt` 已过（窗口已重置）→ 紧迫度 0（立刻可用），不再直接排最前；
  3. 没有阻塞窗口时退而看所有窗口（含 aside）中最早的重置；没有任何时间字段 → `Infinity`（排最后）；
  4. `resetsAt` 缺失时用 `resetSecs` 换算 `now + resetSecs*1000` 兜底。
- **`usedPct(a)`**：阻塞窗口里最大的 `used`（0–100+，缺失按 0），用于同紧迫度时的次级排序（剩余多的优先）。

排序键：`urgency` 升序 → `usedPct` 升序 → `resetAt` 升序 → 在途数升序 → 账号列表原顺序。

语义：紧迫度低的账号先用；用掉或重置后紧迫度自然变化，不需要额外指针也能轮转。

> 2026-12-29 调整：原先按「重置时间更早」单维排序，改为「重置近 × 已用高」的紧迫度，避免「重置早但几乎没用」的账号压过「快用尽且快重置」的账号。

### 4. 并发控制（账号尽量不并发）

- `MagpieService` 增加内存态在途计数 `inFlight: Map<accountKey, number>`（不落盘，热重载/重启清零）。
- `generate.js` 在 `fetchStream` 前 `beginAccountUse(account)`，在 `finally` 里 `endAccountUse(account)`（覆盖成功、失败、429、取消、流中断）。
- 选号时**优先选 `inFlight === 0` 的候选**：先按上面的排序键在空闲候选里取第一个；
  - 若所有候选都在途：允许退化——选在途数最少、再按 `priorityResetAt` 排序的第一个（保证请求不卡死），并在日志里记一行；
  - 不采用「排队等待」：DSH 的并行子代理/工具调用可能互相等待，排队有死锁和长尾延迟风险。
- 辅助请求（标题/压缩等 `purpose` 非空）同样计入在途并参与选号，避免绕过并发控制。

### 5. 失败换号与休息

- 候选顺序：`picked` 第一，其后按同一额度排序键排其它未休息账号，最后是休息中的（按恢复时间早的在前）——保持现有「全部失败才报聚合错误」的语义。
- 429/5xx 休息时长：**固定 30 分钟**（`REST_MS = 30 * 60 * 1000`），不再读取上游的 `resetAt` 或额度窗口的 `resetsAt`（用户 2026-12-29 决定：上游给的时间不可靠，统一 30 分钟）。
- **402 额度不足 / 429 余额不足文本**：`402` 视为额度不足；`429` 响应体命中余额不足措辞（`insufficient balance/credit/fund`、`credits exhausted`、`credit_balance_exhausted`、`quota exhausted`、`余额不足`、`欠费`、`请充值`、`额度不足`、`积分不足` 等）也按额度不足处理。两者同样换下一个账号重试并休息 30 分钟；聚合错误里显示「额度不足（402）」而不是「被限流」。
- 换号成功后更新 `serving` 与「当前账号」展示；`drain` / `rotate` 逻辑不变。

### 6. UI

- `MagpieView.tsx` 账号路由 Selector 增加 `quota` 项并作为默认：「额度优先（默认）：优先用额度窗口重置更早的账号，尽量同一账号不并发」。
- provider 详情弹窗显示当前选中的账号及原因（如「当前：xxx · 5 小时窗口 14:00 重置」）；`status()` 增加 `quotaPick`（或复用 `drains` 形状）供前端展示。
- 账号行已展示各窗口 `resetsAt`/已用比例，可补充「剩余」与「重置」文案，不改现有接口。

### 7. 兼容与边界

- 无 `usage` hook 的 provider（`usage: false`）：所有账号 `priorityResetAt = Infinity`，退化为「空闲优先 + 列表顺序」，等价于带并发控制的顺序轮询。
- 插件返回空 `windows` / 无时间字段：同上回退。
- 账号增删 / 模型勾选变化后 `rebuild` 重建路由，排序在下次选号时自动生效。
- 切换路由模式时清掉该 provider 的 `quotaPick`/drain 指针（与现有 `setRouting` 一致）。

### 待确认决策（已按建议实现，后续可调整）

1. 新模式的命名与默认值：新增 `quota` 并设为默认（保留 `drain`/`rotate`/`order`）。
2. 「账号不要并发」的口径：按「同一账号尽量不并发（每账号优先空闲、全忙时退化复用）」实现。
3. 额度刷新频率：60s（与 `accountUsage` 缓存一致）。

## 实现记录

- `lib/magpie/service.js`：新增 `quotaSignal` / `pickQuotaAccount` / `quotaCandidates` / `noteQuotaAccount` / `inFlight`（`beginAccountUse` / `endAccountUse` / `accountInFlight`）/ `refreshQuotaUsage`（60s 后台刷新，`start()` 里 5s 后首次 + 每 60s）；`rebuild` 默认路由改 `quota` 并合并为「账号轮询（额度优先）」；`setRouting` 接受 `quota`；`status()` 增加 `quotaPicks` 与 `inFlight`；`dispose` 清理计时器与在途表。
- `lib/magpie/generate.js`：`quota` 模式接入选号/候选；尝试循环用 `try/finally` 维护在途计数（覆盖成功、失败、取消、流中断）；429 无响应体 `resetAt` 时回退到阻塞窗口 `resetsAt`（上限 24h）；成功后 `noteQuotaAccount`。
- `lib/magpie/loader-host.js`：`normalizeUsage` 补齐 `resets` / `notRead`，与 magpie 官方 `Usage` 对齐。
  - 修复（2026-12-29）：`normalizeUsage` 里曾写成 `const u = raw && typeof u === "object" ? u : {};`，`u` 在初始化时自引用（TDZ），每次 `/cuckoo/magpie/usage` 都抛 `ReferenceError: Cannot access 'u' before initialization`，所有账号额度查询失败。改为判 `raw`；同时把 `normalizeUsage` 抽到 `lib/magpie/usage.js` 导出，新增 `scripts/test-magpie-usage-normalize.mjs` 覆盖正常返回 / 空值 / `resets` / `notRead` / 时间戳 / 非法枚举，防止回归。
- `src/client/MagpieView.tsx`：路由下拉新增 `quota`（默认）并显示「当前：xxx」；`client/client.js` 已重建。
- 测试：`scripts/test-magpie-quota-rotation.mjs`（11 组断言：重置早优先、用尽跳过、到重置回归、同重置时间剩余多优先、在途避让与全忙退化、无 usage/空 windows/失败回退、aside 不阻塞、候选顺序、resetSecs 换算、休息跳过）。

## 验收标准

- [ ] 一个 provider 有 ≥2 个账号时，账号路由 Selector 能看到 `quota`（额度优先）选项且为默认。
- [ ] 账号 A 的 5 小时窗口 14:00 重置、账号 B 的每日窗口次日 00:00 重置 → 选号优先 A；A 重置后自动轮到 B。
- [ ] 某账号阻塞窗口 `used >= 100` 且未到 `resetsAt` → 不被选中（除非全部不可用）。
- [ ] 插件无 `usage` / 无 `resetsAt` / 读取失败 → 回退到空闲优先 + 列表顺序，不报错、不阻塞。
- [ ] 并发两个请求：第一个选中账号 A 后，第二个优先选空闲的账号 B；所有账号都在途时退化到在途最少者，请求不卡死。
- [ ] 429/5xx 当次请求内按候选顺序换号并写休息；全部失败报聚合错误；`drain`/`rotate`/`order` 行为不变。
- [ ] `npm run build:client` 成功，`client/client.js` 一起提交；新增纯函数/选号逻辑有可复现的测试脚本。

发布：0.0.20

> 后续增强：额度优先（quota）支持可配置的「额度使用上限」（默认 80%，达到阈值即不再优先使用），见 [261229-o6npsf-magpie-quota-usage-limit.md](./261229-o6npsf-magpie-quota-usage-limit.md)。
