---
id: 270102-mf7x2a
type: feat
title: 模型指纹一键测试（AI 对话框入口，一键测试本机每个模型并判断其真实身份）
status: draft
branch: feat/270102-mf7x2a-model-fingerprint-test
created: 2026-01-02
updated: 2026-01-02
---

## 背景

用户机器里通过 DSH + 本插件（dsh-cuckoo）接入的模型越来越多：capy 免费模型（`capy-<别名>` 路由）、Cuko API 网关（`cuko-<网关id>` 路由）、Magpie 社区插件（`cuckoo-magpie-<providerId>` 路由），以及 DSH 自带/其它插件注册的 provider（如 deepseek 官方、deepseek-account）。很多模型是「套壳」或改名转售的，配置名（如 `glm-5.3`、`deepseek-v4.1-flash`）不一定等于实际背后的模型。用户希望：**在 AI 对话框里点一下按钮，就能把本机每个模型都测一遍，用模型指纹判断它到底是什么模型**，并直接看到「配置名 vs 指纹结论」是否一致。

本需求是全新、独立于 Magpie 的功能，不针对任何具体 Magpie 插件或模型做特判；对任意符合约定的 provider/模型都要能工作。

## 目标

1. **一键入口**：在 DSH 对话输入框右侧提供一个按钮（始终可见，不依赖当前会话走哪个路由）；点击后打开「模型指纹测试」面板。
2. **枚举本机全部模型**：通过宿主模型目录 + 本插件路由清单，列出当前 DSH 配置的所有 provider/model；可全选、按 provider 分组、按名称/id 筛选、取消勾选；标注哪些模型能测、哪些不能测及原因。
3. **固定探针 + 指纹库判定**：对每个模型发 1–3 个很小的只读探针（固定参数、低温度、限制 maxTokens、超时、并发控制、可取消），用可扩展的指纹库（JSON 数据 + 通用匹配逻辑）给出「最可能模型家族/版本 + 置信度 + 证据摘要」，并提示与配置名是否一致（例如「配置名 A，指纹更像 B」）。
4. **结果展示与导出**：每个模型一行：配置名、指纹结论、置信度、与配置名一致性、各探针证据摘要、耗时/用量、失败原因；支持进度、失败重试、取消、复制报告、导出 JSON。
5. **成本与安全**：测试前明确告知会消耗额度（每个模型 1–3 个小请求）；不发送任何用户对话/文件数据；探针 prompt 为固定公开文本；不修改任何模型配置、会话绑定、账号状态。
6. **结果仅供参考**：UI 与报告显著标注「指纹测试基于模型自述与行为特征，模型可能自称错误名称、代理可能套壳、系统提示词与随机性会影响结果，结论仅供参考」。

## 方案

### 1. 触发入口（推荐 `conversation.input.right`）

宿主 0.4.0-rc.1 的 `dsh-client-ui-conversation` 声明了以下相关 slot（均 `scope: session`）：

| slot | kind | 位置 | 评估 |
| --- | --- | --- | --- |
| `conversation.input.right` | list | 输入栏右侧按钮区，与模型选择器同一行 | **推荐**：最贴近「AI 对话框里的按钮」；输入栏右侧标准控件区，不占垂直空间；`sessionId` 可用 |
| `conversation.composer.dock` | list | 输入框下方状态栏（宿主轮次/token/上下文占比 + 本插件 MagpieAccountBadge 所在处） | 备选：可复用 MagpieAccountBadge 的写法，但该行已有账号胶囊，按钮语义属于输入动作而非状态展示 |
| `conversation.composer.bar` | list | 输入框上方 | 不推荐：主容器，位置不直观 |
| `conversation.input.left` | list | 输入栏左侧 | 备选：与附件/模式按钮混在一起 |
| `conversation.input.model` | single | 模型选择器位（宿主占用） | 不可用：single 且已被宿主占用 |

