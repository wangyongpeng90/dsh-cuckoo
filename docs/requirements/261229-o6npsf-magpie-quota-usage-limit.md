---
id: 261229-o6npsf
type: feat
title: 额度优先（quota）路由可配置「额度使用上限」（默认 80%）
status: done
branch: feat/261229-o6npsf-magpie-quota-usage-limit
created: 2026-12-30
updated: 2026-12-31
---

## 背景

现有「额度优先（quota）」轮询（见 [261229-csc6t7-magpie-account-rotation.md](./261229-csc6t7-magpie-account-rotation.md)）只把「阻塞窗口（非 aside / 非 credits）已用 >= 100%」或「余额 <= 0」视为不可用（`blocked`），其余账号按紧迫度（重置近 × 已用高）排序。
实际使用中，用户希望**提前**停用快用完的账号：例如某个 5 小时窗口已用 85%，虽然还没到 100%，但剩下的 15% 不够一轮对话，继续优先选它容易中途 429；而其它账号还有充足额度。
用户需求原话：「再加个限制 就是 可以配置 达到 多少积分后就不用了 默认 80 % 用户可以调」。

## 目标

- 在「额度优先（quota）」路由下，任一阻塞窗口的已用比例 `used` 达到或超过可配置阈值（默认 **80%**）时，该账号视为「不再优先使用」，与现有 `blocked` 等价：跳过它去用其它账号。
- 阈值**每个 provider 单独配置**，取 1–100 的整数百分比，默认 80；缺失/非法回退 80。
- 其余行为不变：`balance <= 0` 仍 blocked；休息中仍跳过；`aside` / `credits` 窗口不参与；`drain` / `rotate` / `order` 路由不受影响。
- 全部账号都被阈值挡掉时仍要保证有号可用，并回退到**剩余最多**（已用比例最低）的账号，而不是机械退回列表第一个。
- 管理页账号详情 → 账号页控制区提供阈值输入与保存，说明文字显示当前阈值；账号列表展示排序与服务端选号使用同一阈值。
- 通用性：不按插件名、provider id、窗口名或模型名写特判；任何返回 `usage.windows[].used` 的插件一视同仁。

## 方案

### 1. 阈值语义与共享纯逻辑

- 新增 `lib/magpie/quota-limit.js`（纯逻辑，服务端与管理页共用，可被 `node --test` 直接导入）：
  - `DEFAULT_QUOTA_LIMIT = 80`；
  - `parseQuotaLimit(value)`：只接受 1–100 的整数（数字或纯数字字符串，trim 后 `/^\d+$/`）；0、负数、>100、小数、非数字、布尔/null/undefined 一律返回 `null`；
  - `quotaLimitOr(value, fallback = 80)`：合法整数直接用，缺失/非法回退 fallback。
- 语义：对每个阻塞窗口（`aside !== true && credits !== true`），`used >= limitPct` 即视为达到上限（**达到即挡**：阈值 80 时 used=79 不阻塞、used=80 阻塞；阈值 100 时 used=99 不阻塞、used=100 阻塞）。
  - 与原有 `used >= 100` 合并为 `used >= limitPct`（阈值范围 1–100，100 时与原行为完全一致）；
  - `balance <= 0` 判定保持不变，仍 blocked；
  - 窗口已重置（`resetsAt` 已过且无 `resetSecs`）时不阻塞，紧迫度 0，与既有逻辑一致；
  - `aside` / `credits` 窗口即使 `used` 超过阈值也不阻塞，也不参与 `usedPct`。

### 2. 选号与回退（`lib/magpie/service.js`）

