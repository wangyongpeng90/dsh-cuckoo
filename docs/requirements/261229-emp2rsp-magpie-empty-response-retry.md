---
id: 261229-emp2rsp
type: fix
title: Magpie 空响应（EMPTY_RESPONSE）纳入自控重试：每账号 5 次重试后切换账号
status: done
branch: fix/261229-emp2rsp-magpie-empty-response-retry
created: 2026-12-29
updated: 2026-12-30
---

## 背景

用户反馈：对话里出现「模型结束响应时未返回正文或工具调用，请重试。」（DSH 的 `EMPTY_RESPONSE` 错误）。希望它也纳入上一轮（`261229-8m2k4p`）的 cuckoo 自控重试方案：**每账号初始 1 次 + 最多 5 次重试（共 6 次尝试）后切换下一个账号**。

### 真实会话证据

会话 `620e7937-8a91-45b0-b60e-97a25f1e98a9`（account-export 子智能体，turn 1 step 39，约 16:25）的 `session.v4.jsonl` 中：

- `assistant/attempt` stream = `block-start reasoning` → 154 段 reasoning-chunks（约 70,719 字符，模型自己的导出设计思考，无任何正文/tool-call）→ `block-end reasoning` → `usage { inputTokens:0, outputTokens:18137, totalTokens:18137, reasoningTokens:0 }` → `finish error { code: "EMPTY_RESPONSE", message: "模型结束响应时未返回正文或工具调用，请重试。" }`；
- `turn/end` = `{ kind: "error", error: { message: 同上, code: "EMPTY_RESPONSE" } }`，没有 `llm/retry` 事件，说明 DSH 没有重试它。

### 根因：谁产生了 EMPTY_RESPONSE？

1. **核心 DSH 0.4.0-rc.1（app.asar）**：`dsh-llm` 定义 `EMPTY_RESPONSE_CODE = "EMPTY_RESPONSE"` 与 `LLM_FAILURE_CODES.EMPTY_RESPONSE { retryChoice: true }`，默认 normal policy 的 `DEFAULT_RETRYABLE_CODES` 包含 `EMPTY_RESPONSE`。内置适配器会自己抛它：`dsh-llm-deepseek` 在 `blocks.size === 0 && reason.kind === "stop"` 时抛 `DeepSeek Messages returned no content`，`response.body === null` 时抛 `DeepSeek Messages returned no response body`；`dsh-llm-pi-ai` 在 `stopReason === "stop" && content.length === 0` 时抛 `returned a completed response with no content`（以及 `returned an empty response` 文本映射到 EMPTY_RESPONSE）。**核心 `dsh-agent-loop` / `dsh-llm` 没有对任意适配器的「stop 无可见内容」做通用转换**（asar 中 `EMPTY_RESPONSE` 只出现在上述位置、重试策略/错误表、续写与持久化校验里；`dsh-llm-retry` 只按 `failure.code` 重试）。
2. **实际产生此次错误文案的是 profile 第三方插件 `dsh-purge-community`**（`~/.dsh/profiles/desktop/node_modules/dsh-purge-community/lib/continue-retry.js` 的 `requireResponseOutput`）：它在 `llm/stream` waterfall 上包装流（对带 `sessionId` 且 accepted 的请求），逐 chunk 跟踪可见输出，遇到「无可见输出且 finish 为 stop（或 !hasTools 时的 tool-calls）」时把 finish 替换为：
   ```js
   { type: "finish", reason: { kind: "error", failure: {
     code: "EMPTY_RESPONSE", message: "模型结束响应时未返回正文或工具调用，请重试。" } } }
   ```
   它认为的可见输出：非空白 `text-delta`；`block-end` 的 text 块 trim 后非空；`block-end` 的 tool-call（hasTools !== false）/ image / file；raw `tool-call` chunk。reasoning（delta/block）、usage、`block-start`、单独的 `tool-call-delta` 都不算。`max-tokens` 不转换；`signal.aborted` 不转换。当前 profile `strictOmittedTools: false`，所以有 `tools` 时正常 tool-call 算可见。
