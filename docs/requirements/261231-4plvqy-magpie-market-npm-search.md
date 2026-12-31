---
id: 261231-4plvqy
type: feat
title: Magpie 市场搜索并入 npm 搜索源（对齐 magpie 搜索结果）
status: done
branch: feat/261231-4plvqy-magpie-market-npm-search
created: 2026-12-31
updated: 2026-12-31
---

## 背景

用户反馈：在 magpie 客户端里搜 `croli`，结果比 dsh-cuckoo 订阅市场多。排查发现两边的发现来源不同：

- dsh-cuckoo 的市场（`lib/magpie/market.js`）只合并两路：社区 `registry.json` 的订阅类条目（66 个）+ magpie 官方 `tagged.json` 里 GitHub topic `magpie-plugin` 的 provider 条目（约 820 个，`toolKind: true` 的 18 个工具插件也在内）。
- magpie 客户端（`internal/plugin/market.go` 的 `Search`）搜索时还会查 npm：
  1. `magpieOnNPM`：对 npm 搜索 `text=magpie` 分页拉取（250/页，最多 12 页 3000 条，10 分钟缓存），保留包名或 keywords 含 `magpie` 的包（2026-12-31 实测 1004 条中 852 条），再在包名 + keywords + 简介里按查询词匹配；
  2. `searchNPM(q + " opencode")`：保留文本含 `opencode` 且含 `auth`/`plugin`/`provider` 的包；
  3. `searchNPM("keywords:pi-package " + q)`：保留 keywords 含 `pi-package` 且含 `auth`/`provider` 的包。
- 实测 npm 搜 `croli` 时 magpie 多出来的主要是 **`magpie-croli-forge`**（v1.0.0，只发 npm，不在 registry/tagged 里）。npm 上名字/keywords 含 `magpie` 且当前市场未收录的包约 550 个，其中包含大量只发 npm 的 provider 插件，如 `magpie-qwenwork-forge`、`magpie-raccoon-auth`、`magpie-junie-auth`、`magpie-joyclaw-auth`、`magpie-croli-forge` 等。
- 另：我们此前 `providerCatalogEntries` 只看 `t.kind`，而 magpie 新版把工具类条目标成 `toolKind: true`（18 个，如 `@guotree/magpie-websearch`、`magpie-search-mix`），它们会混进订阅列表；`TTL_MS` 6 小时也比 magpie 的 10 分钟长很多。

## 目标

1. 刷新市场时把 npm 上「只发 npm 的 magpie 订阅/provider 插件」并入市场 `items`，使客户端本地搜索（与现有搜索框、来源筛选一致）能搜到 `magpie-croli-forge` 等只发 npm 的插件；
2. 与 registry / tagged 结果去重（包名不区分大小写），不重复、不覆盖已有条目；
3. npm 失败、超时或单页失败时降级：不影响 registry + tagged 结果，`errors` 记录原因，市场仍可用；
4. 过滤明显不是订阅插件的 npm 包（page / agent / tools / 其他生态 / 无关包），保持「订阅市场」定位；
5. 通用规则，不针对任何具体插件/包名写特判；不引入新依赖；
6. 修正 `toolKind: true` 条目混入订阅列表的问题；
7. 缓存与性能可控：缓存随 `registry-cache.json` 持久化，`CACHE_VERSION` 升到 6 让旧缓存失效，`force=1` 立即重拉；
8. 补齐需求档案与回归测试。

## 方案

### 选型：方案 A（npm-only 结果并入 `getMarket()` 的 `items`）

选方案 A 而不是新增 `/cuckoo/magpie/market/search` 服务端搜索接口（方案 B），理由：

- 客户端现有搜索是对 `items` 的本地过滤（`[name, package, providers, providerNames, summary.zh, summary.en]`），npm-only 条目并入后搜索框、来源筛选、排序、加载更多、详情/安装全部自动生效，**零客户端改动**，也不需要碰 #17 正在改的 `MagpieView.tsx` / `ui-magpie-view.mjs`；
- 方案 B 需要新增路由 + 服务层 + 客户端输入防抖/合并/加载态/失败降级，还要 mock 新路由，冲突面大、复杂度高；
- 方案 A 的代价是 `/cuckoo/magpie/market` 响应与缓存变大（实测全量 1051 条、缓存约 1.17 MB，可接受），且只在市场刷新时拉一次 npm（有缓存，不是每次搜索都打网络）。

### npm 搜索源

