---
id: 261229-k7m2qx
type: fix
title: Magpie 加载器生命周期错误自动重试（最多 5 次）
status: done
branch: fix/261229-k7m2qx-magpie-loader-stopped
created: 2026-12-29
updated: 2026-12-30
---

> 后续变更（2026-12-29）：重试控制已迁移到 cuckoo 自身（每账号初始 1 次 + 最多 5 次重试后切换下一个账号；流式中途失败仍借 DSH `llm-retry` 整步重跑，但由 cuckoo 链状态控制预算）；`MAGPIE_LOADER_UNAVAILABLE` 不再是 DSH 可重试 code，DSH policy 只重试 `MAGPIE_STREAM_RETRY`。本档案保留当时的设计/调研与验收记录，最新行为见 `docs/requirements/261229-8m2k4p-magpie-stream-retry.md`。

## 背景

用户反馈：对话中出现「Magpie 插件加载器已停止 / 未运行」这类错误，实际上是我们插件自身热重载打断在途请求造成的；用户要求「是我们插件的问题 那么就进行重试 5 次，5 次均不成功 那么 就像现在的表现一样」。

### 根因证据

- `lib/index.js` 的 `fs.watch(lib/)` 防抖 250ms 后执行 `swap()`：先 `await current.dispose()`，再 `installNew()`（重新构建并 import 新一代 `lib/app.js`）。
- 旧一代 disposer 调 `MagpieService.dispose()`：`disposed = true` → `host.stop()` → 清空 `setMagpieSnapshot({ providers: {}, routes: {} })` → `current = null`。`lib/magpie/host.js` 的 `stop()` 设 `stopped = true`、触发 `_onStartReject` 并 `failAll(new Error("magpie 插件加载器已停止"))`，所有在途 `fetchStream` 立刻 reject。
- 新一代 `startMagpie()` 在 `await service.start()` **之前**就把 `current` 指向新 service；但 `ready` 要等异步 `refresh()`（spawn loader → load 插件 → 查 providers → 拉各账号模型列表 → `rebuild`）完成才为 `true`，`service.js` 注释实测约 14s。窗口期内 `magpieRoute(provider)` 会暂缺，`getMagpieService()` 可能为 `null` 或拿到 `ready=false` 的新 service。
- 会话记录实测：4 次「magpie 插件加载器已停止」都发生在**流式输出中途**（DSH 已收到 `block-start reasoning` + 约 195 个 reasoning delta 后才 `finish error`），不是首包之前。
- 另有 13:33–13:35 加载器构建损坏时，13 个账号全部立即失败：`generate.js` 把每个账号的加载器错误当作普通账号异常，先 400ms 同账号短重试，再逐个账号轮询，最后包成 `所有 Magpie 账号都请求失败，已依次尝试 13 个账号：...`（错误分类失真的表现）。
- 现状里这些错误是普通 `Error`，DSH 归一成 `failure.code = UNKNOWN`；`lib/provider.js` 的 `providerRetryPolicy()` 返回 `undefined`，虽然 DSH 默认 normal policy 最多重试 5 次，但只重试 `EMPTY_RESPONSE / INVALID_TOOL_ARGUMENTS / RATE_LIMIT / SERVER / TIMEOUT / TRANSPORT`，不会重试 `UNKNOWN`。

### DSH 0.4.0-rc.1 重试机制调研（只读 asar：`C:/d/DevelopmentTools/dsh/resources/app.asar`）

结论：DSH 自带 `@deepseek-ai/dsh-llm-retry`，且在 `dsh-base/cordis.patch.yml` 默认挂载（当前 desktop profile 的 `cordis.patch.yml` 未禁用它）。它能在 agent loop 步骤边界对失败请求**整步重跑**，安全覆盖流式中途失败：

