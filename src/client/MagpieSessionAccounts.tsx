/** 会话面板「环境」区块里的 Magpie 账号列表：状态环 + 账号名 + 「当前」标记 + 空闲/使用中 + 套餐标签。 */
// 见 docs/requirements/270102-k3m9xw-session-panel-accounts.md：
//  - 渲染在宿主 React 树里（不在 .cuckoo-root 内），所以只用 host-react 的 createElement，不用 Astryx 组件；
//    样式复用宿主的 data-session-panel-row / data-row-part 结构，颜色只用宿主 --dsw-* 变量 + color-mix。
//  - 账号顺序由后端 orderedAccounts 给出（按该服务商的轮询机制排序），前端不再排序、不调用任何写指针的接口。
//  - 每 15 秒轮询 /cuckoo/magpie/session-account；数据无变化时保持同一个对象引用，避免宿主行重渲染闪烁；
//    展开状态保存在组件 state，仅在 sessionId 变化时重置为折叠。
import * as HostReact from 'host-react';
import { SESSION_ACCOUNT_LIMIT, foldSessionAccounts } from '../../lib/magpie/session-accounts.js';
import { usageRingSummary } from './magpieDetail';
import { planLabel } from './magpieUsage';

const h = HostReact.createElement;

// 与状态栏胶囊 MagpieAccountBadge 一致：15 秒刷新一次，组件卸载时清理定时器。
const POLL_MS = 15000;
const USAGE_WARN_PCT = 90;

// 只在内容真的变了时才替换 state：15s 轮询返回相同数据时保持旧引用，不触发宿主行重渲染、不打断悬停/焦点。
function sameList(a: any, b: any) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i]; const y = b[i];
    if (!x || !y) return false;
    if (x.key !== y.key || x.label !== y.label || x.resting !== y.resting || x.until !== y.until || x.inFlight !== y.inFlight || x.current !== y.current || x.usageError !== y.usageError) return false;
    if (JSON.stringify(x.usage || null) !== JSON.stringify(y.usage || null)) return false;
  }
  return true;
}

function sameData(a: any, b: any) {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.found !== b.found || a.provider !== b.provider || a.providerName !== b.providerName || a.routing !== b.routing) return false;
  // 不比较 at：后端每次响应都会刷新 at，比较它会让每 15 秒轮询都触发一次重渲染（违背「无变化不闪烁」）。
  if (a.currentAccountKey !== b.currentAccountKey || a.quotaLimit !== b.quotaLimit) return false;
  return sameList(a.orderedAccounts, b.orderedAccounts);
}

/** 状态环分档：与账号页/状态栏胶囊一致（ok / warn ≥90% / full ≥100%），无读数用 neutral。 */
function ringToneOf(percent: number | null) {
  if (percent == null) return 'neutral';
  if (percent >= 100) return 'full';
  if (percent >= USAGE_WARN_PCT) return 'warn';
  return 'ok';
}

/** 小号圆环（20px，对齐账号详情的折叠环）：弧长取主窗口已用比例，颜色由 data-tone 决定。 */
function ringEl(percent: number | null, tone: string, label: string) {
  const has = percent != null;
  const progress = has ? Math.max(0, Math.min(100, percent)) : 0;
  const circles: any[] = [h('circle', { key: 'track', cx: 16, cy: 16, r: 13.5, opacity: has ? 0.21 : 0.48 })];
  if (progress > 0) circles.push(h('circle', { key: 'arc', cx: 16, cy: 16, r: 13.5, pathLength: 100, strokeDasharray: progress + ' 100', strokeLinecap: 'round', transform: 'rotate(-90 16 16)' }));
  if (!has) circles.push(h('path', { key: 'dash', d: 'M12 16h8', strokeWidth: 2, strokeLinecap: 'round' }));
  const aria: any = has
    ? { role: 'progressbar', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(progress) }
    : { role: 'img', 'aria-label': label + '（暂无用量）' };
  return h('span', { className: 'cuckoo-magpie-accounts-ring', 'data-tone': tone, title: label, ...aria },
    h('svg', { width: 20, height: 20, viewBox: '0 0 32 32', fill: 'none', stroke: 'currentColor', strokeWidth: 3.4, 'aria-hidden': 'true' }, circles));
}

