---
id: 261229-bpunyo
type: fix
title: Magpie 社区插件安装 404（npm 未发布首个版本）改用 dist 分支回退，并泛化 WorkBuddy 特判
status: done
branch: fix/261229-bpunyo-magpie-install-404
created: 2026-12-29
updated: 2026-12-30
---

## 背景

用户安装 Magpie 社区插件「商汤小浣熊」时失败，报错：

```
[ERR_PNPM_FETCH_404] GET https://registry.npmmirror.com/@magpie-community%2Fopencode-raccoon-auth: Not Found - 404
This error happened while installing a direct dependency of C:\Users\61519\.dsh\cuckoo\magpie\plugins
@magpie-community/opencode-raccoon-auth is not in the npm registry, or you have no permission to fetch it.
```

用户同时提出：「我要的是 所有功能 要兼容所有 magpie 插件，任何功能 都不能只针对 某一个 插件 进行优化」。本轮既要查清 404 根因、修复安装链路，也要全仓审计并泛化只对 WorkBuddy 生效的代码。

### 404 根因证据（2026-12-29 实测）

1. **市场目录条目本身没有错**：`https://raw.githubusercontent.com/magpie-community/plugins/main/registry.json` 里「商汤小浣熊」条目为 `{ package: "@magpie-community/opencode-raccoon-auth", name: "商汤小浣熊", providers: ["raccoon"], community: true, summary: {zh,en} }`。registry 共 163 条、66 个 provider 条目，**所有条目都没有 version 字段**；magpie 的 `Listing` 结构（`internal/plugin/market.go`）也只有 package/name/icon/providers/community/replaces/kind/summary，版本与可安装信息由 npm / dist 分支另行提供。我们 `market.js` 的 `normalize()` 固定 `version: ""`、`installSpec: package` 与之一致。
2. **npm 官方源与 npmmirror 都没有这个包**：`https://registry.npmjs.org/@magpie-community%2Fopencode-raccoon-auth` 与 `https://registry.npmmirror.com/@magpie-community%2Fopencode-raccoon-auth` 均返回 404；同批 `opencode-elevenlabs-auth`、`opencode-v0-auth`、`opencode-gumloop-auth` 也是 404；而 `opencode-qoder-auth@0.2.114`、`opencode-trae-auth@0.2.102`、`opencode-workbuddy-auth@0.2.92` 在 npm 上有（200）。所以**不是网络/镜像问题**。
3. **包确实存在，只是只在社区仓库 dist 分支**：`magpie-community/plugins` 主仓库 `packages/raccoon/package.json` 存在（`name: @magpie-community/opencode-raccoon-auth`、`version: 0.1.46`、`main: ./opencode.mjs`、`exports["."]: ./opencode2.mjs`），仓库 `packages/` 共 165 个包。dist 分支 `index.json` 有 `@magpie-community/opencode-raccoon-auth`：`latest: "0.1.46"`、44 个版本、`file: tgz/magpie-community-opencode-raccoon-auth-0.1.46.tgz`、`integrity: sha512-Wai+JSj0333hk7QNAAVGLwnIFFyZJ2rsMzqXJ0aVz12pmKtacJja6oaeBdAYX4HXb/xeUDNDLUotnpeeMUFRHQ==`；raw.githubusercontent 与 jsDelivr 的 tgz 均可 200 下载（约 60KB）。
4. **为什么 npm 上没有**：`magpie-community/plugins/.github/workflows/publish.yml` 的 dist job 每次合并都把每个包所有版本打包到 dist 分支；npm job 用 OIDC trusted publishing，但**包的第一个版本不能用 trusted publishing 创建**，需要仓库配 `NPM_TOKEN` 或 owner 手动发布，在那之前 magpie 先从 dist 分支安装。`internal/plugin/dist.go` 顶部注释写明：「npm can't take a new package's first version without an owner's 2FA … magpie asks npm first, as before, and turns here only for what npm doesn't give … A tarball is installed only when its sha512 is the one index.json names.」
5. **magpie 官方的处理路径**：`store.go` `installOnce()`（约 L1555）：`bun add` 失败且 `distWanted(spec)` 为 `@magpie-community/*` 时调用 `f.addDist(ctx, bun, name, version)` → `dist.go` `installDist()`（L325）→ `fetchDist()` 下载 `distBase + "/" + v.File` 并按 index 的 sha512 校验 → 写到 `<pluginsDir>/dist/<file>` → `bun add ./dist/<file>`。`market.go` `npmAskOf()`（L780）更新检查同时问 npm 与 `distInfo()`，npm 404 时用 dist 的 latest。用户用 magpie 客户端安装成功后的落盘证据：`~/.config/magpie/plugins/package.json` 中该包为 `"./dist/magpie-community-opencode-raccoon-auth-0.1.46.tgz"`，`~/.config/magpie/plugin-loaded.json` 列出该包 provides `raccoon`。
6. **我们的问题**：`lib/magpie/install.js` 只执行 `pnpm add <spec>` 查 npm/npmmirror，**没有 magpie 的 dist 分支回退**，所以任何「registry 有、npm 首个版本还没发布」的社区包必然 404；同时 `looksLikeNetworkFailure` 把 `ERR_PNPM_FETCH` 整段算网络错误，404 也会再拿 npmmirror 重试一次，最终只把 npmmirror 的 404 抛给用户，看起来像镜像/网络问题。
7. **与 tagged 目录里其他小浣熊插件的关系**：tagged 目录里有 `magpie-raccoon`（github:5115qwq/magpie-raccoon，0.1.5）、`magpie-raccoon-plus`、`kupa-raccoon-plugin`、`opencode-cn-ai-auth`、`xiaohuanxiong-bridge`，npm 上有第三方 `magpie-raccoon-auth@0.11.1`；它们是**第三方插件**（不同 package、不同 provider 实现），不是 registry 里的社区包。registry 的 `@magpie-community/opencode-raccoon-auth` 本身可从 dist 分支安装，所以正确做法是补齐 dist 回退，**不做按名字/关键词映射到第三方包**（会装错插件、provider id 与登录态都不一致）。
8. **本地复现**：用 DSH 自带 pnpm 11.28.5 在隔离目录执行 `pnpm add --save-exact @magpie-community/opencode-raccoon-auth`，输出与用户报错一致（`ERR_PNPM_FETCH_404`，且 package.json 未被写脏，pnpm 失败后不留依赖）。用本地 tgz 执行 `pnpm add ./dist/magpie-community-opencode-raccoon-auth-0.1.46.tgz` 安装成功。

