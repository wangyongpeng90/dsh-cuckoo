import type { Account } from './sample';

// 见 261229-2amg1z。原型展示新消息的首选及重试顺序，不启动真实服务、推进会话或写入 drains。
// 模拟窗口的重置时间均相对同一快照，直接使用秒数，避免按本地化文案排序或让读数随渲染漂移。
function quotaSignal(a: Account) {
  let blocked = false;
  let urgency = Infinity;
  let used = 0;
  let reset = Infinity;
  let fallback = Infinity;
  for (const w of a.windows) {
    const seconds = w.resetSecs;
    if (seconds > 0) fallback = Math.min(fallback, seconds);
    if (w.credits || w.aside) continue;
    const pct = w.used ?? 0;
    used = Math.max(used, pct);
    if (seconds > 0) {
      if (pct >= 100) blocked = true;
      reset = Math.min(reset, seconds);
      urgency = Math.min(urgency, seconds * Math.max(0, 1 - pct / 100));
    } else if (pct >= 100) {
      urgency = 0;
    }
  }
  return {
    blocked,
    urgency: Number.isFinite(urgency) ? urgency : fallback,
    used,
    reset: Number.isFinite(reset) ? reset : fallback,
  };
}

function byQuota(pool: Account[]) {
  const ranked = pool.map((account) => ({ account, ...quotaSignal(account) }));
  type Row = (typeof ranked)[number];
  const compare = (a: Row, b: Row) => a.urgency - b.urgency || a.used - b.used || a.reset - b.reset;
  // 首选尽量不占用忙碌账号，失败换号时才按剩余候选排序。稳定排序保留同分账号的原始顺序。
  const usable = ranked.filter((a) => !a.blocked);
  const candidates = usable.length ? usable : ranked;
  const idle = candidates.filter((a) => !a.account.inFlight);
  const [first] = (idle.length ? idle : candidates.slice()).sort(
    (a, b) => compare(a, b) || a.account.inFlight - b.account.inFlight,
  );
  const others = ranked
    .filter((row) => row !== first)
    .sort((a, b) => Number(a.blocked) - Number(b.blocked) || compare(a, b));
  return [first, ...others].map((r) => r.account);
}

// previous 是模拟的持久指针或同会话上次回答的账号。这里只排展示副本，绝不能把排序结果作为下一次轮询的源列表。
export function routeOrder(accounts: Account[], route: string, previous?: string): Account[] {
  if (route === 'order' || accounts.length < 2) return accounts;
  const active = accounts.filter((a) => a.state !== 'banned');
  const excluded = accounts.filter((a) => a.state === 'banned');
  if (!active.length) return excluded;
  const ready = active.filter((a) => !a.restSeconds);
  const resting = active.filter((a) => a.restSeconds).sort((a, b) => a.restSeconds - b.restSeconds);
  const pool = ready.length ? ready : active;
  let ordered: Account[];
  if (route === 'quota') {
    ordered = byQuota(pool);
    // 全部休息时也要有首选，恢复时间决定其余重试顺序，列表中一个账号只能出现一次。
    if (!ready.length) ordered = [ordered[0], ...resting.filter((a) => a !== ordered[0])];
  } else {
    const index = active.findIndex((a) => a.key === previous);
    const start = index < 0 ? 0 : index + (route === 'rotate' ? 1 : 0);
    const cycle = active.slice(start).concat(active.slice(0, start));
    const available = ready.length ? cycle.filter((a) => !a.restSeconds) : cycle;
    // 轮询仅把本次首选提前，其余按原序重试。用尽再换从当前指针开始整队绕回。
    ordered = route === 'rotate' ? [available[0], ...pool.filter((a) => a !== available[0])] : available;
  }
  return [...ordered, ...(ready.length ? resting : []), ...excluded];
}