1. **策略捕获与形状（关键契约）**：`@deepseek-ai/dsh-llm/lib/index.js` 的 `LlmRuntime.prepareRoutes()` 在 `registerAdapter()` / `handle.replace()` 时对每个 provider 调 `adapter.providerRetryPolicy(provider) ?? resolveRetryPolicy(undefined)`，结果捕获进该 provider 的 registration；`prepareCall` 把 `registration.retryPolicy` 放进 `preparedCall`。即：`providerRetryPolicy()` 的返回值被**直接当作已解析的 `ResolvedRetryPolicy`** 使用，DSH 不会对它再调用 `resolveRetryPolicy`（只有返回 `undefined` 时才用 `resolveRetryPolicy(undefined)`）。`resolveRetryPolicy` 负责把配置形状 `{ mode, maxRetries, retryableCodes, backoff: { initialDelayMs, maxDelayMs, jitterRatio } }` 解析成扁平的 `{ mode, maxRetries, retryableCodes, initialDelayMs, maxDelayMs, jitterRatio }`（`ResolvedNormalRetryPolicy extends ResolvedRetryBackoff`）；`dsh-llm-retry` 的 `localDelay(config, retry, random)` 与 `retryPolicyKey(policy)` 直接读顶层扁平字段。若把配置形状（带 `backoff` 嵌套）直接返回，运行时 `initialDelayMs * 2 ** exponent` 为 `NaN`、`delayMs` 为 `NaN`，`setTimeout(NaN)` 立即触发，退避完全失效——所以 `MAGPIE_RETRY_POLICY` 必须是 ResolvedRetryPolicy 扁平形状。`providerRetryPolicy` 的返回值在注册/替换时生效，不是每次请求动态重查；本实现返回静态常量，所以每次注册/替换都一致。
2. **normal mode 语义**：`retry-policy.js` 默认 `maxRetries = 5`（初始失败后最多再重试 5 次，总请求最多 6 次），`retryableCodes` 可自定义（schema 允许任意非空字符串 code）；`maxRetries` 是「重试次数」而不是「总尝试次数」。`llm-retry` 在 `agent/request-finish` waterfall 上判定：`failure.code ∈ retryableCodes` 且 `previousRetry < maxRetries` 才追加 `llm/retry`、等退避、追加 `llm/retry-started`，返回 `{ kind: "retry" }`；否则交回下游。`always` mode 无重试上限并会重试一切失败，不符合「只重试插件自身生命周期错误、最多 5 次」。
3. **流式中途失败是安全的**：`@deepseek-ai/dsh-agent-loop/lib/index.js` 的 `step()` 收到 `action.kind === "retry"` 时，把失败尝试连同已有流 settle 为 `assistant/attempt`（**不是** `assistant/message`，不进模型可见历史），然后在同一个 turn/step 里 `continue`，重新 `prepareRequest`（重新选 adapter/policy）并重跑请求。`dsh-llm-retry` README 明确：失败分片绝不进入派生消息，重试基于同一份持久历史重建请求。
4. **UI 丢弃半截输出**：`@deepseek-ai/dsh-client-ui-chat/src/client/conversation-nodes/assistant.ts` 在收到 `llm/retry` 时把 `assistant-step` 状态重置为 `initialState`（清掉已渲染的半截 block/reasoning）；`retry.ts` 把同一 `retryId` 的尝试渲染成重试链。最终错误由 `failureMessage(node.failure.message, node.failure.code, t)` 展示，未知 code 直接用 message。
5. **错误 code 保留**：`@deepseek-ai/dsh-llm/lib/types/adapter-failure.js` 的 `normalizeLlmFailure()` 只在 `error.code` 与 `error.failure.code` 是 own data property 且相等时才采用 `error.failure` 快照，否则普通 `Error` 变 `UNKNOWN`。这与 `generate.js` 已有的 `asContextOverflow` 打 `CONTEXT_WINDOW_EXCEEDED` 的约定一致。
6. **重试预算按会话持久化**：`llm-retry` 把重试次数写进 `llmRetry` session projection，键为 `[provider, policyKey]`，在 `step/start` 或 `turn/end` 时重置；取消（`signal.aborted`）或插件释放会中止退避，不再重试。
7. **直连 `ctx.llm.stream()` 不重试**：`llm-retry` 只挂在 agent loop 的 `agent/request-finish` 上；标题/摘要等非 agent 步骤的直连调用仍只尝试一次（只能受益于本次新增的入口 ready 等待，没有 5 次重试）。

