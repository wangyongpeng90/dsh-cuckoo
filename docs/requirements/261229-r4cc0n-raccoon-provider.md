---
id: 261229-r4cc0n
type: fix
title: 热重载期间安装 Magpie 插件后 provider 不出现（「这个插件没有提供可用的 provider」）
status: done
branch: fix/261229-r4cc0n-raccoon-provider
created: 2026-12-29
updated: 2026-12-30
---

## 背景

用户在 dsh-cuckoo 的 Magpie 插件页刚装好社区插件「商汤小浣熊」（`@magpie-community/opencode-raccoon-auth` v0.1.46，从社区 dist 分支安装）后，页面在插件卡片下显示：

> 这个插件没有提供可用的 provider。

插件处于「已启用」状态，但卡片里没有 provider 行、没有「添加账号」入口；而同一个插件在 magpie 官方客户端里能正常使用，提供 4 种登录方式（浏览器登录 / 桌面端登录态 / 手动粘贴回调链接或 Token / 手机号+密码）。用户希望 cuckoo 能正确识别并加载小浣熊插件提供的 provider 与登录方式，并且对所有符合约定的 Magpie 插件通用，不能只为 raccoon 写特判。

### 现象与时间线（实测证据）

1. **插件本身可被加载器正确加载，不是插件兼容问题**：在隔离脚本中直接调用 `lib/magpie/loader-host.js` 的 `load` / `providers` / `nextPrompt`，对真实已安装的 `opencode-raccoon-auth` 返回 `results: [{ spec, ok: true }]`，`providers` 含 `raccoon`（name `商汤小浣熊`、api `https://www.xiaohuanxiong.com/api/web/llm/v2`、configModels 若干），`methods` 4 项（3 个无 prompts 的 oauth + 1 个带 `phone`/`password` prompts 的 oauth），`nextPrompt` 依次返回 `phone` 文本、`password` 密码。`package.json` 的 `main: ./opencode.mjs`（OpenCode 1.x 入口，导出 `RaccoonAuthPlugin`）优先于 `exports["."]: ./opencode2.mjs`（OpenCode 2.x 的 `{id, setup}` 包装），`entries()` / `servers()` 的选择符合预期。
2. **真实时间线**：2026-12-29 16:32:45 主仓库合并触发 cuckoo 热重载，生成构建 `~/.dsh/cuckoo/build/my8g7jtd6r7wbq`（`lib/hotload.js` 的 swap：旧一代 dispose → 新一代 build/import/start）；16:32:56–58 小浣熊安装落盘（`plugins/package.json` 出现 `file:dist/magpie-community-opencode-raccoon-auth-0.1.46.tgz`，`node_modules` 写入）；16:34:06 用户截图显示 4 个插件均「已启用」，但只有 1 个 provider，小浣熊卡片显示「这个插件没有提供可用的 provider。」；16:51:14 下一次热重载生成 `my8gvbc6qfnswm` 后，页面显示 `4 个插件 · 5 个 provider · 13 个账号`，`商汤小浣熊` / `raccoon` 正常出现。
3. **隔离复现（修复前失败、修复后通过）**：用 `MagpieService` + 桩 host 模拟「旧一代 A 已 ready → 用户安装（异步）→ 期间热重载 dispose A、启动新一代 B 并开始首轮 refresh（读到的安装清单尚无新插件）→ 安装完成写 `package.json`，随后 A 的 `install()` 调用 `A.refresh()` → B 首轮 refresh 结束」。修复前 B 的 `status()` 里 `installed` 已包含新插件，但 `providers` 只有安装前的 provider，`raccoon visible? false`；修复后 `providers` 含新插件，`raccoon visible? true`。

### 根因

