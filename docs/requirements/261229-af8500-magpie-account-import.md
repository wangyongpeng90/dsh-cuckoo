---
id: 261229-af8500
type: feat
title: Magpie 插件账号导入优化
status: done
branch: feat/261229-af8500-magpie-account-import
created: 2026-12-29
updated: 2026-12-30
---

## 背景

独立 Magpie 客户端把插件登录存在 `~/.config/magpie/plugin-auth.json`（账号键 → OpenCode 风格凭据），dsh-cuckoo 的 Magpie 页签使用自己的 `~/.dsh/cuckoo/magpie/auth.json`。用户要求在「已安装插件」里增加按钮「从 Magpie 导入账号信息」，把原客户端已登录的账号带过来。两边分开存放，不能靠模型或插件配置自动出现。

用户进一步明确：**只导入，不要移除独立 Magpie 中的账号**。因此导入是纯复制：源账号文件只读，任何路径都不删除、不移出、不改写或加锁它。

本机参考：DSH `0.4.0-rc.1`；独立 Magpie 可执行文件 `0.1.7900`；本地源码 `C:\d\SourceCode\2027\magpie` 为 `v0.1.6631`（2026-12-16），早于运行版本，只用于确认数据格式，不冒充当前版。

## 目标

- 在 Magpie 管理页「已安装」的工具栏提供「从 Magpie 导入账号信息」，只处理当前已启用且已加载 provider 所属插件的账号。
- 导入前展示数量、provider、已有账号如何处理；确认后新增账号在 dsh-cuckoo 的账号详情中可见，不覆盖已有凭据，不复制插件设置/模型选择/签到状态。
- 纯导入：独立 Magpie 的账号文件保持不变，源账号一个也不移除。

## 方案

- `lib/magpie/account-import.js`：读取 OpenCode 形状的账号映射，按 `accountId`/`uid`/租户（`enterpriseId`，兼容 `metadata.enterpriseId`）区分同人不同租户，API Key 按 key 去重。已有账号保留不动；只向 dsh-cuckoo 新增缺失账号，且不占用已被其它登录使用的 provider 键（冲突时用 `provider#<slot>`）。统计含 `imported`、`existing`、`ignored`（非已安装插件）和 `skipped`（无效凭据）。
- 源路径：独立 Magpie 安装模式的 `~/.config/magpie/plugin-auth.json`（支持绝对 `XDG_CONFIG_HOME`）；暂不处理便携版的 `data` 目录。
- 落盘：只写 dsh-cuckoo 的目标 `auth.json`；目标已存在时先做字节级备份（`.bak-magpie-import-*`），再原子替换目标。没有新增账号时不再写盘、不再备份。没有 `transfer` 行为：即使调用方传入旧的 `transfer` 参数也不会删除源。只读源可导入；源被锁定或正在刷新也不等待、不创建/删除源锁、不触碰源备份。
- 防御性检查：真实路径（含 Windows 大小写）或 inode 相同的源/目标文件拒绝导入，避免把写目标变成写 Magpie。
- 为什么是纯导入而非移交：用户明确要求不删除 Magpie 里的账号。需注意若两边保留同一份可轮换 refresh token，两个客户端独立刷新可能使其中一方失效；这是保留双份登录的已知代价，导入不会替用户撤销任何一边，需要重新登录时由用户自行处理。
- `lib/magpie/loader-host.js`：新增 `accountsPreview` 与 `importAccounts` 请求，导入写入发生在加载器子进程（与插件的 `auth.set` 同一文件写入者），避免父进程直接写目标后被 loader 里的旧状态覆盖；源只读。
- `lib/magpie/service.js` + `routes.js`：`POST /cuckoo/magpie/accounts/import`，`{ preview: true }` 只读预览，`{ preview: false }` 才执行。服务串行化导入、按已启用插件过滤 provider、提交成功后 `refresh()` 重建路由。错误不回显凭据。
- `src/client/MagpieView.tsx`：已安装工具栏按钮「从 Magpie 导入账号信息」→ 只读预览弹窗（列出 provider/数量、已有账号和备份说明）→「确认导入」→ 显示导入结果。弹窗明确写「只会把新增账号写入 dsh-cuckoo，Magpie 里的账号保持不变：不删除、不移出、不修改」。使用现有 Astryx `Button`、`Dialog`、`Banner`；不引入新库、不改主题。

## 验收标准

- [x] 安装/启用筛选、API Key 与 OAuth 去重、同 uid 不同租户不误合并、重复导入幂等：由 `scripts/test-magpie-account-import.mjs` 覆盖。
- [x] 预览不写任何文件；确认只向 dsh-cuckoo 新增，已有账号令牌不变；目标原文件有备份；源文件字节、目录清单、修改时间保持不变。
- [x] 写目标失败、只读源、源被锁定/并发刷新等场景都不改 Magpie 源；同一路径/大小写别名/符号链接拒绝自导入。
- [x] 真实 loader 子进程：导入后 Magpie 源仍含全部账号且内容不变；模拟插件 `auth.set` 刷新只改 dsh-cuckoo，新增账号仍在；再次预览/导入为 0 新增、无新备份。
- [x] `node --test --test-timeout=30000 scripts/test-magpie-account-import.mjs`：14/14 通过；`npm run build:client` 成功，`client/client.js` 已重建。
- [x] 隔离真实浏览器渲染验证（见下方记录）。
- [ ] 实时 DSH 桌面窗口逐页人工验收（浅/深色、实际账号导入后可用）留待集成后在独立 profile 执行；本轮未修改运行中的 profile。
- [ ] 合入 main 并发布后再把状态改为 done、补发布版本号。

## 方案演变与集成回归修复（2026-12-29）

- 初版（`0bf76ed`）按“移交”实现：会从独立 Magpie 的账号文件移除本次新增账号。用户随后明确要求只导入、不移除 Magpie 中的账号；当前实现已改为纯复制，删除所有从源删除/移出/改写/加锁的路径，并更新弹窗与测试。
- 集成后反馈：初版合入 dev 后点「已安装」整个面板打不开。原因是 `src/client/MagpieView.tsx` 的导入按钮引用了 `ArrowDownTrayIcon`，但 Heroicons import 列表漏了它；按钮在 `installed.length > 0` 分支里，esbuild 不报未定义变量，运行时才抛 `ReferenceError`。修复提交 `202f5dd` 在 `ArrowPathIcon` 前补上 `ArrowDownTrayIcon`，重建产物；TypeScript 5.9.3 语义审计 0 条未解析诊断，隔离浏览器对旧构建复现了 `ReferenceError: ArrowDownTrayIcon is not defined`，修复后正常显示页面和按钮、点击只发预览请求并弹出确认弹窗、页面/控制台无错误。
- 本轮纯复制改动：`lib/magpie/account-import.js` 去掉源锁、源备份、源移除和回滚分支，只写目标并备份目标；`lib/magpie/loader-host.js` 去掉 `transfer: true`；`lib/magpie/service.js` 与 `src/client/MagpieView.tsx` 更新说明与成功文案；`scripts/test-magpie-account-import.mjs` 改为断言 Magpie 源完全不变。
- 重建产物后使用同一套隔离无头 Chrome 验证（只加载真实 `client/client.js` 与项目锁定的 React 19.3.1，并模拟宿主 API；不连接真实 profile）：确认弹窗显示「只会把新增账号写入 dsh-cuckoo，Magpie 里的账号保持不变：不删除、不移出、不修改」，旧的「从 Magpie 的账号文件移出」提示不再出现；确认流程的模拟提交只返回导入计数并显示新成功文案，页面/控制台错误 `[]`。

发布：0.0.20
