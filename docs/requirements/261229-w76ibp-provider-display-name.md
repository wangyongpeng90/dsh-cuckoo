---
id: 261229-w76ibp
type: feat
title: Magpie 插件与 provider 展示名对齐官方（WorkBuddy 国际版等内置订阅中文名）
status: done
branch: feat/261229-w76ibp-provider-display-name
created: 2026-12-29
updated: 2026-12-30
---

> **后续变更（2026-12-29，见 `docs/requirements/261229-n4m7wq-remove-display-name.md`）：** 用户明确要求移除这类 provider 展示名硬映射（「不需要这些映射了 这并不好」）。本档案记录的 19 条 `OFFICIAL_SUBSCRIPTION_NAMES` 内置订阅表已删除，`displayName` 改为直接使用插件 `config.provider[id].name`、没有 `name` 时回退 `id`；不再按 provider id 查表或按 locale 翻译。下文保留原始实现与复核记录作为历史依据。

## 背景

用户反馈：cuckoo 管理页 → Magpie 插件 → 已安装插件列表里，WorkBuddy 插件下只显示「WorkBuddy AI  workbuddy-ai」，而 magpie 官方界面展示的是「WorkBuddy 国际版 (WorkBuddy AI)」这类带地区/版本的友好名称。用户要求：若这是插件/官方提供的字段而我们没展示，就通用地展示出来，且不能只针对某一个插件特化。

### 调查结论与证据

1. **「WorkBuddy 国际版 (WorkBuddy AI)」不是插件字段，也不是 registry 字段。**
   - 已安装插件 `@magpie-community/opencode-workbuddy-auth@0.2.92`（`~/.dsh/cuckoo/magpie/plugins/node_modules/@magpie-community/opencode-workbuddy-auth/`）只导出两个插件函数 `WorkBuddyAuthPlugin` / `WorkBuddyAIAuthPlugin`（`index.mjs:8692-8693`，`opencode.mjs` 只 re-export 这两个）。
   - 两个 site 的 `name` 分别是 `WorkBuddy`（`index.mjs:96`）与 `WorkBuddy AI`（`index.mjs:144`）；`config` hook 仅写 `p.name ??= site.name`（`index.mjs:7857-7864`）；`provider` hook 只有 `id`/`models`（`index.mjs:7873-7910`）；`auth` hook 的 `methods[].label` 是 `WorkBuddy AI account (browser)` 等（`index.mjs:8432-8450`），没有 `displayName`、`label`、`region`、`international`、`partner` 等展示字段。实跑 loader `providers` 输出：`{ id: 'workbuddy-ai', name: 'WorkBuddy AI' }`、`{ id: 'workbuddy', name: 'WorkBuddy' }`。
   - registry 缓存 `~/.dsh/cuckoo/magpie/registry-cache.json` 里 WorkBuddy 条目为 `{ package: '@magpie-community/opencode-workbuddy-auth', name: 'WorkBuddy', providers: ['workbuddy','workbuddy-ai'], community: true, source: 'community', replaces: 'workbuddy', summary: { en: "WorkBuddy's China build (CodeBuddy plan) and its international build.", zh: 'WorkBuddy 国内版（CodeBuddy 套餐）与国际版。' } }`；官方 `registry.json`（`https://raw.githubusercontent.com/magpie-community/plugins/main/registry.json`）字段也只有 `package/name/icon/providers/community/replaces/summary`，没有「国际版」或合作伙伴标记。
   - 「WorkBuddy 国际版 (WorkBuddy AI)」来自 magpie 官方客户端**内置订阅表** `SUBS` 按 provider/agent id 写死的本地化显示名：`https://raw.githubusercontent.com/yetone/magpie/main/internal/gui/assets/app.js` 中 `SUBS` 有 `{ agent: "workbuddy", name: "WorkBuddy (CodeBuddy)" }` 与 `{ agent: "workbuddy-ai", get name() { return t("WorkBuddy AI (international)"); } }`；`internal/gui/assets/i18n.js` 有 `"WorkBuddy AI (international)": "WorkBuddy 国际版 (WorkBuddy AI)"`、`"Qoder (international)": "Qoder 国际版 (qoder.com)"`、`"Qoder CN": "Qoder 中国版 (qoder.cn)"`。本机运行中的 magpie 二进制（`C:/d/DevelopmentTools/magpie/magpie-windows-amd64.exe`，v0.1.7942）内置的同一份 i18n/registry 数据里没有「WorkBuddy 国际版」字符串（仅含 registry 的 `WorkBuddy 国内版（CodeBuddy 套餐）与国际版。`），说明它由官方前端 `app.js` 的 `SUBS` + i18n 在渲染时生成，而不是由插件或 registry 下发。
