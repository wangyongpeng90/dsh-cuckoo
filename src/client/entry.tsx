import * as HostReact from 'host-react';
import * as React19 from 'react19';
import { createRoot } from 'react-dom19/client';
import astryxResetCss from '@astryxdesign/core/reset.css';
import astryxCss from '@astryxdesign/core/astryx.css';
import { Theme } from '@astryxdesign/core/theme';
import themeCss from '@astryxdesign/theme-neutral/theme.css';
import { neutralTheme } from '@astryxdesign/theme-neutral/built';
import CuckooPage from './CuckooPage';

const PANEL_ID = 'cuckoo';
const STYLE_ID = 'cuckoo-astryx';

function ensureStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = astryxResetCss + astryxCss + themeCss + ['.cuckoo-root{width:100%;height:100%;display:block;}', '.cuckoo-root>.astryx-app-shell{width:100%;height:100%!important;max-height:100%!important;max-width:none;overflow:hidden;}', '.cuckoo-root .astryx-layout{width:100%;max-width:none;}.cuckoo-root .astryx-layout-content{display:flex;justify-content:center;}.cuckoo-root .astryx-layout-content>*{width:100%;max-width:800px;}.cuckoo-root .astryx-layout-content{padding-bottom:var(--spacing-10);}'].join('');
  document.head.appendChild(style);
}

function CuckooHost() {
  const hostRef = HostReact.useRef<HTMLElement | null>(null);
  HostReact.useEffect(() => {
    const node = hostRef.current;
    if (!node) return undefined;
    const root = createRoot(node);
    root.render(React19.createElement(Theme, { theme: neutralTheme }, React19.createElement(CuckooPage)));
    return () => { root.unmount(); };
  }, []);
  return HostReact.createElement('div', { ref: hostRef, className: 'cuckoo-root' });
}

function CuckooIcon(props: { size?: number }) {
  const size = typeof props.size === 'number' ? props.size : 18;
  return HostReact.createElement('svg', {
    width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round',
  },
    HostReact.createElement('path', { d: 'M4 14c0-4 3.6-6.5 7.5-6.5 2 0 3.6.6 4.6 1.6' }),
    HostReact.createElement('path', { d: 'M16.1 9.1 21 7l-1.6 4.2c.2 4.2-3 7.3-7.4 7.3-4.2 0-7-2.4-7-5.5' }),
    HostReact.createElement('circle', { cx: 15.6, cy: 10.4, r: 0.9, fill: 'currentColor', stroke: 'none' }),
    HostReact.createElement('path', { d: 'M9 20.5 8 22M13 20.5 12.4 22' }),
  );
}

export const name = 'dsh-cuckoo';
export const inject = ['slots', 'layout'];

export function apply(ctx: any) {
  ensureStyles();
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: 'cuckoo' }, CuckooHost));
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 20,
    label: () => 'cuckoo 管理',
  }, CuckooIcon));
}
