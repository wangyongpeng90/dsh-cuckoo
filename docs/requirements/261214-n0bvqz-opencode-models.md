---
id: 261214-n0bvqz
type: feat
title: OpenCode 免费模型：匿名通道接入与管理页
status: active
branch: feat/261214-n0bvqz-opencode-models
created: 2026-12-14
updated: 2026-12-14
---

## 背景

DSH 里已经有一条 capy 免费模型通道（按账号注册 provider，走 capy 的 jam 协议）。OpenCode 另有一套免费模型，走 opencode.ai 自己的推理网关，协议是标准 OpenAI，但上游对「谁在调用」有形状要求：

- 白嫖用户想要的是「不装客户端、不登录、直接用」，而 OpenCode 官方文档写明免费聊天模型仅限 OpenCode 客户端使用，其他客户端即使带 API key 也返回 403。
- 实测下来，拦住外部客户端的不是账号身份，而是请求形状：流式、必须声明一个名为 read 的工具、会话头要符合 ses_<12 位小写 hex><14 位 base62> 的规范形状。形状对，匿名请求就能过门（返回额度错误而不是 403）；形状不对，任何凭据都没用。
- 控制台签发的 API key 前缀是 oc_sk_，只能走付费模型；客户端 OAuth 凭据（st_ 前缀）虽然能过鉴权，但额度按滚动窗口计算，用尽后同样 429。

结论：这条通道的正确实现方式是「按客户端形状发请求」，而不是「想办法搞到一份凭据」。

## 目标

1. 在管理页的「客户端免费模型」里提供两个入口：capy 与 OpenCode，点进去分别是各自的管理页。
2. OpenCode 通道不依赖 Opencode 客户端、不需要账号、不需要任何 API key。
3. 模型清单来自公开的 /inference/v1/models，只保留免费模型（-free 结尾与 big-pickle）。
4. 额度用尽时把上游的 429 与冷却时间翻成可读提示，不当作普通错误吞掉。
5. 工具调用走原生 OpenAI tool calling，不再依赖围栏约定；上游要求的 read 工具作为占位声明补上，模型对它的调用在适配器里丢弃。

## 方案

- 新增 lib/opencode/api.js：请求层。CHAT_URL 指向 /inference/v1/chat/completions，按官方客户端形状发头（x-opencode-client: cli、x-opencode-session、客户端 UA），body 固定 stream: true 并始终带上占位 read 工具；配了代理时走 curl -N，否则走 fetch；非 SSE 的 200 响应按整包 JSON 解析，避免「200 但零事件」。
- 新增 lib/opencode/session.js：会话 id 派生。hex 段按 OpenCode 自己的降序编码从真实时间戳反推，base62 段由会话键哈希得到，保证同一会话稳定命中上游 prompt cache。
- lib/provider.js：注册 opencode 路由（providerInfo / listModels / stream 三处分派），新增 opencodeGenerate：原生 tools 透传、流式 tool_calls 翻成 DSH 的 tool-call 事件、丢弃对 read 的调用、用量优先取上游数字否则估算。
- lib/routes.js：新增 GET /cuckoo/opencode/status 与 POST /cuckoo/opencode/models（拉取并缓存清单，同时注册/提醒模型路由）。
- 前端：客户端免费模型页拆成入口列表（capy / OpenCode）+ 两个子页；OpenCode 子页展示通道说明、刷新按钮与免费模型清单。

## 验收标准

- [ ] 管理页「客户端免费模型」显示 capy 与 OpenCode 两行入口，点进去分别进入各自页面，返回可回到列表。
- [ ] OpenCode 入口在未取清单时也能进入，页面提示可刷新。
- [ ] 刷新模型清单能拉到免费模型列表并落盘缓存，重启后仍显示。
- [ ] 模型选择器里出现 provider opencode 与它的免费模型。
- [ ] 额度窗口内发起一次对话能拿到 200 与正文（含 reasoning 与 usage）。
- [ ] 额度用尽时错误提示包含冷却时间，且不会把整轮对话打成未知错误。
- [ ] 配了代理时请求确实走代理。
- [ ] 模型若调用占位 read 工具，该调用被丢弃，不产生未知工具错误。
