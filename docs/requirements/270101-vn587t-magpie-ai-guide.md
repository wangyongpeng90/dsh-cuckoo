---
id: 270101-vn587t
type: feat
title: Magpie AI 引导使用（工具、/cuckoo 命令、指南与管理页问 AI）
status: done
branch: feat/270101-vn587t-magpie-ai-guide
created: 2026-01-01
updated: 2026-01-02
---

## 背景

Magpie 已经能接入任意订阅插件，但用户要自己记住概念（provider / 账号 / 路由 / 额度上限 / 休息账号）并在管理页逐项操作；遇到「模型没出现」「账号在休息」等问题时只能翻页面或猜原因。参考 TapTap Play 的「AI 引导使用」思路：让 AI 助手直接读懂 Magpie 的使用方法、查询真实状态，并**直接替用户完成操作**（而不是把用户引导到管理页）；需要登录时由 AI 发起登录并把可点击的登录链接发给用户，点击后在 DSH 侧栏浏览器打开。

## 目标

1. **M1 只读 + 指南**：把 Magpie 使用指南随包发布（`docs/magpie-guide.md`），提供 `magpie_*` 只读工具；**不常驻**——不注册全局工具、不注册系统提示词段，只在「问 AI」新建的会话里启用工具，使用说明随提问文本一起发送。
2. **M2 写操作直接执行 + `/cuckoo` 命令**：所有会改状态的 Magpie 操作在参数校验通过后**直接调用并立即生效**（不再有预览/确认令牌/二次确认）；提供 `/cuckoo` 斜杠命令做菜单、状态摘要、指南入口与页面入口提示（**只返回文字，不自动跳转**）。
3. **M3 管理页「问 AI」+ 登录链接**：Magpie 各视图页头提供「问 AI」入口（快捷问题 + 输入框）；点击后**新建一个独立的对话**，把写好的提问放进新对话输入框并聚焦，用户点发送即可。AI 用 `magpie_login_start` 发起登录，把 OAuth 授权链接以 Markdown 链接发给用户——用户点击后在 DSH 右侧栏浏览器打开（DSH 默认 `linkOpening=sidebar`）。**全程不自动跳转管理页**。
4. **通用性**：不按具体插件名、包名、provider id 或窗口名写死；所有工具与指南面向任意符合约定的 Magpie 插件。

## 方案

### 不常驻：不注册 Skill、不注册全局工具、不加系统提示词段

用户明确要求**永远不要常驻**：普通对话的模型上下文里不应出现任何 Magpie 工具或提示词，也不能靠开关选择。因此：

- 不注册任何 Skill（长期占上下文且需安装同意）。
- 不注册全局 `magpie_*` 工具，不注册全局系统提示词段（`lib/routes.js` 的 `SECTION_DOC`/`SECTION_ORDER_HINT` 也不含 `cuckoo:magpie-guide`）。
- 指南作为插件自带的 `docs/magpie-guide.md`（`package.json` 的 `files` 已包含 `docs`）随包发布，`lib/magpie/guide.js` 通过 `install.json` 的 `installDir` / 热重载构建副本携带的 `dshInstallDir` 定位真实安装目录（热重载构建在 `<dataDir>/build/<nonce>`，不能直接用 `import.meta.url` 的上一级）。
- 工具只在「问 AI」新建的会话里生效：`lib/magpie/assistant.js` 的 `armAiSession(sessionId)` 通过 `agent.ctx.tools.register(...)` 把 17 个工具注册到该会话自己的 DSH 作用域（`dsh-scope` 的 scope 层），其它会话的 `tools.getAll(scope)` 看不到这些工具；会话销毁（`agent/disposed`）或插件卸载时释放。状态挂在 `globalThis[Symbol.for("dsh-cuckoo.magpie.ai-scope")]`，跨热重载共享。
- 使用说明（指南路径、只读优先、写操作直接执行、登录链接、不索要凭据、不自动跳转页面）写在「问 AI」的提问文本里（`buildAskAiPrompt`），随用户点发送的那条消息进入该会话上下文，不占其它对话的 token。
- 为什么不用 per-agent 的 `tools.restrict`：限制只能隐藏继承来的全局工具，无法避免全局工具定义本身存在；改为把注册直接放进目标会话作用域，从源头做到零常驻。

