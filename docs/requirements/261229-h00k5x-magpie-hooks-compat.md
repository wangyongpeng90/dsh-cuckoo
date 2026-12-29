---
id: 261229-h00k5x
type: feat
title: Magpie 插件通用高级 hook / 协议兼容（auth.action / calls / import / 后台续期 / 高级字段 / options）
status: done
branch: feat/261229-h00k5x-magpie-hooks-compat
created: 2026-12-29
updated: 2026-12-30
---

## 背景

`docs/requirements/261229-d5pl4y-compat-audit.md` 的「三、仍属硬编码 / 暂保留及原因」列出一批审计时未实现的通用 Magpie 插件 hook / 协议：

- `auth.action`（用量卡按钮）：`usage.js` 只保留了 `actions` 字段，UI 未渲染/执行；
- `auth.calls`、`auth.import`（+ `importFrom`/`importFroms`）；
- 后台主动续期（`auth.refresh` / `refreshLead` / `keepAlive`，magpie `keepSignedIn`）；
- `provider` 级 `decide` / `searches` / `deferredTools` / `passthrough` / `website` 与模型级 `decides` / `searches` / `searchTool` / `tag` / `also` / `former` / `serviceTiers`、config 模型 `disabled`；
- `auth.options` 的 `confirm` / `confirms` / `filtersModels` / `placement` 未透传；
- `auth.checkin` 的 `action_required` 结果与 `magpie.checkinActionRequired` 探测；
- `@ai-sdk/google` 的 Code Assist 内层协议；
- `chat.params` 非 JSON body、`auth.keysUrl` 等小项。

本轮在 worktree `C:/d/SourceCode/2027/dsh-cuckoo-update-apply-fix`（分支 `feat/261229-h00k5x-magpie-hooks-compat`，基线 `8943c22`）上按 magpie 的字段约定通用实现，不为任何具体插件写特判。

## 目标

- 逐项核对 magpie 真实约定（`internal/plugin/host.js`、`internal/provider/plugins.go`、`docs/subsystems/provider-plugins.md`、`internal/gui/assets/cardactions.js`、已安装插件的实际字段），按价值/风险落地；
- 新增逻辑集中在可测试的纯模块（`lib/magpie/hooks.js`、`src/client/magpieHooks.ts`），loader / service / routes / UI 只做接线；
- 不破坏现有请求时续期、不写插件特判、不向日志/响应回显凭据；新计时器走 `safeTimer`/`dispose`；
- 用合成插件 + 本地 fixture 覆盖，不依赖真实账号/网络；更新审计档案与 INDEX。

## 方案

### 1. `auth.action`（用量卡按钮）——已实现（全链路）

**magpie 约定**（`host.js` `actionsOf`/`actionOf`、`cardactions.js`、`plugin_action.go`）：
- `auth.usage` 返回 `actions: [{ id ([a-z0-9_-]{1,40}), label, confirm?, labels?, confirms? }]`；只有插件实现了 `auth.action` 才保留，最多 4 个、id 去重、label 40 字、confirm 300 字、`labels`/`confirms` 按语言（各 16 种语言、值裁剪）；
- `auth.action(getAuth, provider, { id, signal }) → { message?, messages?, url? }`；`messages` 按语言；`url` 只有 `https:` 才透传（浏览器打开，插件不在本机发请求）；
- 只有该账号「最近一次 usage 读数」声明过的 id 才能执行（`cardActionIDs`），宿主重启后先读一次 usage；
- 执行后重读该账号 usage，让卡片反映变化；插件没有 `auth.action` 时按钮不显示。

