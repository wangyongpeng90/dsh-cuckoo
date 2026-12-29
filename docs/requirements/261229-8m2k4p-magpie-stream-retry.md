---
id: 261229-8m2k4p
type: fix
title: Magpie 请求由 cuckoo 自控重试：每账号 5 次重试后切换账号（含流式中途 terminated）
status: done
branch: fix/261229-8m2k4p-magpie-stream-retry
created: 2026-12-29
updated: 2026-12-30
---

## 背景

上一轮（`261229-k7m2qx`，已合入 dev `d350d27`）把「加载器生命周期错误」打上 `MAGPIE_LOADER_UNAVAILABLE` 交给 DSH `llm-retry` 整步重试最多 5 次。本轮用户新决定：

> 我觉得 我们 来做重试吧，因为 我想加一个 重试 5次后 切换下一个账号 的 功能 可以一起加进来。

即：重试逻辑由 cuckoo 自己掌控，并新增「同一账号重试 5 次仍失败 → 切换下一个候选账号」。上一轮只覆盖加载器错误，且 DSH 的 `maxRetries=5` 是 per-step 的 5 次；网络/插件异常在首包前只有 400ms 同账号重试 1 次；429/5xx 直接换号；200 之后流式中途 `terminated` 没有结构化原因，也不会换号重试。

### 需要覆盖的真实故障

1. **首包前失败**（尚未向 DSH yield 任何分片）：加载器生命周期错误（`magpie 插件加载器已停止/未运行/已退出/...`、`Magpie 插件服务未启动`、热重载窗口 `未知的 Magpie 插件路由`）、插件异常/网络错误、首包前 `terminated`、HTTP 5xx 等。此时在 `generate.js` 内重试是安全的。
2. **200 之后流式中途失败**：undici 断流 `TypeError: terminated`（`cause.code = UND_ERR_SOCKET`、`cause.message = other side closed`）——实测 `loader-host` 的 `for await (const chunk of res.body)` 会抛它，旧 `handleFetch` 只回传 `message`，丢了 `cause` 和「是否已发 head / HTTP status」；以及流式中途加载器被热重载停止（`failAll` 让 `fetchStream` reject）。

### DSH 0.4.0-rc.1 重试机制回顾（只读 asar）

- `@deepseek-ai/dsh-llm-retry` 在 `dsh-base/cordis.patch.yml` 默认挂载，desktop profile 未禁用；它在 agent loop 的 `agent/request-finish` waterfall 上工作。
- `providerRetryPolicy(provider)` 的返回值被 `LlmRuntime.prepareRoutes()` 直接当作**已解析的 `ResolvedRetryPolicy`** 捕获（不调用 `resolveRetryPolicy`）；`normal` mode 的字段为 `mode/maxRetries/retryableCodes/initialDelayMs/maxDelayMs/jitterRatio`（退避字段必须在顶层，不能是配置形态的 `backoff` 嵌套）。
- `normal` mode：`failure.code ∈ retryableCodes` 且 `previousRetry < maxRetries` 时追加 `llm/retry`、退避、追加 `llm/retry-started`，返回 `{ kind: "retry" }`；否则交回下游。`previousRetry` 按 `[provider, policyKey]` 持久化在 session projection，`step/start` / `turn/end` 重置。
- `@deepseek-ai/dsh-agent-loop` 收到 retry 后把失败尝试 settle 为 `assistant/attempt`（不是 `assistant/message`，不进模型历史），在同一 turn/step 里重新 `prepareRequest`（重新选 adapter/取 policy）并重跑 `stream`；已 yield 的部分输出不会进入最终消息。
- `@deepseek-ai/dsh-client-ui-chat` 的 `assistant-step` 收到 `llm/retry` 时重置半截输出；重试链 UI 显示 `{retry}/{maximum}`（`maximum` 来自 `llm/retry` 事件里的 `maxRetries`）。
- 错误 code 通过 own data property 的 `error.code === error.failure.code` 快照保留（`normalizeLlmFailure`）；普通 `Error` 归一成 `UNKNOWN`。
- `llm-retry` 只挂 agent loop；标题/摘要等直连 `ctx.llm.stream()` 的调用不会整步重试；`always` mode 无上限重试一切失败，不可用于这里。

