/**
 * 账号胶囊（输入框下方状态栏）与用量展示共用的纯逻辑：选主窗口、算已用百分比、汇总额度文案。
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
