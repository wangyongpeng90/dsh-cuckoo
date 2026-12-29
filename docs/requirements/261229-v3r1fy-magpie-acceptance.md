---
id: 261229-v3r1fy
type: test
title: Magpie 近期改动隔离验收与真实回归测试
status: done
branch: test/261229-v3r1fy-magpie-acceptance
created: 2026-12-29
updated: 2026-12-30
---

## 背景

最近合入 dev 的一批 Magpie 改动（流式自控重试、账号胶囊 popover、账号详情额度紧凑化、账号导出/导入、dist 回退、provider 展示名、热重载安装交接、兼容性修复）此前只有单元测试或局部验证，尚未做隔离环境下的真实链路端到端验收。本次在不触碰主 worktree、不重启主 DSH、不读写真实 `~/.dsh/cuckoo` 与 `~/.config/magpie` 数据的前提下，用真实 `lib/magpie/loader-host.js` 子进程、真实 `MagpieService`/`routes.js`、真实 `client/client.js` 与无头 Chrome 完成验收，并固化可复用的验收脚本。

## 目标

- 覆盖用户可感知的真实场景：① 流式响应中途 socket 断开（terminated，HTTP 200 已返回）；② 只有 reasoning 无正文的空响应；③ 加载器热重载打断请求；④ 账号胶囊（纯数值轮播/悬停 tooltip/点击详情卡片/Escape/点外部/不裁剪）；⑤ 账号导出（只导出勾选账号/下载文件名与内容/导入预览确认/只追加缺失/幂等）；⑥ 账号详情额度紧凑化无溢出；⑦ 热重载期间安装插件后 provider 刷新交接。
- 补充验证 429/402/5xx/上下文超限分类、首包前 terminated、多语言上下文超限措辞、真实已安装插件只读加载、密码登录框、登录方式 labels 翻译。
- 验收脚本放 `scripts/acceptance/`，不依赖真实账号/网络（真实插件只读加载、数据目录全部临时隔离），可单独 node 运行；不改主 worktree，不 push。
- 发现真实 bug 时最小、通用修复并提交；若只是测试基础设施问题记录在案。

## 方案

### 环境隔离

- 所有脚本用 `os.tmpdir()` 下的 `cuckoo-accept-*` 临时目录作为 `DSH_CUCKOO_DATA` / `HOME` / `USERPROFILE` / `XDG_CONFIG_HOME`，结束 `rmSync` 清理；不读写真实 `~/.dsh/cuckoo/magpie/auth.json`、`~/.config/magpie`。
- 上游用本地 `127.0.0.1` 随机端口 HTTP server 模拟 SSE/断流/空响应/429/402/500/400；合成插件包 `@fixture/*` 写入临时目录；不访问外网。
- UI 验收用无头 Chrome（独立临时 `--user-data-dir`、随机 CDP 端口），本地 HTTP 服务 mock `/cuckoo/magpie/*` 与 `/cuckoo/*`，加载真实 `client/client.js`（`window.__ModuleLoader__` 注册表 + `entry.apply` 取 slot 组件）。验收用 React 19 浏览器 bundle 由 `scripts/acceptance/build-react-browser.mjs` 构建到 `tmp/acceptance/react-browser.js`（gitignored，不入库）。
- 真实已安装插件验收只读加载 `~/.dsh/cuckoo/magpie/plugins/node_modules/@magpie-community/*`，authPath 指向临时空文件，只断言通用结构（provider id/displayName/methods/configModels），不读取或打印任何真实令牌。

### 可复用验收脚本（`scripts/acceptance/`）