- `MagpieService.quotaLimits`：`providerId → 1–100 整数` 的内存缓存，落盘在 `prefs.json` 的 `quotaLimit` 字段。
  - 构造时 `readPrefs().quotaLimit` 读入（保证未 `rebuild`、热重载接力、`new MagpieService({})` 的测试也按用户配置/默认 80 选号）；
  - `rebuild()` 时同步 `this.quotaLimits = { ...prefs.quotaLimit }`，并在每个 provider 的 `meta.quotaLimit` 写入当前生效值（缺省 80）；
  - `setQuotaLimit()` 更新 `prefs.quotaLimit[provider]`、`this.quotaLimits[provider]` 与 `snapshot.providers[provider].quotaLimit`，**不 rebuild 路由**（选号实时读 `this.quotaLimits`，下一次选号与管理页刷新即生效）。
- `quotaSignal(providerId, account, now, limit?)`：阈值取值顺序为显式 `limit` 参数 → `this.quotaLimits[providerId]` → 默认 80；不读盘，避免每次选号碰 `prefs.json`。
- `pickQuotaAccount(route)`：
  1. 先排除休息中的账号（`ready`）；全在休息时仍退回全部账号（既有「总得试」规则）；
  2. 计算 `quotaSignal`，`usable = pool.filter(!blocked)`；
  3. **有可用账号**：与原来一致——空闲（在途数 0）优先，按紧迫度 → 已用百分比 → 重置时间 → 在途数 → 列表顺序；
  4. **全部被挡（达到阈值 / 余额 <= 0）**：在未休息账号里回退，先看**已用比例最低（剩余最多）**，再按紧迫度 → 重置时间 → 在途数 → 列表顺序；同样遵守「空闲优先」（有空闲时只在空闲里按上述键取第一个）。
     - 取舍：不直接退回 `pool` 的列表顺序，因为列表第一个可能正是已用 95% 的账号；选剩余最多的账号最不容易立刻 429。空闲优先优先于「已用最低」是因为既有「账号尽量不并发」规则对全忙场景的退化方式就是按在途数最少；在有空闲账号时仍会选空闲账号，避免把并发压到一个账号上。
     - 若所有账号都在途，再按已用比例最低 → 在途最少等取第一个，不排队不卡死。
- `quotaCandidates(route, picked)`：排序键不变（`blocked` 排后 → 紧迫度 → 已用百分比 → 重置时间 → 列表顺序）；达到阈值的账号因 `blocked` 自然排到未达阈值账号之后，仍保留为失败换号候选。
- 与既有 429 / 休息 / 并发的关系：
  - 阈值只影响「额度优先」路由的**选号与展示排序**；请求失败（429/402/5xx/流中断）的重试、换号候选、30 分钟休息规则完全不变；
  - 达到阈值的账号并未被标记为休息，只是本轮不优先；窗口重置（`resetsAt` 过期）或用户调高阈值后自动恢复优先；
  - 在途计数 `inFlight` 逻辑不变。

### 3. 存储（`lib/magpie/store.js`）

- `prefs.json` 新字段 `quotaLimit: { [providerId]: number }`。
- `readPrefs()` 清洗：只保留 `parseQuotaLimit` 合法的项；旧 `prefs.json` 没有该字段 → 返回 `quotaLimit: {}`（不破坏 `modelSelection` / `options` / `modelSettings` / `routing` / `marketSource`）；非法项丢弃后由读取方回退默认 80。
- `writePrefs(next)` 原样写回，因此 `setModelSelection` / `setRouting` / `setOption` / `setModelSetting` 等读改写路径自动保留 `quotaLimit`。

### 4. 服务端接口（`lib/magpie/service.js`、`lib/magpie/routes.js`）

- `async setQuotaLimit(provider, limit)`：
  - provider 不在 `snapshot.providers` → `{ ok:false, error:"没有这个 provider：…" }`；
  - `limit` 不是 1–100 的整数（`parseQuotaLimit` 为 null）→ `{ ok:false, error:"额度使用上限必须是 1–100 的整数（百分比）" }`，不写盘；
  - 合法 → 写 `prefs.quotaLimit[provider]`、更新 `this.quotaLimits` 与 `snapshot.providers[provider].quotaLimit`，返回 `{ ok:true, provider, quotaLimit }`。
