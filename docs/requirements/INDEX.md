# 需求索引

| id | 标题 | 状态 | 分支 |
| --- | --- | --- | --- |
| 261214-alya95 | 按账号注册 provider，移除老的 cuckoo 路由 | done | feat/hide-legacy-provider |
| 261214-qiqzrd | 插件图标与描述 | done | feat/plugin-icon |
| 261214-5pntr1 | 发现新版本时在管理页弹出更新对话框 | done | feat/update-dialog |
| 261214-arvyso | 取消静默下载，更新只保留提示 | done | feat/popup-only |
| 261214-9sx88n | 管理页增加「关于 / 更新」标签 | done | feat/about-tab |
| 261214-07jqi1 | 上下文被 capy 压缩后重新注入完整系统提示词 | done | main |
| 261214-wf5j6r | 引入需求建档与注释规范 | active | main |
| 261214-cleyon | 积分模型：商汤账号接入与模型列表 | done | feat/261214-cleyon-jifen-models |
| 261216-rpzf61 | 兼容 magpie 社区反代 provider 插件（Magpie 插件页） | done | feat/261216-rpzf61-magpie-provider-plugins |
| 261217-8vbb17 | 管理页视觉与交互刷新（cuckoo 主题） | active | feat/261217-8vbb17-ui-refresh |
| 261222-gjehl9 | Magpie 账号路由新增「用尽再换」（drain）轮询 | active | feat/261222-gjehl9-magpie-drain-routing |
| 261223-nt69it | Magpie 市场增加国内镜像：官方源优先、失败自动切镜像、可手动切换 | active | feat/261223-nt69it-magpie-market-mirror |
| 261223-t1gvqs | Magpie 已安装插件查询更新与单个更新（已安装列表 + 侧栏红点） | done | feat/261223-t1gvqs-magpie-plugin-updates |
| 261228-6rczkd | Magpie 订阅市场发现逻辑对齐 magpie（registry + tagged 目录） | done | feat/261223-t1gvqs-magpie-plugin-updates |
| 261229-af8500 | Magpie 插件账号导入优化 | done | feat/261229-af8500-magpie-account-import |
| 261229-csc6t7 | 重新规划 Magpie 账号轮询 | done | feat/261229-csc6t7-magpie-account-rotation |
| 261229-zb9nii | Magpie 稳定性加固、用量分桶修正与图片输入能力修复 | done | feat/261223-t1gvqs-magpie-plugin-updates |
| 261229-3gi4ls | 修复「检查更新」能查到新版本、点「立即更新」却无法更新（源码链接安装 / 热重载构建版本过期） | done | fix/261229-3gi4ls-update-apply-fix |
| 261229-k7m2qx | Magpie 加载器生命周期错误自动重试（最多 5 次） | done | fix/261229-k7m2qx-magpie-loader-stopped |
| 261229-q5sjmh | 状态栏 Magpie 账号胶囊轮播展示多个积分窗口 | done | feat/261229-q5sjmh-magpie-badge-ticker |
| 261229-8m2k4p | Magpie 请求由 cuckoo 自控重试：每账号 5 次重试后切换账号（含流式中途 terminated） | done | fix/261229-8m2k4p-magpie-stream-retry |
| 261229-bpunyo | Magpie 社区插件安装 404（npm 未发布首个版本）改用 dist 分支回退，并泛化 WorkBuddy 特判 | done | fix/261229-bpunyo-magpie-install-404 |
| 261229-w76ibp | Magpie 插件与 provider 展示名对齐官方（WorkBuddy 国际版等内置订阅中文名） | done | feat/261229-w76ibp-provider-display-name |
| 261229-yns4r6 | Magpie 插件详情账号额度区紧凑化 | done | feat/261229-yns4r6-magpie-usage-compact |
| 261229-uz1caq | 状态栏 Magpie 账号胶囊：纯数值轮播、悬停气泡与点击额度详情卡片 | done | feat/261229-uz1caq-magpie-badge-popover |
| 261229-acc3xp | Magpie 账号选择导出与从导出文件导入 | done | feat/261229-acc3xp-magpie-account-export |
| 261229-emp2rsp | Magpie 空响应（EMPTY_RESPONSE）纳入自控重试：每账号 5 次重试后切换账号 | done | fix/261229-emp2rsp-magpie-empty-response-retry |
| 261229-r4cc0n | 热重载期间安装 Magpie 插件后 provider 不出现（「这个插件没有提供可用的 provider」） | done | fix/261229-r4cc0n-raccoon-provider |
| 261229-d5pl4y | 全仓兼容性与「为某个插件硬写」审计（display-name 复核 + Magpie 插件兼容性） | done | fix/261229-d5pl4y-display-name-audit |
| 261229-u1m17n | Magpie 服务商详情交互原型 | done | docs/261229-u1m17n-magpie-detail-prototype |
| 261229-d3t4il | 服务商详情弹窗接入账号/模型/高级设置页签与用量折叠 | done | feat/261229-d3t4il-magpie-detail-integrate |
| 261229-h00k5x | Magpie 插件通用高级 hook / 协议兼容（auth.action / calls / import / 后台续期 / 高级字段 / options） | done | feat/261229-h00k5x-magpie-hooks-compat |
| 261229-v3r1fy | Magpie 近期改动隔离验收与真实回归测试（loader-host/SSE/热重载/无头浏览器/导出导入） | done | test/261229-v3r1fy-magpie-acceptance |
| 261229-n4m7wq | 移除 Magpie provider 展示名的内置硬映射，改为插件 name / id 回退 | done | fix/261229-n4m7wq-remove-display-name |
| 261229-x7k2pd | 导出/导入账号弹窗内容超出时中间列表区出现纵向滚动条，并整理「全选 / 全不选」按钮 | done | fix/261229-x7k2pd-export-dialog-scroll |
| 261229-2amg1z | Magpie 详情原型按路由排列账号并移除状态列 | done | docs/261229-2amg1z-magpie-route-order |
| 261229-8xuk08 | Magpie 原型的各项用量共用账号小圆环 | done | docs/261229-8xuk08-magpie-mini-rings |
| 261229-l5ga6r | Magpie 详情原型按需显示模型操作与突出免费标记 | done | docs/261229-l5ga6r-magpie-model-hover |
| 261229-r9zs8h | Magpie 详情原型突出汇总额度与分项读数 | done | docs/261229-r9zs8h-magpie-quota-layout |
| 261229-co9vms | 服务商详情对齐交互原型，按路由展示账号、分层展示额度和模型操作 | done | feat/261229-co9vms-magpie-detail-ui |
| 261229-41op4k | Magpie 详情按账号展开与收起用量 | done | feat/261229-41op4k-magpie-account-toggle |
| 261229-2hr6wy | Magpie 账号行显示下次额度重置日期 | done | feat/261229-2hr6wy-magpie-next-reset |
| 261229-c72akp | Magpie 账号列表展示多组额度重置倒计时 | done | feat/261229-c72akp-magpie-reset-countdowns |
| 261229-n5g5q2 | Magpie 服务商详情默认不自动刷新用量，刷新按钮后显示上次刷新时间 | done | feat/261229-n5g5q2-magpie-manual-usage-refresh |
| 261229-22g7lg | 账号休息时手动测试是否解除限制，并把账号详情弹窗调大 | done | feat/261229-22g7lg-magpie-rest-probe-bigger-detail |
| 261229-gn84a7 | 一键测试所有休息中的账号（逐个探测、两次之间间隔等待） | done | feat/261229-gn84a7-magpie-rest-probe-all |
| 261229-3gi4ls | 修复「检查更新」能查到新版本、点「立即更新」却无法更新（源码链接安装 / 热重载构建版本过期） | active | fix/261229-3gi4ls-update-apply-fix |
| 261229-k7m2qx | Magpie 加载器生命周期错误自动重试（最多 5 次） | active | fix/261229-k7m2qx-magpie-loader-stopped |
| 261229-q5sjmh | 状态栏 Magpie 账号胶囊轮播展示多个积分窗口 | active | feat/261229-q5sjmh-magpie-badge-ticker |
| 261229-8m2k4p | Magpie 请求由 cuckoo 自控重试：每账号 5 次重试后切换账号（含流式中途 terminated） | active | fix/261229-8m2k4p-magpie-stream-retry |
| 261229-bpunyo | Magpie 社区插件安装 404（npm 未发布首个版本）改用 dist 分支回退，并泛化 WorkBuddy 特判 | active | fix/261229-bpunyo-magpie-install-404 |
| 261229-w76ibp | Magpie 插件与 provider 展示名对齐官方（WorkBuddy 国际版等内置订阅中文名） | active | feat/261229-w76ibp-provider-display-name |
| 261229-yns4r6 | Magpie 插件详情账号额度区紧凑化 | active | feat/261229-yns4r6-magpie-usage-compact |
| 261229-uz1caq | 状态栏 Magpie 账号胶囊：纯数值轮播、悬停气泡与点击额度详情卡片 | active | feat/261229-uz1caq-magpie-badge-popover |
| 261229-acc3xp | Magpie 账号选择导出与从导出文件导入 | active | feat/261229-acc3xp-magpie-account-export |
| 261229-emp2rsp | Magpie 空响应（EMPTY_RESPONSE）纳入自控重试：每账号 5 次重试后切换账号 | active | fix/261229-emp2rsp-magpie-empty-response-retry |
| 261229-r4cc0n | 热重载期间安装 Magpie 插件后 provider 不出现（「这个插件没有提供可用的 provider」） | active | fix/261229-r4cc0n-raccoon-provider |
| 261229-d5pl4y | 全仓兼容性与「为某个插件硬写」审计（display-name 复核 + Magpie 插件兼容性） | active | fix/261229-d5pl4y-display-name-audit |
| 261229-u1m17n | Magpie 服务商详情交互原型 | active | docs/261229-u1m17n-magpie-detail-prototype |
| 261229-d3t4il | 服务商详情弹窗接入账号/模型/高级设置页签与用量折叠 | active | feat/261229-d3t4il-magpie-detail-integrate |
| 261229-h00k5x | Magpie 插件通用高级 hook / 协议兼容（auth.action / calls / import / 后台续期 / 高级字段 / options） | active | feat/261229-h00k5x-magpie-hooks-compat |
| 261229-v3r1fy | Magpie 近期改动隔离验收与真实回归测试（loader-host/SSE/热重载/无头浏览器/导出导入） | active | test/261229-v3r1fy-magpie-acceptance |
| 261229-n4m7wq | 移除 Magpie provider 展示名的内置硬映射，改为插件 name / id 回退 | active | fix/261229-n4m7wq-remove-display-name |
| 261229-x7k2pd | 导出/导入账号弹窗内容超出时中间列表区出现纵向滚动条，并整理「全选 / 全不选」按钮 | active | fix/261229-x7k2pd-export-dialog-scroll |
| 261229-2amg1z | Magpie 详情原型按路由排列账号并移除状态列 | active | docs/261229-2amg1z-magpie-route-order |
| 261229-8xuk08 | Magpie 原型的各项用量共用账号小圆环 | active | docs/261229-8xuk08-magpie-mini-rings |
| 261229-l5ga6r | Magpie 详情原型按需显示模型操作与突出免费标记 | active | docs/261229-l5ga6r-magpie-model-hover |
| 261229-r9zs8h | Magpie 详情原型突出汇总额度与分项读数 | active | docs/261229-r9zs8h-magpie-quota-layout |
| 261229-co9vms | 服务商详情对齐交互原型，按路由展示账号、分层展示额度和模型操作 | active | feat/261229-co9vms-magpie-detail-ui |
| 261229-41op4k | Magpie 详情按账号展开与收起用量 | active | feat/261229-41op4k-magpie-account-toggle |
| 261229-2hr6wy | Magpie 账号行显示下次额度重置日期 | active | feat/261229-2hr6wy-magpie-next-reset |
| 261229-c72akp | Magpie 账号列表展示多组额度重置倒计时 | active | feat/261229-c72akp-magpie-reset-countdowns |
| 261229-n5g5q2 | Magpie 服务商详情默认不自动刷新用量，刷新按钮后显示上次刷新时间 | active | feat/261229-n5g5q2-magpie-manual-usage-refresh |
| 261229-22g7lg | 账号休息时手动测试是否解除限制，并把账号详情弹窗调大 | active | feat/261229-22g7lg-magpie-rest-probe-bigger-detail |
| 261229-o6npsf | 额度优先（quota）路由可配置「额度使用上限」（默认 80%） | done | feat/261229-o6npsf-magpie-quota-usage-limit |
| 261229-uo5425 | 账号详情显示每个账号是否正在使用中以及正在使用的对话/请求数 | done | feat/261229-uo5425-magpie-account-active-count |
| 261230-ixnzz1 | 服务商详情未选择模型时阻止关闭并提示切到模型页签 | done | feat/261230-ixnzz1-magpie-detail-model-required |
| 261231-njdbzx | 服务商详情未选择模型时允许关闭并提醒 | done | feat/261231-njdbzx-magpie-detail-model-warn-close |
| 261231-4plvqy | Magpie 市场搜索并入 npm 搜索源（对齐 magpie 搜索结果） | done | feat/261231-4plvqy-magpie-market-npm-search |
| 261231-3h8mfg | 状态栏 Magpie 额度详情卡片视觉改版（对齐账号页用量区风格） | done | feat/261231-3h8mfg-magpie-badge-detail-restyle |
| 261231-m3zt8l | 服务商详情未选择模型时关闭前弹窗提醒（去选择模型 / 暂不设置） | done | feat/261231-m3zt8l-magpie-detail-model-warn-popup |
| 261231-gd8f3i | 修复更新 Magpie 插件后加载失败（ENOENT 旧 .pnpm 版本目录） | done | fix/261231-gd8f3i-magpie-plugin-update-reload |
| 261231-o3uhog | Magpie 首次接入与模型选择 | done | feat/261231-o3uhog-magpie-onboarding |
| 270101-vn587t | Magpie AI 引导使用（工具、/cuckoo 命令、指南与管理页问 AI） | done | feat/270101-vn587t-magpie-ai-guide |
| 270102-d7jqux | 修复 macOS 上安装 Magpie 插件报「pnpm 启动失败：spawn pnpm ENOENT」 | done | fix/270102-d7jqux-magpie-macos-pnpm-runtime |
| 270102-k3m9xw | 会话面板「环境」区块展示当前会话的 Magpie 账号列表（按轮询排序、最多 3 条折叠） | done | feat/270102-session-accounts |
| 270102-50n7a5 | 服务商详情「账号」页签顶部展示所有账号的总积分 | done | feat/270102-50n7a5-credits-total |
| 270102-mf7x2a | 模型指纹一键测试（AI 对话框入口，一键测试本机每个模型并判断其真实身份） | active | feat/270102-mf7x2a-model-fingerprint-test |
