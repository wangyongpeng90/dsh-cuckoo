/**
 * 「会话面板 → 环境」里 Magpie 账号列表的纯逻辑（见 docs/requirements/270102-k3m9xw-session-panel-accounts.md）。
 *
 * 会话面板（DSH 右侧「环境」区块）展示当前会话所用 Magpie 服务商下的账号，按该服务商的轮询机制排序：
 *  - quota（额度优先）：与服务端 pickQuotaAccount / 账号详情 detailAccountOrder 同一套排序键
 *    （紧迫度 → 已用百分比 → 重置时间 → 在途数 → 原顺序）；达到额度上限/已用尽/余额 0 且未到重置的账号排后；
 *  - drain（用尽再换）：当前账号在最前，之后按列表顺序（绕回），休息中的按恢复时间排最后；
 *  - rotate（每条消息轮换）：本会话上次使用的账号在最前，之后按列表顺序（绕回），休息中的排最后；
 *  - order（按账号拆路由）：保持账号列表顺序；
 *  - 单账号：只有它自己。
 * 最多展示 3 条，其余折叠为「展开全部 N 个 / 收起」。
 * 排序只读 status（rests / inFlight / drains / quotaPicks）与各账号 usage 快照，不调用 service 的 pick*（部分会写指针）。
 */

export const SESSION_ACCOUNT_LIMIT = 3;

/** 归一化额度使用上限（1–100 整数），非法值回退默认 80；与 lib/magpie/quota-limit.js 的 quotaLimitOr 同口径。 */
function limitPctOf(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 1 && n <= 100 ? Math.round(n) : 80;
}

/** 与 service.quotaSignal / magpieDetailOrder.quotaSignal 同口径的额度紧迫度。 */
function quotaSignal(usage, now, limitPct) {
  let blocked = false;
  let urgency = Infinity;
  let reset = Infinity;
  let fallback = Infinity;
  let used = 0;
  const wins = usage && Array.isArray(usage.windows) ? usage.windows : [];
  for (const w of wins) {
    if (!w || typeof w !== 'object') continue;
    let left = Infinity;
    if (w.resetsAt) {
      const t = Date.parse(w.resetsAt);
      if (Number.isFinite(t) && t > now) left = (t - now) / 1000;
    }
    if (left === Infinity && Number.isFinite(Number(w.resetSecs)) && Number(w.resetSecs) > 0) left = Number(w.resetSecs);
    if (left < fallback) fallback = left;
    if (w.aside === true || w.credits === true) continue;
    const pct = Number.isFinite(Number(w.used)) ? Number(w.used) : 0;
    used = Math.max(used, pct);
    const balance = w.balance === null || w.balance === undefined ? null : Number(w.balance);
    if (pct >= limitPct || (balance !== null && Number.isFinite(balance) && balance <= 0)) {
      if (left < Infinity) blocked = true;
      else if (!blocked) urgency = Math.min(urgency, 0);
    }
    if (left < Infinity) {
      reset = Math.min(reset, left);
      urgency = Math.min(urgency, left * Math.max(0, 1 - pct / 100));
    }
  }
  if (urgency === Infinity) urgency = fallback === Infinity ? Infinity : fallback;
  if (reset === Infinity) reset = fallback;
  return { blocked, used, urgency, reset };
}

function restUntilOf(status, provider, account, now) {
  const rests = status && status.rests && status.rests[provider];
  const r = rests && rests[account];
  if (r === undefined || r === null) return 0;
  const until = Number(r && typeof r === 'object' ? r.until : r) || 0;
  return until > now ? until : 0;
}