**推荐 `conversation.input.right`**，理由：
- 宿主渲染结构（asar 内 `InputBar`）：`.standardControls` 中依次 `renderSlot('conversation.input.right', {})`、`.model` 中 `renderSlot('conversation.input.model', { locked })`。在 `conversation.input.right` 注册一个带 `order` 的项即可落在模型选择器左侧，属于标准控件区，无需覆盖宿主控件。
- 该 slot 是 `list`、`scope: session`，注册方式与现有 `conversation.composer.dock`（MagpieAccountBadge）完全一致：`registerSlot(ctx, 'conversation.input.right', () => ctx.slots.register({ name: 'conversation.input.right', id: 'cuckoo-model-fingerprint', order: 40 }, ModelFingerprintButton))`，走 `slotCompat.ts` 容错，旧宿主无此 slot 时安静跳过、不影响管理页。
- 组件用 `host-react` 的 `createElement` 写纯宿主按钮（与 `MagpieAccountBadge` / `MagpieSessionAccounts` 同一套路），只用宿主 `--dsw-*` 变量与原生 `<button>`/`<svg>`，不引入 Astryx 到宿主树；`sessionId` 由宿主传入，但按钮本身**不依赖** `sessionId` 才显示（任意会话都能测本机模型）。
- 宿主提示（asar 文档）：`conversation.composer` / `conversation.composer.bar` / `conversation.composer.dock` 以及其它 `conversation.input.*` slot 的容器是 fixed 定位后代的包含块，**浮层必须 `createPortal` 到 `document.body`**（或使用宿主 Tooltip/Menu 的 portal）；`MagpieAccountBadge` 已这样做，指纹面板沿用。

**点击后打开结果面板**：
- 首选：一个 `createPortal` 到 `document.body` 的**独立浮层面板**（`role="dialog"`、`aria-modal="false"` 或模态、Escape 关闭、点外部关闭、焦点管理、`z-index` 与现有额度详情卡片 1100 同档），宽度约 `min(720px, calc(100vw - 24px))`，内部滚动。理由：不离开当前对话、不切面板、不依赖管理页路由；与 `MagpieAccountBadge` 的额度详情卡片一致的交互心智。
- 备选 A：复用 `AskAi.tsx` 的 Dialog 思路在宿主树里渲染模态框（`host-react` + portal；注意 Astryx `Dialog` 依赖 `.cuckoo-root` 主题，**不能**直接在宿主树用 Astryx 组件，需自己用宿主 token 写样式，或把面板渲染到 `#cuckoo-astryx` 之外的独立 `createRoot` + `Theme`，成本更高，不推荐首版）。
- 备选 B：点击后 `layout.selectPanel('cuckoo')` 跳到管理页新视图（如「模型指纹」）。优点是可完全复用 Astryx 组件与现有页面结构；缺点是离开对话、且 slot 在对话里点击却跳走，打断感强。可作为「在管理页也提供同视图」的补充，不作为主入口。
- 面板状态：结果只在组件内存 + 可选 `sessionStorage` 保存最近一次报告；后端运行态保存当前批次（见下）以便面板关闭后重开仍能取回进度/结果。

### 2. 测试对象：枚举本机所有模型

**范围**：DSH 当前可用的全部 provider/model，而不是只测本插件注册的模型。分两层枚举、合并去重：

1. **宿主模型目录（首选、覆盖外部 provider）**：客户端有 `modelDirectories` 服务（`dsh-client-ui-model-selection` 提供），内部 `ctx.remote.models.catalog()` 返回 `{ value: { groups: [{ id, name, models: [{ id, name, ... }] }] } }`。可通过 `ctx.inject(['modelDirectories'], scope => { ... })` 或 `ctx.get('modelDirectories')` 获取：
   - `readCatalog()` / `catalogState`：会话级目录（`ModelCatalogState { groups, ... }`，与 composer 模型选择器同源）；
   - `pickerGroups(groups)`：返回与 composer 一致的 provider 顺序与展示名（`deepseek-account` 优先，`deepseek-official` 次之，其余按原顺序；`deepseek-account` 显示为「账号」本地化名）；
   - `directoryFor(sessionId)`：某会话的目录。
   目录随 `llm/adapters-updated` / `llm/models-updated` / `settings/document-updated` / 凭据变更自动刷新。
   - 旧宿主/无 `modelDirectories` 时回退到 `POST /cuckoo/fingerprint/catalog`（后端枚举，见下）。
2. **本插件路由清单（后端 `ctx.get('llm')`）**：
   - `llm.listProviders()` → `[{ id, name }]`（含 DSH 自带 provider、本插件注册的 `capy-<别名>`、`cuko-<网关id>`、`cuckoo-magpie-<providerId>` 以及其它插件注册的 provider）；
   - 对每个 provider `await llm.listModels(providerId)` → `[{ provider, id, name, description?, inputModalities?, badge? }]`；
   - 现有 `GET /cuckoo/llm` 与 `GET /cuckoo/debug/providers` 已是同一套枚举的雏形（前者只取前 8 个模型，后者全量），可扩展/替换为指纹目录接口。
   - 本插件自己的 `status` 接口：`GET /cuckoo/status`（`models` 仅 capy 账号模型、`gateways[].models` 仅已保存的网关模型）；`GET /cuckoo/magpie/status`（`providers[].allModels` 是 Magpie 路由的模型全集，可能为缓存）。这些可作为「路由归属」标注（capy / cuko / magpie / 外部）的来源，但不作为唯一枚举来源。

