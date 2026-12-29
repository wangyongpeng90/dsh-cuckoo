---
id: 261229-d5pl4y
type: docs
title: 全仓兼容性与「为某个插件硬写」审计（display-name 复核 + Magpie 插件兼容性）
status: done
branch: fix/261229-d5pl4y-display-name-audit
created: 2026-12-29
updated: 2026-12-30
---

## 背景

用户要求两件事：

1. 再次确认之前与现在的 provider 展示名映射方式是否正确，核对 magpie 官方如何处理；
2. 说明 dsh-cuckoo 是否兼容 Magpie 插件、还有没有「为了某个插件硬写」的情况，做一次全仓审计。

工作分支 `fix/261229-d5pl4y-display-name-audit`，基线 `d40b69a`（后续合并 dev 至 `09afb88`）。

## 目标

- 核对 magpie 官方 `SUBS` / `i18n.js` 名称来源，验证 `lib/magpie/display-name.js` 的 19 条映射、语言、回退顺序、使用位置是否正确并修正偏差；
- 审计 `lib/`、`src/client/`、`scripts/` 中所有对具体插件 / provider / 模型 / 窗口名 / 错误文案的特判与假设，按「已修复 / 可接受 / 暂保留」分类；
- 对可泛化的真实兼容性缺口做通用修复并补测试；更新需求档案与 INDEX。

## 方案

### 任务 1：provider 展示名复核结论（详见 `docs/requirements/261229-w76ibp-provider-display-name.md` 的「复核」节）

- **magpie 怎么处理**：`internal/gui/assets/app.js` 的 `SUBS` 表 19 条（`agent` 即内置订阅/provider id），16 条静态英文名 + 3 条（`workbuddy-ai`/`qoder`/`qoder-cn`）经 `get name() { return t("...") }` 走 `i18n.js` 的 `I18N[locale]` 动态本地化（zh 译文只有这 3 条，其余 `t()` 返回英文；`codex` 的官方英文名就是 `ChatGPT`，`zcode` 是 `ZCode (GLM Coding Plan)`）。名称回退顺序 `subNames()`：`SUBS` 官方表 → 插件 provider 的 `name` → `id`。`SUBS` 名用于 Add 面板订阅磁贴（`shortName()` 去末尾括号）与登录引导/弹窗；Provider 列表/编辑页/路由用插件 config 的 `p.name`。
- **我们是否正确**：`OFFICIAL_SUBSCRIPTION_NAMES` 19 条与 magpie 当前源码逐字一致（脚本比对 19/19 OK、无多余/遗漏）；回退顺序与 `subNames()` 一致；`name`/`displayName` 未混用，DSH 路由 id / provider id / 模型 id 均未改名。~~属于「官方目录静态数据」~~ **后续（2026-12-29）用户明确要求移除硬映射（「不需要这些映射了 这并不好」），见 `261229-n4m7wq-remove-display-name.md`**：`OFFICIAL_SUBSCRIPTION_NAMES` 与 locale 翻译已删除，`displayName` 直接取插件 `config.provider[id].name`，没有 `name` 时回退 `id`；不再保留任何内置 provider id → 展示名静态表。
- **改了什么**：`providerDisplayName(id, fallback, locale)` / `providerDisplayNames(ids, locale)` 增加 `locale` 参数与 `normalizeLocale()`（`en` 取官方英文名，其余含缺省取 `zh`——dsh-cuckoo 管理页/胶囊全是中文文案且 DSH 未向插件面板暴露界面语言，故缺省中文，保留参数供调用方/测试显式指定）；注释说明官方 `shortName()` 只用于窄磁贴、dsh-cuckoo 统一展示完整名；测试补 locale 用例。

### 任务 2：全仓兼容性与硬编码审计

