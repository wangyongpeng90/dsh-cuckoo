---
id: 270102-50n7a5
type: feat
title: 服务商详情「账号」页签顶部展示所有账号的总积分
status: done
branch: feat/270102-50n7a5-credits-total
created: 2026-01-02
updated: 2026-01-02
---

## 背景

服务商详情的「账号」页签只逐个账号展示用量窗口（积分 / 额外积分 / 总积分 / 余额），账号多时要逐个展开、心算汇总。用户希望在账号列表上方直接看到「所有账号的总积分」汇总：剩余多少、总共多少、已用多少，以及有多少账号计入 / 没有数据。

要求：
- 位置在服务商详情弹窗「账号」页签的账号列表上方；
- 汇总该服务商下**所有账号**的积分（不受「全部 / 休息中」筛选影响）；
- 通用：不按插件名 / provider id / 窗口名写死，按 usage 数据形状判断；
- 只展示、不写数据，随「刷新用量」（以及用量卡按钮后的重读）更新。

## 目标

1. 新增纯逻辑模块 `src/client/magpieCreditsTotal.ts`：从 `pd.data.accounts` 的 usage 快照计算每个账号的积分读数，并汇总为「所有账号总积分」视图；node 可直接导入测试。
2. 新增 `src/client/MagpieCreditsTotal.tsx` 组件（Astryx），渲染在 `MagpieView.tsx` 账号页签顶部（`.cuckoo-detail-controls` 之前、`#cuckoo-detail-panel-accounts` 内）。
3. 单测 `scripts/test-magpie-credits-total.mjs` 覆盖各种 usage 形状（计数型汇总窗口、分项积分窗口、纯余额窗口、无窗口余额字符串、多单位、缺数据/失败、休息账号、非法值等）。
4. 重建 `client/client.js`。

## 方案

### 单账号积分读数（`accountCreditsOf(usage)`）

输入是一个账号的归一化 `usage`（`lib/magpie/usage.js` 的 `normalizeUsage` 输出）。返回 `{ kind, remaining, total, used, unit, source }`：

1. **计数型汇总窗口（kind: 'counted'）**：通用判定（写在 `magpieCreditsTotal.ts`，与 `magpieDetail.ts` 的 `reportedSummary` 同一思路但**不排除 `aside` 分项**）：对每个 `limit > 0` 的窗口 `w`（无论是否 `aside`），找其他同单位（`normalizeUnit(unit)` 相同或都为空）、`limit > 0`、`limit < w.limit` 的窗口作为分项 `parts`；若 `parts.length >= 2` 且 `sum(parts.limit)` 与 `w.limit` 相对误差 ≤ 0.5%（或绝对误差 < 1e-6），则 `w` 是汇总窗口（多个候选取 `aside !== true` 优先、再取 `limit` 最大者，只取一个）。命中时只用这一个窗口、不再累加其分项：`total = limit`，`used = amount`（若 `amount === 0 && used > 0` 则按 `limit * used / 100` 估算已用数量），`remaining = max(0, total - used)`，`source = 窗口名`。
   - 例：`Total credits` limit 375 / amount 80.96（`Credits` 100 + `Extra credits` 275）→ 剩余 294.04 / 共 375；不重复累加 Credits / Extra。
2. **分项积分窗口（kind: 'counted'）**：没有汇总窗口时，取「积分类」计数窗口（`limit > 0`，排除名称或单位含 `token` 的窗口；`aside` 不排除）：
   - 积分类 = `credits === true`，或 `unit` / `name` 匹配通用措辞 `/credit|积分|point/i`；
   - 命中多个则求和 `limit` 与 `amount`（`amount` 缺失或 `amount===0 && used>0` 时按 `limit * used / 100` 估算已用），`remaining = max(0, total - used)`，`source` 记参与窗口名（逗号分隔）；
   - 没有任何积分类窗口（例如只有 `5-hour window` / `Weekly` 这类限流窗口）→ 进入余额兜底。
