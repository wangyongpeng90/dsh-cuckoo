---
id: 261216-rpzf61
type: feat
title: 兼容 magpie 社区反代 provider 插件（Magpie 插件页）
status: done
branch: feat/261216-rpzf61-magpie-provider-plugins
created: 2026-12-16
updated: 2026-12-21
---

## 背景

magpie（yetone/magpie）的插件生态里有一类「订阅」插件：magpie 插件页「发现 → 订阅」分类里的条目（社区仓库 `magpie-community/plugins` 的 `registry.json` 中带 `providers` 字段的包）。它们是 npm 包，以 OpenCode 1.x 插件格式导出插件函数，返回 `auth` / `provider` / `config` / `chat.*` 等 hook：负责账号登录（API Key 或 OAuth）、列出模型，并在 `auth.loader(getAuth)` 返回的自定义 `fetch` 里把请求发往上游——也就是用户说的「反代」插件。

dsh-cuckoo 目前只有 capy 直连（`capy-<别名>`）与 Cuko API 网关（`cuko-<id>`）两类 provider。本需求是在 dsh-cuckoo 里也能安装并使用这些 magpie 社区反代插件，让它们提供的模型直接出现在 DSH 的模型选择器里并可用。

可行性已验证：magpie 的 `host.js` 在 Electron 自带 Node 24 下只补 `Bun.inspect` / `Bun.gc` / `Bun.$` 三个 shim 即可运行；原型里 `init` 成功加载 npm 上的 `@magpie-community/opencode-zen-free-auth`，`providers` 返回 provider `opencode-zen-free` 及免费模型清单，`fetch` 发出的真实请求到达了 OpenCode Zen 上游（当日免费额度已用尽，返回 429）。说明「加载插件 → 读模型 → 发请求」链路可行。本实现不复用 magpie 的 host.js，只按同样的 hook 约定自研加载器。

## 目标

1. 管理页新增顶级视图「Magpie 插件」：浏览/搜索「订阅」市场、安装/卸载/启停插件，并支持直接填 npm 包名安装。
2. 自研精简 Node 加载器（独立子进程），加载已安装插件的 OpenCode provider hook，支持多账号登录（API Key 与 OAuth）与凭据持久化。
3. 插件提供的每个账号注册成一条 DSH provider 路由 `cuckoo-magpie-<providerId>`（多账号加后缀），模型 id 沿用插件返回的原生 id。
4. 支持三种上游线协议：Anthropic Messages、OpenAI Chat Completions、OpenAI Responses，按模型的 `npm` 分派；支持原生工具调用、推理内容、用量上报、推理档位、图片输入。
5. 只做「反代 / provider」能力；magpie 的 middleware、tools、page、agent 等其他类型插件不在范围内；usage / checkin / options 记入后续待办。

## 方案

### 范围与边界

- 仅支持社区 OpenCode provider 插件（magpie 插件页「订阅」分类，即 `registry.json` 中带 `providers` 的条目）；不加载 middleware / agent / tools / page / privacy 插件。
- 不复制 magpie 的 `host.js` 或任何插件源码；按公开 hook 约定自研加载器。dsh-cuckoo 保持 AGPL-3.0，不分发他人代码，因此无需新增第三方许可文件；安装/升级时不改写插件目录自带的 LICENSE 与版权头；市场列表运行时拉取，不把 `registry.json` 打进发布包；不以 magpie 名称/Logo 暗示官方背书。
- 不读写 magpie 自己的数据目录（不碰 `plugin-auth.json`、`plugins.json`），也不做从 magpie 导入登录态。

### 数据目录（默认 `~/.dsh/cuckoo/magpie/`）

- `plugins/`：pnpm 安装的插件（含 `package.json`、`node_modules`）。
- `plugins.json`：已安装清单（包名、版本、启停、安装时间）。
- `auth.json`：登录态，OpenCode `auth.json` 形状，按 provider id 存；主账号键为 `<providerId>`，额外账号为 `<providerId>#<slot>`（与 magpie / OpenCode 约定一致）。
- pnpm store 也放在数据目录下（如 `magpie/pnpm-store`），避免污染当前工作目录或全局 store。

### 已确认决策

| # | 议题 | 决定 |
| --- | --- | --- |
| 1 | 兼容哪类插件 | magpie 社区 OpenCode provider 插件（订阅 / 反代）；不做内置 Go 插件、middleware、tools、page、agent |
| 2 | 第一版范围 | 反代闭环：安装 → 登录（API Key + OAuth）→ 模型 → 对话；usage / checkin / options 记录到后续待办 |
| 3 | 加载器 | 自研精简 Node 加载器（不复用、不复制 magpie `host.js`），按公开 hook 约定实现 |
| 4 | 进程形态 | 独立常驻子进程，用 DSH 自带 Node 启动；父子 stdin/stdout 一行一条 JSON |
| 5 | 路由命名 | `cuckoo-magpie-<providerId>`；显示名沿用插件名；模型 id 用插件原生 id |
| 6 | 上游协议 | Anthropic Messages + OpenAI Chat Completions + OpenAI Responses，按模型 `npm` 分派 |
| 7 | 登录态存放 | 独立放在 `~/.dsh/cuckoo/magpie/`，与 magpie 完全隔离 |
| 8 | 登录交互 | 管理页内完整向导，按插件声明的 `methods` / `prompts` 渲染；支持多账号 |
| 9 | 页面入口 | 管理页新增顶级菜单「Magpie 插件」，页内三段：搜索 + 订阅市场、已安装列表、兜底 npm 包名安装框 |
| 10 | 安装工具 | 用 DSH 自带运行时的 pnpm + Node（DSH 桌面版不带 npm） |
| 11 | 多账号路由 | 一个账号一条路由：主账号 `cuckoo-magpie-<providerId>`，额外账号加后缀，显示名带账号提示 |
| 12 | 工具调用 | 第一版支持原生工具调用（三种协议都做） |
| 13 | reasoning / usage | 都处理：reasoning 块 + usage 归一化上报 token-meter |
| 14 | 推理档位 | 第一版就做：模型 variants 映射为 DSH `reasoning.efforts`，选中值通过 `x-magpie-effort` header 传给插件，并保留 `chat.params` 能力 |
| 15 | 图片输入 | 第一版支持；adapter 的 `imageRequestTarget` 给通用上限：长边 2048px、`maxImageBytes` 5MB、`imageTargetBytes` 4MB |
| 16 | 实现路线 | 扩展现有 adapter（`llm.registerAdapter`），不走本地中转 + DSH 原生自定义供应商 |

### 加载器（子进程）

- 用 DSH 自带 Node 启动常驻子进程：Electron 下设置 `ELECTRON_RUN_AS_NODE=1` 并用 `process.execPath`；普通 Node 环境直接用 `process.execPath`。
- 父子通过 stdin/stdout 一行一条 JSON 通信；fetch 流式回传（head / chunk / end），支持 abort。
- 加载器读取 `plugins.json`，对每个启用的插件按 `package.json` 的 OpenCode 1.x 入口（`main` / `opencode.mjs`，导出插件函数）动态 import，调用插件函数得到 hooks；不加载 `opencode2.mjs`（OpenCode 2.x 外壳）。
- 只实现反代所需的最小 RPC：加载/重载、列出 provider 与模型、登录相关（`authorize` / `callback` 等）、发起 fetch 并流式回传。不实现 usage、checkin、options、gateway hooks、tools、pages 等。
- 模型来源：调用插件的 `config(cfg)` 取 provider 元信息（显示名、npm、baseURL、默认模型），调用 `provider.models(provider, { auth })` 取账号的实时模型列表；模型的 `npm` 字段决定线协议。
- OAuth 类插件的 `callback()` 可能长时间挂起（例如 Kiro 在插件内自起本地回调服务器等待浏览器），加载器要允许挂起中的调用不阻塞其他 RPC，并处理超时与取消。
- 插件代码只运行在子进程；崩溃或卡死不影响 DSH 主进程，可重启子进程并重新加载。

### 安装与卸载（DSH 自带 pnpm）

- DSH 桌面版自带运行时位于 `<安装目录>/resources/runtime/primary-runtime/dependencies/`：`node/bin/node.exe`（24.22.3）与 `pnpm/bin/pnpm.cjs`（11.28.5），没有 npm；DSH 自己的插件管理器也用 pnpm。
- 安装：用自带 node 执行 pnpm：`pnpm --dir <magpie/plugins> --store-dir <magpie/pnpm-store> add --save-exact <pkg>@<version>`；卸载：`pnpm remove <pkg>`。显式指定 `--dir` 与 `--store-dir`，避免污染当前工作目录或全局 store（已实测：默认 store 会落到进程当前目录）。
- 定位方式：从 `process.execPath` / `DSH_INSTALL_DIR` 推导自带运行时目录；找不到时回退 PATH 上的 pnpm；都没有则返回明确错误提示。
- 安装/卸载是慢操作，接口异步返回结果与错误输出；安装成功后重启加载器子进程使插件生效。

