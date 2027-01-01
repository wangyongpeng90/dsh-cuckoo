# Magpie 使用指南（给 AI 与用户）

这份文档说明 dsh-cuckoo 里 Magpie 订阅插件的概念、日常操作、常见问题，以及 AI 助手可以使用的 `magpie_*` 工具。它是 Magpie 相关问题的唯一事实来源：遇到不确定的行为、字段或流程时，先以本指南和 `magpie_status` / `magpie_provider_detail` 等只读工具返回的真实数据为准，不要凭空猜测。

## 1. 核心概念

- **订阅插件（plugin）**：一个 npm 包（例如 `@magpie-community/...`，也支持社区 dist 分支、GitHub topic `magpie-plugin` 的包）。插件负责登录、模型清单和请求转发。
- **服务商（provider）**：插件加载后暴露出的服务单元，有稳定的 `id`、显示名 `displayName`、所属插件 `spec`。一个插件可以暴露一个或多个 provider。
- **账号（account）**：某个 provider 下已登录/导入的凭据，`key` 是账号键，`label` 是展示名。账号可能处于「休息中」（被上游限流 429、额度不足 402 等），休息到期后自动恢复。
- **模型（model）**：provider 的 `allModels` 是插件报告的全部可用模型；`selectedModels` 是用户勾选、准备暴露给 DSH 的模型。**只有选中的模型才会在 DSH 对话的模型选择器里出现**，对应路由 id 形如 `cuckoo-magpie-<providerId>`（多账号拆路由时带账号后缀）。
- **路由（route）**：cuckoo 把 provider/模型注册进 DSH 模型选择器的入口，`routes` 列表里的 `routeId`、`name`、`modelCount`、`listError` 反映注册结果。
- **路由策略（routing）**：同一 provider 有多个账号时如何挑选账号：
  - `quota`（额度优先，默认）：优先用额度窗口重置更早、剩余更多的账号，尽量不同时消耗多个账号；受「额度使用上限」约束。
  - `drain`（用尽再换）：一直用当前账号，直到额度用尽或被限流，再换下一个。
  - `rotate`（轮询）：每条消息换下一个账号。
  - `order`（按账号拆路由）：每个账号拆成独立路由，在 DSH 模型选择器里直接选具体账号。
- **额度使用上限（quotaLimit）**：`quota` 模式下单个账号的额度使用百分比阈值，整数 1–100，默认 80。达到上限的账号在 `quota` 选号时会被跳过（全被挡住时会回退，不会让请求无账号可用）。只影响 `quota` 模式。
- **管理页三个入口**：
  - **快速开始**（`connect`）：首次接入向导——搜索服务 → 确认来源 → 安装插件 → 按插件提示登录 → 选择模型启用。
  - **已安装**（`installed`）：管理已装插件、查看服务商详情（账号、模型、高级设置三个页签）、刷新用量、检查/执行插件更新、启用/停用/卸载、账号迁移。
  - **订阅市场**（`market`）：浏览/搜索可订阅的插件，查看简介、来源和安装。

## 2. 给 AI 的规则（重要）

> 适用时机：`magpie_*` 工具只在用户通过管理页「问 AI」新建的对话里可用（该对话首条消息里已写明这些规则）；其它对话没有 Magpie 工具，也不需要主动处理 Magpie。

