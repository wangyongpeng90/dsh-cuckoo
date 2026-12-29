---
id: 261229-zb9nii
type: fix
title: Magpie 稳定性加固、用量分桶修正与图片输入能力修复
status: done
branch: feat/261223-t1gvqs-magpie-plugin-updates
created: 2026-12-29
updated: 2026-12-29
---

## 背景

2026-12-28 长会话里同时暴露了三类问题：

1. **DSH 整进程崩溃**
   - 12:18 的崩溃日志：`TypeError: this.checkPluginUpdates is not a function`，来自 `MagpieService.start()` 里 20 秒后的 `setTimeout` 回调。热重载把源文件半成品（已加计时器、未加方法）打进了构建 `my6romfoo1y25n`。
   - 13:27、17:28 的崩溃日志是 `Error: write EOF`（`errno -4095, syscall write`），栈在 Electron 主进程 `main.js` 的 `child.once('close')`：DSH host 子进程先退出，主进程 teardown 时向已断开的子进程发消息又抛未捕获异常。
   - DSH 的 `dsh-app-boot` 用 `installFailLoud()` 把任何 `uncaughtException` / `unhandledRejection` 当致命错误直接退出 host；cuckoo 插件与 DSH 在同一个 host 进程里，插件侧任何漏捕获的异常都会带走整个 DSH。
   - 审计 cuckoo 源码发现：`MagpieHost` 对 loader 子进程的 `stdin` 没有 `error` 监听，子进程退出瞬间写入会异步报 EPIPE/EOF；`MagpieService` 多个计时器未保存/未清理/未包 `try/catch`；热重载打包先建目录再逐个读文件，可能抓到半成品。
2. **Magpie 统计的 token 与上游不一致**
   - 用户反馈：DSH 里显示约 66 万上下文，上游却返回 `HTTP 400：prompt is too long: 1048804 tokens > 1048576 maximum`。
   - 实时抓取 75 条 WorkBuddy 原始 usage 后发现，真实缓存命中在 `prompt_tokens_details.cached_tokens` / `prompt_cache_hit_tokens`，而旧的 `mapUsage` 按 `cache_read_input_tokens: 0` 占位先读到 0，导致 `cacheReadTokens` 恒为 0、缓存命中率错误、未缓存 input 显示成整个 prompt、`reasoningTokens` 恒为 0（真实值在 `completion_tokens_details.reasoning_tokens`）。
   - 同时发现：上游把上下文超限当普通 HTTP 400 返回，DSH 只对失败码 `CONTEXT_WINDOW_EXCEEDED` 触发自动压缩重试；旧代码抛普通 `Error` 被归一成 `UNKNOWN`，回合直接报错结束，不会自动压缩。
3. **图片/附件不可用**
   - 用户发图被替换成 `[image omitted because this model accepts text only; attachment sha256:...]`；`read_image`、CUA 截图报 `MODEL_DOES_NOT_SUPPORT_IMAGES: ... does not declare image input`。
   - WorkBuddy 上游插件本身声明 `deepseek-v4.1-flash-sg` / `deepseek-v4.1-flash` 支持 `input.image` 与附件；`lib/magpie/protocol.js` 三种协议也都能编码图片。
   - 根因在 `lib/magpie/service.js` 的 `rebuild()`：drain / rotate 多账号合并路由时，`snapshot.routes[routeId].models` 用了 `modelCatalogEntry(m)`（管理页展示用的精简条目，没有 `inputModalities`）。DSH 从 adapter 的 `resolveModel()` 拿不到 `inputModalities`，就把模型当纯文本。

## 目标

1. 插件侧任何后台计时器、子进程管道、热重载/打包、隧道事件回调的异常都不再冒泡到 DSH host；热重载中间态不再打崩 DSH。
2. 正确映射上游 usage 的未缓存 input、缓存读/写、reasoning 与 total，输出满足 DSH `normalizeUsage` 的自洽约束，让缓存命中率、reasoning 显示恢复正确。
3. 上游返回上下文超限（HTTP 400 或 200 之后的流内错误）时，把失败码正确交给 DSH，让 `compaction-basic` 自动压缩并重试。
4. drain / rotate 合并路由保留完整模型能力，图片能进入模型上下文，`read_image` / CUA 截图不再被拒。

## 方案

### 1. 用量映射（`lib/capy/turn.js`）

