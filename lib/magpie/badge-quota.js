/**
 * 账号胶囊（输入框下方状态栏）与用量展示共用的纯逻辑：选主窗口、算已用百分比、汇总额度文案、
 * 把 usage.windows 整理成轮播项与详情卡片行（见 docs/requirements/261229-uz1caq-magpie-badge-popover.md）。
 * 单独放在 lib/ 是为了能被 node --test 直接导入（MagpieAccountBadge.tsx 依赖 host-react，不能在 Node 里跑）。
 *
 * 通用性（见 docs/requirements/261229-bpunyo-magpie-install-404.md）：
 *  - 不按插件名、也不按窗口名挑窗口。以前写死「名字带 token 的窗口优先」，只对 WorkBuddy 的
 *    「deepseek-v4.1-flash tokens (est.)」生效，qoder/trae/纯余额插件会挑错或什么都不显示。
 *  - 与 magpie 的额度卡一致：aside / credits 窗口不参与限额；阻塞窗口里余额型优先、已用比例最高
 *    的优先；全是 aside 时退而展示 aside 里已用最高的；没有 windows 时用 balance / plan 兜底。
 */

/** 一个窗口的已用比例（0–100）；没有可用数字返回 -1。 */
export function windowRatio(w) {
  if (!w || typeof w !== 'object') return -1;
  const used = Number(w.used);
  if (Number.isFinite(used)) return Math.max(0, Math.min(100, used));
  const limit = Number(w.limit);
  const amount = Number(w.amount != null ? w.amount : NaN);
  if (Number.isFinite(limit) && limit > 0 && Number.isFinite(amount)) return Math.max(0, Math.min(100, (amount / limit) * 100));
  return -1;
}

/** 从 usage.windows 里选一个最该展示的主窗口；没有窗口返回 null。 */
export function pickMainWindow(usage) {
  const wins = (usage && Array.isArray(usage.windows) ? usage.windows : []).filter((w) => w && typeof w === 'object');
  if (!wins.length) return null;
  const hard = wins.filter((w) => w.aside !== true && w.credits !== true);
  const pool = hard.length ? hard : wins.filter((w) => w.aside === true);
  const cands = pool.length ? pool : wins;
  const withBalance = cands.filter((w) => w.balance != null && Number(w.limit) <= 0);
  const from = withBalance.length ? withBalance : cands;
  return from.slice().sort((a, b) => windowRatio(b) - windowRatio(a))[0];
}

/** 「12.5 / 100 · 12.5%」里的百分比部分；没有 limit 或 amount 时返回 ''。 */
export function pctOf(w) {
  const limit = Number(w && w.limit);
  const amount = Number(w && (w.amount != null ? w.amount : w.used));
  if (!Number.isFinite(limit) || limit <= 0 || !Number.isFinite(amount)) return '';
  const p = Math.max(0, Math.min(100, (amount / limit) * 100));
  const digits = p >= 10 ? 0 : p >= 1 ? 1 : 2;
  return p.toFixed(digits) + '%';
}

/** 胶囊上的主文案与悬停明细。 */
export function badgeQuotaOf(usage) {
  const wins = (usage && Array.isArray(usage.windows) ? usage.windows : []).filter((w) => w && typeof w === 'object');
  if (!wins.length) {
    const bal = usage && usage.balance ? String(usage.balance) : '';
    const plan = usage && usage.plan ? String(usage.plan) : '';
    return { text: bal || plan || '', tip: '' };
  }
  const main = pickMainWindow(usage) || wins[0];
  // 余额型窗口（balance != null 且没有 limit）优先显示插件自己的 balanceText / balance，不拼「x / 0」。
  const hasLimit = Number(main.limit) > 0;
  const base = String(main.display
    || (main.balance != null && !hasLimit ? (main.balanceText || String(main.balance) + (main.unit ? ' ' + main.unit : '')) : '')
    || ((main.amount != null ? main.amount : (main.balance != null ? main.balance : main.used)) + ' / ' + (main.limit != null ? main.limit : '?')));
  const pct = pctOf(main);
  const text = pct ? base + ' · ' + pct : base;
  const lines = wins.slice(0, 8).map((w) => {
    const p = pctOf(w);
    return '  · ' + String(w.name || '') + '  ' + String(w.display || '') + (p ? '  ' + p : '');
  });
  return { text, tip: lines.join('\n') };
}