## 目标

- 只对「我们插件自身的加载器生命周期错误」重试：加载器已停止 / 未运行（含 `：...`）/ 已退出 / 启动后立即退出 / 输入流已关闭 / 进程错误 / 启动失败 / 无法启动，`Magpie 插件服务未启动`，以及热重载窗口期 route 暂缺导致的 `未知的 Magpie 插件路由：...`。
- 最多重试 5 次：**初始尝试 1 次 + 最多 5 次重试（总请求最多 6 次）**，与 DSH `normal mode` 的 `maxRetries: 5` 语义一致；5 次重试均不成功时仍以错误结束（不吞错、不无限重试、不静默成功），文案仍是加载器/服务/路由的现有错误文案。
- 重试前等待新一代 Magpie service 真正就绪：非空、`!disposed`、`ready === true`、`magpieRoute(provider)` 可用、host 子进程可用；旧代（已 dispose/stopped）绝不复用；等待有上限、可被用户取消。
- 不改变正常请求、账号轮询规则（quota/drain/rotate/order）、429/5xx/402 休息、上下文超限压缩、400ms 同账号短重试与换号逻辑；成功重试后按新代 service/route 正常记 serving / rotation / quota / usage ledger。
- 加载器错误不再进入「依次尝试 13 个账号」的 failover 耗尽，也不把错误算到账号休息上。
- 补单元测试、需求档案与索引；不 push、不合并 dev、不动主 worktree / 运行中 DSH profile。

## 方案

### 1. 重试放在 DSH provider 层（选中）

在 `lib/provider.js` 的 `adapterInstance()` 中，`providerRetryPolicy(provider)` 对 `isMagpieProvider(provider)` 返回 `MAGPIE_RETRY_POLICY`，其他路由仍返回 `undefined`（维持 DSH 默认策略）。

```js
export const MAGPIE_RETRY_POLICY = {
  mode: "normal",
  maxRetries: 5,
  retryableCodes: ["MAGPIE_LOADER_UNAVAILABLE"],
  // ResolvedRetryPolicy：退避字段必须扁平在顶层（DSH 不会对 providerRetryPolicy 返回值调用 resolveRetryPolicy）
  initialDelayMs: 1000,
  maxDelayMs: 4000,
  jitterRatio: 0.1,
};
```

注意这里**不能**写成 provider 配置/schema 里的 `backoff: { initialDelayMs, maxDelayMs, jitterRatio }` 嵌套形状：`providerRetryPolicy()` 返回的不是配置输入，而是已解析策略。`llm-retry` 的 `localDelay` 直接做 `Math.min(config.initialDelayMs * 2 ** exponent, config.maxDelayMs)` 并按 `jitterRatio` 抖动、`retryPolicyKey` 也直接读这些顶层字段；带 `backoff` 嵌套会得到 `NaN` 延迟（`setTimeout(NaN)` 立即触发），1s 初始退避与避开 `NO_ADAPTER` 窗口的设计全部失效。测试用与 DSH 相同的 `localDelay` / `retryPolicyKey` 公式锁定了扁平契约（retry=1 约 900–1100ms、retry>=3 封顶 4000ms 内、策略键无 `undefined`）。

`lib/magpie/retry.js` 负责分类与打标：仅当错误来自 host 边界（`service.host.fetchStream` / `first iterator.next()` / 读错误正文 / 流式 chunks）且文案命中加载器生命周期模式时，才设置 `error.code = "MAGPIE_LOADER_UNAVAILABLE"` 与 `error.failure = Object.freeze({ message, code })`，满足 DSH `normalizeLlmFailure` 的 own-property 约定。