3. **余额型（kind: 'balance'）**：没有计数型读数时：
   - 先找窗口里 `balance != null` 的（优先 `limit <= 0` 的钱包窗口，其次任意带 balance 的窗口），`remaining = balance`，`total = null`，`used = null`，`unit` 取窗口 `unit`（空则按 `积分`）；
   - 没有余额窗口时，解析顶层 `usage.balance` 字符串（如 `12.5 credits left`、`4529 积分`）里的数字，`remaining = 该数字`，`total = null`；
   - `source` 记窗口名或 `balance`。
4. **无可用读数（kind: 'none'）**：`remaining = null`。
5. **单位归一化 `normalizeUnit(unit)`**：空 / `credit(s)` / `积分` / `point(s)` / `点` → `积分`；`$` / `usd` / `dollar(s)` → `$`；`¥` / `rmb` / `cny` / `元` → `¥`；其余原样（trim）。
6. 非法 / 缺失值：`limit`、`amount`、`used`、`balance` 非有限数字按缺失处理；`remaining` 不小于 0；金额不四舍五入到整数，保留最多 2 位小数。

### 汇总（`creditsTotalOf(accounts, usageByAccount)`）

- `accounts`: `[{ key, label }]`（`prov.accounts`）；`usageByAccount`: `key → { ok, usage, error }`（`pd.data.accounts` 按 `u.account` 建的映射，MagpieView 已有）。
- 缺数据判定：没有对应 `ua`、`ua.ok === false`、`ua.usage` 不存在或 `usage.error` 非空 → `kind: 'none'`，计入 `missing` 并在 `missingLabels` 里记 `label || key`。
- 其余按 `accountCreditsOf(usage)` 得到读数。休息中 / 封禁账号只要有用量读数照常计入（积分仍在）。
- 单位分组：读数按归一化单位分组；若存在多个单位，取账号数最多的一组（并列取 `remaining` 更大的一组，再并列取先出现的一组）作为主单位，其余单位账号记入 `excluded` 与 `excludedLabels`（不混加不同单位）。
- 汇总字段：
  - `ok: boolean`（主单位组里至少 1 个账号有读数）；
  - `unit: string`（主单位，默认 `积分`）；
  - `remaining` = 计数型 `remaining` 之和 + 余额型 `remaining` 之和；
  - `total` = 计数型 `total` 之和（纯余额账号不计入分母）；
  - `used` = 计数型 `used` 之和；`balanceRemaining` = 余额型 `remaining` 之和；
  - `percent` = `total > 0 ? clamp(used / total * 100, 0, 100) : null`；
  - `counted` / `balanceOnly` / `missing` / `excluded` 计数，`missingLabels` / `excludedLabels` 数组；
  - `accounts: [{ key, label, kind, remaining, total, used, unit, source }]`（按传入顺序，供悬停明细）。
- 纯函数，不修改入参。

### 文案与格式化（同模块导出，便于单测）

- `formatCredits(n)`：最多 2 位小数（去掉末尾 0，整数不带小数点），千分位逗号（如 `1,234.5`、`375`、`14,323.04`）。
- `creditsTotalText(view)` 返回：
  - `title: '所有账号总积分'`；
  - `remainingText`：`ok` 时 `'剩余 ' + format(remaining)` + （`total > 0` 时 `' / 共 ' + format(total)`）+ （`balanceOnly > 0 && total > 0` 时 `'（含余额 ' + format(balanceRemaining) + '）'`）；
  - `detailText`：`ok` 时由 `·` 连接的若干段：`total > 0` 时 `'已用 ' + format(used) + '（' + percentText + '）'`；`'共 ' + (counted + balanceOnly) + ' 个账号'`；`missing > 0` 时 `missing + ' 个无数据'`；`excluded > 0` 时 `excluded + ' 个其他单位未计入'`；
  - `percentText`：`percent == null` → `''`；`>= 100` → `'100%'`；`>= 10` → 四舍五入整数 + `'%'`；`>= 1` → 1 位小数 + `'%'`；`> 0` → `'<1%'`；`0` → `'0%'`；
  - `emptyText`：`ok === false` 时的说明（组件按 `loading` 显示 `正在读取用量…` 或 `暂无用量数据，点「刷新用量」读取各账号积分`）。