- 接口：官方 `https://registry.npmjs.org/-/v1/search?text=magpie&size=250&from=<offset>`；国内镜像 `https://registry.npmmirror.com/-/v1/search?...`。复用现有 `fetchWithFallback` / `sourceOrder` / `mirrorUrlOf`：`official` 官方优先、失败自动回退镜像（`mirrored: true`）；`mirror` 镜像优先、失败回退官方（`officialFallback: true`）。
- 分页与上限：与 magpie `magpieOnNPM` 对齐——每页 250 条，按第 0 页返回的 `total` 计算页数，最多 12 页 3000 条；第 0 页同步拿 `total`，其余页并发请求（最多 11 个并发）。
- 保留规则：名字或 keywords 含 `magpie`（不区分大小写，等价 magpie `magpieKeep`）。
- 超时与降级：单页请求 + 读 body 整体超时 10 秒（`NPM_SEARCH_PAGE_TIMEOUT_MS`，含 `res.json()` 可能卡住的情况，超时用 `Promise.race` 兜底）；一次搜索总预算 12 秒（`NPM_SEARCH_BUDGET_MS`，从搜索开始算，扣掉第 0 页已耗时间）。单页失败/超时只记 `errors`（`npm：第 N 页：...` / `npm：npm 搜索超时...`）并继续用已返回的页；第 0 页失败则整个 npm 源失败，`errors` 记 `npm：...`，registry + tagged 照常返回；若上次缓存里有 `source: "third"` 的 npm-only 条目，失败时回退保留它们。
- 客户端本地搜索仍按原有字段匹配；npm-only 条目的 `name` 用包名、`summary.zh/en` 用 npm 简介，因此搜包名、关键词（如 `croli`、`forge`）或简介里的词都能命中。
- 取舍：npm 搜索只用 `text=magpie` 这一路（`magpieOnNPM`），没有把 magpie `Search` 的 `q + " opencode"` 与 `keywords:pi-package q` 两路做成实时搜索——方案 A 在刷新时拿不到用户的查询词，且那两路会带入大量与 magpie 无关的 OpenCode/pi 包。不过 `searchNpmPackages(text, { keep })` 已实现 `keywords:pi-package q` 在镜像返回空时回退纯文本再按 keywords 过滤（`plainKeywords`，等价 magpie `PlainKeywords`）的通用能力并写了测试，后续若做方案 B 可直接复用。
- npm 搜索源没有额外内存缓存：结果随市场缓存（`registry-cache.json`，`TTL_MS` 从 6 小时缩短为 30 分钟）持久化，`force=1`（客户端「刷新市场」）立即重拉；缓存命中时毫秒级返回。

### 过滤非订阅插件（通用启发式）

npm 搜索响应没有 `package.json` 的 `magpie.kind`，也不对每个包额外拉 registry 元数据（800+ 包逐个拉太慢）。`isProviderNpmPackage(pkg)` 只看 npm 搜索返回的 keywords / 包名 / 简介，规则全部是通用关键词或模式，不针对任何具体包名：

1. 显式非 provider 类型关键词（`magpie-page` / `magpie-agent` / `magpie-middleware` / `magpie-hooks` / `magpie-tools` / `magpie-privacy` / `magpie-mcp` / `magpie-gateway` / `magpie-plugin-page`）且没有 provider 关键词 → 排除；
2. 其他生态关键词（`dsh-plugin` / `dsh-bundle` / `cordis-plugin` / `pi-package` / `openclaw-plugin`）且不带任何 magpie 类型关键词 → 排除；
3. 其余保留：带 provider 类关键词（`provider` / `providers` / `magpie-provider` / `opencode-provider` / `opencode-auth` / `provider-auth` / `model-provider` / `auth` / `oauth`），或包名符合 `*-auth` / `*-provider` / `*-login` / `*-oauth` 形态，或简介含 `provider(s)` / `account(s)` / `relay` / `供应商` / `模型服务` / `登录` / `sign in` / `oauth` / `api key` / `账号` / `subscription(s)` / `模型`。

