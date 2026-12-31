// 见 docs/requirements/261229-co9vms-magpie-detail-ui.md。管理页只能读 status 和 usage 快照。
// 不调用 service 的 pick*（部分会写入会话或持久指针），用候选顺序的对照测试约束这份展示逻辑。
// 额度使用上限（默认 80%）与 lib/magpie/service.js 的 quotaSignal 保持一致，见 261229-o6npsf。
import { quotaLimitOr } from '../../lib/magpie/quota-limit.js';

type Account = { key: string; banned?: boolean };
type UsageMap = Record<string, { usage?: any; banned?: boolean }>;

function quotaSignal(usage: any, now: number, limitPct: number) {
  let blocked = false;
  let urgency = Infinity;
  let reset = Infinity;
  let fallback = Infinity;
  let used = 0;
  for (const w of Array.isArray(usage?.windows) ? usage.windows : []) {
    if (!w) continue;
    const seconds = (Date.parse(w.resetsAt) - now) / 1000;
    const left = seconds > 0 ? seconds : Number(w.resetSecs) > 0 ? Number(w.resetSecs) : Infinity;
    fallback = Math.min(fallback, left);
    if (w.aside === true || w.credits === true) continue;
    const pct = Number.isFinite(Number(w.used)) ? Number(w.used) : 0;
    used = Math.max(used, pct);
    if (pct >= limitPct || (w.balance != null && Number(w.balance) <= 0)) {
      if (left < Infinity) blocked = true;
      else urgency = 0;
    }
    if (left < Infinity) {
      reset = Math.min(reset, left);
      urgency = Math.min(urgency, left * Math.max(0, 1 - pct / 100));
    }
  }
  return { blocked, used, urgency: urgency < Infinity ? urgency : fallback, reset: reset < Infinity ? reset : fallback };
}

// 只接受明确的布尔标记。接口尚未统一提供封禁状态，余额、限流、HTTP 错误都不能据此推断封禁。
export function explicitlyBanned(account: Account, result?: UsageMap[string]) {
  return account.banned === true || result?.banned === true || result?.usage?.banned === true;
}

export function detailAccountOrder<T extends Account>(
  accounts: T[], provider: string, routing: string, status: any, usage: UsageMap, now = Date.now(), quotaLimit?: number,
): T[] {
  if (routing === 'order' || accounts.length < 2) return accounts.slice();
  // 阈值来自 status.providers[].quotaLimit（调用方显式传入）；缺失/非法回退默认 80，保证旧调用兼容。
  const limitPct = quotaLimitOr(quotaLimit);
  const rests = status?.rests?.[provider];
  const until = (a: T) => Number(rests?.[a.key]?.until ?? rests?.[a.key]) || 0;
  const active: T[] = [], ready: T[] = [], waiting: T[] = [], excluded: T[] = [];
  for (const a of accounts) {
    if (explicitlyBanned(a, usage[a.key])) { excluded.push(a); continue; }
    active.push(a);
    (until(a) > now ? waiting : ready).push(a);
  }
  if (!active.length) return excluded;
  waiting.sort((a, b) => until(a) - until(b));
  const pool = ready.length ? ready : active;
  const tail = ready.length ? waiting : [];
  if (routing === 'rotate') {
    // 会话游标由服务端单独维护，管理页没有当前会话，按初始可用池展示，不借用其他路由的指针。
    return [...pool, ...tail, ...excluded];
  }
  if (routing === 'drain') {
    const current = status?.drains?.[provider]?.account;
    const pos = active.findIndex((a) => a.key === current);
    const start = pos < 0 ? 0 : pos + Number(until(active[pos]) > now);
    const cycle = active.slice(start).concat(active.slice(0, start));
    return [...cycle.filter((a) => !ready.length || until(a) <= now), ...tail, ...excluded];
  }

  const ranked = pool.map((a) => ({
    a, busy: Number(status?.inFlight?.[provider + '|' + a.key]) || 0,
    ...quotaSignal(usage[a.key]?.usage, now, limitPct),
  }));
  type Row = typeof ranked[number];
  const compare = (a: Row, b: Row) => a.urgency - b.urgency || a.used - b.used || a.reset - b.reset;
  // 首选避开繁忙账号，重试只按额度和原始顺序。全部休息时仍有一个首选，勿在尾部重复它。
  // 全部账号都达到阈值/余额为 0 时，与服务端 pickQuotaAccount 一致：回退到已用比例最低（剩余最多）的账号，
  // 其次紧迫度、重置时间、在途数、原顺序；不直接取列表第一个。
  const usable = ranked.filter((r) => !r.blocked);
  let first: Row;
  if (!usable.length) {
    const idle = ranked.filter((r) => !r.busy);
    first = (idle.length ? idle : ranked.slice()).sort((a, b) => a.used - b.used || compare(a, b) || a.busy - b.busy)[0];
  } else {
    const idle = usable.filter((r) => !r.busy);
    first = (idle.length ? idle : usable.slice()).sort((a, b) => compare(a, b) || a.busy - b.busy)[0];
  }
  if (!ready.length) return [first.a, ...waiting.filter((a) => a !== first.a), ...excluded];
  const others = ranked.filter((r) => r !== first).sort((a, b) => Number(a.blocked) - Number(b.blocked) || compare(a, b));
  return [first.a, ...others.map((r) => r.a), ...tail, ...excluded];
}
