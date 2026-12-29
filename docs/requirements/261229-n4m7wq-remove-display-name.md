---
id: 261229-n4m7wq
type: fix
title: 移除 Magpie provider 展示名的内置硬映射，改为插件 name / id 回退
status: done
branch: fix/261229-n4m7wq-remove-display-name
created: 2026-12-29
updated: 2026-12-30
---

## 背景

此前 `feat/261229-w76ibp-provider-display-name` 为了让 WorkBuddy 显示成 magpie 官方客户端的「WorkBuddy 国际版 (WorkBuddy AI)」，在 `lib/magpie/display-name.js` 里抄了 magpie 官方 `SUBS` 表的 19 条内置订阅展示名 `OFFICIAL_SUBSCRIPTION_NAMES`：`providerDisplayName(id, fallback, locale)` 先按 provider id 查表，命中就返回表里的中文/英文名，未命中才回退插件 `config.provider[id].name`，再回退 `id`。

用户明确表示不要这套硬映射（「不 不需要这些 映射了 这并不好 让谁继续改下吧」）。按 AGENTS.md「Magpie 插件通用性（硬性要求）」，dsh-cuckoo 不应按 provider id 写死展示名，也不应再保留/同步/拉取这类静态表；provider 展示名应直接来自插件自己的 `config.provider[id].name`。

## 目标

- 移除 `OFFICIAL_SUBSCRIPTION_NAMES` 与 locale 翻译逻辑，不保留任何内置 provider id → 展示名的静态表，也不改成从别处拉表/同步官方表。
- provider 展示名统一为：插件 `config.provider[id].name`（去首尾空白）；没有 `name` 时回退 provider id。
- 保留 `displayName` 字段契约（= 插件 `name` 或 `id`），避免破坏接口/UI 字段；它不再由硬编码表产生。
- `workbuddy-ai` 显示插件给的 `WorkBuddy AI`，`workbuddy` 显示插件给的 `WorkBuddy`，`qoder` 显示 `Qoder`；第三方插件与未知插件按同一规则回退。
- 所有链路（loader-host providers、service snapshot/路由名/sessionAccount/detail/导入预览/导出/市场 providerNames、account-export、UI providerLabel）统一使用插件 name → id 回退。
- 同步更新需求档案与测试；不顺手改窗口名翻译、错误文案正则、其它功能或 UI 布局。

## 方案

- `lib/magpie/display-name.js`：删除 19 条 `OFFICIAL_SUBSCRIPTION_NAMES` 与 `normalizeLocale(locale)`；仅保留通用函数：
  - `providerDisplayName(id, fallback)`：`fallback`（插件 `name`）去空白后非空则返回它，否则返回 `id`（去空白，空值返回 `""`）；不接受/不关心 locale。
  - `providerDisplayNames(ids)`：对市场条目等只有 id 的列表逐个调用 `providerDisplayName(id, id)`（即 id 本身）。
- `lib/magpie/loader-host.js`：`buildProviders()` 的 `displayName` 仍由 `providerDisplayName(id, cfg.name)` 得出，`providers` 响应透传 `displayName`，`name` 保持插件 config 值；现在该函数只做 name → id 回退。
- `lib/magpie/service.js`：`rebuild()` 的 `meta.displayName`、DSH 路由 `name`、`sessionAccount().providerName`、`detail().providers[]`、账号导入预览 `providers[]`、`exportableAccounts()`、`exportMagpieAccounts()`、`market()` 旧缓存补齐均走同一回退，无需改字段结构；注释同步更新。
- `lib/magpie/market.js`：registry 条目的 `providerNames` 由 `providerDisplayNames(providers)` 生成，只有 id 时展示 id。
- `lib/magpie/account-export.js`：导出文件 `providerName` 优先用 `displayName`（= 插件 name），否则 `providerDisplayName`；导入校验缺省回退 provider id。
- `src/client/MagpieView.tsx`：`providerLabel(p) = displayName || name || id` 保持不变（字段契约不变，旧数据仍可回退），仅更新注释；`displayNameOf(pkg)` 优先市场条目的插件名逻辑不变。
- 需求档案：本档案新增；`261229-w76ibp-provider-display-name.md` 顶部加后续变更说明并把目标/验收项标注为已移除硬映射；`261229-d5pl4y-compat-audit.md` 中把 `OFFICIAL_SUBSCRIPTION_NAMES` 从「可接受」改为「已按用户要求移除」；`261229-acc3xp-magpie-account-export.md` 的示例 providerName 改为 `WorkBuddy AI`；`README.md` 的 Magpie 说明同步更新。

### 被否方案

- **保留 `displayName.js` 文件但把表改成运行时从 magpie 官方同步/抓取**：用户要的是不要映射，不是换数据来源；且离线/版本变动不可靠；否。
- **直接删除 `display-name.js` 并让所有调用点写 `p.name || p.id`**：会重复回退逻辑、市场条目 id 列表与导出缺省值仍需要统一规范化；保留一个小而通用的回退模块更清晰、改动更小；否。
- **移除 `displayName` 字段，只保留 `name`**：会破坏现有接口/UI 字段契约（前端 `providerLabel`、导出格式、验收脚本都读 `displayName`）；否（字段保留，值不再来自硬映射）。

## 验收标准

- [x] `lib/magpie/display-name.js` 不再导出 `OFFICIAL_SUBSCRIPTION_NAMES` / `normalizeLocale`，代码中没有任何内置 provider id → 展示名表或 locale 翻译。
- [x] `providerDisplayName(id, fallback)`：内置 id（`workbuddy-ai`/`workbuddy`/`qoder`/`qoder-cn`/`codex` 等）也只返回插件 name；空/缺省 name 回退 id；`providerDisplayNames` 对 id 列表返回 id 本身。
- [x] loader `providers`、service snapshot/路由/详情/导入预览/sessionAccount/导出、market `providerNames`、account-export、UI `providerLabel` 全部统一为插件 name → id 回退；`displayName` 字段契约保留。
- [x] `scripts/test-magpie-display-name.mjs`、`scripts/test-magpie-display-name-loader.mjs` 改为断言不再有硬映射（内置 id 返回插件 name 或 id；无 name 回退 id），并含源码守卫。
- [x] 其它断言旧中文名的测试/验收脚本同步更新：`scripts/test-magpie-account-export.mjs`、`scripts/acceptance/handoff-real-service.mjs`（provider 展示名改为插件 name 断言）。
- [x] `node --check` 改动 lib 文件通过；`node --test scripts/test-magpie-*.mjs` 全部通过（112/112）。
- [x] `scripts/acceptance/handoff-real-service.mjs` 重跑通过（含新的 provider 展示名断言）。
- [x] 未修改主 worktree、未重启主 DSH、未写 `~/.dsh` 数据、未 push、未合并 dev；本分支 commit 完成。
- [x] `src/client/MagpieView.tsx` 仅改注释、无行为变化，不重建 `client/client.js`（构建产物不含该注释）；如有需要由 lead 合并后统一重建。

发布：0.0.20