- `USAGE_KEYS` 只保留 input / output / total 做 first-present；缓存与 reasoning 改由 `mapUsage` 内显式候选表 `pickPositive` 取值：取第一个正数，全部为 0/缺失但有候选字段存在时返回 0（保留「已报告、确实没有」）。
- 缓存读候选顺序：`prompt_tokens_details.cached_tokens` → `input_tokens_details.cached_tokens` → `prompt_cache_hit_tokens` → `cacheReadTokens` → `cache_read_input_tokens` → `cache_read_tokens` → `num_cached_tokens` → `cached_tokens`。
- 缓存写：`prompt_tokens_details.cache_write_tokens` → `cacheWriteTokens` → `cache_creation_input_tokens` → `cache_write_tokens` → `prompt_cache_write_tokens`。
- reasoning：`completion_tokens_details.reasoning_tokens` → `output_tokens_details.reasoning_tokens` → `reasoningTokens` → `reasoning_tokens` → `completion_thinking_tokens`。
- 两套 details 对象都合并（以前只取第一个存在的）；details 覆盖顶层同名键，避免顶层 `cached_tokens: 0` 占位干扰。
- 口径判定：`prompt_tokens` / `promptTokens` 含缓存份额，要减去缓存读+写；`inputTokens`（capy、Cuko API）本来就是未缓存部分，原样保留；`input_tokens` 仅在缓存字段来自 OpenAI 命名时视为含缓存，带 `cache_read_input_tokens` / `cacheReadTokens` 的 Anthropic 命名不扣。另按 `promptTotal >= cachedIn + cachedOut` 的 whole 判定避免把「prompt_tokens 只给未缓存部分」的中转减成负数。
- `totalTokens`：DSH `normalizeUsage` 对同时带 cacheRead + cacheWrite 的 usage 要求 `totalTokens - outputTokens === inputTokens + cacheRead + cacheWrite`，否则整条丢弃。因此只有「未同时给出两种缓存且上游 total 不小于各项之和」才采用上游 total，否则用 `input + cacheRead + cacheWrite + output`。
- **口径说明（重要）**：旧代码 `inputTokens` 保留了完整 `prompt_tokens`，DSH 的 `pressureTokens = inputTokens + cacheReadTokens + cacheWriteTokens` 修复前后都等于完整 prompt 大小（如 346798 = 174 + 346624）。本修复纠正的是分桶归属、缓存命中显示、命中率、reasoning 与 total 自洽，**不改变上下文压力总和**。
- **未解释的差值**：上游 400 的 1,048,804 与最后一次成功请求的 usage（旧口径 664,192）之间约 38 万的差值，不能由本修复解释。已核对：失败前 5 分钟 prompt 平滑增长（660,872 → 664,192），单步增量最大 2,304 tokens；失败前一步的工具结果只有 1,413 字符；会话日志里没有第二条成功 usage 超过 1M；网关侧旧账本（`~/.config/magpie/usage.jsonl`）最后写入停在 2026-12-23，不包含当日请求；上游错误里的数字与同一请求的 usage 字段口径为何不同仍未查明，需要上游侧信息或抓失败请求前的原始 usage 才能定论。
  - 后续只读排查（2026-12-29 10:00–10:30）补充的线索，均不足以定论：
    - 差值 `1,048,804 - 664,192 = 384,612`，与「上次 compaction 之后到失败前所有成功回复的 output tokens 之和」`385,395` 只差 783 tokens（0.2%）。数值上高度吻合，但机制上说不通（output 里的 tool-call 参数本来就随历史回放、已在 prompt 里；今日修复后账本里 prompt 增量也不等于上一步 output，如 `prev out 3872 / reasoning 3374 → delta 645`），只能算线索。
    - 另一种可能的读法：664,192 只是未缓存部分、384,612 是缓存命中部分，两者相加正好是上游的 prompt 总数；但实时抓到的 75 条 WorkBuddy 原始 usage 里 `prompt_tokens` 明确含缓存（346,798 = 346,624 命中 + 174 未命中），与这种读法矛盾，除非大 prompt / 特定路由下上游换了口径。
    - 失败前最后几分钟在同一会话里从 `deepseek-v4.1-flash` 切到 `deepseek-v4.1-flash-sg`（05:09:19Z 起，切前 prompt 597,163、切后首条 598,184），两模型都声明 1,000,000 上下文、`maxOutput` 分别 393,216 / 128,000；但切模型后仍有 30 分钟、90 次成功请求，解释不了最后一跳。
    - 失败时 DSH 自己的上下文窗口声明是 1,000,000（`request/context` 记录），上游上限是 1,048,576；即便按 1,000,000 算，664,192 也只到 66%，所以 DSH 既没提前自动压缩，也没在 400 后自动压缩（后者已由 `asContextOverflow` 修复）。
    - 已排除：WorkBuddy 插件 0.2.92 的 `extra_fields` 推理签名回放（只在客户端消息自带 `reasoning_content` / `reasoning_details` 时才注入 `reasoning`，我们的 Chat 编码器只发 `role/content/tool_calls`，实测编码结果无 reasoning 字段）；插件的 400 重试改写（签名 / 系统提示词 / 工具后空回复）也不改 usage 数字；DSH `isContextWindowExceededError` 对 WorkBuddy 原文返回 false（所以打码是必要的）。
    - 仍缺的关键证据：失败那一次请求实际发往上游的 body 大小 / 原始 usage。实时账本只在成功响应后记账，失败请求没有 usage 行；要定论需要在下次复现时抓请求字节数或让上游给出 tokenizer 口径。

