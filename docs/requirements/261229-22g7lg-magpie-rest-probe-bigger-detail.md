---
id: 261229-22g7lg
type: feat
title: 账号休息时手动测试是否解除限制，并把账号详情弹窗调大
status: done
branch: feat/261229-22g7lg-magpie-rest-probe-bigger-detail
created: 2026-12-29
updated: 2026-12-30
---

## 背景

用户新需求（原话）：「上游限流（HTTP 429）：使用频率超限，休息 30 分钟后会自动再试这个账号。 加一个 手动 测试 是否 解除限制的按钮 然后把整个 账号详情窗口 搞大点」。

- 现状：账号被 429 / 402 / 5xx 后，`lib/magpie/service.js` 的 `restRotatingAccount` 把 `{ until, status, error, at }` 写进 `rests.json`，`status()` 过滤出未过期的休息；前端 `MagpieView.tsx` 在账号行折叠时只有进度环悬停提示（`DetailUsageRing` 的 `note`），展开后才在 `cuckoo-detail-meta` 里看到「上游限流（HTTP 429）：使用频率超限，休息 30 分钟后会自动再试这个账号。」。用户看到这句提示时，只能被动等 30 分钟，无法手动确认限制是否已提前解除。
- 服务商详情弹窗（含账号 / 模型 / 高级设置三页签）当前 `width={820}`、`maxHeight="85dvh"`，在宽屏上偏窄，账号行、额度明细与模型网格显得拥挤。

## 目标

- 账号处于休息态时，在用户看到那句限流提示的位置（账号行内，始终可见，不需要先展开用量）旁边提供「测试是否解除限制」按钮；只有用户点击才发一次探测请求，不自动探测/轮询。
- 探测走真实对话同一套链路发一个极小请求（`maxTokens: 16` 的 `ping`，60s 超时）：成功则解除该账号休息并刷新界面；仍限流 / 其它错误则保持休息并给出明确提示。
- 通用逻辑：只按 provider / account / 模型 / 休息条目等通用数据结构判断，不针对任何插件、provider 或错误措辞写特判。
- 后续扩展：一键测试所有休息中的账号（逐个探测、两次之间间隔等待）见 `docs/requirements/261229-gn84a7-magpie-rest-probe-all.md`；本次的单账号按钮与后端 `probeRest` 语义被其直接复用，未改动。
- 把服务商详情弹窗调大（`width={1040}`、`maxHeight="90dvh"`），并保证窄视口不溢出、不出现横向滚动，三页签与账号行布局不被挤坏；不改导出/导入等其它弹窗尺寸。

## 方案

### 后端：`probeRest` + 路由