审计范围：`lib/magpie/*.js`（含新增 `account-export.js`）、`lib/capy/turn.js`、`lib/provider.js`、`lib/models.js`、`lib/routes.js`、`src/client/MagpieView.tsx`、`MagpieAccountBadge.tsx`、`magpieUsage.ts`、`scripts/test-magpie-*.mjs`，并与 magpie 官方 `internal/plugin/host.js`、`internal/provider/plugins.go`、`internal/gateway/*.go` 对照。

#### 一、已修复（真实只对某插件生效 / 通用兼容性缺口，已泛化并加测试）

| 位置 | 问题 | 修复 |
| --- | --- | --- |
| `lib/magpie/loader-host.js` + `lib/magpie/generate.js` + `lib/magpie/service.js` | **模型级 `api.url` 未传给插件 fetch**：`generate.js` 固定传 `url: ""`，`loader-host.js` 回退 `p.api`。WorkBuddy 插件 loader 故意返回空 `baseURL`，由模型 `api.url` 决定端点（Claude 模型 `/v1` + `@ai-sdk/anthropic`，其余 `/v2` + chat）；丢 `model.url` 会把 Claude 模型打到 `/v2/messages`。这是通用「模型级 URL」字段缺口，不是只给 WorkBuddy 打补丁。 | `generate.js` / `service.testModelOnce` 传 `modelUrl: model.url \|\| ""`；`loader-host.js` 的 `fetchOne` 用 `params.modelUrl`，并按 magpie `pluginRequestBase` 规则：loader 给了 baseURL、模型 `api.url` 以 `/v1` 结尾且走 anthropic 时补 `/v1`。 |
| `lib/magpie/loader-host.js` | **插件 `auth.same(a, b)` 未对接**：magpie 约定插件可判定「两个登录是同一账号」（WorkBuddy/Trae 都实现了 `same`，用于同人改名/个人版与团队版去重）；我们只按 `accountId/uid/email/user/login` 通用字段判等，导致同 uid 不同租户（企业版）被误合并或同账号被重复添加。 | `sameAccount(provider, a, b)` 优先调用插件 `auth.same`（返回 `true`/`false` 才采纳，`undefined`/抛错回退通用字段规则）；`storeSignIn` 传入 provider。 |
| `lib/magpie/loader-host.js` | **`normalizeConfigModels` 丢掉 `free`/`rate`/`rateWas`**：插件 config 模型自带免费/倍率字段（WorkBuddy/Qoder/Raccoon 等 configModels 都有），以前被丢弃，管理页免费/倍率徽标只能等实时 `provider.models` 列表。 | 保留 `free`/`rate`/`rateWas`，倍率用 `rateOf()` 同时接受数值与 `"x0.03"`/`"×0.03"` 字符串（对齐 magpie `rateOf`）；`normalizeModel` 的 `rate`/`rateWas` 也改用 `rateOf`。 |
| `lib/magpie/loader-host.js` | **`provider.models` 顶层 `reasoning`/`attachment`/`modalities` 未并入 `capabilities`**：有的插件（agy-tui、Trae 等）把能力字段放顶层，magpie `host.js` 的 `hooked()` 会并入；我们只认 `capabilities`，导致这些模型被当纯文本/无推理。 | `normalizeModel` 按 magpie `hooked()` 规则把顶层字段补进 `capabilities`。 |
| `lib/magpie/loader-host.js` + `src/client/MagpieView.tsx` | **`auth.methods[].labels`（magpie 约定的本地化登录方式标签）未透传**：中文界面只能靠英文句式翻译，带 `labels.zh` 的插件仍显示英文。 | `sanitizeMethods` 透传 `labels` 对象；`methodLabel()` 优先取 `labels.zh` / `labels['zh-CN']`，否则回退原英文句式翻译。 |
| `lib/magpie/protocol.js` | `protocolForNpm` 未识别 `@ai-sdk/azure`（magpie `pluginProtocol` 把它归 Responses）；`@ai-sdk/google` 走 Code Assist 内层协议我们暂未实现（见「暂保留」）。 | 补 `@ai-sdk/azure` → `responses`，注释对齐 magpie 分派表。 |
| `lib/magpie/generate.js` | `CONTEXT_OVERFLOW` 只覆盖少数英文句式；`BROKE_WORDS` 缺 `astron points exhausted`（magpie `PointsSpent`）。 | `CONTEXT_OVERFLOW` 对齐 magpie `tooLongRe` 的多厂商中英文措辞集合；`BROKE_WORDS` 补 `astron points exhausted`。 |

