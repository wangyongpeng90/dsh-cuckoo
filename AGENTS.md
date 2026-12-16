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