- `lib/magpie/rests.js`：新增 `REST_MS = 30 * 60 * 1000`，`generate.js` 改为从此处导入并继续 `export { REST_MS }`（对外导出不变）；`service.js` 也导入它。单独成模块避免 `service.js ↔ generate.js` 循环依赖，探测刷新休息时长与真实请求的固定 30 分钟规则同源。
- `lib/magpie/service.js`：
  - `restEntryOf(provider, account)` / `sameRestEntry(a, b)` / `clearRotatingAccountRest(provider, account)`：读取、比较、解除休息条目并写回 `rests.json`（该 provider 没有剩余休息时整组清掉）。
  - `restProbeModel(p, account)`：为探测挑选完整模型对象（`npm` / `apiId` / `url` 缺失时用 provider 的 `npm` / `api` 补齐）。顺序：`modelCache[account].models` → 该 provider 路由里的完整模型（账号自己的路由优先）→ 原始 provider 的 `configModels`（`normalizeModels` 归一）→ snapshot 的 `allModels` / `defaultModels`；账号目录声明过的模型 id 优先。
  - `probeRest(provider, account)`：校验 provider 与账号存在（不存在直接返回错误，不发请求）；无可用模型返回 `{ ok:false, cleared:false, error:'这个账号没有可用模型，无法测试' }`；否则调用现有 `testModelOnce`（`host.fetchStream` + `protocolForNpm` / `encodeRequest`，`maxTokens: 16`、内容 `ping`、60s AbortController 超时）。探测前后各取一次休息条目并比较，裁决如下：
    | 探测结果 | 休息状态处理 | 返回 |
    | --- | --- | --- |
    | HTTP 2xx，探测前在休息且条目未被改动 | 解除该账号休息，删除内存条目并 `writeRests` | `{ ok:true, cleared:true, status, message:'限制已解除，账号恢复可用' }` |
    | HTTP 2xx，探测前已不在休息 | 不写 `rests.json`，直接返回当前状态 | `{ ok:true, cleared:false, status, message:'账号当前未被限制，探测成功' }` |
    | HTTP 2xx，探测期间休息被其他请求解除 | 以最新状态为准（已是未休息），返回已解除，不写回旧休息 | `{ ok:true, cleared:true, status, message:'限制已解除，账号恢复可用' }` |
    | HTTP 2xx，探测期间休息被其他请求改写成新条目 | 不覆盖新休息 | `{ ok:true, cleared:false, status, message:'探测成功，但账号休息状态刚被其他请求更新，以最新状态为准' }` |
    | HTTP 429，条目未被改动且探测前在休息 | 保持休息，`until` 刷新为 `now + REST_MS`（固定 30 分钟）、`error` 更新为本次响应，写回 `rests.json` | `{ ok:false, cleared:false, limited:true, status:429, error, message:'仍被限流，休息 30 分钟后会自动再试这个账号', rest }` |
    | HTTP 429，条目已被其他请求改动，或探测前本就未休息 | 不覆盖、不新增休息 | 同上（`message` 说明以最新状态为准）或保持未休息 |
    | HTTP 402 / 5xx / 其它 4xx / 网络错误 / 响应格式错误 | 保持休息完全不变（不清除、不改 `until` / `error`） | `{ ok:false, cleared:false, [limited], status?, error, message, rest }` |
  - 取舍：探测失败绝不清除休息（一次网络抖动不能把账号提前放回轮询）；429 刷新 `until` 沿用固定 30 分钟规则，不读上游给的恢复时间；探测不写入用量账本、不改变轮询指针/会话粘性。
- `lib/magpie/routes.js`：新增 `POST /cuckoo/magpie/account/probe-rest`，body `{ provider, account }`，透传 `svc.probeRest(String(body.provider || ''), String(body.account || ''))`；原有路由不变。

### 前端：休息提示 + 手动探测按钮

- `src/client/MagpieView.tsx`：
  - 新增 `probeBusy` / `probeNote` 状态与 `doProbeRest(providerId, account)`：点击后 `POST /cuckoo/magpie/account/probe-rest { provider, account }`；`ok:true` 时显示后端 `message`（「限制已解除，账号恢复可用」）并 `refreshStatus()` 让 `status.rests` 刷新、休息标记与按钮消失；仍限流/其它错误时显示后端 `message || error` 并同样 `refreshStatus()`（429 可能刷新了截止时间），休息标记保留。换 provider / 重开详情时清空探测提示。
  - 账号行（`ListItem` label 内，`cuckoo-detail-account-line` 下方）在 `rest` 非空时始终渲染 `.cuckoo-detail-rest` 这一 `HStack`：`Text`（`restReason(rest.error) · restText(until)`，原始 `error` 放 `title`）+ `Button label="测试是否解除限制" variant="secondary" size="sm" icon={<Icon icon={ArrowPathIcon} size="sm" />}`，`isLoading={probeBusy === a.key}`。展开用量后不再重复显示同一句休息提示（原 `cuckoo-detail-meta` 里的 `restLine` 移除，仅保留封禁状态与用量元信息），避免重复。
  - 探测结果提示渲染在账号行内 `.cuckoo-detail-probe-note`（`role="status"`）：成功用主文字色，失败用次要文字色，文案来自后端。
  - 服务商详情 `Dialog`：`width={820}` → `width={1040}`，`maxHeight="85dvh"` → `maxHeight="90dvh"`。仅改这一个弹窗，导出/导入/登录/模型编辑/确认等弹窗尺寸不动。
- `src/client/cuckoo.css`：仅加 `.cuckoo-detail-rest`（`row-gap: var(--spacing-1)`，提示 `flex: 1 1 16rem; min-width: 0` 允许换行、按钮 `flex: none`）与 `.cuckoo-detail-probe-note`，全部 token，无硬编码 hex/px；沿用 `@container cuckoo-account` 原有窄屏换行规则。
- 宽屏适配核查：调宽后额度明细 `.cuckoo-quota-parts` 的 `auto-fit` 网格在宽容器下计算为 3 个有宽度轨道 + 1 个 `0px` 空轨道（浏览器 `auto-fit` 折叠空轨的正常行为），视觉仍为三项并排、无空白列；未改该网格 CSS。原验收里按 `gridCols.split(' ').length === 3` 计数的断言改为只统计 `parseFloat > 0` 的轨道。