### 兼容性审计结论（全仓 lib/、src/client/、scripts/）

**真实只对 WorkBuddy 生效/只为其优化，已修复：**

| 位置 | 问题 | 修复 |
| --- | --- | --- |
| `lib/magpie/ledger.js` | `ZERO_PROVIDER = "workbuddy-ai"`、`ZERO_MODEL = "deepseek-v4.1-flash"` 写死；`ensureLedgerDay()` 换日时整文件重写成只含 workbuddy-ai 账号的 0 行，**把 qoder/trae 等其他 provider 的历史行全部丢掉**；全新安装（无账本）时还会凭空伪造 workbuddy 行 | 改为从换日前账本收集出现过的 `(provider, providerAccount, model)` 组合，并按同 provider 在 auth 里的所有账号（accountId/user/uid 任一）补 0 行；不硬编码任何 provider/模型；账本为空时不伪造行。WorkBuddy 既有行为（每个账号 × 各模型 0 行、reset: true）保持不变 |
| `src/client/MagpieAccountBadge.tsx`（抽到 `lib/magpie/badge-quota.js`） | `quotaOf()` 写死「名字带 token 的窗口优先」，只对 WorkBuddy 的 `deepseek-v4.1-flash tokens (est.)` 生效；qoder 的 Credits、trae 的 5h/weekly、纯余额插件会挑错窗口；没有 windows 时什么都不显示 | 通用选主窗口：排除 aside/credits → 阻塞窗口里余额型优先、已用比例最高优先 → 全是 aside 时取 aside 里已用最高 → 无 windows 时用 balance/plan 兜底。WorkBuddy 只有 aside 窗口的场景仍显示该窗口 |
| `lib/magpie/usage.js` | 归一化丢掉了 magpie `host.js` `usageOf` 的 `kind`（subscription/plan/balance）、`windows[].startsAt`、`actions`（插件用量卡按钮） | 按 magpie 字段原样保留，未知字段忽略；不按插件名做分支 |
| `lib/magpie/loader-host.js` `sdkHeaders` | 只处理 anthropic 的 `x-api-key` 与默认 Bearer，缺 magpie 的 `@ai-sdk/google` → `x-goog-api-key` | 补齐 Google 分支 |
| `lib/magpie/install.js` / `market.js` / `store.js` / `service.js` | 安装、更新检查、详情只认 npm；`file:dist/...` 依赖会把 spec 字符串当版本号；404 误判为网络错误重试镜像 | 见「方案」 |

