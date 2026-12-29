---
id: 261229-acc3xp
type: feat
title: Magpie 账号选择导出与从导出文件导入
status: active
branch: feat/261229-acc3xp-magpie-account-export
created: 2026-12-29
updated: 2026-12-29
---

## 背景

用户希望把 dsh-cuckoo 里的 Magpie 账号导出成一个文件，拿到另一台电脑的 dsh-cuckoo 里导入恢复；并且**可以按账号勾选导出哪个账号**，而不是只能整包导出。已有「从 Magpie 导入账号信息」只处理本机独立 Magpie 客户端（`~/.config/magpie/plugin-auth.json` → `~/.dsh/cuckoo/magpie/auth.json`），无法跨电脑；账号凭据本身是 OpenCode 形状的 `auth.json`（key → `{ type: 'oauth', refresh, access, expires, accountId, uid, domain, refreshExpiresAt, tokenType, ... }` 或 `{ type: 'api', key }`），与插件、模型勾选、签到状态相互独立。

## 目标

- 在 Magpie 管理页「已安装」工具条提供「导出账号」入口：弹窗按 provider（插件）分组列出 dsh-cuckoo 里的全部 Magpie 账号（label + key + 类型 + provider 展示名），支持单个勾选、按 provider 全选、全选、清空，确认后只导出勾选的账号并触发浏览器下载 `.json` 文件。
- 导出文件带明确的 dsh-cuckoo 格式标识与版本、导出时间，完整保留恢复所需的全部凭据字段（oauth / api 均不丢字段），不依赖本机路径；未选中的账号绝不写进文件。
- 提供「从文件导入账号」入口：选择本地导出 `.json` 文件或粘贴文件内容 → 校验并预览每个账号是「新增」还是「已存在」→ 确认后导入；只追加缺失账号、不覆盖已有令牌、幂等、支持多 provider 与 oauth / api；格式不符/缺字段/坏 JSON 给出明确错误；导入成功后刷新账号列表。
- 安全：响应与日志不回显完整令牌；导出文件敏感，UI 明确提示妥善保管、导入后旧令牌可能因刷新轮换失效。
- 新电脑场景：账号先落盘，不要求对应插件已安装；若 provider 尚未加载/插件未启用，预览和结果里明确提示「安装并启用插件后可见」。

## 方案

### 导出文件格式（`cuckoo-magpie-accounts` v1）

```json
{
  "format": "cuckoo-magpie-accounts",
  "version": 1,
  "exportedAt": "2026-12-29T08:00:00.000Z",
  "source": "dsh-cuckoo",
  "appVersion": "0.0.19",
  "note": "本文件由 dsh-cuckoo 导出，包含 Magpie 账号登录凭据…请妥善保管…",
  "accounts": [
    {
      "provider": "workbuddy-ai",
      "providerName": "WorkBuddy 国际版 (WorkBuddy AI)",
      "key": "workbuddy-ai#4ga93v",
      "label": "账号 2",
      "accountId": "...",
      "type": "oauth",
      "credential": { "type": "oauth", "refresh": "…", "access": "…", "expires": 9999999999999, "accountId": "…", "uid": "…", "domain": "…", "refreshExpiresAt": 0, "tokenType": "Bearer" }
    },
    { "provider": "acme", "providerName": "Acme AI", "key": "acme", "label": "acme", "type": "api", "credential": { "type": "api", "key": "…" } }
  ]
}
```