- 路由 `POST /cuckoo/magpie/quota-limit`（body `{ provider, limit }`）→ `svc.setQuotaLimit(String(body.provider || ""), body.limit)`；只接受 POST（其它方法 405）。
- `status()` 返回的每个 provider 都带 `quotaLimit`（当前生效值，缺省 80）；`rebuild()` 写入的 `meta.quotaLimit` 与 `status()` 合并逻辑保证热重载接力（旧 snapshot）时也显示生效值。

### 5. 管理页展示排序（`src/client/magpieDetailOrder.ts`）

- `quotaSignal(usage, now, limitPct)` 与服务端一致：`pct >= limitPct || balance <= 0` → blocked（有未来重置时间时）；`aside` / `credits` 跳过。
- `detailAccountOrder(accounts, provider, routing, status, usage, now, quotaLimit?)` 新增可选参数 `quotaLimit`，缺省/非法回退 80（旧调用与旧测试兼容）。
- 全被挡时的回退与服务端一致：先已用比例最低，再紧迫度、重置时间、在途数、原顺序；同样空闲优先。
- `MagpieView.tsx` 调用时传 `quotaLimitOr(prov.quotaLimit)`（来自 `status.providers[].quotaLimit`），阈值保存后 `refreshStatus()` 即让列表顺序按新阈值重排。

### 6. 前端 UI（`src/client/MagpieView.tsx`、`src/client/cuckoo.css`、`src/themes/cuckoo/cuckooTheme.ts`）

- 在账号详情弹窗 → 账号页控制区、「账号路由」Selector 右侧，仅当 `prov.routing === "quota"` 且账号数 > 1 时显示：
  - Astryx `TextInput`（`label="额度使用上限（%）"`、`isLabelHidden`、`size="sm"`、`inputMode="numeric"`、`placeholder="80"`、宽度用新主题 token `--cuckoo-quota-limit-max: 6rem`）；
  - 当前值 = `prov.quotaLimit ?? 80`；用户修改后按 Enter、失焦或点「保存」触发提交（`POST /cuckoo/magpie/quota-limit`，body `{ provider, limit }`）；
  - 输入非法（空、0、>100、小数、非数字）时前端 `parseQuotaLimit` 直接拦截，不发请求，输入框标红（`status={{ type: "error" }}`）并在下方显示「请输入 1–100 的整数百分比（例如 80）。」；
  - 保存成功：`refreshStatus()` 更新 `prov.quotaLimit` 与说明文字，提示「已保存：任一额度窗口已用达到 N% 的账号不再优先使用。」；保存失败显示后端错误，生效值不变；
  - 输入值等于当前生效值时「保存」按钮禁用，不重复提交；换 provider / 重开弹窗清空草稿与提示。
- 说明文字（quota 分支）更新为：「优先使用空闲且额度即将重置的账号，兼顾剩余额度；任一额度窗口已用达到 N% 的账号不再优先使用（全部达到时回退到已用最少的账号）。」+ 现有「上次使用：xxx」。
- 提示文案没有复用 Astryx `statusVariant="detached"` 的 FieldStatus：实测其离场动画会在 DOM 中短暂残留旧提示，导致新旧两条提示同时出现；改为独立一行 `Text`（`.cuckoo-quota-limit-note`），输入框 `status` 只负责错误描边。
- 样式：`cuckoo.css` 只新增 `.cuckoo-root .cuckoo-quota-limit` / `.cuckoo-quota-limit-note`（间距用 `--spacing-*`，宽度用 token），无写死 hex/px；主题新增 `--cuckoo-quota-limit-max` 后用 `astryx theme build` 重建 `src/themes/cuckoo/` 生成物。

### 7. 兼容性与边界

