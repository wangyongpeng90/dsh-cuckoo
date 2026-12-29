---
id: 261229-d3t4il
type: feat
title: 服务商详情弹窗接入账号/模型/高级设置页签与用量折叠
status: done
branch: feat/261229-d3t4il-magpie-detail-integrate
created: 2026-12-29
updated: 2026-12-30
---

## 背景

服务商详情弹窗原来把账号用量、模型选择和高级选项排在同一个长列表里：账号一多，切到模型或高级选项要滚很久，入口也不固定。交互原型（`261229-u1m17n`，`docs/prototypes/magpie-detail/`）已评审通过，本档案记录把原型交互接入正式 UI 的实现与取舍。

原型数据全部是离线 mock（`summary` 指定汇总项、`banned` 封禁态、`limited` 枚举、`methods` 模拟授权、`sign`/`reward`/`streak` 签到演示、`o.filter(m)` 离线模型过滤等）；正式接入必须以真实接口字段为准，不新增只为演示存在的字段或对特定插件生效的判定。

## 目标

1. 详情弹窗改为「账号 / 模型 / 高级设置」三页签；页签条与底部「关闭」固定，只有当前页签内容滚动；长列表时入口始终可见。
2. 切页签保留各页的操作状态（筛选词、在途测试结果、滚动位置）；关闭或切换服务商回到账号页。
3. 账号页默认折叠每个账号的用量明细，只保留浅色进度环；支持悬停/键盘聚焦环查看主窗口、各窗口明细、余额/有效期与错误原文；展开/收起按钮在页签条右侧；偏好写入 localStorage（不可用时回退默认折叠）。
4. 展开/收起用量时用锚点保持首个可见账号不跳动；100 个账号场景下也成立。
5. 模型页提供筛选、全选/全不选、重新获取、批量测试、只选可用（取消失败项）以及单模型测试/设置；筛选只影响展示，批量操作仍作用于完整目录。
6. 高级设置只在插件提供 `auth.options` 时出现页签，选项文案与开关沿用现有通用逻辑。
7. 保持原有全部业务动作与接口不变：刷新用量、添加账号、每天自动签到、账号路由、签到、移除、模型勾选/测试/设置、插件选项开关、底部关闭。

## 方案

### 纯逻辑拆分（`src/client/magpieDetail.ts`）

不依赖 React/Astryx，便于 `node --test` 直接回归（`scripts/test-magpie-detail.mjs`）：

- `DETAIL_TABS` / `readHideUsage` / `writeHideUsage`：页签顺序与折叠偏好；`localStorage` 不可用或抛错时静默回退（默认折叠），只有明确存了 `false` 才展开。
- `accountStateOf` / `accountStatusLine`：账号状态映射，只依据真实字段：
  - `status.rests[provider][account]` 的 `until` 未过期 → `休息中`（warning，优先于其它状态）；
  - 该账号用量结果 `ok === false` → `数据获取失败`（error，无数据）；`usage.error` 非空 → `数据获取失败`（error，保留已有读数）；
  - `usage.notRead === true` → `未读取用量`；
  - 还没拿到结果且加载中 → `读取中`；未加载且无结果 → `未读到用量`；
  - 有 usage 但无窗口、无余额/套餐/有效期 → `暂无用量数据`；
  - 其余 → `正常`（success）。
  - **不按错误文本猜「封禁」**：服务端没有统一封禁字段，插件若在 `usage.error` 里写明封禁原因，只按「数据获取失败」展示原文。
