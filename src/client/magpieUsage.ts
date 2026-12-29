/**
 * Magpie 账号详情里「额度窗口」的纯格式化逻辑（不依赖 React / Astryx，node --test 可直接导入）。
 *
 * 背景：每个账号原来把 3 个积分窗口放进 3 列网格、每项两行（标题行 + 8px 进度条），token 估算窗口再占一行，
 * 外加单独的有效期/余额行；单账号额度区约 100px，含账号头整体超过 150px，账号多时非常占地方。
 * 这里把每个窗口压成「一行文字 + 细条」所需的数据（名称 / 已用% / 用量 / 重置时间 / 是否告警），
 * 并分成「积分类紧凑格子」与「token 估算等长名称独占行」两组，组件层只负责排版。
 * 见 docs/requirements/261229-yns4r6-magpie-usage-compact.md。
 */

// 用量窗口名的中文（magpie i18n 里 plugins' usage windows 的那一组；插件自己返回的是英文名）
export const WINDOW_NAME_ZH: Record<string, string> = {
  'Credits': '积分',
  'Extra credits': '额外积分',
  'Prepaid credits': '预付积分',
  'Add-on credits': '加购积分',
  'Dedicated credits': '专属积分',
  'Shared credits': '共享积分',
  'Total credits': '总积分',
  'Monthly credits': '每月积分',
  'Purchased credits': '已购积分',
  'Promotional Credits': '促销积分',
  'Free model tokens': '免费模型 token',
  'deepseek-v4.1-flash tokens (est.)': 'deepseek-v4.1-flash token（估算）',
  'deepseek-v4.1-flash tokens': 'deepseek-v4.1-flash token',
  'Free models': '免费模型',
  'Free usage': '免费用量',
  'Free trial': '免费试用',
  'Monthly': '每月',
  'Included': '套餐内',
  '5-hour window': '5 小时窗口',
  'Daily': '每日',
  'Weekly': '每周',
};

export function windowName(name: string) {
  const s = String(name || '');
  return WINDOW_NAME_ZH[s] || s;
}

/** 距离重置时间的短文案；now 可注入以便测试。 */
export function resetText(iso: string | number, now: number = Date.now()) {
  if (!iso) return '';
  const ms = new Date(iso).getTime() - now;
  if (!Number.isFinite(ms)) return '';
  if (ms <= 0) return '即将重置';
  const mins = Math.round(ms / 60000);
  if (mins < 60) return mins + ' 分钟后重置';
  const hours = Math.round(mins / 60);
  if (hours < 48) return hours + ' 小时后重置';
  return Math.round(hours / 24) + ' 天后重置';
}

/** 额度余额里的英文单位/周期（如 375.64 credits (monthly 80.63 · long-term 300)）翻成中文；已含中文的保持原样。 */
export function zhBalance(text: any) {
  const s = String(text || '');
  if (!s || /[\u4e00-\u9fff]/.test(s)) return s;
  // 「0 credits left」/「12.5 credits left」→ 积分已用完 / 剩余 12.5 积分
  const left = s.match(/^([0-9]+(?:\.[0-9]+)?)\s*credits?\s+left$/i);
  if (left) return Number(left[1]) === 0 ? '积分已用完' : ('剩余 ' + left[1] + ' 积分');
  return s.replace(/\bcredits?\b/gi, '积分').replace(/\bmonthly\b/gi, '每月').replace(/\blong-term\b/gi, '长期');
}

/** 套餐名：插件的英文 Free / Free plan → 免费版；其余原样（如「个人免费版」）。 */
export function planLabel(plan: any) {
  const s = String(plan || '').trim();
  if (/^free( plan)?$/i.test(s)) return '免费版';
  return s;
}

/** 已用达到这个百分比就视为「快用完/已用完」：进度条转 warning，百分比文字加重并转警示色。 */
export const USAGE_WARN_PCT = 90;

export type UsageTone = 'accent' | 'warning';

export interface UsageWindowView {
  name: string;
  /** 名称含 token / 估算或过长：不放进 3 列小格子，独占一行展示。 */
  isWide: boolean;
  hasMeter: boolean;
  barValue: number;
  high: boolean;
  tone: UsageTone;
  percentText: string;
  amountText: string;
  resetText: string;
  /** 悬停/读屏用的完整一行：用量 · 已用% · 重置时间。 */
  detailText: string;
}

/**
 * 窗口用量文案：优先用插件给的 display，并去掉斜杠两侧空格（100 / 100 → 100/100）省宽度；
 * 没有 display 时用 amount / limit 兜底（保留原有逻辑，并同样做中文单位转换）。
 */
