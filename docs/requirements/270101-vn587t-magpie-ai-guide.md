---
id: 270101-vn587t
type: feat
title: Magpie AI 引导使用（工具、/cuckoo 命令、指南与管理页问 AI）
status: active
branch: feat/270101-vn587t-magpie-ai-guide
created: 2026-01-01
updated: 2026-01-01
---

## 背景

Magpie 已经能接入任意订阅插件，但用户要自己记住概念（provider / 账号 / 路由 / 额度上限 / 休息账号）并在管理页逐项操作；遇到「模型没出现」「账号在休息」等问题时只能翻页面或猜原因。参考 TapTap Play 的「AI 引导使用」思路：让 AI 助手直接读懂 Magpie 的使用方法、查询真实状态，并在用户同意后替用户完成操作，同时把管理页带到相关界面。

## 目标

1. **M1 只读 + 指南**：把 Magpie 使用指南随包发布（`docs/magpie-guide.md`），提供 `magpie_*` 只读工具；**不常驻**——不注册全局工具、不注册系统提示词段，只在「问 AI」新建的会话里启用工具，使用说明随提问文本一起发送。
2. **M2 写操作 + `/cuckoo` 命令**：所有会改状态的 Magpie 操作都做成「工具内先预览再确认」的两步调用；提供 `/cuckoo` 斜杠命令做菜单、导航、状态摘要与指南入口。
3. **M3 管理页「问 AI」+ AI 可导航视图**：Magpie 各视图页头提供「问 AI」入口（快捷问题 + 输入框）；点击后**新建一个独立的对话**，把写好的提问放进新对话输入框并聚焦，用户点发送即可；AI 工具与 `/cuckoo` 可以把管理页切到快速开始 / 已安装 / 订阅市场，并打开指定服务商详情的账号 / 模型 / 高级设置页签。
4. **通用性**：不按具体插件名、包名、provider id 或窗口名写死；所有工具与指南面向任意符合约定的 Magpie 插件。

## 方案

### 不常驻：不注册 Skill、不注册全局工具、不加系统提示词段

用户明确要求**永远不要常驻**：普通对话的模型上下文里不应出现任何 Magpie 工具或提示词，也不能靠开关选择。因此：

- 不注册任何 Skill（长期占上下文且需安装同意）。
- 不注册全局 `magpie_*` 工具，不注册全局系统提示词段（`lib/routes.js` 的 `SECTION_DOC`/`SECTION_ORDER_HINT` 也不再加 `cuckoo:magpie-guide`）。
- 指南作为插件自带的 `docs/magpie-guide.md`（`package.json` 的 `files` 已包含 `docs`）随包发布，`lib/magpie/guide.js` 通过 `install.json` 的 `installDir` / 热重载构建副本携带的 `dshInstallDir` 定位真实安装目录（热重载构建在 `<dataDir>/build/<nonce>`，不能直接用 `import.meta.url` 的上一级）。
- 工具只在「问 AI」新建的会话里生效：`lib/magpie/assistant.js` 的 `armAiSession(sessionId)` 通过 `agent.ctx.tools.register(...)` 把 15 个工具注册到该会话自己的 DSH 作用域（`dsh-scope` 的 scope 层），其它会话的 `tools.getAll(scope)` 看不到这些工具；会话销毁（`agent/disposed`）或插件卸载时释放。状态挂在 `globalThis[Symbol.for("dsh-cuckoo.magpie.ai-scope")]`，跨热重载共享。
- 使用说明（指南路径、只读优先、写操作先预览再确认、不索要凭据）写在「问 AI」的提问文本里（`buildAskAiPrompt`），随用户点发送的那条消息进入该会话上下文，不占其它对话的 token。
- 为什么不用 per-agent 的 `tools.restrict`：限制只能隐藏继承来的全局工具，无法避免全局工具定义本身存在；改为把注册直接放进目标会话作用域，从源头做到零常驻。

### 工具清单（`lib/magpie/assistant.js`）

- 只读：`magpie_guide`、`magpie_status`、`magpie_provider_detail`、`magpie_market_search`、`magpie_plugin_detail`、`magpie_usage`（默认只读缓存，`refresh:true` 才访问上游）、`magpie_check_plugin_updates`。
- 导航：`magpie_open`（`view` + 可选 `provider`/`tab`），无需确认。
- 写操作：`magpie_install`、`magpie_uninstall`、`magpie_update_plugin`、`magpie_set_plugin_enabled`、`magpie_select_models`（完整替换，校验 id 在 `allModels` 内，预览列出新增/移除）、`magpie_set_routing`（quota/drain/rotate/order）、`magpie_set_quota_limit`（1–100 整数，默认 80）。
- 工具定义用 DSH 支持的原始 JSON Schema 子集（`type/oneOf/properties/required/additionalProperties/items/enum/const` + 注解），`output` 为 `{ schema: { type: "string" }, render }` 返回 `[{ type: "text", text }]`，与 dsh-purge-community 的做法一致；cuckoo 不新增 `@deepseek-ai/dsh-tools` 依赖。
- 登录（OAuth/API Key/密码/导入/签到）不在工具里收集凭据：指南与提示词都要求让用户在管理页完成，`magpie_open` 可把页面带到对应服务商详情。