## 目标

- 重试预算和账号切换由 cuckoo 掌控：**每个候选账号独立预算，初始尝试 1 次 + 最多重试 5 次 = 6 次尝试；第 6 次失败后切换下一个候选账号，新账号重新获得 5 次重试预算；全部候选耗尽后按现状报错（多账号 `exhaustedError`，单账号原错误）**。
- 覆盖首包前失败与 200 之后流式中途 `terminated` / 加载器停止；已 yield 分片后的重试不能重复输出或破坏 DSH 流协议。
- 与既有语义协调：429/402/余额不足立即休息 30 分钟并换号；5xx 同账号重试 5 次后再休息并换号；400/其它 4xx 与上下文超限保持现状；加载器错误重试 5 次后直接终止（不换号）；用户取消不重试。
- 不改变正常请求、账号轮询规则、记账与上下文压缩；补齐 `terminated` 的 cause/status 传递。
- 不出现 cuckoo 层与 DSH 层的 5×5 放大；保留现有测试并新增测试；补需求档案。

## 方案

### 1. 总体分工：哪些重试由 cuckoo 做、哪些由 DSH 做

- **尚未向 DSH yield 任何分片前的失败**：全部由 cuckoo 在 `magpieGenerate` 内部循环重试/换号，不经过 DSH `llm-retry`。包括首包前异常、HTTP 5xx、加载器错误、等待新代就绪超时；以及 head 已返回但还没 yield 第一个 chunk 就失败的情况。
- **已向 DSH yield 过分片后的流式中途失败**：`generate.js` 不能在本生成器内重放（会重复 `block-start`/delta、block index 冲突），因此把链状态存到 `globalThis`，抛出唯一可重试的 `MAGPIE_STREAM_RETRY`（message 保持原错误文本），由 DSH `llm-retry` 在 `agent/request-finish` 上整步重跑；失败尝试只记 `assistant/attempt`，UI 收到 `llm/retry` 重置半截输出。
- **DSH 的 retry policy 只做两件事**：把 `MAGPIE_STREAM_RETRY` 作为整步重跑的载体；用 `maxRetries = 账号数 × 6 - 1` 作为安全上限（最坏每账号 6 次都流式中途失败所需 DSH 重试次数）。`retryableCodes` 只含 `MAGPIE_STREAM_RETRY`：加载器终态 `MAGPIE_LOADER_UNAVAILABLE`、上下文超限、429/5xx 等错误不会被 DSH 重试。
- **预算由 cuckoo 链状态逐次扣减**：每次实际尝试（包括 DSH 重跑进入的新尝试、内部重试、等待就绪超时）都计入当前账号的 `attemptsOnAccount`；第 6 次失败后切号；全部账号耗尽时抛**不可重试**的 `exhaustedError`/原错误（不带 `MAGPIE_STREAM_RETRY`），DSH 立即停止。正常路径下总尝试数 ≤ 账号数 × 6，不会 5×5 放大；即使链状态异常丢失，DSH 的 `maxRetries` 仍是硬上限，不会无限重试。

选这个方案而不是其他方案的原因：

- **否：只依赖 DSH `llm-retry` 做 5 次**（上一轮）：无法按账号切号；预算与账号状态在 cuckoo 侧不可见；网络/插件异常与 5xx 仍按旧逻辑不重试。
- **否：generate.js 内对已 yield 的流重放**：会重复输出半截 reasoning/正文或破坏 DSH 流协议。
- **否：先完整缓冲上游响应再 yield（方案 B）**：可以内部任意重试/换号，但长 reasoning 期间用户完全看不到流式输出，牺牲现有流式体验；不做折中缓冲。
- **否：mid-stream 只记录不重试（方案 C）**：不满足用户需求。
- **否：自己实现 `agent/request-finish` 监听器**：需要重造 `llm/retry` / `llm/retry-started` 事件、projection、退避、取消与 UI 重置逻辑，重复 DSH 已有能力且容易破坏 UI；DSH `llm-retry` 已是成熟载体，cuckoo 通过状态与 code 控制预算即可。