实测（2026-12-31，npm `text=magpie` 全量 1004 条，保留 852 条，其中当前市场未收录 550 条）：该规则保留 182 个 npm-only 包（79 个带 provider 关键词、41 个包名匹配、62 个简介匹配），覆盖已知只发 npm 的 provider 插件（`magpie-croli-forge`、`magpie-qwenwork-forge`、`magpie-raccoon-auth`、`magpie-junie-auth`、`magpie-joyclaw-auth`、`magpie-catpaw-auth`、`magpie-trustoken-auth`、`magpie-freepi-email`、`magpie-genspark-forge`、`magpie-livekit-forge`、`magpie-deepaicode-forge`、`magpie-vanora`、`@jianmu-plugins/opencode-*-auth` 等）；排除了 `magpie-council-plugin`、`magpie-proxylane`、`magpie-search-mix`、`magpie-fingerprint`、`@greenhat-services/magpie-browser`、`dsh-magpie-*` 等 page/agent/tools/其他生态/无关包。

取舍：magpie 客户端的「On npm」区块不做 provider 过滤（全部列出由用户判断）；dsh-cuckoo 的订阅市场只展示订阅类插件，混入几十个页面/代理/桌宠/工具插件会淹没真正的 provider 插件，所以做保守过滤。误收（简介提到 provider/models 的 agent/page 插件，如个别 `magpie-agent-*`）与漏收（简介和 keywords 都没有 provider 信号的纯 npm provider，如部分仅靠 `magpie-plugin` 关键词的插件）都已知并记录在此。

### 条目字段与来源

- `source: "third"`：复用客户端已有的「第三方」来源筛选与 `sourceLabel`（`third → 第三方`），零客户端改动；语义为「第三方作者发布、未进社区 registry、未打 GitHub topic 的 npm 插件」。`normalize()` 对 registry 中 `community: false` 的条目本来也用 `third`，语义自洽。
- 条目与现有 `items` 同形：`package` = npm 包名、`name` = npm 包名、`providers: []`、`providerNames: []`、`community: false`、`summary: { en: 简介, zh: 简介 }`、`installSpec` = npm 包名、`version`、`npm: { version, repository, license, weekly, publisher }`、`github: null`、`iconUrl: ""`、`users: 0`、`likes: 0`。
- 安装：`installSpec` 是 npm 包名，现有 `pnpm add` 安装路径直接可用；详情：`service.detail()` 对市场条目走 `fetchPackageDetail`（npm registry + downloads + README），npm-only 包在 npm 上必然存在，可正常展示详情与安装。
- 热度：usemagpie.ai 的 stats 只覆盖其收录的包，npm-only 条目 `users/likes` 为 0；卡片排序按「最热」时它们排在后面，可按名称排序或搜索找到。npm 周下载量只放在 `npm.weekly`（详情页展示），未用于卡片排序。

### 去重与 toolKind 修正

- 去重以 `package` 为准、不区分大小写：npm 结果里已存在于 registry/tagged 的包跳过；npm 内部重复包名只收第一个；registry 与 tagged 之间原有去重也改为不区分大小写。
- `providerCatalogEntries` 增加 `if (t.toolKind === true) continue`：与 magpie 新版 `Tagged.ToolKind` 一致，把只有工具、不是 provider 的条目排除出订阅市场；`t.kind` 的旧写法继续排除。实测 tagged.json 中 18 个 `toolKind: true` 被排除，GitHub 来源条目从约 820 降为约 802（另含 tagged 内部同包名去重与 registry 去重）。

### 缓存与 TTL

- `CACHE_VERSION` 5 → 6：旧缓存自动失效重拉（否则旧缓存没有 npm-only 条目，要等 6 小时）。
- `TTL_MS` 6 小时 → 30 分钟：接近 magpie 的 10 分钟，同时避免每 10 分钟重新下载十几 MB 的 tagged.json；用户手动「刷新市场」传 `force=1` 立即重拉。
- npm 结果随 `registry-cache.json` 落盘（`at` 更新），不新增缓存文件。

### 未做的取舍

- 未做 magpie 线上版的 `npmKinds`（对每个搜索到的包再读 package.json 判断 `magpie.kind`）和 `markMalware`（恶意版本标记）：前者对 800+ 包逐个请求、刷新太慢；后者是 npm 安全公告查询，超出本次范围。因此 npm-only 条目的类型靠关键词/简介启发式判断，也不标恶意版本。
- 未做 npm-only 包的 `magpie.name` / `magpie.icon` / `magpie.summary`：需要逐个读包元数据，成本高；展示名用 npm 包名、简介用 npm description、图标用默认图标。
- 未改客户端文案（市场说明里未提 npm 来源）：为避开 #17 的 `MagpieView.tsx` 冲突；现有「第三方」来源标签已能区分 npm-only 条目。

