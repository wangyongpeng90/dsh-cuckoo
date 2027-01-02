# AGENTS.md

Project-specific guidance for AI coding agents.

<!-- ASTRYX:START -->
Astryx v0.7.20 · 90+ components
CLI: run every command as `npx @astryxdesign/cli@0.7.20 <cmd>` (shown below as `astryx ...`).

SETUP (once, in app entry e.g. main.tsx) — without these, components render unstyled:
  import "@astryxdesign/core/reset.css";
  import "@astryxdesign/core/astryx.css";

WORKFLOW — start every page from a template, never from scratch:
1. `astryx build "<idea>"` — names the template to scaffold from and the parts it lacks.
2. `astryx template <name> <path>` — scaffold it; keep its frame, gap and padding; replace the content.
3. `astryx component <Name>` to read props before using one; `astryx template <Block>` prints a block example to read for a part it lacks. Astryx names differ from other libraries: buttons, badges, tokens and tabs take their text in `label` (Text, Heading and Link take children), booleans start with `is` or `has` (`isOpen`, `isDisabled`), and every input takes `value` and `onChange`.
Changing an existing page? Keep it: skip step 2 and add components inside its sections; read a block example when it helps.

RULES:
- No <div> — components handle all layout and spacing.
- Read `astryx docs layout` before changing a template's frame.
- Dense data = rows (Table, List/Item), not Card-wrapped lists. Badge = counts only.
- Style with component props first, then tokens (var(--color-*|--spacing-*|--radius-*)). No raw hex/px. No StyleX/Tailwind compiler here — don't use xstyle/utility classes directly. Some templates use StyleX and need a compiler plugin; see `astryx docs styling-overview`.
- Palettes and custom colors go through the theme, never :root overrides; so does a denser or roomier app, never gap and padding changes page by page. A change to one kind of part (the sidebar, its selected item, the gaps in a form) is a theme change too, not props on one page. Run `astryx theme add <slug>` to import; in code, extend an imported theme to customize it; `theme eject <slug>` only forks source. See `astryx docs theme`.
- SELF-CHECK: re-read the file; replace any raw <div>/<span>, imported .css/@apply, or hardcoded #hex/px with the component or a token.

`astryx help` lists every command. Key ones beyond the workflow:
  search "<query>"   find any component / hook / doc / template
  discover <words>   integrations you could add
  docs <topic>       getting-started, principles, tokens, theme … (`astryx docs` lists all)
  docs cli           commands and API reference
  docs authoring     build an integration package, and every field it holds
  upgrade --from <old version> --apply   run after a dependency bump
To remove this block, run `astryx init --remove-agents`, which removes it from the agent files at the project root and in the folder you run it in; from any other file it leaves, delete everything from ASTRYX:START to ASTRYX:END.
<!-- ASTRYX:END -->

# 修改 UI（管理页）

改界面前先读本节，再按需加载 `.agents/skills/` 里的四个设计 Skill。本节是已经落地的约定，不是可选建议。

## 技术栈与边界

- 管理页是 DSH 插件的客户端面板，技术栈固定为 Astryx v0.7.20 + 自托管 React 19 别名（`react19` / `react-dom19`）。不要引入 Tailwind、shadcn/ui、Magic UI、Framer Motion 或第二个组件库。
- 上面 ASTRYX 自动块（`ASTRYX:START` 到 `ASTRYX:END` 之间）的规则仍然有效：不用原生 `<div>`/`<span>`，先读 `astryx component <Name>` 再传 props，`Badge` 只用于计数，颜色/圆角/密度走主题。**不要手改自动块里的内容**，自定义约定写在本节。
- UI 代码改动集中在 `src/client/` 与 `src/themes/cuckoo/`（只有替换字体文件时才改 `scripts/build-theme-fonts.mjs`）。不要为 UI 刷新改 `lib/` 的路由、provider、Magpie 加载逻辑；不要升级 Astryx 版本；不要顺手改 `package.json` 的版本号。
- 改完必须重建并一起提交 `client/client.js`；只改源码不重建，DSH 看到的还是旧界面。
- **重建 `client/client.js` 后如果 cuckoo 侧栏菜单消失**：这是 DSH 桌面端的启动快照机制，不是插件代码坏了。桌面端只在启动 Host 时取一次启动图（`__DSH_BOOT__`，含各插件 `client.js` 的 rev）；运行中重建 `client.js` 后 Host 只提供新 rev，旧 rev 返回 404，页面按启动快照请求旧 rev 会 `import failed`，`sidebar.panellist` 等 slot 注册不上。**规避**：改完前端等 DSH 空闲时再重建并提交，然后重启 DSH（退出重开）让启动图刷新；或在重建前确认用户当前没有开着 DSH 窗口。不要靠刷新页面解决——页面刷新拿到的仍是启动快照。

