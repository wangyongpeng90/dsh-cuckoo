---
id: 261217-8vbb17
type: feat
title: 管理页视觉与交互刷新（cuckoo 主题）
status: active
branch: feat/261217-8vbb17-ui-refresh
created: 2026-12-17
updated: 2026-12-17
---

## 背景

管理页（积分模型、系统提示词、客户端免费模型、Magpie 插件、Cuko API 网关、关于 / 更新）目前使用 Astryx 默认 neutral 主题，页面只做了最小排版：

- 内容列被限制在 800px 且居中，1640px 的宿主面板两侧留下大片空白；顶部只有孤立的「刷新」按钮和状态点，没有页标题。
- 侧栏只有文字链接，没有图标和品牌标识，当前选中态只靠一层浅灰底色。
- 多处用 Badge 表示状态或错误（如「加载器就绪」「已安装」「开发中功能不完善」），不符合项目「Badge = counts only」约定。
- 服务商列表用 Avatar 显示首字，但 Avatar 语义是人物/团队；商汤详情的模型样图卡片、玻尔详情页和 Magpie 长列表都缺少清晰的层级与留白。
- 部分文案不统一（`cuk api`、`cuko api`、`cukoo` 混用），失败/空状态直接是一行小字。

本轮同时把用户先前安装的四个前端设计 Skill 纳入分支管理（commit `chore(skills)`），并据此刷新管理页的视觉与交互。

## 目标

1. 在不改动任何后端接口、数据结构和业务动作的前提下，给管理页一套有辨识度的视觉身份：延续项目图标与横幅的棕玫/梅子色系，做成适合开发者工具的控制台气质。
2. 建立清晰的页面骨架：有品牌标识和图标导航的侧栏、统一页头（标题 + 一句说明 + 全局状态/刷新）、更宽的内容列、按视图分组的主题卡片。
3. 让六个视图各自有明确的重点：积分模型是入口服务卡片与鹈鹕实测画廊；玻尔/商汤详情有完整的返回路径和主操作；提示词是编辑表单 + 段清单；免费模型是账号、代理、模型三段；网关是已配置列表 + 添加表单；关于页是版本信息 + 更新操作；Magpie 拆成已安装、Provider 与账号、订阅市场、npm 安装四块。
4. 补齐无障碍与细节：每页一个 h1、状态不只靠颜色、错误用 Banner/文字而非 Badge、键盘焦点可见、按钮有按压反馈、支持 prefers-reduced-motion、支持浅色/深色两套 token。
5. 构建产物 `client/client.js` 与源码一起提交，保证安装即可用。

## 方案

### 四个 Skill 的取舍

| Skill | 采用的指导 | 未采用及原因 |
| --- | --- | --- |
| `frontend-design` | 从主题对象取材（cuckoo / 鸟 / 鹈鹕样图）；一套克制的梅子色 token；标题排版作为主动设计；只在一个地方用最强表达（商汤的模型实测画廊）；避免暖米色 + 衬线 + 陶土色等默认 AI 风格。 | 不另起炉灶做营销落地页，保留现有管理页信息架构。 |
| `design-taste-frontend` | 真实产品 UI 优先；每个区域一个想法；边缘对齐；真实图标（Heroicons / 内置图标）；交互态与按下反馈；空状态、错误文案说清楚下一步；深浅色都检查。 | 它是面向独立营销站的完整门禁（启动脚本、滚动 moment、照片、第三方效果等），管理面板是嵌入 DSH 的既有 Astryx 应用，不套用其独立站点脚手架，也不引入照片/WebGL/场景。 |
| `emil-design-eng` | 按频率决定是否动效：只给按钮、卡片、开关等交互加短促反馈（约 120–180ms、自定义 ease-out）；只动 transform/opacity；`scale(0.97)` 按压；模态居中不变形；`prefers-reduced-motion` 降级；不用 `transition: all`。 | 不给页面加载/键盘高频操作加大段入场动画；不新增 Framer Motion 依赖。 |
| `advanced-ui-synthesis` | 先盘点已有组件（Astryx 的 AppShell/SideNav/Section/List/Grid/ClickableCard/Banner/EmptyState/Blockquote 等），用现有组件组合而不是从零写控件；用 token 而非硬编码色值；给焦点/按压/悬停状态。 | 其默认假设是 Next.js + Tailwind + shadcn/ui + Magic UI，与本项目 Astryx 技术栈冲突，且 AGENTS.md 明确禁止 Tailwind 工具类与原生 div/span，因此不安装这些依赖、不复制其示例代码、不调用外部 KConsole 图像生成。 |