**为什么不在 `generate.js` 内部重试**：实测故障发生在已向 DSH yield 分片之后。生成器内部重新请求会再次 yield `block-start` / delta（重复输出、index 冲突）或需要伪造收尾，破坏 DSH 流协议；而且换号重试会重复走账号轮询。DSH 的 `llm-retry` 明确为「失败步骤整步重跑」设计：失败尝试只记 `assistant/attempt`、UI 收到 `llm/retry` 重置半截输出，模型历史与最终消息都不含失败分片。

**为什么不选 `always` mode**：无重试上限且会重试所有失败（含 4xx/上下文/配置错误），与「最多 5 次、只重试插件自身问题」冲突。

**为什么不复用 `TRANSPORT` 等默认 code**：语义不准，且默认 code 集合可能误伤以后新增的上游错误；用专属 code + 只含它的 `retryableCodes`，行为边界最清晰（策略键也稳定）。

### 2. 错误分类规则

重试（`MAGPIE_LOADER_UNAVAILABLE`）：

- `magpie 插件加载器已停止`
- `magpie 插件加载器未运行` / `magpie 插件加载器未运行：...`
- `magpie 插件加载器已退出（code ...）` / `magpie 插件加载器启动后立即退出（code ...）`
- `magpie 插件加载器输入流已关闭：...` / `magpie 插件加载器进程错误：...` / `magpie 插件加载器启动失败：...` / `无法启动 magpie 插件加载器：...`
- `Magpie 插件服务未启动`（含等待新代就绪超时且无 service 时）
- `未知的 Magpie 插件路由：...`（热重载窗口期 route 暂缺；超时后仍按此文案报错）
- 等待超时按当前状态映射的现有文案：host 已停止 → `magpie 插件加载器已停止`；host 子进程不在 → `magpie 插件加载器未运行`；service 在但 refresh 未完成 → `Magpie 插件服务未启动`

不重试（保持现状）：

- 上游 HTTP 4xx/5xx、429、402、上游业务/网络异常、`fetch 失败`、`magpie 插件没有返回响应`、`magpie 插件响应格式错误`；
- `magpie 插件调用超时：<method>`：这是控制面请求（load/providers/models 等）超时，可能是慢插件/网络，不是明确的加载器生命周期状态，宁可不重试；流式 fetch 本身没有这个超时；
- 上下文超限（`CONTEXT_WINDOW_EXCEEDED`，交给 compaction-basic）；
- 用户取消（`AbortError` / `signal.aborted`）；
- 上游 in-band 错误文本碰巧与加载器文案相同：只在 host 边界打标，`translateStream` 抛出的错误不按 message 再分类（测试覆盖）。

匹配从 message 开头锚定，避免 `上游 HTTP 500：...加载器...` 之类文本误判。

### 3. 加载器错误不进入账号轮询耗尽

`lib/magpie/generate.js` 在以下位置识别并打标后直接抛出：

- 入口等待超时 → 按当前状态抛 `notReadyError`；
- 账号循环首次 `iterator.next()`（含 `fetchStream`）的 catch：**先于** 400ms 同账号短重试与 `attempts.push` 判断加载器错误；命中则立即 `throw`，不换号、不写 rest、不产生 `exhaustedError`；
- 读非 2xx 错误正文时加载器 lifecycle 错误：不再被 `catch (_)` 吞掉当成上游 HTTP 错误，直接上抛交 DSH 重试；非加载器读错误仍按原逻辑忽略；
- 200 后流式阶段：只有直接来自 `host.fetchStream` 的 `iterator.next()` 失败才打标（`chunks` 生成器内），`translateStream` 抛出的上游错误保持原逻辑（仅上下文超限特判）。

`finally` 里的 `endAccountUse` 仍会执行，在途计数归零。

### 4. 重试前等待新一代 service 就绪

`waitForMagpieReady(provider, options)`（`lib/magpie/retry.js`）在每次 `magpieGenerate` 进入时调用（首次请求和 DSH 的每次重试都会经过）：