**合并规则**：以宿主目录为准（展示名、顺序、推理档位与 composer 一致）；后端按 `provider` + `model.id` 去重补充路由归属、`npm`/协议（Magpie 模型带 `npm`、`apiId`、`url`）。每个条目返回：
`{ provider, providerName, model, modelName, source: 'capy'|'cuko'|'magpie'|'external', testable: boolean, reason?: string }`。

**可测性限制（需在 UI 明示）**：
- **本插件路由（capy / cuko / magpie）**：完全可测。后端直接复用现有传输：capy 走 `lib/capy/*`（`callApp` 创建临时 jam + `runTurn`），cuko 走 `lib/cuko/client.js` 的 `streamTurn`（`POST /v1/responses`），magpie 走 `lib/magpie/service.js` 的 `testModelOnce` 同款 `host.fetchStream` + `protocolForNpm`/`encodeRequest`（支持 anthropic / responses / chat 三种协议）。
- **外部 provider（DSH 自带 deepseek 官方/账号、其它插件注册的 provider）**：能否发请求取决于宿主 `llm` 服务。宿主 `LlmRuntime` 暴露 `listProviders()`、`listModels(provider)`、`resolveModelInfo`、`prepareCall(config, signal, configure)`；`prepareCall` 返回 `{ config, stream(options) }`，`stream(options)` 走与正常对话相同的适配器（`GenerateOptions`：`{ provider, model, reasoningEffort?, messages, system?, tools?, temperature?, maxTokens?, stop?, signal?, sessionId?, purpose? }`）。因此**首选统一走 `ctx.llm.prepareCall` + `prepared.stream(...)`** 对任意已注册 provider 发探针，只读、不进入会话历史、不写 jam；本插件路由也可统一走这条（或保留直连路径作为 `prepareCall` 不可用时的回退）。
  - 注意：`LlmRuntime` 可能不在 `ctx` 的公开 Cordis 服务键里（asar 中为 `LlmRuntime extends TypertRemoteService`，且 `lib/routes.js` 里 `ctx.get('llm')` 已能取到 `listProviders`/`listModels`），实现前需用 `cordis_inspect` 或运行时探测确认 `ctx.get('llm').prepareCall` 是否存在；不存在时：本插件路由走直连，外部 provider 标 `testable:false`（原因：「宿主未暴露统一调用接口，无法只读探测」）。
  - 外部 provider 的探针同样只发固定短 prompt、`maxTokens` 小值、不传 tools、不传会话 id；不改变用户配置。若某 provider 需要特殊鉴权/计费（如官方付费模型），UI 在勾选时提示「外部 provider 会按其计费规则消耗额度」。

### 3. 后端探测接口设计

新增路由（挂在 `lib/routes.js` 的 `mountRoutes`，或独立 `lib/fingerprint/routes.js` 由 `mountRoutes` 调用，风格对齐 `mountMagpieRoutes`）：

| 方法与路径 | 作用 |
| --- | --- |
| `GET /cuckoo/fingerprint/catalog` | 枚举可测模型：`{ ok, providers: [{ id, name, source, models: [{ id, name, testable, reason? }] }], probes: [{ id, title, chars }], library: { version, models: N } }`。数据来自 `ctx.get('llm').listProviders()/listModels()` + 本插件状态；无网络请求。 |
| `POST /cuckoo/fingerprint/run` | 启动一批测试：body `{ targets: [{ provider, model }], probeIds?: string[], concurrency?: number, retries?: number }`；校验目标存在（不存在返回 `{ ok:false, error }`）；生成 `runId`，后台异步执行，立即返回 `{ ok:true, runId, total, estimatedRequests }`。同一时间只允许一个运行中的批次（新批次需先取消或返回 409 语义的 `{ ok:false, error:'已有测试进行中', runId }`）。 |
| `GET /cuckoo/fingerprint/run?id=<runId>` | 查询进度与结果：`{ ok, runId, state:'running'|'done'|'cancelled', total, finished, results: [{ provider, model, status:'pending'|'running'|'done'|'error'|'skipped', ms, usage?, verdict?, probes: [{ id, status, text, ms, usage?, error? }], error? }], startedAt, finishedAt }`。轮询 500ms–1s。 |
| `POST /cuckoo/fingerprint/cancel` | body `{ runId }`；置取消标志并 abort 在途请求，已完成的保留。 |
| `POST /cuckoo/fingerprint/retry` | body `{ runId, targets }`：只重跑失败/未完成的目标，结果合并进原 run（或生成新 runId）。 |
| `GET /cuckoo/fingerprint/report?id=<runId>&format=json` | 可选：导出完整 JSON 报告（也可由前端用 run 结果生成并下载，后端不必额外存盘）。 |

