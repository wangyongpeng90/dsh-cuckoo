/** 输入框下方状态栏里的 magpie 账号胶囊：状态点 + 账号名 + 额度数值轮播；悬停黑色气泡、点击额度详情卡片。 */
// 见 docs/requirements/261229-uz1caq-magpie-badge-popover.md：
//  - 「正常」文字与绿色状态点表达的是同一件事（账号可用），正常状态只留状态点；休息中/额度读取失败仍保留文字提示，不悬停也能察觉异常。
//  - 滚动区只展示数值（xxx / xxx · xx%），窗口名只在悬停气泡与详情卡片里出现。
//  - 气泡/卡片通过 react-dom19 的 createPortal 挂到 document.body：宿主 composerSeat 带 will-change: transform，
//    会为 position:fixed 后代建立包含块并可能被 overflow 裁剪，直接内联渲染在状态栏里不可靠。
import * as HostReact from 'host-react';
import { createPortal } from 'react-dom19';
// 选主窗口 / 百分比 / 轮播项 / 重置时间文案的纯逻辑放在 lib/magpie/badge-quota.js：不依赖插件名或窗口名，
// 也能被 node --test 直接覆盖（见 docs/requirements/261229-bpunyo-magpie-install-404.md）。
import { badgeSlidesOf, usageToneOf } from '../../lib/magpie/badge-quota.js';

const h = HostReact.createElement;

// 每个窗口停留 4s：在 3–5s 之间，够读完「数值 + 百分比」，又不会让状态栏显得一直在动。
const ROTATE_MS = 4000;
// 去掉窗口名后滚动区只放「xxx / xxx · xx%」，最宽约 15em（13px 字号约 195px），比旧版 20em 更省位且不抖动。
const TICKER_MAX_WIDTH = '15em';
const SLIDE_MS = 220;
// 悬停 120ms 后才出气泡：掠过胶囊时不闪一下，停住再看当前窗口。
const TOOLTIP_DELAY_MS = 120;
const FLOAT_GAP = 8;
const POPOVER_GAP = 10;
const POPOVER_WIDTH = 320;
const POPOVER_MIN_SPACE = 140;
const VIEWPORT_PAD = 8;
// 卡片读数拆分 / 图标 / 圆环 / 进度条小部件：纯展示函数，不依赖 Astryx 组件。
// 读数拆成「大号加粗读数 + 次要 / 上限」，与账号页的 Reading 一致；没有「 / 」时整段作为读数。
function splitReading(text: string) {
  const s = String(text || '').trim();
  const i = s.indexOf(' / ');
  if (i > 0) return { amount: s.slice(0, i).trim(), limit: '/ ' + s.slice(i + 3).trim() };
  return { amount: s, limit: '' };
}

const ClockIcon = () => h('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, 'aria-hidden': 'true', className: 'cuckoo-badge-icon' }, [
  h('path', { key: 'p', strokeLinecap: 'round', strokeLinejoin: 'round', d: 'M12 6v6h4.5m4.5 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z' }),
]);

const ChartIcon = () => h('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, 'aria-hidden': 'true', className: 'cuckoo-badge-icon' }, [
  h('path', { key: 'p', strokeLinecap: 'round', strokeLinejoin: 'round', d: 'M3 13.125C3 12.504 3.504 12 4.125 12h2.25c.621 0 1.125.504 1.125 1.125v6.75C7.5 20.496 6.996 21 6.375 21h-2.25A1.125 1.125 0 0 1 3 19.875v-6.75ZM9.75 8.625c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125v11.25c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 0 1-1.125-1.125V8.625ZM16.5 4.125c0-.621.504-1.125 1.125-1.125h2.25C20.496 3 21 3.504 21 4.125v15.75c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 0 1-1.125-1.125V4.125Z' }),
]);

