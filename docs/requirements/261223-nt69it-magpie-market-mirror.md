---
id: 261223-nt69it
type: feat
title: Magpie 市场增加国内镜像：官方源优先、失败自动切镜像、可手动切换
status: done
branch: feat/261223-nt69it-magpie-market-mirror
created: 2026-12-23
updated: 2026-12-23
---

## 背景

Magpie 插件市场（订阅市场）现在的数据全部从国外官方源拉取：`raw.githubusercontent.com` 的 `registry.json`、GitHub Search API（topic:magpie-plugin 仓库）、`raw.githubusercontent.com` 的仓库 `package.json`、usemagpie.ai 的热度统计、npmjs 的包详情/下载量、jsDelivr 的 dist 索引。部分用户所在网络访问不了这些源，导致市场列表加载失败、只能看到旧缓存。用户希望加一个「国内镜像」功能：**默认是现在的源（官方）；如果访问不了自动切国内镜像；并且可以手动切换。**

## 目标

1. 市场数据支持两种来源模式：`official`（官方源，默认）和 `mirror`（国内镜像）。
2. 默认 `official`：先请求官方源；官方源请求失败（网络错误、超时、HTTP 非 2xx）时自动改用国内镜像重试，并在结果里标明实际用了镜像。
3. 可以手动切换：订阅市场页提供「数据源」选择（官方源 / 国内镜像），选择持久化到 `prefs.json`；手动切到 `mirror` 时直接用镜像（优先镜像，镜像失败可回退官方）。
4. 切源后刷新市场（必要时强制重新拉取），不影响已安装插件 / 账号 / 登录等其它状态。
5. 官方源能访问时行为与现在完全一致。

## 方案

### 镜像地址（与 magpie 本体的 source.go 对齐，用同样的可信镜像）

- registry.json：官方 `https://raw.githubusercontent.com/magpie-community/plugins/main/registry.json` → 镜像 `https://cdn.jsdelivr.net/gh/magpie-community/plugins@main/registry.json`（jsDelivr 是文件原样副本，magpie 本体国内镜像用的就是它）。
- GitHub Search（topic 仓库列表）：官方 `https://api.github.com/search/repositories?...` → 镜像走 `https://gh-proxy.com/https://api.github.com/...`（magpie 本体 GitHub 镜像 `gh-proxy.com`；实测 200）。
- 仓库 `package.json`：官方 `https://raw.githubusercontent.com/<repo>/HEAD/package.json` → 镜像 `https://gh-proxy.com/https://raw.githubusercontent.com/...`（或 jsDelivr `https://cdn.jsdelivr.net/gh/<repo>@HEAD/package.json`；优先 gh-proxy 原样代理）。
- 热度 `usemagpie.ai/api/plugins/stats`：官方只有这一个地址；镜像模式下尝试 `https://gh-proxy.com/https://usemagpie.ai/...`（实测是否可用再定；不行就热度降级为 0，不阻塞市场列表）。
- 插件图标（raw.githubusercontent / data URI）：非关键，失败不影响列表；镜像模式走 gh-proxy。
- npm 相关（包详情、下载量、安装）：官方 `registry.npmjs.org` / `api.npmjs.org` → 镜像 `https://registry.npmmirror.com`；npmmirror 没有 downloads API，下载量在镜像模式下省略为 0。
- 安装（pnpm add）也受数据源影响：`mirror` 时给 pnpm 传 `--registry=https://registry.npmmirror.com`；`official` 时走现有行为（不传 registry，用环境默认）。官方安装失败时如果 pnpm 报网络/超时类错误，可自动用 npmmirror 重试一次（需确认 pnpm 参数）。

### 后端

- `lib/magpie/market.js`：
  - 新增导出 `MARKET_SOURCES = ['official', 'mirror']`、镜像 URL 映射 `mirrorUrl(raw)`。
  - `fetchRegistryListings(source)`、`fetchStats(source)`、`fetchGithubRepos(source)`、`readGithubPackage(repo, source)`、`githubReadme(repo, source)`、`npmDetail(pkg, source)` 按 source 选择 URL。
  - `fetchMarket(previous, source)`：按 source 请求；`official` 模式每个关键请求（registry、GitHub Search、stats）先官方，失败后自动用镜像重试，并记录 `mirrored: true` / `sourceUsed: 'mirror'`；`mirror` 模式优先镜像，镜像失败可回退官方。
  - 缓存（`registry-cache.json`）记录 `source` 字段；缓存命中的前提是缓存 source 与当前选择一致（否则强制重拉）。缓存版本 `CACHE_VERSION` 递增到 4 以便旧缓存失效。
  - `getMarket(options)` 返回 `source`（当前生效源）、`mirrored`（是否走了镜像回退）、`errors`。