**实现**：
- `lib/magpie/hooks.js`：`normalizeActions` / `actionText` / `normalizeActionResult`；`lib/magpie/usage.js` 改用 `normalizeActions(u.actions, { hasAction })`（旧测试相应更新：未声明 `hasAction` 时不保留 actions）；
- `lib/magpie/loader-host.js`：`makeInput().magpie.cardActions = true`；`usageOf` 记录该账号的按钮 id；新增 RPC `action` → `actionOf`（校验 id ∈ 最近读数、`fresh` 续期、`scope.run`、返回归一化结果）；`providers` 输出 `actions: !!auth.action`；
- `lib/magpie/service.js`：`usageAction(provider, account, id)` → 调 loader `action`，随后重读 usage 刷新 `usageCache`；`rebuild` 透传 `actions`；
- `lib/magpie/routes.js`：`POST /cuckoo/magpie/usage/action`；
- `src/client/MagpieView.tsx`：账号行按 `usage.actions` 渲染按钮（`actionLabel` 本地化）；有 `confirm`/`confirms` 时先弹确认框（问句用插件的）；执行中 `isLoading`；结果文案用 `messages`/`message`，https 链接在新窗口打开并显示可点链接；执行后重读该账号用量、不整页刷新；失败提示在账号行。

### 2. `auth.calls` ——已实现（后端能力）

**magpie 约定**（`host.js` `callsOf`）：`auth.calls(getAuth, provider, { since, own, signal }) → { calls: [{ rid, t, model, in, out, cache_read, cache_write, cost?, session?, own? }] }`；`own` 恒为 `true`（允许插件列出它自己为网关发出的调用）；无 `rid` 或 `t<=0` 的丢掉；`cost` 只认非负有限数；用于统计账号在别处（厂商编辑器/CLI）的用量。

**实现**：`hooks.js` `normalizeCallsResult`；loader RPC `calls` → `callsOf`（`fresh`、`scope.run`、`own: true`）；service `providerCalls(provider, account, since)`；route `POST /cuckoo/magpie/calls`；`providers` 输出 `calls: !!auth.calls`。

**取舍**：cuckoo 没有 magpie 的 `usage.jsonl` 账本与去重机制，本轮只提供「按需读取并归一化」的后端能力，不落盘、不做自动轮询/计费（避免引入半套账本造成重复计数）；UI 暂未展示。

### 3. `auth.import` / `importFrom` / `importFroms` ——已实现（全链路）

**magpie 约定**（`host.js` `importFiles` / `importOf`）：`auth.import(texts, { signal }) → 一个或多个登录结果`（`{ type: 'success', ... }` 与 callback / api authorize 同形，或 `{ type: 'failed', error, accountId? }`）；每个 success 按登录结果保存（同一账号覆盖、不重复新增），最多 100 个；`auth.importFrom` 是选文件提示，`auth.importFroms` 是其按语言版本；`providers` 列 `importable` + 提示文案。

**实现**：`hooks.js` `normalizeImportResults`；loader RPC `import` → `importOf`（`freshKey` + `scope.run`、`saveSignIn` 走 `sameAccount` 合并、逐条 `added/updated/failed`，`user` 取 `accountId`/`metadata.email`/`email` 同 magpie `whoOf`；修复 `plainAnswers(null)` 空值兜底）；`providers` 输出 `importable/importFrom/importFroms`；service `importProviderAccounts(provider, texts)`（有新增/更新后 `refresh`）；route `POST /cuckoo/magpie/accounts/import-plugin`；`MagpieView` 详情弹窗在 `prov.importable` 时显示「从文件导入账号」按钮 → 弹窗（提示用 `importFrom`/`importFroms`，`FileInput` 选文件或 `TextArea` 粘贴，逐条结果）。

### 4. 后台主动续期（`auth.refresh` / `refreshLead` / `keepAlive`，magpie `keepSignedIn`）——已实现

**magpie 约定**（`host.js` `renewAt`/`renewal`/`renewLocked`/`keepSignedIn`/`keepsAlive`/`leadOf`/`retryAfter`；`plugin_keepalive.go`）：
- 插件可实现 `auth.refresh(auth, provider) → 要覆盖的字段（access/refresh/expires/…）`，没有可续的就返回空；抛错表示失败，`error.signIn === 'expired'` 表示厂商永久拒绝（标记需重新登录）；
- `auth.refreshLead`：到期前多久续（毫秒，缺省 5 分钟，上限 24h）；`auth.keepAlive === false` 表示不后台续（只在被使用时续）；
- 到期时间 = `expires - refreshLead`；同一账号同一时刻只续一次（请求与后台共享）；续期失败退避 `min(30s * 2^(n-1), 30min)`（只对同一凭据），`gone` 的不再自动续；重新登录/凭据变化后重新开始；
- 后台只续「已登录且未被标记、插件未关闭」的账号，不续 API key 账号；请求/列表/用量/签到前对到期账号先 `fresh`（最多等 15s，超时先用旧凭据）。