// 主窗口大圆环：参考账号页的 Ring（56px、strokeWidth 2.7、环心显示百分比）。颜色由 data-tone 决定：
// ok 用宿主 business 蓝（与账号页默认强调色同源）、warn 橙、full 红；无比例（ratio<0）显示减号，不冒充 0%。
function ringEl(pct: string, ratio: number, tone: string, ariaLabel: string) {
  const has = ratio >= 0;
  const progress = has ? Math.max(0, Math.min(100, ratio)) : 0;
  const circles: any[] = [h('circle', { key: 'track', cx: 16, cy: 16, r: 13.5, opacity: has ? 0.14 : 0.48 })];
  if (progress > 0) circles.push(h('circle', { key: 'arc', cx: 16, cy: 16, r: 13.5, pathLength: 100, strokeDasharray: progress + ' 100', strokeLinecap: 'round', transform: 'rotate(-90 16 16)' }));
  if (has) circles.push(h('text', { key: 'txt', x: 16, y: 16.5, textAnchor: 'middle', dominantBaseline: 'middle', stroke: 'none', fill: 'currentColor', fontSize: 7.6, fontWeight: 700 }, pct || '—'));
  else circles.push(h('path', { key: 'dash', d: 'M12 16h8', strokeWidth: 2, strokeLinecap: 'round' }));
  const aria: any = has
    ? { role: 'progressbar', 'aria-label': ariaLabel, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(progress) }
    : { role: 'img', 'aria-label': ariaLabel + '（暂无比例）' };
  return h('div', { className: 'cuckoo-badge-ring', 'data-tone': tone, ...aria }, h('svg', { width: 56, height: 56, viewBox: '0 0 32 32', fill: 'none', stroke: 'currentColor', strokeWidth: 2.7, 'aria-hidden': 'true' }, circles));
}

function readingEl(text: string, pct: string, main: boolean) {
  const { amount, limit } = splitReading(text);
  const shown = amount || pct || '—';
  return h('span', { className: 'cuckoo-badge-reading' + (main ? ' cuckoo-badge-reading-main' : '') }, [
    h('span', { key: 'a', className: 'cuckoo-badge-amount' }, shown),
    limit ? h('span', { key: 'l', className: 'cuckoo-badge-limit' }, limit) : null,
  ]);
}

function resetEl(text: string) {
  if (!text) return null;
  return h('span', { className: 'cuckoo-badge-reset' }, [h(ClockIcon, { key: 'i' }), h('span', { key: 't' }, text)]);
}

function barEl(label: string, ratio: number, tone: string) {
  const progress = Math.max(0, Math.min(100, ratio));
  return h('div', {
    className: 'cuckoo-badge-bar',
    'data-tone': tone,
    role: 'progressbar',
    'aria-label': label,
    'aria-valuemin': 0,
    'aria-valuemax': 100,
    'aria-valuenow': Math.round(progress),
  }, h('span', { className: 'cuckoo-badge-bar-fill', style: { width: progress + '%' } }));
}

function fmtTime(ms: number) {
  const d = new Date(Number(ms) || 0);
  if (!Number.isFinite(d.getTime()) || d.getTime() <= 0) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const today = new Date();
  return d.toDateString() === today.toDateString() ? hh + ':' + mm : (d.getMonth() + 1) + '-' + d.getDate() + ' ' + hh + ':' + mm;
}

