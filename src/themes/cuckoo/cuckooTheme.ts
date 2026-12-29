/**
 * Cuckoo 页的 Astryx 主题。
 *
 * 只覆盖差异：色板、圆角、组件状态与动效，其余继承 neutral。
 * 页面代码不写 hex / px，全部通过这里的 token 和组件覆盖表达。
 * 构建：npx @astryxdesign/cli@0.7.20 theme build src/themes/cuckoo/cuckooTheme.ts
 * 需求见 docs/requirements/261217-8vbb17-ui-refresh.md。
 */
import { defineTheme } from '@astryxdesign/core/theme';
import { neutralTheme } from '@astryxdesign/theme-neutral/built';

// 浅色 / 深色成对给出，跟 DSH 宿主同一套钢蓝色系：主色 #0064E0、浅蓝灰底 #F1F4F7、正文 #0A1317。
// 正文、次要文字、强调色文字均 ≥ 4.5:1。
const INK_LIGHT = '#0A1317';
const INK_DARK = '#DFE2E5';
const PAPER_LIGHT = '#F1F4F7';
const PAPER_DARK = '#111112';
const SURFACE_LIGHT = '#FFFFFF';
const SURFACE_DARK = '#1F1F22';
const MUTED_LIGHT = '#0536590C';
const MUTED_DARK = '#1111127F';
const MUTED_TEXT_LIGHT = '#445564';
const MUTED_TEXT_DARK = '#B0B5BB';
const ACCENT_LIGHT = '#0064E0';
const ACCENT_DARK = '#3E9EFB';
const ACCENT_FILL_DARK = '#0171E3';
const ACCENT_ICON_DARK = '#2694FE';
const ON_ACCENT_LIGHT = '#FFFFFF';
const ON_ACCENT_DARK = '#FFFFFF';
const ACCENT_TINT_LIGHT = '#0082FB33';
const ACCENT_TINT_DARK = '#0082FB3F';
const LINE_LIGHT = '#05365919';
const LINE_DARK = '#F2F4F619';

