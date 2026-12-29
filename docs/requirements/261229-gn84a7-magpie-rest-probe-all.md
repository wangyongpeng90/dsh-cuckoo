---
id: 261229-gn84a7
type: feat
title: 一键测试所有休息中的账号（逐个探测、两次之间间隔等待）
status: done
branch: feat/261229-gn84a7-magpie-rest-probe-all
created: 2026-12-29
updated: 2026-12-30
---

## 背景

用户新需求（原话）：「再加个 一键 测试是否解除限制 , 但是每个账号测试时 都间隔 一段时间」。

- 已有能力（见 `docs/requirements/261229-22g7lg-magpie-rest-probe-bigger-detail.md`）：账号被 429 / 402 / 5xx 后进入休息态，账号行内提供「测试是否解除限制」按钮，点击后走 `POST /cuckoo/magpie/account/probe-rest`，由后端 `probeRest` 发一个 `maxTokens:16` 的 `ping` 判断限制是否解除。
- 现状：一次只能测一个账号。多个账号同时被限流时，用户需要逐个点按钮、等每个结果回来再点下一个；而且没有节奏控制，连点容易把探测请求密集地打到同一个 provider 的上游。
- 本次只改前端编排（复用现有后端 `probeRest` 与路由），不改后端探测语义、休息规则和其它功能。

## 目标

- 账号页（服务商详情弹窗「账号」页签）工具区在存在休息中账号时提供「一键测试休息账号」按钮；没有休息账号时不显示。
- 点击后按当前账号列表顺序（页面展示的 `orderedAccounts`）**逐个**对每个休息中的账号调用现有 `POST /cuckoo/magpie/account/probe-rest`，**两次探测之间等待固定间隔**，最后一个测完不再等待。
- 运行期间显示进度（「正在测试 2/5：<账号名>…」与间隔等待提示），完成后在工具区给出汇总（已解除 / 已不在休息 / 仍限流 / 其它 各几个），并刷新 `status.rests`：已解除账号的休息标记、按钮、休息环消失，仍限流的保留。
- 取消语义：关闭详情弹窗、切换 provider、重开详情或点「刷新用量」时中止尚未执行的账号探测，不再发后续请求；已发出的请求晚到后不再写提示/进度。
- 通用逻辑：只按账号列表与 `status.rests` 休息条目判断，不针对任何插件、provider、模型或错误措辞写特判；不引入新依赖；不改后端。

## 方案

### 纯逻辑模块：`src/client/magpieProbeAll.ts`

- `REST_PROBE_INTERVAL_MS = 3000`：**两次账号探测之间等待 3 秒**。理由：探测会向上游发真实请求（`maxTokens:16` 的 `ping`），对同一 provider 的多个账号连续发请求可能触发上游按账号或 IP 的频率限制，反而把账号继续推回 429；3 秒足够让一次轻量请求完成并错开上游窗口，同时 5 个账号的一键测试总耗时仍在可接受范围内（约 12 秒间隔 + 各次探测耗时）。不选更短（如 0.5–1 秒）是因为起不到错峰作用；不选更长（如 10 秒）是因为多个账号时用户等待过久、且单次探测本身已有 60 秒超时。
- `runProbeAll({ accounts, probe, sleep, isCancelled, onProgress, onResult, intervalMs })`：
  - 按 `accounts` 顺序逐个 `await probe(account)`；两次探测之间 `await sleep(REST_PROBE_INTERVAL_MS)`，**最后一个账号测完不 sleep**；
  - 每轮开始前与 sleep 结束后都检查 `isCancelled()`：已取消则不再调用 `probe` 或 `sleep`，汇总标记 `cancelled:true`；
  - 单次 `probe` 抛错只记为该账号 `other`，不中断后续账号；
  - `onProgress` 分两个阶段：`probing`（「正在测试 n/N：<账号名>…」）与 `waiting`（「已完成 n/N，等待 3 秒后测试下一个：<账号名>…」）。
