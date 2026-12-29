/** 输入框下方状态栏里的 magpie 账号胶囊：当前账号 + 额度窗口轮播 + 状态（挂在 conversation.composer.dock 插槽）。 */
// 多窗口轮播见 docs/requirements/261229-q5sjmh-magpie-badge-ticker.md：账号名/状态点/状态文字常显，只有额度窗口区域定时切换。
import * as HostReact from 'host-react';
// 选主窗口 / 百分比 / 余额兜底的纯逻辑放在 lib/magpie/badge-quota.js：不依赖插件名或窗口名，
// 也能被 node --test 直接覆盖（见 docs/requirements/261229-bpunyo-magpie-install-404.md）。
import { pickMainWindow, windowRatio } from '../../lib/magpie/badge-quota.js';

const h = HostReact.createElement;

// 每个窗口停留 4s：在 3–5s 之间，够读完「窗口名 + 数值 + 百分比」，又不会让状态栏显得一直在动。
const ROTATE_MS = 4000;
// 滚动区最宽 20em（13px 字号约 260px）：所有窗口叠在同一格取最宽者，宽度稳定不抖；超长内容省略，完整信息在 title。
const TICKER_MAX_WIDTH = '20em';
const SLIDE_MS = 220;

function fmtTime(ms: number) {
  const d = new Date(Number(ms) || 0);
  if (!Number.isFinite(d.getTime()) || d.getTime() <= 0) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const today = new Date();
  return d.toDateString() === today.toDateString() ? hh + ':' + mm : (d.getMonth() + 1) + '-' + d.getDate() + ' ' + hh + ':' + mm;
}

function toNum(v: any) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function trimNum(n: number) {
  return String(Math.round(n * 100) / 100);
}

// 没有 display 时的数值回退：大数缩写成 M/k，避免 31200000 / 50000000 把状态栏撑爆。
function compactNum(n: number) {
  const abs = Math.abs(n);
  if (abs >= 1e9) return trimNum(n / 1e9) + 'B';
  if (abs >= 1e6) return trimNum(n / 1e6) + 'M';
  if (abs >= 1e5) return trimNum(n / 1e3) + 'k';
  return trimNum(n);
}

// 已用百分比：优先 amount / limit（真实计数）；没有计数对时回退到插件给的 used（本身就是 0–100 的百分比）。
// 例：token 被拒的窗口只有 used:100、display 为空、amount/limit 都缺省，不能算成 0 / ?，直接显示 100%。
function pctOf(w: any) {
  const amount = toNum(w && w.amount);
  const limit = toNum(w && w.limit);
  let p = NaN;
  if (limit != null && limit > 0 && amount != null) p = (amount / limit) * 100;
  else {
    const used = toNum(w && w.used);
    if (used != null) p = used;
  }
  if (!Number.isFinite(p)) return '';
  p = Math.max(0, Math.min(100, p));
  const digits = p >= 10 ? 0 : p >= 1 ? 1 : 2;
  return p.toFixed(digits) + '%';
}

// 数值文本：优先插件给的 display（通常已是紧凑写法）；为空时按 amount / limit 回退，再退到余额字段。
function valueText(w: any) {
  const display = String((w && w.display) || '').trim();
  if (display) return display;
  const amount = toNum(w && w.amount);
  const limit = toNum(w && w.limit);
  if (limit != null && limit > 0 && amount != null) return compactNum(amount) + ' / ' + compactNum(limit);
  if (amount != null && amount > 0) return compactNum(amount);
  const balanceText = String((w && w.balanceText) || '').trim();
  if (balanceText) return balanceText;
  const balance = toNum(w && w.balance);
  if (balance != null) return compactNum(balance);
  return '';
}

// 窗口短名：不依赖具体插件，按通用规则缩短；token 窗口保留模型首段 + 「估算」，title 里始终有全名。
function shortWindowName(name: string) {
  const raw = String(name || '').trim();
  if (!raw) return '额度';
  const token = raw.match(/^(.*?)\s*tokens?\b(.*)$/i);
  if (token) {
    const model = token[1].trim();
    const est = /\(est\.?\)|估算/i.test(token[2] || '');
    const head = model ? model.split(/[\s\-_./]+/).filter(Boolean)[0] || '' : '';
    if (head) return head + (est ? ' 估算' : ' token');
    return est ? 'token 估算' : 'token';
  }
  if (/credit/i.test(raw)) {
    if (/\bextra\b/i.test(raw)) return '额外积分';
    if (/\btotal\b/i.test(raw)) return '总积分';
    if (/\bprepaid\b|\bbalance\b/i.test(raw)) return '预付费积分';
    if (/\bfree\b/i.test(raw)) return '免费积分';
    return '积分';
  }
  return raw;
}