### 2. 上下文超限交还 DSH（`lib/magpie/generate.js`）

- 新增 `asContextOverflow(error, status, detail)`：对 HTTP 400/413/422，或 200 之后流内错误（`status === undefined`，Anthropic `error` 事件、Chat 的 `error` 对象、Responses `response.failed`）且文本匹配 `prompt is too long: N tokens > M maximum`、`context_length_exceeded`、`maximum context length`、`context window exceeded/limit exceeded` 等措辞的错误，打上自有数据属性 `code = "CONTEXT_WINDOW_EXCEEDED"`、`status` 与冻结的 `failure = { message, code, status? }` 快照；消息文本保持原样。
- 这是 DSH `normalizeLlmFailure` / `LlmError.fromFailure` 认可的形态（自有 `failure` 快照 + 自有 `code`），`compaction-basic` 在 `agent/request-error` 瀑布里据此触发 `context-overflow` 自动压缩并重试。
- 400 不会进入账号休息/换号重试；即使前面有账号 429/5xx，最后一条是上下文超限时也直接抛带码原错误，不被 `exhaustedError` 聚合错误包成普通 Error。其它 400、429、5xx 行为不变。

### 3. 图片输入能力（`lib/magpie/service.js`）

- `rebuild()` 新增 `mergedModels = new Map()`：每个账号的完整模型对象（含 `inputModalities`）按 id 保留第一份；`catalog` 仍只存 `modelCatalogEntry(m)` 给管理页展示。
- drain / rotate 分支 `visible = [...mergedModels.values()].filter(...)`，路由模型重新带上 `inputModalities: ["text", "image"]`；DSH `resolveModel()` 读取后不再把图片投影成纯文本占位。
- order 分支本来就用各账号完整模型对象，不受影响。

### 4. 崩溃防护

- `lib/magpie/host.js`：
  - `child.stdin` 挂 `error` 监听（记录并 `failAll`），`stdout` / `stderr` / readline 也挂 `error` 监听；`handleLine` 包 `try/catch`。
  - `write()` 检查子进程 stdin 存在、未 destroyed、`writable`，写入用回调捕获异步错误，失败只让在途请求失败。
  - `stop()` 先结束 stdin（loader-host 监听 `end` 后自行退出）再兜底 kill；若启动尚未完成则拒绝 start Promise，避免调用方永久挂起；`exit` 只收尾属于当前子进程的那一个。
  - 3 秒 ready 兜底计时器保存句柄、`unref`，在 ready / exit / stop 时清除。
- `lib/magpie/service.js`：
  - 新增 `safeTimer(kind, ms, label, fn)` 与 `clearTimer`：句柄统一放进 `this._timers`；回调同步 `throw` 或返回 rejected Promise 都只记一行日志；`disposed` 后直接丢弃；全部 `unref`。
  - 签到（30 分钟 interval、启动 5 秒首次、`checkinAuto` 800ms）、账本换日（60 秒）、插件更新检查（20 秒首次 + 6 小时 interval）、llm 服务未就绪时的重建重试（1 秒）全部改用 `safeTimer` 并保存句柄。
  - `start()` 排插件更新检查前确认 `typeof this.checkPluginUpdates === "function"`，缺方法不排程（即使排了也会被 `safeTimer` 兜住）。
  - `dispose()` 一次性清空 `_timers` 全部句柄；`loginCallback` 的 rejection 处理里写 `logins` 也包 `try/catch`。