### 工具清单（`lib/magpie/assistant.js`，17 个）

- 只读：`magpie_guide`、`magpie_status`、`magpie_provider_detail`、`magpie_market_search`、`magpie_plugin_detail`、`magpie_usage`（默认只读缓存，`refresh:true` 才访问上游）、`magpie_check_plugin_updates`。
- 市场与详情：`magpie_market_search` 支持 `query?`、`limit?`（1–30，默认 10）、`sort?`（`hot` 默认：用户数→GitHub 星数→名称 / `liked` / `name`），返回 `total/shown/sort/source/stale` 与 `items`；每条含 `package/name/summary/providers/providerNames/source/installSpec/installed/users/likes/stars/version/links{npm,github,homepage}/github`，供 AI 推荐插件时直接给出可点击链接。`magpie_plugin_detail` 补充 `links{npm,github,homepage,repository}`。`describeProvider` 的 `methods` 补 `labels`、`placeholder`。
- 写操作（直接执行）：`magpie_install`（成功后回查 status，返回 `providers: [{ id, displayName, accounts, methods }]`，便于紧接着询问用户是否登录）、`magpie_uninstall`、`magpie_update_plugin`、`magpie_set_plugin_enabled`、`magpie_select_models`（完整替换，校验 id 在 `allModels` 内）、`magpie_set_routing`（quota/drain/rotate/order）、`magpie_set_quota_limit`（1–100 整数，默认 80）。
- 登录（直接调用 MagpieService 登录方法，不经管理页路由）：
  - `magpie_login_start { provider, method?, inputs? }`：未指定 `method` 且只有一个登录方式时自动使用，多个登录方式返回 `status:"need_method"` + `methods`；OAuth 先循环 `loginNext` 处理 `select/text`（返回 `status:"need_input"` + `prompt`），遇 `password` 返回 `manual_required`；随后 `loginAuthorize`，`flow:"code"` 返回 `authorize` + 提示到管理页粘贴回调地址/授权码，否则调用 `loginCallback(session, "")` 返回 `flow:"auto"` + 授权链接 `url` 与 `session`；`type:"api"` 且 `keyless:true` 直接 `loginApiKey(provider, index, inputs, "", "")` 返回 `status:"done"`，非 keyless 返回 `manual_required`（不索要 API Key）；其它 type 返回 `manual_required`。
  - `magpie_login_status { session, waitSeconds? }`：默认 0、最大 30，每 1 秒轮询 `loginResult`；`ok → {ok:true,status:"ok",provider,account}`、`pending → {ok:true,status:"pending",...}`、`error → {ok:false,status:"error",error}`、`unknown → {ok:false,status:"unknown",error:"登录会话已失效，请重新开始登录"}`。
  - `magpie_login_cancel { session }` → `{ ok:true }`。
  - 登录期间不要并行安装/刷新插件（`loadPlugins` 会清空 loader 的 pending sessions）。
- 工具定义用 DSH 支持的原始 JSON Schema 子集（`type/oneOf/properties/required/additionalProperties/items/enum/const` + 注解），`output` 为 `{ schema: { type: "string" }, render }` 返回 `[{ type: "text", text }]`，与 dsh-purge-community 的做法一致；cuckoo 不新增 `@deepseek-ai/dsh-tools` 依赖。

### 写操作直接执行（无预览、无确认令牌）

- 用户明确要求「不是引导用户进入页面，而是直接操作」；使用这个插件的用户都已经安装了 dsh-cuckoo，写操作不再需要预览/确认两步。
- 写工具保留参数校验（必填、未知 provider/插件、非法模型 id、非法 routing、非法 limit 等）：校验失败返回 `{ ok:false, error }`，**不调用**任何 service 写方法；校验通过后直接调用 `MagpieService` 对应方法并立即生效，返回 `{ ok:true, ...结果 }` 或 `{ ok:false, error }`（异常也转成 `{ ok:false, error }`）。
- 同值（如路由策略/额度上限/模型选择/插件启停已是目标值）返回 `{ ok:true, unchanged:true, ... }`，不重复写入。
- 工具描述明确「参数校验通过后直接执行并立即生效，无需二次确认；仅在用户明确要求时才调用」；是否调用由模型根据用户明确要求决定，宿主不再做二次确认门禁。