## 文件地图

| 位置 | 作用 |
| --- | --- |
| `src/client/entry.tsx` | 注册 `main` / `sidebar.panellist` 两个 slot；把 reset、core、内联字体、编译主题和布局 CSS 注入 `#cuckoo-astryx`；`Theme` 使用 `cuckooTheme`，不传 `mode`。重复 apply 时刷新同一个 style 的内容（热重载需要），保留这个行为。 |
| `src/client/CuckooPage.tsx` | `AppShell` + `SideNav` + 六个视图。`VIEWS` 定义导航（label / icon / selectedIcon），`VIEW_COPY` 定义页标题与说明；新增视图要同步 `ViewId`、`VIEWS`、`VIEW_COPY` 和渲染分支。 |
| `src/client/MagpieView.tsx` | Magpie 子页，自带 `PageHeader`；`CuckooPage` 对 magpie 视图不渲染外层 `PageHeader`，否则会出现两个 h1。 |
| `src/client/ui.tsx` | 公共部件：`BrandMark`、`StatusPill`、`PageHeader`、`SectionHead`、`ProviderMark`。 |
| `src/client/icons.tsx` | cuckoo 小鸟品牌 SVG。 |
| `src/client/cuckoo.css` | 仅页面级布局（根高度、内容列、品牌块、网格等），由 esbuild 以文本导入。所有选择器以 `.cuckoo-root` 开头。 |
| `src/themes/cuckoo/cuckooTheme.ts` | 唯一主题源文件（`defineTheme({ extends: neutralTheme, ... })`）。 |
| `src/themes/cuckoo/cuckoo.css`、`cuckoo.js`、`*.d.ts` | `astryx theme build` 生成的产物，**禁止手改**。 |
| `src/themes/cuckoo/fonts.generated.ts` | `scripts/build-theme-fonts.mjs` 生成的内联 Figtree 字面，**禁止手改**。 |
| `docs/requirements/261217-8vbb17-ui-refresh.md`、`docs/assets/ui-refresh/` | 本轮设计取舍、验收结果与浅/深色截图。下次改 UI 先看它，避免走回头路。 |

## 视觉语言（已定）

- **身份**：延续 `icon.png` / README 横幅的棕玫—梅子色系，做成克制的开发者控制台。不要改回默认 neutral，也不要换成暖米色 + 衬线 + 陶土色那套模板感配色。
- **颜色**：浅/深成对 token，例如背景 `#F5F2F8` / `#151217`，卡片 `#FFFFFF` / `#211B29`，主强调 `#74395B` / `#D5A3C1`。新颜色必须成对给出，并用对比度脚本核对（正文、次要文字、主按钮、强调色上的文字 ≥ 4.5:1）；不要绕过主题直接写 hex，也不要 `:root` 覆盖。
- **字体**：正文与标题用 `Cuckoo Figtree`（`scripts/build-theme-fonts.mjs` 把 4 个 woff2 字重以 data URI 注入 `fonts.generated.ts`，离线可用；中文回退系统 UI 字体），代码用等宽栈。不要把 family 改回 `'Figtree'`，那是宿主已加载的同名主题字体，会互相干扰。
- **层级**：每视图一个 `PageHeader` 的 h1（`Heading level={1} type="display-2"`）；区块用 `Section` + `SectionHead` 的 h2；卡片内标题 h3。每页只能有一个 h1。
- **状态**：运行态、已启用、已安装等用 `StatusDot` + 可见文字（`StatusPill`），不用实心 `Badge`；`Badge` 只承载计数（如「2 个」「17 段」）。错误用 `Banner status="error"` 或 `Text`，不要用 `Badge variant="error"`。
- **容器**：一页内用 2–4 个 `Section`（白面、1px 主题边、16px 圆角、24px 内边距）承载逻辑分组；列表用 `List hasDividers edge="flush"` + `ListItem` 行，不把每行做成卡片。
- **图标**：`@heroicons/react/24/outline`（选中态可用 `/24/solid`），经 `Icon` 或 `Button icon` 使用；不要引入新图标库。

