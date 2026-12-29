---
id: 261228-6rczkd
type: feat
title: Magpie 订阅市场发现逻辑对齐 magpie（registry + tagged 目录）
status: done
branch: feat/261223-t1gvqs-magpie-plugin-updates
created: 2026-12-28
updated: 2026-12-29
---

## 背景

用户发现 magpie 客户端能看到 800+ 订阅插件，而 dsh-cuckoo 的订阅市场只有约 100 个。排查发现：

- magpie（`internal/plugin/market.go` + `internal/plugin/catalog.go` + `internal/gui/assets/plugins.js`）的发现页有两类来源：
  1. 社区 `registry.json` 里带 `providers` 的条目（真正的订阅插件）；
  2. GitHub 上带 `magpie-plugin` topic 的仓库。但 magpie 不再让每个客户端实时去 GitHub 搜索并逐个读 `package.json`；社区仓库的 tagged 工作流每半小时把所有打了 topic 的仓库读成一份目录 `tagged.json`，magpie 先取 `https://usemagpie.ai/api/plugins/tagged`，再取 `raw.githubusercontent.com/magpie-community/plugins/dist/tagged.json`（国内镜像时走 jsDelivr 的 dist 副本），都不行才回退实时 GitHub 搜索。
  3. 每条 tagged 记录带 `kind`（agent / middleware / hooks / page / privacy 等）；没有 `kind` 的按 provider（订阅）插件归类。
- dsh-cuckoo 旧实现（market.js）只收 registry 的 provider 条目（66 个），GitHub 方面只搜前 2 页（最多 200 个）并只读前 120 个仓库的 `package.json`，还要求 `main/exports`，因此只得到 62 个 GitHub 条目，共 128 个，比 magpie 少很多。

## 目标

把 dsh-cuckoo 订阅市场的查找逻辑改成和 magpie 一致：

1. 社区 registry 仍只取带 `providers` 的条目（66 个）。
2. GitHub 侧优先使用 magpie 的 tagged 目录（`usemagpie.ai/api/plugins/tagged` → dist 分支 `tagged.json`；镜像模式优先 jsDelivr 的 dist 副本），按 magpie 的规则只保留没有 `kind` 的 provider 条目，并按包名去重（同包名保留 star 多的）。
3. tagged 目录不可用（网络错误 / 过期 / 空）时回退到 GitHub `topic:magpie-plugin archived:false fork:false` 实时搜索 + 读 `package.json`，保留旧逻辑作兜底。
4. 市场条目保持现有卡片渲染与安装/详情接口兼容：`installSpec` 用 tagged 条目的 `spec`（npm 名或 `github:owner/repo`），`github` 信息填 repo/url/stars/owner，`summary` 用 `magpie.summary` 或仓库描述；图标只保留 https 图标，避免 data URI 把缓存撑到 9MB。
5. 缓存版本 `CACHE_VERSION` 升到 5，旧缓存自动失效重新拉取。

## 方案

- `lib/magpie/market.js`：新增 `TAGGED_CATALOG_URLS` / `TAGGED_CATALOG_JSDELIVR`、`providerCatalogEntries()`、`catalogItem()`、`fetchTaggedCatalog()`；`fetchMarket()` 先试 tagged 目录，失败才调 `fetchGithubListings()`（旧的实时 GitHub 搜索兜底保留）。
- 镜像映射 `mirrorUrlOf` 增加 tagged 目录 → jsDelivr dist 副本；镜像模式下列表优先 jsDelivr。
- `src/client/MagpieView.tsx`：市场来源说明更新为「registry.json 的订阅插件 + magpie 官方 tagged 目录中的 GitHub provider 插件」。
- 重新构建 `client/client.js`。

## 验收

- [x] 全新缓存下 `getMarket({force:true,source:'official'})` 返回 834 个：community 66 + github 768，errors 为空。
- [x] 缓存命中毫秒级；缓存约 0.9 MB（去掉 data URI 图标后）。
- [x] 镜像模式能正常回退/取到目录（jsDelivr）。
- [ ] 在 DSH 里刷新订阅市场页面确认卡片数量与安装/详情流程正常。

发布：0.0.19