| 脚本 | 覆盖 | 运行方式 |
| --- | --- | --- |
| `build-react-browser.mjs` | 构建 UI 验收用 React 19 浏览器 bundle 到 `tmp/acceptance/react-browser.js` | `node scripts/acceptance/build-react-browser.mjs` |
| `stream-real-loader.mjs` | 真实 loader-host + 合成插件 + 本地 SSE：流式中途 terminated（已 yield → MAGPIE_STREAM_RETRY，DSH 重跑只输出新内容）、仅 reasoning 空响应（A 6 次后第 7 次切 B；单账号保留 EMPTY_RESPONSE）、加载器热重载打断后新代就绪重试成功 | `node scripts/acceptance/stream-real-loader.mjs` |
| `prehead-e2e.mjs` | 首包前 socket 断开（同账号 6 次后内部切 B）、HTTP 200 后无分片即断流（内部重试同账号成功） | `node scripts/acceptance/prehead-e2e.mjs` |
| `http-status-e2e.mjs` | 429/402 立即休息换号、5xx 同账号 6 次后休息换号、400 上下文超限不重试/不换号保留 CONTEXT_WINDOW_EXCEEDED、多语言上下文超限措辞 | `node scripts/acceptance/http-status-e2e.mjs` |
| `handoff-real-service.mjs` | 真实 MagpieService + loader-host：启动加载、config 模型 free/rate、登录方式 labels 透传与密码 prompt 标记、热重载期间旧一代 refresh 转交当前一代、展示名内置表与回退 | `node scripts/acceptance/handoff-real-service.mjs` |
| `export-real-e2e.mjs` | 真实 service + routes + 本地 HTTP：exportable 只含元数据、只导出勾选账号、oauth 全字段保留、另一台机器隔离 auth 导入预览不写盘/确认只追加缺失并备份/幂等、service 路由预览与确认不回显凭据 | `node scripts/acceptance/export-real-e2e.mjs` |
| `real-plugins-readonly.mjs` | 只读加载本机已安装真实社区插件（4 个包 → 11 个 provider）：全部可加载、通用结构齐全、带 prompts 标记 hasSecretPrompt、未登录 models 安全返回、日志不含凭据 | `node scripts/acceptance/real-plugins-readonly.mjs` |
| `ui-headless.mjs` | 无头 Chrome + 真实 client.js：账号胶囊只显示数值、悬停 120ms 黑色 tooltip（portal 到 body，位于胶囊上方，模拟 composerSeat 的 overflow:hidden + will-change:transform 仍不裁剪）、点击白色详情卡片（进度条/明细/元信息/不超视口）、Escape 关闭并还焦点、点外部关闭 | `node scripts/acceptance/ui-headless.mjs`（需 Chrome/Edge 或 `CHROME_PATH`） |
| `ui-magpie-view.mjs` | 无头 Chrome + 真实 client.js：Magpie 已安装页、账号详情弹窗 3 列紧凑格（8 个额度格子，3 列一行，高 26px）+ 4px 细条、导出弹窗默认全选/取消勾选后已选 1/2/导出请求只带选中 key/触发下载文件名与 blob/页面提示、导入弹窗粘贴→校验并预览（preview:true）→确认导入（preview:false）结果、添加账号弹窗 labels 中文/英文翻译、password prompt 渲染为密码输入框 | `node scripts/acceptance/ui-magpie-view.mjs`（需 Chrome/Edge 或 `CHROME_PATH`） |

另保留原有 `node --test scripts/test-magpie-*.mjs` 作为纯逻辑回归基线（108 个测试）。

## 验收标准