### 不自动跳转页面

- 删除 `magpie_open` 工具与 `lib/magpie/ui-nav.js` 导航信号模块；删除 `GET /cuckoo/magpie/ui-nav` 路由（`lib/magpie/routes.js`）。
- 客户端删除 `src/client/magpieUiNav.ts`；`entry.tsx` 不再轮询导航、不再监听 `commandUi` 的 `command/executed`；`CuckooPage` 不再订阅导航或保存 `magpieFocus`；`MagpieView` 不再消费 `focus`/`pendingFocusTabRef`。
- `/cuckoo start|installed|market|open <provider>` 只返回入口路径提示（如「打开 cuckoo 管理页 → Magpie → 已安装」），明确说明「不会自动跳转页面」；`status` / `guide` 仍返回状态摘要与指南路径。
- AI 需要用户去管理页时只给出路径文字；需要用户打开网页时给普通 `http(s)` Markdown 链接——DSH 聊天默认 `linkOpening=sidebar`，用户点击后由 DSH 在右侧栏浏览器（`sidebarRight.openTab('browser', { params: { url } })`）打开，cuckoo 不需要也不调用 sidebarRight。

### `/cuckoo` 命令

`lib/magpie/assistant.js` 的 `handleCuckooCommand`：无参数/help 返回菜单（含「不会自动跳转页面」说明）；`start`/`快速开始`/`connect` → 快速开始入口提示，`installed`/`已安装` → 已安装入口提示，`market`/`市场`/`订阅市场` → 订阅市场入口提示，`status`/`状态` 返回状态摘要，`guide`/`指南` 返回指南路径，`open <provider>` 校验 provider 后返回该服务商详情入口提示；未知子命令返回错误与菜单。所有子命令只返回 `{ kind: "success", text }`，不写任何导航信号。

### 「问 AI」入口（`src/client/magpieAskAi.ts` + `src/client/AskAi.tsx`）

- 页头入口：`ui.tsx` 的 `PageHeader` 可选 `actions` 插槽，`MagpieView` 三个子页与 `MagpieConnect` 的四个页头放 `<AskAiButton />`（`primary` 实心强调色胶囊、`size="lg"`、Sparkles 图标，文案「不会用？问 AI」，比状态胶囊与刷新按钮更显眼）。
- 弹窗：`AskAiDialog` 挂在 `CuckooPage` 根部，模块级 store（`magpieAskAi.ts` 的 `openAskAi/closeAskAi/getAskAiDialogState/subscribeAskAiDialog`）控制开关；快捷问题 5 条（接入新服务 / 模型没出现 / 账号休息 / 额度上限 50% / 更新插件），输入框可修改，主按钮为「在新对话中打开」（`isLoading`）；busy 期间按钮与 info Banner 显示进度（正在新建对话… → 正在为新对话启用 Magpie 工具… → 正在打开新对话并写入提问…），输入框与快捷问题禁用；关闭时 store 复位 `open/busy/progress/draft/feedback/feedbackTone`，不残留到下次打开。关闭时返回 `null`（Astryx Dialog 关闭后仍留在 DOM，始终挂载会让现有验收的 dialog 计数多一个）。
- 提问文本：`buildAskAiPrompt(question)` 拼出提问（问题 + 先读 `magpie_guide`/`docs/magpie-guide.md` 与只读确认 + 写操作直接调用工具执行 + 登录走 `magpie_login_start` 并把链接以 Markdown 发给用户、点击在 DSH 侧栏浏览器打开 + 不索要密码/验证码/API Key/Cookie + 遇到必须管理页输入的方式给路径且不自动跳转页面）。
- 点击「在新对话中打开」：`askAi` **永远新建会话**，不复用当前会话、不自动发送：
  1. `sessions.create({ workspaceId | cwd })` 新建会话（沿用当前会话所在工作区；找不到工作区时退回第一个工作区）；
  2. `POST /cuckoo/magpie/ai-session { sessionId }` 请宿主只为这个新会话的作用域启用 `magpie_*` 工具（会话尚未出现在 `agents` 时先挂起，`agent/created` 后自动注册）；
  3. `uiWorkspace.openSession(sessionId)` 打开新会话，等它的输入 shell 就绪后 `requestDraftInitialization({ prompt, whenDraftExists: 'replace' })` 把提问写进输入框并 `focus()`——用户点一下发送按钮就发出去；
   4. 新建失败或宿主服务不可用（独立预览/旧宿主）：回退到剪贴板并提示，并**无论剪贴板成败都广播一次 `cuckoo:ask-ai` 自定义事件**（`detail: { question, prompt }`，广播异常不影响返回值），**不向当前会话填草稿或提交**。