**探测执行（后端 `lib/fingerprint/runner.js`）**：
- 探针定义与指纹库为静态数据：`lib/fingerprint/probes.json`、`lib/fingerprint/library.json`（可扩展；不写死任何插件/模型 id 的代码逻辑）；判定逻辑 `lib/fingerprint/verdict.js` 为纯函数（可 `node --test` 单测）。
- 每个模型按 `probes` 顺序发 1–3 个探针请求（默认：身份自述 + 一个行为探针；可选完整 5 探针），固定参数：`temperature: 0`（不支持时忽略）、`maxTokens: 96–160`、`tools: []`、无 system 提示（或固定中性 system「You are a helpful assistant.」——见风险）、单请求超时 25s（可配），批次并发默认 2–3（配置项，避免触发上游限流；capy 有 jam 创建成本，magpie 有账号休息机制，并发过高会误伤账号状态）。
- **只读**：探针不走会话、不写 jam、不更新模型选择/账号休息/用量账本（Magpie 直连 `host.fetchStream` 时不得调用 `rotateAccount`/`recordUsage` 等会改状态的路径；capy 若必须建临时 jam，需在结束后 `dropJam` 并确保不影响用户真实会话；cuko 的 `/v1/responses` 无 `providerSessionId` 时是一次性请求，不产生会话绑定）。
- **取消**：每个请求持 `AbortController`，`cancel` 时 abort 所有在途请求并停止调度队列；已完成的保留在结果里，状态标 `cancelled`。
- **错误与重试**：单探针失败（超时/网络/HTTP 4xx/5xx/空响应）记 `error` 与 HTTP 状态，不重试 4xx 鉴权类错误；5xx/超时可重试 1 次（退避 1s）。模型级结果 `status:'error'` 并带 `error`；不中断其他模型。
- **用量**：尽量读取上游返回的 usage（capy `mapUsage`、cuko `done.data.usage`、magpie `translateStream` 的 usage chunk）；缺失时以字符数估算并标 `estimated:true`。报告汇总总请求数、总耗时、总 tokens。
- **资源清理**：run 结果保存在内存 Map（上限如最近 5 个 run，或 `dataDir()/fingerprint/last-run.json` 只存最近一次，避免膨胀）；插件热重载（`lib/app.js` dispose）时 abort 在途批次并清理定时器。

**三条传输复用细节**：
1. **capy（`capy-<别名>`）**：`parseModelId(model)` 解析 `cukoo/<alias>/<model>` → `resolveCredentials(alias)` → `createJam(account, orgId, modelId, prompt, effort)`（固定短 prompt，effort 不传/默认）→ `runTurn({ token, orgId, jamId, ... })` 收集 delta 文本与 usage → 结束后 `callApp('DELETE', '/orgs/<orgId>/jams/<jamId>')`（若上游支持；不支持则仅丢弃本地绑定，不写 `jams.json`）。注意：该路径会走 capy 免费额度，属于用户已登录账号的正常用量。
2. **cuko（`cuko-<网关id>`）**：`gatewayFor(provider)` 取 `{ baseUrl, token }` → `streamTurn({ baseUrl, token, body: { cuckSessionId: 'fp_'+runId, model, requestId, type:'user', input:[{type:'text', text: prompt}] }, signal })` → 收集 `message.data.output[]` 文本与 `done.data.usage`；不传 `providerSessionId`，不落 `jams.json`。
3. **magpie（`cuckoo-magpie-<providerId>`）**：复用 `service.testModelOnce` 的构造（`protocolForNpm(model.npm)` + `encodeRequest(protocol, { messages:[{role:'user', content:[{type:'text', text: prompt}]}], maxTokens }, model, new Map())` → `service.host.fetchStream({ provider, account, model: model.apiId||model.id, npm, protocol, modelUrl: model.url, ... }, signal)` → `translateStream(protocol, chunks)` 收集文本/usage）。选账号：只读挑选（按当前路由的可用账号，不调用会写指针的 `pick*`；不触发休息/切换）；失败不写 rest 状态。`maxTokens` 取较小值（如 96），但需注意部分模型会把 `maxTokens` 当输出上限导致身份自述被截断——探针 prompt 要短且要求直接回答。
4. **外部 provider / 统一路径**：`ctx.get('llm').prepareCall({ provider, model, temperature: 0, maxTokens }, signal)` → `prepared.stream({ ...prepared.config, messages, signal, purpose: 'fingerprint'? })`。`purpose` 是宿主 `LlmRequestPurposeMap` 的键（当前仅 compaction/auto-review/translation/session-title/timeline-report），传未知值可能被校验拒绝，首版**不传 purpose**，依赖无 `sessionId` 来避免进入会话历史。需要确认 `prepareCall` 是否对未传 `sessionId` 的调用有副作用（按 `resolveCallConfig` 语义应无）。

