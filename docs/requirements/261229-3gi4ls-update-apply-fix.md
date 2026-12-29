---
id: 261229-3gi4ls
type: fix
title: 修复「检查更新」能查到新版本、点「立即更新」却无法更新（源码链接安装 / 热重载构建版本过期）
status: active
branch: fix/261229-3gi4ls-update-apply-fix
created: 2026-12-29
updated: 2026-12-29
---

## 背景

用户反馈 cuckoo「关于 / 更新」里「检查更新」能用，但点「立即更新」不会真正更新。

在干净隔离的 DSH 实例（独立 `DSH_HOME` + 独立 `--user-data-dir` + 独立 `DSH_CUCKOO_DATA`，调试端口 9556）中复现：

- 隔离实例 npm 安装 dsh-cuckoo@0.0.18：检查更新发现 0.0.19；点「立即更新」→ `pnpm add dsh-cuckoo@latest` 成功，磁盘变为 0.0.19，`update.json` 写入 `appliedAt`，重启 DSH 后生效（正常路径没问题）。
- 隔离实例按真实 profile 的方式 `link:` 源码安装 dsh-cuckoo@0.0.18：检查更新发现 0.0.19；点「立即更新」→ 界面提示「非 node_modules 安装（源码检出），不自动更新」，磁盘与源码都不变。
- 真实主实例 `~/.dsh/profiles/desktop/package.json` 里 `dsh-cuckoo` 正是 `link:C:/d/SourceCode/2027/dsh-cuckoo`，`~/.dsh/cuckoo/install.json` 的 `installDir` 是 `C:\d\SourceCode\2027\dsh-cuckoo`，命中同一拒绝分支。
- 另外真实主实例当前运行的构建副本 `~/.dsh/cuckoo/build/my850hxth1itfl/package.json` 里 `version` 仍是 `0.0.18`（11:19:20 打包，`package.json` 11:19:37 才升到 0.0.19），而 `localVersion()` 对构建副本读不到自己的 `./package.json`（先读 `../package.json` 即 `build/package.json`，不存在），会退到 `dshInstallDir` 的 `package.json` 才碰巧拿到 0.0.19；一旦顺序或字段变化就会报错当前版本，且 `update.json` 里缓存的 `current/available` 可能与磁盘不一致。
- 顺带验证 Magpie 插件的「查询更新 → 更新」链路在隔离实例里正常：0.2.90 → 0.2.102（含真实 `pnpm-workspace.yaml` 带 `minimumReleaseAgeExclude` 的形状），不是本次问题所在。

## 目标

- 源码链接/源码检出安装也能通过「立即更新」更新：执行 `git pull --ff-only` 拉取最新源码，热重载 watcher 自动生效。
- 构建副本的当前版本解析正确：优先使用构建副本 `package.json` 里的 `dshInstallDir` 对应源码包的版本。
- `update.json` 只作为缓存：`readUpdateState()` 以磁盘实际版本为准重算 `current` 与 `available`。
- 界面按安装方式显示不同文案（源码安装提示 git pull 已更新/热重载），失败时带上命令输出的末尾。

## 方案

- `lib/update.js`：
  - `candidateManifests()` 改为先读 `SOURCE_DIR/package.json` 与 `SOURCE_DIR/../package.json`，取出 `dshInstallDir`，把 `dshInstallDir/package.json` 排在候选第一位；再保留原来的父目录、自身、`process.cwd()/node_modules/dsh-cuckoo`、`process.cwd()` 兜底。
  - `readUpdateState()` 读取落盘状态后，若 `localVersion()` 非空，覆盖 `current` 并按 `latest` 重算 `available`（已安装到最新时立即变为 false，无需等下一次检查）。
  - 新增导出 `updateSource()`：`isSourceCheckout(installDir())` 时返回 `"source"`，否则 `"package"`。
  - `updateCommand()`：源码检出（非 `node_modules` 安装或 realpath 与路径不同）返回 `{ manager: "git", cwd: pkgDir, args: ["pull", "--ff-only"], display: "git pull --ff-only" }`；包安装仍走 profile 的 pnpm/yarn/npm `add/install dsh-cuckoo@latest`。
  - `applyUpdate()`：不再直接拒绝源码检出/链接安装，改为执行 `updateCommand()`；源码路径超时 60s、包路径 180s；成功时从磁盘重新读取 `localVersion()` 写入返回的 `version` 与 `update.json` 的 `current`，并清空 `latest`/`available`；失败时 `error` 附带命令输出末尾 400 字符。
- `lib/routes.js`：`/cuckoo/update` 与 `/cuckoo/status` 的 `update` 增加 `source` 字段（`updateSource()`），供界面区分文案。
- `src/client/CuckooPage.tsx`：`applyUpdateNow` 根据 `update.source === 'source'` 显示「正在 git pull 更新源码…」/「已更新到 vX，源码目录已热重载」；「更新说明」补充源码链接安装的说明。
- 重建 `client/client.js`。

## 验收标准

- [x] `node --check lib/update.js lib/routes.js` 通过，`npm run build:client` 成功（新 worktree 重建 `client/client.js`）。
- [x] 源码链接安装（隔离实例 link 旧版本）：「检查更新」发现新版本后点「立即更新」不再报「非 node_modules 安装」，而是执行 `git pull --ff-only`；仓库落后时能拉到新版本，已是最新时返回成功且不改动。
- [x] npm/pnpm 安装在 `<profile>/node_modules/dsh-cuckoo` 的旧版本仍走包管理器更新（隔离实例 0.0.18 → 0.0.19 已验证）。
- [x] 构建副本 `build/<nonce>/package.json` 版本过期时，`localVersion()` 仍返回源码包真实版本；`readUpdateState()` 的 `current/available` 与磁盘一致。
- [x] 失败时界面能显示命令与输出末尾，便于定位。
- [x] 单元测试 `node tmp/test-update-fix.mjs` 15/15 通过（构建副本版本解析、update.json 重算、git pull 成功/已最新/脏工作区失败、package 安装路径）。
- [x] 端到端（隔离 DSH，链接 git clone 0.0.18）：界面「立即更新」→ 日志 `[cuckoo] update git pull --ff-only` → 源码到 0.0.19 → 热重载重建 → 界面显示「已更新到 0.0.19，源码目录已热重载」、当前版本 v0.0.19、状态「已是最新」。
- [ ] 真实主实例（源码链接 0.0.19）重启/热重载后复测「立即更新」（当前已是最新，无新版本可拉；需等下一个发布或先 git reset 到旧提交验证）。

发布：尚未发布