3. **为什么以前会重试、现在不会**：上一轮把 Magpie 路由的 `providerRetryPolicy().retryableCodes` 改成只含 `MAGPIE_STREAM_RETRY`（取代 DSH 默认集合），所以 DSH `normal` policy 不再重试 `EMPTY_RESPONSE`；同时我们自己的 `generate.js` 正常结束（yield finish stop）后在 `finally` 清掉了 cuckoo 链状态，`requireResponseOutput` 才把 finish stop 改成 `EMPTY_RESPONSE`，此时已错过 cuckoo 的预算/换号逻辑。

### 为什么不能只把 EMPTY_RESPONSE 加进 DSH retryableCodes

- DSH 只能在我们的生成器**正常结束后**才看到 `EMPTY_RESPONSE`（由 purge 或核心适配器产生），此时 cuckoo 链状态已清理；DSH 重试时每次都重新开始，没有「同一账号 5 次重试后切下一账号」的链状态与预算，也无法与其它 transport 失败共享预算。
- `dsh-purge-community` 是第三方 profile 插件，不能把检测/重试寄托在它身上（禁用后行为不同）；核心 DSH 对 Magpie 自定义适配器没有通用空响应守卫。
- 如果我们在 `generate.js` 里先 yield finish stop 再抛 error，同一 attempt 会出现两个 finish（stop + error），破坏流协议且可能被 purge 提前转换；因此必须**暂存 finish，确认非空后再 yield**。

## 目标

- 在 `lib/magpie/generate.js` 内识别空响应（可见正文/tool-call 判定与 DSH/purge 对齐），并复用现有自控重试架构：
  - 流正常结束、没有可见正文/tool-call（reasoning、usage 不算）、finish 不是 `max-tokens`、未取消 → 空响应失败；
  - 已向 DSH yield 过分片（如只有 reasoning）→ 保留 cuckoo 链状态，抛 `MAGPIE_STREAM_RETRY`（message 用同一中文提示），交 DSH `llm-retry` 整步重跑；
  - 未 yield 过任何分片（上游直接空 stop）→ 在 generate 内内部重试；
  - 每账号仍为初始 1 次 + 最多 5 次重试 = 6 次尝试；第 6 次失败后切下一候选账号并重置预算；与其它 transport 失败共享同一账号预算与链；全部账号耗尽后以非重试错误终止，DSH 不再重试；
  - 最终错误：单账号保留 `EMPTY_RESPONSE` code + failure 快照与原文案（与现在 UI/错误表现一致）；多账号沿用现有 `exhaustedError` 聚合（非重试错误，聚合里包含最后一次空响应文案）。
- 不误判：正常正文、完整 tool-call、`max-tokens` 截断（即使只有 reasoning 或空）、上下文超限、429、用户取消、加载器错误等都保持原行为；空白正文（trim 后为空）算无可见输出。
- 现有 92 项测试不回归；新增空响应测试；补需求档案。

## 方案

### 1. 检测规则（`lib/magpie/generate.js`）

- 新增导出：`EMPTY_RESPONSE_CODE = "EMPTY_RESPONSE"`、`EMPTY_RESPONSE_MESSAGE = "模型结束响应时未返回正文或工具调用，请重试。"`、`emptyResponseError()`、`isVisibleOutputChunk(chunk)`。
- `isVisibleOutputChunk`：
  - `text-delta` 且 `String(text).trim()` 非空 → 可见（空白不算）；
  - `block-end` 的 `block.type === "text"` 且 trim 非空 → 可见；
  - `block-end` 的 `block.type === "tool-call"` / `"image"` / `"file"` → 可见；raw `type === "tool-call"` chunk → 可见；
  - reasoning（delta/block/block-start）、usage、finish、`block-start`、`tool-call-delta` 单独出现 → 不算可见。
  - 为什么以 `block-end` tool-call 为准而不是 `block-start`/`tool-call-delta`：`translateStream` 正常结束时会为所有未闭合 tool-call 补 `block-end`，真实 tool-call 不会漏判；只有 delta 没有 block-end 属于异常截断，按空响应重试更安全，也与 `dsh-purge-community` 的可见判定保持一致（避免我们把 finish stop 交出去后被 purge 再改成 EMPTY_RESPONSE，而我们的 policy 不重试它）。