function toNum(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function trimNum(n) {
  return String(Math.round(n * 100) / 100);
}

// 没有 display 时的数值回退：大数缩写成 M/k，避免 31200000 / 50000000 把状态栏撑爆。
function compactNum(n) {
  const abs = Math.abs(n);
  if (abs >= 1e9) return trimNum(n / 1e9) + 'B';
  if (abs >= 1e6) return trimNum(n / 1e6) + 'M';
  if (abs >= 1e5) return trimNum(n / 1e3) + 'k';
  return trimNum(n);
}

// 已用百分比：优先 amount / limit（真实计数）；没有计数对时回退到插件给的 used（本身就是 0–100 的百分比）。
// 例：token 被拒的窗口只有 used:100、display 为空、amount/limit 都缺省，不能算成 0 / ?，直接显示 100%。
function pctText(w) {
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
function valueText(w) {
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

// 窗口短名：不依赖具体插件，按通用规则缩短；token 窗口保留模型首段 + 「估算」，详情里始终有全名。
export function shortWindowName(name) {
  const raw = String(name || '').trim();
  if (!raw) return '额度';
  // 通用英文窗口名（不是某个插件专属）：免费模型相关与纯 token 窗口先归一，避免被下面的模型缩写切成「Free token」。
  if (/^free\s+(model\s+)?tokens?$/i.test(raw)) return '免费模型 token';
  if (/^free\s+models?$/i.test(raw)) return '免费模型';
  if (/^free\s+usage$/i.test(raw)) return '免费用量';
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

// 剩余时间文案：与 MagpieView 的 resetText 同口径，但按剩余时长从长到短取整，避免出现「0 分钟后重置」。
export function resetInText(iso, now = Date.now()) {
  if (!iso) return '';
  const ms = new Date(iso).getTime() - now;
  if (!Number.isFinite(ms)) return '';
  if (ms <= 0) return '即将重置';
  const mins = Math.ceil(ms / 60000);
  if (mins < 60) return mins + ' 分钟后重置';
  const hours = Math.ceil(mins / 60);
  if (hours < 48) return hours + ' 小时后重置';
  return Math.ceil(hours / 24) + ' 天后重置';
}

// 把 usage.windows 整理成轮播项与详情卡片行（同一个顺序，保证气泡/卡片与胶囊当前项一致）：
//  - 第 0 项是主窗口，用 badge-quota 的通用规则选出（aside/credits 不参与限额；余额型优先、已用比例最高优先）；
//  - 其余窗口按已用比例从高到低排列；0 个窗口返回空数组（维持只显示状态文字的旧行为）。
//  - 胶囊轮播只显示数值（value = display 或 amount/limit + 已用%），窗口名放在 name / fullName 供气泡与详情卡片使用。
export function badgeSlidesOf(usage) {
  const wins = (usage && Array.isArray(usage.windows) ? usage.windows : []).filter((w) => w && typeof w === 'object');
  if (!wins.length) return [];
  const primary = pickMainWindow(usage) || wins[0];
  const rest = wins.filter((w) => w !== primary).slice().sort((a, b) => windowRatio(b) - windowRatio(a));
  const ordered = [primary].concat(rest);
  return ordered.map((w, i) => {
    const fullName = String(w.name || '').trim() || '额度';
    const name = shortWindowName(fullName);
    const value = valueText(w);
    const pct = pctText(w);
    const ratio = pct ? Math.max(0, Math.min(100, parseFloat(pct))) : -1;
    const line = [value, pct].filter(Boolean).join(' · ');
    return {
      key: fullName + '#' + i,
      name,
      fullName,
      value: line,
      valueText: value,
      pct,
      ratio,
      resetsAt: String(w.resetsAt || ''),
      resetText: resetInText(w.resetsAt),
      tip: '  · ' + fullName + '  ' + (value || '') + (pct ? '  ' + pct : ''),
      fullTip: line ? fullName + '  ' + line : fullName,
    };
  });
}
/**
 * 用量分档（见 docs/requirements/261231-3h8mfg-magpie-badge-detail-restyle.md）：
 *  - ratio < 0（没有可换算比例）→ ok；
 *  - ratio >= 100 → full（已用完）；
 *  - ratio >= 90 → warn（接近上限，与账号页 USAGE_WARN_PCT = 90 同口径）；
 *  - 其余 → ok。
 * 阈值只在 badge-quota 维护一份，胶囊/卡片/圆环/进度条共用，避免两处数字漂移。
 */
export function usageToneOf(ratio) {
  const n = Number(ratio);
  if (!Number.isFinite(n) || n < 0) return 'ok';
  if (n >= 100) return 'full';
  if (n >= 90) return 'warn';
  return 'ok';
}