`lib/magpie/service.js` 的 `refresh()` 开头是 `if (this.disposed) return;`，而 `install()` / `uninstall()` / `setEnabled()` / `updatePlugin()` / `login*` / `removeAccount()` 等操作在完成后调用的都是发起操作那一刻的 `this.refresh()`。热重载的 `swap()` 会先 `dispose()` 旧一代再启动新一代；如果安装（pnpm 约 20–30 秒）在途期间发生了热重载，旧一代的 `refresh()` 会静默变成空操作。新一代自己的首轮 `refresh()` 若在安装落盘前已读取 `readInstalled()`，其 `providers` 就是安装前的清单；之后没有任何机制再触发一次加载。结果就是 UI 上插件在 `installed` 里（所以显示卡片与「已启用」），但 `providers` 里没有它，`MagpieView.tsx` 渲染 `provs.length === 0 && !loadFailure` 分支，显示「这个插件没有提供可用的 provider。」（`src/client/MagpieView.tsx` L971-973 附近）。

同类竞态也影响更新、启停、登录后同步、卸载、删除账号等所有「操作完成后 refresh」的路径；不是小浣熊特有，也不是 loader-host / 插件解析 / 登录方式映射的问题。

## 目标

- 安装 / 更新 / 启停 / 登录 / 卸载 / 删除账号等操作在热重载期间完成后，当前一代的 `MagpieService` 必须重新加载插件并重建 `providers` / 路由，新插件（任意符合约定的 Magpie 插件）的 provider 与全部登录方式要出现在管理页与登录引导中。
- 修复必须通用：不按插件名、包名、provider id 做特判；只补齐「跨热重载代际的刷新交接」这一宿主约定。
- 不引入额外的无条件刷新：没有交接请求时，热重载后的新一代只跑自己的首轮加载，不增加启动耗时。
- 为上述竞态、通用插件加载（`main` 优先于 `exports["."]`、4 种登录方式与 prompts）及真实已安装小浣熊包的只读加载补回归测试；不访问网络、不读写真实 profile 数据。
- 用户侧现有 profile 已经恢复正常（16:51 热重载后），无需数据迁移；修复后新发生的同类竞态不会再出现。

## 方案

### 根因与修复点

- 在 `lib/magpie/service.js` 增加跨模块图共享的代际状态 `globalThis[Symbol.for("dsh-cuckoo.magpie.generation")] = { current, pendingRefresh }`：
  - `startMagpie()` / `MagpieService.start()` 发布当前存活一代；`dispose()` 仅在槽里仍是自己时清空。
  - `refresh()` 若 `this.disposed`：优先把刷新转交给槽里存活的当前一代（`next.refresh()`）；若新旧交替空窗里还没有存活一代，则置 `pendingRefresh = true` 并返回 resolved Promise，不丢弃请求。
  - 新一代 `start()` 在排入首轮 `refresh()` 后消费 `pendingRefresh`，再串行排一轮 `refresh()`（走同一条 `_chain`，不会并发 `load`）。
- 用 `globalThis` 的 Symbol 槽而不是模块内变量：`lib/hotload.js` 每次重建都生成新的模块图（相对 import 带 `?v=<nonce>`），新旧两代的模块内 `current` 互不可见，只有全局槽能跨代读写。
- 加三处 `log("magpie", "热重载交接：…")` 诊断日志，便于日后从宿主日志确认交接是否发生。

### 通用性说明

- 修复只涉及 Magpie 服务生命周期（刷新调度），不触碰任何插件名、provider id、模型 id、窗口名、错误文案。
- 加载器本身已验证通用：`entries()` 依次尝试 `exports["./server"]`、`main`、`exports["."]`、`INDEX_FILES`，优先 OpenCode 1.x 入口；`servers()` 兼容默认导出 `{server}` 与命名函数导出；`sanitizeMethods()` 与 `nextPromptOf()` 按 `auth.methods` / `prompts` 通用映射（含 `password` 类型）。新增测试使用虚构插件 `@fixture/acme-auth`（4 种登录方式、`main` + `exports["."]` 双入口）验证这套约定，不针对 raccoon。
- 真实小浣熊包的只读加载测试只在包存在时运行，仅断言 provider id/name、methods 数量与 prompts key，不读取或打印任何真实令牌，不写 `~/.dsh`。
- 登录弹窗里 `prompts[].type === "password"` 的输入框改为 `TextInput type="password"`（此前一律按普通文本框渲染，手机号+密码登录时密码会明文显示）；这是按插件 prompts 约定做的通用展示修复，对所有带密码提示的插件生效。