- `lib/magpie/store.js`：`readPrefs()` 增加 `marketSource`（默认 `'official'`）；新增 `readMarketSource()` / `writeMarketSource(source)`（存到 prefs.json 的 `marketSource` 字段，或独立文件；放 prefs.json 更简单）。
- `lib/magpie/service.js`：
  - `market(force)` 读取当前 source 传给 `getMarket({ force, source })`，并在返回值里带上 `source` / `mirrored`。
  - 新增 `setMarketSource(source)`：校验 `official|mirror`，写入 prefs，返回 `{ ok, source }`；切换后下次 `market(true)` 用新源拉取。
  - `install(spec)`：读取当前 source，传给 `installPlugin(spec, { registry: source === 'mirror' ? 'https://registry.npmmirror.com' : '' })`；安装失败且 source=official 且错误像网络错误时，自动用 npmmirror 重试一次（记录）。
- `lib/magpie/routes.js`：
  - `GET /cuckoo/magpie/market` 现有；新增 `POST /cuckoo/magpie/market-source` { source: 'official'|'mirror' } → `svc.setMarketSource(source)`。
- `lib/magpie/install.js`：`installPlugin(spec, options)` 支持 `options.registry`，有值时给 pnpm 加 `--registry=<url>`；新增导出供测试。

### 前端（`src/client/MagpieView.tsx`）

- 订阅市场页工具条加「数据源」Selector：`官方源（默认）` / `国内镜像`，值为 `market.source`（或 `status.marketSource`）；切换时 `POST /cuckoo/magpie/market-source` 后 `loadMarket(true)` 重拉。
- 市场区显示当前数据源状态：例如「数据源：官方源」「数据源：国内镜像（官方源访问不了，已自动切换）」「数据源：官方源（已自动回退国内镜像）」。
- 市场加载失败时提示可以切到国内镜像。
- 不改动其它页面与已安装列表逻辑。

## 验收标准

- [x] 默认 `official`：官方源可达时市场数据、排序、来源筛选、插件详情与原来一致，返回 `source: 'official', mirrored: false`。
- [x] 官方源不可达（模拟 fetch 失败 / 超时）时，自动改用国内镜像，市场列表能加载成功并标记 `mirrored: true` / `sourceUsed: 'mirror'`。
- [x] 手动切到 `国内镜像`：请求直接走镜像；持久化到 `prefs.json`，热重载 / 重启后仍是镜像；切回 `官方源` 恢复。
- [x] 切换数据源后市场会重新拉取，缓存 source 与当前选择一致才命中。
- [x] 安装：`mirror` 模式 pnpm 使用 npmmirror；`official` 模式保持现状。
- [x] 单测 / mock 验证各 URL 映射与回退逻辑；`npm run build:client` 成功，`client/client.js` 一起提交。
- [x] 实时 DSH 验证订阅市场出现数据源切换控件并可用。

## 验证（2026-12-23）

- `node tmp/test-mirror-urls.mjs`：`mirrorUrlOf` 映射（registry→jsDelivr、api.github/raw→gh-proxy、registry.npmjs→npmmirror、usemagpie/下载量无镜像）、`normalizeMarketSource` 全部通过。
- `node tmp/test-mirror-market.mjs`（mock fetch）：官方可达 → source official / mirrored false；官方 registry 超时 → 自动 jsDelivr，mirrored true 且后续 GitHub 请求直接走 gh-proxy；手动 mirror → 首个请求就是 jsDelivr；同源缓存命中 0 次网络；切回 official → 重新拉取。
- `node tmp/test-install-network.mjs`：`looksLikeNetworkFailure` 对 ETIMEDOUT / fetch failed / 超时 / 503 等判 true，对 404 / 版本不存在判 false。
- 实时 DSH：`/cuckoo/magpie/status` 返回 `marketSource: "official"`；`GET /cuckoo/magpie/market?force=1` → `source official, mirrored false, items 131`；`POST /cuckoo/magpie/market-source {source:"mirror"}` → 强制刷新 `source mirror, mirrored true, items 129`（community 66 + github 63）；切回 official 恢复 131；`prefs.json` 落盘 `marketSource`，`registry-cache.json` 带 `source` 与 `version: 4`。
- 实时 UI：订阅市场工具条出现「数据源」下拉（官方源（默认）/ 国内镜像）；用真实点击选「国内镜像」后下拉变为「数据源：国内镜像」，列表变 129 个并显示「当前数据源：国内镜像」；点「刷新市场」切回官方源显示 131 个。

发布：0.0.18