// 把 usage.windows 整理成轮播项：第 0 项是主窗口，用 badge-quota 的通用规则选出（aside/credits 不参与限额；
// 余额型优先、已用比例最高优先；不按插件名或窗口名特判），其余窗口按已用比例从高到低轮播，消耗最多的最先看到；
// 0 个窗口返回空数组（维持只显示状态文字的旧行为）。
function slidesOf(usage: any) {
  const wins: any[] = usage && Array.isArray(usage.windows) ? usage.windows.filter((w: any) => w && typeof w === 'object') : [];
  if (!wins.length) return [];
  const primary = pickMainWindow(usage) || wins[0];
  const rest = wins.filter((w) => w !== primary).slice().sort((a, b) => windowRatio(b) - windowRatio(a));
  const ordered = [primary].concat(rest);
  return ordered.map((w, i) => {
    const fullName = String(w.name || '').trim() || '额度';
    const name = shortWindowName(fullName);
    const value = valueText(w);
    const pct = pctOf(w);
    return {
      key: fullName + '#' + i,
      name,
      fullName,
      value: [value, pct].filter(Boolean).join(' · '),
      tip: '  · ' + fullName + '  ' + (value || '') + (pct ? '  ' + pct : ''),
    };
  });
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
  // 鼠标停在胶囊上（通常是在看 title 全部窗口）时暂停轮播，移开再继续。
  const [paused, setPaused] = HostReact.useState(false);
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

  // 切换会话时轮播从第 0 项重新开始；休息中钉在第 0 项（主窗口）静止展示，恢复后也从主窗口继续。
  HostReact.useEffect(() => { setSlide({ i: 0, prev: -1 }); setPaused(false); }, [sessionId]);

  const slides = slidesOf(data && data.usage);
  const resting = !!(data && data.resting);
  const usageError = !!(data && data.usage && data.usage.error);
  const count = slides.length;
  // 单窗口 / 休息中 / 额度读取失败时不轮播；休息中仍静态显示主窗口（状态文字已说明休息中）。
  const rotating = count > 1 && !resting && !usageError;
  const active = !rotating ? 0 : slide.i < count ? slide.i : ((slide.i % count) + count) % count;
  const prev = rotating && slide.prev >= 0 && slide.prev < count && slide.prev !== active ? slide.prev : -1;

  HostReact.useEffect(() => { if (resting) setSlide({ i: 0, prev: -1 }); }, [resting]);

  // 轮播定时器：只在多窗口、非休息中、未悬停时运行；count/sessionId/暂停状态变化或卸载时清理旧定时器。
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

  if (!data) return null;
  const label = (data.account && data.account.label) || (data.account && data.account.key) || '';
  if (!label) return null;
  let statusText = '正常';
  if (resting) statusText = '休息中 · ' + fmtTime(data.rest && data.rest.until) + ' 恢复';
  else if (usageError) statusText = '额度读取失败';
  // 状态点跟随宿主主题的状态色（深色下自动换成对应亮度），旧值仅作变量缺失时的兜底。
  const dot = resting
    ? 'var(--dsw-alias-state-warn-primary, #f59e0b)'
    : usageError
      ? 'var(--dsw-alias-state-idle-primary, #9ca3af)'
      : 'var(--dsw-alias-state-success-primary, #22c55e)';
  const tipLines = [
    String(data.providerName || data.provider || '') + ' · ' + label,
    '状态：' + statusText,
    data.usage && data.usage.plan ? '套餐：' + (/^free( plan)?$/i.test(String(data.usage.plan).trim()) ? '免费版' : data.usage.plan) : '',
    slides.map((s) => s.tip).join('\n'),
  ].filter(Boolean);

  // 滚动区域：所有窗口叠在同一 grid 单元里，容器宽度取最宽窗口（不抖动），只让当前项可见并做淡入 + 轻位移。
  // 不注入全局样式、不改宿主类名：动画与 reduced-motion 降级都用内联 style + matchMedia 完成。
  const ticker = count > 0 && !usageError ? h('span', {
    key: 'quota',
    className: 'cuckoo-account-ticker',
    style: { display: 'inline-grid', gridTemplateColumns: 'minmax(0, 1fr)', alignItems: 'center', maxWidth: TICKER_MAX_WIDTH, minWidth: 0, overflow: 'hidden', fontVariantNumeric: 'tabular-nums' },
  }, slides.map((s, i) => {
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
    }, [
      h('span', { key: 'n', style: { color: 'var(--dsw-alias-label-tertiary)' } }, s.value ? s.name + ' ' : s.name),
      s.value ? h('span', { key: 'v' }, s.value) : null,
    ]);
  })) : null;

  // 外观对齐输入框下方状态栏自带的胶囊（轮次/步数、token、缓存命中）：13px 次要文字、无底色、圆角 hover 反馈
  return h('span', {
    title: tipLines.join('\n'),
    className: 'cuckoo-account-pill',
    onMouseEnter: () => setPaused(true),
    onMouseLeave: () => setPaused(false),
    // order:1 让它在宿主自带的上下文占比圆环（order:0）之后，落在状态栏最右侧
    style: { display: 'inline-flex', alignItems: 'center', gap: '6px', height: '23px', padding: '1px 8px', borderRadius: '8px', fontSize: '13px', lineHeight: '21px', whiteSpace: 'nowrap', color: 'var(--dsw-alias-label-secondary)', cursor: 'default', flex: '0 0 auto', order: 1 },
  }, [
    h('span', { key: 'dot', 'aria-hidden': 'true', style: { width: '7px', height: '7px', borderRadius: '50%', background: dot, flex: 'none' } }),
    h('span', { key: 'name', style: { fontWeight: 500, color: 'var(--dsw-alias-label-primary)' } }, label),
    ticker,
    h('span', { key: 'st' }, statusText),
  ]);
}