**实现**：
- `hooks.js`：`refreshLeadOf` / `keepsAlive` / `renewAtOf` / `retryAfter` / `secretOf` / `authChanged` / `dueRenewals`（纯排程函数）；
- `loader-host.js`：`renewalOf`（同账号单飞）、`renewLocked`（重读凭据→`auth.refresh`→校验未被登出/重登→合并字段写回→`dropLoader`→发 `auth`/`signIn` 事件；失败退避/`gone`；`expired` 发 `signIn: expired`）、`fresh`（在 `getLoader`/`models`/`usageOf`/`checkinOf`/`actionOf`/`callsOf` 前调用）、RPC `keepSignedIn`；`makeClient().auth.lock({path:{id}}, fn)`（同账号串行、等宿主续期结束、嵌套直接执行，对齐 magpie `underRenewLock`；已安装的 Qoder/WorkBuddy 插件实际用到）；
- `service.js`：`scheduleKeepAlive` / `runKeepAlive`（`safeTimer` 受管；按 `dueRenewals` 的 `nextAt` 排程，单次最多等 5 分钟；无 `renews` 账号不排程；失败退避记录 `renewFailed` 只在内存；`dispose` 清理计时器与状态；`refresh()`/`start()` 后重排）；`rebuild` 透传 `renews`/`renewLead`；
- `loader` 的 `providers` 输出 `renews`/`renewLead`（`keepsAlive` 且 `refreshLead` 默认 5 分钟）。

**取舍**：没有实现跨进程的续期锁文件（magpie 的 `lockRenew` 文件锁）：dsh-cuckoo 只有一个 loader 子进程是 auth.json 的写入者（`auth.set`/登录/导入都经它），进程内单飞 + `auth.lock` 已能避免同一账号并发花掉一次性 refresh token；与独立 magpie 客户端同时运行时各自的 `auth.json` 不同文件，不需要跨进程锁。

### 5. `provider` / 模型级高级字段 ——已实现透传（不改变路由语义）

**magpie 约定**（`host.js` `info()`、`plugins.go`）：
- provider 级：`website`（只认绝对 https，`websiteOf`）、`decide`（决策 API，插件 fetch 的 `base/systemone`）、`searches`（上游自己回答 web_search）、`deferredTools`（上游 Anthropic 接受 Claude Code deferred tools）、`passthrough`（原样转发 agent 请求）；
- 模型级：`decides` / `searches` / `searchTool` / `tag` / `also`（模型还支持的其他 AI SDK 包，按它们转协议）/ `former`（旧 id）/ `serviceTiers`；config 里 `disabled: true` 的模型不列出。

**实现**：`hooks.js` `providerFlagsOf` / `modelExtrasOf`；loader `buildProviders`、`providerInfoOf`、`normalizeConfigModels`（跳过 disabled）、`normalizeModel`、`providers` 输出；service `rebuild` 的 provider meta、`normalizeModels`、`modelCatalogEntry`。

**取舍（为何只透传）**：
- `decide`（System One 决策 API）：cuckoo 没有 magpie 的 `/v1/systemone` 分类器路由与决策模型概念，透传字段供 UI/后续使用，不实现决策调用；
- `searches` / `deferredTools`：DSH 侧没有对应「上游自答 web_search / deferred tools」的协议场景（cuckoo 的请求由 DSH 编码后转发），保留字段供展示与后续；
- `also`：cuckoo 按模型的 `npm` 选协议，`also` 是「同一模型还支持哪些协议」的声明；cuckoo 的 DSH 适配器只按当前模型 `npm` 编码，不做客户端协议原样转发（magpie 的 passthrough 场景），因此保留字段，暂不参与协议选择；
- `website`：管理页本轮未展示（插件详情已有 npm/源码/主页链接），字段已透传可用。