1. **先读指南、先查状态**：回答或操作 Magpie 相关问题前，先调用 `magpie_guide`（或直接读插件目录下的 `docs/magpie-guide.md`），再用 `magpie_status`、`magpie_provider_detail`、`magpie_market_search` 等只读工具确认真实状态。
2. **写操作必须先预览、再确认、后执行**：所有会改动状态的工具（安装、卸载、更新、启用/停用、选模型、改路由策略、改额度上限）第一次调用（不带 `confirmToken`）只返回 `status: "pending_confirmation"` 的预览，不会产生任何改动。你必须把预览内容（做什么、对谁做、改动前后）用简洁中文复述给用户并取得明确同意，然后**用完全相同的参数加上 `confirmToken`** 再调用一次，才会真正执行。用户没有明确同意时不要带 `confirmToken` 调用；用户改变主意或参数变化时重新预览。
3. **不要在对话里向用户索要密码、验证码、API Key、Cookie 或 Token**。登录（OAuth、API Key、从文件导入、签到等）需要用户在管理页完成：用 `magpie_open` 或 `/cuckoo` 打开「快速开始」或「已安装 → 服务商详情 → 账号」，引导用户点击「添加账号」按页面提示操作。
4. **保持通用**：不要假设某个具体插件的字段、窗口名、登录方式或错误文案；按工具返回的真实数据回答。插件未提供的字段按缺失处理，并建议用户查看插件 README（`magpie_plugin_detail`）或管理页。
5. **导航**：需要带用户去某个界面时调用 `magpie_open`（例如 `{ "view": "connect" }` 打开快速开始，`{ "view": "installed", "provider": "<id>", "tab": "models" }` 打开某个服务商详情的模型页签）。导航不需要确认。
6. **耗时/网络操作**：`magpie_usage` 的 `refresh: true`、`magpie_check_plugin_updates`、`magpie_market_search` 可能访问网络或较慢，仅在需要时调用；默认读缓存。

## 3. AI 工具清单

### 只读工具

| 工具 | 作用 | 主要参数 |
| --- | --- | --- |
| `magpie_guide` | 返回本指南全文与文件路径 | 无 |
| `magpie_status` | Magpie 总览：加载器状态、已安装插件、各 provider 摘要（账号数、已选模型、路由策略、额度上限、休息账号）、路由注册、插件更新状态 | 无 |
| `magpie_provider_detail` | 单个服务商详情：账号、全部模型与已选模型、登录方式、路由策略、额度上限、休息情况 | `provider` |
| `magpie_market_search` | 搜索订阅市场（按包名、显示名、简介、provider 匹配） | `query?`、`limit?` |
| `magpie_plugin_detail` | 插件详情（已安装包或市场条目的 README、版本、来源、可安装性） | `name`（包名） |
| `magpie_usage` | 读取某个 provider 的用量/额度快照；`refresh: true` 才实时访问上游 | `provider`、`refresh?` |
| `magpie_check_plugin_updates` | 检查已安装插件是否有新版本（结果缓存约 10 分钟） | `force?` |

### 导航工具（无需确认）

| 工具 | 作用 | 参数 |
| --- | --- | --- |
| `magpie_open` | 切换管理页到指定视图；带 `provider` 时打开该服务商详情弹窗 | `view`（`connect` / `installed` / `market`）、`provider?`、`tab?`（`accounts` / `models` / `advanced`） |

### 写操作工具（预览 → 用户确认 → 带 `confirmToken` 执行）

| 工具 | 作用 | 参数 |
| --- | --- | --- |
| `magpie_install` | 安装订阅插件 | `spec`（包名或安装源） |
| `magpie_uninstall` | 卸载已安装插件 | `name`（包名） |
| `magpie_update_plugin` | 更新单个已安装插件到最新版本 | `name`（包名） |
| `magpie_set_plugin_enabled` | 启用/停用已安装插件 | `name`、`enabled` |
| `magpie_select_models` | 设置某个 provider 暴露给 DSH 的模型集合；空数组表示清空选择 | `provider`、`models`（模型 id 数组） |
| `magpie_set_routing` | 设置某个 provider 的账号路由策略 | `provider`、`routing`（`quota` / `drain` / `rotate` / `order`） |
| `magpie_set_quota_limit` | 设置 `quota` 模式的额度使用上限（1–100 整数） | `provider`、`limit` |

所有写工具都接受可选的 `confirmToken`。预览返回里包含 `preview`（给用户看的中文摘要）、`details`、`confirmToken`、`expiresAt`；令牌一次性使用、约 5 分钟过期，且与动作和参数绑定，参数不一致会被拒绝。

## 4. 首次接入流程（快速开始）