- 旧 `prefs.json` 无 `quotaLimit` → 默认 80，不报错、不丢其它字段；损坏/越界的 `quotaLimit` 项被清洗并回退 80。
- 无 `usage` / 空 `windows` / 读取失败 → `usedPct=0` 不触发阈值，行为与原来一致（空闲优先 + 列表顺序）。
- 阈值只对 `quota` 路由生效；`drain` / `rotate` / `order` 不读取该配置。
- 单账号 provider 路由为 `order`，不显示阈值输入。
- 重置倒计时、手动刷新、休息探测、详情尺寸等其它功能未改动。

## 验收标准

- [x] 默认阈值 80%：阻塞窗口 `used=79` 不 blocked、`used=80` blocked（未 rebuild 的新实例也生效）。
- [x] 自定义阈值 50%：`used=49` 不 blocked、`used=50` blocked；阈值 100%：`used=99` 不 blocked、`used=100` blocked。
- [x] `aside` / `credits` 窗口达到阈值不阻塞；阻塞窗口达到阈值才阻塞；`balance <= 0` 仍 blocked。
- [x] 窗口已重置（`resetsAt` 已过）达到阈值也不阻塞。
- [x] 全部账号达到阈值时回退到未休息里已用比例最低（剩余最多）的账号；休息账号仍跳过；回退遵守空闲优先。
- [x] `setQuotaLimit` 校验 provider 与 1–100 整数、非法值不写盘；合法值写 `prefs.json` 且新 service 实例 / 重新 `readPrefs` 后仍生效；不丢其它 prefs 字段；不触发 rebuild。
- [x] `rebuild` 写入 `meta.quotaLimit`；`status()` 暴露每个 provider 当前生效的 `quotaLimit`（缺省 80）。
- [x] `POST /cuckoo/magpie/quota-limit` 透传 `provider` / `limit`，非法值与 GET 返回预期结果。
- [x] `detailAccountOrder` 与服务端选号在默认/自定义阈值下顺序一致（含全被挡回退、休息、在途）。
- [x] 管理页 quota 模式多账号显示阈值输入（默认 80）；改 50 保存后发出 `POST {provider, limit:50}` 且说明文字与输入框更新为 50%；非法输入（0 / 150 / abc / 空）不提交并提示；保存失败显示错误且生效值不变。
- [x] `node --test --test-timeout=30000 scripts/test-magpie-*.mjs` 全过（142/142，含新增 13 组）。
- [x] `node scripts/acceptance/build-react-browser.mjs && node scripts/acceptance/ui-magpie-view.mjs` 通过（44/44）；`ui-headless.mjs` 通过（9/9）。
- [x] `npm run build:client` 成功并提交 `client/client.js`；主题 `theme build --check` 通过；改动 lib 文件 `node --check` 通过。

## 实现记录

- 新增：`lib/magpie/quota-limit.js`、`scripts/test-magpie-quota-limit.mjs`、本档案。
- 修改：`lib/magpie/service.js`（`quotaLimits`、`quotaSignal` 阈值、`pickQuotaAccount` 回退、`setQuotaLimit`、`rebuild`/`status` 暴露）、`lib/magpie/store.js`（`readPrefs` 清洗 `quotaLimit`）、`lib/magpie/routes.js`（`POST /cuckoo/magpie/quota-limit`）、`src/client/magpieDetailOrder.ts`（阈值镜像 + 回退）、`src/client/MagpieView.tsx`（输入/保存/提示/说明文字/排序传参）、`src/client/cuckoo.css`、`src/themes/cuckoo/cuckooTheme.ts` 及其生成物、`client/client.js`。
- 测试：`scripts/test-magpie-quota-rotation.mjs` 原 4 组紧迫度用例的已用值从 80/90 调整到 70（保持在默认阈值 80 以下，测试意图不变），并给该文件与 `test-magpie-compat.mjs` 加临时 `DSH_CUCKOO_DATA` 隔离，避免真实 prefs 中自定义阈值影响默认 80 断言；`scripts/acceptance/ui-magpie-view.mjs` 增加 6 条阈值断言。
- 2026-12-30 首版实现。

发布：0.0.21