### 验收数据（无头 Chrome，mock 路由）

- 1280×900 窗口（视口 1264×805）：详情弹窗 `width=1040`、`height=645`，`left=112`、`right=1152`、`top=80`、`bottom=725`，`maxHeight` 计算值 724.5px（90dvh），`dialog.scrollWidth = clientWidth = 1040`，账号面板无横向溢出。
- 窄视口：1100 → 弹窗宽 1040（left 30 / right 1070）；860 → 828（left 16 / right 844）；700 → 668（left 16 / right 684）；375 → 343（left 16 / right 359）。四档均不溢出视口、`documentElement.scrollWidth <= innerWidth`、弹窗与账号行无横向滚动。
- 导出/导入弹窗仍为原宽度 660，40 条时中间列表滚动与固定头部/底部断言保持通过。

## 验收标准

- [x] `POST /cuckoo/magpie/account/probe-rest` 存在且只接受 POST，透传 `{ provider, account }`；原有路由不变。
- [x] 2xx：解除该账号休息并写回 `rests.json`，`status().rests` 不再包含该账号，其他账号 / provider 休息保留；新 service 实例读回后不再休息。
- [x] 429：保持休息，`until` 刷新为 `now + REST_MS`、`error` 更新为本次响应，返回 `cleared:false` 与「仍被限流…」提示。
- [x] 5xx / 402 / 其它 4xx / 网络错误：保持休息完全不变，不清除、不改 `until`/`error`，返回错误信息。
- [x] 未在休息的账号允许探测并直接返回当前状态，不凭空写 `rests.json`、不新增休息。
- [x] 边界：provider / 账号不存在、没有可用模型时不发请求、不改休息；模型选择顺序 `modelCache → 路由模型 → configModels → allModels` 并补全 `npm`/`apiId`/`url`。
- [x] 探测期间休息被其他请求解除 / 改写：以最新状态为准，不覆盖。
- [x] 前端：休息账号行（未展开用量）显示 429 限流提示与「测试是否解除限制」按钮；点击请求体 `{provider, account}`、进行中 `isLoading`；仍限流显示提示并保留休息；解除后 `status.rests` 刷新、提示/按钮/休息环消失并显示「限制已解除」；不自动探测/轮询。
- [x] 详情弹窗 `width={1040}`、`maxHeight="90dvh"`；1280 / 1100 / 860 / 700 / 375 视口实测不溢出、无横向滚动；三页签与账号行布局正常；其它弹窗尺寸未改。
- [x] 新增 `scripts/test-magpie-rest-probe.mjs`（8 个用例）通过；`node --check` 改动 lib 文件通过。
- [x] `node scripts/acceptance/build-react-browser.mjs && node scripts/acceptance/ui-magpie-view.mjs` 38/38 通过；`ui-headless.mjs` 9/9 通过。
- [x] `npm run build:client` 成功并提交 `client/client.js`。
- [ ] 全量 `node --test --test-timeout=30000 scripts/test-magpie-*.mjs`：128/129 通过；唯一失败 `scripts/test-magpie-ledger-generalize.mjs:110`（`recordUsageLedger` 次日换日用例）为既有日期依赖问题（用例写死 2026-12-29/30 的北京时间，本机系统时钟已是 2026-12-30，`recordUsageLedger` 首次写入时 `ensureLedgerDay` 已把状态记为 12-30，次日换日返回 false），与本次改动无关，未顺手修改。

## 遗留风险

- 探测会发一次真实上游请求（`maxTokens: 16` 的 `ping`），会消耗一次极小额度并计入上游频率；仅在用户点击时发生。
- 探测 429 时把休息刷新为再 30 分钟，可能比原截止时间更晚；这是沿用固定 30 分钟规则的结果，界面会显示新的恢复时间。
- 账号若没有任何模型信息（`modelCache`、路由、`configModels`、`allModels`/`defaultModels` 皆空），只能返回「这个账号没有可用模型，无法测试」，不会回退读用量；如后续需要可再扩展。
- 探测请求不走重试链、不写用量账本，也不改变轮询指针；若探测 2xx 后紧接着真实请求仍 429，会按原逻辑重新进入休息。

发布：0.0.20