### 设计 token（cuckoo 主题）

- 实现方式：新建 `src/themes/cuckoo/cuckooTheme.ts`，用 `defineTheme({ extends: neutralTheme, name: 'cuckoo', ... })` 只覆盖差异；用 `astryx theme build` 生成 CSS + JS 后接入 `src/client/entry.tsx`。颜色、圆角、字体、组件状态都在主题里，页面代码不写 hex。
- 色板（浅色 / 深色）：纸面 `#F5F2F8` / `#151217`，卡片 `#FFFFFF` / `#211B29`，柔和面 `#EFE9F3` / `#2A2233`，正文 `#201926` / `#F5F0F7`，次要文字 `#5F5568` / `#C0B4CA`，主强调 `#74395B` / `#D5A3C1`，强调上的文字 `#FFFFFF` / `#24121F`。已用脚本核算浅/深两套正文、次要文字、主按钮与强调色文字的对比度均 ≥ 4.5:1。
- 字体：自托管 `@astryxdesign/theme-neutral` 已附带的 Figtree woff2（拉丁字母/数字/符号，4 个字重内联为 data URI，离线可用），中文回退到系统 UI 字体（PingFang SC / Microsoft YaHei）。代码/模型 id 用系统等宽。
- 形状：容器 16px、控件 10–12px、小元素 8px；不做全圆胶囊堆叠。
- 动效：主题覆盖按钮/卡片过渡，只写具体属性；`:active` 缩放 0.97；卡片悬停上移 2px；`prefers-reduced-motion: reduce` 时去掉位移并保留颜色/透明度反馈。

### 布局与信息架构

- `AppShell`：侧栏改为 248px 可折叠导航，顶部 `SideNavHeading` 显示 cuckoo 标识与「模型控制台」副标题；六个视图配 Heroicons 线性图标；底部显示当前运行状态与版本。
- 主内容列放宽到约 1240px 上限并保持左右对称；移除底部无意义的空白 `Section padding={8}`，改为在主题里统一内容区底部留白。
- 抽出一个 `PageHeader`：左侧 h1（display-2 级）+ 一句说明，右侧运行状态 + 刷新；各视图的操作按钮放在其所属区域。
- 六个视图共用 `Section` 卡片语言：白面、细边、16px 圆角、24px 内边距；同一视图内用间距和标题层级分组，不把列表拆成一堆同款卡片。
- 积分模型：服务商列表改为两列可点击卡片（图标徽记 + 名称 + 说明 + 状态/模型数 + 箭头）；商汤详情保留「添加商汤账号」主操作，测试提示词用 Blockquote，六个鹈鹕样图用响应式 Grid + ClickableCard，点开 Dialog 看大图；玻尔详情给出返回、主说明、三个外链操作（注册 / 获取 apikey / 每日领积分）与「自动领积分 开发中」注记。
- 系统提示词：场景提示词用带标题的编辑区（TextArea rows 增大），段开关行保留 Checkbox 与编辑弹窗；状态文字不再用 Badge。
- 客户端免费模型：账号列表、出口与代理、模型三段分别成卡片；保留全部按钮、输入和接口调用。
- Cuko API 网关：已配置网关用列表/EmptyState 呈现；添加表单改为 Grid 三字段 + 主按钮，窄屏自动换行。
- 关于 / 更新：版本信息做成三个并列数据块，保留检查更新、立即更新和自动弹出的更新 Dialog。
- Magpie 插件：拆成四张卡片——已安装、Provider 与账号、订阅市场、直接安装 npm 包；登录向导、轮询、取消逻辑不变；错误/成功用 Banner/Text，已安装状态用文字 + 状态点；市场无结果给 EmptyState + 清空搜索。

### 不做的事

- 不改 `lib/` 任何路由、provider、Magpie 加载逻辑；不升级 Astryx 版本；不新增运行时依赖。
- 不改版本号、不发布 npm、不合并 main。
- 不处理工作区里与本任务无关的既有未跟踪文件（docs/video 等）。
- `.claude/skills` 是 CLI 生成的指向 `.agents/skills` 的 Windows Junction 镜像，不重复入库；分支里跟踪的是 `.agents/skills` 原始目录与 `skills-lock.json`。