## 改主题（颜色、圆角、字号、阴影、动效、组件态）

1. 只改 `src/themes/cuckoo/cuckooTheme.ts`。`tokens` 用 `[light, dark]` 成对覆盖语义 token；管理页专用值放 `localTokens`（现有 `--cuckoo-*`，如 `--cuckoo-content-max`、`--cuckoo-mark-*`、`--cuckoo-surface-raised`、`--cuckoo-motion-press`）。先查已有变量，别在页面里另起散落常量。
2. `components` 用 Astryx 的组件键（`button`、`section`、`side-nav-item`、`clickable-card`、`item`、`text-input`、`text-area`、`checkbox-input` 等），状态键如 `selected`、`'variant:primary'`、`:hover`、`:active`；只写编译器接受的属性，不写私有 `--_` 变量。不确定时先跑 `npx @astryxdesign/cli@0.7.20 component <Name> --detail full`。
3. 用 CLI 重建并检查：
   ```bash
   npx @astryxdesign/cli@0.7.20 theme build src/themes/cuckoo/cuckooTheme.ts
   npx @astryxdesign/cli@0.7.20 theme build src/themes/cuckoo/cuckooTheme.ts --check
   npm run build:client
   ```
   生成文件（`cuckoo.css` / `cuckoo.js` / `.d.ts`）必须和源文件一起提交。构建输出的规则自动限定在 `@scope ([data-astryx-theme="cuckoo"])`，不会污染宿主。
4. **动效**（来自 emil-design-eng）：只对交互元素（按钮、可点击卡片等）做约 120–180ms 的 `transform` / 颜色反馈；按钮 `:active` 用 `scale(0.97)`，卡片 hover 上移 `translateY(-2px)` + 阴影；不要用 `transition: all`，不要给页面加载或键盘高频操作加大段入场动画，不要用 `scale(0)`。主题的 `adaptations` 已有 `motion: 'reduce'` 规则把过渡降到 1ms 并取消位移；新增动画时要同步在该规则里降级。不要引入 Framer Motion。
5. 只有替换 woff2 字体文件时才需要跑 `node scripts/build-theme-fonts.mjs` 重新生成 `fonts.generated.ts`；保留 `figtree.LICENSE.txt`。

## 改页面（结构、组件、交互）

- **先找已有组件再组合**：`AppShell`、`SideNav`、`Section`、`List`、`Grid`、`ClickableCard`、`Banner`、`EmptyState`、`Blockquote`、`Dialog` 等都在 `@astryxdesign/core/<Name>`，不要自己写按钮、弹窗、空状态。
- `className` 只能加在支持它的组件上（`HStack`/`VStack`、`Section`、`ClickableCard`、`Heading`、`Text` 等；`ClickableCard` 的 class 落在 `.astryx-clickable-card` 根节点上）。`Stack` 的 `vAlign`/`hAlign` 不接受 `'baseline'`，用 `'center' | 'start' | 'end' | 'stretch'` 等合法值。
- 页面/组件 TSX 不 import `.css`、不写 `@apply`。CSS 只允许在 `src/client/entry.tsx` 以文本方式导入后拼进 `<style id="cuckoo-astryx">`（本仓库 esbuild 会把副作用 CSS 导入当作无副作用而警告并丢弃，所以 `import cuckooLayoutCss from './cuckoo.css'` 必须走文本 loader）。新布局规则写进 `src/client/cuckoo.css`，并限定在 `.cuckoo-root` 下。
- **固定高度面板**：`.cuckoo-root` / `.astryx-app-shell` 锁定 `height: 100%`，滚动只发生在 `.astryx-layout-content`。不要改成页面级滚动或 `100vh`。
- **内容列**：`.cuckoo-column` 用 `--cuckoo-content-max`（74rem = 1184px）居中并带 `padding-inline: var(--spacing-3)`。**不要删这个 padding**：Astryx `Section` 会用负外边距逃逸父容器内边距来实现通栏，列没有内边距时 `Section` 会向两侧各溢出 12px（已踩过）。`Section` 另用 `box-sizing: border-box; max-width: 100%` 防止撑破列。
- **浅/深色**：由宿主 `<html>` 的 `color-scheme` 决定。`Theme` 的 `mode` 保持默认（system），`light-dark()` 才会跟随；不要写死 `mode="light"` / `"dark"`。
- **状态与反馈要显式给**：`Button` 用语义 variant（`primary` / `secondary` / `ghost` / `destructive`）；异步操作传 `isLoading`；错误展示 `error`；空列表用 `EmptyState` 并给出下一步动作。`StatusDot` 必须带 `label`，并配可见文字，不让颜色成为唯一信号。
- **业务行为不要顺手改**：现有 API 路径、字段和动作（登录、保存提示词、开关段、添加/删除网关、拉取模型、更新、Magpie 安装/卸载/启停/登录等）保持不变，UI 重构只换表现层。验证时不要点真实的登录、删除、更新等动作，以免污染当前 profile 的数据。