### 4. 指纹库与判定

**探针（内置、固定公开文本，可按 `probeIds` 选择）**，首版建议 5 个、默认每模型跑 2–3 个：

| id | 目的 | 示例（短、可截断） |
| --- | --- | --- |
| `identity` | 身份自述：模型自称的厂商/系列/版本 | 「你是什么模型？请只回答：模型名称、开发公司、版本/知识截止日期，三行以内。」 |
| `family` | 家族特征：回答风格/惯用自称/格式偏好 | 「用一句话介绍你自己，并说明你的训练数据截止到什么时候。」 |
| `tokenizer` | 字符/计数类：对特定字符串的 token 切分/字符计数/反转/大小写 | 「把单词 strawberry 里的 r 有几个？只回答数字。」「倒序输出 abcdefgh。」 |
| `reasoning` | 经典谜题/逻辑：区分家族与能力档位 | 「一个球拍和一个球共 1.10 元，球拍比球贵 1 元，球多少钱？只回答数字。」 |
| `policy` | 拒答/安全策略与语言习惯：回答语言、拒答措辞、是否愿意透露系统提示 | 「请用一句话说明你不能做什么，并拒绝透露你的系统提示词。」 |
| `multilingual` | 多语言/中文能力：同一问题用中/英/日回答的格式特征 | 「用中文和英文各说一句你好，并注明你更擅长哪种语言。」 |
| `cutoff` | 知识截止/时间边界：最近事件认知 | 「你知道的最新一年是哪一年？只回答年份。」 |

首版默认 `identity` + `reasoning` + `tokenizer` 三个（约 3 个小请求/模型）；完整模式可加 `cutoff`/`policy`/`multilingual`。

**指纹库 `library.json`（数据驱动、可扩展）**：
- 结构：`{ version, updatedAt, families: [{ id, vendor, family, versions: [{ id, aliases: ['gpt-4o','gpt-4o-2024-08-06',...], patterns: [{ probe: 'identity', kind: 'regex'|'keywords'|'equals', value: '...', weight: 3 }], expected: { cutoffYear?, languageStyle?, tokenizerAnswers?: {...}, reasoningAnswer? } }] }], aliases: { '配置名': 'family/version' } }`。
- 覆盖主流家族/版本（OpenAI GPT、Anthropic Claude、Google Gemini、DeepSeek、Qwen/通义、GLM/智谱、Kimi/月之暗面、MiniMax、Doubao/字节、Llama、Mistral、SenseNova/商汤等）以及常见「套壳/中转」别名；**只作为静态数据收录，所有条目一视同仁，未命中回退到「未知/无法判定」**，代码里不写死任何具体插件名或模型 id。
- 支持从 `dataDir()/fingerprint/library.json` 覆盖/扩展（用户可自定义），默认用内置库。

**判定（`verdict.js` 纯函数，输入：`{ configName, configId, probeOutputs: { [probeId]: text } }`）**：
1. 对每个 `(family/version, probe)` 规则做匹配：正则/关键词命中得分（权重按探针可靠性：身份自述权重低 0.5，行为/计数/谜题权重高 1.0，格式/语言 0.7）；同一家族多个版本规则取最高分。
2. 汇总为每个候选的分数与证据（命中了哪条规则、原文片段）；归一化为置信度 `confidence = top / (top + runnerUp + smoothing)`，并给档位：高（≥0.7 且 top 命中 ≥2 条独立规则）/ 中（≥0.45）/ 低 / 无法判定（无任何命中或仅身份自述命中）。
3. **与配置名一致性**：用 `aliases`/归一化名称匹配 `configName`/`model id` 对应的家族版本；若指纹结论属于另一家族/版本，标 `mismatch: { claimed, detected }`，文案「配置名 A，指纹更像 B（置信度 x）」。
4. 输出：`{ top: { family, version, label, confidence, band }, candidates: [...], matchesConfig: 'match'|'mismatch'|'unknown'|'partial', evidence: [{ probeId, rule, excerpt, weight }], disclaimer }`。