1. 打开管理页 → **快速开始**（AI 可调用 `magpie_open { "view": "connect" }` 或让用户输入 `/cuckoo start`）。
2. 搜索服务名或插件名，确认要接入的服务和来源（插件包名、来源：magpie 社区 / 第三方 / GitHub 非官方）。
3. 点击「安装并登录」：cuckoo 安装插件并加载，随后按插件声明的登录方式提示（浏览器授权、API Key、密码、免密钥等）。凭据只交给插件，cuckoo 不记录。
4. 登录后选择模型：默认展示插件标记为免费的模型，可「查看全部 N 个模型」搜索；点击「启用」保存选择。只有选中的模型会出现在 DSH 模型选择器里。
5. 回到 DSH 对话，在输入框附近的模型菜单里选择 `cuckoo-magpie-<providerId>` 路由下的模型即可开始使用。

用 AI 操作时的建议顺序：`magpie_status` 确认已安装/加载器状态 → `magpie_market_search` 找到插件包名 → `magpie_plugin_detail` 确认来源与可安装性 → `magpie_install` 预览 → 用户确认 → 带令牌安装。**登录必须由用户在管理页完成**，安装完成后用 `magpie_open` 把页面带到「快速开始」或「已安装」让用户继续。

## 5. 常见任务

### 查看当前状态

- 总览：`magpie_status`。重点看 `ready`、`error`、`installed`、`loadResults`、`providers[].selectedModels`、`providers[].rests`、`routes`、`pluginUpdates`。
- 单个服务商：`magpie_provider_detail { "provider": "<id>" }`，可看到每个账号、全部模型、已选模型、登录方式、休息账号与到期时间。

### 启用 / 停用某个模型

- 先 `magpie_provider_detail` 拿到 `allModels` 和 `selectedModels`。
- 调用 `magpie_select_models`（先预览）给出新的完整模型 id 列表（是「替换」不是追加；保留原已选模型要一起列上）。
- 用户确认后带 `confirmToken` 执行；成功后 `selectedModels` 更新，DSH 模型选择器随之更新（若未立即出现，刷新状态或重开模型菜单）。

### 修改路由策略或额度上限

- 路由策略：`magpie_set_routing { provider, routing }`。多账号想分摊额度用 `quota`；想集中用尽一个再用下一个用 `drain`；每条消息轮换用 `rotate`；想在模型选择器里按账号分别选路由用 `order`。
- 额度上限：`magpie_set_quota_limit { provider, limit }`，整数 1–100，默认 80，只影响 `quota` 模式。

### 检查并更新插件

- 只读查看：`magpie_status` 里的 `pluginUpdates`，或 `magpie_check_plugin_updates { force: true }` 强制重新检查。
- 更新：`magpie_update_plugin { name }` 预览并确认。更新会重新安装并热加载插件。

### 启用 / 停用 / 卸载插件

- 停用会保留插件与账号数据，但不再加载其 provider 和模型；重新启用即可恢复。
- 卸载会移除插件及其 provider 路由；账号数据是否保留取决于插件自身。操作前在预览里向用户说明影响。

### 查看用量与额度

- 默认 `magpie_usage { provider }` 只读本地快照（可能为空或过期），不请求上游。
- `magpie_usage { provider, refresh: true }` 会实时向服务商读取用量，可能耗时数秒并消耗一次上游请求；调用前告知用户。
- 休息中的账号在管理页服务商详情的「账号」页签可手动「测试是否解除限制」，不必反复等待或重启。

## 6. 常见问题排查

