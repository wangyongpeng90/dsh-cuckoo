// 见 docs/requirements/261229-co9vms-magpie-detail-ui.md。管理页只能读 status 和 usage 快照。
// 不调用 service 的 pick*（部分会写入会话或持久指针），用候选顺序的对照测试约束这份展示逻辑。
type Account = { key: string; banned?: boolean };
type UsageMap = Record<string, { usage?: any; banned?: boolean }>;

function quotaSignal(usage: any, now: number) {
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
    if (pct >= 100 || (w.balance != null && Number(w.balance) <= 0)) {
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
  accounts: T[], provider: string, routing: string, status: any, usage: UsageMap, now = Date.now(),
): T[] {
  if (routing === 'order' || accounts.length < 2) return accounts.slice();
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
    ...quotaSignal(usage[a.key]?.usage, now),
  }));
  type Row = typeof ranked[number];
  const compare = (a: Row, b: Row) => a.urgency - b.urgency || a.used - b.used || a.reset - b.reset;
  // 首选避开繁忙账号，重试只按额度和原始顺序。全部休息时仍有一个首选，勿在尾部重复它。
  const usable = ranked.filter((r) => !r.blocked);
  const candidates = usable.length ? usable : ranked;
  const idle = candidates.filter((r) => !r.busy);
  const first = (idle.length ? idle : candidates.slice()).sort((a, b) => compare(a, b) || a.busy - b.busy)[0];
  if (!ready.length) return [first.a, ...waiting.filter((a) => a !== first.a), ...excluded];
  const others = ranked.filter((r) => r !== first).sort((a, b) => Number(a.blocked) - Number(b.blocked) || compare(a, b));
  return [first.a, ...others.map((r) => r.a), ...tail, ...excluded];
}