- `classifyProbeResult(out)`：`ok:true && cleared:true` → `cleared`；`ok:true && cleared:false` → `unrestricted`（探测前已不在休息，如被其他请求解除，归「已不在休息」不算失败）；`limited:true` 或 `status===429` → `limited`；其余 → `other`。
- `probeAllSummaryText(summary)`：「已测试 N 个休息账号：已解除 a 个，已不在休息 b 个，仍限流 c 个，其它 d 个」；取消时「已取消测试：完成 x / N 个（…）」。
- `restingAccountKeys(accounts, restMap, now)`：按账号列表顺序取 `until > now` 的休息账号 key（与页面 `restingCount` 同口径），忽略过期/无效条目。
- 放在独立模块的原因：不依赖 React/Astryx，`node --test` 可直接导入并用假 `probe`/假 `sleep` 断言调用顺序、间隔、取消与分类，不真实等待、不访问网络。

### 前端：`src/client/MagpieView.tsx`

- 工具区（账号页控制区左侧，路由 Selector 与单账号状态之后）新增按钮 `一键测试休息账号`（`variant="secondary"`、`size="sm"`、`BeakerIcon`），只在 `restingKeys.length > 0` 时渲染；`isLoading={probeAll !== null}`，运行期间按钮自身 loading/禁用，单账号按钮 `isDisabled` 且 `doProbeRest` 在批量运行期间直接 return，避免并发跑两轮或与单账号探测互相覆盖提示。
- 进度与汇总放在控制区底部（`cuckoo-detail-probe-all`，`role="status"`）：运行中显示 `Spinner` + `probeAllProgressText`；完成后显示 `probeAllSummaryText`。
- 新增状态：`probeAll`（当前批次进度或 null）、`probeAllSummary`（最近一次完成/取消的汇总）。
- 取消令牌：`probeAllRunRef`（批次 id）+ `probeAllActiveRef`（是否有批次在跑）+ `probeRunRef`（单账号/批量在途探测令牌）。
  - `cancelProbeAll()` 递增令牌、清空 `probeAll`/`probeBusy`；由 `useEffect([providerDetail?.id])`（关闭弹窗 / 切换 provider / 重开详情）与 `openProviderDetail`（含点「刷新用量」）调用，同时清空 `probeAllSummary`；
  - 组件卸载的 `useEffect` 清理只让旧批次/在途探测失效，不写状态；
  - `runProbeAll` 的 `isCancelled`、`onProgress`、`onResult` 与 `finally` 都以 `probeAllRunRef.current === run` 判断是否仍是当前批次；取消后旧批次不再写任何进度/汇总；
  - `doProbeRest` 用 `probeRunRef` 令牌判断回包是否仍属当前探测：弹窗关闭/重开后晚到的回包不再写 `probeNote`/`probeBusy`。
- 结果提示复用单账号探测的同一套语义：`ok:true`（含 `cleared:false`「账号当前未被限制」）用后端 `message` 作为成功提示，其余用 `message || error` 作为失败提示；每完成一个账号就异步 `refreshStatus()`（不 await，避免拖慢下一个账号的间隔），让已解除账号的休息标记及时消失、429 刷新后的恢复时间及时更新。
- 顺序：传入 `restingKeys`（由 `orderedAccounts` 过滤得出，即当前页面展示顺序），在详情弹窗渲染时取快照；批量运行期间不重排、不追加中途新出现的休息账号。
- 与单账号按钮的关系：单账号「测试是否解除限制」保持原有行为（仍走 `doProbeRest` → `POST /cuckoo/magpie/account/probe-rest`）；批量测试只是按顺序多次调用同一接口，后端 `probeRest` 语义（2xx 解除休息并写回 `rests.json`、429 保持休息并把 `until` 刷新为 now+30min、其它保持休息不变）完全不变。
- 未改 `lib/`、`routes.js`、`service.js` 与主题；样式复用已有 token（`Spinner`、`Text`、`HStack`，无新增颜色/px/hex）；`cuckoo.css` 未改（新增的 `cuckoo-detail-probe-all` 仅作为选择器钩子，不依赖新样式）。

### 取舍

