# 更新日志

## dsh-cuckoo 0.0.24

### 会话面板「环境」区块：显示当前会话的 Magpie 账号列表
- DSH 右侧会话面板的「环境」区块（与项目目录、本地变更同一块）新增 Magpie 账号列表：状态环 + 账号名 + 「当前」标记 + 「使用中 · N」/「空闲」+ 套餐标签（如「免费版」）。
- 默认最多显示 3 条，其余折叠为「展开全部 N 个 / 收起」；展开状态在 15 秒轮询刷新时保持，切换会话自动折叠。
- 顺序按当前服务商的轮询机制排列：额度优先（与服务端选号/账号详情同一套排序）、用尽再换、轮询（本会话粘性账号在前）、按账号拆路由；当前使用的账号固定第一条。
- 只有当前会话走过 Magpie 路由时才显示；不自动跳转、不发起任何写操作。

### 服务商详情「账号」页签顶部：所有账号总积分
- 账号列表上方新增汇总卡片：显示所有账号的剩余积分 / 总积分、已用数量与百分比进度条，并标明计入账号数、无数据账号数与其他单位未计入数。
- 口径通用：自动识别汇总窗口（如 Total credits = Credits + Extra credits）避免重复累加；没有汇总窗口时按积分类分项窗口求和；纯余额型窗口（balance / 余额字符串）也能汇总；token 估算窗口不参与。
- 只读展示，随「刷新用量」更新；不受「全部 / 休息中」筛选影响。

### 兼容性加固：缺少某些界面区域的旧版 DSH 也能正常安装
- 客户端所有 slot 注册改为容错注册（`src/client/slotCompat.ts` 的 `registerSlot`）：宿主版本较旧、没有右侧会话面板或输入框下方状态栏等 slot 时，只跳过对应界面并 `console.warn` 一次，不再让插件加载失败；cuckoo 管理页照常可用。

### 测试
- 新增 `scripts/test-client-slot-compat.mjs`（9/9）、`scripts/test-magpie-session-accounts.mjs`（17/17）、`scripts/test-magpie-session-accounts-ui.mjs`（16/16）、`scripts/test-magpie-credits-total.mjs`（28/28）。
- 相关回归：`test-magpie-compat.mjs` 10/10、`test-magpie-usage-compact.mjs` 全部断言通过、`test-magpie-detail-order.mjs` 3/3、`test-magpie-ai-guide.mjs` 30/30。

### 升级
- 在 DSH 插件页升级到 0.0.24 后重启 DSH；或执行：
  `pnpm add dsh-cuckoo@0.0.24 --dir "$env:USERPROFILE\.dsh\profiles\desktop"`

---

## dsh-cuckoo 0.0.23

- Magpie 首次接入简化：全新「快速开始」流程（搜索服务 / 插件 → 安装 → 登录 → 选模型一条龙），已安装插件在服务商详情里统一管理（账号 / 模型 / 高级设置）。
- Magpie AI 助手：管理页新增「不会用？问 AI」主按钮，按需新建独立对话并只在该会话启用 Magpie 工具；AI 可直接推荐/安装/卸载/更新/启停插件、选模型、改路由策略与额度上限，登录由 AI 返回授权链接。
- 修复 macOS 上安装 Magpie 插件报「pnpm 启动失败：spawn pnpm ENOENT」：按平台定位 DSH 自带的 node/pnpm 运行时（macOS 走 `Contents/Resources`）。

## dsh-cuckoo 0.0.22

- 状态栏 Magpie 账号胶囊与额度详情卡片改版，账号页签用量区更紧凑，支持手动刷新用量与「上次刷新」时间显示。
- 服务商详情支持按路由排列账号、多组额度重置倒计时、账号休息手动探测、一键测试所有休息中的账号。
- 修复更新 Magpie 插件后加载失败（旧 `.pnpm` 版本目录 ENOENT）与 Magpie 加载器生命周期错误自动重试。