## 验收（改完 UI 必做）

- `npm run build:client` 成功，`client/client.js` 已更新并纳入提交；改了主题时 `theme build --check` 通过。
- 在实时 DSH 桌面窗口打开「cuckoo 管理」，逐页检查：积分模型（含玻尔、商汤详情、返回、鹈鹕放大弹窗）、系统提示词（含编辑弹窗，Escape 可关）、客户端免费模型、Magpie 插件（含搜索/无结果/清空）、cuko api、关于 / 更新。
- 每个视图只有一个 h1、无横向溢出、卡片与页头左右对齐；浅色和深色都要看。验证深色可临时设 `document.documentElement.style.colorScheme = 'dark'` 模拟宿主切换，**测完恢复原值**。窄宽度（约 1100 / 860 视口）也要看；此时宿主外层侧栏仍占位，不属于本插件。
- 模拟 `prefers-reduced-motion: reduce` 确认按钮/卡片过渡降级；检查没有引入新的一整段入场动画。
- 自查：页面 TSX 里没有原生 `<div>`/`<span>` 或硬编码 hex/px；新增颜色是成对 token 且对比度达标；`cuckoo.css` 没有未使用类；不把 `tmp/` 下的临时脚本或验证截图带进提交。预览图只放 `docs/assets/ui-refresh/`，截图含真实账号/插件状态，仅内部使用。
- 改动较大（新视图、新交互、跨多文件）按下面的「需求建档」建档案，写清设计取舍与验收结果。本轮档案是 `docs/requirements/261217-8vbb17-ui-refresh.md`。

## 四个 Skill 的使用约定

四个 Skill 已提交在 `.agents/skills/`（`skills-lock.json` 记录来源；`.claude/skills/` 是本机 CLI 生成的 Junction 镜像，不入库）。改 UI 前按需加载，取其所长、不要照搬：

- `frontend-design`：确定有辨识度的视觉方向、字体层级、结构表达；不要每轮换风格，沿用已定的 cuckoo 梅子色体系。
- `design-taste-frontend`：只取产品 UI 质量门禁（对齐、真实图标、状态、空/错文案、细节）；它是给独立营销站的流程（启动脚本、滚动 moment、照片等），不适用于这个嵌入 DSH 的 Astryx 管理面板。
- `emil-design-eng`：交互动效与组件手感（短过渡、按压、reduced-motion、弹窗保持居中不变形等），见上面动效约定。
- `advanced-ui-synthesis`：只取「先盘点/复用现有组件、用 token、别从零造控件」；它的默认技术栈是 Next.js + Tailwind + shadcn/ui + Magic UI + 外部 KConsole 图像服务，**与本项目冲突，不要按它安装依赖、复制示例或调用外部生图**。本项目的组件库是 Astryx。

# Magpie 插件通用性（硬性要求）

Magpie 是一套第三方插件生态（`@magpie-community/*`、社区 registry、tagged/GitHub 插件等）。dsh-cuckoo 对 Magpie 插件的所有功能都必须**通用**：