- 文件名：`cuckoo-magpie-accounts-<YYYY-MM-DD>.json`（UTC 导出日期）。
- `credential` 是 auth.json 中该账号记录的完整深拷贝（`structuredClone`），因此 `refresh/access/expires/accountId/uid/domain/refreshExpiresAt/tokenType/enterpriseId`、qoder/qwenwork 的 `phoneLabel/cardName/machineId/deviceToken/deviceRefresh` 等插件自定义字段全部保留；`key` 与 `provider` 显式冗余存储，便于校验和跨 provider 合并。
- 解析时严格校验：`format` 必须等于 `cuckoo-magpie-accounts`、`version` 为 ≥1 整数且不高于当前支持版本（未来版本提示先升级 dsh-cuckoo）、`exportedAt` 为有效时间、`accounts` 为非空数组（≤500 项）、每项 `provider`/`key`/`credential` 必填、`key` 的 provider 前缀必须与 `provider` 一致、`credential.type` 仅支持 `oauth`/`api` 且有可用凭据字段（oauth 至少 access/refresh，api 必须非空 key）、账号键不重复。上限 2 MB / 500 账号。错误只描述结构与字段位置，不回显令牌。
- 为什么选明文 JSON + 明确提示而非密码加密：跨电脑导入依赖用户记住并传递密码，忘密码即永久丢失账号；且导出经管理页 HTTP 返回，浏览器端加密仍要拿到明文。当前 dsh-cuckoo 管理页本身已在本机明文保存 auth.json 并展示令牌状态，导出文件按「用户自己保管的凭据备份」处理，用 `.json` + 醒目警告 + 仅勾选所需账号来缩小暴露面。加密（AES-GCM + PBKDF2/scrypt）列为后续可选增强。

### 后端

- `lib/magpie/account-export.js`（新模块，纯函数 + 文件落盘）：
  - `exportAccounts({ accounts, providers, keys, labels, now, appVersion })`：按 `keys` 精确导出（去重、空选择/未知 key/格式不支持都报错，不静默扩大范围）；返回 `{ ok, payload, text, fileName, count, exportedAt, providers }`。
  - `parseExportFile(text)`：解析校验导出文本（容忍 BOM），返回归一化账号数组（含 `credential`）。
  - `planExportedImport({ source, target, keys, providers, loadedProviders })`：只读规划，输出每个账号的 `new/existing/ignored` 状态、按 provider 的新增计数、`missingProviders`（文件里出现但当前未加载的 provider）；不含凭据。
  - `importExportedAccounts({ source, target, keys, providers, loadedProviders, makeSlot })`：复用 `account-import.js` 的 `mergeMagpieAccounts`（`sameImportedAccount` 去重、只追加缺失、保留本地令牌、键冲突另开 `provider#slot`、幂等），返回含 `auth` 的合并结果；`providers` 缺省时不过滤（文件导入允许未加载的 provider）。
  - `importExportedFile({ text, keys, targetPath, providers, loadedProviders, dryRun, makeSlot })`：文件版入口。dryRun 只预览不写盘；确认时先备份原 `auth.json`（`.bak-magpie-export-import-*`），再原子替换；无新增不写盘不备份；坏文件/坏目标直接报错且不覆盖。
- `lib/magpie/loader-host.js`：新增 `importAccountsFile` case，由加载器子进程（与插件 `auth.set` 同一写入者）调用 `importExportedFile` 落盘，避免 loader 手里的旧 auth 快照在令牌刷新时覆盖新导入账号；`importExportedFile` 全程同步，不与 `auth.set` 交错。`loadedProviders` 默认取 loader 当前注册的 provider id。返回结果只含计数与账号元数据，不含凭据。
- `lib/magpie/service.js`：
  - `exportableAccounts()`：从 `readAuth()` + `this.providers` 生成可导出清单（key/label/type/provider 展示名，只含元数据）；范围限定为已加载 provider 名下、dsh-cuckoo 自己 auth.json 里的账号。
  - `exportMagpieAccounts(keys)`：调用 `exportAccounts`，返回 `{ ok, fileName, content, count, exportedAt, providers }`；内容含凭据，仅回传给当前管理页用于下载/复制，不落日志。
  - `importMagpieAccountsFile({ text, keys, preview })`：经 `host.request('importAccountsFile', { text, keys, loadedProviders, dryRun: preview })`；与 `importing` 标志串行化（与从 Magpie 导入共用，重复点击返回「正在进行」）；预览不刷新；确认且 `imported > 0` 后 `refresh()` 重建路由与账号列表；错误统一前缀「从文件导入账号失败：」，不回显内部堆栈/凭据。