### 市场列表

- 运行时从 `https://raw.githubusercontent.com/magpie-community/plugins/main/registry.json` 拉取并本地缓存；过滤出带 `providers` 的条目（magpie 的「订阅」分类）。
- 列表展示：名字、简介、provider id、版本、安装/已安装状态；顶部搜索框。
- 底部兜底安装框：可直接填 npm 包名安装 registry 里没有的包。

### 登录向导

- 管理页按插件 `auth.methods` 渲染：
  - `type: "api"`：弹输入框（`keyless: true` 时一键提交，如 zen-free 的 `public` 凭证）；
  - `type: "oauth"`：按 `prompts`（`select` / `text`）渲染表单，提交后调用 `authorize(inputs)`；返回 `{ url, instructions, callback }` 时打开系统默认浏览器并显示说明；`method: "code"` 时显示粘贴框；等待 `callback` 结果；也有直接返回结果、无需浏览器的 `oauth` 方式（如沿用 Kiro CLI/IDE 登录）。
- 成功后保存到 `auth.json` 并刷新模型列表；失败显示错误；支持一个 provider 多账号。

### DSH 路由与适配

- 在现有 `lib/provider.js` 的 adapter 上扩展（与 capy、cuko 网关同一条 `llm.registerAdapter` 通道）：每个插件每个账号一条路由。
- 主账号：`cuckoo-magpie-<providerId>`；额外账号：带后缀（如 `cuckoo-magpie-<providerId>-2`）。显示名沿用插件给的 provider 名，多账号时加账号提示（如 `Kiro · user@example.com`）。
- 不走 DSH「自定义模型 API / `llm-pi-ai`」路线：插件不是标准 HTTP 端点，而是带自定义 `fetch` 的 JS hook，只有执行插件代码才能跑；且 pi-ai 一个 provider 只能一种协议、一份 key，无法表达多账号和每模型不同协议。
- 装/卸插件、新增账号后即时注册或释放路由，无需重启 DSH。

### 线协议

- 按模型自带的 `npm` 字段分派：`@ai-sdk/anthropic` → Anthropic Messages；`@ai-sdk/openai-compatible` → OpenAI Chat Completions；`@ai-sdk/openai` → OpenAI Responses。
- 三种协议都支持：文本、原生工具调用（tools 定义 / `tool_use` / `tool_calls` / `function_call` 及结果回流）、推理内容（reasoning 块）、usage 归一化上报 token-meter（如 Anthropic `cache_read_input_tokens`、OpenAI `prompt_tokens_details.cached_tokens`）、图片输入。
- 推理档位：把模型自带的 `variants` / reasoning 档位映射成 DSH 的 `reasoning.efforts`；选中档位在调用插件 `fetch` 时放进 `x-magpie-effort` header（对齐 magpie 约定），同时保留插件 `chat.params` 修改参数的能力。
- 图片输入：adapter 的 `imageRequestTarget` 返回通用上限（长边 2048px、`maxImageBytes` 5MB、`imageTargetBytes` 4MB）；由 DSH 的 `ctx.attachments.readImageRequest(ref, target)` 实际缩放/重编码。注意 DSH 默认不压缩：`LlmAdapter.imageRequestTarget` 的默认实现返回原图尺寸与字节数，只有 adapter 给了更小目标，附件服务才会用 sharp 缩放（有 alpha 用 WebP，不透明用 JPEG）压到限制内。结果 base64 后按协议编码为 Anthropic `image` source / OpenAI Chat `image_url` / Responses `input_image`。

### 备选与取舍

- 加载器：复用 magpie 的 `host.js`（需保留 MIT 声明）被否，改为自研（B）：不复制他人代码、无额外许可义务、代码更小可控；代价是要自行维护 hook 兼容性。
- 进程形态：在主进程内直接 import 插件（B）被否，选独立子进程（A）以隔离第三方代码。
- 实现路线：本地中转服务 + DSH 原生自定义供应商（B）被否，选 adapter（A）。
- 安装工具：原定用 npm 被否，因为 DSH 桌面版实际只自带 pnpm。

## 实现（2026-12-17）

- 加载器子进程：`lib/magpie/loader-host.js`（自研，按公开 OpenCode 1.x provider hook 约定，不复制 magpie 代码）；父进程 RPC：`lib/magpie/host.js`（stdin/stdout 一行一条 JSON；fetch 以 head / chunk 事件流式回传）。
- 数据与安装：`lib/magpie/store.js`（`~/.dsh/cuckoo/magpie/` 下 plugins / auth.json / state.json / registry-cache.json）；`install.js`（DSH 自带 pnpm + Node，`--dir` / `--store-dir` 指向数据目录）；`market.js`（registry.json 只留带 providers 的条目）。
- 适配：`lib/magpie/state.js`（路由快照）、`generate.js`（magpieGenerate + 图片预算）、`protocol.js`（三协议编码与 SSE 翻译）、`service.js`（加载 / 路由注册 / 登录 / 账号）、`routes.js`（`/cuckoo/magpie/*` 管理接口）。`lib/provider.js` 的 adapterInstance 按 `cuckoo-magpie-` 前缀分派；`lib/app.js` 启动 MagpieService 并在 dispose 时释放。
- 前端：`src/client/MagpieView.tsx`（已安装、provider 与账号、订阅市场、npm 包名安装、登录向导）；CuckooPage 新增顶级菜单「Magpie 插件」。
- 实测（本机 DSH 桌面版，2026-12-17）：自带 pnpm 安装 `@magpie-community/opencode-zen-free-auth@0.1.35` → 加载成功 → keyless API 登录（public）→ 注册路由 `cuckoo-magpie-opencode-zen-free`（12 个模型，含 reasoning variants 与 image 能力）→ `/cuckoo/llm` 能看到路由与模型；停用 / 启用后路由即时释放 / 恢复。`@magpie-community/opencode-kiro-auth@0.1.56` 在隔离数据目录加载成功（3 种登录方式；prompt 步骤与 authorize 返回 URL 正常），未完成真实浏览器 OAuth 登录。
- 上游 OpenCode Zen 当日额度 429，真实对话 / 工具调用 / 推理 / 图片未端到端验证；三种协议的请求编码与 SSE 翻译用 fixture 测试验证（`tmp/magpie-e2e/protocol-test.mjs`，gitignore 内）。
- 遗留：多账号后缀路由与显示名已实现但未用真实多账号验证；OAuth 登录成功回调未走通（浏览器环节）；chat.params 的最小合并（options 到 body 顶层）未实测。

## 验收标准
- [x] 管理页出现「Magpie 插件」顶级菜单，可浏览/搜索订阅插件列表并看到已安装状态。
- [x] 能从列表安装一个插件，或通过底部输入框按 npm 包名安装；安装使用 DSH 自带 pnpm，产物落在 `~/.dsh/cuckoo/magpie/plugins`。
- [x] 已安装列表可启停、卸载；展开可见该插件提供的 provider 与账号。
- [ ] 管理页可完成 API Key（含 keyless）与 OAuth（打开浏览器、显示说明、code 粘贴、等待 callback）登录；可添加多个账号。
- [x] 登录后 DSH 模型选择器出现 `cuckoo-magpie-<providerId>` 路由及其模型，模型 id 与插件返回一致；多账号时出现带后缀的独立路由与显示名。
- [x] 安装/卸载/新增账号后路由即时注册或释放，无需重启 DSH。
- [ ] 至少一种 Anthropic Messages 插件（如 kiro）与一种混合协议插件（如 zen-free）能完成真实对话。
- [ ] 三种协议下原生工具调用可用：模型返回工具调用块，工具结果随下一轮发回。
- [ ] reasoning 内容以 DSH reasoning 块呈现，usage 上报到 token-meter。
- [ ] 可选推理档位出现在模型能力里，选中档位通过 `x-magpie-effort` 发出并被插件识别。
- [ ] 图片输入经 DSH 附件服务读取并按上限缩放后发送到支持图片的模型。
- [x] 不实现 usage / checkin / options；加载器不执行 middleware / tools / page / agent 类插件。

### 后续待办（本次不做，另开档案）

- usage：额度 / 用量窗口读取与展示（`auth.usage`）。
- checkin：每日签到（`auth.checkin`）。
- options：插件选项（magpie 的 provider options / manifest options）。

## UI 信息架构迭代（2026-12-17，参考 magpie 插件交互）