- `windowPercent`：只读 `used`，或由 `amount / limit` 换算；无读数返回 `null`（与 0% 区分）。
- `usageRingSummary`：折叠态进度环只取一个主窗口，不自行累加不同窗口。主窗口复用 `lib/magpie/badge-quota.js` 的 `pickMainWindow` 通用规则（aside/credits 不参与限额、余额型优先、已用比例最高优先）；主窗口无可换算比例时回退到已用比例最高的可读窗口；纯余额/订阅插件没有 windows 时不编造比例，只显示余额文字；高用量阈值 90%。返回 `percent/progress/text/main/mainName/mainAmount/high`。
- `tipWindowRows`：悬停/聚焦气泡的窗口行（复用 `usageWindowView` 的文案，余额型窗口回退 `balanceText` / `balance`，全无则 `—`）。
- `ringAriaLabel`：环的读屏名称（账号、状态、主窗口、已用比例/金额；无读数明确读「暂无用量」，不读成 0%）。
- `filterModels` / `selectOnlyUsable`：模型筛选与测试统计、只选可用。
- `optionView`：`labels.zh` / `labels['zh-CN']` → `label` → `key` 回退；`descriptions` 同理；值取已保存的 `optionValues[key]`（布尔）否则 `o.default === true`。
- `detailTabSummary`：页签计数（账号数、已启用/可选模型数）与是否有高级设置。

### 弹窗结构与固定入口

- `Dialog` 保持 `width={820}`、`purpose="form"`，加 `maxHeight="85dvh"`（沿用现有数值 prop 写法）。
- 结构：`DialogHeader`（原有标题/副标题/关闭）→ 页签条（`TabList role="tablist"` + `Tab`，带图标与计数 `Badge`；账号页且 provider 有 usage 能力时右侧「显示用量/隐藏用量」按钮）→ `.cuckoo-detail-panes`（三个 `role="tabpanel"` 的 `VStack`，均保持挂载，非当前页加 `hidden`，CSS 强制 `display:none`）→ 底部「关闭」。
- 页签条、底部固定，`.cuckoo-detail-panes` 作为 `flex:1; min-height:0` 的列容器，只有 `.cuckoo-detail-pane` 自己 `overflow-y:auto` 滚动；不再使用旧的整块 `.cuckoo-dialog-scroll`（其他弹窗仍保留该规则）。
- 页签：`Tab` 的 `id` / `panelId` 与面板 `id` / `aria-labelledby` 成对；TabList 走 WAI-ARIA tabs 模式（`role=tab`、`aria-selected`、`aria-controls`、roving tabindex，方向键移焦点、Enter/Space 激活）。`overflow="auto"` 让窄屏页签条可横向滚动而不溢出。
- 关闭或切换服务商（`providerDetail?.id` 变化）时回到账号页并清空滚动记忆；同一 provider 点「刷新用量」保持当前页签与已展开/折叠状态。

### 滚动与锚点

- 切页签前把当前 pane 的 `scrollTop` 存入 `detailScrollRef`，`useLayoutEffect` 在切页后恢复目标 pane 上次的滚动位置（首次进入为顶部）；不卸载内容，筛选词与测试结果自然保留。
- 展开/收起用量会改变所有账号行高度：点击切换时记录账号页内「第一个底边仍在视口内」的 `.cuckoo-detail-account-item` 及其相对 pane 顶部的偏移；`useLayoutEffect` 在高度变化提交后调整 `pane.scrollTop`，把该账号拉回原位置。

### 折叠态进度环与悬停/聚焦明细

- `DetailUsageRing`（放在 `UsageWindowRow` 之后）：`Tooltip`（`placement="end"`、`focusTrigger="always"`、`touchTrigger="tap"`、`delay={100}`、`hasHoverIndication={false}`）包裹一个 `HStack as="span" tabIndex={0} role="img" aria-label={...}`；内为 SVG 进度环（`viewBox="0 0 32 32"`，轨道圆 + `pathLength=100` 的进度圆，`rotate(-90 16 16)`；无读数时画一条短横线而不是 0% 圆环）。
- 环颜色只表达用量：默认 `--color-text-accent`，高用量（≥90%）`--color-text-warning`，无读数 `--color-text-secondary`。**状态色不与环绑定**：账号状态由行内 `StatusDot` + 可见文字（`accountStatusLine`）表达，颜色不是唯一信号；这是相对原型「状态色环」的有意调整。
- Tooltip 为 Astryx 反色气泡（深底浅字），内容只放 `Text`/`HStack`/`VStack`（无交互元素，遵守 Tooltip 约定）：账号名 + 状态、休息中剩余时间、错误原文、主窗口行（名称 + 已用%/已用完 + 数值）、各窗口明细（名称 + 用量/百分比/重置时间，高用量仅加粗）、余额/有效期元信息；无窗口时显示余额文字或「暂无用量数据」。全部用 `color="inherit"` 继承反色气泡文字色。
- 折叠只隐藏明细行与环；用量读取失败/没有读到的 `Banner` 与休息原因始终可见。没有 usage 能力的 provider 不因偏好隐藏任何内容。