- 循环中**暂存 finish**：`finish` chunk 只记录 `finishChunk/finishKind`，不立即 yield；其余 chunk（reasoning/正文/tool-call/usage）照旧：usage 记 ledger，按 `isVisibleOutputChunk` 更新 `hasVisibleOutput`，`yielded = true` 后 yield 给 DSH。
- 流正常结束（未抛错）后：
  ```js
  const effectiveFinishKind = finishKind || "stop"; // 与 DSH assembler 缺省 stop 一致
  const signalAborted = !!(options.signal && options.signal.aborted);
  if (!hasVisibleOutput && effectiveFinishKind !== "max-tokens" && !signalAborted) {
    const outcome = await handleFailure({ error: emptyResponseError(), kind: "transport", yielded, stage: "空响应" });
    if (outcome.action === "continue") continue;
    throw outcome.error;
  }
  yielded = true;
  yield finishChunk || { type: "finish", reason: { kind: "stop" } };
  return;
  ```
  - 空响应时**不 yield finish**，而是走 `handleFailure` → 抛出错误，由 `llm.adapterStream` 的 `adapterFailureChunk` 统一产生**唯一一个** finish error chunk；不会出现先 stop 后 error 的双 finish。
  - 非空时再 yield 暂存的 finish（或缺失时补 stop），与改动前正常流完全一致。
  - `finishKind === "tool-calls"` 但没有任何 tool-call 块（无可见输出）也按空响应处理（满足「finish 不是 max-tokens 且无可见输出」）；正常 tool-call 流在 `block-end` 已置 `hasVisibleOutput=true`，不会误判。
  - `finishKind === "max-tokens"` 永不按空响应处理（即使只有 reasoning 或完全空），原样把 finish 交给 DSH；上下文超限/错误事件在流 catch 中已先处理，不会走到这里。
  - 用户取消（`signal.aborted`）不按空响应重试，原样收尾/由 DSH aborted 路径处理。

### 2. 两条重试路径（复用 261229-8m2k4p 的 `handleFailure`）

| 场景 | `yielded` | 行为 |
| --- | --- | --- |
| 只有 reasoning / 空白正文 / 仅 usage / 文本分片后空 finish（已向 DSH yield 过分片） | true | `handleFailure(kind:"transport")` → 预算未尽：`retryViaDsh(emptyResponseError)` → `tagStreamRetryError` 改成 `MAGPIE_STREAM_RETRY`（message 保持中文提示）并保留链 → DSH `llm-retry` 整步重跑；重跑按链状态继续同账号；第 6 次失败 → 切下一账号或终止 |
| 上游直接空 stop（除 head/finish 外没有产生任何 chunk；finish 被暂存，没有任何分片 yield 给 DSH） | false | 内部重试：`retryInternal`（400/800/1600/2000/2000ms）；第 6 次失败 → 切下一账号（`moveOn(0)` 记 `status:0`，不休息）；继续在本次调用内尝试下一账号 |
| 已 yield 且第 6 次失败、还有下一账号 | true | `moveOn(0)` 记录当前账号（不休息）→ 切号并重置 `attemptsOnAccount=0` → 仍抛 `MAGPIE_STREAM_RETRY`，DSH 下一次整步重跑直接落到新账号 |
| 已 yield 且全部账号耗尽 | true | `exhaustedError(attempts, emptyError)`（多账号，普通 Error/无 code）或 `emptyError`（单账号，code `EMPTY_RESPONSE`）→ 非重试错误，DSH 不再重试 |
| 未 yield 且全部账号耗尽 | false | 同 `handleFailure` 终态：单账号抛 `emptyResponseError()`（保留 EMPTY_RESPONSE code/failure），多账号抛 `exhaustedError` |