### 6. `auth.options` 的 `confirm` / `confirms` / `filtersModels` / `placement` ——已实现

**magpie 约定**（`host.js` `optionsOf`）：`confirm` 300 字、`confirms` 按语言；`filtersModels: true` 表示开关打开时插件的模型列表会少列（编辑器在模型区提示）；`placement: 'top'` 表示选项针对整个插件，画在账号区下面、路由上面，其余画在模型下面。

**实现**：`hooks.js` `normalizeOptions` 补 `confirm` / `confirms`；loader `optionDefsOf` 改用之；service 原样带过；`src/client/magpieHooks.ts` `optionLabel/optionDescription/optionConfirm/isTopOption/optionValueOf/activeModelFilters`；`MagpieView` 按 `placement` 分两组渲染（「插件选项」在账号/路由下、「模型相关选项」在模型下），开启带 `confirm` 的选项前先弹确认框；打开的 `filtersModels` 选项在模型筛选框下方提示「只列出部分模型」。

### 7. `auth.checkin` 的 `action_required` 与 `checkinActionRequired` ——已实现

**magpie 约定**（`host.js` `checkinOf`、`host.go`）：`outcome` 可为 `action_required`（需要用户到厂商页面手动处理，如选账单账号/同意条款，插件不代做；`message` 说明做什么、去哪里）；magpie 当天不再自动重试，用户手动点「立即签到」才再问；`magpie.checkinActionRequired: true` 供插件探测；未知 `outcome` 归为 `failed` 并带原因。

**实现**：`makeInput().magpie.checkinActionRequired = true`；`hooks.js` `normalizeCheckinResult`（未知 outcome → `failed` 带 `the plugin answered "x": ...`；`signIn` 保留）；loader `checkinOf` 用归一化结果并发送 `signIn` 事件（返回值或抛错里的 `signIn`）；service `runCheckins` 改为只有 `failed` 当天自动重试（`action_required`/`captcha` 不再每 30 分钟重试；手动 `checkin` 仍可执行）；`MagpieView` 的 `checkinSummary` 已有 `action_required` 分支（warning 文案），手动按钮在 warning 时显示「重新签到」。

### 8. 未做项及原因（明确保留，不是半成品）

- **`@ai-sdk/google` 的 Code Assist 内层协议**：magpie 的 `pluginProtocol` 把 `@ai-sdk/google` 归为 `CodeAssist`，但实际请求走的是 `@ai-sdk/google` 自己的路径 `POST {base}/models/{model}:streamGenerateContent?alt=sse`，请求体是 Gemini 的 `generateContent` 结构（`contents`/`parts`/`systemInstruction`/`tools.functionDeclarations`/`generationConfig`），magpie 的 `pluginFetch` 只在网关 `/v1internal:` 路径上拆 Code Assist 信封，插件 fetch 拿到的就是 Gemini 原生请求。cuckoo 的 `protocol.js` 目前只有 anthropic/chat/responses 三套编解码，新增 Gemini 编解码（含 `functionCall`/`functionResponse`/`thought` 签名/usage 映射）工作量与风险都大，本轮不做，`protocolForNpm('@ai-sdk/google')` 仍归 chat（已在 `protocol.js` 注释与审计档案记录）。插件若把 Gemini 模型按 OpenAI 兼容格式暴露（npm 为 openai-compatible）可正常工作。
- **`auth.keysUrl`**：magpie 的 `keysUrl` 是 provider 配置（内置/自定义 provider）里「获取 API Key 的页面」链接，不是插件 `auth` hook 的字段；插件 `auth` 里没有 `keysUrl` 约定（搜索 magpie 全部源码确认 `auth.keysUrl` 不存在）。插件在 `auth.action` 返回的 `url` 已覆盖「打开厂商页面」的需求，故不新增字段。
- **`chat.params` 非 JSON body**：magpie 的 `chat.params` 本就只处理 JSON body（采样参数是 JSON 顶层字段）；非 JSON 请求体原样发出，保持不变。
- **`auth.calls` 的 UI / 自动轮询**：见第 2 节取舍。
- **`provider.localModels`**：magpie 源码中不存在该字段（grep 全仓 `localModels` 仅命中一个 Go 测试里的本地变量名），不实现。
- **`magpie.searchCards` / `askedOnlySearches` / `chatSearches`**：cuckoo 没有 magpie 的搜索卡片解码与搜索路由，继续声明为 `false`。
- **`auth.cli`（插件声明依赖的厂商 CLI 安装）**：本轮未实现（现有插件未声明；属于安装器能力，需单独评估下载/执行外部 CLI 的风险）。