### 被否方案

1. **让新一代启动后无条件再 `refresh()` 一次**：能覆盖竞态，但每次热重载都多跑一轮完整加载与模型拉取（实测约十几秒），代价太大；交接只在真的发生过期 refresh 时触发，且幂等。
2. **安装/更新完成后直接操作新一代 service（`getMagpieService()`）**：旧一代的调用点拿到的是旧对象，且安装期间新一代可能尚未创建；把交接收口在 `refresh()` 一处，覆盖所有操作路径，不必逐个改调用方。
3. **在 UI 层对「installed 有但 providers 没有」自动调用 `/refresh`**：只是掩盖竞态，且无法覆盖登录后同步、更新等场景；还会让页面反复刷新。
4. **给 `refresh()` 加超时/延迟重试**：时序不确定、可能重复加载；交接 + 挂起补跑是确定性的。
5. **按插件名/包名特判（如 `if (spec.includes("raccoon"))`）**：违反通用性要求，且根因与插件无关。

### 未覆盖 / 风险

- 若热重载发生在旧一代 `install()` 的 `await installPlugin(...)` 期间，但新一代的 `start()` 尚未被调用（`swap()` 的 build/import 空窗）且旧一代的 `refresh()` 已执行：此时 `pendingRefresh` 挂起，待新一代 `start()` 补跑；已由测试覆盖。
- 若 `swap()` 的 `installNew()` 抛错导致新一代从未创建，`pendingRefresh` 会留在全局槽，直到下一次 `start()`；这与热重载失败本身一致，不额外恶化。
- `loader-host.js` 的其它未实现 hook 子集（`auth.action`、`auth.calls`、`auth.import`、`auth.keysUrl`、后台主动续期等）不在本轮范围，见 `docs/requirements/261229-bpunyo-magpie-install-404.md` 的后续项。

## 验收标准

- [x] 隔离复现修复前失败（`raccoon visible? false`）、修复后通过（`raccoon visible? true`）：旧一代 dispose 后在途安装完成，refresh 交接给当前一代。
- [x] 新旧交替空窗（旧一代 dispose、新一代未创建）里的 refresh 被挂起，新一代 `start()` 后补跑并加载到新 provider。
- [x] 没有交接请求时，新一代只跑自己的首轮 `load`（不额外多跑一轮）。
- [x] 跨模块图（不同 `?generation=` query 的 `service.js` 实例）之间经全局槽交接成功。
- [x] 通用合成插件包（`main` → 1.x 入口、`exports["."]` → 2.x 包装）被正确加载，4 种登录方式与 `phone`/`password` prompts 原样暴露；`main` 优先于 `exports["."]`。
- [x] 真实已安装 `@magpie-community/opencode-raccoon-auth` v0.1.46 只读加载：`raccoon` provider、4 种登录方式、模型清单、`phone`→`password` prompts 均可识别。
- [x] `node --check lib/magpie/*.js lib/app.js lib/index.js` 通过；`node --test scripts/test-magpie-*.mjs` 全部通过（含新增 6 个测试）。
- [x] 登录提示里 `type: "password"` 的输入框使用密码类型渲染（`src/client/MagpieView.tsx`），并 `npm run build:client` 重建 `client/client.js` 一起提交。
- [x] 未改动 `~/.dsh` 数据、未重启主 DSH、未 push、未合并 dev。

发布：0.0.20
