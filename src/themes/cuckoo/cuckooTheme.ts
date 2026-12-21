/**
 * Cuckoo 管理页的 Astryx 主题。
 *
 * 只覆盖差异：色板、圆角、组件状态与动效，其余继承 neutral。
 * 页面代码不写 hex / px，全部通过这里的 token 和组件覆盖表达。
 * 构建：npx @astryxdesign/cli@0.7.20 theme build src/themes/cuckoo/cuckooTheme.ts
 * 需求见 docs/requirements/261217-8vbb17-ui-refresh.md。
 */
import { defineTheme } from '@astryxdesign/core/theme';
import { neutralTheme } from '@astryxdesign/theme-neutral/built';

// 浅色 / 深色成对给出。正文、次要文字、主按钮与强调色文字均 ≥ 4.5:1。
const INK_LIGHT = '#201926';
const INK_DARK = '#F5F0F7';
const PAPER_LIGHT = '#F5F2F8';
const PAPER_DARK = '#151217';
const SURFACE_LIGHT = '#FFFFFF';
const SURFACE_DARK = '#211B29';
const MUTED_LIGHT = '#EFE9F3';
const MUTED_DARK = '#2A2233';
const MUTED_TEXT_LIGHT = '#5F5568';
const MUTED_TEXT_DARK = '#C0B4CA';
const PLUM_LIGHT = '#74395B';
const PLUM_DARK = '#D5A3C1';
const ON_PLUM_LIGHT = '#FFFFFF';
const ON_PLUM_DARK = '#24121F';
const PLUM_TINT_LIGHT = '#F4E4EE';
const PLUM_TINT_DARK = '#3C2938';
const LINE_LIGHT = '#E2D9E8';
const LINE_DARK = '#392F45';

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
    '--color-text-accent': [PLUM_LIGHT, PLUM_DARK],
    '--color-icon-primary': [INK_LIGHT, INK_DARK],
    '--color-icon-secondary': [MUTED_TEXT_LIGHT, MUTED_TEXT_DARK],
    '--color-icon-accent': [PLUM_LIGHT, PLUM_DARK],
    '--color-accent': [PLUM_LIGHT, PLUM_DARK],
    '--color-on-accent': [ON_PLUM_LIGHT, ON_PLUM_DARK],
    '--color-accent-muted': [PLUM_TINT_LIGHT, PLUM_TINT_DARK],
    '--color-border': [LINE_LIGHT, LINE_DARK],
    '--color-border-emphasized': ['#CFC2D9', '#514163'],
    '--color-border-control': ['#86758F', '#9786A6'],
    '--color-neutral': ['#2019260A', '#F5F0F70D'],
    '--color-tint-hover': ['#74395B', '#D5A3C1'],
    '--color-overlay-hover': ['#74395B0D', '#D5A3C10F'],
    '--color-overlay-pressed': ['#74395B1A', '#D5A3C11A'],
    '--color-overlay': ['#20192666', '#0B0810B3'],
    '--focus-outline-color': [PLUM_LIGHT, PLUM_DARK],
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
    '--shadow-low': '0 1px 2px light-dark(rgb(32 25 38 / 6%), rgb(0 0 0 / 35%)), 0 2px 6px light-dark(rgb(32 25 38 / 5%), rgb(0 0 0 / 30%))',
    '--shadow-med': '0 2px 6px light-dark(rgb(32 25 38 / 8%), rgb(0 0 0 / 40%)), 0 12px 28px light-dark(rgb(32 25 38 / 12%), rgb(0 0 0 / 45%))',
    '--shadow-high': '0 4px 10px light-dark(rgb(32 25 38 / 10%), rgb(0 0 0 / 50%)), 0 24px 48px light-dark(rgb(32 25 38 / 16%), rgb(0 0 0 / 60%))',
  },
  // 管理页专用的主题局部变量；只在本主题作用域生效。
  localTokens: {
    '--cuckoo-line-subtle': ['#ECE5F1', '#2E2638'],
    '--cuckoo-plum-soft': [PLUM_TINT_LIGHT, PLUM_TINT_DARK],
    '--cuckoo-on-plum-soft': [PLUM_LIGHT, '#EDBFD8'],
    '--cuckoo-surface-raised': ['#FFFFFF', '#261F30'],
    '--cuckoo-wash': ['#F9F6FB', '#1B1620'],
    '--cuckoo-motion-press': '140ms',
    '--cuckoo-motion-hover': '160ms',
    '--cuckoo-ease-out': 'cubic-bezier(0.23, 1, 0.32, 1)',
    '--cuckoo-ease-spring': 'cubic-bezier(0.34, 1.4, 0.64, 1)',
    // 页面布局与图形尺寸也走 token，页面 CSS 不写具体像素。
    '--cuckoo-content-max': '74rem',
    '--cuckoo-field-max': '24rem',
    '--cuckoo-mark-size': '3rem',
    '--cuckoo-mark-size-sm': '2.5rem',
    '--cuckoo-preview-height': '14rem',
    '--cuckoo-preview-height-lg': '30rem',
    // 服务商徽记的成对前景 / 背景色，浅深两套均 ≥ 4.5:1。
    '--cuckoo-mark-bohrium-bg': ['#E4EDFA', '#1F2F46'],
    '--cuckoo-mark-bohrium-fg': ['#234B86', '#BBD7FF'],
    '--cuckoo-mark-sensenova-bg': ['#FBE8D7', '#42291B'],
    '--cuckoo-mark-sensenova-fg': ['#86401A', '#FFC89F'],
    '--cuckoo-mark-plum-bg': [PLUM_TINT_LIGHT, PLUM_TINT_DARK],
    '--cuckoo-mark-plum-fg': [PLUM_LIGHT, '#EDBFD8'],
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
    // 按钮统一走「线框」：透明底 + 主色（梅子）描边与文字，不用实心/黑色。
    button: {
      base: {
        borderRadius: 'var(--radius-element)',
        fontWeight: 'var(--font-weight-medium)',
        color: 'var(--color-text-accent)',
        borderColor: 'var(--color-accent)',
        borderStyle: 'solid',
        borderWidth: 'var(--border-width)',
        backgroundColor: 'transparent',
        backgroundImage: 'none',
        transitionProperty: 'transform, background-color, color, border-color, box-shadow',
        transitionDuration: 'var(--cuckoo-motion-press)',
        transitionTimingFunction: 'var(--cuckoo-ease-out)',
        ':hover': { backgroundColor: 'var(--color-accent-muted)' },
        ':active': { transform: 'scale(0.97)' },
      },
      'variant:primary': { boxShadow: 'none', backgroundColor: 'transparent', backgroundImage: 'none' },
      'variant:secondary': { borderColor: 'var(--color-accent)', borderStyle: 'solid', borderWidth: 'var(--border-width)', backgroundColor: 'transparent' },
      'variant:ghost': { borderColor: 'var(--color-accent)', borderStyle: 'solid', borderWidth: 'var(--border-width)', backgroundColor: 'transparent' },
      'variant:destructive': { borderColor: 'var(--color-accent)', borderStyle: 'solid', borderWidth: 'var(--border-width)', backgroundColor: 'transparent', color: 'var(--color-text-accent)' },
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