### 2. 计数语义与失败分类矩阵

**计数**：`MAGPIE_RETRY_MAX = 5`，`MAGPIE_ATTEMPTS_PER_ACCOUNT = 6`（初始 1 + 最多 5 次重试）。`attemptsOnAccount` 在每次实际尝试开始前 +1；第 6 次尝试失败后账号预算耗尽、切下一个候选并重置 `attemptsOnAccount = 0`。每个账号独立；全部耗尽后多账号抛 `exhaustedError`（沿用既有文案与「已依次尝试 N 个账号」），单账号抛最后一次原错误。

| 失败类型 | 同账号重试？ | 预算耗尽后 | 休息/记账 | 备注 |
| --- | --- | --- | --- | --- |
| 加载器生命周期（首包前 / 流式中途） | 是，最多 5 次重试（6 次尝试；每次先等新代就绪） | 直接抛加载器终态错误 `MAGPIE_LOADER_UNAVAILABLE`，**不换号** | 不休息、不计入 exhausted | 所有账号共用同一加载器，换号无意义且会放大等待；已 yield 时前 5 次失败经 DSH 整步重跑 |
| 网络/插件异常、`terminated`、流式上游 in-band 错误等（非 HTTP 状态） | 是，最多 5 次重试（6 次尝试） | 记一条 `status: 0`（请求异常），切下一个候选；全耗尽抛 exhaustedError/原错误 | 不休息 | 首包前在 cuckoo 内部重试；已 yield 时前 5 次失败经 DSH 整步重跑；第 6 次失败时切号也经 DSH 重跑，下一次落到新账号 |
| HTTP 5xx | 是，最多 5 次重试（6 次尝试） | 休息 30 分钟 + 记一条 `status: 5xx`，切下一个候选；全耗尽抛 exhaustedError | 预算耗尽后才记 30 分钟休息；重试期间成功则不休息 | 只在 head 非 2xx 出现（首包前）；用户明确要求 5xx 也走「重试 5 次后切号」 |
| HTTP 429 / 402 / 429 余额不足措辞（broke） | 否，立即换号 | 休息 30 分钟 + 记一条记录，切下一个候选；全耗尽抛 exhaustedError | 立即休息 | 保持既有语义；限流/额度问题重试同账号无益 |
| 上下文超限（400/413/422 或流内 error 事件） | 否 | 直接抛 `CONTEXT_WINDOW_EXCEEDED` 交 compaction-basic | 不休息 | 保持既有特殊失败码；不被流式重试接管 |
| 其它 HTTP 4xx / 3xx | 否 | 直接抛；若已是最后一个候选且前面有账号耗尽，沿用 exhaustedError 聚合 | 不休息 | 保持既有逻辑 |
| 用户取消（AbortError / signal.aborted） | 否 | 立即抛并清理链状态 | — | 不重试、不打 `MAGPIE_STREAM_RETRY` |

**内部重试退避**：`internalRetryDelayMs(n) = min(400 × 2^(n-1), 2000)` → 400 / 800 / 1600 / 2000 / 2000ms（只有未 yield 的 cuckoo 内部重试 sleep；已 yield 的 DSH 重试由 DSH 的 1s/2s/4s/4s/4s±10% 退避控制，cuckoo 不叠加）。

**候选顺序**：新链第一次尝试时沿用既有规则计算 `pickCandidates()`（rotating 的 `rotatingCandidates`、draining 的 `drainCandidates`、quota 的 `quotaCandidates`、order 的 `[route.account]`）；链状态保存有序 `candidates` 与当前 `account`。DSH 重跑时 `reconcileRetryChain()` 把链里的候选与新一代 `route.accounts` 对齐：仍存在的保持原顺序，新账号追加到末尾，被移除的跳过；当前账号还在则保留预算，若被移除则落到原顺序中它之后的第一个仍存在账号并重置该账号预算。

### 3. 流式中途处理与链状态