### 账号页

- 顶部控件区：已登录状态点 + 文案、刷新用量、添加账号、每天自动签到开关、账号路由（多账号时）及说明、读取中提示、读取错误 Banner；与账号列表间有分隔线。
- 账号列表用 `List density="compact" hasDividers edge="flush"` + `ListItem`（`className="cuckoo-detail-account-item"` 供锚点查找）；无账号且未加载时用 `EmptyState`。
- 每账号行：身份区（折叠时环 + 账号名/套餐/有效期余额元信息，`flex:1 1 12rem`，窄屏整行换行）、状态点 + 可见状态文字、签到状态点 + 文案 + 签到按钮（仅 `prov.checkin`）、移除按钮；下面依次是休息原因、签到结果提示、读取中/没有读到提示、错误 Banner；展开时按现有 `groupUsageWindows` 分组渲染 `UsageWindowRow`（紧凑 3 列网格 / 长名称独占一行）。
- 折叠时账号行不再重复显示窗口明细，但保留套餐、有效期/余额元信息，保证折叠后信息不丢。

### 模型页

- 工具栏吸顶（`position: sticky`，`32rem` 以下取消吸顶）：模型目录 + 数量 `Badge` + 已启用计数；全选/全不选/只选可用（有失败项时）/重新获取模型/测试模型；`TextInput` 筛选（隐藏 label、清除按钮、搜索图标）；有筛选词时显示「找到 N 个模型 · 全选和全不选作用于完整目录」。
- 列表按 `groupModelsByMaker` 分组，`Grid columns={{minWidth:224,max:3}}` 排列。每个模型单元：`ToggleButton`（`aria-pressed` 表达选中，勾选图标 + 名称 + 徽标/测试结果第二行）+ 行尾测试/设置图标按钮（平时弱化，悬停/聚焦/测试中恢复，无悬停设备始终可见）。
- 测试结果文案：`✓ 1.2s` / `✗ 失败` / `测试中`；失败时完整错误放 `title`。空目录与筛选无结果分别用 `EmptyState`。
- 模型单元选中态样式用 `:has([aria-pressed="true"])` 加边框与浅底（与原型一致），悬停/聚焦加浅底。

### 高级设置页

- 仅在 `prov.options` 非空时出现页签与面板：说明文字 + `List hasDividers edge="flush"`，每项 `ListItem` 里放 `Switch`（`labelPosition="start"`、`labelSpacing="spread"`、`width="100%"`），文案与值来自 `optionView`，切换调用现有 `toggleOption`。

### 真实数据映射与原型虚构字段的取舍