### 写操作「预览 → 确认 → 执行」

- 第一次调用（不带 `confirmToken`）：只做参数校验与预览构造，返回 `{ status: "pending_confirmation", confirmToken, expiresAt, preview, details, instruction }`，**不调用任何写方法**；参数无变化时返回 `status: "no_change"` 不生成令牌，非法参数返回 `status: "error"`。
- 令牌：`crypto.randomBytes(12)` 随机串，一次性（执行前即从 pending 表删除，重复/并发第二次调用直接报错），TTL 5 分钟，绑定 action 与规范化后的参数（JSON 序列化比较）；动作或参数不一致时令牌作废并提示重新预览。pending 表上限 64 条，写入前清理过期项。
- 第二次调用带 `confirmToken` 且参数完全一致：执行对应 `MagpieService` 方法，成功返回 `{ status: "done", result }`，失败返回 `{ status: "failed", error, result }`。
- 为什么把确认放在宿主工具里而不是只靠提示词：模型可能在用户未明确同意时带令牌重试；宿主侧的一次性令牌 + 参数绑定 + 过期是确定性的护栏。为什么不做成管理页弹窗：AI 对话与 cuckoo 面板可能不在同一视图，工具内两步调用在纯对话场景也能工作。
- 注册方式：`ctx.inject(["commands"|"agents"], cb)` 分别注册 `/cuckoo` 命令与按会话启用工具的控制面；任一服务缺失或单个注册抛错只记日志不阻塞其余；返回的 disposer 统一收进 `install` 的 `add(...)`，热重载时先释放旧一代（先释放所有已启用会话的作用域工具）。

### `/cuckoo` 命令

`lib/magpie/assistant.js` 的 `handleCuckooCommand`：无参数/help 返回菜单；`start`/`快速开始` → connect，`installed`/`已安装` → installed，`market`/`市场`/`订阅市场` → market，`status`/`状态` 返回状态摘要，`guide`/`指南` 返回指南路径，`open <provider>` 校验 provider 后导航到已安装并定位详情；未知子命令返回错误与菜单。导航子命令调用 `requestUiNav` 并返回 `{ kind: "success", text }`。

### 管理页导航信号

- 宿主模块 `lib/magpie/ui-nav.js` 在 `globalThis[Symbol.for("dsh-cuckoo.magpie.ui-nav")]` 维护 `{ seq, target, at }`（跨热重载共享），`requestUiNav` 校验并递增 seq，`getUiNav(after)` 只在 `seq > after` 时返回目标。
- 新增 `GET /cuckoo/magpie/ui-nav?after=<seq>` 与 `POST/GET /cuckoo/magpie/ai-session`（`lib/magpie/routes.js`），不依赖 `MagpieService`，服务重启期间也能响应。
- 客户端 `src/client/magpieUiNav.ts`：`entry.tsx apply(ctx)` 登记 `ctx.layout` 并启动约 1.2s 轮询；收到新序列后调用 `ctx.layout.selectPanel("cuckoo")` 并把目标写入模块级 store；同时监听 `commandUi` 的 `command/executed`，`/cuckoo` 成功后立即轮询一次缩短延迟。
- `CuckooPage` 订阅 store：切到 `view='magpie'` 与对应子页，把 `{ id, seq, target }` 作为 `focus` 传给 `MagpieView`；`MagpieView` 等 status 中出现该 provider 后打开详情（`openProviderDetail`），`providerDetail.id` 变化时消费一次 `pendingFocusTabRef` 落到指定页签（`accounts` / `models` / `advanced`）；详情已打开时只切页签、不重新请求用量。手动点侧栏子项会清空 `magpieFocus`，避免残留定位。

### 「问 AI」入口（`src/client/magpieAskAi.ts` + `src/client/AskAi.tsx`）

