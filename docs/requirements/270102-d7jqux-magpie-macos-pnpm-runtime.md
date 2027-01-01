---
id: 270102-d7jqux
type: fix
title: 修复 macOS 上安装 Magpie 插件报「pnpm 启动失败：spawn pnpm ENOENT」
status: done
branch: fix/270102-d7jqux-magpie-macos-pnpm-runtime
created: 2026-01-02
updated: 2026-01-02
---

## 背景

用户在 macOS 上通过管理页安装 `@magpie-community/opencode-zcode-auth` 时失败，界面提示：

```
安装失败：@magpie-community/opencode-zcode-auth pnpm：pnpm 启动失败：spawn pnpm ENOENT
```

DSH 桌面版不要求用户安装 Node/pnpm，而是随应用自带一份运行时（`node` + `pnpm`）。安装 Magpie 插件应当始终使用这份自带运行时。`lib/magpie/install.js` 里旧逻辑只从 `process.execPath` 同级的 `resources/` 与 Windows 布局的 `DSH_INSTALL_DIR` 相对路径找运行时：

- macOS 的 DSH 是 `DSH.app`，可执行文件在 `Contents/MacOS/DSH`，而运行时在 `Contents/Resources/runtime/primary-runtime/dependencies`，与可执行文件不在同一级；
- `DSH_INSTALL_DIR` 在 macOS 上指向 `…/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh`，按固定 6 级 `..` 推导只在 Windows 的 `<install>/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh` 布局下成立；
- 两处都找不到后回退到 `spawn("pnpm", …)`，而用户机器 PATH 上没有全局 pnpm，于是 Node 报 `spawn pnpm ENOENT`。这不是包/网络问题，也不是需要用户自己装 pnpm 的问题。

## 目标

1. macOS 上能找到 DSH 自带的 node + pnpm，并像 Windows 一样用它安装/卸载 Magpie 插件。
2. Windows / Linux 原有行为不变（自带运行时优先、PATH 回退保留）。
3. 兼容 pnpm 11 的入口 `pnpm/bin/pnpm.mjs`（旧布局 `pnpm.cjs` 也保留兼容）。
4. 找不到自带运行时时，回退 PATH 的报错要说明「未找到 DSH 自带运行时」，便于排查；若 PATH 上确实有 pnpm 仍可用。
5. 通用性：只按 DSH 运行时目录约定与平台路径解析，不针对任何插件。

## 方案

`lib/magpie/install.js`：

- `candidateDependencyDirs(env, execPath, platform, homedir, resourcesPath)`：按平台路径语义（`path.win32` / `path.posix`，便于在任意宿主上单测）生成候选目录，优先级：
  1. `DSH_PRIMARY_RUNTIME`（DSH 桌面 host 在启动时把自己解析出的 primary-runtime 目录写入该环境变量；见 `dsh-desktop-host/lib/index.js`）；
  2. Electron 的 `process.resourcesPath` 下的 `runtime/primary-runtime`（打包后的桌面应用：Windows/Linux 为 `<安装目录>/resources`，macOS 为 `Contents/Resources`）；
  3. 从 `execPath` 推导：macOS 为 `<exe 目录>/../Resources/runtime/primary-runtime`，Windows/Linux 为 `<exe 目录>/resources/runtime/primary-runtime`（同时保留 `<exe 目录>/resources/runtime/primary-runtime` 作为兜底）；
  4. `DSH_INSTALL_DIR` 向上逐级（最多 12 层）查找 `<祖先>/runtime/primary-runtime`，不再依赖固定层数的 `..`；
  5. `~/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies` 旧兜底。
  每个 runtime 目录同时尝试 `dependencies/` 与目录本身。