**只是注释以 WorkBuddy 为例、代码本身通用，无需改：**

- `lib/magpie/generate.js`：`CONTEXT_OVERFLOW` 正则通用（注释举 WorkBuddy code 11115 为例）；`BROKE_WORDS` 是多语言通用措辞（注释举 WorkBuddy 14018 为例）；`REST_MS`、quota/drain/rotate 选号只依赖账号列表与插件返回的 windows，不认插件名。
- `lib/magpie/service.js` `accountDisplayLabels` 注释举 WorkBuddy 重名为例，代码对任意 provider 的重名账号加 ` (2)` 后缀；`rebuild`/`accountsOf`/`usage`/`routing` 均按 provider 通用处理。
- `lib/magpie/account-import.js` `sameImportedAccount` 的 `enterpriseId` 规则注释举 WorkBuddy 个人版/团队版为例，代码是对任意带 `enterpriseId` 的凭据做多租户去重，不含 provider 名判断。
- `lib/capy/turn.js` `mapUsage` 注释举 WorkBuddy 原始 usage 字段命名为例，代码按通用命名候选表取正数优先。
- `lib/magpie/protocol.js` `protocolForNpm` 按 npm 包名分 anthropic/responses/chat 三协议，通用；`lib/magpie/retry.js` 只匹配加载器生命周期文案，通用。
- `src/client/MagpieView.tsx` `WINDOW_NAME_ZH` 是窗口名中文翻译表，未知名称原样显示（已通用兜底）；表里 WorkBuddy 的估算窗口名只是翻译项，不限制其他插件。

**未修复、列为后续项（当前已安装插件 qoder/trae/workbuddy 未用到，不影响现状）：**

- `loader-host.js` 只实现反代需要的 hook 子集：`config`、`auth.methods/loader/usage/checkin/options`、`provider.models`、`chat.headers`、`chat.params`。尚未实现 `auth.action`（用量卡按钮：`normalizeUsage` 已保留 `actions`，但 UI 未渲染/执行）、`auth.calls`（插件自发请求统计页）、`auth.import`、`auth.keysUrl`、后台主动续期（`keepSignedIn`；目前靠请求时插件自行续期）、`provider.localModels/decide/searches/deferredTools` 等标记。使用这些能力的插件在 dsh-cuckoo 中会少对应功能。
- `chat.params` 只在请求体是 JSON 时生效；非 JSON 请求体原样发出。
- 第三方 tagged 插件与 npm 第三方包不做自动映射（理由见背景第 7 条）；若社区包在 npm 与 dist 都不存在，市场详情显示「当前无法安装」，安装报错同时列出 npm 与 dist 两边原因。
- dist 安装的 tarball 保留在 `plugins/dist/`（不自动清理）；pnpm 的 `minimumReleaseAge` 策略仍由 pnpm 自身配置决定，本轮未改。