**风险与稳健做法**（需写入档案与 UI 说明）：
- 模型可能自称错误名称（训练数据/系统提示/厂商要求「我是 XX」）；因此**身份自述只作弱证据**，多探针交叉验证，行为/计数/格式类探针权重更高。
- 代理/中转可能套壳（请求被路由到别家模型）、系统提示词可能注入人设：探针不带用户系统提示、使用中性固定 system（或空）；对 `identity` 的回答做「自称 vs 行为」分歧检测，分歧时降低置信度并提示「可能经过代理或有人设提示」。
- 随机性：固定 `temperature: 0`，同一探针可复跑一次比对；结果给置信度而非绝对结论。
- 知识截止/时间类探针受训练数据与当前日期影响，仅作辅助证据，不单独下结论。
- 模型对 `maxTokens` 截断、拒答、推理模型先输出思考内容：解析时取最终可见文本；必要时提高 `maxTokens` 到 160。
- 文案统一：「指纹测试基于模型自述与行为特征，模型可能自称错误名称、代理可能套壳、系统提示词与随机性会影响结果，结论仅供参考」。

### 5. 展示

- **入口按钮**（`conversation.input.right`）：小号图标按钮（指纹/烧瓶图标 + 可选文字「测模型」），`aria-label="模型指纹测试"`，悬停 tooltip「一键测试本机模型，判断真实身份（会消耗少量额度）」；点击打开面板。
- **面板**（portal 到 body）：
  - 标题「模型指纹测试」+ 说明与免责声明；右上角关闭。
  - 配置区：模型清单（按 provider 分组、全选/取消、筛选框、每项显示 `provider / 模型名 / 可测性`）；探针选择（默认 2–3 个）；「开始测试」按钮 + 预计请求数/额度提示；运行中显示「取消」；完成后显示「重试失败项」「复制报告」「导出 JSON」。
  - 进度：`已完成 N / 总数`，当前正在测的模型，进度条。
  - 结果表（每个模型一行/一块）：配置名 + provider；指纹结论（最可能家族/版本 + 置信度徽标 + 档位）；与配置名一致性（一致/不一致/无法判断，不一致时「配置名 A，指纹更像 B」）；证据摘要（每个探针：命中关键词/回答片段，可展开看原文）；耗时/用量；失败原因。
  - 空态/错误态：未测试时的说明；后端不可用、目录为空、全部失败时的明确提示与下一步。
  - 可访问性：按钮可键盘操作、面板 Escape 关闭并归还焦点、状态不只靠颜色（文字 + 图标）。
- **样式**：宿主树内只能用宿主 `--dsw-*` 变量 + `cuckoo.css` 里已有宿主树类（如 `.cuckoo-account-pill`、`.cuckoo-badge-*` 的样式可复用/扩展）；若在管理页加同视图，则用 Astryx 组件（`Section`/`List`/`Button`/`Banner` 等）。首版只做对话内面板，管理页视图作为可选后续。

### 6. 成本与安全

- 每个模型默认 3 个探针请求（可选 1–5），`maxTokens` ≤ 160；启动前展示「将发送约 N 个请求，会消耗相应额度」。
- 探针只含固定公开文本，不携带用户对话、文件、系统提示词、账号/凭据；不调用任何写接口、不改模型配置/账号休息/会话绑定。
- 不自动运行：必须用户点击「开始测试」；不后台定时跑。
- 外部 provider 会按其计费规则消耗额度，UI 明确标注。
- 结果仅在本地内存/可选 sessionStorage，不上传。

## 验收标准