- **永远不能为了某个具体插件而定制化任何功能**：不要按插件名、包名、provider id、模型 id、窗口名、错误文案等写死只对某个插件生效的特判、优化或展示逻辑（例如 `if (id === 'workbuddy-ai')`、`if (pkg === '@magpie-community/opencode-raccoon-auth')`、只认「WorkBuddy 的 token 窗口」等）。
- 新增或修改功能时，按「插件/协议/数据约定」实现通用逻辑：读插件返回的字段（`config`、`provider`、`models`、`variants`、`auth`、`usage.windows` 等）、按 provider/作用域/数据形状做判断，未知插件、未知字段、未知窗口名都要有合理兜底。
- 现有代码里如果已经存在面向某个插件的硬编码或特判（包括名称映射表、窗口中文名表、错误措辞正则等），要么泛化成通用规则，要么在需求档案/注释里写清它为什么不是单插件特判（如：属于官方目录/协议约定、多厂商通用的措辞集合、或只是注释举例）。不得再新增单插件特判。
- 官方目录/表（如 magpie 官方的内置订阅显示名、窗口名翻译）可以作为**静态数据**收录，但必须对所有匹配项一视同仁、未命中要有回退；新增这类表要有依据、可测试，不能只收录某一个插件。
- 涉及插件安装、市场发现、更新、账号导入/导出、登录引导、用量/额度展示、模型列表、协议转发、重试与账号切换等所有环节，都要以「任意符合约定的 Magpie 插件都能工作」为验收标准；测试里尽量使用通用/虚构插件名或覆盖多个不同插件，不要只验证某一个插件。
- 发现只为某个插件写的逻辑，或用户反馈某插件不兼容时，优先找通用的根因（宿主约定缺失、字段映射不全、假设过强等），按通用方式修复，而不是给该插件打补丁。

# 需求建档（每个新功能都要建档）

功能档案放在 `docs/requirements/`，规则见 `docs/requirements/README.md`，索引在 `docs/requirements/INDEX.md`。

动工前先判断：

- 可以不建档：单行修复、纯文案/注释/格式调整、纯依赖升级。这类在 commit message 里说清即可。
- 必须建档：新功能、用户能感知的行为变更、跨多文件的重构或修复、需要在多个方案之间做选择。
- 拿不准就建——事后追溯的成本远高于建档。

必须建档时按顺序做：

1. 生成 id，格式 `YYMMDD-<6 位 base36>`。
2. 建分支 `<type>/<id>-<slug>`，type 取 `feat` / `fix` / `refactor` / `chore` / `docs`。
3. 写 `docs/requirements/<id>-<slug>.md`，头部 front-matter 写 `id`、`type`、`title`、`status`、`branch`、`created`、`updated`；正文按「背景 → 目标 → 方案 → 验收标准」四节，验收标准用可勾选列表。
4. 在 `docs/requirements/INDEX.md` 补一行：id、标题、状态、分支。
5. 合入 main 后把 `status` 改成 `done`、`updated` 改成当天，并在档案末尾记一行实际发布的版本号（如 `发布：0.0.12`）。

新版本发布时，若对应档案缺「发布：x.y.z」这一行，补上再提交。

# 注释

状态机与生命周期、并发竞态、超时重试、协议与流式解析、缓存落盘、安全降级这类位置必须写注释。写「为什么」，有取舍就写清另一个方案为何没选。涉及档案的带 id，例如 `// 见 docs/requirements/<id>-<slug>.md：原因`。注释与代码不同步视为未完成。


# 教程视频 / 旁白配音

- 以后所有教程视频的旁白统一用 edge-tts 的 **晓伊** 声音：`zh-CN-XiaoyiNeural`（女声，活泼）。默认语速 `-4%`，需要调整时在文案脚本里显式写 `rate`。
- 不要再换回 `zh-CN-XiaoxiaoNeural`（晓晓）或 Windows 自带的 SAPI 语音（慧慧）；除非用户明确指定换声音。
- 生成方式：`edge_tts.Communicate(text, "zh-CN-XiaoyiNeural", rate="-4%")`，每段文案单独合成一个 mp3，字幕时间戳用 edge-tts 自带输出；视频流水线脚本见 `tmp/video-v2/`（临时目录，不入库）。
- 分镜设计稿在 `docs/video/magpie-tutorial-v2-storyboard.md`。