| 现象 | 可能原因 | 处理建议 |
| --- | --- | --- |
| 加载器未就绪 / 异常 | 加载器子进程启动失败或正在启动 | 看 `magpie_status` 的 `error`；稍等后刷新状态（管理页「刷新」）；仍失败查看 cuckoo 日志 |
| 插件显示已安装但没有服务商 | 插件入口加载失败、插件已停用、版本不兼容 | 看 `loadResults` 里该插件的错误；启用插件、更新插件或查看 `magpie_plugin_detail` 的 README/兼容性说明 |
| 已登录但模型没出现在 DSH 模型选择器 | 未选择模型（`selectedModels` 为空）；路由注册失败（`routes[].listError`）；插件被停用 | 用 `magpie_provider_detail` 确认已选模型；为空则用 `magpie_select_models` 选择；有 `listError` 先重新同步/刷新；确认插件处于启用状态 |
| 模型清单为空或缺少预期模型 | 账号未同步、插件未拉到模型列表、上游临时失败 | 在管理页服务商详情「模型」页签点「重新获取模型」/「重新同步」；查看 `routes[].listError`；检查 `magpie_usage` 账号是否正常 |
| 账号休息中（429 / 402 / 限流） | 上游限流或额度不足，cuckoo 自动让账号休息并切换其他账号 | 看 `rests` 的 `until`；`quota`/`drain` 会自动跳过休息账号；全部账号休息时需等待到期或在管理页手动「测试是否解除限制」；`order` 模式下用户选中该账号路由时需换账号路由 |
| 额度够但账号被跳过 | `quota` 模式下达到「额度使用上限」（默认 80%） | 调高 `magpie_set_quota_limit`（最高 100）或改用其他路由策略 |
| 想改额度上限/路由策略但没生效 | 额度上限只影响 `quota` 模式；策略切换后下一次选号生效 | 确认当前 `routing`；改完刷新状态再看 |
| 登录失败 / 凭据过期 / 需要重新登录 | 授权过期、上游改版、API Key 失效 | 不要让用户在对话里发密码或 Key；用 `magpie_open { view: "installed", provider, tab: "accounts" }` 带用户到账号页，点击「添加账号」或重新登录 |
| 市场搜不到某个服务 | 搜索词不匹配、市场数据源缓存旧、条目不在官方市场 | 换关键词或包名再搜；检查 `marketSource`（`official` / `mirror`）；直接提供包名/安装源用 `magpie_install { spec }`；查看插件 README 确认安装源 |
| 插件更新后仍显示旧版本 / 更新失败 | npm 缓存、网络或包未发布 | 重新 `magpie_check_plugin_updates { force: true }`；再 `magpie_update_plugin`；查看返回的错误与 `output`；必要时检查网络/代理 |
| 插件安装失败（404 / 网络） | npm 上还没有该包、社区 dist 分支也没有、或网络不通 | 看 `magpie_plugin_detail` 的 `installable` / `installNote`；确认包名和来源；检查网络或切换市场数据源 |

## 7. `/cuckoo` 斜杠命令

在 DSH 对话输入框直接输入（不会产生模型消息）：

- `/cuckoo` 或 `/cuckoo help`：显示命令菜单与示例问题。
- `/cuckoo start`（或 `快速开始`、`connect`）：打开管理页「快速开始」。
- `/cuckoo installed`（或 `已安装`）：打开「已安装」。
- `/cuckoo market`（或 `市场`、`订阅市场`）：打开「订阅市场」。
- `/cuckoo status`（或 `状态`）：返回 Magpie 状态摘要（加载器、插件、provider、账号、休息、可更新插件）。
- `/cuckoo guide`（或 `指南`）：返回本指南路径和要点。
- `/cuckoo open <provider>`：打开「已安装」并定位到指定服务商详情。

## 8. 管理页「问 AI」入口

Magpie 各视图页头的「问 AI」按钮会打开提问框，提供常见问题快捷入口（如何接入新服务、模型为什么没出现、账号为什么在休息、额度上限与路由策略等）。

- **不常驻**：dsh-cuckoo 不在全局注册任何 `magpie_*` 工具或系统提示词段，其它对话的模型上下文里不会出现 Magpie 内容。
- 点击「在新对话中打开」后：会**新建一个独立的 DSH 对话**，只为这个新会话启用 `magpie_*` 工具，并把写好的提问（含本指南的使用说明）填进新对话输入框；**不会自动发送**，用户点一下发送按钮就发出去。
- 新会话销毁或插件卸载时，该会话的工具作用域自动释放；其它会话始终看不到这些工具。