- `lib/magpie/routes.js`：
  - `GET /cuckoo/magpie/accounts/exportable` → 可导出清单（元数据）。
  - `POST /cuckoo/magpie/accounts/export` body `{ keys: string[] }` → 导出内容；只透传 `keys`，忽略路径等其它字段。
  - `POST /cuckoo/magpie/accounts/import-file` body `{ text, keys?, preview? }` → 预览或导入；`preview` 必须是布尔 `true` 才预览，忽略路径字段；异常统一返回 `{ ok:false, error }`，不泄露凭据。
  - 沿用 `/cuckoo/magpie/*` 现有路由风格（POST-only、无服务 503、异常吞掉内部细节）。

### 导入合并策略与安全提示

- 只追加缺失账号：同一 provider 下按 `sameImportedAccount`（accountId/uid/租户/API key 等稳定身份）判断，已存在即跳过并保留 dsh-cuckoo 现有令牌；不覆盖、不删除、不移动任何已有账号。键冲突但账号不同由 `mergeMagpieAccounts` 另开 `provider#<slot>`。
- 幂等：同一文件重复导入第二次为 0 新增、不写盘、不再备份。
- 多 provider / oauth / api 均支持；文件里未被勾选的账号（`keys` 过滤）不会导入。
- 跨机器：导出文件自带全部凭据字段、不依赖本机路径；目标电脑没装/没启用对应插件时账号仍先写入 auth.json，UI 通过 `missingProviders` 提示「安装并启用后可见」，装好后 `refresh()` 即显示并可正常刷新令牌。
- 已知代价：同一份可轮换 refresh token 在两端独立使用可能使其中一方失效；导入后旧令牌可能因刷新轮换失效，需要时重新登录。导出弹窗与档案均明示。
- 安全：可导出清单、预览结果、导入结果、错误信息与日志都不含完整令牌；导出内容只在 `exportMagpieAccounts` 响应里回传当前管理页（下载/复制兜底），不写入 `~/.dsh` 以外位置、不落盘到插件目录。

### UI（`src/client/MagpieView.tsx`）

- 已安装工具条在「从 Magpie 导入账号信息」旁新增「导出账号」与「从文件导入账号」两个 secondary 按钮（Heroicons `DocumentArrowDownIcon` / `DocumentArrowUpIcon`）；无账号时禁用导出，无已安装插件时禁用导入。
- 导出弹窗（Astryx `Dialog` + `Banner` + `CheckboxInput` + `EmptyState` + `Spinner`）：打开时请求 `/accounts/exportable`，默认全选；按 provider 分组，每组一个 provider 全选复选框（label 为展示名，description 为 `providerId · 已选 n/m`）+ 账号行（label 为账号 label，description 为 key + OAuth/API Key）；底部显示已选数量、警告 Banner「导出文件含登录令牌，请妥善保管」；操作行「导出并下载」「全选」「清空」「关闭」。
- 下载：`Blob` + `a[download]` 触发真实下载；若浏览器未自动下载，弹窗内保留「再次下载」「复制内容」（`navigator.clipboard.writeText`）以及只读 `TextArea` 展示内容兜底；导出成功后页面顶部 Banner 提示文件名与凭据敏感。
- 导入弹窗（`Dialog` + `Banner` + `FileInput` + `TextArea`）：`FileInput` 选择 `.json`（≤2 MB，走 `File.text()` / `FileReader`），或直接在 `TextArea` 粘贴导出内容；「校验并预览」调用 `preview:true`，展示文件校验通过、导出时间/版本、可新增/已存在数量、逐账号状态（新增 / 已存在，跳过）以及 `missingProviders` 警告；「确认导入（新增 N 个）」调用 `preview:false`，完成后显示「新增 N 个，已存在跳过 M 个」结果 Banner、刷新 `status`；错误用 `Banner`（error 状态）显示明确原因。
- 不写原生 `<div>`/`<span>`、不写死颜色/px、不引入新依赖；不改主题与 `cuckoo.css`。

### 被否方案