- [x] 真实 loader-host + 本地 SSE：① 流式中途 terminated（HTTP 200 已返回）被识别、抛 `MAGPIE_STREAM_RETRY`、DSH 整步重跑成功且只输出新内容、不重复/不提前 finish。
- [x] 真实 loader-host + 本地 SSE：② 仅 reasoning 无正文被判空响应，账号 A 6 次后第 7 次切账号 B 成功（1+5 预算）；单账号 6 次后保留 `EMPTY_RESPONSE` 终态。
- [x] 真实 loader-host：③ 加载器热重载打断请求后等待新代就绪并重试成功；首包前 terminated 同账号 6 次后内部切号成功；200 后无分片即断流内部重试同账号成功。
- [x] 429/402 立即休息 30 分钟换号；5xx 同账号 6 次后休息换号；400 上下文超限不重试不换号并保留 `CONTEXT_WINDOW_EXCEEDED`；多语言上下文超限措辞识别通过。
- [x] 无头 Chrome：④ 账号胶囊只显示数值（不含窗口名/「正常」），悬停 120ms 出现黑色 tooltip（portal 到 body，位于胶囊上方，模拟 composerSeat 裁剪下仍可见），点击打开白色详情卡片（portal、进度条、明细、元信息、不超视口），Escape 关闭并还焦点，点外部关闭。
- [x] 无头 Chrome：⑤ 导出弹窗按 provider 分组默认全选、取消勾选单个账号后已选 1/2、导出请求只带选中 key、触发 `cuckoo-magpie-accounts-YYYY-MM-DD.json` blob 下载、页面提示凭据敏感；导入弹窗粘贴内容→校验并预览（preview:true，展示可新增/已存在/逐账号状态）→确认导入（preview:false，结果与备份提示）。
- [x] 无头 Chrome：⑥ 账号详情弹窗额度紧凑化：8 个额度格子（2 账号 × 4 窗口），3 列一行（grid 3 列 249px），格子高约 26px，进度条高 4px，无横向溢出。
- [x] 真实 service：⑦ 热重载期间旧一代 refresh 转交当前一代，新安装 provider 出现在 providers；真实 MagpieService + loader-host 启动加载正常。
- [x] 真实 service + routes + HTTP：导出只含勾选账号、未选中账号凭据不出现、oauth 全字段保留；导入预览不写盘、确认只追加缺失并备份、重复导入幂等不再备份；响应不回显凭据。
- [x] 只读加载真实已安装 4 个社区插件包：全部可加载、11 个 provider 通用结构齐全、未登录 models 安全返回、日志不含凭据。
- [x] 无头 Chrome：添加账号弹窗登录方式 labels 中文优先/英文翻译；password prompt 渲染为 `type=password` 输入框。
- [x] 原有 `node --test scripts/test-magpie-*.mjs` 108/108 通过；本次新增 `scripts/acceptance/` 9 个可复用脚本全部通过；未改动真实 `~/.dsh` / `~/.config/magpie` 数据；未修改主 worktree；未 push/合并 dev。
- [ ] 实时 DSH 桌面窗口内的最终真实验收（真实账号/插件数据、宿主真实状态栏与 composer 容器、真实深色主题观感）仍由 lead 在主实例完成（本次为隔离环境，不触碰真实 profile）。

## 验收结果

| 场景 | 结论 | 证据 |
| --- | --- | --- |
| ① 流式中途 terminated（HTTP 200 已返回） | 通过 | `stream-real-loader.mjs`：`code=MAGPIE_STREAM_RETRY msg=terminated`；chunks=`block-start,reasoning-delta`（无 finish）；重跑后 `text=hello from A`，仅 2 次上游命中均 token-a。 |
| ② 仅 reasoning 无正文空响应 | 通过 | `stream-real-loader.mjs`：首轮 `MAGPIE_STREAM_RETRY`；DSH 重试 6 次后第 7 次切 B，`attempts=7 text=hello from B`，命中序列 `AAAAAAB`；单账号 6 次后 `EMPTY_RESPONSE`。 |
| ③ 加载器热重载打断请求 | 通过 | `stream-real-loader.mjs`：旧 host stop → 新 host spawn/load/ready 后重试成功 `text=hello from A`；`handoff-real-service.mjs`：旧一代 refresh 转交当前一代，providers=`acme,beta`。 |
| ④ 账号胶囊（数值/悬停/卡片/Escape/点外部/不裁剪） | 通过 | `ui-headless.mjs` 9/9：pill innerText 为账号名+数值（无窗口名/正常）；tooltip parent=BODY、rect y=617 在胶囊 y=671 上方、可见；卡片 parent=BODY、progress=100、rect 在 1280×800 内；Escape 关闭且焦点回胶囊；点外部关闭。 |
| ⑤ 账号导出/导入（勾选/下载/预览/确认/追加/幂等） | 通过 | `ui-magpie-view.mjs` 15/15 + `export-real-e2e.mjs` 12/12：取消勾选后请求 keys=`[acme]`；下载 blob 文件名正确；导出内容不含未选账号凭据；预览 imported=1/existing=1 不写盘；确认备份 1 份、已有令牌保留；二次导入 imported=0、不再备份。 |
| ⑥ 账号详情额度紧凑化 | 通过 | `ui-magpie-view.mjs`：详情弹窗默认折叠用量（账号行前 2 个 `.cuckoo-detail-ring` 进度环、0 个明细格）；点「显示用量」展开后 8 个 `.cuckoo-usage-cell`，grid 3 列 `254.656px 254.672px 254.672px`，格子高 26.14px，进度条高 4px；高级设置页签只在插件声明 `auth.options` 时出现（mock provider 无 options，故只断言账号/模型页签）。 |
| ⑦ 热重载期间安装插件后 provider 刷新交接 | 通过 | `handoff-real-service.mjs`：providers=`acme,beta`，installed 两项。 |
| 429/402/5xx/上下文超限/首包前断流 | 通过 | `http-status-e2e.mjs` 5/5、`prehead-e2e.mjs` 2/2。 |
| 真实已安装插件只读加载 | 通过 | `real-plugins-readonly.mjs` 16/16：4 个包加载成功，11 个 provider，未登录 models 安全返回，日志无凭据。 |
| 密码登录框 / 登录方式 labels | 通过 | `ui-magpie-view.mjs`：`inputs=[{type:password}]`；labels 显示「API 密钥（API Key）」「使用 Acme AI 登录（OAuth 登录）」。 |