- `lib/hotload.js`：先把整棵 `lib/` 的 `.js` 读进内存（`readStable` 读取前后比对 size/mtime，最多重读 3 次），全部读完才创建构建目录并写文件，避免「一半新一半旧」或半截内容的构建树。
- `lib/routes.js`：`/cuckoo/login` 后 4 秒的 `syncAccountRoutes(ctx)` 包 `try/catch` 并 `unref`。
- `lib/capy/accounts.js`：隧道 `onMessage` / `onClose` / `onError` 回调包 `try/catch`，`readyTimer` 与重连计时器 `unref`，重连回调再包一层 `try/catch`。

## 验收标准

- [x] `node --check` 通过：`lib/capy/turn.js`、`lib/magpie/service.js`、`lib/magpie/host.js`、`lib/magpie/generate.js`、`lib/hotload.js`、`lib/routes.js`、`lib/capy/accounts.js`；`git diff --check` 无告警。
- [x] 75 条实时抓取的 WorkBuddy 原始 usage 逐条映射：`inputTokens == prompt_tokens - prompt_cache_hit_tokens`、`cacheReadTokens == prompt_cache_hit_tokens`、`reasoningTokens == completion_tokens_details.reasoning_tokens`、`cacheWriteTokens == 0`、四项之和等于 `totalTokens`；16 项映射单测全部通过（含 Anthropic / Responses / capy camelCase / 0 占位 / total 不自洽等）。
- [x] 修复上线后实时账本：`usage.jsonl` 新行 `cache_read`、`reasoning` 非零（如 `in 821, cache_read 208512, out 317, reasoning 1`）；165 条真实请求无 `reasoning > output`、无负数；DSH 投影缓存 `tokenUsage.last.buckets` 出现 `cacheReadTokens`，`contextPressure.pressureTokens` 随新 usage 更新（实测 210,718，`contextWindow 1,000,000`）。
- [x] `asContextOverflow` 单测：真实 400 报文打码且消息保留、`failure` 冻结且字段合法、其它 400 / 429 不受影响、多种措辞识别、流内（无 status）超限打码、聚合错误仍为普通 Error。
- [x] `MagpieHost` 隔离测试：启动真实 loader-host → kill → 连续写入/请求，进程存活，日志出现 `stdin: write EPIPE` 被收口，无未捕获异常；启动中途 `stop()` 时 start Promise 正确 reject。
- [x] `MagpieService` 隔离测试：同步 throw / async reject 的受管计时器都只记日志且继续按 interval 触发；`dispose()` 后 `_timers` 清空、回调不再触发；缺 `checkPluginUpdates` 时 `start()` 不报错且不排插件更新计时器。
- [x] 实时 DSH 验证：09:00 启动的桌面进程（PID 32432 / host 37032）经历本轮多次热重载（最新构建见提交时记录）后仍存活；最新 loader-host 子进程只有 1 个；`%APPDATA%\@deepseek-ai\dsh-desktop\logs` 最新崩溃日志仍是 2026-12-28 17:40 那份，无新增。
- [x] 图片能力：实时 `read_image(icon.png)` 成功返回 72×72 图片并被模型实际看到（此前同类调用报 `MODEL_DOES_NOT_SUPPORT_IMAGES`）。
- [x] 图片读取全链路验收（2026-12-29 11:01–11:09，见下方「图片读取测试记录」）：
  - `read_image`：PNG（`icon.png` 72×72、CUA 窗口截图 1920×1032）、JPG（`docs/assets/ui-refresh/light-magpie.jpg` 1440×774、`docs/assets/banner.jpg` 1774×887）、GIF（临时生成的 64×32 红底白块）全部成功返回且画面内容被模型正确识别；不存在的文件返回 `not found`，非图片文件（`package.json`）返回格式不支持提示。
  - CUA：`getApp('DeepSeek Harness')` 授权通过，`getWindows()` 返回窗口 855270（1920×1032）；两次 `getScreenshot()` 均成功（第二次为新的实时画面，截到当前对话滚动后的内容），截图落盘到 `~/.dsh/attachments/v1/objects/81/81b587…` 并可被 `read_image` 回读；`getAccessibilityTree()` 可读到窗口/按钮节点。
  - 粘贴附件：用户截图 `sha256:51f25910…` 以 `type:image` block 进入主会话 `user/message`（381×199），`read_image` 直接读该附件对象成功并看到「genrift-cli 文件夹、修改日期 2026/12/29 9:56」；此前卡住的 `sha256:d71158c0…`（424×140）对象也正常可读，是 DSH 前端状态机卡住而非图片损坏。
  - cuckoo 协议层：`encodeRequest` 对 chat（`image_url` data URL）、anthropic（`image` base64 source）、responses（`input_image`）三种协议都把 PNG 正确编进请求体；附件 map 缺图时该 block 被安全丢弃。
  - 上游多模态：实时账本 538 条真实请求无 `reasoning > output`、无负数；图片轮次后 `tokenUsage`、`contextPressure` 正常推进；DSH 桌面/loader 进程在 CUA 截图与多轮 `read_image` 后保持存活，无新崩溃日志。
  - 限制：CUA 对 `explorer.exe` 的 `getApp` 仍因授权超时失败（未取得该应用授权），未测资源管理器窗口截图；未对「粘贴图片后立即触发真实上游请求」的完整回合做独立复现（用户 10:59 的图片消息已被模型读取并回复，本身即端到端证据）。
  - 测试产生的诊断附件（1×1、424×140 合成 PNG）已从附件库删除，未写入会话。