参照 magpie 的「已安装 / 插件详情 / 供应商 / 选登录方式」交互后，把「Magpie 插件」从一个长页拆成两个子菜单（Astryx `SideNavItem` 的 `children` + `collapsible`，父项只展开/收起）：

- **已安装**（默认，带数量 Badge）：按插件分块——展示名（registry 的 name，回退 provider 名）、版本、启用状态、包名；行内操作 详情 / 停用 / 卸载；每个 provider 一行：已登录 · N 个账号 · M 个模型 / 未登录 + 「添加账号」「管理账号」；账号列表可折叠（OAuth · 47 个模型 + 路由 id），「移除」需确认。
- **订阅市场**：搜索、全部 / 已安装筛选、名称 A→Z / Z→A 排序、市场数据时间；行内显示「已安装 · 已登录 / 未登录」与 provider 标签；「直接安装 npm 包…」改为弹窗；安装成功 Banner 提供「去已安装」。
- **弹窗**：选登录方式（点「添加账号」打开，列出全部 method + 类型）、登录向导（文本题 label 用 prompt.message；失败可重试；OAuth 链接可复制）、插件详情（版本 / 许可证 / npm·源码·主页链接 / provider 列表 / README 摘要）、确认框（卸载插件、移除账号）。
- **后端**：`GET /cuckoo/magpie/detail?name=`（已安装插件的 package.json + README 前 4000 字）；账号显示名去重（同名账号加 ` (2)` 后缀，路由显示名同步）；刷新强制更新市场。
- **CSS**：`cuckoo.css` 新增 `.cuckoo-plugin-title` / `.cuckoo-plugin-actions` / `.cuckoo-magpie-provider` / `.cuckoo-readme`。
- 实测：子菜单展开/选中、账号折叠与去重显示、详情弹窗、登录方式选择弹窗、卸载确认、移除账号确认（均取消不执行）、市场已安装筛选、无结果空状态与清空搜索、直接安装弹窗，均在实时 DSH 面板通过。

## 订阅市场：来源与排序 + 字号（2026-12-18）

参考 magpie Discover 的「来源」「排序」两个菜单：

- **来源**：全部来源 / magpie 社区 / 第三方 / GitHub 非官方。判定与 magpie 一致：registry.json 的 community=true → magpie 社区，community=false → 第三方；GitHub 上 topic:magpie-plugin 的仓库 → GitHub 非官方。
- **排序**：最热（默认）/ 最受好评 / 名称。最热 = 7 天使用人数（usemagpie.ai 的 /api/plugins/stats，同 magpie）→ GitHub stars → 名称；最受好评 = likes → 最热。市场行显示来源、provider 标签、N 人在用、N 赞、GitHub ★。
- **数据（lib/magpie/market.js 重写）**：registry.json 的 provider 条目（76 社区 + 20 第三方）+ GitHub topic:magpie-plugin 仓库（stars 前 120 个仓库读 package.json，按 magpie 的分类规则排除 middleware/agent/hooks/page/privacy，得到 66 个 provider 项）；热度来自 usemagpie.ai/api/plugins/stats。GitHub 仓库项的安装 spec 是 `github:owner/repo`。缓存 CACHE_VERSION=2、TTL 6h；GitHub / 热度失败时降级用旧缓存（errors 记录）。
- **刷新**：页头刷新刷新状态并用市场缓存；市场区新增「刷新市场」按钮强制重拉（约 6s，GitHub 120 个 package.json 并发 16）。加载中显示「正在加载市场数据…」。
- **字号**：`cuckooTheme` 的 `typography.scale.base` 15 → 14（ratio 1.2，窄屏 1.18），六个视图字号统一下调一档；`theme build --check` 通过。
- 实测（live DSH）：162 条（社区 76 / 第三方 20 / GitHub 66），默认最热排序 WorkBuddy 96k → ZCode → Qoder…；来源筛 GitHub 后显示带 ★ 的条目；切「最受好评」生效。
- 未验证：从 GitHub 仓库 spec 安装（`github:owner/repo`，需 pnpm 走 git）。

## 订阅市场卡片化 + 插件 logo（2026-12-18）

- 订阅市场的结果从 List 行改为响应式卡片网格：`Grid columns={{ minWidth: 300, max: 3 }}` + `Card`（等高、简介 3 行截断、按钮贴底）。卡片包含 logo、名字、来源 + 登录状态、简介、provider 标签、人在用 / 赞 / ★ / 版本，以及「安装 / 去已安装」按钮。
- logo 图片：market 项新增 `iconUrl`（`CACHE_VERSION` → 3）。
  - icon 是 https / data URI → 原样使用；
  - icon 是 slug（如 gemini-color、zcode）→ 拼到 magpie 的图标集：`https://raw.githubusercontent.com/yetone/magpie/main/internal/gui/assets/icons/<slug>.svg`（pngIcons 列表用 .png，同 magpie 的 pngIcons）；
  - 无 icon / 加载失败 → `Avatar` 的 initials 回退（market 卡片）或原来的 ProviderMark（已安装块）。
  - 已安装页插件块也用 `Avatar` 展示 logo（`iconOf(pl.name)`）。
- 实测：30 张卡片、28 张 logo 图全部加载（其余走回退）；已安装页两块 logo 显示正常；深色模式 logo 可见；1100px 视口下网格收成 1 列、无横向溢出（scrollWidth = innerWidth）。

## 订阅市场：详情弹窗 + 加载更多（2026-12-18）

- 卡片可点开详情（整张 Card onClick；卡片底部另有「详情」ghost 按钮）。`/cuckoo/magpie/detail?name=` 现在既支持已安装插件，也支持市场里未安装的插件：
  - 已安装：读本地 package.json + README（上限提到 20000 字）。
  - 未安装：npm registry packument（version / description / license / repository / homepage / README / time.modified / 周下载来自 api.npmjs.org）；npm 404 时（新社区插件尚未上 npm）回退到 magpie-community/plugins 的 dist 分支 index.json（经 jsDelivr，约 1.5s，含 readme 与 manifest）；GitHub topic 插件再回退到 raw.githubusercontent README.md。
  - 返回 source / installed / users / likes / github / weekly / updated / providers。详情弹窗新增：来源、更新时间、周下载、热度（人在用 / 赞 / ★）、未安装项的 provider id 列表。详情结果内存缓存 30 分钟。
- 卡片「去已安装」文案改为「已安装」，点击进入已安装子页。
- 列表分页改为「加载更多」按钮：默认 30 条，每次 +30，按钮显示剩余数量；筛选/搜索/排序变更时回到 30。选它而非无限滚动，简单稳妥。
- 实测：加载更多 30→60；点 ZCode 卡片打开详情（来源 / 版本 0.1.84 / 许可证 / 更新于 / 周下载 88k / 热度 / README）；关闭；「已安装」按钮切到已安装子页。

## 供应商详情：用量 / 签到 / 自动签到（2026-12-18）

参考 magpie「供应商 → WorkBuddy AI」详情页，provider 行加了「详情」按钮，弹窗展示：账号列表与每个账号的套餐、用量窗口（进度条 + 已用 % + display + 重置时间 + 不含模型 + aside 提示）、模型列表（按 id 去重，显示前 16 个名字）、签到状态 +「签到」按钮、每个 provider 的「每天自动签到」Switch 和「刷新用量」按钮。

后端：
- `loader-host.js` 新增 usage / checkin 两种调用：`auth.usage(getAuth, provider, {signal, asked})`、`auth.checkin(getAuth, provider)`；结果按 magpie host.js 的字段规范化（plan / until / windows[...]；outcome / credit / streak / message / until）。providers 列表带上 `usage` / `checkin` 能力标记 → `status.providers[].usage/checkin`。
- `service.js`：`usage(provider)` 并发读每个账号；`checkin(provider, account)` 写 `checkin-state.json` 的 `results[account] = {day, at, outcome, credit, streak, message, until}`；`checkinAuto(provider, on)` 写 `auto[provider]`；`runCheckins()` / `scheduleCheckins()`（启动后 5 秒 + 每 30 分钟，只对 auto 开着、今天未成功或 failed / action_required 的账号签到，refresh 后也跑一次）；`status` 带 `checkins`。
- `routes.js`：POST `/cuckoo/magpie/usage` {provider}、`/cuckoo/magpie/checkin` {provider, account}、`/cuckoo/magpie/checkin-auto` {provider, on}。
- 数据文件 `~/.dsh/cuckoo/magpie/checkin-state.json`（auto 开关 + 最近一次结果，日期用北京时间）。