export const cuckooTheme = defineTheme({
  extends: neutralTheme,
  name: 'cuckoo',
  // Figtree 仅含拉丁字形，中文回退到系统 UI 字体。字体文件在 src/themes/cuckoo/ 本地自托管。
  typography: {
    // 整体字号比 neutral 基准略小一档：管理页信息密度高，13px 正文读起来更紧凑。
    scale: { base: 13, ratio: 1.2 },
    body: { family: 'Cuckoo Figtree', fallbacks: '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif' },
    heading: { weight: 'semibold', weights: { 1: 'semibold', 2: 'semibold', 3: 'semibold' } },
    code: { family: 'ui-monospace', fallbacks: '"SF Mono", Monaco, Consolas, "Liberation Mono", "Courier New", monospace' },
  },
  radius: { base: 6, multiplier: 1 },
  motion: { fast: 125, medium: 240, slow: 480, ratio: 0.75 },
  tokens: {
    '--color-background-body': [PAPER_LIGHT, PAPER_DARK],
    '--color-background-surface': [SURFACE_LIGHT, SURFACE_DARK],
    '--color-background-card': [SURFACE_LIGHT, SURFACE_DARK],
    '--color-background-popover': [SURFACE_LIGHT, SURFACE_DARK],
    '--color-background-muted': [MUTED_LIGHT, MUTED_DARK],
    '--color-text-primary': [INK_LIGHT, INK_DARK],
    '--color-text-secondary': [MUTED_TEXT_LIGHT, MUTED_TEXT_DARK],
    '--color-text-accent': [ACCENT_LIGHT, ACCENT_DARK],
    '--color-icon-primary': [INK_LIGHT, INK_DARK],
    '--color-icon-secondary': [MUTED_TEXT_LIGHT, MUTED_TEXT_DARK],
    '--color-icon-accent': [ACCENT_LIGHT, ACCENT_ICON_DARK],
    '--color-accent': [ACCENT_LIGHT, ACCENT_FILL_DARK],
    '--color-on-accent': [ON_ACCENT_LIGHT, ON_ACCENT_DARK],
    '--color-accent-muted': [ACCENT_TINT_LIGHT, ACCENT_TINT_DARK],
    '--color-border': [LINE_LIGHT, LINE_DARK],
    '--color-border-emphasized': ['#CCD3DB', '#494D53'],
    '--color-border-control': ['#878D95', '#666A70'],
    '--color-neutral': ['rgba(5, 54, 89, 0.1)', 'rgba(223, 226, 229, 0.2)'],
    '--color-tint-hover': ['#0A1317', '#FFFFFF'],
    '--color-overlay-hover': ['#0536590C', '#FFFFFF0C'],
    '--color-overlay-pressed': ['#05365919', '#FFFFFF19'],
    '--color-overlay': ['#01122866', '#11111299'],
    '--focus-outline-color': [ACCENT_LIGHT, ACCENT_ICON_DARK],
    '--font-family-body': 'Cuckoo Figtree, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
    '--font-family-heading': 'Cuckoo Figtree, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
    '--font-family-code': 'ui-monospace, "SF Mono", Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
    // 标题层级：页面主标题 display-2（h1），区块标题 heading-2（h2），子块 heading-3（h3）。
    '--text-heading-1-size': 'var(--font-size-2xl)',
    '--text-heading-1-weight': 'var(--font-weight-semibold)',
    '--text-heading-1-leading': '1.25',
    '--text-heading-2-size': 'var(--font-size-lg)',
    '--text-heading-2-weight': 'var(--font-weight-semibold)',
    '--text-heading-2-leading': '1.4',
    '--text-heading-3-size': 'var(--font-size-base)',
    '--text-heading-3-weight': 'var(--font-weight-semibold)',
    '--text-heading-3-leading': '1.45',
    '--text-display-2-size': 'var(--font-size-3xl)',
    '--text-display-2-weight': 'var(--font-weight-semibold)',
    '--text-display-2-leading': '1.16',
    '--text-display-3-size': 'var(--font-size-2xl)',
    '--text-display-3-weight': 'var(--font-weight-semibold)',
    '--text-display-3-leading': '1.25',
    '--text-body-size': 'var(--font-size-base)',
    '--text-body-leading': '1.55',
    '--text-supporting-size': 'var(--font-size-sm)',
    '--text-supporting-leading': '1.6',
    '--text-code-size': 'var(--font-size-sm)',
    '--text-code-leading': '1.6',
    '--radius-inner': '0.375rem',
    '--radius-element': '0.625rem',
    '--radius-container': '1rem',
    '--radius-page': '1.5rem',
    '--size-element-sm': '1.875rem',
    '--size-element-md': '2.25rem',
    '--size-element-lg': '2.5rem',
    // 浮层阴影用主题色，而不是中性黑。
    '--shadow-low': '0 1px 2px light-dark(rgb(5 54 89 / 6%), rgb(0 0 0 / 35%)), 0 2px 6px light-dark(rgb(5 54 89 / 5%), rgb(0 0 0 / 30%))',
    '--shadow-med': '0 2px 6px light-dark(rgb(5 54 89 / 8%), rgb(0 0 0 / 40%)), 0 12px 28px light-dark(rgb(5 54 89 / 12%), rgb(0 0 0 / 45%))',
    '--shadow-high': '0 4px 10px light-dark(rgb(5 54 89 / 10%), rgb(0 0 0 / 50%)), 0 24px 48px light-dark(rgb(5 54 89 / 16%), rgb(0 0 0 / 60%))',
  },
  // 管理页专用的主题局部变量；只在本主题作用域生效。
  localTokens: {
    '--cuckoo-line-subtle': ['#E6ECF2', '#2B2D31'],
    '--cuckoo-plum-soft': [ACCENT_TINT_LIGHT, ACCENT_TINT_DARK],
    '--cuckoo-on-plum-soft': [ACCENT_LIGHT, ACCENT_DARK],
    '--cuckoo-surface-raised': ['#FFFFFF', '#28292C'],
    '--cuckoo-wash': ['#F9FAFB', '#17181B'],
    '--cuckoo-motion-press': '140ms',
    '--cuckoo-motion-hover': '160ms',
    '--cuckoo-ease-out': 'cubic-bezier(0.23, 1, 0.32, 1)',
    '--cuckoo-ease-spring': 'cubic-bezier(0.34, 1.4, 0.64, 1)',
    // 页面布局与图形尺寸也走 token，页面 CSS 不写具体像素。
    '--cuckoo-content-max': '74rem',
    '--cuckoo-field-max': '24rem',
    // 额度使用上限输入框的宽度（紧凑，够放 3 位数字）；见 docs/requirements/261229-o6npsf-magpie-quota-usage-limit.md。
    '--cuckoo-quota-limit-max': '6rem',
    '--cuckoo-mark-size': '3rem',
    '--cuckoo-mark-size-sm': '2.5rem',
    '--cuckoo-preview-height': '14rem',
    '--cuckoo-preview-height-lg': '30rem',
    // 服务商徽记的成对前景 / 背景色，浅深两套均 ≥ 4.5:1。
    '--cuckoo-mark-bohrium-bg': ['#E4EDFA', '#1F2F46'],
    '--cuckoo-mark-bohrium-fg': ['#234B86', '#BBD7FF'],
    '--cuckoo-mark-sensenova-bg': ['#FBE8D7', '#42291B'],
    '--cuckoo-mark-sensenova-fg': ['#86401A', '#FFC89F'],
    '--cuckoo-mark-plum-bg': [ACCENT_TINT_LIGHT, ACCENT_TINT_DARK],
    '--cuckoo-mark-plum-fg': [ACCENT_LIGHT, ACCENT_DARK],
  },
  components: {
    'app-shell': { base: { backgroundColor: 'var(--color-background-body)' } },
    'layout-content': { base: { backgroundColor: 'var(--color-background-body)' } },
    'side-nav': { base: { backgroundColor: 'var(--cuckoo-wash)', borderInlineEndColor: 'var(--color-border)', borderInlineEndStyle: 'solid', borderInlineEndWidth: 'var(--border-width)' } },
    'side-nav-item': {
      base: {
        borderRadius: 'var(--radius-element)',
        color: 'var(--color-text-secondary)',
        transitionProperty: 'background-color, color, transform',
        transitionDuration: 'var(--cuckoo-motion-hover)',
        transitionTimingFunction: 'var(--cuckoo-ease-out)',
      },
      selected: { backgroundColor: 'var(--color-accent-muted)', color: 'var(--color-text-accent)', fontWeight: 'var(--font-weight-semibold)' },
    },
    section: { base: { borderColor: 'var(--color-border)', borderStyle: 'solid', borderWidth: 'var(--border-width)', borderRadius: 'var(--radius-container)' }, 'variant:muted': { backgroundColor: 'var(--color-background-muted)' } },
    // 按钮统一：无边框、透明底 + 主色（DSH 蓝）文字，hover 给 accent-muted 底，不用实心/黑色。
    button: {
      base: {
        borderRadius: 'var(--radius-element)',
        fontWeight: 'var(--font-weight-medium)',
        color: 'var(--color-text-accent)',
        borderWidth: '0',
        borderStyle: 'none',
        backgroundColor: 'transparent',
        backgroundImage: 'none',
        transitionProperty: 'transform, background-color, color, border-color, box-shadow',
        transitionDuration: 'var(--cuckoo-motion-press)',
        transitionTimingFunction: 'var(--cuckoo-ease-out)',
        ':hover': { backgroundColor: 'var(--color-overlay-hover)' },
        ':active': { transform: 'scale(0.97)' },
      },
      'variant:primary': { boxShadow: 'none', backgroundColor: 'transparent', backgroundImage: 'none', borderWidth: '0', ':hover': { backgroundColor: 'var(--color-overlay-hover)' } },
      'variant:secondary': { backgroundColor: 'transparent', borderWidth: '0', ':hover': { backgroundColor: 'var(--color-overlay-hover)' } },
      'variant:ghost': { backgroundColor: 'transparent', borderWidth: '0', ':hover': { backgroundColor: 'var(--color-overlay-hover)' } },
      'variant:destructive': { backgroundColor: 'transparent', color: 'var(--color-text-accent)', borderWidth: '0', ':hover': { backgroundColor: 'var(--color-overlay-hover)' } },
    },
    'clickable-card': {
      base: {
        borderColor: 'var(--color-border)',
        borderStyle: 'solid',
        borderWidth: 'var(--border-width)',
        borderRadius: 'var(--radius-container)',
        transitionProperty: 'transform, box-shadow, border-color, background-color',
        transitionDuration: 'var(--cuckoo-motion-hover)',
        transitionTimingFunction: 'var(--cuckoo-ease-out)',
        ':hover': { transform: 'translateY(-2px)', boxShadow: 'var(--shadow-med)', borderColor: 'var(--color-border-emphasized)' },
        ':active': { transform: 'scale(0.985)' },
      },
    },
    item: { base: { borderRadius: 'var(--radius-element)' } },
    'checkbox-input': { base: { accentColor: 'var(--color-accent)' } },
    'text-input': { base: { borderRadius: 'var(--radius-element)' } },
    'text-area': { base: { borderRadius: 'var(--radius-element)' } },
  },
  adaptations: {
    rules: [
      {
        when: { motion: 'reduce' },
        value: {
          localTokens: { '--cuckoo-motion-press': '1ms', '--cuckoo-motion-hover': '1ms' },
          components: {
            button: { base: { transitionDuration: '1ms', ':active': { transform: 'none' } } },
            'clickable-card': { base: { transitionDuration: '1ms', ':hover': { transform: 'none', boxShadow: 'none' }, ':active': { transform: 'none' } } },
          },
        },
      },
      {
        when: { width: { below: 'md' } },
        value: {
          typography: { scale: { base: 13, ratio: 1.18 } },
          tokens: { '--text-display-2-size': 'var(--font-size-2xl)' },
        },
      },
    ],
  },
});