- [ ] 上游 `1,048,804` 与 usage `664,192` 差值根因（未查明，见上文口径说明）。


## 附：DSH 图片上传卡在「还在上传」的排查（2026-12-29 10:32–10:57）

### 现象

- 10:32:26 用户在 DSH 输入框黏贴一张截图，界面持续提示图片还在上传，无法发送；10:32:32 用户把问题发到主会话（`session-50c6…`）。
- 10:54 左右 DSH 桌面被重启（新进程组 2872，新 host 端口 53907，旧调试端口 9444 消失）。

### 已核实

- **图片其实已到达 DSH 附件库**：`~/.dsh/attachments/v1/objects/d7/d71158c0e66813f937a7d8368cf0737c8034425cc426394c68fe922aee777bc1`，10:32:26 写入，8,882 字节 PNG，424×140，文件名即内容 SHA-256。这是 DSH `dsh-attachment-local` 的 `saveImages()` → `commitPreparedImageFile()` 落盘产物，说明客户端的上传请求到达了 host，且压缩/归一化/落盘都完成了。
- **但图片没有进入任何对话**：主会话与 worktree 会话的 `user/message` 里都没有该哈希的 image block；该哈希在会话日志里只出现在我们自己的工具调用/结果中。`attachments/v1/tmp` 为空。
- **host 上传接口本身是好的**：用只读 CDP 连上当时的 renderer，通过 `dsh-app://app/api/session/uploadFileBinary` 用三种方式各传了一张 1×1 或 424×140 的诊断 PNG（普通 fetch、ReadableStream duplex half、Worker+XHR 真实 File 路径），全部 26–39ms 返回 `200 {"ok":true,"value":{receiptId,image:{…}}}`；诊断对象事后已从附件库删除，未写入任何会话。
- **卡点在 DSH 客户端**：`dsh-client-file-upload` 的 `workerTransport` 把上传交给一个由 Blob 创建的 Worker（`dsh-file-upload`）用 XHR/fetch 发；`dsh-client-ui-conversation` 的 `ConversationController.beginFileUpload` 维护 `fileUploads` 状态，只有收到 `{ok:true}` 并解析成 receipt 才置为 `ready`。发送时 `uploadsPending` 对图片的判定是 `uploads[id] !== undefined && status !== 'ready'`，为真就只弹 `file.stillUploading`（文件还在上传，请等待上传完成后发送）而不提交。
- 结合「对象已落盘但客户端没有 receipt」：可能是响应在 Worker→页面的消息链路上丢失/被中断，或落盘之后 `stage()`（`agents.get(agent.id) !== agent` 抛 `session/not-found`）失败而客户端状态未被正确置为 error；现有日志不足以区分。该状态保存在 renderer 内存里，**重启 DSH 会清掉卡住的草稿状态**。

### 未做 / 限制

- 未能直接操作桌面窗口（CUA 授权超时；用户已在 10:54 自行重启），因此没有在重启后让用户重贴一次复现，也没有在卡住当时抓取 Worker 的 `postMessage` 流量。
- 这属于 DSH 自身（0.3.0-rc.5）前端上传状态机的问题，不在 dsh-cuckoo 仓库内，cuckoo 侧无需改动。

### 建议

- 遇到「还在上传」：点掉输入框里的图片卡片（或重启 DSH）后重新黏贴一次；图片本身已落盘不会丢。
- 若重贴后仍必现：在卡住时不要重启，保留现场，用 Electron 调试端口挂 CDP 观察 `Network`/Worker 消息，即可定位是 Worker 响应丢失还是 `stage()` 失败。

发布：0.0.19
