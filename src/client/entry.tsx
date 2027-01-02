import * as HostReact from 'host-react';
import * as React19 from 'react19';
import { createRoot } from 'react-dom19/client';
import astryxResetCss from '@astryxdesign/core/reset.css';
import astryxCss from '@astryxdesign/core/astryx.css';
import { Theme } from '@astryxdesign/core/theme';
import { cuckooTheme } from '../themes/cuckoo/cuckoo.js';
import cuckooCss from '../themes/cuckoo/cuckoo.css';
import { cuckooFontCss } from '../themes/cuckoo/fonts.generated';
import cuckooLayoutCss from './cuckoo.css';
import { CuckooBirdIcon } from './icons';
import CuckooPage from './CuckooPage';
import MagpieAccountBadge from './MagpieAccountBadge';
import MagpieSessionAccounts from './MagpieSessionAccounts';
import ModelFingerprintButton from './ModelFingerprintButton';
import { registerSlot as registerHostSlot } from './slotCompat';
import { getPluginUpdateCount, subscribePluginUpdateState } from './pluginUpdateSignal';
import { setAskAiHost } from './magpieAskAi';

const PANEL_ID = 'cuckoo';
const STYLE_ID = 'cuckoo-astryx';

// 只注入一次：宿主可能反复挂载入口模块，重复插入样式会让首屏闪烁。
function ensureStyles() {
  // 热重载 / 重新 apply 时旧 style 还在，直接复用并刷新内容，否则主题或布局更新不会生效。
  let style = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement('style');
    style.id = STYLE_ID;
    document.head.appendChild(style);
  }
  // 顺序有意义：reset → core → 内联的 Figtree 字面 → astryx theme build 编译出的 cuckoo 主题。
  // 编译产物里的类名规则都在 @scope([data-astryx-theme="cuckoo"]) 内，不会污染宿主。
  style.textContent = [astryxResetCss, astryxCss, cuckooFontCss, cuckooCss, cuckooLayoutCss].join('\n');
}

function CuckooHost() {
  const hostRef = HostReact.useRef<HTMLElement | null>(null);
  HostReact.useEffect(() => {
    const node = hostRef.current;
    if (!node) return undefined;
    const root = createRoot(node);
    // mode 不写死：Theme 的 system 模式跟随宿主 html 的 color-scheme，
    // 宿主切到深色时 --color-* 的 light-dark() 对自动跟着变。
    root.render(React19.createElement(Theme, { theme: cuckooTheme }, React19.createElement(CuckooPage)));
    return () => { root.unmount(); };
  }, []);
  return HostReact.createElement('div', { ref: hostRef, className: 'cuckoo-root' });
}

// 侧栏入口图标：沿用 cuckoo 小鸟轮廓。
function CuckooIcon(props: { size?: number }) {
  const size = typeof props.size === 'number' ? props.size : 18;
  return HostReact.createElement(CuckooBirdIcon, { width: size, height: size });
}

// 宿主侧栏里的 cuckoo 面板入口：有可更新的已安装 magpie 插件时亮一个小红点。
// 这一段渲染在宿主自己的 React 树里（不是 #cuckoo-astryx 下的 Astryx 主题），所以只用宿主原生 span + 全局布局 CSS，
// 数字来自与面板共享的 pluginUpdateSignal（同一份后端缓存状态，30s 轮询一次）。
function CuckooTrailing() {
  const [count, setCount] = HostReact.useState(() => getPluginUpdateCount());
  HostReact.useEffect(() => subscribePluginUpdateState(() => setCount(getPluginUpdateCount())), []);
  if (!(count > 0)) return null;
  const label = '有 ' + count + ' 个插件可更新';
  return HostReact.createElement('span', { className: 'cuckoo-update-dot', role: 'img', 'aria-label': label, title: label });
}

export const name = 'dsh-cuckoo';
export const inject = ['slots', 'layout'];

/**
 * 向宿主 slot 注册一个部件；宿主版本较旧、没有声明该 slot 时安静跳过，绝不让整个插件的 apply() 失败。
 * 容错逻辑在 slotCompat.ts（纯函数，可单测）：缺 slots 服务 / 缺 inject / 未知 slot 抛错都只告警一次。
 * 这样即使宿主的会话面板/输入框 dock 布局不同，插件仍可安装、cuckoo 管理页仍可用。
 */
const warnedSlots = new Set<string>();
function registerSlot(ctx: any, key: string, factory: () => any): void {
  registerHostSlot(ctx, key, factory, (slotKey, error) => {
    if (warnedSlots.has(slotKey)) return;
    warnedSlots.add(slotKey);
    try {
      // eslint-disable-next-line no-console
      console.warn('[dsh-cuckoo] 跳过不可用的宿主 slot：' + slotKey + '（' + (error && (error as any).message ? (error as any).message : String(error)) + '）');
    } catch (_) { /* ignore */ }
  });
}

export function apply(ctx: any) {
  ensureStyles();
  // 「问 AI」入口需要宿主 ctx 的 conversation / uiWorkspace 服务；AI 与 /cuckoo 不再自动跳转页面，
  // 因此不订阅任何导航信号。见 docs/requirements/270101-vn587t-magpie-ai-guide.md。
  try { setAskAiHost(ctx); } catch (_) { /* 宿主服务缺失时仅影响「问 AI」，不影响管理页 */ }
  registerSlot(ctx, 'main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: 'cuckoo' }, CuckooHost));
  registerSlot(ctx, 'sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 20,
    label: () => 'cuckoo',
  }, CuckooIcon));
  // 面板行尾的行内内容（非交互）：用同一个面板 id 挂上可更新红点，折叠成图标栏时宿主会把它叠在图标右上角。
  registerSlot(ctx, 'sidebar.panellist.trailing', () => ctx.slots.register({
    name: 'sidebar.panellist.trailing', id: PANEL_ID, order: 20,
  }, CuckooTrailing));
  // 输入框下方状态栏（轮次/步数、token、缓存命中、上下文占比那一排）里的 magpie 账号与用量：只有当前会话用过 magpie 路由时才显示（数据来自 /cuckoo/magpie/session-account）。
  registerSlot(ctx, 'conversation.composer.dock', () => ctx.slots.register({
    name: 'conversation.composer.dock',
    id: 'cuckoo-magpie-account',
    order: 50,
  }, MagpieAccountBadge));
  // 会话面板「环境」区块里的 Magpie 账号列表（按轮询排序、最多 3 条折叠；只有当前会话走过 magpie 路由时才显示，数据来自 /cuckoo/magpie/session-account）。
  // 见 docs/requirements/270102-k3m9xw-session-panel-accounts.md。
  registerSlot(ctx, 'conversation.session.panel.environment.row', () => ctx.slots.register({
    name: 'conversation.session.panel.environment.row',
    id: 'cuckoo-magpie-accounts',
    order: 20,
  }, MagpieSessionAccounts));
  // 对话输入栏右侧（模型选择器左侧）的「模型指纹测试」入口按钮：始终显示，不依赖当前会话路由；
  // 旧宿主没有该 slot 时由 slotCompat 安静跳过。见 docs/requirements/270102-mf7x2a-model-fingerprint-test.md。
  registerSlot(ctx, 'conversation.input.right', () => ctx.slots.register({
    name: 'conversation.input.right',
    id: 'cuckoo-model-fingerprint',
    order: 40,
  }, ModelFingerprintButton));
}