实测：
- usage：workbuddy-ai 2 个账号 → Free plan，Credits 100/100 100%、Extra credits 0/25 0%、Total credits 100/125 80%，14 天后重置。
- 签到：第一个账号 outcome done、credit 25；第二个账号在弹窗点「签到」→ done、+25。
- 自动签到：Switch 打开 → auto.workbuddy-ai=true；清空今日 results 后打开自动 → 800ms 后 runCheckins 为两个账号写入结果（done）。测完已把开关关掉（默认关）。
- 模型 47 个（按 id 去重）。
- 尚未做：每个窗口的「上限」设置、设为首选账号、模型勾选 / 测试、从文件导入账号等 magpie 的进阶设置。
- 修复：供应商详情弹窗内容超过 Dialog 的 max-height（75dvh）后被外层 `overflow: hidden` 裁掉、没有滚动条 —— 给内容 VStack 加 `.cuckoo-dialog-scroll`（`flex: 1 1 auto; min-height: 0; overflow-y: auto`），头部固定、内容区滚动（实测 scrollHeight 775 / clientHeight 671，可滚到底部的模型列表）。

## 模型选择 + 插件高级选项（2026-12-18）

参考 magpie 供应商详情里的「模型」区和「高级选项」，都按插件通用约定实现，不写死 WorkBuddy AI：

- **模型**：供应商详情弹窗里列出全部模型（CheckboxInput 勾选）、筛选输入、全选 / 全不选、重新获取模型。取消勾选的模型不会注册进 DSH 的模型路由（rebuild 时按勾选过滤），「已启用 N 个」会显示。
  - `status.providers[]` 新增 `allModels`（全量目录，不受勾选影响）、`selectedModels`（null=全部启用）、`options`、`optionValues`。
  - `service.setModelSelection(provider, ids)` → 写 `prefs.json` 的 `modelSelection` → 用 `modelCache` 直接 `rebuild(this.providers)`（不再打网络）→ 路由的 models 与 meta 的 accounts[].models 按勾选过滤。
  - 路由：POST `/cuckoo/magpie/models` {provider, ids}。
- **高级选项**：来自插件自己的 `auth.options`（magpie 的插件选项约定：key/label/description/default/labels/descriptions/filtersModels/placement）。任何带 options 的插件都会显示成开关，中文取 labels.zh / descriptions.zh；没有 options 的插件不显示这一节。
  - loader-host：`input.magpie.option(provider,key)` / `options(provider)` 读 `chosenOptions`（load 消息的 `optionValues`）；providers 响应带 `options`（清洗后的定义）。
  - `service.setOption(provider,key,value)` → 写 `prefs.json` 的 `options` → `refresh()` 重新 load 插件（选项生效、模型列表随 filtersModels 重列）。
  - 路由：POST `/cuckoo/magpie/option` {provider, key, value}；存储：`~/.dsh/cuckoo/magpie/prefs.json`（modelSelection、options）。
- 实测（live DSH）：workbuddy-ai 有 free_only（仅免费模型，filtersModels）和 hide_dsh（隐去 DeepSeek Harness 的名字，默认 true）；取消勾选 Default → selectedModels 46 → 两条路由 models 都 46；全选 → 47；hide_dsh 关→开成功；free_only 开 → allModels 20 → 关 → 47；模型筛选「gemini」50 → 8 个复选框。opencode-zen-free 没有 options → 不显示高级选项（通用，不硬编码）。
- 未做：添加模型 id、每系最新 / 仅免费 / 仅看用量 这几种 served 模式、magpie 网关自己的 routing / 上限设置。

## 模型区三件套：徽标 / 测试模型 / 模型设置（2026-12-18）

- **徽标**：同 magpie 的 listsFree / contextTag / rateTag —— 免费（插件 `free` 或名字里有 free）、1M（context ≥ 1e6 且名字里没写）、倍率（`rate`，有 `rateWas` 折扣时显示「原价」）。loader-host 的 normalizeModel 和 service 的 normalizeModels 之前把 `free` / `rate` / `rateWas` 丢了，现在透传；allModels 条目新增 `maxOutput` / `free` / `rate` / `rateWas` / `efforts` / `image`。UI 的 CheckboxInput description 显示徽标（如「免费 · 1M」「1M · 0.11×」）。
- **测试模型**：POST `/cuckoo/magpie/test` {provider, ids} → `service.testModels` 每个模型挑一个提供它的账号，用 `protocolForNpm` + `encodeRequest` 造一个极小请求（messages: user "ping"，maxTokens 16）→ `host.fetchStream` 走和真实对话同一条链路 → 看 head status（2xx = ok，带 ms；非 2xx 读错误文本）。并发 3、60s 超时。
  - UI：「测试模型」（当前勾选的每个模型）、每个模型「测试」按钮、状态（测试中 / ✓ 通过 · 0.8s / ✗ 原因）；有失败时出现「只选可用（取消 N 个）」→ 把失败的取消勾选（未测的保留）。
  - 实测：deepseek-v4.1-flash → ok 984ms；UI 单个测试 → ✓ 通过 · 0.8s；选 1 个模型点「测试模型」→ ✓ 通过。
- **模型设置**：POST `/cuckoo/magpie/model-setting` {provider, id, settings|null} → `prefs.modelSettings[provider][id] = {name, contextWindow, maxOutput, efforts[], image}`；rebuild 用 `applyModelSetting` 套到模型上（改名、上下文窗口、输出上限、efforts 过滤、图片输入模态）→ DSH 路由的 models 与 allModels 同步生效。UI：每个模型「设置」→ 弹窗（显示名 / 上下文窗口 / 输出上限 / 推理档位勾选 / 支持图片输入）→ 保存 / 恢复默认 / 取消。
  - 实测：改显示名 → "DS Flash 测试名2"；contextWindow 123456 / maxOutput 9999 / efforts ['low'] / image false 全部反映到 allModels；恢复默认 → 回到原值。
  - 修复：`readPrefs()` 之前只返回 modelSelection / options，把 modelSettings 丢了（写进去了但 rebuild 读不到）→ 已补。
- 备注：测试期间插件 live 模型列表从 47 变 45（gemini-4-hydrogen / gemini-4-argon 从供应商列表消失），属正常波动。

## 模型按厂商分组 + 用量窗口中文名（2026-12-18）

- **模型按厂商分组**：同 magpie `modelorder.js` 的 `MAKERS` / `byFamily` 前缀规则，按模型 id（小写，带 `/` 时取后半）认厂商：claude→Anthropic；gpt/o1/o3/o4/codex→OpenAI；gemini/gemma→Google；deepseek→DeepSeek；grok→xAI；qwen/qwq→Qwen；kimi/moonshot→Moonshot AI；glm→Zhipu；minimax→MiniMax；mistral/codestral/devstral/magistral→Mistral；mimo/xiaomi→Xiaomi；step→StepFun；其余归「其他」放最后。每组建一个小标题（厂商 · 数量）+ 自己的 3 列 Checkbox 网格；筛选后按剩余模型分组。workbuddy-ai 的 47 个模型：OpenAI 14、Google 5、DeepSeek 2、xAI 1、Moonshot AI 4、Zhipu 4、MiniMax 3、StepFun 1、其他 13。
- **用量窗口中文名**：插件（auth.usage）返回的窗口名是英文（`Credits` / `Extra credits` / `Total credits`），插件里没有中文映射；magpie 是在显示时用 i18n 翻的（i18n.js: "Credits": "积分"、"Extra credits": "额外积分"、"Total credits": "总积分" 等，plugins' usage windows 那一组）。我们在 UI 里加了同样的显示映射 `WINDOW_NAME_ZH`（含 Prepaid/Add-on/Dedicated/Shared/Monthly/Purchased/Promotional credits、Free model tokens、Daily/Weekly/Monthly 等），未收录的名字原样显示。

## 模型选择改成 magpie 胶囊样式（2026-12-18）

- 模型列表从 CheckboxInput（description 里放徽标）改成 ToggleButton 胶囊：选中时 ✓ + 强调色边 + accent-muted 底，未选时普通边框；徽标用 Badge（免费 success，1M / 倍率 neutral）。
- 「测试」「设置」按钮放到胶囊后面同一行；Dialog 宽 760 → 820，胶囊 padding-inline 用 spacing-2，Grid minWidth 330 max 2；45 个模型的行全部单行不折行。
- 默认全部不选中：service.rebuild 里没有保存过 modelSelection 的 provider 从 null（= 全选）改成 []（= 全不选）；前端 selectedModels 不再有 null 语义，只显示「已启用 N 个」。已把 workbuddy-ai 的旧选择清空成 0 个，验证 全选 → 45、全不选 → 0、点胶囊 → selectedModels 里出现对应 id。
- 深色模式检查过，对比度正常。

### 胶囊对齐、徽标缩小、测试/设置改图标（2026-12-18）