| 原型 | 真实数据 / 本次处理 |
| --- | --- |
| `a.summary` 指定的汇总窗口 | 真实 `POST /cuckoo/magpie/usage` 返回 `{ok, provider, accounts:[{account,label,ok,usage\|error}], at}`，`usage` 经 `lib/magpie/usage.js` 归一化为 `plan/until/balance/error/notRead/resets/actions/windows[]`，**没有 `summary` 字段**。改用 `pickMainWindow` + `windowPercent` 的通用规则选主窗口；不自行累加不同窗口；主窗口无比例时回退可读窗口；纯余额不编造比例。 |
| `state: 'banned'` 封禁态 | 真实数据没有统一封禁字段，**未接入**；不按错误文案猜封禁。若插件在 `usage.error` 中给出封禁原因，按「数据获取失败」展示原文。 |
| `state: 'limited'` 枚举 | 真实数据没有该枚举；「休息中」来自 `status.rests[provider][account]`（`until`/`error`），读取失败来自 `ua.ok === false` 或 `usage.error`。 |
| `sign` / `reward` / `streak` 签到演示 | 沿用现有 `status.checkins.results[account]` + `checkinSummary` + `doCheckin`，不新增演示字段。 |
| `methods` 与「模拟授权完成」 | 沿用现有添加账号流程：关闭详情后 `setChooser(prov)` 打开真实登录方式选择。 |
| `o.filter(m)` 按选项离线过滤模型 | 真实 `auth.options` 虽有 `filtersModels` 标志，但当前后端与管理页没有客户端按选项过滤模型的约定；本次**未新增**，避免隐藏或编造模型。模型目录来自 `prov.allModels`（回退账号 `models`），选择来自 `prov.selectedModels`。 |
| `summary.used` 驱动状态色环 | 环只表示主窗口用量比例/告警；状态由 `StatusDot` + 可见文字表达，颜色不是唯一信号。 |
| 原型账号页「有效期至 / 余额」单列 | 沿用 `accountUsageMeta(usage)` 放在账号名下方，折叠/展开都保留；不再使用旧的靠右 `.cuckoo-usage-meta` 规则。 |
| `usage.notRead` / `resets` / `actions` | 真实字段存在；`notRead` 已映射为「未读取用量」状态；`resets`（限流重置卡）与 `actions`（插件声明的用量卡按钮）本次未新增 UI，保持现有信息与操作范围，列为后续可选。 |

### 通用性

- 未新增任何按插件名/包名/provider id/模型 id/窗口名/错误文案写死的逻辑；主窗口选择复用 `lib/magpie/badge-quota.js`，窗口名称/中文单位沿用既有 `magpieUsage.ts` 的通用回退表，选项文案回退为通用的 `zh`/`zh-CN` → 默认 → key。
- 没有 usage 能力的 provider：不显示「刷新用量」与用量显隐按钮，不渲染进度环，明细行为空时显示「未读到用量 / 没有读到这个账号的用量」，不因折叠偏好丢内容。
- 没有 `auth.options` 的 provider：不显示「高级设置」页签；模型为空/筛选无结果各有空状态。
- 未知窗口名、余额型窗口、纯余额/订阅插件、无 `used` 读数均有兜底（`—`、余额文字、无比例环）。

### 被否方案

- **保留单一滚动列表、只加页签锚点**：长列表仍会把页签滚出视口，入口不固定，且滚动位置混在一起；改为 pane 内滚动 + 固定页签条/底部。
- **切页签时卸载非当前页**：会丢失模型筛选词、在途测试结果和滚动位置；改为三页均挂载、`hidden` 切换 + 手动记录/恢复滚动。
- **把状态色和用量比例合成一个环（原型做法）**：真实数据里状态来源（休息/读取失败）与用量比例相互独立，且颜色单独承载状态不满足「不只靠颜色传达状态」；环只表达用量，状态用点 + 文字。
- **用错误文案正则识别封禁**：没有后端字段依据，容易误判；不做。
- **按选项过滤模型**：缺少后端/协议约定，容易让用户看不到已启用模型；本次不引入。
- **改后端新增 summary/banned 字段**：超出 UI 接入范围，且需要改插件协议；不改 `lib/`。
- **用原生 div/span 或新增 CSS 框架**：违反 AGENTS.md；全部用 Astryx 组件与 `.cuckoo-root` 下 token 化 CSS。

## 验收标准

