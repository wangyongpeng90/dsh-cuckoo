---
id: 261231-gd8f3i
type: fix
title: 修复更新 Magpie 插件后加载失败（ENOENT 旧 .pnpm 版本目录）：入口按 realpath 加载并与 pnpm 改写串行
status: active
branch: fix/261231-gd8f3i-magpie-plugin-update-reload
created: 2026-12-31
updated: 2026-12-31
---

## 背景

用户在另一台机器上通过 npm 安装的 dsh-cuckoo 0.0.21 里，更新 Magpie 插件（WorkBuddy 认证插件 `@magpie-community/opencode-workbuddy-auth`，旧版本 0.2.92 → 最新）后，已安装页出现「插件加载失败」：

```
Error: ENOENT: no such file or directory, open 'C:\Users\Administrator\.dsh\cuckoo\magpie\plugins\node_modules\.pnpm\@magpie-community+opencode-workbuddy-auth@0.2.92\node_modules\@magpie-community\opencode-workbuddy-auth\index.mjs'
    at Object.openSync (node:fs:621:18) ... at getSourceSync (node:internal/modules/esm ...)
```

根因（本机隔离目录用真实 pnpm + 真实 loader 子进程复现，修复前得到完全相同的 ENOENT，报错路径就是 `.pnpm\...@0.2.92\...\index.mjs`）：

1. pnpm 安装的插件在 `plugins/node_modules/<pkg>` 是一个符号链接，指向 `.pnpm/<pkg>@<version>/node_modules/<pkg>`。
2. 常驻的 loader 子进程第一次加载旧版本时，`import(pathToFileURL(file).href + "?v=" + loadNonce)` 传入的是链接路径；Node 的 ESM 解析器对符号链接按「真实路径」解析，并按真实路径缓存解析结果（`?v=` 只改变模块 URL，不改变解析缓存里的真实路径）。
3. 更新插件时 pnpm 把 `node_modules/<pkg>` 链接改指向 `.pnpm/<pkg>@新版本`，并可能清理旧版本的 `.pnpm/<pkg>@旧版本` 目录。
4. 更新后的 `refresh()` 让同一个 loader 子进程再次加载：即使传了新的 `?v=`，Node 仍解析到第一次缓存的 `.pnpm/<pkg>@旧版本/.../index.mjs`；旧目录已被清理时就是用户看到的 ENOENT（加载失败），旧目录还在时则会继续跑旧版本代码。
5. 另外 `refresh()` 的 load 与 `installPlugin` / `removePlugin` 的 pnpm 改写之间没有互斥：更新过程中并发的 load 可能在链接/目录被改写的瞬间读到半成品。

## 目标

- 更新任意 Magpie 插件（任意符合约定的包，不针对具体插件）后，已安装页不再出现旧版本路径的 ENOENT，且加载的是新版本代码。
- 不通过「更新后重启 loader 子进程」实现：`host.stop()` 会 failAll 打断正在进行的对话流与登录会话，代价大。
- pnpm 安装/更新/卸载与 loader 的 load 串行执行，避免改写 node_modules 期间并发加载。
- 覆盖测试：loader 切换版本 + 清理旧目录后重新加载成功并拿到新版本；service 锁的先后顺序；更新流程端到端。

## 方案

- `lib/magpie/loader-host.js` 的 `entries(target)`：对解析出的入口文件逐个取 `fs.realpathSync`（失败时回退原路径），再交给 `import()`。每次 load 都按当前 `node_modules/<pkg>` 链接真正指向的版本目录构造模块 URL，绕开 Node ESM 对旧真实路径的解析缓存。
  - 取舍：曾考虑更新后 `host.stop()` + 重启 loader 子进程，但会打断在途对话流/登录会话且增加重启开销；realpath 从根因（ESM 解析缓存）解决，常驻进程即可加载新版本。
- `lib/magpie/service.js`：
  - 新增 `withPluginFsLock(fn)`：用挂在 `globalThis[Symbol.for("dsh-cuckoo.magpie.pluginFsLock")]` 上的 Promise 链串行化「pnpm 安装/更新/卸载」与「refresh 里的 load」。放在 globalThis 上是为了跨热重载代际共享（旧一代在途的安装与新一代首轮 refresh 读写同一个插件目录）。
  - `refresh()` 中的 `host.request("load", …)` 包进 `withPluginFsLock`；`updatePlugin` / `install` / `uninstall` 里的 pnpm 调用也包进同一把锁。锁在 pnpm 完成后释放，随后 `refresh()` 再排队 load，load 时读到的是新链接。
  - 构造函数增加仅单测用的 `this._installPlugin` / `this._removePlugin`（默认仍是 `installPlugin` / `removePlugin`），便于测试模拟 pnpm 改写与断言顺序；不改变生产行为。
- 新增 `scripts/test-magpie-plugin-update-reload.mjs`：
  1. 真实 loader-host 子进程 + 合成 pnpm 形状目录：加载旧版本 → 链接切到新版本并删除旧 `.pnpm` 目录 → 重新 load 成功且 provider 名为新版本标记。
  2. `withPluginFsLock` 与 `refresh()` 的先后顺序：load 进行中 pnpm 改写必须等待；改写进行中 load 必须等待。
  3. `updatePlugin` 端到端：`_installPlugin` 桩在锁内模拟 pnpm 切链接/删旧目录/写 package.json，真实 loader 子进程在锁释放后 load，断言顺序与最终加载到新版本。

## 验收标准

- [x] 隔离复现：旧代码（main）在「先加载旧版本 → pnpm 更新切链接 → 删除旧 `.pnpm` 目录 → 再 load」后得到与用户相同的 ENOENT；修复后同一场景 load 成功且加载到新版本代码。
- [x] 真实网络/真实 pnpm 复现：临时数据目录 `installPlugin(workbuddy-auth@0.2.92)` → 真实 loader 加载成功 → `installPlugin(@0.2.103)` 后 `.pnpm` 同时存在 0.2.92/0.2.103 时再次 load 成功且用新版本；手工删除旧目录后再 load 在旧代码下报 ENOENT、修复后成功。
- [x] `node --check lib/magpie/loader-host.js lib/magpie/service.js` 通过。
- [x] 新增 `scripts/test-magpie-plugin-update-reload.mjs` 3/3 通过；全量 `node --test --test-timeout=60000 scripts/test-magpie-*.mjs` 184/184 通过。
- [x] 修复通用：不按插件名/包名/provider id 特判；仅依赖 pnpm 的 `node_modules/<pkg>` 符号链接布局与 Node ESM 的真实路径解析约定。
- [ ] 合并 dev / 发布版本：待用户确认是否发布 0.0.22。