2. **「合作伙伴 / Partners」是 usemagpie.ai 的赞助商分区，与 WorkBuddy 无关，也不是插件/registry 分类字段。**
   - `https://raw.githubusercontent.com/yetone/magpie/main/internal/provider/partners.go`：`PartnersURL = "https://usemagpie.ai/api/partners"`，`KindPartner Kind = "partner"`；`partners.json` 缓存 11 个赞助商（kimi、apikeyfan、wandapi、corecode、sidrune、ccodes、gray、simular、qiniu、fennoapi、aihubmix-cloud），其中带 `plugin` 的是 `pluginpartners.js` 在 Discover 页顶部单独渲染的「Partners · magpie's sponsors」区。`WorkBuddy` 不在该列表中（本机 `~/.cache/magpie/partners.json` 与在线 `https://usemagpie.ai/api/partners` 均无 WorkBuddy）。
   - 官方 Providers 页的「合作伙伴」是 `providers.presets` 里 `kind === "partner"` 的供应商（`addcatalog.js` 的 `section("Partners", "magpie's sponsors")`），`providers-state.json` 里 `pluginPartners` 只有 gray/simular/七牛云/fennoapi/AIHubMix 等，无 WorkBuddy。
3. **我们为什么显示成「WorkBuddy AI  workbuddy-ai」：** 插件 provider 列表（`lib/magpie/loader-host.js`）只保留 `cfg.name`（`WorkBuddy AI`）与 `id`（`workbuddy-ai`）；`service.rebuild()` 把它写入 `snapshot.providers[p.id].name`，`MagpieView.tsx` 的已安装插件卡片直接渲染 `p.name` + `p.id`。插件列表条目本身显示的是市场条目的 `name`（`WorkBuddy`）+ 版本/启停状态；registry 的 `summary`（「WorkBuddy 国内版（CodeBuddy 套餐）与国际版。」）此前没有在已安装列表展示。
4. **同样问题不止 WorkBuddy：** Qoder 插件 `opencode-qoder-auth` 的 provider `qoder` 插件 name 是 `Qoder`、`qoder-cn` 是 `Qoder CN`，官方表分别显示为「Qoder 国际版 (qoder.com)」「Qoder 中国版 (qoder.cn)」；`trae-cn`/`trae-global` 等也属于官方内置订阅。

## 目标

- ~~用通用规则把 magpie 官方内置订阅的本地化显示名用于插件列表/详情/登录引导/市场卡片~~（**已按用户要求移除**：不再做任何内置订阅名映射，统一为「插件 `config.provider[id].name` → 回退 `id`」）。
- 插件原始 `name` 与 provider id 语义保持不变（`name` 仍写 `snapshot` 与插件 hooks 的 `config.provider[id]` 一致；仅新增 `displayName` 展示字段）。
- 已安装插件卡片补充展示市场条目的简介（summary）与来源标签；市场卡片把 `provider: workbuddy, workbuddy-ai` 改为可读的展示名列表；详情/登录/导入确认等所有面向用户的 provider 名称统一走 `displayName`。
- 明确不把「合作伙伴」混入插件/provider 展示：官方 Partners 是赞助商分区，WorkBuddy 不在其中，也不存在插件字段。

## 方案

### 字段来源与展示规则