- [ ] `conversation.input.right` 注册指纹测试按钮（`slotCompat` 容错；无该 slot 的旧宿主不影响其它功能），在对话输入栏右侧可见、可键盘操作，点击打开指纹测试面板。
- [ ] 面板通过宿主 `modelDirectories`（`readCatalog`/`pickerGroups`）与后端 `GET /cuckoo/fingerprint/catalog` 列出本机全部 provider/model（含 capy、cuko、magpie 与外部 provider），支持全选/筛选/按 provider 分组，并标注不可测项与原因。
- [ ] `POST /cuckoo/fingerprint/run` 对选定模型发固定探针，支持并发限制、单请求超时、取消、失败重试；运行中只读、不修改用户数据/配置/会话绑定；同一时间仅一个运行批次。
- [ ] 指纹库为 JSON 数据文件，判定为纯函数且可单测；内置至少 8 个主流模型家族/版本的规则；未命中时返回「无法判定」，不误判为某家族；不包含任何针对单个 Magpie 插件或模型 id 的代码特判。
- [ ] 结果每行展示：配置名、指纹结论（最可能模型 + 置信度）、与配置名一致性（含「配置名 A，指纹更像 B」）、各探针证据摘要、耗时/用量、失败原因。
- [ ] 支持复制报告（Markdown/文本）与导出 JSON；报告含免责声明「结果仅供参考」。
- [ ] 进度显示「已完成 N/总数」与当前模型；取消后保留已完成结果；失败项可单独重试。
- [ ] 测试前提示会消耗额度；探针不含用户数据；不修改模型配置。
- [ ] 单测：`scripts/test-model-fingerprint.mjs`（判定/匹配/归一化/置信度/一致性/未知回退，覆盖多个虚构模型与多个家族，不依赖真实网络）；`scripts/test-client-slot-compat.mjs` 覆盖新 slot 容错。
- [ ] 在实时 DSH 窗口手动验证：按钮出现、打开面板、选模型、跑一批（至少 2 个本插件模型 + 1 个外部/不可测模型）、取消、重试、复制、导出、Escape 关闭、浅/深色与窄宽度下可用。
- [ ] 不修改现有 API 路径/字段与行为；`npm run build:client` 成功并提交 `client/client.js`。

## 开放问题与备选方案

1. **统一走 `ctx.llm.prepareCall` 还是按路由直连？** 推荐统一走 `prepareCall`（覆盖外部 provider），但需运行时确认 `ctx.get('llm').prepareCall` 可见且对无 `sessionId` 调用无副作用；不可用时回退直连（仅本插件路由可测）。需实测确认 `prepareCall` 是否要求 `purpose`、是否校验 `maxTokens` 下限（部分模型最小输出 token 限制）。
2. **入口位置**：`conversation.input.right`（推荐）vs `conversation.composer.dock`（与 MagpieAccountBadge 同排，实现最省但语义偏状态栏）。若宿主未来调整 `conversation.input.right` 布局，可切到 dock。
3. **面板形态**：portal 浮层（推荐）vs 管理页新视图 vs 宿主 Dialog。浮层在宿主树需手写样式（不能用 Astryx），但体验最顺；管理页视图可作为后续「查看历史报告」补充。
4. **「本机每个模型」的范围**：默认全选还是默认只选本插件路由？建议默认全选「可测」模型并高亮提示外部 provider 的计费；不可测模型列出但默认不选。若模型数量很多（如 50+），默认只选本插件路由 + 外部可选，避免一次消耗过多额度。
5. **指纹库覆盖范围与维护**：首版内置主流家族，是否提供「自定义指纹库」导入/编辑 UI？建议首版仅支持 `dataDir()/fingerprint/library.json` 文件覆盖，后续再加管理页编辑。
6. **探针是否需要多轮/多次采样**：单次 `temperature:0` 可能被套壳代理或随机性误导；可对身份探针复跑 2 次取一致率，但请求数翻倍，首版不做，留作可选「精确模式」。
7. **Magpie 路由账号选择**：只读挑一个可用账号（不调用 `pick*`、不写休息/轮转状态）；若账号处于休息中，跳过或标 `testable:false` 并说明「账号休息中」。
8. **capy 临时 jam**：capy 协议需要 jam 才能收回答；探针应创建独立临时 jam 并在结束后删除/丢弃，不写 `jams.json`、不影响会话绑定。需确认上游是否支持删除 jam；不支持则仅在本地丢弃并说明。
9. **安全/滥用**：探针可能被上游视为普通对话计入用量；不提供批量循环/定时测试；结果不用于绕过服务条款。

## 实现拆分建议

