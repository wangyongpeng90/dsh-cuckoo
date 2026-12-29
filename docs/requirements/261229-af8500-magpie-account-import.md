---
id: 261229-af8500
type: feat
title: Magpie 插件账号导入优化
status: active
branch: feat/261229-af8500-magpie-account-import
created: 2026-12-29
updated: 2026-12-29
---

## 背景

独立 Magpie 客户端把插件登录存在 `~/.config/magpie/plugin-auth.json`（账号键 → OpenCode 风格凭据），dsh-cuckoo 的 Magpie 页签使用自己的 `~/.dsh/cuckoo/magpie/auth.json`。用户要在「已安装插件」里增加按钮「从 Magpie 导入账号信息」，把原客户端已登录的账号带过来。两边分开存放，不能靠模型或插件配置自动出现。

本机参考：DSH `0.4.0-rc.1`；独立 Magpie 可执行文件 `0.1.7900`；本地源码 `C:\d\SourceCode\2027\magpie` 为 `v0.1.6631`（2026-12-16），早于运行版本，只用于确认数据格式与刷新锁约定，不冒充当前版。

## 目标

- 在 Magpie 管理页「已安装」的工具栏提供「从 Magpie 导入账号信息」，只处理当前已启用且已加载 provider 所属插件的账号。
- 导入前展示数量、provider、已有账号如何处理；确认后新增账号在 dsh-cuckoo 的账号详情中可见，不覆盖已有凭据，不复制插件设置/模型选择/签到状态。
- 保护一次性轮换的 refresh token：不能同时把同一份凭据留在两个独立刷新进程里；保留可恢复备份，出错不丢现有登录。

## 方案

- `lib/magpie/account-import.js`：读取 OpenCode 形状的账号映射，按 `accountId`/`uid`/租户（`enterpriseId`，兼容 `metadata.enterpriseId`）区分同人不同租户，API Key 按 key 去重。已有账号保留不动；只新增，且不占用已被其它登录使用的 provider 键（冲突时用 `provider#<slot>`）。统计含 `imported`、`existing`、`ignored`（非已安装插件）和 `skipped`（无效凭据）。

  独立 Magpie 源路径按安装模式取 `~/.config/magpie/plugin-auth.json`（支持绝对 `XDG_CONFIG_HOME`）；暂不处理便携版的 `data` 目录。
- 默认移交（transfer）：先在 `~/.config/magpie/plugin-auth.json.lock` 的独占锁下读两份文件并核对；写 dsh-cuckoo 前为原账号文件做字节级备份；写成功后再给 Magpie 源文件备份，并只移除本次实际新增的源键。源文件在写入期间若被 Magpie 刷新改动则回滚 dsh-cuckoo，不删源。备份文件名 `.bak-magpie-import-*`（dsh-cuckoo）与 `.bak-dsh-cuckoo-import-*`（Magpie），与 Magpie 自身备份区分。
- 为什么是移交而非长期双向同步：WorkBuddy/Trae/Qoder 等 OAuth 刷新会轮换 refresh token；同一凭据由两个进程各自刷新可能让任一方失效。首次导入只能保证写入瞬间的凭据快照一致；之后若想两边都用，需要独立重新登录/发独立会话。备份用于恢复，不要把两边备份同时挂回线上。

  文件锁只覆盖本次读写；确认弹窗会提示先退出独立 Magpie，避免其内存中的会话继续刷新或回写已移出的账号。只处理已启用且已加载的 provider；不导入插件设置、模型勾选或签到状态。
- `lib/magpie/loader-host.js`：新增 `accountsPreview` 与 `importAccounts` 请求，导入写入发生在加载器子进程（与插件的 `auth.set` 同一文件写入者），避免父进程直接写 auth.json 后被 loader 持有的旧状态覆盖。只认 `magpieAuthSourcePath()` 作为源，目标 `authPath` 不同；真实路径（含 Windows 大小写）或 inode 相同时拒绝移交。
- `lib/magpie/service.js` + `routes.js`：`POST /cuckoo/magpie/accounts/import`，`{ preview: true }` 只读预览，`{ preview: false }` 才执行。服务串行化导入、按已启用插件过滤 provider、提交成功后 `refresh()` 重建路由。错误不回显凭据。
- `src/client/MagpieView.tsx`：已安装工具栏按钮「从 Magpie 导入账号信息」→ 只读预览弹窗（列出 provider/数量、已有账号和备份说明）→「确认导入」→ 显示结果。使用现有 Astryx `Button`、`Dialog`、`Banner`；不引入新库、不改主题。