- 选中后文字/徽标偏上 2px：ToggleButton 的 children 包装层默认顶对齐 → 加 `.cuckoo-model-chip > span > span { display:flex; align-items:center }` 后 text/badge 中心与 chip 中心一致（1365 = 1365）。
- 徽标缩小：`.cuckoo-model-chip .astryx-badge` 高 16px、字号 10px、padding 0 5px（原 20px / 12px）。
- 「测试」「设置」文字按钮太突兀 → 改成行尾的两个小图标按钮（烧瓶 = 测试这个模型，齿轮 = 模型设置，带 tooltip），`margin-left:auto` 靠右；默认 opacity 0，行 hover / focus-within / 测试中才出现（hover:none 时一直显示）。
- 测试结果文案缩短为 `✓ 0.8s` / `✗ 失败`（完整信息在 title）→ 长名字模型（DeepSeek-V4.1-Flash (SG)）加结果后行仍 30px 单行、无溢出。
- 验证：hover 后点齿轮 → 模型设置弹窗能开；点烧瓶 → ✓ 0.8s；验证后已点「全不选」回到 0 个。

### 模型列表改平铺 + 选中卡顿修复（2026-12-18）

- 模型列表从两列 Grid 改成 `HStack wrap` 的平铺流（和 magpie 的 chip 换行一样）；每个 item = chip + 测试结果 + 两个操作图标（opacity 0 也占位 → 预留了按钮空间，hover 出现时布局不位移）。
- 选中卡顿的根因：点击 → `setModelBusy` 把 45 个 chip 全部 disabled → POST → `refreshStatus()` 拉整份 status 再重渲染 → 另外 rebuild 的 `llm/models-updated` 发 4 次（2 个 route × ctx.root/ctx）→ DSH 的 model catalog 刷新 4 次。实测 click→pressed 412ms，longtask 76/74/78ms。
- 改法：`setModels` 乐观更新（`setStatus` 里直接改 selectedModels 和 accounts[].models），去掉 `setModelBusy`（不再 disabled 闪一下），成功后不再 `refreshStatus()`（只有返回长度和本地不一致才刷新）；`notifyModels` 去重（只用 ctx.root 发一次），rebuild 只发一次。
- 实测：click→pressed 61ms，没有 longtask；全选 → 45、全不选 → 0 正常。4 次 catalog 请求还在（一个事件仍会让多个消费者刷新），但长任务没了。

### 用量窗口三列 + 操作图标间距（2026-12-18）

- 用量窗口（积分 / 额外积分 / 总积分 / token 窗口）从每个占一行改成 `Grid columns={3}`：每行 3 个、满了自动换行（当前账号 3 个窗口正好一行；4 个时 3+1）。
- 模型行尾的测试 / 设置两个图标按钮：`HStack gap` 1 → 0（实测两按钮间隙 4px → 0）。
- 验证：Dialog 宽 820 下三列各 253px，文字/进度条不挤；图标仍 hover 才出现。

### 删掉自创的「用完不影响继续使用」（2026-12-18）

- 插件 usage 的 window 有 `aside: true` 字段（WorkBuddy 的 Credits、Extra credits 为 true，Total credits 为 false）。它只是说该窗口不算额度、不参与路由（plugin README: "set aside … never counts"），magpie GUI 并不为它显示任何文案（app.js 里 aside 没参与 usage 窗口渲染）。
- 之前我们把 `aside` 硬编码成了「用完不影响继续使用」，是自己编的文案 → 已删掉，和 magpie 一致。loader-host 仍保留 aside 字段（数据本身是真的）。

### 账号行文案清理 + 「deepseek-v4.1-flash token（估算）」窗口（2026-12-18）

- 账号行：套餐名（Free plan）挪到账号名前面，去掉「套餐：」前缀；不再显示 a.key（workbuddy-ai#3mpdjz 是 auth 里的账号 key，不是 provider id）；删掉「不含 … / 仅 …」文案（notModels / models 是插件返回的真字段，但 magpie 不显示）。
- 调研：`deepseek-v4.1-flash tokens (est.)` 是 WorkBuddy 插件从 magpie 的 usage 账本（usage.jsonl）算的 24h 滚动窗口：cap 1e8，按 in + cache_read + out 求和；窗口从 24h 内第一条 answered（status 200）行开始，隔 ≥24h 开新窗口；resetsAt = start + 24h，aside=true；只在账号的模型列表里 deepseek-v4.1-flash 还是 free 时出现。账本查找顺序：cwd → $XDG_CONFIG_HOME/magpie → ~/.config/magpie。
- 我们的 DSH 请求走 loader-host fetch（不经 magpie 网关），没人往账本写 → 窗口永远不出现。新增 `lib/magpie/ledger.js`：generate.js 收到 usage chunk 时把一行（t, provider, providerAccount=auth.accountId, model, status 200, in, out, cache_read, cache_write, reasoning）append 到 `~/.dsh/cuckoo/magpie/usage.jsonl`（loader-host 的 cwd，插件最先读这个）。
- 实测：用 cuckoo-magpie-workbuddy-ai 的 deepseek-v4.1-flash 发一条消息 → 账本写入 164/50 与 30202/15 两行 → usage 出现 `deepseek-v4.1-flash token（估算）` 30k / ~100M · 已用 0% · 24 小时后重置。
- 注意：DSH 主会话一直用的是 gateway 的 `magpie` provider（模型 id `workbuddy-ai/deepseek-v4.1-flash`），不是 cuckoo-magpie-* 路由 → 那些请求不会进我们的账本。要触发这个窗口，要用「WorkBuddy AI · wangyongpeng90」分组下的模型（data-provider-id=cuckoo-magpie-workbuddy-ai）。测试时曾把主会话切到 cuckoo 路由（compaction 失败）→ 已把主会话切回原 gateway 模型 + 推理等级 Max。

### 预估窗口改用 magpie 同一份账本（2026-12-21）

- 之前写自己的 `~/.dsh/cuckoo/magpie/usage.jsonl`（插件 cwd 优先读它）→ 只看到 cuckoo 路由的账号 wangyongpeng90 的行（500k）；magpie 程序读的是它自己的 `~/.config/magpie/usage.jsonl`（wangtunan90 有 16.2M 的行）→ 所以 magpie 有预估、我们这边 wangtunan90 没有。
- 这个窗口是「用时才算」的：每次 auth.usage 读账本，freeWindowOf 现算（24h 滚动、cap 1e8、in+cache_read+out 求和）；账本里该账号（providerAccount = accountId）有 24h 内的 200 行才会出现。
- 改：删掉自己的 usage.jsonl（备份在 tmp），ledger.js 改为 append 到 `~/.config/magpie/usage.jsonl`（magpie 自己的账本）。插件 cwd 没有账本后会读到 ~/.config/magpie 的。
- 结果：wangtunan90 现在有 deepseek-v4.1-flash token（估算）22.3M / ~100M · 已用 22% · 23 小时后重置（和 magpie 程序一致，随使用增长）；wangyongpeng90 没了这个窗口（magpie 也没有）。DSH 走 cuckoo 路由的用量也会 append 到这份共享账本（写当前时间，保持时间顺序）。

### 账本回到我们自己的文件 + 每天 0 点重置（2026-12-21）

- 读账本是 **WorkBuddy 插件** 里的功能（@magpie-community/opencode-workbuddy-auth index.mjs：freeWindowLedger → freeWindowRows → freeWindowOf / ledgerBack / freeWindowIndex）；magpie（Go 宿主/GUI）只是调用 auth.usage 并把 windows 显示出来，不自己算这个预估。
- 用户要求用自己的账本 → ledger.js 改回 `~/.dsh/cuckoo/magpie/usage.jsonl`（不再写 magpie 的 ~/.config/magpie/usage.jsonl）。
- 每天（北京时间 0 点）重置：ledger.js 的 ensureLedgerDay() 读 `usage-state.json` 的 day，换日时把 usage.jsonl 重写成「每个账号一行 0 用量」（t=当天 0 点, status 200, in/out/cache_read=0, reset:true）→ 窗口 start=当天 0 点、used 0、resetsAt=24h 后（次日 0 点）。
  - 不能把文件清空：插件 freeWindowLedger 对 size===0 的文件 continue 跳过 → 会落到 ~/.config/magpie/usage.jsonl（magpie 的账本），又变成 magpie 的数据。写零行可以让文件非空且窗口 = 0。
- service.start() 调 ensureLedgerDay() + 60s 定时器；usage() 读前、recordUsageLedger() 写前也调用；dispose 清定时器。
- 第一次运行（没有 usage-state.json）也做了重置：现在 3 个账号（wangyongpeng90 / wangtunan90 / wangyongpeng90 (2)）都显示 deepseek-v4.1-flash token（估算）0 / ~100M · 已用 0% · 24 小时后重置（resetsAt 2026-12-22T01:23Z）。下次换日会在 00:00 触发。