- 预算：与其它 transport/加载器失败共用同一 `chain.attemptsOnAccount` 与候选链；每账号 6 次尝试，第 6 次失败后切号；DSH policy 仍是 `retryableCodes: [MAGPIE_STREAM_RETRY]`、`maxRetries = 账号数×6−1` 安全上限，不放大。
- 记账：每次空响应 attempt 已产生的 usage chunk 仍照旧 yield 给 DSH 并经 `recordUsageLedger` 入账（实际 token 已消耗，与 purge 行为一致）；`moveOn(0)` 把账号记成 `status:0`（请求异常，不休息）。
- 最终错误表现：
  - 单账号耗尽：抛 `emptyResponseError()`：`error.code = "EMPTY_RESPONSE"`、`error.failure = { message: "模型结束响应时未返回正文或工具调用，请重试。", code: "EMPTY_RESPONSE" }`。DSH `normalizeLlmFailure` 保留该快照；我们的 policy 只重试 `MAGPIE_STREAM_RETRY`，所以 DSH 不会重试；UI 的 `retryIcon` 对 EMPTY_RESPONSE 仍有警告图标、`failureMessage` 显示原文案——与现在表现一致。
  - 多账号耗尽：`exhaustedError`（无 code，非重试），文案含「所有 Magpie 账号都请求失败，已依次尝试 N 个账号…」与「最后一次错误：模型结束响应时未返回正文或工具调用，请重试。」，沿用其它 transport 失败的聚合语义。
- 与 `dsh-purge-community` 的关系：我们检测/重试发生在 yield finish 之前，空响应时它只会看到 adapterFailureChunk 产生的 finish error（code 为 `MAGPIE_STREAM_RETRY` 或终态 `EMPTY_RESPONSE`/exhaustedError），`requireResponseOutput` 只转换 finish stop，故不会二次改写；正常有可见输出时我们 yield 的 finish stop 与它对可见输出的判定一致，它也不会误转。即使在没有该插件的环境（或它被禁用），我们的检测仍生效。

### 3. 被否方案 / 取舍

- **只把 EMPTY_RESPONSE 加进 `providerRetryPolicy().retryableCodes`**：链状态在生成器正常结束的 finally 已清理，DSH 重试没有每账号 5 次/切号预算；且依赖 purge 在生成器之后转换，无法与 transport 失败共享预算。否。
- **先 yield finish stop 再抛错**：同一 attempt 出现两个 finish，破坏流协议、purge 可能先转换；否（改为暂存 finish，检测后再 yield）。
- **依赖 `dsh-purge-community` 检测/自动重试**：第三方 profile 插件，不是核心 DSH；禁用/变更即失效；且它没有账号切换预算。否。
- **把所有 finish 都当空响应检查**：`max-tokens` 截断（即使只有 reasoning）是现有明确行为，不能误判；`tool-calls` 有完整 tool-call block 时可见；正常 text 不应重试。已按规则排除。
- **计入 `block-start`/`tool-call-delta` 作为可见输出**：正常 tool-call 流在 finish 前必有 `block-end`，不会漏判；只算 delta 会与 purge/DSH 的「已交付可见输出」判定分歧。否（以 `block-end`/raw tool-call 为准，并在测试中覆盖完整 tool-call）。
- **缓冲整个响应再判断**：上一轮已否决（丧失流式体验），本轮不需要。

### 4. 涉及文件