/** 单条账号：状态环 + 账号名 + 「当前」标记 + 状态点/文字 + 套餐标签。纯展示，不可点击。 */
function accountRow(a: any) {
  const key = String(a && a.key || '');
  const label = String(a && (a.label || a.key) || '');
  const summary = usageRingSummary(a && a.usage);
  const percent = summary.percent;
  const tone = ringToneOf(percent);
  const inFlight = Number(a && a.inFlight) > 0 ? Math.floor(Number(a.inFlight)) : 0;
  const active = inFlight > 0;
  const activeText = active ? '使用中 · ' + inFlight : '空闲';
  const activeTitle = active
    ? '当前有 ' + inFlight + ' 个请求正在使用这个账号（含正在进行的对话/辅助请求）'
    : '当前没有在途请求（空闲）';
  const plan = a && a.usage && a.usage.plan ? planLabel(a.usage.plan) : '';
  const resting = !!(a && a.resting);
  const current = !!(a && a.current);
  const usageError = !!(a && (a.usageError || (a.usage && a.usage.error)));
  const ringLabel = label + '，' + (usageError ? '额度读取失败' : (summary.text || '暂无用量'));
  const rowTitle = [label, activeText, resting ? '休息中' : '', usageError ? '额度读取失败' : '', plan, usageError ? '' : summary.text].filter(Boolean).join(' · ');
  return h('div', {
    key: key || label,
    className: 'cuckoo-magpie-accounts-row',
    'data-session-panel-row': '',
    'data-cuckoo-magpie-account': key,
    'data-current': current ? 'true' : undefined,
    'data-active': active ? 'true' : undefined,
    'data-resting': resting ? 'true' : undefined,
    title: rowTitle,
  }, h('span', { 'data-row-part': 'body', className: 'cuckoo-magpie-accounts-body' }, [
    h('span', { key: 'ring', 'data-row-part': 'icon', className: 'cuckoo-magpie-accounts-icon' }, ringEl(percent, tone, ringLabel)),
    h('span', { key: 'content', 'data-row-part': 'content', className: 'cuckoo-magpie-accounts-content' }, [
      h('span', { key: 'name', className: 'cuckoo-magpie-accounts-name', title: label }, label),
      current ? h('span', { key: 'cur', className: 'cuckoo-magpie-accounts-tag cuckoo-magpie-accounts-current', title: '当前使用的账号' }, '当前') : null,
      h('span', { key: 'st', className: 'cuckoo-magpie-accounts-status', 'data-active': active ? 'true' : 'false', title: activeTitle }, [
        h('span', { key: 'dot', className: 'cuckoo-magpie-accounts-dot', 'aria-hidden': 'true' }),
        h('span', { key: 'txt', className: 'cuckoo-magpie-accounts-status-text' }, activeText),
      ]),
      plan ? h('span', { key: 'plan', className: 'cuckoo-magpie-accounts-tag cuckoo-magpie-accounts-plan', title: plan }, plan) : null,
    ]),
  ]));
}

export default function MagpieSessionAccounts(props: any) {
  const sessionId = props && props.sessionId ? String(props.sessionId) : '';
  const [data, setData] = HostReact.useState(null as any);
  // 展开状态按会话保存：切换会话重置为折叠；15s 轮询刷新数据时不动它。
  const [expanded, setExpanded] = HostReact.useState(false);
  const [expandedSession, setExpandedSession] = HostReact.useState(sessionId);

  HostReact.useEffect(() => {
    if (!sessionId) { setData(null); return undefined; }
    let alive = true;
    const load = async () => {
      try {
        const r = await fetch('/cuckoo/magpie/session-account?session=' + encodeURIComponent(sessionId));
        const j = await r.json();
        if (!alive) return;
        if (j && j.found) {
          // 附带请求时的 sessionId：切换会话后旧会话的数据在渲染时被忽略，不会把上一个会话的账号带过来。
          const next = { ...j, _sessionId: sessionId };
          setData((prev: any) => (prev && prev._sessionId === sessionId && sameData(prev, next) ? prev : next));
        } else setData(null);
      } catch (_) { /* 后端未就绪或网络抖动时保留上次数据/安静不显示，下次轮询重试 */ }
    };
    void load();
    const timer = setInterval(load, POLL_MS);
    return () => { alive = false; clearInterval(timer); };
  }, [sessionId]);

  // 会话切换时折叠：在渲染期比较上一次的 sessionId（React 官方「props 变化时调整 state」写法），
  // 比 useEffect 早一步，避免上一个会话的展开状态闪一帧；同一会话的轮询刷新不会触发这里。
  if (expandedSession !== sessionId) {
    setExpandedSession(sessionId);
    if (expanded) setExpanded(false);
  }

  if (!sessionId || !data || !data.found || data._sessionId !== sessionId) return null;
  const ordered = Array.isArray(data.orderedAccounts) ? data.orderedAccounts.filter((a: any) => a && (a.key || a.label)) : [];
  if (!ordered.length) return null;
  const folded = foldSessionAccounts(ordered, SESSION_ACCOUNT_LIMIT);
  const total = folded.total;
  const canFold = total > SESSION_ACCOUNT_LIMIT;
  const shown = expanded && canFold ? ordered : folded.shown;
  const providerName = String(data.providerName || data.provider || '');

  const children: any[] = shown.map((a: any) => accountRow(a));
  if (canFold) {
    children.push(h('div', {
      key: 'fold',
      className: 'cuckoo-magpie-accounts-fold-row',
      'data-session-panel-row': 'fold',
    }, h('button', {
      type: 'button',
      'data-row-part': 'body',
      className: 'cuckoo-magpie-accounts-fold',
      'aria-expanded': expanded,
      'aria-label': (expanded ? '收起' : '展开全部 ' + total + ' 个') + ' Magpie 账号',
      onClick: () => setExpanded((v: boolean) => !v),
    }, [
      h('span', { key: 'icon', 'data-row-part': 'icon', 'aria-hidden': 'true', className: 'cuckoo-magpie-accounts-fold-icon' },
        h('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
          h('path', { d: expanded ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6' }))),
      h('span', { key: 'label', 'data-row-part': 'content', className: 'cuckoo-magpie-accounts-fold-label' }, expanded ? '收起' : '展开全部 ' + total + ' 个'),
    ])));
  }

  return h('div', {
    className: 'cuckoo-magpie-accounts',
    'data-cuckoo-magpie-accounts': '',
    'data-provider': String(data.provider || ''),
    'data-routing': String(data.routing || ''),
    title: providerName ? 'Magpie · ' + providerName : undefined,
  }, children);
}
