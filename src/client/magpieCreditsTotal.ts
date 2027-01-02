/**
 * Magpie 服务商详情「账号」页签顶部的「所有账号总积分」纯逻辑（不依赖 React / Astryx，node 可直接导入）。
 * 见 docs/requirements/270102-50n7a5-magpie-credits-total.md：
 *  - 单账号读数：计数型汇总窗口 → 分项积分类窗口 → 余额型（窗口 balance / 顶层 usage.balance 字符串）→ none；
 *  - 汇总：按归一化单位分组，只汇总账号数最多的主单位（并列取 remaining 更大、再取先出现），其余计入 excluded；
 *  - 缺数据 / 读取失败 / usage.error 计入 missing，不当作 0；休息或封禁账号只要有用量读数照常计入（积分仍在）；
 *  - 通用性：不按插件名 / provider id / 模型 id / 窗口名写死；窗口名只用于通用措辞集合（credit|积分|point、token）判断，
 *    未知名称回退到余额或 none。
 */

import { reportedSummary, usageWindowsOf } from './magpieDetail.ts';

export type CreditsKind = 'counted' | 'balance' | 'none';

export interface CreditsAccountInput {
  key: string;
  label?: string;
}

/** pd.data.accounts 按 u.account 建的映射项；ok === false / usage 缺失 / usage.error 非空都按无数据。 */
export interface CreditsUsageEntry {
  ok?: boolean;
  usage?: any;
  error?: string;
}

export interface AccountCreditsReading {
  kind: CreditsKind;
  remaining: number | null;
  total: number | null;
  used: number | null;
  /** 归一化后的单位（见 normalizeUnit）。 */
  unit: string;
  /** 读数来源：汇总/分项窗口名（分项用逗号连接）、余额窗口名或 'balance'。 */
  source: string;
}

export interface CreditsAccountView extends AccountCreditsReading {
  key: string;
  label: string;
}

export interface CreditsTotalView {
  /** 主单位组里至少 1 个账号有读数。 */
  ok: boolean;
  unit: string;
  /** 计数型 remaining 之和 + 余额型 remaining 之和。 */
  remaining: number;
  /** 计数型 total 之和；纯余额账号不计入分母。 */
  total: number;
  /** 计数型 used 之和。 */
  used: number;
  /** 余额型 remaining 之和。 */
  balanceRemaining: number;
  /** total > 0 时为 clamp(used / total * 100, 0, 100)，否则 null。 */
  percent: number | null;
  counted: number;
  balanceOnly: number;
  missing: number;
  excluded: number;
  missingLabels: string[];
  excludedLabels: string[];
  /** 按传入顺序排列的全部账号读数（含无数据账号），供悬停明细。 */
  accounts: CreditsAccountView[];
}

export interface CreditsTotalText {
  title: string;
  remainingText: string;
  detailText: string;
  percentText: string;
  /** ok === false 时的说明；组件按 loading 决定显示加载文案还是它。 */
  emptyText: string;
  /** 汇总区域读屏名称：含标题、剩余/总共数值与说明。 */
  ariaLabel: string;
}

export const CREDITS_TITLE = '所有账号总积分';
export const CREDITS_UNIT = '积分';
export const CREDITS_EMPTY_TEXT = '暂无用量数据，点「刷新用量」读取各账号积分';
export const CREDITS_LOADING_TEXT = '正在读取用量…';
/** 进度条的读屏名称；单独导出便于组件与测试共用同一份文案（运行时拼接无法在产物里整串匹配）。 */
export const CREDITS_PROGRESS_LABEL = CREDITS_TITLE + '已用';

/** 通用措辞集合：积分/点数/credits/points 的常见写法；未知名称不命中，由余额或 none 兜底。 */
const CREDIT_WORD_RE = /credit|积分|point/i;
/** 单位列的通用措辞集合：在名称集合之外补上「点」；注意不能拿归一化后的默认值「积分」判断（空单位不是积分类证据）。 */
const CREDIT_UNIT_RE = /credit|积分|point|点/i;
/** 通用措辞集合：token 窗口不参与积分汇总（按 token 估算的窗口不是积分余额）。 */
const TOKEN_WORD_RE = /token/i;