- `lib/magpie/generate.js`：新增空响应常量/`isVisibleOutputChunk`/`emptyResponseError`；stream 循环暂存 finish、跟踪可见输出、正常结束后判定空响应并复用 `handleFailure` 的 transport 预算/换号/DSH 重跑路径；注释与档案 id。
- `scripts/test-magpie-stream-retry.mjs`：新增 9 项测试（空响应检测、reasoning-only 保留链+DSH 重跑、6 次空响应切号、全耗尽不放大、未 yield 内部重试、单账号最终 EMPTY_RESPONSE 语义、空白/usage/tool-calls 边界、不误判 text/tool-call/max-tokens、与 transport 共享预算）。
- `scripts/test-magpie-loader-retry.mjs`：把「retrySleep 注入下无真实等待」的 wall-clock 断言从 <350ms 放宽到 <3000ms（真实 5 次退避约 6.8s；并行跑全量测试时 CPU 抖动曾导致 462ms 误报，属测试稳定性修复，不改生产行为）。
- `docs/requirements/261229-emp2rsp-magpie-empty-response-retry.md`、`docs/requirements/INDEX.md`。

### 5. 残余风险与限制

- **第三方检测规则漂移**：我们的可见输出规则对齐当前 `dsh-purge-community` 的 `requireResponseOutput`；若它未来改变规则，可能与我们的判定分歧（但我们的实现不依赖它，独立也能正确重试空响应）。
- **Aux 请求**：`dsh-purge-community` 只对带 `sessionId` 的请求包装，而我们的检测对所有 `magpieGenerate`（含无 sessionId 的标题/压缩等直接 `ctx.llm.stream` 请求）生效。若辅助请求只有 reasoning 无正文，会先命中我们的空响应处理：未 yield 时内部重试，已 yield 时抛 `MAGPIE_STREAM_RETRY`（直连调用方不走 DSH `llm-retry`，会直接看到该错误）；相比之前静默产出空回复，这是更合理的失败，但属行为变化，特此记录。
- **`finish tool-calls` 无 tool-call 块**：按「finish 非 max-tokens 且无可见输出」判空响应；`dsh-purge` 在 hasTools=true 时不会转换这种畸形 finish，但正常协议不会产生它（`translateStream` 仅在确有 toolBlocks 时给 tool-calls）。
- **`tools` 被抑制（strictOmittedTools=true 且无 tools）**：我们仍把 tool-call block 算可见，purge 在该配置下可能抑制并转成 EMPTY_RESPONSE；当前 profile `strictOmittedTools: false`，不触发。
- **最终多账号耗尽**：错误为 `exhaustedError`（无 EMPTY_RESPONSE code），但文案包含最后一次空响应提示；单账号/未切号场景保留 EMPTY_RESPONSE code/failure。
- **真实 DSH 桌面集成未在本子任务验证**（遵守不碰主 worktree/运行中 DSH）；DSH 侧依据 asar 0.4.0-rc.1 + profile 插件源码核对，重试用例用与 DSH normal mode 相同的判定模拟。
- **dsh-purge 的 `agent/request-error` autoRetry**：当前 DSH 0.4.0-rc.1 agent loop 使用 `agent/request-finish`，该监听器未触发（真实会话无重试）；若未来 DSH 启用该事件，EMPTY_RESPONSE 不在其 PERMANENT_CODES 中，可能额外触发其自身 retryMax=3 的重试（与本次 cuckoo 预算独立），需届时协调。

## 验收标准