- 前端串行 + 间隔，而不是后端新增一个批量探测接口：用户需求是「每个账号测试时都间隔一段时间」，由页面在每次请求之间等待即可；复用现有路由，后端不感知批次，不引入新的并发/取消状态。代价是关闭弹窗后无法撤回已发出的单个探测请求（请求本身会自然完成，但结果不再写界面），这与单账号探测的取舍一致。
- 间隔放在 `runProbeAll` 内部用注入的 `sleep` 实现，而不是在 UI 里散落 `setTimeout`：便于纯逻辑测试验证「最后一个不等待」「取消后不再等待」。
- 不自动探测/轮询：仍然只在用户点击时发生。

## 验收标准

- [x] `src/client/magpieProbeAll.ts`：具名常量 `REST_PROBE_INTERVAL_MS = 3000`（非 0、≥ 2 秒，带理由注释）；`runProbeAll` 按顺序探测、两次之间 `sleep(间隔)`、最后一个不 sleep、取消标志后不再探测剩余账号、分类统计 `cleared / unrestricted / limited / other` 与取消汇总。
- [x] 新增 `scripts/test-magpie-rest-probe-all.mjs`（11 个用例）全部通过：顺序与间隔、单账号不 sleep、空列表、间隔中取消、开始前取消、全部成功/部分失败/已不在休息/单次异常分类、`classifyProbeResult`、进度与汇总文案、`restingAccountKeys`。
- [x] 账号页工具区仅在存在休息中账号时显示「一键测试休息账号」；点击后按账号列表顺序逐个 `POST /cuckoo/magpie/account/probe-rest`（`{provider, account}`），复用现有后端接口；运行期间按钮 `isLoading`、单账号按钮禁用，不能并发跑两轮。
- [x] 运行期间显示进度（「正在测试 1/2：acme@example.test…」「已完成 1/2，等待 3 秒后测试下一个：acme-b@example.test…」「正在测试 2/2：…」），完成后显示汇总（「已测试 2 个休息账号：已解除 1 个，已不在休息 0 个，仍限流 1 个，其它 0 个」）。
- [x] 两次探测请求的实际时间间隔 ≥ 约定间隔（允许少量调度误差）：无头验收实测 3531ms ≥ 3000ms − 200ms。
- [x] 完成后已解除账号的休息提示/按钮/休息环消失，仍限流账号的休息提示/休息环保留并显示「仍被限流…」提示；`status.rests` 刷新。
- [x] 批量测试后单账号「测试是否解除限制」仍正常；所有账号解除后「一键测试休息账号」按钮隐藏。
- [x] 间隔等待期间关闭详情弹窗：不再对下一个账号发请求；取消后重新打开详情不残留进度/汇总；`probeAllSummary` 在新批次/重开/切换 provider 时清空。
- [x] 无头浏览器验收 `node scripts/acceptance/build-react-browser.mjs && node scripts/acceptance/ui-magpie-view.mjs`：46/46 通过（原 38 条 + 新增 8 条批量/取消断言）；`ui-headless.mjs` 9/9 通过。
- [x] 全量 `node --test --test-timeout=30000 scripts/test-magpie-*.mjs`：140/140 通过（原 129 + 新增 11）。
- [x] `npm run build:client` 成功并提交 `client/client.js`；`docs/requirements/INDEX.md` 已补一行；`261229-22g7lg` 档案已补指向本档案的说明。
- [x] 通用性自查：无任何按插件名/provider id/模型 id/错误文案写死的特判；无新增依赖；未改后端路由/探测逻辑、主题、其它功能。

## 遗留风险

- 批量探测会依次向每个休息账号发一次真实上游请求（`maxTokens:16` 的 `ping`），会消耗极小额度并计入上游频率；间隔 3 秒只是降低连续触发上游限流的概率，不能保证上游不返回 429。
- 探测 429 时后端把该账号休息刷新为再 30 分钟，可能比原截止时间更晚（沿用既有固定 30 分钟规则），批量测试后界面会显示新的恢复时间。
- 关闭弹窗只能取消「尚未开始」的账号；已发出的当前探测请求会自然完成（后端可能已解除休息或刷新 `until`），只是结果不再写回已关闭的界面。
- 批次开始时取一次休息账号快照；运行期间若有账号被其他请求解除，仍会探测它并归入「已不在休息」，不会报错；运行期间新进入休息的账号不会加入本批次，需再次点击。
- 批量运行期间单账号按钮禁用；「刷新用量」会取消当前批次（视为重开详情）。

发布：0.0.20