- 页头入口：`ui.tsx` 的 `PageHeader` 增加可选 `actions` 插槽，`MagpieView` 三个子页与 `MagpieConnect` 的四个页头放 `<AskAiButton />`（`secondary` + 对话气泡图标，排在状态与刷新之前）。
- 弹窗：`AskAiDialog` 挂在 `CuckooPage` 根部，模块级 store 控制开关；快捷问题 5 条（接入新服务 / 模型没出现 / 账号休息 / 额度上限 50% / 更新插件），输入框可修改，主按钮为「在新对话中打开」（`isLoading`）。关闭时返回 `null`（Astryx Dialog 关闭后仍留在 DOM，始终挂载会让现有验收的 dialog 计数多一个）。
- 提问文本：`buildAskAiPrompt(question)` 拼出提问（问题 + 先读 `magpie_guide`/`docs/magpie-guide.md` 与只读确认 + 写操作先预览并取得明确同意 + 不索要密码/Key/验证码 + 让用户到管理页登录）。
- 点击「在新对话中打开」：`askAi` **永远新建会话**，不复用当前会话、不自动发送：
  1. `sessions.create({ workspaceId | cwd })` 新建会话（沿用当前会话所在工作区；找不到工作区时退回第一个工作区）；
  2. `POST /cuckoo/magpie/ai-session { sessionId }` 请宿主只为这个新会话的作用域启用 `magpie_*` 工具（会话尚未出现在 `agents` 时先挂起，`agent/created` 后自动注册）；
  3. `uiWorkspace.openSession(sessionId)` 打开新会话，等它的输入 shell 就绪后 `requestDraftInitialization({ prompt, whenDraftExists: 'replace' })` 把提问写进输入框并 `focus()`——用户点一下发送按钮就发出去；
  4. 新建失败或宿主服务不可用（独立预览/旧宿主）：回退到剪贴板并提示，必要时广播 `cuckoo:ask-ai` 自定义事件，**不向当前会话填草稿或提交**。
- 填入草稿后 `revealConversation()` 调 `layout.selectPanel(null)` 切回对话面板；弹窗显示「已打开新对话」与「已在新对话中填好提问，点击发送即可」反馈，可直接关闭。

### 其他

- 未改动 `package.json` 版本号，未新增依赖；`client/client.js` 已重建并纳入提交。

## 验收标准

- [x] `docs/magpie-guide.md` 随包发布，涵盖概念、首次接入、工具清单、写操作规则、常见任务、常见问题排查、`/cuckoo` 命令与「问 AI」入口；`guidePath()` 优先 `install.json` 的 `installDir`，回退源码目录，热重载构建副本可正确定位。
- [x] 15 个 `magpie_*` 工具全部通过 DSH JSON Schema 子集校验（名称、描述、参数、输出 `render`）；只读工具返回精简真实状态，未知 provider/插件给出可用列表。
- [x] 写操作第一次调用只返回预览、不调用写方法；带令牌且参数一致才执行；重复使用、参数变化、换动作、过期均被拒绝；无变化与非法参数不生成令牌；执行失败返回 `failed` 且令牌已消耗。
- [x] `/cuckoo` 菜单、`start/installed/market/status/guide/open <provider>` 与未知子命令行为符合预期；服务未启动时返回明确错误。
- [x] 不常驻：不注册任何全局 `magpie_*` 工具、不注册系统提示词段、不注册 Skill；普通对话的工具列表与系统提示词里没有 Magpie 内容。`armAiSession(sessionId)` 只把 15 个工具注册到目标会话的 `agent.ctx` 作用域，其它会话看不到；`agent/disposed`、手动 `disarm` 与插件 `dispose` 都会释放；`/cuckoo` 命令仍全局可用（不占模型上下文）。
- [x] `GET /cuckoo/magpie/ui-nav` 按 `after` 去重；客户端轮询切到 cuckoo 面板，`CuckooPage` 切视图，`MagpieView` 打开指定服务商详情并落在指定页签；详情已打开时只切页签、不重复请求用量；`/cuckoo` 命令成功后立即触发一次轮询。
- [x] 无头浏览器验收：已安装页头出现「问 AI」；弹窗含快捷问题与「在新对话中打开」按钮并说明会新建对话、不常驻；点快捷问题填入后点击，新建独立会话并打开（沿用当前工作区）、只为新会话请求启用工具、把提问写入新会话输入框并聚焦、不自动发送；提问含指南路径、确认规则与不索要凭据；切回对话面板并显示「已打开新对话」反馈；AI 导航切到快速开始、打开 Acme 详情的模型/高级设置页签；关闭后弹窗不残留。
- [x] `node --test scripts/test-magpie-*.mjs` 全量通过（含新增 21 条）；`scripts/acceptance/ui-magpie-view.mjs` 85/85；`scripts/acceptance/ui-magpie-ai-guide.mjs` 20/20；`npm run build:client` 成功且 `client/client.js` 已更新。
- [x] 通用性：测试使用虚构 provider/插件（alpha/beta/gamma），未按具体插件名、provider id、模型 id 或窗口名写死逻辑。