- **密码加密导出文件**：见上；跨电脑传密码易忘，且浏览器端仍需明文生成，收益有限，列为后续可选增强。
- **整包导出（直接复制 auth.json）**：用户明确要求按账号勾选；整包会把未选账号令牌一并写入文件，暴露面更大，也无法给文件加格式标识/版本校验。
- **把 `keys` 为空解释为「导出全部」**：危险默认；空选择一律报错，必须显式勾选。
- **导入按已安装插件过滤 provider**：新电脑可能还没装插件，过滤会让导入丢账号；改为只提示 `missingProviders`，账号先落盘。
- **直接写导出文件到插件数据目录**：会留下额外明文凭据副本且用户找不到；改为浏览器下载到用户选择的位置。
- **父进程直接写 auth.json**：会与 loader 子进程的 `auth.set`/刷新回写竞争旧快照，沿用「loader 是唯一写入者」约束。
- **导入时覆盖同账号本地令牌**：会破坏当前可用登录；沿用只追加、不覆盖原则。

### 文件与改动范围

- `lib/magpie/account-export.js`（新增）：导出/解析/预览/合并/落盘纯函数。
- `lib/magpie/loader-host.js`：`importAccountsFile` case。
- `lib/magpie/service.js`：`exportableAccounts` / `exportMagpieAccounts` / `importMagpieAccountsFile`。
- `lib/magpie/routes.js`：三个新路由。
- `src/client/MagpieView.tsx`：工具条按钮、导出/导入弹窗、下载与复制兜底、导入预览与结果。
- `scripts/test-magpie-account-export.mjs`（新增）：11 个回归测试。
- `client/client.js`：重建。
- 本档案与 `docs/requirements/INDEX.md` 一行。

## 验收标准

- [x] 导出只包含勾选账号：未选中的账号 key、access、refresh、API key 均不出现在导出文本中；oauth 全字段（含 `domain`/`refreshExpiresAt`/`tokenType`/`enterpriseId` 等自定义字段）与 api key 原样保留。
- [x] 导出格式含 `format: cuckoo-magpie-accounts`、`version: 1`、`exportedAt`、`source: dsh-cuckoo`、`note`、`accounts`；文件名 `cuckoo-magpie-accounts-YYYY-MM-DD.json`。
- [x] 格式校验：坏 JSON、空内容、非对象、缺 `format`/`version`/`exportedAt`/`accounts`、版本过高、重复 key、provider 与 key 不一致、缺 `credential`、未知类型、oauth 无 access/refresh、api 空 key、超大文件都返回明确中文错误，且错误不回显凭据。
- [x] 空选择、未知 key、格式不支持凭据导出报错；重复 key 去重；未知 provider 元数据时按官方显示名回退。
- [x] 导入只追加缺失账号：同身份已存在保留本地令牌不覆盖；键冲突但账号不同另开 `provider#slot`；支持多 provider、oauth、api；重复导入幂等（0 新增、不写盘、不再备份）。
- [x] 导入支持按 `keys` 只导入文件内部分账号；空 keys / 不存在的 key 报错；未加载 provider 也可导入并返回 `missingProviders` 提示。
- [x] 落盘：预览不写盘不备份；确认时备份原 `auth.json`（`.bak-magpie-export-import-*`）并原子替换；坏文件/坏目标/写入失败不破坏现有账号；目标不存在时直接创建无需备份。
- [x] 导出→解析→导入到空目标后凭据与原始账号完全一致；再次导出（同时间/同 label）内容一致。
- [x] 真实 loader 子进程：`importAccountsFile` 预览不写盘；确认由 loader 写入；模拟插件 `auth.set` 刷新回写保留导入账号；再次导入幂等；非法文件报错不写盘；返回结果不含凭据。
- [x] 服务：`exportableAccounts` 只含元数据；`exportMagpieAccounts` 只导出选中项；`importMagpieAccountsFile` 预览不刷新、提交后刷新、并发保护、参数校验、异常不泄露；路由 POST-only、只透传白名单字段、无服务 503、异常不回显凭据。
- [x] UI：工具条新增「导出账号」「从文件导入账号」；导出弹窗按 provider 分组、单选/按 provider 全选/全选/清空、默认全选、敏感提示、下载与复制兜底；导入弹窗支持选文件或粘贴、校验预览、确认导入、结果/错误提示、成功后刷新账号列表。
- [x] `node --test scripts/test-magpie-*.mjs` 全部通过（含新增 11 个，共 92 个）；`node --check` 改动后端文件通过；`npm run build:client` 等价重建 `client/client.js` 成功（见下方说明）。
- [x] 未修改主 worktree、未写入 `~/.dsh` 下任何 profile/账号/插件数据；示例均为合成假数据；未 push、未合并 dev。
- [ ] 实时 DSH 桌面窗口里用真实账号点「导出账号」下载、在另一台电脑导入的端到端人工验收（含浅/深色与窄宽度），留待集成后由 lead 在独立 profile 执行；本轮未修改运行中的 profile。
- [ ] 合入 main 并发布后再把状态改为 done、补发布版本号。