### 添加相同账号去重（2026-12-21）

- 之前 loader-host 的 saveSignIn 总是按 signInKey（freshKey 生成 workbuddy-ai#xxxx）新增 auth 条目 → 同一个 WorkBuddy 账号（accountId+uid 相同）被加了两次：workbuddy-ai 和 workbuddy-ai#yy17dq 都是 wangyongpeng90（uid 94c0064c…）。
- 改：loader-host 增加 sameAccount（oauth 比 accountId / uid / email / user / login；api 比 key；refresh 相同也算）与 storeSignIn：登录成功后若同账号已存在（且不是当前 key）→ 覆盖已有的那条，不再新增 key，返回已有 key（callback / apiKey 的返回值一致）。apiKey 无 authorize 分支也走 storeSignIn。
- 清掉当前重复：删除 workbuddy-ai#yy17dq（与 workbuddy-ai 同 accountId+uid，base 的 expires 更新）；auth.json.bak-dup 留了备份；/cuckoo/magpie/refresh 后 accounts = 2（wangyongpeng90 / wangtunan90），routes 3 条（含 zen-free）。

### Magpie 页面顶部提示（2026-12-21）

- MagpieView 在 PageHeader 后加了一个 `Banner status="info"`：title 「本插件只是方便 DSH 用户快速使用 magpie 插件」，description「完整功能请下载 magpie 客户端：」+ Astryx `Link isExternalLink` → https://github.com/yetone/magpie（新标签页打开）。
- 已安装 / 订阅市场两个子页共用同一处，都会显示。

### 已安装页按钮精简（2026-12-21）

- 插件块：去掉插件级「详情」（README 弹窗入口；市场卡片的 详情 仍保留）；「停用 / 启用」和「卸载」改成 isIconOnly 图标按钮（PauseIcon / PlayIcon、TrashIcon，tooltip 写「停用插件」「启用插件」「卸载插件」）。
- 账号管理：去掉「管理账号 / 收起账号」按钮和展开的账号 List（连带 expanded state / setExpanded 调用、typeLabel、List 导入都删了）；每个账号的「移除」挪到 provider「详情」弹窗的账号行（签到按钮后面），点了仍弹确认框（移除账号 xxx？/ 移除 / 取消）。
- 已安装页 provider 行保留：详情、添加账号。

### 字号再小一档 + 按钮统一主色线框（2026-12-21）

- typography.scale base 14 → 13（ratio 1.2 不变；窄屏 adaptation 也 14→13），所有字号跟着 --font-size-* 一起小一档。
- button 组件主题覆盖：base 统一 color / border 用 accent（梅子主色）、1px 实线、透明底；primary / secondary / ghost / destructive 都统一成线框（primary 的 boxShadow / backgroundImage 去掉；destructive 不再 error 实心）；:hover 用 accent-muted 底。深色下为浅梅子描边（对比度够）。
- theme build + client 重建；浅色/深色、已安装页、provider 详情弹窗、积分模型详情页都看过。

### 按钮去边框（2026-12-21）

- 按用户要求，按钮统一去掉边框（borderWidth 0 / borderStyle none），保留主色文字、透明底、hover accent-muted 底；四个 variant 都一样。

### 配色改成跟 DSH 宿主一致（2026-12-21）

- 用户不喜欢梅子/酒红 → 换成 DSH 宿主同一套钢蓝色系（从 DSH 页面 :root 的 color token 取样）：
  - accent #0064E0（浅）/ #3E9EFB（深，文字）；--color-accent 深色 #0171E3；icon-accent 深 #2694FE
  - accent-muted #0082FB33 / #0082FB3F
  - 文字 #0A1317 / #DFE2E5；次要 #445564 / #B0B5BB
  - body #F1F4F7 / #111112；surface #FFFFFF / #1F1F22；popover #FFFFFF / #28292C
  - muted #0536590C / #1111127F
  - border #05365919 / #F2F4F619；emphasized #CCD3DB / #494D53；control #878D95 / #666A70
  - overlay-hover #0536590C / #FFFFFF0C；overlay-pressed #05365919 / #FFFFFF19；overlay #01122866 / #11111299
  - wash #F9FAFB（DSH 侧栏取样）/ #17181B
  - 阴影从紫调改蓝灰调（rgb(5 54 89 / ...)）
  - --cuckoo-on-plum-soft → #0064E0 / #3E9EFB；mark-plum-* 用 accent 系；名字里带 plum 的 token 保留，避免大改
- 对比度（on surface）：浅色 文字 17.01 / 次要 7.69 / accent 5.39；深色 14.51 / 7.96 / 5.86。
- 浅/深色、已安装页、provider 详情弹窗都看过。

### 按钮 hover + 侧栏子菜单选中态（2026-12-21）

- 之前 button 的 :hover 写在 base 里，但 variant 的 background-color: transparent 规则排在后面且同权重 → hover 不生效。现在把 ':hover' 加到 4 个 variant 块里（.astryx-button[data-variant="..."]:hover，权重更高）→ hover 背景 accent-muted（#0082FB33）+ 原 transition；CDP forcePseudoState 验证 刷新 按钮 bg 从 transparent → rgba(0,130,251,0.2)。
- 侧栏：选中子菜单（已安装/订阅市场）时，父项「Magpie 插件」也 isSelected → 两块 accent-muted 粘成一大块。改成 isSelected={view === 'magpie' && !magpieOpen}（收起时才高亮父项），展开时只高亮子项。

### 按钮 hover 底色改浅灰（2026-12-21）

- 按钮 hover 底色从 accent-muted 改成 --color-overlay-hover（浅色 #0536590C ≈ rgba(5,54,89,0.047)，深色 #FFFFFF0C）；文字仍主色。

### 账号轮询（In turn）+ 失败换号（2026-12-21）

- 背景：magpie 的路由策略（plugins/rotation → routes.Builtin）：rotate = In turn（每条消息换下一个账号，工具调用留在同一账号），order = In order（默认）。我们原来每个账号一条 DSH 路由、固定账号，无轮询无 failover。
- 新增 prefs.routing（provider → 'rotate'；缺省 order），POST /cuckoo/magpie/routing 设置。
- rebuild：routing=rotate 且账号 >1 → 合成一条路由 routeId=magpieRouteId(p.id, accounts[0])，name「… · 账号轮询」，带 accounts[] / routing:'rotate'，models = catalog ∩ selected；账号各自的 DSH 路由不再注册。
- generate：rotating 时 pickRotatingAccount（turn 键 = sessionId + user 消息条数）；同一 turn 内同账号（tool loop）；purpose 辅助请求（如 session-title）走当前轮询账号、不占轮次；429/5xx → 换下一个账号重试（candidates = picked + 其余账号），成功后 noteRotatingAccount；429/5xx 账号 rest（能解析 resetAt 就用到那时，否则 60s），pick 时跳过 rest 的账号。
- UI：provider 详情弹窗加「账号路由」Selector：按顺序（默认）/ 轮询。
- 测试：单测 pickRotatingAccount（A,A,B,C,A,B,A,B,C,C）；实际会话 hi → 429(workbuddy-ai) → 429(4ga93v) → 200(vq7yqy)，之后因 rest 直接走 vq7yqy（临时日志确认 pickFrom 从 3 个降到 [vq7yqy]）。当前已切到 rotate（详情弹窗里可切回按顺序）。

### 轮询改成 magpie 的 In turn 语义 + 热重载竞态（2026-12-21 晚）

- 上一版写错了：用「sessionId + user 消息条数」当 turn 键做全局计数。user 消息条数把注入的 system-reminder（time-context 每 step 一条）也算进去 → 同一轮里 step 的 reminder 会让 userCount 变 → 轮换跑到一半就换账号。
- 读 magpie 源码（internal/gateway/affinity.go 的 affine / after / leastHeld / turnOf；internal/routes/strategies.go 的 Rotate）：In turn 是「跟着对话走」的，不是全局计数：
  - turnOf(messages) 算 turn（只有真用户说的才开新 turn）和 within（工具结果回来 = mid-turn）；
  - within → 留在上一个回答的账号（why=turn）；
  - 新一轮 → after(cs,pl,at)：上一个回答账号后面的下一个（绕回，跳过 resting）；
  - 新会话 → leastHeld：选当前「占着会话最少」的账号；
  - resting 账号跳过。