## 验收标准

- [x] 新分支 `feat/261217-8vbb17-ui-refresh` 上包含四个 Skill 的原始文件、`skills-lock.json` 以及本档案与索引更新。
- [x] 管理页六个视图与商汤/玻尔/鹈鹕放大弹窗、提示词编辑弹窗、Magpie 登录弹窗均可正常渲染，原有按钮行为与接口调用保持不变。
- [x] 浅色与深色模式下文本、按钮、状态与边界清晰可读，主题对比度经脚本核算。
- [x] 侧栏有品牌标识、六个图标导航与选中态，折叠后仍可用；内容列比原来更宽且左右对称。
- [x] 每页有且仅有一个 h1；状态不只靠颜色；Badge 只用于计数；没有新增原生 `<div>`/`<span>` 或硬编码颜色/像素在页面 TSX 中。
- [x] 按钮/卡片有短促且克制的悬停、按压反馈，并遵循 `prefers-reduced-motion`。
- [x] `npm run build:client` 成功，实时 DSH 面板截图核对浅色与暗色；窄宽度下无明显横向溢出。
- [x] 最终提交包含主题、页面源码与重建的 `client/client.js`，工作区不混入无关文件。

## 实施结果

- 分支：`feat/261217-8vbb17-ui-refresh`。首个提交 `36205b6` 将 `.agents/skills/` 下四个 Skill 与 `skills-lock.json` 纳入版本管理；后续提交为管理页刷新。
- 主题：`src/themes/cuckoo/cuckooTheme.ts` 经 `astryx theme build` 生成 `cuckoo.css` / `cuckoo.js` / `.d.ts`；Figtree 4 个字重（SIL OFL，随 `@astryxdesign/theme-neutral` 分发）由 `scripts/build-theme-fonts.mjs` 内联进 `fonts.generated.ts`，离线可用。
- 入口：`src/client/entry.tsx` 改用 `Theme theme={cuckooTheme}`，注入 reset → core → 字面 → 主题 → 页面布局 CSS，并在重复 apply 时刷新样式内容。
- 页面：`src/client/CuckooPage.tsx` 拆出 `PageHeader`、`SectionHead`、`ProviderMark` 等公共部件到 `src/client/ui.tsx`；`MagpieView.tsx` 改为四张卡片；`cuckoo.css` 只保留页面级布局。
- 校验：`tsc --noEmit` 检查新增 / 改写的页面与组件（仅入口的 CSS / host-react 模块声明类诊断，构建通过）；`npm run build:client` 成功；`astryx theme build --check` 通过。
- 实时 DSH 面板（1920×1032，浅色）：6 个视图各 1 个 h1，无横向溢出，内容列 1184px，卡片 1208px 内边距盒 = 1184px 外宽，与列边缘对齐。玻尔 / 商汤详情、返回、鹈鹕放大弹窗、提示词编辑弹窗（Escape 可关）、Magpie 搜索空状态与清空均已实测。
- 深色：通过 `document.documentElement.style.colorScheme = "dark"` 模拟宿主切深色，确认 `--color-*` 的 `light-dark()` 对切换为深色值（页面底 `rgb(21,18,23)`、卡片 `rgb(33,27,41)`、强调 `rgb(213,163,193)`），测试后已恢复宿主原值。
- 动效：`prefers-reduced-motion: reduce` 模拟下按钮过渡降为 1ms、卡片位移取消；恢复后过渡回到 140ms。
- 窄宽度：模拟 1100 / 860 视口时面板自身可伸缩且无横向溢出；此时宿主侧栏仍按桌面布局占位，不归本插件控制。

## 预览

| 浅色 | 深色 |
| --- | --- |
| ![浅色 · 积分模型](assets/ui-refresh/light-jifen.jpg) | ![深色 · 积分模型](assets/ui-refresh/dark-jifen.jpg) |
| ![浅色 · Magpie 插件](assets/ui-refresh/light-magpie.jpg) | ![深色 · 系统提示词](assets/ui-refresh/dark-prompts.jpg) |
| ![浅色 · 玻尔科学空间](assets/ui-refresh/light-bohrium.jpg) | ![深色 · 客户端免费模型](assets/ui-refresh/dark-free.jpg) |

更多截图见 `docs/assets/ui-refresh/`。截图来自本机实时 DSH 面板，含真实账号 / 插件状态，仅作为内部需求档案预览。