### 改动文件

- `lib/magpie/market.js`：npm 搜索（`searchNpmPackages` / `fetchNpmMagpiePackages` / `plainKeywords`）、过滤（`isProviderNpmPackage`）、条目构造（`npmListing`）、合并去重（`mergeNpmListings`）、`fetchMarket` 并入 npm、`toolKind` 过滤、`TTL_MS` / `CACHE_VERSION`。
- `scripts/test-magpie-market-npm.mjs`：新增 17 条回归测试（桩 fetch + 临时 `DSH_CUCKOO_DATA`，不真实打网络、不写 `~/.dsh`）。
- `docs/requirements/261231-4plvqy-magpie-market-npm-search.md`、`docs/requirements/INDEX.md`。

## 验收标准

- [x] 桩数据下搜 `croli` 能看到只发 npm 的 `magpie-croli-forge`（`source: "third"`、`installSpec: "magpie-croli-forge"`、`summary` 用 npm 简介、`npm` 字段齐全）；
- [x] 搜 `qwenwork` / `forge` 等也能搜到只发 npm 的 magpie provider 包（如 `magpie-qwenwork-forge`、`magpie-deepaicode-forge`、`magpie-genspark-forge`、`magpie-livekit-forge`）；
- [x] npm-only 包按包名（不区分大小写）与 registry/tagged 去重：已有包不重复、不被覆盖（`magpie-croli-free` 保持 community）；
- [x] 非 provider 插件（page/agent/tools/其他生态/无关包）不并入市场；
- [x] npm 搜索失败、第 0 页 500、后续页 500、单页/整体超时时：仍返回 registry + tagged，`errors` 记录 npm 原因，市场 `stale: false`；
- [x] npm 搜索分页 250/页、按 total 计算页数、最多 12 页 3000 条；只保留名字/keywords 含 magpie 的包；
- [x] `keywords:pi-package` 在镜像返回空时回退纯文本再按 keywords 过滤（`plainKeywords` + `searchNpmPackages` 测试覆盖）；
- [x] 官方 npm 搜索失败自动回退 npmmirror（`mirrored: true`）；镜像模式镜像优先；
- [x] `getMarket` 缓存命中不请求网络（毫秒级）；`force: true` 重新拉取；`CACHE_VERSION` 6 使旧版本缓存失效；
- [x] `providerCatalogEntries` 排除 `toolKind: true` 与 `kind` 条目，保留无 kind 的 provider；
- [x] `service.market` / `service.detail` 对 npm-only 条目兼容（`installed` 字段、详情走 npm registry、`installable: true`）；
- [x] 现有 `node --test --test-timeout=30000 scripts/test-magpie-*.mjs` 全过（180 条：原有 163 + 新增 17）；
- [x] `node scripts/acceptance/build-react-browser.mjs && node scripts/acceptance/ui-magpie-view.mjs` 71/71 通过（零客户端改动，`client/client.js` 无需重建）；
- [x] 真实网络刷新实测：`getMarket({force:true, source:"official"})` 返回 1051 条（community 66 + github 802 + third 183），`errors: []`，约 20 秒；缓存约 1.17 MB；缓存命中约 15 ms；搜 `croli` 命中 8 条（含 `magpie-croli-forge`）；
- [ ] 在运行中的 DSH 里打开「cuckoo 管理 → Magpie 插件 → 订阅市场」点「刷新市场」确认卡片与搜索（需重启/重载插件后由 lead 验证；本次未重启主 DSH）。

## 已知限制

- npm-only 条目的 provider 过滤是关键词/简介启发式，存在少量误收（简介含 provider/models 的 agent/page 插件）与漏收（简介和 keywords 均无 provider 信号、仅靠 `magpie-plugin` 的纯 npm provider）；
- npm-only 条目无 `magpie.name` / 图标 / 社区统计，展示名即包名、`users/likes` 为 0；
- 未做 `npmKinds`（逐包读 package.json 判 kind）与 `markMalware`（恶意版本标记）；
- 实时搜索没有接入 magpie 的 `q + " opencode"` 与 `keywords:pi-package q` 两路（仅保留通用实现与测试，供后续方案 B 使用）；
- 真实网络下首次刷新耗时约 20 秒（tagged.json 约 14 MB + npm 5 页）；若 usemagpie.ai / raw dist 都慢，可能先回退实时 GitHub 搜索（条目更少），属原有降级路径。

发布：0.0.21