function inFlightOf(status, provider, account) {
  const map = status && status.inFlight;
  if (!map || typeof map !== 'object') return 0;
  const n = Number(map[String(provider) + '|' + String(account)]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * 当前会话在轮询机制里「当前/上次使用」的账号。
 *  - rotate：本会话的 stick（service.currentRotatingAccount；不落盘，会话里真实记录）；
 *  - drain：服务端 drains[provider].account（落盘）；
 *  - quota：quotaPicks[provider].account（服务端最近一次实际回答的账号）；
 *  - order / 单账号：没有「轮询当前账号」概念，返回空串。
 * servingAccount 是 /cuckoo/magpie/session-account 的 account.key（本会话主请求实际回答的账号），
 * 仅当轮询机制没有更权威的指针时作为兜底（如 rotate 刚热重载 sticks 为空）。
 * 指针在 status 里统一是 { account, at }；也兼容直接存字符串的旧数据/测试数据。
 */
export function currentSessionAccountKey(status, provider, routing, servingAccount, options = {}) {
  const sid = String(options.sessionId || '');
  const st = status || {};
  const serving = String(servingAccount || '');
  if (routing === 'order' || options.single === true) return '';
  const pointerAccount = (entry) => {
    if (!entry) return '';
    return String(typeof entry === 'object' ? (entry.account || '') : entry);
  };
  if (routing === 'drain') return pointerAccount(st.drains && st.drains[provider]) || serving;
  if (routing === 'quota') return pointerAccount(st.quotaPicks && st.quotaPicks[provider]) || serving;
  if (routing === 'rotate') {
    const sticks = st.sticks && st.sticks[provider];
    const bySession = sticks && typeof sticks === 'object' && sid ? sticks[sid] : '';
    return pointerAccount(bySession) || serving;
  }
  return '';
}

/**
 * 账号展示顺序（纯函数，不读时钟之外的全局状态）。
 * @param {{key:string,label?:string}[]} accounts 服务商下的账号（按原始顺序）
 * @param {string} provider provider id
 * @param {string} routing quota | drain | rotate | order
 * @param {any} status MagpieService.status() 快照
 * @param {Record<string, any>} usageByAccount 账号 key → usage（服务端 usage 快照里的 usage 对象）
 * @param {number} [now] 当前时间（毫秒）
 * @param {number} [quotaLimit] 额度使用上限（1–100，缺省 80）
 * @param {{sessionId?:string, servingAccount?:string, single?:boolean}} [options]
 */
export function orderSessionAccounts(accounts, provider, routing, status, usageByAccount, now = Date.now(), quotaLimit, options = {}) {
  const list = Array.isArray(accounts) ? accounts.slice() : [];
  if (list.length <= 1 || routing === 'order') return list;
  const usages = usageByAccount || {};
  const restOf = (a) => restUntilOf(status, provider, a.key, now);
  const ready = list.filter((a) => restOf(a) === 0);
  const waiting = list.filter((a) => restOf(a) > 0).sort((a, b) => restOf(a) - restOf(b));
  const pool = ready.length ? ready : list;
  const tail = ready.length ? waiting : [];
  const byKey = new Map(list.map((a, i) => [a.key, i]));
  // 从当前账号开始按原列表顺序绕回，只保留可用池里的账号；当前账号不在列表里时退回原顺序。
  const rotateFrom = (currentKey) => {
    const i = list.findIndex((a) => a.key === currentKey);
    if (i < 0) return pool.slice();
    const out = [];
    for (let d = 0; d < list.length; d += 1) {
      const a = list[(i + d) % list.length];
      if (pool.includes(a)) out.push(a);
    }
    return out;
  };
  if (routing === 'rotate' || routing === 'drain') {
    const cur = currentSessionAccountKey(status, provider, routing, options.servingAccount, options);
    return [...rotateFrom(cur), ...tail];
  }
  // quota（默认）：与服务端 pickQuotaAccount / 账号详情 detailAccountOrder 同一排序键。
  const limitPct = limitPctOf(quotaLimit);
  const rows = pool.map((a) => ({ a, busy: inFlightOf(status, provider, a.key), ...quotaSignal(usages[a.key], now, limitPct) }));
  // 紧迫度 → 已用百分比 → 重置时间 → 在途数 → 原顺序（与 pickQuotaAccount 的 cmp 一致）。
  const cmp = (x, y) => (x.urgency === y.urgency ? 0 : x.urgency - y.urgency)
    || x.used - y.used
    || x.reset - y.reset
    || x.busy - y.busy
    || (byKey.get(x.a.key) || 0) - (byKey.get(y.a.key) || 0);
  // 全部被阈值/余额挡掉时：已用最低（剩余最多）→ 紧迫度 → 重置时间 → 在途数 → 原顺序。
  const fallbackCmp = (x, y) => x.used - y.used || cmp(x, y);
  const usable = rows.filter((r) => !r.blocked);
  let first;
  if (!usable.length) {
    const idle = rows.filter((r) => !r.busy);
    first = (idle.length ? idle : rows.slice()).sort(fallbackCmp)[0];
  } else {
    const idle = usable.filter((r) => !r.busy);
    first = (idle.length ? idle : usable.slice()).sort(cmp)[0];
  }
  const others = rows.filter((r) => r !== first).sort((x, y) => Number(x.blocked) - Number(y.blocked) || cmp(x, y));
  return [first.a, ...others.map((r) => r.a), ...tail];
}

/**
 * 把排好序的账号切成「展示的前 N 条」与「折叠的其余」。
 * limit 默认 SESSION_ACCOUNT_LIMIT（3）；小于 1 按 1 处理。
 */
export function foldSessionAccounts(ordered, limit = SESSION_ACCOUNT_LIMIT) {
  const list = Array.isArray(ordered) ? ordered : [];
  const raw = limit === undefined || limit === null ? SESSION_ACCOUNT_LIMIT : Number(limit);
  const n = Number.isFinite(raw) ? Math.max(1, Math.floor(raw)) : SESSION_ACCOUNT_LIMIT;
  return { shown: list.slice(0, n), rest: list.slice(n), total: list.length, hiddenCount: Math.max(0, list.length - n) };
}