## 验收标准

- [x] 安装/启用筛选、API Key 与 OAuth 去重、同 uid 不同租户不误合并、重复导入幂等：由 `scripts/test-magpie-account-import.mjs` 覆盖。
- [x] 预览不写源/目标；确认只移动本次新增；已有账号令牌不变；失败回滚并保留备份；同一路径/符号链接拒绝自导入。
- [x] 真实 loader 子进程：移交后模拟插件 `auth.set` 刷新，新增账号仍在，原账号保留；重复预览为 0 新增。
- [x] `node --test scripts/test-magpie-account-import.mjs`：14/14 通过；`npm run build:client` 成功，`client/client.js` 已重建。
- [x] 用隔离目标只读预览真实凭据（仅打印计数）：WorkBuddy 可新增 3 个、已存在 4 个、其它未安装插件账号忽略 10 个；源和隔离副本均未变化。未对真实 profile 执行移交。
- [ ] 实时 DSH 桌面窗口逐页人工验收（浅/深色、弹窗、实际导入后账号可用）留待集成后在独立 profile 执行；本轮未修改运行中的 profile。
- [ ] 合入 main 并发布后再把状态改为 done、补发布版本号。

## 集成回归修复（2026-12-29）

集成后反馈：`0bf76ed` 合入 dev 后，点「cuckoo → Magpie 插件 → 已安装」整个面板打不开。原因是 `src/client/MagpieView.tsx` 新增的导入按钮引用了 `ArrowDownTrayIcon`，但文件顶部的 Heroicons import 列表漏了它。按钮在 `installed.length > 0` 的渲染分支中，后端测试覆盖不到；esbuild 打包也不报未定义变量，只有真正渲染到该按钮时才会抛 `ReferenceError: ArrowDownTrayIcon is not defined`。

修复：在 `@heroicons/react/24/outline` 的 import 列表（`ArrowPathIcon` 之前）补上 `ArrowDownTrayIcon`；重新执行 `npm run build:client`，提交重建后的 `client/client.js`。新增代码的其它组件/图标引用均已有导入。

验证记录：

- TypeScript 5.9.3 语义审计 `MagpieView.tsx`：未解析的标识符诊断 0 条；所有新增的 `Button`、`Dialog`、`Banner`、`Text` 等引用已解析。
- 重建产物审计：按钮处为 `icon: ArrowDownTrayIcon_default`；裸的 `ArrowDownTrayIcon` 只剩 Heroicons 模块内部的函数定义与 `forwardRef`，不存在未导入引用。
- 隔离真实浏览器渲染（无头 Chrome 158，加载重建后的真实 `client/client.js` 与项目锁定的 React 19.3.1；只拦截并模拟宿主 API，不连接真实 profile）：进入面板后点击侧栏「已安装」，页面标题与「从 Magpie 导入账号信息」按钮正常显示；点击按钮发出且只发出 `POST /cuckoo/magpie/accounts/import`，请求体 `{preview:true}`，弹出确认弹窗并显示新增 3 / 已存在 4 / 忽略 10 的模拟预览；没有执行提交；页面错误 `[]`、控制台错误 `[]`。
- 同一套浏览器验证对旧提交 `0bf76ed` 的构建包复现了 `ReferenceError: ArrowDownTrayIcon is not defined`（点击「已安装」后标题与按钮均未渲染），修复后通过，确认验证能捕捉原问题。
- `node --test --test-timeout=30000 scripts/test-magpie-account-import.mjs` 仍为 14/14 通过。
- 本轮未修改 dev/main，也未改动实时 DSH profile 或独立 Magpie 账号数据；桌面浅/深色及实际账号导入的完整人工验收仍待集成后在独立 profile 执行。