- 新增 `lib/magpie/display-name.js`：`OFFICIAL_SUBSCRIPTION_NAMES` 收录 magpie 官方 `SUBS` 表全部内置订阅（`claude`、`codex`、`chatgpt-api`、`cursor`、`grok`、`copilot`、`zcode`、`workbuddy`、`workbuddy-ai`、`commandcode-plan`、`qoder`、`qoder-cn`、`devin`、`zed`、`factory`、`mimo-app`、`kiro`、`gemini`、`antigravity`），`en` 为官方英文名、`zh` 为官方中文名（i18n 有译文时用译文，否则同英文）。
- `providerDisplayName(id, fallback)`：按 `id`（忽略大小写/空白）命中官方表 → 返回 `zh`；否则返回插件 `config.provider[id].name`（fallback）；再否则返回 `id`。`providerDisplayNames(ids)` 供市场条目批量映射。
- 数据链路：
  - `loader-host.js`：`buildProviders()` 为每个 provider 计算 `displayName`，`providers` 响应透传 `displayName`（`name` 不变）。
  - `service.js`：`rebuild()` 的 `meta.displayName` 写入 snapshot；DSH 路由 `name` 改用 `meta.displayName`（多账号仍追加 ` · 账号label`）；`sessionAccount().providerName`、`detail().providers[]`、账号导入预览 `providers[]`、`market()` 条目均带 `displayName`/`providerNames`；旧缓存没有 `providerNames` 时用 `providerDisplayNames(item.providers)` 即时补齐。
  - `market.js`：registry 条目的 `normalize()` 生成 `providerNames`（github/tagged 条目为空数组），`service.market()` 兜底补齐。
  - `MagpieView.tsx`：新增 `providerLabel(p)`（`displayName || name || id`），已安装插件卡片 provider 行、市场卡片 provider 行、登录引导（选择账号类型/登录方式/登录弹窗）、provider 详情标题、插件详情里的「提供的 provider」、导入确认、账号选择弹窗全部改用它；已安装插件卡片头部补充来源标签与市场 summary（最多 2 行）；市场搜索也匹配 `providerNames`。
- 构建：本 worktree 无 `node_modules`，用 junction 指向主 worktree 的 `node_modules`。esbuild 会把模块路径解析成 `../dsh-cuckoo/node_modules/...` 并（沙箱下）直接写 `client/client.js` 被拒绝；临时脚本 `tmp/build-client.mjs` 以 `write:false` 取产物、把模块注释/键里的 `../dsh-cuckoo/node_modules/` 归一化回 `node_modules/`，再由 Node 写盘（`tmp/` 已 gitignore，不入库）。`npm run build:client` 的等价产物见 `client/client.js`（diff 仅本次源码改动）。

### 被否方案

- **只在 `MagpieView.tsx` 写 `if (p.id === 'workbuddy-ai')`**：只修一个插件，违背「所有插件通用」要求，且其他内置订阅（Qoder/Trae 等）仍显示插件英文短名；否。
- **直接改插件 `config.provider[id].name` / 覆盖 `name` 字段**：会改变 `providerInfoOf` 传给插件 `provider.models`/`auth.loader` 的 `name`，并影响插件 hooks 对 provider 名的判断；也改变 DSH 路由对上游的语义，风险大于收益；否（保留 `name`，新增 `displayName`）。
- **从官方 `app.js`/`i18n.js` 运行时抓取**：官方前端资源体积大且随版本变动、离线不可用；内置订阅表是稳定的小集合，按官方当前值静态收录并注明来源更可靠；否。
- **把「合作伙伴」作为标签加到插件/provider 上**：WorkBuddy 不在官方 Partners 赞助商列表，插件/registry 也没有该字段；硬造标签会误导用户；否。
- **改 registry 的 `name`（`WorkBuddy` → 「WorkBuddy 国际版」）**：一个插件同时含国内版与国际版两个 provider，插件名不应被某一个 provider 的名字覆盖；否（插件名保留 `WorkBuddy`，provider 行显示官方本地化名，summary 展示「国内版与国际版」说明）。

## 验收标准