- [x] 三页签可点击/键盘切换（方向键移焦点、Enter 激活），`role=tab`/`aria-selected`/`aria-controls` 与 `role=tabpanel`/`aria-labelledby` 成对；无高级选项的 provider 只有两个页签。
- [x] 页签条、底部关闭固定，只有当前 pane 滚动；820 宽、700 宽、1100 宽下弹窗/面板无横向溢出。
- [x] 切到模型页再切回，账号页滚动位置与首个可见账号保持；模型页滚动位置保持；筛选词、测试结果不丢（headless 验证 + 100 账号压力脚本 6/6 通过）。
- [x] 默认折叠用量；折叠时显示进度环与状态点 + 文字（正常/休息中/数据获取失败/未读取用量/未读到用量），明细行隐藏，错误 Banner 与休息原因仍可见。
- [x] 悬停/聚焦进度环显示反色 Tooltip：账号、状态、主窗口已用%与数值、各窗口明细、余额/有效期；无读数显示短横线与「暂无用量」，不读成 0%。
- [x] 展开/收起切换按钮文案与图标正确；偏好写入 `localStorage`（`cuckoo.magpie.hideUsage`），localStorage 抛错时回退默认折叠；收起后环恢复。
- [x] 展开/收起时首个可见账号保持位置（100 账号压力脚本验证，展开前后同一账号、偏移 ≤ 1px）。
- [x] 模型筛选（名称/id，大小写不敏感）、清空筛选、全选/全不选、只选可用、测试/设置按钮、空目录/无结果状态正常；选中态 `aria-pressed` 正确。
- [x] 高级设置开关展示与切换调用现有 `toggleOption`；文案 `labels.zh`/`zh-CN` 回退正确。
- [x] 无 usage 能力的 provider 不显示刷新用量与显隐按钮、无环、无高级页签；仅账号/模型两页。
- [x] `npm run build:client` 成功，`client/client.js` 已重建。
- [x] `node --test scripts/test-magpie-*.mjs` 全部通过（109/109，含新增 `scripts/test-magpie-detail.mjs`）。
- [x] 自查：`MagpieView.tsx` 无原生 `<div>`/`<span>`、无硬编码 hex/px；`cuckoo.css` 新增规则全部在 `.cuckoo-root` 下且只用主题 token，无未使用类；`git diff --check` 干净；未改 `lib/`、主题源、`package.json`、原型文件。
- [x] 浅色/深色、1100/700 宽度、减弱动效（CSS 仅用既有 `--cuckoo-motion-hover`，该变量在减弱动效主题下为 1ms）在离线 harness 中检查。
- [ ] 真实 DSH 桌面窗口人工验收（打开「cuckoo 管理 → Magpie 插件 → 已安装 → 详情」，真实 provider 的折叠/展开、悬停/聚焦环、三页签、窄屏、深色）。本分支未重启主 DSH，留待 lead/用户执行。

### 实现与验证记录

- 2026-12-29：新增 `src/client/magpieDetail.ts`（纯逻辑）与 `scripts/test-magpie-detail.mjs`；改造 `src/client/MagpieView.tsx` 详情弹窗、新增 `DetailUsageRing`、页签/折叠/锚点 hooks；`src/client/cuckoo.css` 新增详情弹窗规则并清理旧 `.cuckoo-model-*`、`.cuckoo-usage-meta`、`.cuckoo-provider-detail-account` 规则。
- 构建：`npm run build:client` 成功，`client/client.js` 约 4.5MB 已更新。
- 测试：`node --test scripts/test-magpie-*.mjs` 109/109 通过。
- 离线 harness（`tmp/detail-harness/`，不提交）：用与 `entry.tsx` 相同的样式顺序与 `Theme` 挂载真实 `MagpieView`，`fetch` 用虚构 provider（含 usage/checkin/options 与无 usage 的 provider）返回真实形状数据；headless Chrome 跑通 39 项断言（页签/固定布局/环与 Tooltip/折叠/展开/模型筛选/高级设置/键盘/Escape/无用量 provider），浅色与深色、1100 与 700 宽均 39/39；100 账号压力脚本 6/6（锚点、切页滚动保留）。仅离线验证，未对真实账号执行任何操作。

发布：0.0.20