### 组件与接入（`MagpieCreditsTotal.tsx` + `MagpieView.tsx` + `cuckoo.css`）

- 组件 props：`{ accounts, usageByAccount, loading }`，内部用 `useMemo` 调 `creditsTotalOf` / `creditsTotalText`；纯展示，不发请求、不写数据。
- 位置：`MagpieView.tsx` 的 `#cuckoo-detail-panel-accounts` 内、`<VStack className="cuckoo-detail-controls">` 之前；仅当 `prov.usage && pdAccounts.length > 0` 时渲染（不受 `onlyResting` 筛选影响）。随 `pd.data` 更新（「刷新用量」/ 用量卡按钮后的重读都会替换 `pd.data`）。
- 视觉（Astryx，`.cuckoo-root` 内，遵守 AGENTS UI 约定：无原生 div/span、无硬编码 hex/px、颜色走主题 token）：
  - `Card`（`padding={3}`，`variant="muted"` 或默认，className `cuckoo-detail-credits-total`）内 `VStack`：
    - 第一行 `HStack`：左侧标题 `Text weight="semibold"`「所有账号总积分」+（`ok` 时）`Text type="supporting" color="secondary"` 单位（`view.unit`）；右侧数字 `Text type="large" weight="semibold" hasTabularNumbers` 显示 `remainingText`（无上限的纯余额账号只显示「剩余 X」）。
    - `ok && total > 0` 时：`ProgressBar label="所有账号总积分已用" isLabelHidden value={percent}`，`variant`：`percent >= 100 ? 'error' : percent >= 90 ? 'warning' : 'accent'`。
    - 说明行：`Text type="supporting" color="secondary"` 显示 `detailText`。
    - `ok === false` 时：标题 + 说明（`loading ? '正在读取用量…' : '暂无用量数据，点「刷新用量」读取各账号积分'`），不显示数字与进度条。
    - 悬停 / 键盘聚焦明细（可选加分项，若实现则用 Astryx `Tooltip`，参考 `MagpieDetailUsage.tsx` 的 `DetailUsageRing` 写法）：逐账号列出 `label` 与 `剩余 x / 共 y` 或 `余额 x`，以及无数据账号。
    - 读屏：汇总区域 `role="group"` 或 `aria-label` 带「所有账号总积分」与剩余/总共数值；进度条有 label。
  - `cuckoo.css` 末尾按需追加 `.cuckoo-root .cuckoo-detail-credits-total...` 少量规则（如 `min-width: 0`、`overflow-wrap: anywhere`、窄容器折行），只用主题 token，不写死 hex/px。
- 不改 `lib/`、不改路由/接口/数据结构；不改「上次刷新」/「刷新用量」逻辑。

## 验收标准

- [x] `accountCreditsOf`：汇总窗口（Total credits = Credits + Extra）只取汇总窗口不重复累加；无汇总窗口时按积分类分项窗口求和；token 估算窗口 / 限流窗口不参与；`amount===0 && used>0` 按百分比估算已用；`amount > limit` 剩余为 0。
- [x] `accountCreditsOf`：纯余额窗口（`balance` 数值）与顶层 `usage.balance` 字符串回退正确；无可用读数返回 `kind:'none'`；非法值不产生 NaN。
- [x] `creditsTotalOf`：多账号求和正确（剩余 = 计数型剩余 + 余额型余额；共 = 计数型上限之和）；缺数据 / 读取失败账号计入 `missing` 且不计为 0；休息 / 封禁但有用量读数的账号照常计入；多单位时只汇总主单位并记 `excluded`；`percent` 边界（0、<1%、1 位小数、整数、100% 封顶）。
- [x] `formatCredits` / `creditsTotalText`：千分位、最多 2 位小数、去尾零；`remainingText` / `detailText` / `percentText` 各种组合与 `ok:false` 正确。
- [x] 组件与接入：`MagpieCreditsTotal.tsx` 只用 Astryx 组件（无原生 div/span、无硬编码 hex/px）；`MagpieView.tsx` 在账号页签顶部渲染，仅 `prov.usage && pdAccounts.length > 0`；`loading` / 空数据文案正确；`cuckoo.css` 新规则限定 `.cuckoo-root` 且只用主题 token。
- [x] 测试：`node scripts/test-magpie-credits-total.mjs` 全部通过；相关回归（`test-magpie-compat`、`test-magpie-usage-compact`、`test-magpie-detail-order`、`test-magpie-session-accounts`、`test-magpie-session-accounts-ui`）通过。
- [x] `client/client.js` 重建（`node --check` 通过，产物含 `cuckoo-detail-credits-total` /「所有账号总积分」/「剩余 」等文案，中文按 esbuild 转义形式匹配）。
- [x] 通用性：不按插件名 / provider id / 模型 id 写死；窗口名只用于通用措辞集合（credit/积分/point、token）判断，未知名称有回退。

