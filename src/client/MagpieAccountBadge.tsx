/** 输入框下方状态栏里的 magpie 账号卡片：当前账号 + 额度 + 状态（挂在 conversation.composer.dock 插槽）。 */
import * as HostReact from 'host-react';
// 选主窗口 / 百分比 / 余额兜底的纯逻辑放在 lib/magpie/badge-quota.js：不依赖插件名或窗口名，
// 也能被 node --test 直接覆盖（见 docs/requirements/261229-bpunyo-magpie-install-404.md）。
import { badgeQuotaOf } from '../../lib/magpie/badge-quota.js';

const h = HostReact.createElement;

function fmtTime(ms: number) {
  const d = new Date(Number(ms) || 0);
  if (!Number.isFinite(d.getTime()) || d.getTime() <= 0) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const today = new Date();
  return d.toDateString() === today.toDateString() ? hh + ':' + mm : (d.getMonth() + 1) + '-' + d.getDate() + ' ' + hh + ':' + mm;
}

export default function MagpieAccountBadge(props: any) {
  const sessionId = props && props.sessionId ? String(props.sessionId) : '';
  const [data, setData] = HostReact.useState(null as any);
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

  if (!data) return null;
  const label = (data.account && data.account.label) || (data.account && data.account.key) || '';
  if (!label) return null;
  const resting = !!data.resting;
  const quota = badgeQuotaOf(data.usage);
  const usageError = data.usage && data.usage.error;
  let statusText = '正常';
  if (resting) statusText = '休息中 · ' + fmtTime(data.rest && data.rest.until) + ' 恢复';
  else if (usageError) statusText = '额度读取失败';
  const dot = resting ? '#f59e0b' : usageError ? '#9ca3af' : '#22c55e';
  const tipLines = [
    String(data.providerName || data.provider || '') + ' · ' + label,
    '状态：' + statusText,
    data.usage && data.usage.plan ? '套餐：' + (/^free( plan)?$/i.test(String(data.usage.plan).trim()) ? '免费版' : data.usage.plan) : '',
    quota.tip,
  ].filter(Boolean);
  const text = quota.text && !resting && !usageError ? quota.text : '';
  // 外观对齐输入框下方状态栏自带的胶囊（轮次/步数、token、缓存命中）：13px 次要文字、无底色、圆角 hover 反馈
  return h('span', {
    title: tipLines.join('\n'),
    className: 'cuckoo-account-pill',
    // order:1 让它在宿主自带的上下文占比圆环（order:0）之后，落在状态栏最右侧
    style: { display: 'inline-flex', alignItems: 'center', gap: '6px', height: '23px', padding: '1px 8px', borderRadius: '8px', fontSize: '13px', lineHeight: '21px', whiteSpace: 'nowrap', color: 'var(--dsw-alias-label-secondary)', cursor: 'default', flex: '0 0 auto', order: 1 },
  }, [
    h('span', { key: 'dot', 'aria-hidden': 'true', style: { width: '7px', height: '7px', borderRadius: '50%', background: dot, flex: 'none' } }),
    h('span', { key: 'name', style: { fontWeight: 500, color: 'var(--dsw-alias-label-primary)' } }, label),
    text ? h('span', { key: 'quota' }, text) : null,
    h('span', { key: 'st' }, statusText),
  ]);
}