- 本地 `yielded` 标记：在向 DSH `yield` 任意 chunk 前置 true。失败时：
  - `yielded === false`：无论 head 前还是 head 后失败，都可在本次生成器内继续 `continue` 重试/切号；
  - `yielded === true`：不再在本次生成器内输出任何东西，只能：① 预算未尽 → 保存链状态并抛 `MAGPIE_STREAM_RETRY` 让 DSH 整步重跑；② 账号预算耗尽但有下一个候选 → 记录/切号后同样抛 `MAGPIE_STREAM_RETRY`，下一次 DSH 重跑落到新账号；③ 全部耗尽/加载器终态 → 抛不可重试的最终错误。
- **链状态**（`lib/magpie/stream-retry.js`）：挂在 `globalThis.__dshCuckooMagpieStreamRetryChains` 的 `Map`，跨热重载后的新一代模块图仍可读；只存 plain 数据（`key`、`candidates`、`index`、`account`、`attemptsOnAccount`、`attempts`、时间戳），不存 service/route 对象。
- **链键**：`sessionId | provider | model | purpose | reasoningEffort | userCount:toolCount | hash(最后一条 user/tool 消息)`。同一步的 DSH 整步重跑会重建同一份持久历史 → 命中同一条链；新用户消息/工具结果/新会话/辅助请求 → 新键；仅追加 system/developer 消息不改变键（避免 `systemUpdates` 之类导致重跑时新开链而放大预算）。
- **生命周期**：成功、抛终态错误、用户取消、生成器被消费者提前关闭都会在 `finally` 清理链；只有抛 `MAGPIE_STREAM_RETRY` 时保留。TTL 10 分钟、容量上限 32 条，防止取消后残留链长期占用或误续。
- **错误打标**：`tagStreamRetryError()` 设置 `error.code = "MAGPIE_STREAM_RETRY"` 与 `error.failure = Object.freeze({ message, code })`（own data property 且相等，满足 DSH `normalizeLlmFailure`）；message 保持原错误文本（`terminated` / `magpie 插件加载器已停止`），DSH 重试 UI 的失败原因直接显示它。
- **终态错误**：加载器终态带 `MAGPIE_LOADER_UNAVAILABLE`（不在 DSH `retryableCodes`）；其它终态错误（`exhaustedError`/原错误）不打可重试 code。

### 4. `terminated` 等 fetch 异常的结构化回传

- 新增 `lib/magpie/fetch-error.js`：
  - `fetchErrorFacts(error, headStatus)`：序列化 `message`、`name`（非 Error 时）、`code`、`causeCode`、`causeMessage`、`status`（已发 head 时）、`hasHead`、`phase`（`request` / `stream`）；
  - `errorFromFacts(facts, fallback)`：父进程还原成 `Error`，上述字段作为 own property 保留，`message` 原样；
  - `errorPayload(error)`：loader-host → host.js 的 JSON error payload；`isTerminatedError(error)` 供诊断/测试。
- `lib/magpie/loader-host.js`：`fetchOne()` 记录 `headStatus`（发送 head 事件前赋值）；整个请求+流式迭代包在 try/catch 中，异常时用 `fetchErrorFacts(error, headStatus)` 包装后抛出；`handleFetch` 与 `handle` 的 catch 统一用 `errorPayload(error)` 回传。200 之后 `for await (res.body)` 抛出的 `TypeError: terminated`（cause `UND_ERR_SOCKET` / `other side closed`）现在会带 `hasHead: true, status: 200, phase: "stream", causeCode: "UND_ERR_SOCKET"`。
- `lib/magpie/host.js`：`handleLine` 对 stream error 与 pending 控制请求错误都用 `errorFromFacts(msg.error, ...)` 构造 Error，保留字段；loader stop/exit 的 `failAll` 仍用原错误文案（`magpie 插件加载器已停止` 等）。
- `generate.js`：仅 `chunks` 中直接来自 `host.fetchStream` 的 `iterator.next()` 异常会按加载器文案打标（避免把上游 in-band 文本误判成加载器错误）；`terminated` 等普通流式异常走 transport 预算；`error.causeCode` 等用于日志（`errorDetail`）与测试。