注：`scripts/test-magpie-loader-compat.mjs`（新增）用合成插件覆盖上述 loader 行为（config 模型 free/rate、顶层 capabilities、模型级 URL + `/v1` 规则、`chat.headers` sessionID、`auth.same` 三种返回值、method labels 透传），不访问网络。

#### 二、可接受（不是单插件特判：官方目录/协议约定/通用措辞/只是注释举例）

- ~~`lib/magpie/display-name.js` 的 19 条 `OFFICIAL_SUBSCRIPTION_NAMES`~~：**已按用户要求移除**（见 `261229-n4m7wq-remove-display-name.md`）。该文件现在只保留通用「插件 `name` → 回退 `id`」函数，不含任何内置 provider id → 展示名静态表或 locale 翻译；`displayName` 字段契约保留，值等于插件 `name`（无 `name` 为 `id`）。
- `lib/magpie/ledger.js`：已泛化（无 `ZERO_PROVIDER`/`ZERO_MODEL`）；换日从账本收集出现过的 `(provider, providerAccount, model)` 组合，按 auth 中同 provider 账号补 0 行；仅注释以 WorkBuddy 的 `deepseek-v4.1-flash tokens (est.)` 为例。
- `lib/magpie/generate.js`：`REST_MS`、`exhaustedError`、rotate/drain/quota/order 选号、每账号 6 次预算均只依赖账号列表与插件返回的 windows，不认插件名；`BROKE_WORDS`/`CONTEXT_OVERFLOW` 为多语言通用措辞集合。
- `lib/magpie/protocol.js`：按 npm 包名分 anthropic/chat/responses（magpie 同样按 npm 分派），不针对某个插件。
- `lib/magpie/badge-quota.js`：已泛化选主窗口（aside/credits 不参与限额，阻塞窗口余额型优先、已用比例最高优先，无 windows 时 balance/plan 兜底）；`shortWindowName` 按通用规则缩写（`* tokens (est.)`、`* credit(s)`），不认插件名。
- `src/client/magpieUsage.ts` 的 `WINDOW_NAME_ZH`：magpie i18n「plugins' usage windows」翻译表（与 magpie `i18n.js` 的 zh 段一致），未知窗口名原样显示；`zhBalance`/`planLabel` 为通用英文单位/套餐翻译。
- `lib/magpie/account-import.js` 的 `sameImportedAccount`：`enterpriseId` 多租户去重对任意带该字段的凭据通用（注释以 WorkBuddy 个人版/团队版为例）。
- `lib/magpie/account-export.js`：通用导出/导入格式，按 provider id/displayName 处理，不认具体插件；`providerName` 用 displayName（官方表/插件 name/id 回退）。
- `lib/magpie/usage.js`：只做字段归一化，保留 `kind`/`startsAt`/`actions`/`resets`，未知字段不报错。
- `lib/magpie/market.js` 的 `PNG_ICONS`：与 magpie `app.js` 的 `pngIcons` 集合逐项一致（官方图标仓库里 PNG 图标名单，决定 `.png`/`.svg` 后缀），是官方资源目录而非插件特判；`MAGPIE_ICONS` 等 URL 为官方源常量。
- `lib/magpie/dist.js` / `install.js`：只按 `@magpie-community/` 作用域回退 dist 分支，任何社区包一视同仁；非社区包不回退。
- `lib/magpie/retry.js` / `stream-retry.js` / `fetch-error.js`：只匹配自身加载器生命周期文案与结构化 fetch 事实（causeCode/status/hasHead），不认插件名/上游错误文案。
- `lib/magpie/loader-host.js` 的 `sdkHeaders`：按 npm 包名给 `x-api-key`/`x-goog-api-key`/Bearer，与 magpie `host.js` 的 `sdkHeaders` 一致；`entries()`/`servers()`/`loadPlugins` 按 OpenCode 1.x 约定（main/exports/index，导出函数或 `{server}`）加载，与 magpie `servers()` 一致。
- `lib/magpie/service.js`：`normalizeModels`（variants→efforts、`api.id`/`api.npm`/`api.url`、capabilities.input.image）、`accountsOf`、`rebuild`、`snapshot`、`quota` 刷新、`sessionAccount`、`market` 均按 provider/数据形状处理；`accountDisplayLabels` 注释举 WorkBuddy 重名为例，代码对任意 provider 重名账号加 ` (2)` 后缀。
- `lib/capy/turn.js`：`mapUsage` 按通用字段候选表取正数优先，注释以 WorkBuddy 原始 usage 字段为例。
- `lib/provider.js` / `lib/models.js` / `lib/routes.js`：对 `cuckoo-magpie-*` 路由的处理是 DSH 适配器自身协议（provider 前缀、`route.name` 展示名、重试策略只对 Magpie 路由）；`lib/models.js` 的 `deepseek/deepseek-v4.1-flash-ads` 等是 capy 自己的积分模型目录，与 Magpie 插件兼容性无关。
- `src/client/MagpieView.tsx` 的 `MODEL_MAKERS` / `modelBadges` / `restReason` / `zhText` / `methodLabel`：按模型 id 前缀分组、按字段/通用句式翻译，不认插件名。