export function windowAmountText(w: any): string {
  const display = zhBalance(w && w.display);
  if (display) return display.replace(/\s*\/\s*/g, '/');
  const limit = Number(w && w.limit) || 0;
  if (limit > 0) {
    const amount = w && w.amount != null ? w.amount : 0;
    const unit = w && w.unit ? ' ' + w.unit : '';
    return zhBalance(amount + ' / ' + limit + unit).replace(/\s*\/\s*/g, '/');
  }
  return '';
}

/** 长名称窗口（token 估算等）独占一行，避免挤在 3 列小格子里被截断。 */
export function isWideUsageWindow(w: any): boolean {
  const raw = String((w && w.name) || '');
  const label = windowName(raw);
  return /token|\(est\.?\)|估算/i.test(raw) || /token|估算/i.test(label) || label.length > 16;
}

/** 把一个原始 usage.windows 项转成紧凑展示所需的数据。 */
export function usageWindowView(w: any, now: number = Date.now()): UsageWindowView {
  const name = windowName(w && w.name) || '用量窗口';
  const usedNum = w && w.used != null ? Number(w.used) : NaN;
  const used = Number.isFinite(usedNum) ? Math.max(0, usedNum) : null;
  const limit = Number(w && w.limit) || 0;
  // 有 limit 时按比例画条；没有 limit 但 used 已到 100（插件只给了厂商拒答、没给计数）也视为已用完，画满条并标「已用完」。
  // 其余没有 limit 的 used 无法换算比例，保持不画条、不显示百分比（与原逻辑一致）。
  const hasMeter = used != null && (limit > 0 || used >= 100);
  const barValue = used == null ? 0 : Math.min(100, Math.max(0, used));
  const high = hasMeter && used != null && used >= USAGE_WARN_PCT;
  // 100% 用「已用完」比「已用 100%」更短也更直观；其余保留已用百分比。
  // 用四舍五入后的值判断 100%，避免 99.6% 显示成「100%」却不是「已用完」。
  const rounded = used == null ? null : Math.round(used);
  const percentText = !hasMeter || rounded == null ? '' : (rounded >= 100 ? '已用完' : '已用 ' + rounded + '%');
  const amountText = windowAmountText(w);
  const reset = w && w.resetsAt ? resetText(w.resetsAt, now) : '';
  const detailText = [amountText, percentText, reset].filter(Boolean).join(' · ');
  return {
    name,
    isWide: isWideUsageWindow(w),
    hasMeter,
    barValue,
    high,
    tone: high ? 'warning' : 'accent',
    percentText,
    amountText,
    resetText: reset,
    detailText,
  };
}

export type UsageWindowGroup =
  | { kind: 'compact'; views: UsageWindowView[] }
  | { kind: 'wide'; view: UsageWindowView };

/**
 * 把 usage.windows 转成有序的展示分组：连续的积分类窗口合并成一组（组件层用 3 列紧凑网格渲染），
 * token 估算等长名称窗口单独成组（独占一行）。保持插件返回的原始顺序，不重排窗口。
 */
export function groupUsageWindows(windows: any[], now: number = Date.now()): UsageWindowGroup[] {
  const groups: UsageWindowGroup[] = [];
  for (const w of Array.isArray(windows) ? windows : []) {
    if (!w || typeof w !== 'object') continue;
    const view = usageWindowView(w, now);
    if (view.isWide) {
      groups.push({ kind: 'wide', view });
      continue;
    }
    const last = groups[groups.length - 1];
    if (last && last.kind === 'compact') last.views.push(view);
    else groups.push({ kind: 'compact', views: [view] });
  }
  return groups;
}

/**
 * 账号头行的额度元信息：有效期 · 余额（套餐仍显示在账号名后面，不在这里重复）。
 * 合并进头行，省掉原来单独的一行；过长时随头行自然折行。
 */
export function accountUsageMeta(usage: any): string {
  if (!usage || typeof usage !== 'object') return '';
  const parts: string[] = [];
  if (usage.until) {
    const d = new Date(usage.until);
    if (Number.isFinite(d.getTime()) && d.getFullYear() < 9000) parts.push('有效期至 ' + d.toLocaleDateString());
  }
  if (usage.balance) {
    const balance = zhBalance(usage.balance);
    // zhBalance 把「12.5 credits left」翻成「剩余 12.5 积分」/「积分已用完」，再拼「余额：」会读成「余额：积分已用完」；这类短语直接用。
    parts.push(/^(积分已用完|剩余 )/.test(balance) ? balance : '余额：' + balance);
  }
  return parts.join(' · ');
}