### 测试

- `scripts/test-magpie-hooks-compat.mjs`（新增）：纯逻辑（actions/options/checkin/calls/import/provider+model 字段/renew 排程）+ 加载器 E2E（合成插件覆盖 action 白名单与 https url、本地化、`client.auth.lock`、calls、import 新增/更新/失败、checkin `action_required`/未知 outcome/signIn 事件、keepSignedIn 成功/未到期/临时失败退避/gone、fresh、keepAlive:false）；
- `scripts/test-magpie-hooks-service.mjs`（新增）：service 层续期排程/`dispose`/`usageAction`/`providerCalls`/`importProviderAccounts`/自动签到 `action_required` 不重试/`rebuild` 透传；
- `scripts/test-magpie-hooks-ui.mjs`（新增）：`magpieHooks.ts` 的本地化回退、选项值/filtersModels 提示；
- `scripts/test-magpie-compat.mjs`：更新旧 `normalizeUsage` 断言（actions 需 `hasAction: true`）。

## 验收标准

- [x] `auth.action`：usage 的 actions 归一化（含 labels/confirms、白名单、最多 4 个）；loader `action` RPC 校验 id 属于最近一次 usage 读数、`fresh`、`scope.run`、https url 才透传；service/route/UI 全链路；确认框用插件问句；执行后重读用量；无 `auth.action` 的插件不显示按钮。
- [x] `auth.calls`：loader `calls` RPC（`own: true`）、归一化、service、route、`calls` 能力标记；不落账本（原因已记）。
- [x] `auth.import`：loader `import` RPC（同一账号覆盖、逐条 added/updated/failed、最多 100 条）、`importFrom`/`importFroms` 透传、service、route、UI 导入弹窗。
- [x] 后台续期：`auth.refresh`/`refreshLead`/`keepAlive` 按 magpie 语义；`fresh` 在 loader/models/usage/checkin/action/calls 前；`keepSignedIn` 后台排程走 `safeTimer`、`dispose` 清理；失败退避与 `gone`；`client.auth.lock`；不写 provider 特判。
- [x] `provider` 的 `website`/`decide`/`searches`/`deferredTools`/`passthrough` 与模型 `decides`/`searches`/`searchTool`/`tag`/`also`/`former`/`serviceTiers`、config `disabled` 透传并进入 snapshot。
- [x] `auth.options` 的 `confirm`/`confirms`/`filtersModels`/`placement` 透传 + UI 确认/分组/filtersModels 提示。
- [x] `checkin` 的 `action_required` 保留、`checkinActionRequired: true`、未知 outcome 归 `failed`、`signIn` 事件；自动签到当天不重试 `action_required`、手动可重试。
- [x] 未做项（Code Assist、`keysUrl`、`localModels`、非 JSON `chat.params`、calls UI、`auth.cli`）在档案写明原因，无半成品。
- [x] `node --check` 改动 JS 通过；`npm run build:client` 成功并提交 `client/client.js`；`node --test scripts/test-magpie-*.mjs` 全部通过（111 个，含新增 3 个文件）。
- [x] 未 push、未合并 dev、未改主 worktree / 运行中 DSH / `~/.dsh` 数据。
- [ ] 合并后由 lead 在运行中 DSH 验收：真实插件（含带 `auth.action` 的插件如已安装的 Raccoon 每日积分按钮）的用量卡按钮、选项确认/分组、从文件导入、后台续期与 `action_required` 签到。

发布：0.0.20
