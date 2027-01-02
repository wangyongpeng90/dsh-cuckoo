/**
 * Magpie 服务商详情弹窗的纯逻辑（不依赖 React / Astryx，node --test 可直接导入）。
 * 见 docs/requirements/261229-d3t4il-magpie-detail-integrate.md：
 *  - 页签定义与用量折叠偏好的 localStorage 读写（不可用时兜底）；
 *  - 账号状态映射：只依据真实存在的字段（status.rests / usage.error / ua.ok / ua 缺失），
 *    不凭错误文本猜「封禁」，也不假设后端有统一的封禁字段；
 *  - 折叠态账号行前的进度环摘要：优先使用插件返回的汇总窗口，其次使用 pickMainWindow，
 *    不按插件/窗口名写死，不自行累加不同窗口；无读数（used 缺失）与 0% 用量区分；
 *  - 模型筛选 / 只选可用、插件选项文案回退、页签计数。
 */

import { pickMainWindow } from '../../lib/magpie/badge-quota.js';
import { USAGE_WARN_PCT, windowName, zhBalance } from './magpieUsage.ts';

export type DetailTab = 'accounts' | 'models' | 'advanced';

/** 弹窗页签顺序；高级设置只在插件提供 auth.options 时出现。 */
export const DETAIL_TABS: DetailTab[] = ['accounts', 'models', 'advanced'];

/** 偏好键：隐藏用量明细（折叠）。不用 preview 字样，语义与原型一致。 */
export const HIDE_USAGE_KEY = 'cuckoo.magpie.hideUsage';

/**
 * 读取「折叠用量」偏好：默认 true（折叠），只有明确存了 'false' 才展开；
 * file:// 或隐私模式下 localStorage 可能抛错，此时静默回退到默认值。
 */
export function readHideUsage(storage?: Pick<Storage, 'getItem'> | null): boolean {
  try {
    const store = storage !== undefined ? storage : (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!store || typeof store.getItem !== 'function') return true;
    return store.getItem(HIDE_USAGE_KEY) !== 'false';
  } catch (_) {
    return true;
  }
}

