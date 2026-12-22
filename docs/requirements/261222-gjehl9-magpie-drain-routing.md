---
id: 261222-gjehl9
type: feat
title: Magpie 账号路由新增「用尽再换」（drain）轮询
status: done
branch: feat/261222-gjehl9-magpie-drain-routing
created: 2026-12-22
updated: 2026-12-22
---

## 背景

现在 Magpie 的账号路由（provider 详情弹窗里的「账号路由」）有「按顺序」和「轮询」（rotate，每条消息换下一个账号）两种。用户想再加一种：**优先用一个账号，把这个号用到 429 再换下一个**，并问这种轮询是 magpie 本体做还是插件做。

现状：dsh-cuckoo 的 Magpie 路由不走 magpie 的网关。插件 `lib/magpie/generate.js` 调 `service.host.fetchStream({ provider, account, ... })` 时明确指定 `account`，选号（`pickRotatingAccount` / `rotatingCandidates` / `restRotatingAccount`）都是插件自己的代码；magpie 本体（Go 网关）的 In turn / Drain 只是参考语义，并没有被调用。

## 目标

- 账号路由 Selector 新增第三项「用尽再换」（`routing: "drain"`）。
- 固定一个账号：后续请求（不限会话、不限轮次）都先给它；直到它返回 429 / 5xx 才按列表顺序换下一个。
- 换过之后不回头：旧账号恢复也不切回去（与 magpie 的 Drain「Until used up」一致）；当前账号被删 / 移出列表时也能重新选。
- 指针落盘 `drains.json`，热重载 / 重启后继续；切换路由模式时重置。
- 429 / 5xx 的当次请求内 failover 沿用现有候选顺序逻辑；全部失败报聚合错误。

## 方案

- **归属：插件（dsh-cuckoo）**。`lib/magpie/generate.js` 里 `route.routing === "drain"` 时用 `service.pickDrainAccount` 选号；`service.host.fetchStream` 的 `account` 字段由我们传。magpie 本体没参与。
- `service.js`：
  - `this.drains`（providerId → {account, at}），构造时读 `magpieDir()/drains.json`，`saveDrains()` 落盘。
  - `pickDrainAccount(route)`：当前账号在账号列表里且未在休息 → 继续用它；否则从它下一个开始按列表顺序找未休息的（绕回）；全在休息就 `rotatingPool` 退回全部。选中即写指针。
  - `noteDrainAccount(route, account)`：成功回答后把指针设为这个账号（换号成功后指针跟着走）。
  - `drainCandidates(route, picked)`：picked 第一，按列表顺序往后（绕回）的未休息账号，最后休息中的（恢复早的在前）。
  - `setRouting` 接受 `drain`；切换时删除该 provider 的 drains 指针（重新从第一个未休息的开始）。
  - `rebuild`：`drain` 与 `rotate` 一样合成一条路由（routeId = magpieRouteId(p.id, accounts[0])，accounts[]、routing:"drain"），name 后缀「· 账号轮询（用尽再换）」。
  - `status()` 增加 `drains`，UI 用它显示「当前：xxx」。
- `generate.js`：`draining` 标志；picked / candidates 分派到 drain 的方法；成功后 `noteDrainAccount`。
- UI：`MagpieView.tsx` 的账号路由 Selector 加 `drain` 选项和说明，并显示当前账号 label。
- 与 rotate 的关系：rotate 跟会话 / 轮次走（同一轮同账号），drain 是全局的（所有会话共用同一个当前账号）；两者都用现有 rest 机制（429/5xx → rest → 跳过）。

## 验收标准

- [x] 一个 provider 有 ≥2 个账号时，账号路由 Selector 能看到 3 个选项。
- [x] 选「用尽再换」后：连续多次请求都打同一个账号（跨会话也是）；直到它 429，当次请求换到下一个账号，且之后不回到已恢复的旧账号。
- [x] 429 / 5xx 当次请求内按列表顺序 failover；全部失败给聚合错误。
- [x] `drains.json` 落盘；热重载 / 重启后仍用当前账号；切换模式后重置。
- [x] `status().drains` 与 UI「当前：xxx」一致。
- [x] `npm run build:client` 成功，`client/client.js` 一起提交。

## 验证（2026-12-22）

- `node tmp/test-drain-routing.mjs`（MagpieService 纯方法）：pickDrainAccount 序列 `A,A,B,B,C,A,A,A`；drainCandidates(A) → `A,C,B`（B 休息）→ `B,C,A`。
- `node tmp/video-v2/mock/test-drain.mjs`（走 generate.js 的 drain 分支）：picked 成功 → 只调 a 并 noteDrainAccount(a)；a 429 → 依次 a,b → 成功并 noteDrainAccount(b)；全 429 → 聚合错误「所有 Magpie 账号都被限流（429）…」；另一个 session 仍按 drain 指针取 b（不跟会话走）。
- `node tmp/test-drain-persist.mjs`：`DSH_CUCKOO_DATA` 临时目录里 pickDrainAccount → 写出 `magpie/drains.json` → 新建 MagpieService 能读回指针继续用 A。
- 实时 DSH（0.3.0-rc.2）热重载后 `/cuckoo/magpie/status` 带 `drains: {}`；WorkBuddy AI 详情弹窗的账号路由下拉出现第三项「用尽再换：一个账号用到 429 再换下一个」；通过 `/cuckoo/magpie/routing` 切到 drain 后 routes 名为「WorkBuddy AI · 账号轮询（用尽再换）」，随后已切回原值 rotate。

发布：0.0.16

### 默认改为「用尽再换」+ 热重载 NO_ADAPTER 缩短（2026-12-22 15:5x）

- 用户：账号路由默认改成「用尽再换」（drain）。
- `rebuild`：没存过 `prefs.routing[provider]` 的 → `drain`（原来 `order`）；显式存过 rotate / order / drain 的按所选取。`setRouting` 现在会显式保存所选的 order（以前 order 是删 key，会跟新的默认值冲突）；`routes.js` 缺省值改 drain；`sessionAccount` 的 routing fallback 改 drain。
- UI：下拉第一项改为「用尽再换（默认）：一个账号用到 429 再换下一个」，order 去掉「默认」；Selector 的缺省值改 drain。
- 热重载 NO_ADAPTER：每次改 `lib/` 触发 swap —— 旧一代 dispose（注销 adapter、清空 snapshot）→ 新一代重新 spawn 加载器 → load 插件 → 拉 7 个账号模型 → rebuild → 才重新注册 adapter；实测 ~14s 窗口，期间请求都报 `no adapter registered for provider "cuckoo-magpie-workbuddy-ai"`。修复：rebuild 结束时把 snapshot 存到 `globalThis.__dshCuckooMagpieCarry`；新一代 `start()` 一开始（`host.start()` 之前）`restoreCarryOver()` 恢复 snapshot 并同步注册 adapter，之后 refresh 的 rebuild 再 `handle.replace(ids)`。实测：触发热重载后 1.5s 路由恢复（原 16s），`ready` 仍约 13s 后为 true。
- 验证：`node tmp/test-routing-default.mjs` —— 无 prefs → drain；prefs order → 拆路由；rotate → 账号轮询；drain → 用尽再换；`setRouting('order')` 后 prefs.routing.wb === 'order'（不是删 key）。

发布：0.0.17