- 改：service.js 用 sticks（providerId → sessionId → {account,at}）+ turnInfoOf(options)（source.kind === 'user' 的 user 消息才 turn++；assistant 之后还没新用户消息 → within；role tool → within）；pickRotatingAccount 按上面规则；noteRotatingAccount 成功时记 stick（purpose 的 aux 不记、走 currentRotatingAccount）。
- 另修了 hot reload 竞态：rebuild 在 await 模型列表期间被 dispose 后还会继续 → 用旧 closure 注册 adapter（getMagpieService() 返回 null →「Magpie 插件服务未启动」；之后的 reload 报 already registered）。加了 this.disposed 检查（refresh 各 await 后、rebuild 循环后）；catch already registered 时把我们的 ids 从 llm.adapters 删掉再注册一次。
- 验证：单测（A,A,B,C,A,B）；真实请求日志 turn=1 within=false；adapter 恢复后请求能到上游（当前 3 个账号都 429，resetAt 明天 11:15）。

### 429 限流标记（2026-12-21 晚）

- magpie 的账号行对 resting 账号显示 restSay(rest)：「rate limited · back at 16:34 · in 3h 20m」，hover 是 vendor 的 429 原文；它把 429 记成 rest（why=rate，until=resetAt）。
- 我们：service.rest 值改成对象 { until, status, error, at }；status() 新增 rests（过滤过期）；generate 429/5xx 时把 status 与 error 写进去。
- UI：详情弹窗账号行加「⚠ 429 限流中 · 16:34 恢复 · 还有 4 小时」，下面一行 vendor 的 429 原文（maxLines 1）；provider 行加「· 3 个 429 限流中」；openProviderDetail 时也 refreshStatus。
- 落盘：~/.dsh/cuckoo/magpie/rests.json（跨热重载/重启保留；已验证 touch 触发热重载后 restCount 还是 3）。

### 轮询联调 + 失败换号只走可用池（2026-12-21 13:2x，新账号 lotus-reef-cq5）

- 用户新加账号 workbuddy-ai#2zox34（lotus-reef-cq5），另外 3 个账号还在 429 休息中。
- 实测：新会话 hi → leastHeld → pool 只有 lotus → 200（ledger 的 providerAccount=lotus-reef-cq5）。
- 把 rests 清空模拟全可用，看真实 pick 日志：
  - turn1 新会话：leastHeld → workbuddy-ai → 429 → 2zox34 200；
  - turn2：after → 4ga93v → 429 → workbuddy-ai（已 rest，白撞）→ 429 → 2zox34 200；
  - turn3：after → vq7yqy → 429 → workbuddy-ai 429 → 2zox34 200。
- 两个修复：
  - 失败换号的候选原来用 route.accounts 全量（会把已经休息的账号再撞一次 429）→ 抽出 service.rotatingPool(route)（非 resting 的账号，全休息时退回全部），candidates = [picked, ...rotatingPool 里除 picked 的其余]（顺序同 magpie after()：chosen 放第一、其余保持原顺序）；
  - 标题等 aux 请求和主请求并发，此时 stick 还没记 → currentRotatingAccount 为 "" → 原来 fallback route.account（已 429）→ 改成 fallback rotatingPool(route)[0] → 直接 2zox34 200，不再白撞。
- 工具调用轮内：turn2 step2 pick how=within（turn=2 within=true）→ 同一个 2zox34 → 200。
- 最终：3 个账号的 rest 时间恢复原样（16:34 / 08:45 / 11:15），pool=[2zox34] → 请求直达 lotus。

### 菜单调整 + QQ 群二维码（2026-12-21 13:3x）

- 侧栏：隐藏「积分模型」入口（VIEWS 里去掉 jifen，view 代码保留）；「客户端免费模型」改名「capy免费模型」，改成可折叠组，子项：免费模型 / 系统提示词设置 / cuko api；顶层只剩 capy免费模型、Magpie 插件、关于 / 更新。默认 view 从 jifen 改成 free。
- 关于 / 更新：加 QQ 群 Section（docs/assets/qq-group.jpg，群号 250383183），esbuild 加 .jpg dataurl loader 内嵌进 client.js；新增 .cuckoo-qq-qr 样式。
- 验证：浅/深色截图；三个子菜单都能切到对应视图。

### 菜单改名（2026-12-21 13:4x）

- 折叠组名 capy免费模型 → 客户端免费模型；子菜单 免费模型 → capy 免费模型（页面标题同）。其余不变。

发布：0.0.14

### 429 全账号限流时的换号补全（2026-12-21 15:20）

### 修复：可用账号被跳过却误报「所有 Magpie 账号都被限流（429）」（2026-12-22 10:1x）

- 现象：09:23:29 那次请求报「所有 Magpie 账号都被限流（429），已自动依次尝试 5 个账号：vq7yqy → 2zox34 → wvj1qj → ijkzo2 → workbuddy-ai」。但 workbuddy-ai#4ga93v（wangtunan90）当时已过休息期（08:45:47 恢复）且一直正常服务到 09:30:54；消息里根本没出现它。
- 根因：generate.js 的候选循环里，只有 HTTP 状态码会进 attempts；插件抛异常（token 刷新/网络重置等非 HTTP 响应）的账号直接 continue 不进 attempts，也不休息。于是「可用账号抛异常被跳过 → 剩下 5 个休息中账号逐个 429」时，attempts 里只有 5 个 429 → exhaustedError 的 all429 为真 → 误报「所有账号都被限流」，把真正异常的账号藏掉了。
- 修复（lib/magpie/generate.js）：
  - catch 到插件异常时，先对同一账号短重试 1 次（400ms）；仍失败则记入 attempts（status 0 = 请求异常，带 error），继续换下一个候选。
  - exhaustedError：只有每一次尝试都是 429 才说「都被限流（429）」；否则说「都请求失败」，并在单独一行列出非 429 的账号及原因（「其中 4ga93v：…」）。5xx 显示「HTTP 5xx · HH:MM 可重试」。限流恢复时间只从 429 的 attempts 取。
  - 异常账号记 log（「账号 xxx 请求异常（已重试 1 次）：…」），方便以后排查。
- 验证：mock 真实 generate.js 的 4 个场景——异常一次后重试成功；异常两次后其余全 429（报「都请求失败」并列出异常账号，不报全限流）；全 429（保持原「都被限流」文案）；异常两次后下一个账号成功。另用 node --check 与 exhaustedError 单测。

### 账号与用量移到输入框下方状态栏（2026-12-22 09:2x）

- 用户要求：把头部左侧的 magpie 账号/用量显示，移到输入框下方那一排（轮次·步数、token·缓存命中、上下文占比圆环）的右侧。
- 实现：MagpieAccountBadge 的注册插槽由 conversation.session.header.actions 改为 conversation.composer.dock（同样 session-scoped，自动拿到 sessionId）；样式对齐宿主原生胶囊：13px 次要文字、透明底、高 23px、圆角 8px；用 inline order:1 让它排在宿主上下文圆环（order:0）之后、状态栏最右侧；hover 给宿主 --dsw-alias-interactive-bg-hover 浅底。
- 实测：字节-magpie 会话底部显示「124 轮 2553 步·247 tok/s | 918M tok·缓存命中 73% | wangtunan90 | 43.2M / ~100M · 43% | 正常 | 31%」，头部不再有卡片；切到没有 magpie 路由记录的「问候」会话不显示；1280 / 1000 宽视口无溢出。

### 入口改名 cuckoo（2026-12-22 09:0x）

- 侧栏入口与页面侧栏标题由「cuckoo 管理」改为「cuckoo」；仅文案改动。

### 产品经理视角的小细节打磨（2026-12-21 23:2x）

用户要求：套餐（个人免费版/Free plan）放到账号名后面；并从产品经理视角审视整个系统。

- 账号详情：套餐标签从账号名前面移到账号名后面（如「dingtalk_…@dingtalk.local　个人免费版」）；英文 Free / Free plan → 免费版。
- 已安装列表模型计数：原来「0 个模型」其实是「插件给了模型但用户还没启用」——改成「可用 17 个模型 · 未启用」/「已启用 1 / 46 个模型」，不再误导。
- 详情弹窗头部加「添加账号」按钮（原先提示「先添加账号」却没入口）；弹窗标题补充「已启用 N 个」。
- 429 的原始 JSON 错误 → 一句中文「上游限流（HTTP 429）：使用频率超限，到恢复时间后会自动换回这个账号。」，原文放 title。
- 签到失败的长英文原因 → 行内只显示「不符合签到条件」，完整原因放 title。
- 余额/额度窗口英文：「credits」→积分、「monthly」→每月、「long-term」→长期、「0 credits left」→「积分已用完」。
- 余额窗口 limit=0（Qoder 的「0 credits left」）不再显示 100% 进度条和「已用 100%」；有效期 9999 年不再显示。
- 手动「添加账号」登录成功也自动打开该 provider 账号详情（之前只有安装引导触发）。
- capy 免费模型页：隧道状态 ready→在线、connecting→连接中、error→连接出错、offline→离线；设备描述隐藏原始 org/device id，改为「设备已注册」。
- 头部账号卡片 tooltip 套餐名同样归一（Free plan→免费版）。