#### 三、仍属硬编码 / 暂保留及原因

> 更新（2026-12-29）：以下大部分「暂保留」项已由 `docs/requirements/261229-h00k5x-magpie-hooks-compat.md`（分支 `feat/261229-h00k5x-magpie-hooks-compat`）实现或给出结论，本节保留原始审计记录，状态见每条前的标注。

- **【已实现，见 261229-h00k5x】`loader-host.js` 只实现反代需要的 hook 子集**：已支持 `config`、`auth.methods/loader/usage/checkin/options/same`、`provider.models`、`chat.headers`、`chat.params`；尚未实现 `auth.action`（用量卡按钮，`normalizeUsage` 已保留 `actions` 但 UI 未渲染/执行）、`auth.calls`、`auth.import`、`auth.keysUrl`、后台主动续期（`keepSignedIn`，目前靠请求时插件自行续期）、`provider.localModels/decide/searches/deferredTools/also`、`@ai-sdk/google` 的 Code Assist 协议（`protocolForNpm` 目前归 chat，Gemini 直连模型需插件自身按 OpenAI 兼容格式暴露）。使用这些能力的插件在 dsh-cuckoo 中会少对应功能。→ 261229-h00k5x 已实现 `auth.action`（全链路）、`auth.calls`（后端）、`auth.import`（全链路）、`auth.refresh/refreshLead/keepAlive` 后台续期与 `client.auth.lock`、`provider.decide/searches/deferredTools/passthrough/website` 与模型级高级字段透传；`@ai-sdk/google` Code Assist 协议明确暂不做（原因见该档案）；`auth.keysUrl` 经核对不是插件 `auth` 约定（是 magpie 内置/自定义 provider 配置字段），`provider.localModels` 在 magpie 源码中不存在。
- **【保持现状】`chat.params` 仅在请求体为 JSON 时生效**；非 JSON 请求体原样发出（与插件约定一致，暂保留；magpie 的 `chat.params` 同样只处理 JSON body）。
- **【已实现，见 261229-h00k5x】`auth.options` 已通用渲染**（`MagpieView` 用 `labels.zh`/`descriptions.zh` 回退英文），但 `optionDefsOf` 未透传 `confirms`/`filtersModels`/`placement`（不影响开关本身，暂保留）。→ 已透传 `confirm/confirms/filtersModels/placement`，UI 支持确认弹窗、按 `placement` 分组与 `filtersModels` 提示。
- **【已实现，见 261229-h00k5x】`auth.checkin` 返回值**：只取 outcome/credit/streak/message/until/signIn；`action_required` 文案与 `checkinActionRequired` 特性探测暂未实现（`magpie.checkinActionRequired: false`），不会误报，但这类签到结果会被归为 `failed` 重试。→ 已保留 `action_required`、声明 `checkinActionRequired: true`、未知 outcome 归 `failed` 带原因、自动签到当天不重试 `action_required`。
- **`market.js` 的 `TAGGED_CATALOG_URLS` / `MIRROR` / `REGISTRY_URL`**：官方与镜像地址常量，不是插件特判。
- **第三方 tagged 插件与 npm 第三方包不做自动映射**：按 `docs/requirements/261229-bpunyo-magpie-install-404.md` 结论，不做按名字/关键词映射到其它包（会装错插件）；若社区包在 npm 与 dist 都不存在，市场详情显示不可安装。
- **未在实时 DSH 桌面窗口人工验收**：本次按要求不动主 worktree / 运行中 DSH / `~/.dsh` 数据；合并后需 lead 重启/热加载到运行中 profile 验收。

