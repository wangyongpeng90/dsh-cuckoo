# dsh-cuckoo decisions

Recorded one question at a time, before any code was written.

1. Tool calls use DSH PTC mode. The model writes a cuckoo code block; the adapter
   translates it into one run_code call. DSH executes the program.
2. One DSH session maps to one capy jam. The first turn creates the jam with the
   system prompt and the user message; later turns only append new deltas.
3. Integration shape: a thin provider adapter that talks to capy directly. A
   local gateway can be added later behind the same boundary.
4. DSH gets a new provider type. A plugin registers an LlmAdapter under the
   provider route "cukoo"; DSH sees a normal provider and never sees the wire
   protocol.
5. Credentials come from the plugin's own login flow, not from cuckoo-code and
   not from the old provider data directory. The plugin must work for every user.
6. Entry point: a button in the New Session row (slot sidebar.session.action)
   opens a full-screen management page (slot shell.overlay).
7. Login runs on the host machine: a temporary Chrome profile, CDP on port 9333,
   cookie polling, profile cleanup. No dependency on the DSH desktop shell.
8. Multiple accounts, cuckoo-style: one alias per account, model ids are
   cukoo/<alias>/<model>, and the catalog refreshes when an account is removed.
9. After a successful login: refresh the catalog and show a hint. Never switch
   the current session's model automatically.
10. UI follows the DSH design system and theme. Only the information architecture
    is ported from cuckoo.
11. Provider display name is "cuckoo 免费模型". Model display name is
    "<model> · capy · <alias>".

## Still open

- Host route transport and storage paths are internal; no user decision needed.
- The adapter's streaming strategy (HTTP polling first, realtime WSS later) is
  part of the provider phase, not the management page phase.

## 12. 工具调用走 PTC 围栏，而不是伪装原生 tool_calls

capy 的 jam 协议不接受工具声明，模型只能在正文里写字。因此适配器把 `cuckoo` 围栏代码块翻译成 `run_code` 的 tool-call 块，配合 DSH 的 PTC 模式（注册表只暴露 `run_code` + SDK 提示词）。好处是不需要伪造 OpenAI 工具流，坏处是模型必须遵守围栏约定；约定由 DSH 自己的 `tools:ptc-only` 段承担，适配器不再额外注入。

## 13. provider 不经过设备隧道

建 jam 时不带 `device`，让 capy 在云端跑这一轮；设备隧道只用于管理页显示在线状态。这样免费模型不依赖宿主机被 capy 反向调用（隧道那套只保留给将来的工作区能力）。

## 14. 第三方 Cuko API 网关是独立 provider 路由，不动 capy

每个配置的网关在 DSH 里是一条独立 provider 路由（id 为 `cuko-<网关id>`，显示名就是页面里填的名字），模型 id 直接沿用对方 `/v1/models` 返回的 id。协议按 Cuko API v1：`POST /v1/responses` 的 SSE，只发增量输入，续接靠对方返回的 `providerSessionId`；首轮带系统提示词，之后只带新内容。

这样做的理由：DSH 这一侧协议不能改，网关这一侧协议是别人定的；把两者放在同一个适配器里、按 provider 路由分流，就不需要为每个实现改适配器，也不需要用户重启 DSH 就能新增一个网关（页面里加完即可注册路由）。capy 直连那条路径完全独立，网关出问题不会影响它。

## 16. 上下文 token 数走 DSH 自己的 token-meter，adapter 只提供两个输入

DSH 不认「上下文 token 数」这个字段，它由 token-meter 的 `contextPressure` 投影拼出来：

- 分子 `pressureTokens` = 最近一次成功请求里 provider 报的 **未缓存输入 + 缓存读 + 缓存写**，不含输出；来源是 adapter 每轮流出的 `{ type: 'usage', usage }` 事件。
- 分母 `contextWindow` = 最近一条 `request/context` 事件，而那条事件只在 adapter 的 `resolveModel` 返回了 `context.contextWindow` 时才会由 agent 记录。

所以 adapter 要做两件事：每轮把 usage 报成整段 prompt（jam 与 providerSessionId 都是有状态的，provider 报的就是整段对话，正好是上下文量），以及给每个模型声明容量。容量优先取 settings 里 `contextWindows[modelId]` 的覆盖值，其次模型目录，再次网关 `/v1/models` 自带的 `contextWindow`；三者都没有就干脆不声明——宁可 DSH 只显示绝对值，也不要编一个分母。

provider 完全不报 usage 时，按「上一轮已知上下文 + 本轮增量」估算并标 `estimated`，避免有状态后端把上下文量算成一条增量的长度。

## 15. token 用量按 DSH 的 TokenUsage 归一

capy 的 `finish` 事件给 camelCase（`inputTokens`/`outputTokens`/`totalTokens`），Cuko API 规范给 snake_case（`input_tokens`/`output_tokens`/`total_tokens`），DSH 只认 `inputTokens`/`outputTokens`/`totalTokens` 加可选的 `cacheReadTokens`/`cacheWriteTokens`，并约定 `inputTokens` 不含缓存命中的部分。于是 `mapUsage` 同时接受两种命名：OpenAI 风格的 `prompt_tokens`（含缓存）在给了 `cached_tokens` 时减掉缓存；`total_tokens` 缺失时用未缓存输入 + 缓存读 + 缓存写 + 输出补。两边都没给用量时按字符数估算（3 字符 ≈ 1 token）并标 `estimated`，保证 DSH 的上下文用量指示不会是空的。以前只认 camelCase，导致网关那条路径一直没有用量。