function finiteOf(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const s = value.trim();
    if (!s) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** 最多保留 2 位小数，避免浮点累加出现 294.04000000000002 这类尾巴。 */
function round2(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/** 单位归一化：空 / credit(s) / 积分 / point(s) / 点 → 积分；$ / usd / dollar(s) → $；¥ / rmb / cny / 元 → ¥；其余原样 trim。 */
export function normalizeUnit(unit: unknown): string {
  const raw = String(unit == null ? '' : unit).trim();
  if (!raw) return CREDITS_UNIT;
  const lower = raw.toLowerCase();
  if (/^(credits?|points?|积分|点)$/.test(lower)) return CREDITS_UNIT;
  if (/^(\$|usd|dollars?)$/.test(lower)) return '$';
  if (/^(¥|￥|rmb|cny|元)$/.test(lower)) return '¥';
  return raw;
}

/** 金额/积分格式化：最多 2 位小数、去掉末尾 0、整数不带小数点、千分位逗号。 */
export function formatCredits(n: unknown): string {
  const v = finiteOf(n);
  if (v == null) return '0';
  const fixed = Math.abs(v).toFixed(2);
  const dot = fixed.indexOf('.');
  const int = fixed.slice(0, dot).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = fixed.slice(dot + 1).replace(/0+$/, '');
  const neg = v < 0 && Number(fixed) !== 0;
  return (neg ? '-' : '') + int + (frac ? '.' + frac : '');
}

/** 百分比文案：null → ''；>=100 → '100%'；>=10 → 四舍五入整数；>=1 → 1 位小数；>0 → '<1%'；0 → '0%'。 */
export function creditsPercentText(percent: number | null | undefined): string {
  if (percent == null) return '';
  const p = Number(percent);
  if (!Number.isFinite(p)) return '';
  if (p <= 0) return '0%';
  if (p >= 100) return '100%';
  if (p >= 10) return Math.round(p) + '%';
  if (p >= 1) return p.toFixed(1) + '%';
  return '<1%';
}

/** 进度条语义色：>=100 已用完 error、>=90 warning、其余 accent。 */
export function creditsProgressVariant(percent: number | null | undefined): 'accent' | 'warning' | 'error' {
  const p = percent == null ? NaN : Number(percent);
  if (Number.isFinite(p)) {
    if (p >= 100) return 'error';
    if (p >= 90) return 'warning';
  }
  return 'accent';
}

function windowNameOf(w: any): string {
  return String((w && w.name) || '').trim();
}

function sameNormalizedUnit(a: any, b: any): boolean {
  return normalizeUnit(a && a.unit) === normalizeUnit(b && b.unit);
}

/**
 * 汇总窗口候选（通用规则，不依赖窗口名）：
 *  - 对每个 limit>0 的窗口 w（aside 与否都算候选），找同单位（normalizeUnit 相同）、limit>0、limit<w.limit 的其他窗口作为 parts；
 *  - parts 至少 2 个，且 sum(parts.limit) 与 w.limit 相对误差 <= 0.5%（或绝对误差 < 1e-6）；
 *  - 按 limit 升序识别，已识别为汇总的窗口不再作为更外层汇总的分项，避免「Total + 分项」或嵌套汇总被重复累加。
 * 为什么不用 magpieDetail 的 reportedSummary 作为唯一判定：它把 aside/credits 分项排除在 parts 之外，
 * 常见形状 Total credits(limit 375) = Credits(100, aside) + Extra credits(275, aside) 会返回 null，
 * 退到分项求和就会把 Total + Credits + Extra 累加成 750。reportedSummary 仍先调用并纳入候选（覆盖它的严格口径）。
 */
function summaryCandidates(wins: any[]): Array<{ w: any; index: number; limit: number }> {
  const ordered = wins
    .map((w, index) => ({ w, index, limit: finiteOf(w && w.limit) }))
    .filter((x): x is { w: any; index: number; limit: number } => x.limit != null && x.limit > 0)
    .sort((a, b) => a.limit - b.limit || a.index - b.index);
  const summaries = new Set<any>();
  const candidates: Array<{ w: any; index: number; limit: number }> = [];
  for (const cur of ordered) {
    const parts = ordered.filter((p) => p.w !== cur.w && !summaries.has(p.w) && p.limit < cur.limit && sameNormalizedUnit(p.w, cur.w));
    if (parts.length < 2) continue;
    const sum = parts.reduce((total, p) => total + p.limit, 0);
    const diff = Math.abs(sum - cur.limit);
    if (diff < 1e-6 || diff / cur.limit <= 0.005) {
      summaries.add(cur.w);
      candidates.push(cur);
    }
  }
  return candidates;
}

function findSummaryWindow(wins: any[]): any | null {
  const reported = reportedSummary(wins);
  const candidates = summaryCandidates(wins);
  if (reported && !candidates.some((c) => c.w === reported)) {
    candidates.push({ w: reported, index: wins.indexOf(reported), limit: Number(reported.limit) });
  }
  if (!candidates.length) return null;
  // 多个候选：优先非 aside（主额度），再优先 limit 最大，再取先出现。
  candidates.sort((a, b) => {
    const asideDiff = (a.w.aside === true ? 1 : 0) - (b.w.aside === true ? 1 : 0);
    if (asideDiff !== 0) return asideDiff;
    if (b.limit !== a.limit) return b.limit - a.limit;
    return a.index - b.index;
  });
  return candidates[0].w;
}

/** 计数型窗口读数：total=limit，used=amount；amount 缺失或 amount===0 且 used(百分比)>0 时按 limit*used/100 估算。 */
function countedReadingOf(w: any): AccountCreditsReading | null {
  const limit = finiteOf(w && w.limit);
  if (limit == null || limit <= 0) return null;
  const rawAmount = finiteOf(w.amount);
  const rawUsed = finiteOf(w.used);
  let used = rawAmount != null ? Math.max(0, rawAmount) : 0;
  if (used === 0 && rawUsed != null && rawUsed > 0) used = limit * rawUsed / 100;
  used = round2(used);
  const total = round2(limit);
  return {
    kind: 'counted',
    remaining: round2(Math.max(0, total - used)),
    total,
    used,
    unit: normalizeUnit(w.unit),
    source: windowNameOf(w),
  };
}

function isTokenWindow(w: any): boolean {
  return TOKEN_WORD_RE.test(String((w && w.name) || '')) || TOKEN_WORD_RE.test(String((w && w.unit) || ''));
}

/** 积分类窗口：credits===true，或 unit / name 命中通用措辞集合（含单位「点」）；未知名称不命中。 */
function isCreditWindow(w: any): boolean {
  if (w && w.credits === true) return true;
  const unit = String((w && w.unit) || '');
  const name = String((w && w.name) || '');
  return CREDIT_UNIT_RE.test(unit) || CREDIT_WORD_RE.test(name);
}

/** 分项积分类计数窗口求和：排除 token 窗口；aside 不排除。 */
function itemizedReadingOf(wins: any[]): AccountCreditsReading | null {
  const picks = wins.filter((w) => {
    const limit = finiteOf(w && w.limit);
    return limit != null && limit > 0 && !isTokenWindow(w) && isCreditWindow(w);
  });
  if (!picks.length) return null;
  let total = 0;
  let used = 0;
  for (const w of picks) {
    const r = countedReadingOf(w);
    if (!r) continue;
    total += r.total == null ? 0 : r.total;
    used += r.used == null ? 0 : r.used;
  }
  total = round2(total);
  used = round2(used);
  return {
    kind: 'counted',
    remaining: round2(Math.max(0, total - used)),
    total,
    used,
    unit: normalizeUnit(picks[0].unit),
    source: picks.map(windowNameOf).join(','),
  };
}

/** 顶层 usage.balance 字符串的单位推断：只认通用措辞，未知默认积分。 */
function unitFromText(text: string): string {
  const t = String(text || '').toLowerCase();
  if (/\$|usd|dollar/.test(t)) return '$';
  if (/¥|￥|rmb|cny|元/.test(t)) return '¥';
  return CREDITS_UNIT;
}

/** 余额型兜底：窗口 balance（limit<=0 的钱包窗口优先）→ 顶层 usage.balance 字符串解析数字。 */
function balanceReadingOf(usage: any, wins: any[]): AccountCreditsReading | null {
  const withBalance = wins.filter((w) => finiteOf(w && w.balance) != null);
  if (withBalance.length) {
    const wallet = withBalance.find((w) => {
      const limit = finiteOf(w && w.limit);
      return limit == null || limit <= 0;
    });
    const w = wallet || withBalance[0];
    const balance = Math.max(0, finiteOf(w.balance) as number);
    return {
      kind: 'balance',
      remaining: round2(balance),
      total: null,
      used: null,
      unit: normalizeUnit(w.unit),
      source: windowNameOf(w) || 'balance',
    };
  }
  const top = usage && usage.balance;
  let remaining: number | null = null;
  let unit = CREDITS_UNIT;
  if (typeof top === 'number' && Number.isFinite(top)) {
    remaining = Math.max(0, top);
  } else if (typeof top === 'string') {
    const text = top.trim();
    const m = text.match(/-?\d[\d,]*(?:\.\d+)?/);
    if (m) {
      const n = Number(m[0].replace(/,/g, ''));
      if (Number.isFinite(n)) remaining = Math.max(0, n);
    }
    if (remaining != null) unit = unitFromText(text);
  }
  if (remaining == null) return null;
  return { kind: 'balance', remaining: round2(remaining), total: null, used: null, unit, source: 'balance' };
}

/**
 * 单个账号的积分读数（输入是 lib/magpie/usage.js normalizeUsage 的输出，也容忍原始 usage 形状）：
 *  1. 计数型汇总窗口（findSummaryWindow）→ 只用这一个窗口，不重复累加其分项；
 *  2. 分项积分类计数窗口求和（排除 token 窗口）；
 *  3. 余额型（窗口 balance 优先，回退顶层 usage.balance 字符串）；
 *  4. 无可用读数 → kind: 'none'，remaining: null。
 * usage.error 非空 / usage 缺失 / 非对象都视为无读数。
 */
export function accountCreditsOf(usage: any): AccountCreditsReading {
  const none: AccountCreditsReading = { kind: 'none', remaining: null, total: null, used: null, unit: CREDITS_UNIT, source: '' };
  if (!usage || typeof usage !== 'object') return none;
  if (String(usage.error == null ? '' : usage.error).trim() !== '') return none;
  const wins = usageWindowsOf(usage);
  const summary = findSummaryWindow(wins);
  if (summary) {
    const r = countedReadingOf(summary);
    if (r) return r;
  }
  const itemized = itemizedReadingOf(wins);
  if (itemized) return itemized;
  const balance = balanceReadingOf(usage, wins);
  if (balance) return balance;
  return none;
}

/**
 * 汇总多个账号的积分读数（纯函数，不修改入参）：
 *  - 没有对应 ua / ua.ok === false / ua.usage 缺失 / usage.error 非空 / 读数 none → 计入 missing（不当作 0）；
 *  - 按归一化单位分组，取账号数最多的主单位（并列取 remaining 更大、再并列取先出现），其余单位记入 excluded；
 *  - remaining = 计数型 remaining 之和 + 余额型 remaining 之和；total / used 只累加计数型；percent = clamp(used/total*100, 0, 100)。
 */
export function creditsTotalOf(accounts: any, usageByAccount: any): CreditsTotalView {
  const list: any[] = Array.isArray(accounts) ? accounts.filter((a) => a && typeof a === 'object') : [];
  const map = usageByAccount && typeof usageByAccount === 'object' ? usageByAccount : {};
  const views: CreditsAccountView[] = [];
  const missingLabels: string[] = [];
  let missing = 0;
  for (const a of list) {
    const key = String(a.key == null ? '' : a.key);
    const label = String(a.label || a.key || '');
    const ua = Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null;
    let reading: AccountCreditsReading = { kind: 'none', remaining: null, total: null, used: null, unit: CREDITS_UNIT, source: '' };
    const usage = ua && typeof ua === 'object' ? ua.usage : null;
    const usageError = usage && typeof usage === 'object' ? String(usage.error == null ? '' : usage.error).trim() : '';
    const usable = !!ua && typeof ua === 'object' && ua.ok !== false && !!usage && typeof usage === 'object' && usageError === '';
    if (usable) reading = accountCreditsOf(usage);
    if (reading.kind === 'none') {
      missing += 1;
      missingLabels.push(label || key);
    }
    views.push({ key, label, ...reading });
  }
  interface UnitGroup { unit: string; count: number; remaining: number; total: number; used: number; balanceRemaining: number; counted: number; balanceOnly: number }
  const groups = new Map<string, UnitGroup>();
  for (const v of views) {
    if (v.kind === 'none') continue;
    const unit = normalizeUnit(v.unit);
    let g = groups.get(unit);
    if (!g) {
      g = { unit, count: 0, remaining: 0, total: 0, used: 0, balanceRemaining: 0, counted: 0, balanceOnly: 0 };
      groups.set(unit, g);
    }
    const rem = v.remaining == null ? 0 : v.remaining;
    g.count += 1;
    g.remaining += rem;
    if (v.kind === 'counted') {
      g.counted += 1;
      g.total += v.total == null ? 0 : v.total;
      g.used += v.used == null ? 0 : v.used;
    } else {
      g.balanceOnly += 1;
      g.balanceRemaining += rem;
    }
  }
  let primary: UnitGroup | null = null;
  for (const g of groups.values()) {
    g.remaining = round2(g.remaining);
    g.total = round2(g.total);
    g.used = round2(g.used);
    g.balanceRemaining = round2(g.balanceRemaining);
    if (!primary || g.count > primary.count || (g.count === primary.count && g.remaining > primary.remaining)) primary = g;
  }
  if (!primary) {
    return {
      ok: false, unit: CREDITS_UNIT, remaining: 0, total: 0, used: 0, balanceRemaining: 0, percent: null,
      counted: 0, balanceOnly: 0, missing, excluded: 0, missingLabels, excludedLabels: [], accounts: views,
    };
  }
  const primaryUnit = primary.unit;
  const excludedLabels: string[] = [];
  for (const v of views) {
    if (v.kind === 'none') continue;
    if (normalizeUnit(v.unit) !== primaryUnit) excludedLabels.push(v.label || v.key);
  }
  const total = round2(primary.total);
  const used = round2(primary.used);
  const percent = total > 0 ? Math.min(100, Math.max(0, (used / total) * 100)) : null;
  return {
    ok: true,
    unit: primaryUnit,
    remaining: round2(primary.remaining),
    total,
    used,
    balanceRemaining: round2(primary.balanceRemaining),
    percent,
    counted: primary.counted,
    balanceOnly: primary.balanceOnly,
    missing,
    excluded: excludedLabels.length,
    missingLabels,
    excludedLabels,
    accounts: views,
  };
}

/** 汇总卡片文案：标题、剩余/共、说明行、百分比、空态说明与读屏名称。 */
export function creditsTotalText(view: CreditsTotalView): CreditsTotalText {
  const title = CREDITS_TITLE;
  const ok = !!(view && view.ok);
  if (!ok) {
    return {
      title,
      remainingText: '',
      detailText: '',
      percentText: '',
      emptyText: CREDITS_EMPTY_TEXT,
      ariaLabel: title + '：' + CREDITS_EMPTY_TEXT,
    };
  }
  const percentText = creditsPercentText(view.percent);
  let remainingText = '剩余 ' + formatCredits(view.remaining);
  if (view.total > 0) {
    remainingText += ' / 共 ' + formatCredits(view.total);
    if (view.balanceOnly > 0) remainingText += '（含余额 ' + formatCredits(view.balanceRemaining) + '）';
  }
  const parts: string[] = [];
  if (view.total > 0) parts.push('已用 ' + formatCredits(view.used) + '（' + percentText + '）');
  parts.push('共 ' + (view.counted + view.balanceOnly) + ' 个账号');
  if (view.missing > 0) parts.push(view.missing + ' 个无数据');
  if (view.excluded > 0) parts.push(view.excluded + ' 个其他单位未计入');
  const detailText = parts.join(' · ');
  const ariaLabel = title + '：' + remainingText + (view.unit ? '（' + view.unit + '）' : '') + '，' + detailText;
  return { title, remainingText, detailText, percentText, emptyText: '', ariaLabel };
}

/** 悬停明细里的单账号行：计数型「剩余 x / 共 y」、余额型「余额 x」、无数据「无数据」。 */
export function creditsAccountLine(account: { kind?: string; remaining?: number | null; total?: number | null } | null | undefined): string {
  if (!account || account.kind === 'none' || account.kind == null) return '无数据';
  if (account.kind === 'balance') return '余额 ' + formatCredits(account.remaining);
  return '剩余 ' + formatCredits(account.remaining) + ' / 共 ' + formatCredits(account.total);
}