#### 对上一轮审计（`261229-bpunyo-magpie-install-404.md`）清单的核对

上一轮已列并已修的项（ledger、badge-quota、usage、sdkHeaders、install/market/store dist 回退）核对属实；本轮补充发现并修复了上一轮遗漏的 loader 兼容点：模型级 `api.url`、`auth.same`、config 模型 `free/rate`、顶层 capabilities、`auth.methods[].labels`、`protocolForNpm` 的 azure、`CONTEXT_OVERFLOW`/`BROKE_WORDS` 多语言措辞。其余「暂保留」项与上一轮一致。

## 验收标准

- [x] 任务 1：核对 magpie `SUBS`/`i18n.js`（19 条逐字一致）、语言动态规则、`subNames` 回退顺序、使用位置，并写入 `261229-w76ibp-provider-display-name.md` 复核节。
- [x] ~~`providerDisplayName`/`providerDisplayNames` 支持 locale（缺省 zh，en 取官方英文名）；`scripts/test-magpie-display-name.mjs` 补 en/zh/zh-CN/缺省/非内置用例。~~ **后续已按用户要求移除硬映射与 locale**：`display-name.js` 仅保留 `providerDisplayName(id, fallback)` / `providerDisplayNames(ids)` 的 name → id 回退；测试改为断言内置 id 也只返回插件 name 或 id。
- [x] 任务 2：全仓审计清单（已修复 / 可接受 / 暂保留）写入本档案；`loader-host.js` 补齐模型级 URL、`auth.same`、config 模型 free/rate、顶层 capabilities、method labels；`protocol.js` 补 azure；`generate.js` 对齐 `CONTEXT_OVERFLOW`/`BROKE_WORDS`；`service.js` 传 `modelUrl`。
- [x] 新增 `scripts/test-magpie-loader-compat.mjs`（合成插件 + 本地 fixture fetch，不访问网络）。
- [x] `node --check` 改动文件通过；`node --test scripts/test-magpie-*.mjs` 全部通过（合并 dev 后 108 个，0 失败）。
- [x] `src/client/MagpieView.tsx` 改动后 `npm run build:client` 重建并提交 `client/client.js`。
- [x] 合并最新 dev（`09afb88`）无冲突；未 push、未合并 dev、未改主 worktree / `~/.dsh` 数据。
- [ ] 合并后由 lead 在运行中 DSH 验收：插件列表/详情/登录引导展示名、登录方式中文标签、模型级端点请求正常。

发布：0.0.20