- [x] 调查结论：确认「WorkBuddy 国际版 (WorkBuddy AI)」来自 magpie 官方 `SUBS` + `i18n.js` 内置订阅表（非插件字段/非 registry 字段/非合作伙伴）；「合作伙伴」来自 usemagpie.ai/api/partners 赞助商分区且不含 WorkBuddy。
- [x] 新增 `lib/magpie/display-name.js`，覆盖官方全部内置订阅中文名；`providerDisplayName` 通用回退插件 `name` / `id`，无单插件特化。（**后续已移除**：见 261229-n4m7wq，`OFFICIAL_SUBSCRIPTION_NAMES` 已删除，仅保留 name → id 回退。）
- [x] loader `providers`、`service` snapshot/路由/详情/导入预览/sessionAccount、market `providerNames`、前端已安装列表/市场卡片/登录引导/详情/导入确认全部改用 `displayName`；插件原始 `name` 不变。
- [x] 实跑真实已安装插件（只读）：~~`workbuddy-ai` → `WorkBuddy 国际版 (WorkBuddy AI)`，`workbuddy` → `WorkBuddy (CodeBuddy)`，`qoder` → `Qoder 国际版 (qoder.com)`，`qoder-cn` → `Qoder 中国版 (qoder.cn)`~~；**后续按用户要求改为**：`workbuddy-ai` → `WorkBuddy AI`，`workbuddy` → `WorkBuddy`，`qoder` → `Qoder`，`qoder-cn` → `Qoder CN`（插件 `name` 原值），第三方 `acme` 保持插件 `Acme AI`。
- [x] 新增 `scripts/test-magpie-display-name.mjs`（纯逻辑）与 `scripts/test-magpie-display-name-loader.mjs`（真实 loader 子进程 + 合成插件）；`node --test scripts/test-magpie-*.mjs` 32/32 通过。
- [x] `node --check` 通过；`client/client.js` 已重建，diff 仅本次源码改动；未改主 worktree / `~/.dsh` 数据 / 其他模块。
- [ ] 在实时 DSH 桌面窗口人工确认：已安装插件列表 WorkBuddy 卡片显示「WorkBuddy 国际版 (WorkBuddy AI)」+ 简介、市场卡片 provider 行显示中文名、登录引导/详情标题正确（需重启/热加载到运行中 profile 才能看到；本次按要求不动主 worktree 与运行中 DSH，留给 lead 合并后验收）。

## 复核（2026-12-29，分支 fix/261229-d5pl4y-display-name-audit）

### magpie 官方如何决定名称（逐项核对当前 magpie 源码，HEAD `baf6f86`）