### 实现备注

- 测试用虚构 provider 与通用窗口形状（不写死 WorkBuddy 等真实插件名）；可参考 `scripts/test-magpie-compat.mjs` 的 usage fixture 形状与 `scripts/test-magpie-usage-compact.mjs` 的直接导入方式（Node 原生 TS 类型擦除）。
- 构建：沙箱里 `npm run build:client` 因 `spawn EPERM` 不可用，用 `node_modules/@esbuild/win32-x64/esbuild.exe` CLI 等价参数重建（见 `scripts/build-client.mjs`：`--bundle --format=cjs --platform=browser --target=es2022 --jsx=automatic --loader:.css=text --loader:.jpg=dataurl '--define:process.env.NODE_ENV="production"' --alias:react=react19 --alias:react/jsx-runtime=react19/jsx-runtime --alias:react-dom=react-dom19 --alias:host-react=react --external:react`，banner/footer 同脚本）。
- 本会话沙箱无法启动无头浏览器，实时 DSH 窗口视觉验收由用户在桌面窗口确认；测试脚本用静态断言检查组件/接入/产物。

### 验收记录
- `node scripts/test-magpie-credits-total.mjs`：28/28 通过（逻辑用例 + 组件/接入/CSS/产物静态断言）。
- 回归：`test-magpie-compat.mjs` 10/10、`test-magpie-usage-compact.mjs` 全部断言通过、`test-magpie-detail-order.mjs` 3/3、`test-magpie-session-accounts.mjs` 17/17、`test-magpie-session-accounts-ui.mjs` 16/16 通过。
- `client/client.js` 已用 esbuild CLI 等价参数重建（production 定义生效，4.7MB），`node --check client/client.js` 通过；产物含 `cuckoo-detail-credits-total*` 类名与 `CREDITS_PROGRESS_LABEL` 常量及全部中文文案（esbuild 以 \uXXXX 大写转义输出）。
- 实测口径核对（用真实快照形状、虚构账号）：汇总窗口 `Total credits`（375，分项 `Credits` 100 + `Extra credits` 275 均为 aside）→ 单账号剩余 294.04 / 共 375、已用 80.96；两个账号汇总 → 剩余 419.04 / 共 500、已用 80.96（16%）· 共 2 个账号 · 1 个无数据。纯余额窗口与顶层 `usage.balance` 字符串均能识别；token 估算窗口不参与。
- 新增 CSS 段插在 `cuckoo.css` 的 `.cuckoo-detail-*` 区域（「会话面板环境区块」样式段之前），避免落在 session-accounts 测试的扫描区间内；`test-magpie-session-accounts-ui.mjs` 仍 16/16。
- 本会话沙箱无法启动无头浏览器，实时 DSH 桌面窗口的视觉验收未实跑（由用户在桌面窗口确认）；组件仅用 Astryx 组件与主题 token，CSS 仅 4 条 `.cuckoo-root .cuckoo-detail-credits-total*` 规则。

发布：0.0.24