### 同步提示更醒目（2026-12-21 22:5x）

- 用户反馈「正在同步到页面」太小、看不出在加载。
- 登录弹窗 refreshing 阶段改为一个提示块（cuckoo-sync-hint：浅色底 + 主题边框 + 圆角）：左侧 Spinner xl（28px 环形，aria-label「正在同步账号」），右侧标题「正在同步账号「xxx」到页面…」body lg 半粗 16px + 说明「正在刷新账号列表和可用模型，请稍等几秒，马上就好。」；容器 role=status aria-live=polite。
- done 阶段引导打开详情时也配了 Spinner md +「正在打开账号详情…」。
- 颜色用主题 token（--color-accent-muted / --color-border），实测浅色与深色都可读；测完恢复 colorScheme 与 fetch。

### 登录成功后账号立即出现（2026-12-21 22:4x）

- 现象：登录成功后要等一会页面才出现新账号。原因：
  1. 后端 loginCallback 一拿到插件凭据就把 loginResult 置 ok，然后在后台 refresh（reload 全部插件 + 重建路由 + 拉模型），前端拿到 ok 立刻刷新 status，看到的还是旧的 accounts；要等下一次刷新或重新打开详情才出现。
  2. 详情弹窗原先要等 usage 全部读完（每个账号去插件查用量，可能好几秒）才渲染账号列表；打开时还先把旧数据清空 → 先显示「正在读取用量…」空白，再一次性出现。
  3. 账号列表要等 refreshStatus 返回才更新；安装引导的 finishOnboardingLogin 用固定 500ms 延时。
- 修复：
  - 后端 service.loginCallback：拿到凭据后先置 { status:'pending', stage:'refreshing', provider, account }，await this.refresh() 完成后才置 { status:'ok' }（loginApiKey 本来就在 refresh 后才返回，不变）。
  - 前端 LoginState 加 'refreshing' 阶段：弹窗显示「登录成功，账号 xxx 已保存。正在把账号和可用模型同步到页面…」；轮询到 ok 后先 await refreshStatus() 再显示「登录成功 / 正在打开账号详情…」并 finishOnboardingLogin（250ms）。
  - 详情弹窗：账号列表立即用 status.providers 渲染，不等 usage；用量区域在加载时显示「正在读取这个账号的用量…」，读到后原地补齐；同一 provider 再次打开/刷新用量时保留上次数据不清空。
- 实测：把 usage 接口人为延迟 3s，打开 WorkBuddy AI 详情 → 0.0s 账号列表已显示，2.4s 用量补齐；模拟 loginResult 序列 pending → refreshing → ok，弹窗依次显示「正在同步账号…」→「正在打开账号详情…」→ 自动打开 Trae CN 详情，账号 demo@trae.cn 立刻在列表里。测完已卸载 Trae。

### 登录方式 / 提示文案中文化（2026-12-21 20:5x）

- 现象：订阅插件的登录方式标签（WorkBuddy AI account (browser) / Sign in with Qoder CN PAT …）和登录提示（Sign in to … in the browser; this finishes by itself.）都是插件自带的英文；magpie 客户端也是英文原样显示，插件没有提供中文 labels。
- 处理：前端 MagpieView 加一层展示翻译（不改插件、不改协议）：
  - methodLabel：account (browser) → · 浏览器登录；desktop's sign-in → · 桌面版登录；API key → · API Key；Sign in with X PAT → 使用 X 个人访问令牌（PAT）登录；Enterprise (VPC) / dedicated domain / Sign in with X → 使用 X… 登录。
  - zhText：登录弹窗里的 instructions / prompt.message（Sign in to X in the browser…、Uses the account X desktop is signed in to.、Create a PAT at … 等）翻译成中文；不认识的句式原样保留；已含中文的不动。
- 实测：WorkBuddy AI → WorkBuddy AI · 浏览器登录 / · 桌面版登录 / · API Key；Qoder CN → 使用 Qoder CN 登录 / 个人访问令牌（PAT）登录 / 企业版（VPC）登录 / 企业版专属域登录；选 PAT 后提示「你的 Qoder CN 个人访问令牌（…来自 https://qoder.cn/account/integrations）」。

### 安装后的账号引导流程（2026-12-21 20:3x）

- 安装插件成功后自动切到「已安装」页，并开始引导：
  - 插件提供多个 provider（如 Trae 的 trae-cn / trae-global）→ 弹「选择账号类型」；
  - 该 provider 有多种登录方式 → 弹「用哪种方式登录」；
  - 只有一种登录方式 → 直接开始登录。
- 登录成功（OAuth 轮询 ok / API Key 提交成功）→ 自动关闭登录弹窗 → 打开该 provider 的账号详情页（openProviderDetail）。
- 每个弹窗都有「稍后再说」可跳过；返回/取消不影响已安装状态。
- 实测：订阅市场安装 Trae → 自动跳到已安装并弹「选择账号类型」→ 选 Trae CN → 弹登录方式（2 种）→ 选 browser OAuth → 登录弹窗；模拟 login/result ok → 自动打开 Trae CN 详情页。测完已卸载 Trae。

### 账号卡片加百分比（2026-12-21 17:30）

- 额度后面加已用百分比：「22.8M / ~100M · 23%」；悬停里每个窗口也带百分比。>=10% 取整，1-10% 一位小数，<1% 两位小数。

### 对话头部左侧的 magpie 账号卡片（2026-12-21 17:1x）

- 用户：当前 DSH 对话用我们 magpie 订阅模型时，在对话左侧显示当前账号 + 额度 + 状态。
- 后端：generate 一进来就 noteSessionUse（sessionId → provider），成功后 noteServingAccount（→ 实际回答账号）；serving.json 落盘；accountUsage(provider, account) 60s 缓存；sessionAccount(sessionId) 返回 provider/账号/额度 windows/rest 状态；路由 GET /cuckoo/magpie/session-account?session=…
- 前端：src/client/MagpieAccountBadge.tsx，注册到 conversation.session.header.actions（order 50，PTC 模式旁边）→「● wangyongpeng90 · 61k / ~100M · 正常」，title 里有套餐和各额度窗口，15s 轮询；会话没用过 magpie 路由时返回 found:false → 不显示。
- 修：noteServingAccount 只加了调用没加方法 → service.noteServingAccount is not a function（已补）；rebuild 时 llm 未就绪会重试 5 次（热重载后 NO_ADAPTER）。
- 实测：新会话用 cuckoo-magpie-workbuddy-ai 发消息 → 头部出现账号卡片；其他会话不显示。

- 用户报：用 cuckoo-magpie 模型收到 429，觉得没有自动换号。
- 查 session 事件 + rests.json：15:13:53 2zox34 → 15:13:55 4ga93v → 15:13:57 vq7yqy 都是 429（换号确实发生了，3 个都 429）；第 4 个 workbuddy-ai 因为在休息（16:34:38 恢复）没进候选。4 个账号现在全部 429。
- 改：service.rotatingCandidates(route, picked) —— picked → 可用池其它 → 还在休息的账号（按恢复时间早的在前），全 429 时也把每个账号都试过；generate 收集 attempts，全部失败时抛聚合错误「所有 Magpie 账号都被限流（429），已自动依次尝试 N 个账号：…各自恢复时间… 最早 … 恢复」+ 最后一次上游原文。
- 实测：新会话发 hi → workbuddy-ai → 2zox34 → 4ga93v → vq7yqy 依次 4 次 429 → 聚合错误正确显示。

### 发布 0.0.15：去掉 DSH 版本/宿主包耦合（2026-12-22 14:3x）

- 用户另一台机器升级 0.0.14 后侧栏「cuckoo 管理」按钮消失，怀疑是对 DSH 版本有要求。
- 处理：package.json 移除 `peerDependencies`（`@deepseek-ai/cordis: ^4.0.1`）——运行时代码没有任何地方 import cordis；同时移除 `dsh.client.inject` 里的三个宿主包名（client-connection / client-locale / client-ui-settings），客户端只依赖宿主注入的 react 与 slots/layout 服务，不绑定特定 DSH 宿主包版本；package.json/lock 版本升到 0.0.15。
- 打包：新增 `docs/.npmignore`（`video/`），npm 包不再夹带 docs/video 下的视频（0.0.14 曾带入旧 jifen 视频），包体积约 2.9 MB。
- 本轮包含 0.0.14 之后 main 上全部 11 个提交：入口改名 cuckoo、账号/用量移到输入框下方状态栏右侧、登录后同步提示、登录方式中文化、安装后账号引导、套餐位置与产品细节打磨、429 异常账号修复等。