### 5. 与既有逻辑/记账的协调

- 每个实际尝试（含内部重试与 DSH 整步重试）都重新解析 service/route，重新 `pickCandidates`（仅新链）/对账候选、计算 model/protocol/payload、`noteSessionUse`；每次尝试 `beginAccountUse` / `finally endAccountUse`，在途计数覆盖成功、失败、取消与流中断。
- head 成功后仍按原逻辑记 `noteRotatingAccount` / `noteDrainAccount` / `noteQuotaAccount` / `noteServingAccount`；usage chunk 经 `recordUsageLedger` 记到实际回答的账号/模型。成功重试的 serving/ledger 落在新代实际回答的账号上；失败 attempt 若已发过 usage chunk 仍会计入（两次上游请求都可能已计费）。
- 5xx 休息只在同账号 6 次尝试耗尽后写入；429/402/broke 继续立即休息；加载器/网络错误不写 rest。
- 400/上下文超限/取消/正常路径的既有行为保持不变；`exhaustedError` 的文案与聚合规则不变（包括「最后一个候选 4xx 且前面已有耗尽账号」仍聚合的既有细节）。

### 6. 涉及文件

- `lib/magpie/stream-retry.js`（新增）：每账号预算/退避常量、动态 ResolvedRetryPolicy、`MAGPIE_STREAM_RETRY` 打标、链键与 `globalThis` 链状态（acquire/save/clear/TTL/容量）、候选对账。
- `lib/magpie/fetch-error.js`（新增）：fetch 异常结构化 facts / Error 还原 / payload / terminated 检测。
- `lib/magpie/generate.js`：重写请求循环（内部重试/换号、mid-stream DSH 重跑、加载器错误不换号、5xx/429/402/4xx/context/abort 分类、记账）。
- `lib/magpie/retry.js`：保留加载器分类/终态打标与等待新代就绪；移除旧的 DSH policy（迁到 stream-retry.js）；更新注释。
- `lib/magpie/loader-host.js`、`lib/magpie/host.js`：fetch 异常结构化回传/还原。
- `lib/provider.js`：`providerRetryPolicy(provider)` 返回 `magpieRetryPolicyFor(magpieRoute(provider))`（retryableCodes 仅 `MAGPIE_STREAM_RETRY`，maxRetries 按账号数 × 6 - 1）。
- `scripts/test-magpie-loader-retry.mjs`（保留并适配新语义）、`scripts/test-magpie-stream-retry.mjs`（新增）。
- `docs/requirements/261229-8m2k4p-magpie-stream-retry.md`、`docs/requirements/INDEX.md`、旧档案 `261229-k7m2qx-magpie-loader-stopped.md` 标注被本轮迁移。

### 7. 被否方案 / 残余风险与限制