- 填入草稿后 `revealConversation()` 调 `layout.selectPanel(null)` 切回对话面板（用户刚点击了「在新对话中打开」，属于用户主动操作）；弹窗显示「已打开新对话」与「已在新对话中填好提问，点击发送即可」反馈。
- 弹窗底部说明：AI 会直接调用工具执行；需要登录时会把登录链接发给用户，点击后在 DSH 侧栏浏览器打开。

### 其他

- 新增 `POST/GET /cuckoo/magpie/ai-session`（`lib/magpie/routes.js`），不依赖 `MagpieService`，服务重启期间也能响应；`GET` 列出已启用会话，`POST { sessionId, disarm? }` 启用/释放。
- 未改动 `package.json` 版本号，未新增依赖；`client/client.js` 已重建并纳入提交。

## 验收标准

- [x] `docs/magpie-guide.md` 随包发布，涵盖概念、首次接入、工具清单（只读/写操作直接执行/登录）、常见任务（最火插件推荐、安装并登录）、常见问题排查、`/cuckoo` 命令与「问 AI」入口；不含 `confirmToken`/`pending_confirmation`/`magpie_open`；`guidePath()` 优先 `install.json` 的 `installDir`，回退源码目录，热重载构建副本可正确定位。
- [x] 17 个 `magpie_*` 工具全部通过 DSH JSON Schema 子集校验（名称、描述、参数、输出 `render`）；无 `confirmToken` 参数、无 `magpie_open`；只读工具返回精简真实状态，未知 provider/插件给出可用列表。
- [x] 写操作参数校验通过后直接调用 service 并返回结果（无预览/令牌/二次确认）；非法参数或未知 provider 不调用 service；同值返回 `unchanged:true`；service 失败或抛错返回 `{ ok:false, error }`。
- [x] 市场搜索 `hot/liked/name` 排序、`limit` 截断与 `total/shown` 正确，条目含 `links.npm/github/homepage`、`stars`、`version`、`github`；插件详情含 `links` 且 repository 可回退 github.url；`magpie_install` 成功返回 `providers`（按 spec 或 npm 匹配），失败不带 providers。
- [x] 登录工具覆盖：OAuth auto（无 prompts → authorize → callback → status ok）、select/text prompt → `need_input` → 带 inputs 再调、password prompt → `manual_required`、code flow 不启动 callback、`need_method` 多方法/按 index 匹配/无登录方式/未知 provider/未知 method、API keyless 直接完成（含 need_input、password → manual_required、失败）、非 keyless API → `manual_required`、其它 type → `manual_required`；`login_status` 的 pending（waitSeconds:0 一次查询）、pending→ok 每秒轮询、error、unknown、超时仍 pending、抛错；`login_cancel`；登录方法抛错返回 `{ ok:false, error }`。
- [x] `/cuckoo` 菜单、`start/installed/market/status/guide/open <provider>` 与未知子命令行为符合预期；导航类子命令只返回入口提示文字（含「不会自动跳转页面」），不产生任何导航信号；服务未启动时返回明确错误。
- [x] 不自动跳转：`lib/magpie/ui-nav.js`、`src/client/magpieUiNav.ts` 已删除；`/cuckoo/magpie/ui-nav` 路由不存在；`entry.tsx`/`CuckooPage.tsx`/`MagpieView.tsx` 不再轮询/订阅/消费导航；`magpie_open` 不存在。
- [x] 不常驻：不注册任何全局 `magpie_*` 工具、不注册系统提示词段、不注册 Skill；普通对话的工具列表与系统提示词里没有 Magpie 内容。`armAiSession(sessionId)` 只把 17 个工具注册到目标会话的 `agent.ctx` 作用域，其它会话看不到；`agent/disposed`、手动 `disarm` 与插件 `dispose` 都会释放；`/cuckoo` 命令仍全局可用（不占模型上下文）。
- [x] `POST /cuckoo/magpie/ai-session` 为指定会话启用 17 个工具、`GET` 列出已启用会话、`disarm` 释放、未知会话挂起并在 `agent/created` 后自动注册；空 `sessionId` 返回错误。
- [x] 无头浏览器验收（`scripts/acceptance/ui-magpie-ai-guide.mjs`，使用更新后的 `client/client.js`）：已安装页头出现「不会用？问 AI」大号主按钮；弹窗标题「不会用？问 AI 关于 Magpie」，含快捷问题与「在新对话中打开」按钮并说明会新建对话、不常驻、直接执行、登录链接在侧栏浏览器打开；点快捷问题填入后点击，新建独立会话并打开（沿用当前工作区）、只为新会话请求启用工具（tools=17）、把提问写入新会话输入框并聚焦、不自动发送；提问含指南路径、写操作直接执行、登录链接与不索要凭据规则；切回对话面板并显示「已打开新对话」反馈；全程不请求 `/cuckoo/magpie/ui-nav`，不自动切换视图/弹详情；关闭后弹窗不残留。
- [x] `scripts/test-magpie-ai-guide.mjs` 39/39 通过（原 29 条 + 「不会用？问 AI」入口文案/样式 + 验收修复新增 9 条）；`scripts/acceptance/ui-magpie-view.mjs` 85/85 通过（0.0.23 发布时）；`npm run build:client` 成功且 `client/client.js` 已更新（与源码一致、无 `magpieUiNav`/ui-nav 残留）。
- [x] 通用性：测试使用虚构 provider/插件（alpha/beta/gamma），未按具体插件名、provider id、模型 id 或窗口名写死逻辑。