- `findBundledRuntime(...)`：依次检查 `node/bin/node[.exe]` 与 `pnpm/bin/pnpm.mjs` 或 `pnpm/bin/pnpm.cjs`（pnpm 11 的 package.json bin 为 `bin/pnpm.mjs`），返回 `{ node, pnpm, dependenciesDir }`。
- `resolvePnpmCommand(args, options)`（导出供测试）：找到自带运行时时 `command = runtime.node`、`args = [runtime.pnpm, ...args]`、`shell: false`、`env.ELECTRON_RUN_AS_NODE = "1"`；并把自带 `node/bin` 与 `runtime/bin` 前置到 `PATH`（Windows 用 `Path` 键），对齐 DSH 自己启动 packageManager 的环境。找不到时：Windows 仍用 `pnpm.cmd` + `shell: true`，其他平台用 `pnpm` + `shell: false`；spawn `error` 时附注「未找到 DSH 自带的 node/pnpm 运行时，且 PATH 上没有可用的 pnpm」。
- `runPnpm` 使用 `resolvePnpmCommand` 的结果 spawn；`installPlugin` / `removePlugin` / dist 回退的调用签名不变。
- 为什么不把 pnpm 作为依赖装进 dsh-cuckoo：DSH 桌面版已经自带运行时，用户机器无需全局 Node/pnpm；自行下载会引入体积、版本和代理问题，也不符合「用 DSH 自带运行时」的约定。
- 为什么不改 `lib/update.js` 的插件自身更新：那条路径是 profile 包管理器（`pnpm add dsh-cuckoo@latest` / git pull），属于另一套逻辑；本次只修 Magpie 插件安装/卸载。

### 测试

- 新增 `scripts/test-magpie-install-runtime.mjs`（7 条）：
  - macOS 从 `Contents/MacOS/DSH` 推导出 `Contents/Resources/runtime/primary-runtime/dependencies`，且排在错误位置 `Contents/MacOS/resources` 之前；
  - `DSH_PRIMARY_RUNTIME` 与 `resourcesPath` 优先级最高；
  - macOS `DSH_INSTALL_DIR`（`app.asar` 内部路径）向上查找命中 `Contents/Resources/runtime/primary-runtime`（有无 execPath 均可）；
  - Windows / Linux 保持原有布局与 `DSH_INSTALL_DIR` 推导；
  - 在伪造的 DSH 目录下 `findBundledRuntime` 找到 node 与 `pnpm.mjs`，旧 `pnpm.cjs` 也可用；
  - `resolvePnpmCommand` 找到运行时时用 bundled node 执行 pnpm、带 `ELECTRON_RUN_AS_NODE=1`、PATH 前置；
  - 找不到时回退 PATH 上的 pnpm（非 Windows 不启用 shell）。
- 既有 `scripts/test-magpie-install-404.mjs` 15/15 保持通过。

## 验收标准

- [x] `candidateDependencyDirs` 在 darwin 下从 `/Applications/DSH.app/Contents/MacOS/DSH` 推导出 `/Applications/DSH.app/Contents/Resources/runtime/primary-runtime/dependencies` 并排在首位。
- [x] `DSH_PRIMARY_RUNTIME`、Electron `process.resourcesPath`、`DSH_INSTALL_DIR` 向上查找三条路径都能命中自带运行时。
- [x] `findBundledRuntime` 兼容 `pnpm.mjs`（pnpm 11）与 `pnpm.cjs`（旧布局），Windows 的 `node.exe` 与非 Windows 的 `node` 都支持。
- [x] `resolvePnpmCommand` 找到自带运行时时 `command` 为自带 node、参数首项为自带 pnpm 脚本、`ELECTRON_RUN_AS_NODE=1`、`shell:false`；找不到时回退 PATH 上的 pnpm 且不设置 `ELECTRON_RUN_AS_NODE`。
- [x] Windows / Linux 原有解析结果不变；`scripts/test-magpie-install-404.mjs` 15/15 通过；`scripts/test-magpie-install-runtime.mjs` 7/7 通过。
- [x] 通用性：改动只涉及 DSH 运行时目录约定与平台路径解析，不针对任何具体插件。
- [ ] macOS 真机验证：安装 `@magpie-community/opencode-zcode-auth` 成功（待用户在 macOS 上实测；本开发机为 Windows，仅以平台路径单测覆盖）。

发布：0.0.23