- **依赖 DSH `llm-retry` 处理已 yield 后的整步重跑**：0.4.0-rc.1 默认挂载；若被禁用，首包前重试/换号仍由 cuckoo 工作，但流式中途失败只能按现状报错（已输出半截 + 错误），不会整步重跑。
- **DSH 重试 UI 显示累计重试上限**：`maxRetries` 是账号数 × 6 - 1（例如 13 个账号为 77），UI 会显示 `(retry/77)`，且不会标注「已切换账号」；这是用 DSH 现成重试链 UI 的取舍，后续如需逐账号显示可考虑自定义 `agent/request-finish` 事件（本轮未做）。
- **链键指纹**：忽略 system/developer/tools，以保证 DSH 整步重跑时稳定命中；同一会话中两个完全相同 user/tool 尾部指纹的并发请求会共用链（DSH 同一会话通常只有一个主请求；子代理/辅助请求有不同 sessionId/purpose）；TTL 10 分钟限制残留。
- **等待就绪超时计入当前账号预算**：热重载极慢时可能先耗掉预算再触发换号；加载器错误最终仍不换号。
- **加载器错误不换号**：所有账号共用加载器，换号无意义且会把 6 次等待放大到账号数倍；如果未来需要「加载器错误也换号」，可调整 `handleLoaderFailure` 与测试。
- **NO_ADAPTER 窗口**：`swap()` 先注销旧 adapter 再注册新 adapter；若 mid-stream 重试恰落此窗口，`prepareCall` 拿不到 adapter → 无 provider policy → DSH 不重试，turn 以 `NO_ADAPTER` 结束。已用 1s 初始退避降低概率；无法由 provider policy 覆盖。
- **耗时变长**：永久性网络/5xx 失败现在每账号最多 6 次尝试（内部退避合计约 6.8s）再换号；13 个账号全耗尽可能超过 1 分钟（有界）；429/402 仍立即换号。
- **状态丢失**：DSH host 重启会同时丢失 DSH 重试计数与 `globalThis` 链状态；用户下一轮请求是新的步骤，不受影响。
- **旧代代码过渡**：部署新代码后，首次热重载若由旧代码打断在途流，旧代仍按旧 policy（`MAGPIE_LOADER_UNAVAILABLE`）重试；新代加载后接管为新链/新 policy。
- **真实 DSH 桌面集成未在本次子任务验证**（遵守不碰主 worktree / 不重启运行中 DSH 的约束）；DSH 侧依据 asar 0.4.0-rc.1 源码与既有 k7m2qx 调研，逻辑由单测模拟 DSH normal mode 重试循环覆盖。

## 验收标准