- 每次轮询重新调用 `getMagpieService()` / `magpieRoute(provider)`，不缓存旧 service、不用固定 sleep；
- 就绪条件：非空、`disposed !== true`、`ready === true`、`magpieRoute(provider)` 存在、`host` 未被 stop 且 `host.child` 存在；
- 单次等待上限 `READY_WAIT_MS = 3000ms`，轮询间隔 `READY_POLL_MS = 150ms`；等待期间 `signal` 取消立刻抛 `AbortError`（不打加载器 code）；
- 超时返回 `{ ready: false, service, route }`，`notReadyError` 按当前实际状态给出既有文案并打码，交给 DSH 下一次重试；
- 正常请求首次轮询即通过，不 sleep、无额外延迟；
- 旧代（已 dispose/stopped）绝不返回/触发；
- **同一代 service 的 host 崩溃但 service 未 dispose**（`host.child == null && host.ready == null && !host.stopped`）：调用 `service.refresh()`（`refresh()` 在 `!host.child` 时会 `host.start()` 重启并重新 rebuild），先把 `service.ready` 置回 `false`（否则旧 `true` 会在 host 重新 spawn 后被误判就绪），并用 `RESTART_COOLDOWN_MS = 5000ms` 冷却避免并发请求/连续重试重复排队整轮 load。`disposed` 的旧代不触发；`host.ready` 是 rejected Promise 的启动失败不尝试 refresh（refresh 也会直接返回同一个 rejected Promise）。

总等待上限：每次 attempt 最多 3s + normal mode 退避 1s/2s/4s/4s/4s（±10% 抖动），最坏约 30–33s（含首次入口等待）；实测热重载 ~14s，可在前 4 次重试内等到新代 ready。

### 5. 5 次计数与耗尽表现

- 计数由 DSH `normal mode` 的 `maxRetries: 5` 执行：第 1 次是初始请求，失败后最多再重试 5 次（总请求 6 次）；第 5 次重试仍失败时 `llm-retry` 不再返回 retry，agent loop 以最后一次失败结束 turn。
- 生成器内部**没有**额外重试循环，不会出现 5×5 的放大；等待新代超时算作该次 attempt 的失败，由 DSH 按同一预算调度下一次。
- 耗尽后文案仍是最后一次 attempt 的加载器/服务/路由现有错误文案；与改动前相比，`turn/end.reason.failure.code` 从 `UNKNOWN` 变成 `MAGPIE_LOADER_UNAVAILABLE`（更明确，UI 对未知 code 仍直接显示 message），不会静默成功或吞错。
- `llm-retry` 的重试事件（`llm/retry` / `llm/retry-started`）写入会话，重试链在 UI 的 process 分组可见；用户取消时立即停止重试。

### 6. 账号轮询与记账一致性

- 重试是重新进入 `magpieGenerate`：每次重新 `getMagpieService()`、`magpieRoute(provider)`，拿到新代 route 对象；后续用新 route 的 `providerId/account/accounts/models/model.apiId` 发请求。
- 成功的重试按原逻辑调用 `noteSessionUse`、`noteRotatingAccount` / `noteDrainAccount` / `noteQuotaAccount` / `noteServingAccount`，usage 经 `recordUsageLedger` 记到实际回答的 provider/account/model；测试验证了 serving 与 usage.jsonl 落在新代 service 上。
- head 成功后仍按原逻辑立即记 rotate/drain/quota/serving（未改动既有语义）：若 stream 中途因加载器失败，重试会重新选号——新代 `sticks` 是内存态会重新选号（rotate 可能落到不同账号），`drains.json` 落盘保持当前账号，`quota` 按紧迫度/空闲重选；最终 serving 以成功 attempt 为准。
- 若失败 attempt 已 yield 过 usage 分片，ledger 会记录该次；重试成功后的 usage 再记一次——两次上游请求都可能已计费，按实际 usage 分别入账，不额外去重。
- 429/5xx/402 休息、400ms 同账号短重试、账号失败换号、上下文超限压缩均保持既有逻辑；测试覆盖。

### 7. 涉及文件