- [x] 核实 EMPTY_RESPONSE 来源：核心 DSH asar 仅在自带适配器（deepseek/pi-ai）内抛 EMPTY_RESPONSE、默认 retryableCodes 含它、无通用 adapter-agnostic 空响应守卫；真实文案来自 profile 插件 `dsh-purge-community/lib/continue-retry.js` 的 `requireResponseOutput`（`llm/stream` 包装；条件：无可见输出 + 非取消 + stop（或 !hasTools 的 tool-calls）；max-tokens 不转换；reasoning/usage 不算可见）。
- [x] 仅 reasoning + usage + stop：识别为空响应，不先 yield finish stop；chunks 为 reasoning block + usage；抛 `MAGPIE_STREAM_RETRY`（message 为原中文提示）并保留链；DSH 重跑成功后只输出新内容、链清理（单测「仅 reasoning + stop…」）。
- [x] 同账号连续 6 次空响应（每次已 yield reasoning，经 DSH 整步重跑）：第 7 次（DSH 第 6 次重试）切到账号 B 并成功；DSH 重试 6 ≤ maxRetries=11；不放大（单测「同账号连续 6 次空响应…」）。
- [x] 2 个账号各 6 次空响应全部耗尽：12 次尝试、DSH 重试 11 次后抛 `exhaustedError`（非重试、无 code；含最后空响应文案），链清理（单测「全部账号耗尽…」）。
- [x] 未 yield 的空响应（上游直接空 stop）：内部重试 5 次（400/800/1600/2000/2000）后切下一账号成功；两账号全耗尽 12 次尝试后 exhaustedError，不经过 DSH 重试（单测「未 yield 的空响应…」）。
- [x] 单账号 6 次空响应后最终错误保留 `EMPTY_RESPONSE` code + failure 快照与原文案，不是 `MAGPIE_STREAM_RETRY`（单测「最终错误表现…」）。
- [x] 空白正文（trim 后为空）与仅有 usage 后 stop 都识别为空响应；`finish tool-calls` 但无 tool-call 块也不当作正常回答（单测「空白正文 / 仅有 usage…」）。
- [x] 不误判：正常正文、完整 tool-call（block-end tool-call + finish tool-calls）、`max-tokens` 截断（仅 reasoning 或空）均不重试，finish 原样 yield（单测「不误判…」）。
- [x] 空响应与其它 transport 失败共享同一账号预算与链：A 空响应 1 次（DSH 重跑 1 次）+ 同一次重跑内 5 次首包前 terminated → 内部切 B 成功；DSH 层只看到 2 次整步尝试（单测「空响应与其它 transport 失败共享…」）。
- [x] `isVisibleOutputChunk` 单元测试覆盖 text（空白/非空白）、tool-call（block-end/raw/block-start/delta）、reasoning、usage、image/file、finish。
- [x] 既有 92 项测试不回归；`node --test scripts/test-magpie-*.mjs` 共 **101 项全部通过**（新增 9 项；loader-retry 14、stream-retry 27、account-import 14、account-export 11、install-404 15、compat 9、ledger-generalize 6、display-name 2、quota/usage/usage-compact 各 1）。
- [x] 逐个 `node --check` 修改/新增 JS 文件通过；`git diff --check` 通过。
- [x] 需求档案与 INDEX 已补；注释带档案 id。
- [ ] 真实 DSH 桌面 / 运行中 profile 的空响应重试集成验证（由 lead 在部署环境验证；本子任务未触碰主 worktree 与运行中 DSH）。

## 实现记录

- 2026-12-29：最小实现提交 `be41235`（`lib/magpie/generate.js`：空响应常量/可见输出判定/暂存 finish/走 transport 预算与 DSH 重跑路径）；随后补测试与档案。
- 实现细节：`EMPTY_RESPONSE_CODE`/`EMPTY_RESPONSE_MESSAGE`/`emptyResponseError`/`isVisibleOutputChunk` 导出；stream 循环暂存 finish，正常结束后判定空响应；已 yield → `MAGPIE_STREAM_RETRY`/DSH 重跑，未 yield → 内部重试；第 6 次失败切下一账号；单账号终态保留 EMPTY_RESPONSE，多账号 exhaustedError；与 transport 失败共享 `attemptsOnAccount`/`attempts`/候选链。
- 测试：新增 9 项空响应测试在 `scripts/test-magpie-stream-retry.mjs`；全量 101 项通过；修正 loader 测试中受并行负载影响的 350ms wall-clock 断言为 3000ms（真实退避约 6.8s，仍能区分真实 sleep）。

发布：0.0.20