- [x] 首包前失败：账号 A 连续 6 次尝试失败（5 次重试，退避 400/800/1600/2000/2000）后第 7 次切到账号 B 并成功；quota 候选顺序、drain 5xx、rotate 流式中途均覆盖（单测「预发送失败（quota 候选）…」「5xx（drain 候选）…」「流式中途 terminated：账号 A 6 次失败后…」）。
- [x] 每个账号预算独立：两个账号各 6 次首包前失败 → 12 次尝试后抛 `exhaustedError`（含两个账号与最后一次错误），不带可重试 code，链状态清理；不是 5×5 放大（单测「每个账号预算独立…」）。
- [x] 5xx：同账号重试 5 次后休息 30 分钟并切下一个账号成功（首个账号记 rest、drain 指针跟到成功账号）；两个账号都 6 次 503 → 都休息并抛 exhaustedError（单测「5xx（drain 候选）…」）。
- [x] 429 / 402 / 429 余额不足措辞：立即休息 30 分钟并换号，不重试（无内部 sleep），切号后成功（单测「429/402/余额不足措辞…」）。
- [x] 其它 4xx 非上下文超限：不重试不换号直接抛；最后一个候选 4xx 且前面已有耗尽账号时保持既有 exhaustedError 聚合（单测「其它 4xx…」）。
- [x] 上下文超限：400 body 与流内 error 事件都保持 `CONTEXT_WINDOW_EXCEEDED`、不重试/不换号/不进 DSH 流式重试（单测「429/上下文超限…」「流内上下文超限…」）。
- [x] 流式中途 `terminated`（已 yield block-start + reasoning-delta）：不内部重放；错误带 `MAGPIE_STREAM_RETRY`、保留 message `terminated` 与 `causeCode: UND_ERR_SOCKET`/`status: 200`/`hasHead: true`；DSH 重跑成功后只输出新内容、链清理（单测「流式中途 terminated（已 yield 分片）…」）。
- [x] 流式中途账号切换：A 6 次流式中途失败 → 第 7 次（DSH 第 6 次重跑）落到 B 成功；DSH 重试 6 次 ≤ policy maxRetries=11（单测「流式中途 terminated：账号 A 6 次失败后…」）。
- [x] 流式中途全部耗尽：2 个账号 × 6 次 = 12 次尝试、DSH 重试 11 次（= maxRetries）后抛 `exhaustedError`，不可重试、不再重试（单测「流式中途 terminated：所有账号耗尽…」）。
- [x] 混合计数：A 流式中途失败 1 次（DSH 重跑 1 次）；同一次重跑内 A 再 5 次首包前失败后内部切 B 成功；DSH 层只看到 2 次整步尝试，内部退避 [800,1600,2000,2000]（单测「混合计数…」）。
- [x] 加载器错误：首包前 6 次尝试后抛 `MAGPIE_LOADER_UNAVAILABLE`，不换号、不写 exhausted、不记 rest（13 账号测试 6 次全在首个账号）；流式中途加载器错误同账号 6 次尝试后终止、不换号，DSH 重试 5 次后停止（单测「13 个账号…」「流式中途加载器错误…」）。
- [x] 用户取消：流式中途中止不重试、不打 `MAGPIE_STREAM_RETRY`、清理链状态；等待中取消抛 AbortError（单测「流式中途中止（用户取消）…」「等待中用户取消…」）。
- [x] 链键：同一步稳定；新用户消息/工具结果/模型/purpose 变化换键；追加 system/developer 消息不换键（单测「streamRetryKey…」）。
- [x] 链状态：跨调用保留、TTL 过期清理、容量上限、主动清理；`reconcileRetryChain` 保留候选顺序/追加新账号/当前账号移除时落到下一个并重置预算（单测「链状态…」「reconcileRetryChain…」）。
- [x] `fetch-error`：facts 保留 message/name/code/causeCode/causeMessage/status/hasHead/phase；`errorFromFacts`/`errorPayload` 往返保留全部字段；`isTerminatedError` 识别 terminated/UND_ERR_SOCKET（单测「fetch-error…」）。
- [x] `host.js`：`handleLine` / `fetchStream` 把 loader-host 的 causeCode/status/hasHead/phase 保留到父进程 Error；控制面 pending 错误同样保留字段（单测「host.js…」）。
- [x] DSH policy：ResolvedRetryPolicy 扁平形状；`retryableCodes` 仅 `MAGPIE_STREAM_RETRY`；`maxRetries` 单账号 5、2 账号 11、13 账号 77（账号数×6−1）；`providerRetryPolicy` 只给 Magpie 路由并按 route.accounts 计算；DSH `localDelay`/`retryPolicyKey` 公式下延迟全部有限正数、策略键无 undefined（单测「重试策略…」）。
- [x] 正常请求：就绪时等待首轮通过、无 ready/retry sleep、1 次 host 调用、链清理（单测「正常请求…」）。
- [x] 既有 3 个 Magpie 测试文件无回归；全量 `node --test scripts/test-magpie-*.mjs` 通过（见实现记录）。
- [x] 需求档案与 `docs/requirements/INDEX.md` 已补；旧档案已标注被本轮迁移；注释写明为什么与档案 id。
- [ ] 真实 DSH 桌面 / 运行中 profile 的热重载与流式中途 terminated 集成验证（由 lead 在部署环境验证；本子任务未触碰主 worktree 与运行中 DSH）。

## 实现记录

- 2026-12-29：新增 `lib/magpie/stream-retry.js`、`lib/magpie/fetch-error.js`；重写 `lib/magpie/generate.js` 的请求循环（每账号 6 次尝试、换号、mid-stream DSH 重跑、加载器错误不换号、5xx/429/402/4xx/context/abort 分类）；`lib/magpie/loader-host.js` / `lib/magpie/host.js` 结构化回传 fetch 异常；`lib/provider.js` 动态 policy；`lib/magpie/retry.js` 精简为加载器分类与就绪等待。
- 测试：`scripts/test-magpie-loader-retry.mjs` 适配新语义；新增 `scripts/test-magpie-stream-retry.mjs`；全量 `node --test scripts/test-magpie-*.mjs` 通过（48 项：loader-retry 14 + stream-retry 18 + account-import 14 + usage-normalize 1 + quota-rotation 1）。
- 关键取舍：mid-stream 仍借 DSH `llm-retry` 整步重跑，但预算/切号完全由 cuckoo 链状态控制；DSH `maxRetries` 只是「账号数×6−1」安全上限，`retryableCodes` 仅 `MAGPIE_STREAM_RETRY`；因此不会和 cuckoo 的 5 次/账号预算叠加成 5×5。

发布：0.0.20