## 目标

- 查清并记录 404 根因：npm 未发布社区包首个版本，包在社区仓库 dist 分支；不是网络/镜像问题，也不是 registry 条目错误。
- 安装链路对**所有 `@magpie-community/*` 包**通用：npm 源 404/网络失败时自动从 dist 分支取 tarball、校验 sha512、用 pnpm 本地 tarball 安装；非社区包不回退。
- 安装失败分类准确：404 / 401 / 403 不再当网络错误重试镜像，错误文案明确说明原因与是否回退；只有真正网络错误才切镜像。
- 市场详情、更新检查、已安装列表对 dist-only 包给出真实版本与来源，不把 `file:dist/...` 当版本号；已安装的 qoder/trae/workbuddy 的查询/更新不回归。
- 泛化真实只对 WorkBuddy 生效的逻辑（账本、账号胶囊、usage 归一化、sdkHeaders）。
- 新增单测覆盖以上逻辑，跑通全部 `scripts/test-magpie-*.mjs`；写需求档案与 INDEX。

## 方案

### 1. 新增 `lib/magpie/dist.js`：通用 dist 分支回退（对齐 magpie `dist.go`）

- `parseDistSpec(spec)`：只接管 `@magpie-community/<name>`、`@latest` 或精确版本；范围版本、git/file/path、非社区作用域一律不接管（避免误伤 npm 正常包）。
- `readDistIndex({source})`：官方模式先 raw.githubusercontent 再 jsDelivr；镜像模式 jsDelivr 在前；index ~9MB，内存缓存 10 分钟（按 URL 集合分键）。
- `fetchDistTarball(name, version, {source})`：只接受 index 指向的 `tgz/<file>.tgz`（防路径穿越），下载后**必须**校验 index 的 sha512，不一致直接拒绝安装。
- `installFromDist(spec, {distDir, runPnpm, source})`：tgz 写入 `plugins/dist/`，再 `pnpm add --save-exact ./dist/<file>`（pnpm 记为 `file:dist/...`），返回真实版本与 `installSource: "dist"`。
- 不硬编码任何插件名：所有 `@magpie-community/*` 走同一路径。

### 2. `lib/magpie/install.js`：失败分类 + 回退顺序

- 新增 `classifyInstallFailure(text)` → `not-found`（`ERR_PNPM_FETCH_404` / `ERR_PNPM_NO_MATCHING_VERSION` / `not in the npm registry` 等）/ `rejected`（401/403/400/405+ 等）/ `network`（ETIMEDOUT、ECONNRESET、ERR_PNPM_FETCH_5xx/408/429、fetch failed、超时等）/ `other`。
- `looksLikeNetworkFailure(text)` 改为 `classifyInstallFailure(text) === "network"`：404 不再重试镜像。
- `installPlugin(spec, options)` 流程：npm 源（或镜像源）安装 → 仅 `network` 时换另一个 registry 重试一次 → 仍失败且是 `not-found`/`network` 且 spec 是 `@magpie-community/*` → `installFromDist` → 成功返回 `{ok:true, installSource:"dist", version, registryUsed:"dist"}`；失败返回组合文案（npm 上没有 / 不是网络问题 / dist 回退原因 / pnpm 末尾输出）。
- 保留 `options.runPnpm` 注入点供单测使用；生产仍用 DSH 自带 node + pnpm。
- `versionFromSpecOrDisk(name, spec)`：从已安装 `node_modules/<name>/package.json` 或 tgz 文件名取真实版本。

### 3. 市场 / 更新 / 已安装列表