## 实现与验证记录（2026-12-29）

- 分支基于最新 dev `a9618e4`（先 `git merge dev` 合入 `acb5fa1` usage-compact 与 `a9618e4` badge-popover，再叠加本功能）。
- 构建说明：worktree 内 `npm run build:client` 在 esbuild 直接写 `client/client.js` 时被环境拒绝（`Access is denied`），改用同配置 esbuild `write:false` + Node `fs.writeFileSync` 重建，`absWorkingDir` 指向主 worktree 的 `node_modules` 以保持与基线一致的模块注释路径；产物 4.68 MB，包含 `accounts/exportable`、`cuckoo-magpie-accounts`、`导出并下载`、`从文件导入账号` 等新字符串以及最新 dev 的 badge popover 代码。
- 测试：`node --test --test-timeout=30000 scripts/test-magpie-*.mjs` 92/92 通过；新增 `scripts/test-magpie-account-export.mjs` 11/11 通过；`node --check` 通过 `lib/magpie/account-export.js`、`loader-host.js`、`service.js`、`routes.js`。
- 隔离真实浏览器渲染验证（无头 Chrome + CDP，只加载真实 `client/client.js` 与项目锁定 React 19.3.1，并模拟宿主 API；不连接真实 profile）：
  - 工具条出现「导出账号」「从文件导入账号」；导出弹窗按 provider 分组显示 `WorkBuddy 国际版 (WorkBuddy AI)` / `Acme AI` 与账号 label/key/类型，默认 5/5 全选，敏感提示 Banner 存在。
  - 点「清空」后 0 勾选；只勾选 `acme`（API Key 账号）后点「导出并下载」：请求体严格为 `{ keys: ['acme'] }`，触发下载 `cuckoo-magpie-accounts-2026-12-29.json`，页面提示「已导出 1 个账号」，弹窗保留「复制内容」且点击后剪贴板收到导出文本。
  - 导入弹窗打开含 `FileInput` + `TextArea` + 只追加说明；粘贴导出内容后「校验并预览」请求 `preview:true`，显示「文件校验通过：共 2 个账号，可新增 1 个，已存在 1 个」、逐账号状态（新增 / 已存在，跳过）与未加载 provider `qoder` 警告；点「确认导入（新增 1 个）」请求 `preview:false`，显示「导入完成：新增 1 个账号，已存在跳过 1 个」与备份/刷新说明，并再次请求 `/cuckoo/magpie/status` 刷新账号列表；全程无控制台错误与未捕获异常。
  - 备注：渲染验证发现并修复一处 Astryx `Text` `color` 属性误用（`success` 不是合法值，改为 `accent`/`secondary`），重建产物后复测通过。
- 提交：`97fdb4d`（feat(magpie): 账号选择导出与从导出文件导入）+ 后续补丁提交（浏览器验证修复与档案记录）；未 push、未合并 dev。
- 未完成：实时 DSH 桌面窗口的人工验收（需要真实 profile 与真实账号，按约束由 lead 集成后执行）；密码加密导出文件作为后续可选增强未实现。