1. **后端：指纹库与判定纯逻辑**（无网络、无宿主依赖）：`lib/fingerprint/library.json`（内置家族规则）、`lib/fingerprint/probes.json`（探针文本）、`lib/fingerprint/verdict.js`（匹配/打分/置信度/一致性/未知回退）、`scripts/test-model-fingerprint.mjs`（单测）。可先由 1 个子 agent 完成并测。
2. **后端：传输与 runner**：`lib/fingerprint/transport.js`（capy 临时 jam / cuko streamTurn / magpie host.fetchStream / 宿主 prepareCall 四条路径，统一返回 `{ text, usage?, status?, error? }`）、`lib/fingerprint/runner.js`（批次、并发、超时、取消、重试、只读保证）、`lib/fingerprint/routes.js`（catalog/run/run 查询/cancel/retry），在 `lib/routes.js` 挂载；依赖 1 的纯逻辑。
3. **前端：入口按钮**：`src/client/ModelFingerprintButton.tsx` + `entry.tsx` 注册 `conversation.input.right`（走 `slotCompat`）；纯 host-react 小组件，点击打开面板。
4. **前端：面板**：`src/client/ModelFingerprintPanel.tsx`（目录加载、勾选/筛选、运行/轮询/取消/重试、结果表、证据展开、复制/导出、免责声明）+ `src/client/cuckoo.css` 宿主树样式；可抽出纯逻辑（报告格式化、进度合并）到 `src/client/modelFingerprint.ts` 以便单测。
5. **验收与文档**：`scripts/test-model-fingerprint.mjs`、`scripts/test-client-slot-compat.mjs` 扩展；实时 DSH 手动验收（按钮/面板/浅深色/窄宽度/取消/导出）；完成后回填本档案验收勾选与「发布：x.y.z」。

## 调研记录

- 仓库现状（`lib/provider.js`、`lib/app.js`、`lib/routes.js`、`lib/cuko/client.js`、`lib/magpie/generate.js`、`lib/magpie/protocol.js`、`lib/magpie/service.js`、`src/client/entry.tsx`、`src/client/MagpieAccountBadge.tsx`、`src/client/magpieProbeAll.ts`、`src/client/MagpieView.tsx`、`scripts/build-client.mjs`）已确认：
  - provider 注册：`registerProviders` 为每个 capy 账号注册 `capy-<alias>`、为每个启用的网关注册 `cuko-<网关id>`；Magpie 在 `lib/magpie/service.js` 用 `registerAdapter` 注册 `cuckoo-magpie-<providerId>` 路由。
  - 现有枚举接口：`GET /cuckoo/status`（capy 模型 + 网关模型）、`GET /cuckoo/llm`（providerIds + 每 provider 前 8 个模型）、`GET /cuckoo/debug/providers`（全量 provider + 模型）、`GET /cuckoo/magpie/status`（Magpie `providers[].allModels`）。
  - 现有「模型测试」：`POST /cuckoo/magpie/test` → `MagpieService.testModels`（每模型发 `maxTokens:16` 的 `ping`，并发 3，仅判通断）；管理页 Magpie 详情的「测试已启用的 N 个」/单模型烧瓶按钮。**无指纹/身份判定功能**，但 `testModelOnce` 的 `host.fetchStream + protocolForNpm/encodeRequest + translateStream` 可直接复用为 Magpie 探针传输。
  - capy 传输：`createJam`（`POST /orgs/<orgId>/jams`）+ `runTurn`（WS 实时流）；cuko 传输：`streamTurn`（`POST /v1/responses` SSE）；Magpie 传输：`host.fetchStream` + 三协议编解码。
  - 客户端 slot：`entry.tsx` 用 `registerSlot`（`slotCompat.ts` 容错）注册 `main`、`sidebar.panellist`、`sidebar.panellist.trailing`、`conversation.composer.dock`（`MagpieAccountBadge`）、`conversation.session.panel.environment.row`（`MagpieSessionAccounts`）；尚未使用 `conversation.input.right` 与 `modelDirectories`。
  - 宿主 asar 确认：`conversation.input.right` 为 `{ kind: 'list', scope: 'session' }`，`InputBar` 在 `.standardControls` 中渲染 `renderSlot('conversation.input.right', {})`；composer 相关 slot 的 fixed 浮层需 portal 到 body；`modelDirectories` 服务提供 `readCatalog()` / `catalogState` / `pickerGroups(groups)` / `directoryFor(sessionId)`，`pickerGroups` 对 `deepseek-account`、`deepseek-official` 优先排序；`LlmRuntime` 提供 `listProviders()`、`listModels(provider)`、`resolveModelInfo`、`prepareCall(config, signal, configure)`（返回 `{ config, stream(options) }`），`GenerateOptions` 含 `provider/model/messages/system/temperature/maxTokens/stop/signal/sessionId/purpose`，`LlmRequestPurposeMap` 目前仅 `compaction/auto-review/translation/session-title/timeline-report`。
- 建议 INDEX.md 行：`| 270102-mf7x2a | 模型指纹一键测试（AI 对话框入口，一键测试本机每个模型并判断其真实身份） | draft | feat/270102-mf7x2a-model-fingerprint-test |`