发布：0.0.23

### 验收修复记录（270102-ask4i）
- 独立验收（QA）结论：有条件通过。核心链路（永远新建独立会话、只对新会话启用 17 个工具、写入提问并聚焦、不自动发送、不复用当前会话、不自动跳转、无 magpie_open/ui-nav/confirmToken）实测通过；`test-magpie-ai-guide.mjs` 30/30（档案原写 29/29 已更正）。
- P1 修复（`src/client/magpieAskAi.ts` + `AskAi.tsx`）：`fillDraft` 等待上限 30→20 次（约 2s）；`requestDraftInitialization` 按真实 DSH 枚举 `applied | preserved | blocked` 处理——`blocked` 最多重试 3 次后快速失败、`preserved` 按失败重试、其余视为成功；`phase` 仅 `plain`/`claimed`/空可写，`adjudicating`/`submitting`/`sending` 等待回落；弹窗 busy 期间显示分阶段进度（新建对话 → 启用工具 → 写入提问）。
- P2 修复：`copyFallback` 无论剪贴板成败都广播一次 `cuckoo:ask-ai`；`closeAskAi` 复位 draft/feedback/feedbackTone/progress；`currentSessionId` 兜底改读 `SessionListState.byId` 最近更新（`updatedAt`），兼容旧 `current`。
- 验证：`test-magpie-ai-guide.mjs` 39/39（新增 9 条：fillDraft×4、copyFallback×2、弹窗 store×1、currentSessionId×1、源码进度文案×1）；`test-client-slot-compat.mjs` 9/9、`test-magpie-credits-total.mjs` 28/28、`test-magpie-session-accounts.mjs` 21/21、`test-magpie-compat.mjs` 10/10；`client/client.js` 重建 4.7MB，`node --check` 通过。
- 未在实时 DSH 桌面窗口/无头浏览器复跑 `ui-magpie-ai-guide.mjs`（本会话沙箱 Chrome CDP 无法启动），待桌面环境补跑。