function fmtDate(iso: any) {
  if (!iso) return '';
  const d = new Date(String(iso));
  if (!Number.isFinite(d.getTime()) || d.getFullYear() >= 9000) return '';
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function planLabel(plan: any) {
  const s = String(plan || '').trim();
  return /^free( plan)?$/i.test(s) ? '免费版' : s;
}

function viewportSize() {
  if (typeof window === 'undefined') return { w: 1024, h: 768 };
  return {
    w: window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || 1024,
    h: window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 768,
  };
}

// 气泡/卡片优先放胶囊上方（状态栏在输入框下方，上方空间最大）；上方不够时翻到下方。
// 卡片高度受所选方向可用空间限制，内容多时在卡片内滚动，不顶出视口。
function placementOf(anchor: any, gap: number, minSpace: number) {
  const vp = viewportSize();
  const above = anchor ? anchor.top - gap - VIEWPORT_PAD : 0;
  const below = anchor ? vp.h - anchor.bottom - gap - VIEWPORT_PAD : 0;
  const side = !anchor || above >= minSpace || above >= below ? 'top' : 'bottom';
  return { side, maxHeight: Math.max(80, Math.floor(side === 'top' ? above : below)) };
}

// 量出浮动元素的真实宽高后计算 fixed 坐标与箭头相对位置；每次渲染都校准（内容/窗口数变化时高度会变）。
// 返回 null 表示还没量到，此时元素以 visibility:hidden 占位，避免先闪到 (0,0)。
function useFloatingPosition(visible: boolean, anchor: any, ref: any, opts: any) {
  const [pos, setPos] = HostReact.useState(null as any);
  HostReact.useLayoutEffect(() => {
    if (!visible || !anchor || !ref.current) {
      setPos((p: any) => (p === null ? p : null));
      return;
    }
    const rect = ref.current.getBoundingClientRect();
    const vp = viewportSize();
    const w = rect.width;
    const hgt = rect.height;
    const side = opts.side || 'top';
    let top = side === 'top' ? anchor.top - opts.gap - hgt : anchor.bottom + opts.gap;
    let left = opts.align === 'right' ? anchor.right - w : anchor.left + anchor.width / 2 - w / 2;
    left = Math.max(VIEWPORT_PAD, Math.min(left, Math.max(VIEWPORT_PAD, vp.w - VIEWPORT_PAD - w)));
    top = Math.max(VIEWPORT_PAD, Math.min(top, Math.max(VIEWPORT_PAD, vp.h - VIEWPORT_PAD - hgt)));
    const pad = opts.arrowPad || 14;
    const arrowX = Math.max(pad, Math.min(anchor.left + anchor.width / 2 - left, w - pad));
    const next = {
      left: Math.round(left * 100) / 100,
      top: Math.round(top * 100) / 100,
      side,
      arrowX: Math.round(arrowX * 100) / 100,
      width: Math.round(w * 100) / 100,
      height: Math.round(hgt * 100) / 100,
    };
    setPos((p: any) => (p && p.left === next.left && p.top === next.top && p.side === next.side && p.arrowX === next.arrowX && p.width === next.width && p.height === next.height ? p : next));
  });
  return pos;
}

// 跟随系统「减少动态效果」：开启时轮播仍继续（否则看不全窗口），但只做无动画直接切换、不位移。
function useReducedMotion() {
  const [reduce, setReduce] = HostReact.useState(() => {
    try {
      return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
        : false;
    } catch (_) { return false; }
  });
  HostReact.useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReduce(!!mq.matches);
    onChange();
    if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange);
    else if (typeof mq.addListener === 'function') mq.addListener(onChange);
    return () => {
      if (typeof mq.removeEventListener === 'function') mq.removeEventListener('change', onChange);
      else if (typeof mq.removeListener === 'function') mq.removeListener(onChange);
    };
  }, []);
  return reduce;
}