/** 写入「折叠用量」偏好；写不进（配额/隐私模式）不影响 UI 状态，返回是否成功。 */
export function writeHideUsage(hide: boolean, storage?: Pick<Storage, 'setItem'> | null): boolean {
  try {
    const store = storage !== undefined ? storage : (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!store || typeof store.setItem !== 'function') return false;
    store.setItem(HIDE_USAGE_KEY, hide ? 'true' : 'false');
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * 账号在详情里的状态。后端没有统一的「封禁」字段：
 *  - banned：只有明确的布尔标记才展示，不能从错误文案推断；
 *  - resting：status.rests[provider][account] 里 until 尚未过期（429/402 后休息）；
 *  - error：该账号用量请求失败（ua.ok === false）或 usage.error 非空；
 *  - pending：首次加载中、还没拿到该账号的用量结果；
 *  - unknown：没有用量数据 / 插件没读取 / 返回空窗口（notRead）；
 *  - ok：拿到用量且无错误。
 * 注意：不按 error 文案推断封禁；插件若把封禁体现在 usage.error 里，只按「数据获取失败」展示原文。
 */
export type AccountState = 'banned' | 'ok' | 'resting' | 'error' | 'pending' | 'unknown';

export interface AccountStateView {
  state: AccountState;
  label: string;
  /** 状态色（用于 StatusDot；必须配可见文字，不能是唯一信号）。 */
  tone: 'success' | 'warning' | 'error' | 'neutral';
  /** 是否已拿到用量结果（error 仍可能带上次读数）。 */
  hasData: boolean;
}

export function accountStateOf(input: {
  banned?: boolean;
  rest?: { until?: number | string; status?: number } | null;
  loading?: boolean;
  /** 账号用量结果：{ ok: true, usage } | { ok: false, error } | null（还没返回）。 */
  ua?: any;
  usage?: any;
  now?: number;
}): AccountStateView {
  const now = typeof input.now === 'number' ? input.now : Date.now();
  const rest = input.rest;
  const resting = !!(rest && Number(rest.until) > now);
  const ua = input.ua || null;
  const usage = input.usage || (ua && ua.ok ? ua.usage : null) || null;
  if (input.banned) return { state: 'banned', label: '封禁', tone: 'error', hasData: !!usage };
  if (resting) return { state: 'resting', label: Number(rest?.status) === 429 ? '限流' : '休息中', tone: 'warning', hasData: !!usage };
  if (ua && ua.ok === false) return { state: 'error', label: '数据获取失败', tone: 'error', hasData: false };
  if (usage && usage.error) return { state: 'error', label: '数据获取失败', tone: 'error', hasData: true };
  if (usage && usage.notRead === true) return { state: 'unknown', label: '未读取用量', tone: 'neutral', hasData: true };
  if (!ua && !usage) {
    if (input.loading) return { state: 'pending', label: '读取中', tone: 'neutral', hasData: false };
    return { state: 'unknown', label: '未读到用量', tone: 'neutral', hasData: false };
  }
  if (usage && usageWindowsOf(usage).length === 0 && !usage.balance && !usage.plan && !usage.until) {
    return { state: 'unknown', label: '暂无用量数据', tone: 'neutral', hasData: true };
  }
  return { state: 'ok', label: '正常', tone: 'success', hasData: !!usage };
}

/**
 * 「上次刷新」的本地时间文案。时间只来自后端快照（lastRefreshAt / at），不用客户端当前时间冒充。
 * 今天只显示时分秒；同年显示月-日 时分秒；跨年显示完整日期。无法解析/为空返回空串（调用方显示「尚未刷新」）。
 * 见 docs/requirements/261229-n5g5q2-magpie-manual-usage-refresh.md。
 */
export function formatLastRefresh(iso: string | number | null | undefined, now: number = Date.now()): string {
  if (iso == null || iso === '') return '';
  const ms = typeof iso === 'number' ? iso : Date.parse(String(iso));
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const n = new Date(now);
  const pad = (v: number) => String(v).padStart(2, '0');
  const time = pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  if (d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()) return time;
  if (d.getFullYear() === n.getFullYear()) return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + time;
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + time;
}

/** 「上次刷新」完整本地时间（悬停 title 用）。 */
export function formatLastRefreshFull(iso: string | number | null | undefined): string {
  if (iso == null || iso === '') return '';
  const ms = typeof iso === 'number' ? iso : Date.parse(String(iso));
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const pad = (v: number) => String(v).padStart(2, '0');
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

export interface UsageRingSummary {
  /** 主窗口已用比例（0–100）；null 表示无读数/无法换算比例，不是 0%。 */
  percent: number | null;
  /** 环形进度（0–100，已夹紧）；无读数时 0。 */
  progress: number;
  /** 摘要文案：如「已用 43%」「已用完」「已用 0%」；无比例时回退到主窗口金额或「暂无用量」。 */
  text: string;
  /** 主窗口（可核对的汇总窗口或通用主窗口）；没有窗口时为 null。 */
  main: any | null;
  mainName: string;
  /** 主窗口数值文案（display 或 amount/limit / 余额回退）。 */
  mainAmount: string;
  /** 是否达到告警阈值（≥90% 或已用完）。 */
  high: boolean;
}

/** 单个窗口的已用比例（0–100）；used 缺失/非法且无法由 amount/limit 换算时返回 null（无读数 ≠ 0%）。 */
export function windowPercent(w: any): number | null {
  if (!w || typeof w !== 'object') return null;
  const clamp = (n: number) => Math.min(100, Math.max(0, n));
  const rawUsed = w.used;
  if (rawUsed !== null && rawUsed !== undefined && rawUsed !== '') {
    const used = Number(rawUsed);
    if (Number.isFinite(used)) return clamp(used);
  }
  const limit = Number(w.limit);
  const rawAmount = w.amount;
  if (Number.isFinite(limit) && limit > 0 && rawAmount !== null && rawAmount !== undefined && rawAmount !== '') {
    const amount = Number(rawAmount);
    if (Number.isFinite(amount)) return clamp((amount / limit) * 100);
  }
  return null;
}

/** 把 usage.windows 的原始顺序做一份安全数组（供详情明细与环摘要复用）。 */
export function usageWindowsOf(usage: any): any[] {
  return (usage && Array.isArray(usage.windows) ? usage.windows : []).filter((w: any) => w && typeof w === 'object');
}

/** 主窗口的数值文案：优先 display；有 limit 时 amount/limit；余额型窗口回退 balanceText / balance。 */
export function mainWindowAmountText(main: any): string {
  if (!main || typeof main !== 'object') return '';
  const display = String(main.display || '').trim();
  if (display) return zhBalance(display).replace(/\s*\/\s*/g, '/');
  const limit = Number(main.limit) || 0;
  const unit = main.unit ? ' ' + main.unit : '';
  if (limit > 0) {
    // used 是百分比，不能填在已用数量的位置。归一化会把缺失的 amount 写成 0。
    const amount = main.amount;
    if (amount != null && amount !== '' && !(Number(amount) === 0 && Number(main.used) > 0)) {
      return zhBalance(String(amount) + ' / ' + String(limit) + unit);
    }
  }
  const balanceText = String(main.balanceText || '').trim();
  if (balanceText) return zhBalance(balanceText);
  if (main.balance != null) return zhBalance(String(main.balance) + unit);
  return '';
}

// 见 261229-co9vms。插件没有统一的汇总标记。只用同单位分项的上限校验已有汇总窗口，
// 不合成新的额度或比例，也不把窗口名当作协议。匹配不唯一时仍按通用主窗口规则选择。
export function reportedSummary(wins: any[]) {
  const candidates = wins.filter((w) => {
    if (!(w.limit > 0) || windowPercent(w) == null) return false;
    const parts = wins.filter((p) => p !== w && (p.unit || '') === (w.unit || '')
      && p.limit > 0 && p.limit < w.limit && p.aside !== true && p.credits !== true);
    if (parts.length < 2) return false;
    const matches = (key: string) => Math.abs(parts.reduce((sum, p) => sum + Number(p[key]), 0) - Number(w[key])) < 0.000001;
    return matches('limit') && (w.aside === true || w.credits === true || matches('amount'));
  });
  return candidates.length === 1 ? candidates[0] : null;
}

// 接近阈值时不能因四舍五入把仍有余额的窗口标为已用完。
export function quotaPercentLabel(p: number) {
  if (p > 0 && p < 1) return '<1%';
  return (p >= 100 ? 100 : Math.min(99, Math.round(p))) + '%';
}

function percentDescription(percent: number | null) {
  return percent == null ? '' : percent >= 100 ? '已用完' : '已用 ' + quotaPercentLabel(percent);
}

export function usageRingSummary(usage: any): UsageRingSummary {
  const empty: UsageRingSummary = { percent: null, progress: 0, text: '暂无用量', main: null, mainName: '', mainAmount: '', high: false };
  if (!usage || typeof usage !== 'object') return empty;
  const wins = usageWindowsOf(usage);
  if (!wins.length) {
    // 纯余额/订阅型插件没有 windows：不编造比例，只展示余额文字。
    const balance = zhBalance(String(usage.balance || '').trim());
    if (balance) return { ...empty, text: balance, mainAmount: balance };
    return empty;
  }
  let main: any = reportedSummary(wins) || pickMainWindow(usage) || wins[0];
  let percent = windowPercent(main);
  if (percent == null) {
    let best: any = null;
    let bestPct = -1;
    for (const w of wins) {
      const p = windowPercent(w);
      if (p != null && p > bestPct) { best = w; bestPct = p; }
    }
    if (best) { main = best; percent = bestPct; }
  }
  const mainAmount = mainWindowAmountText(main);
  const text = percentDescription(percent) || mainAmount || '暂无用量';
  const high = percent != null && percent >= USAGE_WARN_PCT;
  return {
    percent,
    progress: percent == null ? 0 : Math.min(100, Math.max(0, percent)),
    text,
    main,
    mainName: windowName(String(main.name || '')) || '用量窗口',
    mainAmount,
    high,
  };
}

/** 悬停/聚焦明细里的窗口行：名称 + 用量/百分比/重置时间（无 display 时余额型窗口回退 balanceText/balance）。 */
export interface TipWindowRowView {
  key: string;
  name: string;
  detail: string;
  high: boolean;
  percent: number | null;
  amount: string;
  limit: string;
  reset: string;
  resetAt: number | null;
  remaining: string;
  source: any;
}

/** 大数只缩写展示值，悬停时完整保留插件的 display 和原始读数。 */
function compactNumber(v: number) {
  if (v > 0 && v < 0.01) return '<0.01';
  const scale = v >= 1e9 ? 1e9 : v >= 1e6 ? 1e6 : v >= 1e5 ? 1e3 : 1;
  const unit = scale === 1e9 ? 'B' : scale === 1e6 ? 'M' : scale === 1e3 ? 'K' : '';
  return String(Number((v / scale).toFixed(2))) + unit;
}

// 见 261229-2hr6wy。窗口的绝对重置时间优先。相对秒数以用量快照为基准，
// 不能随点击、排序或切页不断往后推。已过期的绝对时间也不能复用旧倒计时续期。
function windowResetAt(w: any, snapshotAt: number): number | null {
  if (w.resetsAt) {
    const at = new Date(w.resetsAt).getTime();
    if (Number.isFinite(at)) return at;
  }
  const seconds = Number(w.resetSecs);
  const at = snapshotAt + seconds * 1000;
  return seconds > 0 && Number.isFinite(new Date(at).getTime()) ? at : null;
}

// 见 261229-c72akp。账号列表和展开明细使用同一份短倒计时。分钟向上取整，
// 避免重置前出现 0 分钟。超过一天按最接近的整天展示，准确时间见悬停明细。
function resetCountdown(ms: number) {
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 60) return minutes + ' 分钟';
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours + ' 小时';
  return Math.round(minutes / 1440) + ' 天';
}

/** 不改窗口本来的顺序。行内合并相同的短文案，提示按实际重置日期分组。 */
export function usageResetSchedule(rows: TipWindowRowView[], now = Date.now()) {
  const byTime = new Map<number, Set<string>>();
  for (const { name, resetAt } of rows) {
    if (resetAt == null || resetAt <= now) continue;
    const names = byTime.get(resetAt) ?? new Set<string>();
    names.add(name);
    byTime.set(resetAt, names);
  }
  if (!byTime.size) return null;
  const pad = (n: number) => String(n).padStart(2, '0');
  const groups = [...byTime.entries()].sort(([a], [b]) => a - b).map(([at, names]) => {
    const date = new Date(at);
    const stamp = [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-')
      + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
    return { at, stamp, names: [...names].join('、'), duration: resetCountdown(at - now) };
  });
  const labels = [...new Set(groups.map((g) => g.duration))];
  // 三组以内全部展示，更多时保留前两组，并明确剩余数量，避免挤掉账号操作。
  const label = labels.length <= 3 ? labels.join(' / ') : labels.slice(0, 2).join(' / ') + ' +' + (labels.length - 2);
  return { at: groups[0].at, label, groups };
}

// 收起气泡与展开读数共用同一份数据，避免无比例的余额型窗口被读成 0%。
export function tipWindowRows(usage: any, now: number = Date.now(), snapshotAt = now): TipWindowRowView[] {
  return usageWindowsOf(usage).map((w, i) => {
    const name = windowName(w.name) || '用量窗口';
    const percent = windowPercent(w);
    const text = mainWindowAmountText(w);
    const resetAt = windowResetAt(w, snapshotAt);
    const reset = resetAt != null && resetAt > now ? resetCountdown(resetAt - now) + '后重置' : '';
    const detail = [text.replace(/\s*\/\s*/g, '/'), percentDescription(percent), reset].filter(Boolean).join(' · ') || '—';
    const hasPair = Number(w.limit) > 0 && w.amount != null && w.amount !== '' && Number.isFinite(Number(w.amount))
      && !(Number(w.amount) === 0 && Number(w.used) > 0);
    const unit = zhBalance(w.unit ? ' ' + w.unit : '');
    const remaining = hasPair ? '剩余 ' + compactNumber(Math.max(0, w.limit - w.amount)) + unit : '';
    // display 可能包含估算符号、货币单位和非数字说明，不随意删改。
    const pair = text.match(/^([^/]*\d[^/]*)\/([^/]*\d[^/]*)$/);
    const numeric = !w.display && hasPair;
    const amount = numeric ? compactNumber(Number(w.amount)) : pair ? pair[1].trim() : text;
    const limit = numeric ? compactNumber(Number(w.limit)) + unit : pair ? pair[2].trim() : '';
    return {
      key: name + '#' + i, name, detail, percent, amount, limit, reset, resetAt, remaining,
      high: percent != null && percent >= USAGE_WARN_PCT, source: w,
    };
  });
}

/**
 * 账号「使用中」视图（见 docs/requirements/261229-uo5425-magpie-account-active-count.md）。
 * 主信号是 status.inFlight（按「provider|account」的实时在途请求数，含对话与辅助请求）；
 * recentSessions 只作为参考（最近窗口内由该账号回答过的会话数），不参与是否「使用中」的判定。
 * 纯函数：不读全局时间、不依赖 React，便于 node --test 直接验证。
 */
export interface AccountActiveView {
  /** 当前在途请求数（>= 0 的整数）。 */
  count: number;
  /** 最近窗口内由该账号回答过的会话数（参考，>= 0 的整数）。 */
  recent: number;
  /** 是否有在途请求。 */
  active: boolean;
  /** 账号行可见文案：使用中 · N / 空闲。 */
  label: string;
  /** 悬停说明：写清「使用中」= 在途请求数（含辅助请求）以及最近活跃会话的参考窗口。 */
  title: string;
}

/** 把任意读到的在途数归一成非负整数；缺失/非法按 0（空闲）处理，不把未知当繁忙。 */
export function normalizeActiveCount(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.floor(n);
}

/** 读某账号的在途请求数：inFlight 的键是「provider|account」（与 service.inFlightKey 一致）。 */
export function accountInFlightCount(inFlight: any, providerId: string, accountKey: string): number {
  if (!inFlight || typeof inFlight !== 'object') return 0;
  return normalizeActiveCount(inFlight[String(providerId || '') + '|' + String(accountKey || '')]);
}

/** 读某账号的最近活跃会话数（参考）：recentSessions 是 provider → account → 会话数。 */
export function accountRecentSessions(recentSessions: any, providerId: string, accountKey: string): number {
  if (!recentSessions || typeof recentSessions !== 'object') return 0;
  const byProvider = recentSessions[String(providerId || '')];
  if (!byProvider || typeof byProvider !== 'object') return 0;
  return normalizeActiveCount(byProvider[String(accountKey || '')]);
}

/** 最近活跃会话窗口的分钟文案：默认 5 分钟，窗口非法时回退 5。 */
function recentWindowText(windowMs: unknown): string {
  const ms = Number(windowMs);
  const minutes = Number.isFinite(ms) && ms > 0 ? Math.max(1, Math.round(ms / 60000)) : 5;
  return '最近 ' + minutes + ' 分钟';
}

/**
 * 组合账号行的「使用中 / 空闲」文案与悬停说明。
 * - active 只看 count > 0；recent 只写进悬停说明，不改变可见文案（避免把「刚才用过、现在空闲」误报成使用中）。
 * - 悬停说明区分「当前在途请求」与「最近回答过的会话」，不声称是 DSH 会话数。
 */
export function accountActiveView(input: {
  inFlight?: any;
  recentSessions?: any;
  providerId: string;
  accountKey: string;
  windowMs?: number;
}): AccountActiveView {
  const count = accountInFlightCount(input.inFlight, input.providerId, input.accountKey);
  const recent = accountRecentSessions(input.recentSessions, input.providerId, input.accountKey);
  const active = count > 0;
  const label = active ? '使用中 · ' + count : '空闲';
  const recentNote = recent > 0
    ? '；' + recentWindowText(input.windowMs) + '有 ' + recent + ' 个对话由它回答（仅供参考，不代表当前在途）'
    : '';
  const title = active
    ? '当前有 ' + count + ' 个请求正在使用这个账号（含正在进行的对话/辅助请求）' + recentNote + '。空闲表示当前没有在途请求。'
    : '当前没有在途请求（空闲）' + recentNote + '。';
  return { count, recent, active, label, title };
}

/** 账号行头部的状态文案（含休息补充），避免在 TSX 里堆条件。 */
export function accountStatusLine(state: AccountStateView, extras?: { restText?: string }): string {
  const parts: string[] = [state.label];
  if (state.state === 'resting' && extras && extras.restText) parts.push(extras.restText);
  return parts.join(' · ');
}

/** 进度环的读屏/悬停名称：账号、状态、主窗口与已用比例（无读数时明确说暂无用量，不读成 0%）。 */
export function ringAriaLabel(name: string, state: AccountStateView, summary: UsageRingSummary): string {
  const parts: string[] = [String(name || ''), state.label];
  if (summary.percent == null) parts.push(summary.mainName ? summary.mainName + ' ' + summary.text : summary.text);
  else parts.push((summary.mainName ? summary.mainName + ' ' : '') + summary.text + (summary.mainAmount ? '（' + summary.mainAmount + '）' : ''));
  return parts.join('，');
}

export interface ModelFilterResult {
  shown: any[];
  selectedCount: number;
  total: number;
  /** 已启用但测试失败的模型 id（只选可用用）。 */
  failedSelected: string[];
  failedAny: string[];
  testingAny: boolean;
}

/** 模型筛选与测试统计：查询词匹配 name/id（大小写不敏感），不依赖具体 maker/插件。 */
export function filterModels(catalog: any[], query: string, selected: string[] | Set<string>, tests: Record<string, any>): ModelFilterResult {
  const list = Array.isArray(catalog) ? catalog.filter((m: any) => m && typeof m === 'object') : [];
  const q = String(query || '').trim().toLowerCase();
  const shown = !q ? list : list.filter((m: any) => String(m.name || '').toLowerCase().includes(q) || String(m.id || '').toLowerCase().includes(q));
  const selectedSet = selected instanceof Set ? selected : new Set(Array.isArray(selected) ? selected : []);
  const selectedCount = list.filter((m: any) => selectedSet.has(m.id)).length;
  const failedSelected = list.filter((m: any) => selectedSet.has(m.id) && tests && tests[m.id] && tests[m.id].state === 'error').map((m: any) => m.id);
  const failedAny = list.filter((m: any) => tests && tests[m.id] && tests[m.id].state === 'error').map((m: any) => m.id);
  const testingAny = list.some((m: any) => tests && tests[m.id] && tests[m.id].state === 'testing');
  return { shown, selectedCount, total: list.length, failedSelected, failedAny, testingAny };
}

/** 只选可用：从当前选择里去掉测试失败的模型，返回新的 id 列表（保持原顺序）。 */
export function selectOnlyUsable(selected: string[] | Set<string>, failedIds: string[]): string[] {
  const failed = new Set(Array.isArray(failedIds) ? failedIds : []);
  return Array.from(selected instanceof Set ? selected : Array.isArray(selected) ? selected : []).filter((id) => !failed.has(id));
}

/** 高级设置页的插件选项：labels.zh / labels['zh-CN'] 优先，回退 label / key；值优先已保存的 optionValues，否则默认值。 */
export function optionView(prov: any, o: any): { key: string; label: string; description: string; value: boolean } {
  const labels = o && o.labels && typeof o.labels === 'object' ? o.labels : {};
  const descriptions = o && o.descriptions && typeof o.descriptions === 'object' ? o.descriptions : {};
  const values = prov && prov.optionValues && typeof prov.optionValues === 'object' ? prov.optionValues : {};
  const key = String((o && o.key) || '');
  const label = String(labels.zh || labels['zh-CN'] || (o && o.label) || key || '');
  const description = String(descriptions.zh || descriptions['zh-CN'] || (o && o.description) || '');
  const value = typeof values[key] === 'boolean' ? values[key] : !!(o && o.default === true);
  return { key, label, description, value };
}

/** 页签计数：账号数、已启用/可选模型数；高级设置只有有选项时才返回。 */
export function detailTabSummary(prov: any, catalog: any[], selected: string[] | Set<string>): { accounts: number; modelsEnabled: number; modelsTotal: number; hasAdvanced: boolean } {
  const accounts = Array.isArray(prov && prov.accounts) ? prov.accounts.length : 0;
  const selectedSet = selected instanceof Set ? selected : new Set(Array.isArray(selected) ? selected : []);
  const list = Array.isArray(catalog) ? catalog : [];
  const modelsEnabled = list.filter((m: any) => selectedSet.has(m && m.id)).length;
  const hasAdvanced = Array.isArray(prov && prov.options) && prov.options.length > 0;
  return { accounts, modelsEnabled, modelsTotal: list.length, hasAdvanced };
}
