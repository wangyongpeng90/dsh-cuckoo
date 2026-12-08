README.md 读完了，共 61 行

1: README.md 已读完，全 23 行：
2: 
3: 1: # dsh-cuckoo
4: 2: 
5: 3: Cuckoo for DSH. Brings capy free models into DSH as a provider, and adds a
6: 4: "Cuckoo management" page for capy accounts, login, egress and models.
7: 5: 
8: 6: ## Status
9: 7: 
10: 8: Scaffold. Decisions are recorded in docs/DECISIONS.md. The management page and
11: 9: the capy backend land in batches, each one verified before the next.
12: 10: 
13: 11: ## Layout
14: 12: 
15: 13: - lib/index.js        plugin entry: provider registration, routes
16: 14: - lib/routes.js       host HTTP routes used by the management page
17: 15: - lib/capy/           capy auth, client, accounts, login
18: 16: - client/client.js    DSH web client UI: the button and the management page
19: 17: - cordis.patch.yml    profile patch that inserts the plugin
20: 18: 
21: 19: ## Data
22: 20: 
23: 21: Account data lives under the path in DSH_CUCKOO_DATA, defaulting to
24: 22: ~/.dsh/cuckoo. Nothing is written inside the repository.
25: 23: 
26: 
27: (到底啦，一共 23 行)
28: 
29: ## 实现结构
30: 
31: ```
32: lib/index.js            插件入口：重启账号后端、注册 provider、挂路由
33: lib/provider.js         cukoo provider：jam 建会话/增量发送、把 cuckoo 代码块翻成 run_code 调用
34: lib/models.js           免费模型目录与模型 id 编解码（cukoo/<别名>/<模型>）
35: lib/routes.js           /cuckoo/* 管理接口
36: lib/net.js              统一 HTTP 通道（无代理走 fetch，有代理走 curl）
37: lib/settings.js         代理设置
38: lib/store.js            数据目录与日志
39: lib/capy/auth.js        Clerk session -> JWT
40: lib/capy/api.js         api.capy.ai/app 调用
41: lib/capy/accounts.js    多账号、设备注册、隧道
42: lib/capy/login.js       宿主机临时 Chrome + CDP 登录
43: lib/capy/turn.js        realtime WebSocket 上跑一轮 jam，得到真流式增量
44: lib/capy/format.js      消息序列化与系统提示
45: client/client.js        新建对话行按钮 + 全屏管理页
46: ```
47: 
48: 数据只落在 `DSH_CUCKOO_DATA`（默认 `~/.dsh/cuckoo`），仓库里不写任何运行时文件。
49: 
50: ### 一轮对话怎么走
51: 
52: 1. DSH 调 `stream(options)`，模型 id 解析出别名与真实模型 id。
53: 2. 该 session 第一次请求：`POST /app/orgs/<org>/jams` 建 jam，首条消息带系统提示与全部历史；之后只发新增的 user/tool 消息（jam 是有状态的）。
54: 3. 连 `wss://realtime-production.cloud.capy.ai/realtime`，`auth` + 订阅 `org:/jam:`，把 `text-delta`、`reasoning-delta` 与 `message_user` 的参数增量合并成一条正文。
55: 4. 有工具时，把正文按围栏切成散文与 `cuckoo` 代码块：散文出 text 块，代码块合成 `run_code` 的 tool-call 块，收尾 `tool-calls`；没有工具时直接流式输出 text。
56: 
57: ## 当前状态
58: 
59: - 适配器、路由、管理页代码完成，纯函数与假 capy 端到端测试通过。
60: - 未在真实 DSH profile 里加载过，也未用真实账号跑通过一轮（需要一次宿主机登录）。
61: 

(到底啦，一共 61 行)

### 第三方 Cuko API 网关

页面里可以添加任意个 `Cuko API v1` 服务（`GET /v1/models` + `POST /v1/responses` 的 SSE）。每个网关是一条独立 provider，显示名就是页面里填的名字；模型列表来自对方的 `/v1/models`。对话只发增量输入，续接用对方返回的 `providerSessionId`。

- `lib/cuko/client.js`：协议客户端（模型列表、SSE 流）
- `lib/settings.js`：网关配置存 `settings.json`
- `lib/provider.js`：按 provider 路由分流到 capy 直连或网关