export default function MagpieAccountBadge(props: any) {
  const sessionId = props && props.sessionId ? String(props.sessionId) : '';
  const [data, setData] = HostReact.useState(null as any);
  // 轮播状态：i 当前项、prev 上一项（用于退出方向）。15s 刷新只换数据不重置 i，避免每次刷新都从第一个窗口重来；
  // 渲染时对 windows.length 取模，窗口数变化（如额外积分用完消失）也不会越界。
  const [slide, setSlide] = HostReact.useState({ i: 0, prev: -1 });
  // 悬停/键盘聚焦：暂停轮播 + 显示黑色气泡；点击打开详情卡片（打开时也暂停轮播）。
  const [hovered, setHovered] = HostReact.useState(false);
  const [tooltipReady, setTooltipReady] = HostReact.useState(false);
  const [focused, setFocused] = HostReact.useState(false);
  const [open, setOpen] = HostReact.useState(false);
  // 胶囊在视口里的位置（fixed 定位的锚点）；resize/scroll/内容变化时重测。
  const [anchor, setAnchor] = HostReact.useState(null as any);
  const pillRef = HostReact.useRef(null);
  const tipRef = HostReact.useRef(null);
  const popRef = HostReact.useRef(null);
  // 宿主可能给 useId 生成带冒号的 id（如 :r1:），aria-controls/aria-describedby 不认带空格的写法，统一去掉非单词字符。
  const uid = String(HostReact.useId()).replace(/[^\w-]/g, '');
  const tooltipId = 'cuckoo-account-tip-' + uid;
  const dialogId = 'cuckoo-account-pop-' + uid;
  const reduceMotion = useReducedMotion();

  HostReact.useEffect(() => {
    if (!sessionId) { setData(null); return undefined; }
    let alive = true;
    const load = async () => {
      try {
        const r = await fetch('/cuckoo/magpie/session-account?session=' + encodeURIComponent(sessionId));
        const j = await r.json();
        if (alive) setData(j && j.found ? j : null);
      } catch (_) { /* 后端还没起来时安静地不显示 */ }
    };
    void load();
    const timer = setInterval(load, 15000);
    return () => { alive = false; clearInterval(timer); };
  }, [sessionId]);

  const syncAnchor = HostReact.useCallback(() => {
    const el = pillRef.current;
    if (!el || typeof el.getBoundingClientRect !== 'function') return;
    const r = el.getBoundingClientRect();
    if (!r || (r.width === 0 && r.height === 0)) return;
    const next = {
      left: Math.round(r.left * 100) / 100, right: Math.round(r.right * 100) / 100,
      top: Math.round(r.top * 100) / 100, bottom: Math.round(r.bottom * 100) / 100,
      width: Math.round(r.width * 100) / 100, height: Math.round(r.height * 100) / 100,
    };
    setAnchor((p: any) => (p && p.left === next.left && p.right === next.right && p.top === next.top && p.bottom === next.bottom && p.width === next.width && p.height === next.height ? p : next));
  }, []);

  // 切换会话时轮播从第 0 项重新开始，并关闭气泡/卡片（避免把上一个会话的额度卡片带过来）。
  HostReact.useEffect(() => {
    setSlide({ i: 0, prev: -1 });
    setHovered(false);
    setTooltipReady(false);
    setFocused(false);
    setOpen(false);
    setAnchor(null);
  }, [sessionId]);

  // 会话不再走 magpie 路由（found:false）时收起所有浮层。
  HostReact.useEffect(() => {
    if (data) return;
    setHovered(false);
    setTooltipReady(false);
    setFocused(false);
    setOpen(false);
    setAnchor(null);
  }, [data]);

  // 悬停 120ms 后再出气泡；卡片打开时不出气泡（避免与详情重复）。
  HostReact.useEffect(() => {
    if (!hovered || open) { setTooltipReady(false); return undefined; }
    const timer = setTimeout(() => setTooltipReady(true), TOOLTIP_DELAY_MS);
    return () => clearTimeout(timer);
  }, [hovered, open]);

  const slides = badgeSlidesOf(data && data.usage);
  const resting = !!(data && data.resting);
  const usageError = !!(data && data.usage && data.usage.error);
  const usageErrorText = usageError ? String(data.usage.error || '') : '';
  const count = slides.length;
  // 单窗口 / 休息中 / 额度读取失败时不轮播；休息中仍静态显示主窗口（状态文字已说明休息中）。
  const rotating = count > 1 && !resting && !usageError;
  const active = !rotating ? 0 : slide.i < count ? slide.i : ((slide.i % count) + count) % count;
  const prev = rotating && slide.prev >= 0 && slide.prev < count && slide.prev !== active ? slide.prev : -1;
  const paused = hovered || focused || open;
  const tooltipVisible = !open && !!data && (tooltipReady || focused);
  const portalTarget = typeof document !== 'undefined' ? document.body : null;

  HostReact.useEffect(() => { if (resting) setSlide({ i: 0, prev: -1 }); }, [resting]);

  // 轮播定时器：只在多窗口、非休息中、未悬停/聚焦/打开卡片时运行；依赖变化或卸载时清理旧定时器。
  HostReact.useEffect(() => {
    if (!rotating || paused) return undefined;
    const timer = setInterval(() => {
      setSlide((s) => {
        const cur = ((s.i % count) + count) % count;
        return { i: (cur + 1) % count, prev: cur };
      });
    }, ROTATE_MS);
    return () => clearInterval(timer);
  }, [rotating, paused, count, sessionId]);

  // 浮层打开时跟随窗口 resize / 任意容器滚动（capture）重新取胶囊位置；胶囊尺寸变化（如窗口数变化）也重测。
  const floating = open || tooltipVisible;
  HostReact.useEffect(() => {
    if (!floating) return undefined;
    const onChange = () => syncAnchor();
    window.addEventListener('resize', onChange);
    window.addEventListener('scroll', onChange, true);
    return () => {
      window.removeEventListener('resize', onChange);
      window.removeEventListener('scroll', onChange, true);
    };
  }, [floating, syncAnchor]);
  HostReact.useEffect(() => {
    if (!floating || typeof ResizeObserver === 'undefined' || !pillRef.current) return undefined;
    const ro = new ResizeObserver(() => syncAnchor());
    ro.observe(pillRef.current);
    return () => ro.disconnect();
  }, [floating, syncAnchor]);
  // 15s 刷新换数据时胶囊内容宽度可能变化（窗口数增减），浮层开着时同步锚点。
  HostReact.useEffect(() => { if (floating) syncAnchor(); }, [data, floating, syncAnchor]);

  // 卡片打开时：点外部关闭、按 Escape 关闭并把焦点还给胶囊（不继续冒泡给宿主，避免同时关掉别的层）。
  HostReact.useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (e: any) => {
      const t = e && e.target;
      if (pillRef.current && pillRef.current.contains(t)) return;
      if (popRef.current && popRef.current.contains(t)) return;
      setOpen(false);
    };
    const onKeyDown = (e: any) => {
      if (!e || e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
      setFocused(false);
      if (pillRef.current && typeof pillRef.current.focus === 'function') pillRef.current.focus();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  // 浮层定位是 hook：必须在任何提前 return 之前调用，否则 data 从 null 变为对象时会触发 hooks 数量变化。
  // 气泡不设最小空间门槛（44 → 0）：状态栏在窗口底部时上方空间可能只有 30–40px，仍优先放上方，不够再翻到下方。
  const tipPlace = tooltipVisible && anchor ? placementOf(anchor, FLOAT_GAP, 0) : null;
  const tipPos = useFloatingPosition(tooltipVisible && !!anchor, anchor, tipRef, { gap: FLOAT_GAP, align: 'center', arrowPad: 12, side: tipPlace ? tipPlace.side : 'top' });
  const popPlace = open && anchor ? placementOf(anchor, POPOVER_GAP, POPOVER_MIN_SPACE) : null;
  const popPos = useFloatingPosition(open && !!anchor, anchor, popRef, { gap: POPOVER_GAP, align: 'center', arrowPad: 18, side: popPlace ? popPlace.side : 'top' });

  if (!data) return null;
  const label = (data.account && data.account.label) || (data.account && data.account.key) || '';
  if (!label) return null;
  const providerName = String(data.providerName || data.provider || '');
  let statusText = '正常';
  if (resting) statusText = '休息中 · ' + fmtTime(data.rest && data.rest.until) + ' 恢复';
  else if (usageError) statusText = '额度读取失败';
  // 状态点跟随宿主主题的状态色（深色下自动换成对应亮度），旧值仅作变量缺失时的兜底。
  const dot = resting
    ? 'var(--dsw-alias-state-warn-primary, #f59e0b)'
    : usageError
      ? 'var(--dsw-alias-state-idle-primary, #9ca3af)'
      : 'var(--dsw-alias-state-success-primary, #22c55e)';
  const statusColor = resting
    ? 'var(--dsw-alias-state-warn-label, currentColor)'
    : usageError
      ? 'var(--dsw-alias-state-error-primary, currentColor)'
      : 'var(--dsw-alias-label-tertiary)';
  // 正常状态不再显示「正常」二字：绿色状态点已表达账号可用；休息中/额度读取失败保留文字，不悬停也能察觉。
  const showStatusText = resting || usageError;
  const current = slides[active] || slides[0] || null;
  const mainSlide = slides[0] || null;
  const mainSummary = usageError ? '读取失败' : mainSlide ? (mainSlide.pct ? '已用 ' + mainSlide.pct : (mainSlide.valueText || '')) : '';
  // 卡片/圆环/进度条共用的分档：主窗口决定整张卡的色调，其余窗口各自按比例分档（见 lib/magpie/badge-quota.js usageToneOf）。
  const stateKey = resting ? 'resting' : usageError ? 'error' : 'ok';
  const mainTone = mainSlide ? usageToneOf(mainSlide.ratio) : 'ok';
  const cardTone = usageError ? 'full' : mainTone;
  const ariaLabel = 'Magpie 账号 ' + label + '，' + statusText + (mainSummary ? '，' + mainSummary : '') + '，点击查看额度详情';

  const toggleOpen = () => { syncAnchor(); setOpen((v) => !v); };
  const onMouseEnter = () => { syncAnchor(); setHovered(true); };
  const onMouseLeave = () => { setHovered(false); setTooltipReady(false); };
  const onFocus = (e: any) => {
    let visible = false;
    try { visible = !!(e && e.currentTarget && e.currentTarget.matches && e.currentTarget.matches(':focus-visible')); } catch (_) { visible = false; }
    if (visible) { syncAnchor(); setFocused(true); }
  };
  const onBlur = () => setFocused(false);

  // 滚动区域：所有窗口叠在同一 grid 单元里，容器宽度取最宽窗口（不抖动），只让当前项可见并做淡入 + 轻位移。
  // 只显示数值（value），不再带窗口名；窗口名在气泡与详情卡片里。
  const ticker = count > 0 && !usageError ? h('span', {
    key: 'quota',
    className: 'cuckoo-account-ticker',
    style: { display: 'inline-grid', gridTemplateColumns: 'minmax(0, 1fr)', alignItems: 'center', maxWidth: TICKER_MAX_WIDTH, minWidth: 0, overflow: 'hidden', fontVariantNumeric: 'tabular-nums' },
  }, slides.map((s: any, i: number) => {
    const isActive = i === active;
    const leaving = i === prev;
    return h('span', {
      key: s.key,
      'aria-hidden': isActive ? undefined : 'true',
      style: {
        gridArea: '1 / 1',
        minWidth: 0,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        opacity: isActive ? 1 : 0,
        transform: reduceMotion || !rotating ? 'none' : isActive ? 'translateX(0)' : leaving ? 'translateX(-6px)' : 'translateX(6px)',
        transition: reduceMotion ? 'none' : 'opacity ' + SLIDE_MS + 'ms ease, transform ' + SLIDE_MS + 'ms ease',
      },
    }, s.value || '—');
  })) : null;

  // 悬停黑色小气泡：参考宿主上下文 tooltip（tooltip-bg / tooltip-label / radius-sm / 小号字）。
  // 内容跟随当前轮播项：窗口短名 + 数值 + 百分比，第二行是重置时间或「点击查看详情」。
  const tipMain = current ? (current.value ? current.name + ' ' + current.value : current.name) : usageError ? '额度读取失败' : '暂无额度窗口';
  const tipSub = [current && current.resetText ? current.resetText : '', '点击查看详情'].filter(Boolean).join(' · ');
  const tooltipEl = tooltipVisible && anchor && portalTarget ? createPortal(h('div', {
    ref: tipRef,
    id: tooltipId,
    role: 'tooltip',
    style: {
      position: 'fixed',
      left: tipPos ? tipPos.left : 0,
      top: tipPos ? tipPos.top : 0,
      zIndex: 1100,
      pointerEvents: 'none',
      visibility: tipPos ? 'visible' : 'hidden',
      maxWidth: 'min(280px, calc(100vw - 24px))',
      width: 'max-content',
    },
  }, [
    h('div', {
      key: 'bubble',
      style: {
        background: 'var(--dsw-alias-tooltip-bg, #1f2430)',
        color: 'var(--dsw-alias-tooltip-label, #fff)',
        borderRadius: 'var(--dsw-radius-sm, 8px)',
        padding: '4px 8px',
        fontSize: '12px',
        lineHeight: '18px',
        boxShadow: 'var(--dsw-elevation-prominent, 0 3px 8px rgba(0, 0, 0, 0.12))',
        overflowWrap: 'anywhere',
      },
    }, [
      h('div', { key: 'main', style: { fontWeight: 500 } }, tipMain),
      h('div', { key: 'sub', style: { opacity: 0.72, marginTop: '2px' } }, tipSub),
    ]),
    tipPos ? h('span', {
      key: 'arrow',
      'aria-hidden': 'true',
      style: {
        position: 'absolute',
        left: tipPos.arrowX - 4,
        ...(tipPos.side === 'top' ? { bottom: '-3px' } : { top: '-3px' }),
        width: '8px',
        height: '8px',
        background: 'var(--dsw-alias-tooltip-bg, #1f2430)',
        transform: 'rotate(45deg)',
      },
    }) : null,
  ]), portalTarget) : null;

  // 点击详情卡片：对齐账号页用量区（261231-3h8mfg）——圆角渐变卡片 + 标题/账号行 + 主窗口大圆环 hero +
  // 其余窗口的进度条明细 + 底部元信息 chips。颜色/圆角/阴影只用宿主 --dsw-* 变量 + color-mix（卡片 portal 到 body，
  // 不在 .cuckoo-root 内，取不到 Astryx 的 cuckoo 主题 token）；用 portal 挂 body 避免被 composer 的 will-change/overflow 裁剪。
  const cardChildren: any[] = [];
  if (open) {
    cardChildren.push(h('div', { key: 'head', className: 'cuckoo-badge-head' }, [
      h('span', { key: 'mark', className: 'cuckoo-badge-mark', 'aria-hidden': 'true' }, h(ChartIcon)),
      h('span', { key: 'title', className: 'cuckoo-badge-title' }, '额度详情'),
      mainSummary ? h('span', { key: 'sum', className: 'cuckoo-badge-summary', 'data-tone': cardTone }, mainSummary) : null,
    ]));
    cardChildren.push(h('div', { key: 'sub', className: 'cuckoo-badge-account' }, [
      h('span', { key: 'dot', className: 'cuckoo-badge-dot', 'data-state': stateKey, 'aria-hidden': 'true' }),
      h('span', { key: 'acct', className: 'cuckoo-badge-account-name', title: label }, label),
      providerName ? h('span', { key: 'prov', className: 'cuckoo-badge-provider', title: providerName }, '· ' + providerName) : null,
      h('span', { key: 'st', className: 'cuckoo-badge-status', 'data-state': stateKey }, statusText),
    ]));
    if (usageError) {
      cardChildren.push(h('div', { key: 'err', className: 'cuckoo-badge-error' }, usageErrorText || '额度读取失败'));
    }
    if (slides.length > 0) {
      const mainRatio = mainSlide && mainSlide.ratio >= 0 ? Math.max(0, Math.min(100, mainSlide.ratio)) : -1;
      const mainFull = mainRatio >= 100;
      const mainName = mainSlide ? mainSlide.name : '';
      cardChildren.push(h('div', { key: 'hero', className: 'cuckoo-badge-hero', 'data-tone': mainTone }, [
        ringEl(mainSlide ? mainSlide.pct : '', mainRatio, mainTone, '主窗口已用比例'),
        h('div', { key: 'info', className: 'cuckoo-badge-hero-info' }, [
          h('div', { key: 'name', className: 'cuckoo-badge-hero-name', title: mainSlide ? mainSlide.fullName : '' }, mainName + (mainFull ? ' · 已用完' : mainRatio >= 0 ? ' · 已用' : '')),
          h('div', { key: 'read', className: 'cuckoo-badge-hero-read' }, readingEl(mainSlide ? mainSlide.valueText : '', mainSlide ? mainSlide.pct : '', true)),
          resetEl(mainSlide ? mainSlide.resetText : ''),
        ]),
      ]));
      const parts = slides.slice(1);
      if (parts.length) {
        cardChildren.push(h('div', { key: 'rows', className: 'cuckoo-badge-parts' }, parts.map((s: any) => {
          const ratio = s.ratio >= 0 ? Math.max(0, Math.min(100, s.ratio)) : -1;
          const tone = usageToneOf(ratio);
          const hasAmount = !!String(s.valueText || '').trim();
          // 右上角百分比只在有读数时显示；无读数（如被拒 token 窗口）时百分比回退到读数位置，避免同一行重复出现两次。
          const pctShown = s.pct && hasAmount ? s.pct : '';
          return h('div', {
            key: s.key,
            className: 'cuckoo-badge-part',
            'data-tone': tone,
            role: 'group',
            'aria-label': [s.name, s.valueText, s.pct, s.resetText].filter(Boolean).join(' · '),
          }, [
            h('div', { key: 'label', className: 'cuckoo-badge-part-label' }, [
              h('span', { key: 'name', className: 'cuckoo-badge-part-name', title: s.fullName }, s.name),
              pctShown ? h('span', { key: 'pct', className: 'cuckoo-badge-part-pct' }, pctShown) : null,
            ]),
            h('div', { key: 'line', className: 'cuckoo-badge-part-line' }, [
              readingEl(s.valueText, s.pct, false),
              resetEl(s.resetText),
            ]),
            ratio >= 0 ? barEl(s.name + '已用', ratio, tone) : null,
          ]);
        })));
      }
    } else if (!usageError) {
      cardChildren.push(h('div', { key: 'empty', className: 'cuckoo-badge-empty' }, '没有可展示的额度窗口'));
    }
    const meta: any[] = [];
    if (data.usage && data.usage.plan) meta.push(h('span', { key: 'plan', className: 'cuckoo-badge-chip cuckoo-badge-chip-plan' }, '套餐：' + planLabel(data.usage.plan)));
    if (data.usage && data.usage.balance) meta.push(h('span', { key: 'bal', className: 'cuckoo-badge-chip' }, '余额：' + String(data.usage.balance)));
    const until = data.usage ? fmtDate(data.usage.until) : '';
    if (until) meta.push(h('span', { key: 'until', className: 'cuckoo-badge-chip' }, '有效期至 ' + until));
    if (meta.length) {
      cardChildren.push(h('div', { key: 'meta', className: 'cuckoo-badge-meta' }, meta));
    }
  }
  const popoverEl = open && anchor && portalTarget ? createPortal(h('div', {
    ref: popRef,
    id: dialogId,
    role: 'dialog',
    'aria-label': '额度详情',
    tabIndex: -1,
    className: 'cuckoo-badge-pop',
    'data-tone': cardTone,
    'data-state': stateKey,
    style: {
      position: 'fixed',
      left: popPos ? popPos.left : 0,
      top: popPos ? popPos.top : 0,
      width: 'min(' + POPOVER_WIDTH + 'px, calc(100vw - 24px))',
      zIndex: 1100,
      visibility: popPos ? 'visible' : 'hidden',
      outline: 'none',
      boxSizing: 'border-box',
    },
  }, [
    h('div', {
      key: 'card',
      className: 'cuckoo-badge-card',
      'data-tone': cardTone,
      'data-state': stateKey,
      style: { maxHeight: popPlace ? popPlace.maxHeight : 320 },
    }, cardChildren),
    popPos ? h('span', {
      key: 'arrow',
      'aria-hidden': 'true',
      className: 'cuckoo-badge-arrow',
      'data-side': popPos.side,
      style: {
        position: 'absolute',
        left: popPos.arrowX - 6,
        ...(popPos.side === 'top' ? { bottom: '-6px' } : { top: '-6px' }),
      },
    }) : null,
  ]), portalTarget) : null;

  // 外观对齐输入框下方状态栏自带的胶囊（轮次/步数、token、缓存命中）：13px 次要文字、无底色、圆角 hover 反馈。
  // 正常状态只显示状态点 + 账号名 + 数值轮播；休息中/额度读取失败追加状态文字。
  const pill = h('button', {
    ref: pillRef,
    type: 'button',
    className: 'cuckoo-account-pill',
    'aria-haspopup': 'dialog',
    'aria-expanded': open,
    'aria-controls': open ? dialogId : undefined,
    'aria-describedby': tooltipVisible ? tooltipId : undefined,
    'aria-label': ariaLabel,
    onClick: toggleOpen,
    onMouseEnter,
    onMouseLeave,
    onFocus,
    onBlur,
    // order:1 让它在宿主自带的上下文占比圆环（order:0）之后，落在状态栏最右侧；背景/边框/光标在 cuckoo.css 里给（hover/激活态用 CSS）。
    style: { display: 'inline-flex', alignItems: 'center', gap: '6px', height: '23px', padding: '1px 8px', borderRadius: '8px', fontSize: '13px', lineHeight: '21px', whiteSpace: 'nowrap', color: 'var(--dsw-alias-label-secondary)', flex: '0 0 auto', order: 1, boxSizing: 'border-box', fontFamily: 'inherit', margin: 0 },
  }, [
    h('span', { key: 'dot', 'aria-hidden': 'true', style: { width: '7px', height: '7px', borderRadius: '50%', background: dot, flex: 'none' } }),
    h('span', { key: 'name', style: { fontWeight: 500, color: 'var(--dsw-alias-label-primary)' } }, label),
    ticker,
    showStatusText ? h('span', { key: 'st', style: { color: statusColor } }, statusText) : null,
  ]);

  return h(HostReact.Fragment, null, pill, tooltipEl, popoverEl);
}