- `store.js`：新增 `distDir()`；`readInstalled()` 对 `file:dist/`、`./dist/` 依赖标记 `source: "dist"`，版本优先读已安装 package.json，其次 tgz 文件名，不再把 spec 当版本。
- `market.js`：`fetchPluginLatest(pkg)` 在 npm 404 且是 `@magpie-community/*` 时改用 dist latest，返回 `{ok:true, version, source:"dist", npmMissing:true}`；`fetchPackageDetail` 在 npm 404 时用 dist 详情并标记 `npmMissing / installSource / distAvailable`，npm 正常时行为不变；`distDetail` 复用 `dist.js` 的 index 读取（支持镜像源顺序）。
- `service.js`：`detail()` 返回 `installSource / npmMissing / installable / installNote`（dist-only 说明会自动从 dist 安装；两边都没有标不可安装）；`install()` 透传 `source` 并返回 `version / installSource`；`checkPluginUpdates()` / `updatePlugin()` 记录 `latestSource`，文案区分「npm 最新 / 社区 dist 分支最新」。

### 4. 兼容性泛化

- `ledger.js`：`ledgerTriples()` + `ledgerZeroRows(auth, triples)` + `ensureLedgerDay()` 不再写死 provider/model；保留所有 provider 的历史组合并补同 provider 全部账号的 0 行；空账本不伪造行。
- `lib/magpie/badge-quota.js`（新）+ `MagpieAccountBadge.tsx`：通用选主窗口与余额/套餐兜底；`MagpieView.tsx` 安装成功提示区分 dist 来源，详情弹窗显示安装来源与安装说明 Banner。
- `usage.js`：保留 `kind`、`windows[].startsAt`、`actions`。
- `loader-host.js`：`sdkHeaders` 补 `@ai-sdk/google` → `x-goog-api-key`。

## 验收标准

- [x] 404 根因结论与证据写入档案（npm/官方源/npmmirror 404、GitHub 主仓库包存在、dist index 0.1.46 + sha512、publish 工作流说明、magpie dist.go/store.go 回退路径、用户 magpie 客户端落盘证据）。
- [x] `classifyInstallFailure` 把 404/401/403 判为确定性失败，`looksLikeNetworkFailure` 对 `ERR_PNPM_FETCH_404` 返回 false；只有真实网络错误才重试镜像。
- [x] `installPlugin` 对任意 `@magpie-community/*` 在 npm 404/网络失败时自动回退 dist 分支（校验 sha512、写 `plugins/dist/`、pnpm 本地 tarball 安装）；非社区包不回退。
- [x] 失败文案明确：npm 上没有 / 不是网络问题 / 是否重试过镜像 / dist 回退原因，不再只给 npmmirror 的 404。
- [x] `readInstalled` 对 `file:dist/...` 依赖返回真实版本与 `source: "dist"`；qoder/trae/workbuddy 的版本与来源不变。
- [x] `fetchPluginLatest` / `fetchPackageDetail` / `service.detail` 对 dist-only 包返回 dist 版本与来源；npm 上有的包仍走 npm。
- [x] 账本换日不再写死 `workbuddy-ai` / `deepseek-v4.1-flash`，保留所有 provider 的记录，空账本不伪造行；WorkBuddy 现有行为不变。
- [x] 账号胶囊不再按窗口名含 `token` 选窗口；qoder/trae/余额型/WorkBuddy aside 窗口均能正确显示。
- [x] `normalizeUsage` 保留 `kind` / `startsAt` / `actions`；`sdkHeaders` 支持 Google。
- [x] 单测：`node --test scripts/test-magpie-*.mjs` 全部通过（58 个，其中新增 install-404 15 个、ledger 6 个、compat 7 个）。
- [x] `node --check` 所有改动的 lib/scripts 文件通过；`npm run build:client` 成功并提交 `client/client.js`。
- [x] 隔离目录真实端到端：`installPlugin("@magpie-community/opencode-raccoon-auth")` 经 dist 回退成功安装 0.1.46（约 24s），`plugins/package.json` 记录 `file:dist/...tgz`，`readInstalled` 返回 `version: 0.1.46, source: "dist"`。
- [x] 只读核对当前已安装 qoder 0.2.114 / trae 0.2.102 / workbuddy 0.2.92 的版本与 npm latest 查询正常，无回归；未修改主 worktree 与 `~/.dsh` 数据。

发布：0.0.20