- `lib/magpie/retry.js`（新增）：生命周期错误分类/打标、`MAGPIE_RETRY_POLICY`、`waitForMagpieReady`、`notReadyError`。
- `lib/magpie/generate.js`：入口等待新代；host 边界错误打标；加载器错误短路账号轮询/400ms 重试/休息；流式 chunks 打标并保护已打标错误；`magpieGenerate` 增加仅单测使用的可选 `overrides` 参数（生产调用不传，向后兼容）。
- `lib/provider.js`：`providerRetryPolicy(provider)` 只给 Magpie 路由返回策略。
- `scripts/test-magpie-loader-retry.mjs`（新增）：14 项测试（见验收）。
- `docs/requirements/261229-k7m2qx-magpie-loader-stopped.md`、`docs/requirements/INDEX.md`。

### 8. 被否方案 / 残余风险

- **否：generate.js 内部重试（含已 yield 后重放）**——重复 block/delta 或破坏 DSH 流协议；只有未 yield 前才能安全重放，而实测故障在流式中途。
- **否：把 `magpie 插件加载器已停止` 改为正常 `finish` 收尾**——会把半截回答当成功（丢内容/误导用户），且新代未必就绪；改动 dispose 语义范围更大。
- **否：热重载时保留旧代继续服务（不立即 failAll）**——与旧代 loader 已被 kill、snapshot 清空、新代 rebuild 的现状冲突，需要重做换代协议，超出本次范围。
- **残余风险 1（NO_ADAPTER 窗口）**：`swap()` 先注销旧 adapter 再构建/import 新代并 `restoreCarryOver()` 注册新 adapter。若 DSH 重试恰好落在该窗口，`prepareCall` 拿不到 adapter（`NO_ADAPTER`）就没有 provider policy，`llm-retry` 不会重试。已用 `initialDelayMs = 1000ms` 给注册留时间降低概率；该窗口本身不在 provider 层可重试范围内。
- **残余风险 2（永久损坏/路由被删）**：loader 一直起不来或 route 永远不出现时，每次 attempt 等满 3s、5 次重试后约 30s 才报错（可接受的有界等待；不会无限挂住）。
- **残余风险 3（直连 llm.stream 消费方）**：标题/摘要等不经过 agent loop 的请求不走 `llm-retry`，只有入口 ready 等待；热重载期间可能等 3s 后失败一次，不会自动重试 5 次。
- **残余风险 4（最终失败文案）**：如果 5 次重试期间新代一直没 ready，最终 turn error 是最后一次按当前状态生成的现有文案（如 `Magpie 插件服务未启动` / `未知的 Magpie 插件路由：...`），不一定是首次的 `magpie 插件加载器已停止`；仍属同一类加载器错误且 `code = MAGPIE_LOADER_UNAVAILABLE`。
- **未做真实 DSH 桌面热重载验收**：本次子任务按约束不修改主 worktree / 不重启运行中 DSH，DSH 行为依据 asar 0.4.0-rc.1 源码核对 + 单测模拟；真实热重载集成验证留给 lead/后续在部署环境确认。

## 验收标准