1. **数据源与 key 类型**：`internal/gui/assets/app.js` 的 `SUBS` 表 19 条，`agent` 字段是「订阅 / agent id」（与 provider id 一致：`workbuddy-ai`、`workbuddy`、`qoder`、`qoder-cn`、`codex`、`claude`、`chatgpt-api`、`cursor`、`grok`、`copilot`、`zcode`、`commandcode-plan`、`devin`、`zed`、`factory`、`mimo-app`、`kiro`、`gemini`、`antigravity`）。`subNames(ids)` 用 `SUBS.find(x => x.agent === id)?.name || providers.plugins.find(x => x.id === id)?.name || id`——先查官方表，再查插件 provider 的 name，最后回退 id。我们的 `OFFICIAL_SUBSCRIPTION_NAMES → 插件 config name → id` 回退顺序与它一致。
2. **语言是动态的**：`SUBS` 里 16 条 `name` 是静态字符串；`workbuddy-ai`、`qoder`、`qoder-cn` 三条用 `get name() { return t("...") }`，经 `i18n.js` 的 `I18N[locale]` 按当前界面语言取译文（`zh`: WorkBuddy 国际版 (WorkBuddy AI) / Qoder 国际版 (qoder.com) / Qoder 中国版 (qoder.cn)；`en` 即英文原名；另有 `zh-TW`/`ja`/`de`/`ko`）。i18n 的 zh 段里这 19 个英文名只有上述 3 条有译文，其余 `t()` 原样返回英文（如 `codex` 在 SUBS 里就是 `name: "ChatGPT"`，不是 `Codex`；`zcode` 是 `ZCode (GLM Coding Plan)`）。
3. **19 条逐项比对结果**：与 magpie 当前源码 `app.js` 的 `SUBS` + `i18n.js` 的 `zh` 段**逐字一致**（含大小写、括号、空格）；无遗漏、无多余、无翻译错误。脚本比对结论：19/19 OK，`extra keys: []`。
4. **使用位置**：Add 面板订阅磁贴（`subTile` 用 `shortName(x.name)` 去掉末尾括号）、登录引导/登录弹窗标题与提示（`sub.name` 全文）、Provider 行/卡片名（`p.name` 来自后端 provider 信息，对插件 provider 是 `plugin.Provider.Name` = 插件 config 给的 name，不是 SUBS 名）、Provider 编辑页路径面包屑（`p.name`）。也就是说：**magpie 的 Provider 列表/路由名用插件/配置的 name；SUBS 本地化名用于订阅选择与登录引导**。
5. **是否所有条目都对应真实插件 provider id**：registry 缓存里实际出现的 SUBS id 有 `workbuddy`、`workbuddy-ai`、`qoder`、`qoder-cn`、`zcode`、`zed`、`devin`、`factory`、`grok`、`cursor`、`kiro`、`mimo-app`、`commandcode-plan`；`claude`/`codex`/`chatgpt-api`/`copilot`/`gemini`/`antigravity` 是 magpie 内置订阅 id（官方表本身也是订阅/agent id 表，插件化后仍沿用同 id；如 copilot 插件 provider id 是 `github-copilot`，不命中表，按插件 name `GitHub Copilot` 显示——正确，不应强行改名）。
6. **结论：现有映射方式基本正确**。19 条官方表 + 插件 name 回退是 magpie 官方自己的做法（`subNames` 同序），属于「官方目录静态数据」，对所有匹配项一视同仁、未命中回退，不是单插件特判。复核后修正/补充如下：
   - `providerDisplayName(id, fallback, locale)` / `providerDisplayNames(ids, locale)` 增加 `locale` 参数与 `normalizeLocale()`：与 magpie 的 `t()` 一致，英文界面取 `en`、中文界面取 `zh`；**缺省仍为 `zh`**，因为 dsh-cuckoo 管理页与状态栏胶囊全部是中文文案（且 DSH 未向插件面板暴露当前界面语言），保留参数供调用方/测试显式指定；
   - 注释明确：官方 `shortName()` 只用于 Add 磁贴等窄空间，dsh-cuckoo 的插件卡片/详情/登录引导/胶囊统一展示完整名（用户要的正是带括号的「WorkBuddy 国际版 (WorkBuddy AI)」）；
   - `scripts/test-magpie-display-name.mjs` 补 locale 用例（en/zh/zh-CN、缺省、非内置不翻译）。
   - 路由/provider id 语义保持原样：`snapshot.providers[p.id].name` 仍是插件 name，`snapshot.routes[...].providerId` 仍是原 id，`displayName` 只用于展示与 DSH 路由的展示名（`route.name`），未改任何 provider id / 模型 id / 路由 id。

### 链路一致性复核

- `loader-host.js`：`providers` 返回 `{ id, name, displayName }`，`name` 保持插件 config 值不变；
- `service.rebuild()`：`meta.name` 不变，新增 `meta.displayName`；DSH 路由 `name` = `displayName`（多账号追加 ` · 账号label` / 轮询后缀），`routeId`/`providerId` 仍是原 id；`sessionAccount().providerName`、`detail().providers[]`、导入预览 `providers[]`、`exportableAccounts()`、`exportMagpieAccounts()` 均带 `displayName`；
- `market.js` / `service.market()`：`providerNames` 由同一张表生成，旧缓存即时补齐；
- `account-export.js`：导出文件的 `providerName` 用 `displayName`，导入校验回退 `providerDisplayName`；
- `MagpieView.tsx`：`providerLabel(p) = displayName || name || id`，已安装列表/市场/登录引导/详情/导入确认/导出勾选/账号选择统一使用；`displayNameOf(pkg)` 优先市场条目的插件名（插件名不是 provider 名，合理）。
- 未发现 `name` 与 `displayName` 混用导致 DSH 路由/provider id 被改名的问题。

发布：0.0.20