## 发现的问题与修复

本次隔离验收未发现需要修改源码的真实 bug；验收过程中遇到的环境/脚本问题均属于测试基础设施：

- 无头 Chrome harness 最初把内联脚本放在 `<head>`（`document.body` 尚未创建）且误用 `React.createRoot`，改为脚本放 `<body>` 末尾并使用 `ReactDOMClient.createRoot` 后通过。
- Astryx `Dialog` 渲染为原生 `<dialog class="astryx-dialog">` 而非 `role=dialog`，验收选择器已相应调整（不影响产品代码）。
- 验收脚本的「正在读取账号列表」文字来自 Astryx 弹窗隐藏 live region（`data-astryx-modal-live-region`，1px 视觉隐藏），非可见残留，属测试断言误读。
- 多语言上下文超限测试中自造的「最大上下文长度超出」不在 `CONTEXT_OVERFLOW` 词表内；已改用实际词表覆盖的中英文措辞（`输入内容超长`、`提示词长度超出限制` 等），未发现与本批改动相关的真实缺口。

## 未覆盖风险与建议

- 未在实时 DSH 桌面窗口内用真实账号/真实深色主题/真实 composer 容器做最终目视验收（按约束不动主实例与真实 profile）；建议 lead 在主实例做一次深色主题与真实上下文圆环旁的位置观感确认。
- 真实上游 SSE 断流/空响应用本地 HTTP server 模拟；真实厂商网关的措辞/分片边界仍以线上日志为准。
- 无头 Chrome 验收用 `client/client.js` + 本地 mock 路由，不覆盖宿主真实模块加载器的 `require("react")` 共享实例与宿主侧栏集成；已在 harness 中以 `__ModuleLoader__` + `entry.apply` 模拟 slot 注册。
- 验收脚本 `scripts/acceptance/*.mjs` 依赖本机 Chrome/Edge 做 UI 两项；无浏览器时会自动跳过并提示（CI 可设 `CHROME_PATH`）。
- 2026-12-29 合并 `261229-d3t4il`（服务商详情页签与用量折叠）后，`ui-magpie-view.mjs` 的详情断言已适配新交互：默认折叠态只断言进度环与「显示用量」入口，点击展开后再断言 8 个额度格/3 列/4px 细条（16/16 通过）。合并后其余验收脚本（6 个 node 脚本 + `ui-headless.mjs` 9/9）也全部通过。

发布：0.0.20