- [x] 分类器只把加载器生命周期错误标为可重试；`上游 HTTP 4xx/5xx/429`、`所有 Magpie 账号...` 聚合错误、`magpie 插件调用超时`、`fetch 失败`、`没有返回响应`、`响应格式错误`、上下文超限、AbortError、`signal.aborted`、含加载器字样的上游文本均不重试（单测「分类」「上游异常/429/上下文超限…」）。
- [x] 打标后 `error.code` 与 `error.failure.code` 一致且为 own data property，符合 DSH `normalizeLlmFailure` 契约；`providerRetryPolicy` 只对 Magpie 路由返回 ResolvedRetryPolicy 扁平形状 `{ mode:"normal", maxRetries:5, retryableCodes:["MAGPIE_LOADER_UNAVAILABLE"], initialDelayMs:1000, maxDelayMs:4000, jitterRatio:0.1 }`（无 `backoff` 嵌套；用 DSH 同款 `localDelay`/`retryPolicyKey` 公式验证 retry=1 约 900–1100ms、retry>=3 ≤4000ms、策略键无 `undefined`），其他路由仍为 `undefined`（单测「DSH 失败码保留」「重试策略」）。
- [x] 初始请求流式中途遇到 `magpie 插件加载器已停止`：已 yield 半截 reasoning 后错误带专用 code，不在 generate.js 内重跑；随后旧代 dispose、新代从 null → ready=false → route 暂缺 → ready=true 就绪，重试成功只输出新代内容，且新代 serving/usage ledger 正确记账（单测「流式中途失败…」）。
- [x] 等待新代：依次跳过 null、disposed 旧代、ready=false、route 暂缺、host 不可用，直到全部就绪；旧代绝不返回/不触发 refresh（单测「等待新代」「同一代 host 崩溃…」）。同一代 host 中途崩溃时重试入口触发 `refresh()` 重启并等 ready 后请求成功（单测「同一代 host 中途崩溃…」）。
- [x] 等待有上限（单次 3s）、用户取消立即抛 AbortError 且不打加载器 code；入口 route 暂缺超时抛出 `未知的 Magpie 插件路由：...` 并打 code、不发请求（单测「等待超时」「等待中用户取消」「入口等待…」）。
- [x] 5 次重试耗尽：模拟 DSH normal mode 判定，初始 1 次 + 5 次重试 = 6 次后停止，最终错误仍是加载器错误文案/code；服务一直未 ready 时同样 6 次后停止，总等待有上限（单测「连续 5 次失败后按原错误失败」）。
- [x] 13 个账号路由遇到加载器错误：只请求首个账号 1 次即上抛，不进入 400ms 重试/换号，不产生 `所有 Magpie 账号都请求失败…`，不写 rest，在途计数归零（单测「13 个账号…」）。
- [x] 429 休息、上下文超限 `CONTEXT_WINDOW_EXCEEDED`、上游普通异常的同账号 400ms 重试 + 换号成功均保持原行为（单测「上游异常/429/上下文超限…」）。
- [x] 正常请求 ready 时入口等待首轮即返回、不 sleep、不发额外请求（单测「正常请求」）。
- [x] 逐个 `node --check` 检查 `lib/magpie/retry.js`、`lib/magpie/generate.js`、`lib/provider.js`、`scripts/test-magpie-loader-retry.mjs` 均通过；`git diff --check` 通过。
- [x] `node --test scripts/test-magpie-loader-retry.mjs scripts/test-magpie-usage-normalize.mjs scripts/test-magpie-quota-rotation.mjs scripts/test-magpie-account-import.mjs`：30 项全部通过（新增 14 + 既有 16）。
- [x] 需求档案与 `docs/requirements/INDEX.md` 已补；注释写明为什么与档案 id。
- [ ] 真实 DSH 桌面/运行中 profile 的热重载集成验证（需在部署环境由 lead/用户验证；本子任务未触碰主 worktree 与运行中 DSH）。

## 实现记录

- 2026-12-29：完成 `lib/magpie/retry.js`、`lib/magpie/generate.js`、`lib/provider.js` 与 `scripts/test-magpie-loader-retry.mjs`；`node --test` 4 个测试文件共 30 项通过。未改 `client/client.js`（无 UI 源码改动，DSH 自带 `llm-retry` 的重试链 UI 直接生效）。
- 2026-12-29（review 修正）：初版把 `MAGPIE_RETRY_POLICY` 写成带 `backoff` 嵌套的配置形状，但 DSH 把 `providerRetryPolicy()` 返回值直接当已解析策略用、不调用 `resolveRetryPolicy`，会导致 `localDelay` 得到 `NaN`、退避失效。已改为 ResolvedRetryPolicy 扁平字段（顶层 `initialDelayMs/maxDelayMs/jitterRatio`，保持 `Object.freeze` 与冻结的 `retryableCodes`），并在测试中按 DSH `localDelay`/`retryPolicyKey` 原公式断言有限正数延迟、范围与策略键，防止回退。

发布：0.0.20
