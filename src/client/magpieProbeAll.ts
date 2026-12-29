/**
 * 一键测试所有休息中账号的纯逻辑（不依赖 React / Astryx，node --test 可直接导入）。
 * 见 docs/requirements/261229-gn84a7-magpie-rest-probe-all.md：
 *  - 按给定账号顺序逐个调用 probe(account)，两次探测之间等待 REST_PROBE_INTERVAL_MS；
 *  - 最后一个账号测完不再等待；取消标志置位后立即停止后续探测（不再调用 probe 或 sleep）；
 *  - 单次探测抛错/返回非对象只记为该账号失败，不中断后续账号；
 *  - 只做分类统计，不在这里写任何 UI 状态或请求后端，后端探测语义完全复用 probeRest。
 */

/**
 * 两次账号探测之间的间隔（毫秒）。
 * 选 3000ms 的理由：探测会向上游发真实请求（maxTokens:16 的 ping），连续对同一 provider 的多个账号
 * 发请求可能触发上游按账号/IP 的频率限制，反而把账号继续推回 429；3 秒足够让一次轻量请求完成并
 * 错开上游窗口，同时 5 个账号的一键测试总耗时仍在可接受范围内。
 */
export const REST_PROBE_INTERVAL_MS = 3000;

export type ProbeOutcome = 'cleared' | 'unrestricted' | 'limited' | 'other';

export interface ProbeAllProgress {
  /** probing = 正在探测 account；waiting = 刚测完 index 个，等待间隔后探测 account。 */
  phase: 'probing' | 'waiting';
  /** probing 时是当前正在探测的序号（从 1 开始）；waiting 时是刚完成的序号。 */
  index: number;
  total: number;
  /** probing 时是当前账号 key；waiting 时是下一个将探测的账号 key。 */
  account: string;
  /** waiting 时的间隔毫秒数。 */
  waitMs?: number;
}

export interface ProbeAllSummary {
  total: number;
  /** ok:true 且 cleared:true：本次探测解除（或确认已解除）休息。 */
  cleared: number;
  /** ok:true 且 cleared:false：探测前已不在休息（被其他请求解除），按「已恢复/已不在休息」归类，不算失败。 */
  unrestricted: number;
  /** 仍被限流（HTTP 429，后端保持休息并刷新 until）。 */
  limited: number;
  /** 其它失败（5xx / 402 / 网络错误 / 单次异常 / 探测成功但休息状态被其他请求更新）。 */
  other: number;
  /** 已完成的探测结果，按探测顺序。 */
  results: Array<{ account: string; outcome: ProbeOutcome }>;
  /** 是否因取消而提前停止。 */
  cancelled: boolean;
}

export interface RunProbeAllOptions {
  /** 要探测的账号 key，按当前账号列表（或页面展示的 orderedAccounts）顺序。 */
  accounts: string[];
  /** 探测单个账号，通常注入 doProbeRest（返回后端 probeRest 的结果）。 */
  probe: (account: string) => Promise<any> | any;
  /** 间隔等待，默认 setTimeout；测试注入假 sleep。 */
  sleep?: (ms: number) => Promise<void>;
  /** 取消检查：返回 true 时不再开始下一个账号，也不等待剩余间隔。 */
  isCancelled?: () => boolean;
  /** 开始探测某个账号前（probing）与开始等待间隔前（waiting）回调，用于显示进度。 */
  onProgress?: (progress: ProbeAllProgress) => void;
  /** 每个账号探测完成后的回调（可选，用于逐个刷新提示）。 */
  onResult?: (result: { account: string; outcome: ProbeOutcome; out: any }) => void;
  intervalMs?: number;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * 把后端 probeRest 的返回归类：
 *  - ok:true + cleared:true → cleared；
 *  - ok:true + cleared:false → unrestricted（探测前已不在休息，如被其他请求解除）；
 *  - limited:true 或 status 429 → limited；
 *  - 其余（5xx / 402 / 网络错误 / 无模型 / 休息状态被改写等）→ other。
 */
export function classifyProbeResult(out: any): ProbeOutcome {
  if (out && out.ok === true) return out.cleared === true ? 'cleared' : 'unrestricted';
  if (out && (out.limited === true || Number(out.status) === 429)) return 'limited';
  return 'other';
}

/**
 * 顺序探测 + 间隔 + 取消。返回汇总；不抛错（单个账号的异常计入 other）。
 * 取消只阻止「开始下一个账号」和「等待剩余间隔」；已发出的探测请求会自然结束并计入结果，
 * 但调用方在取消后不应再把它的结果写进界面（由调用方用同一个取消标志判断）。
 */
export async function runProbeAll(options: RunProbeAllOptions): Promise<ProbeAllSummary> {
  const accounts = Array.isArray(options.accounts) ? options.accounts.slice() : [];
  const sleep = options.sleep || defaultSleep;
  const isCancelled = options.isCancelled || (() => false);
  const interval = Math.max(0, Number(options.intervalMs ?? REST_PROBE_INTERVAL_MS) || 0);
  const results: ProbeAllSummary['results'] = [];
  let cancelled = false;
  for (let i = 0; i < accounts.length; i += 1) {
    if (isCancelled()) { cancelled = true; break; }
    const account = accounts[i];
    options.onProgress?.({ phase: 'probing', index: i + 1, total: accounts.length, account });
    let out: any = null;
    try { out = await options.probe(account); } catch (e) { out = { ok: false, error: e && (e as Error).message ? (e as Error).message : String(e) }; }
    const outcome = classifyProbeResult(out);
    results.push({ account, outcome });
    options.onResult?.({ account, outcome, out });
    // 最后一个账号测完不等；取消后也不等，避免关闭弹窗后还挂着定时器。
    if (i < accounts.length - 1 && !isCancelled()) {
      options.onProgress?.({ phase: 'waiting', index: i + 1, total: accounts.length, account: accounts[i + 1], waitMs: interval });
      await sleep(interval);
      if (isCancelled()) { cancelled = true; break; }
    }
  }
  const summary: ProbeAllSummary = { total: accounts.length, cleared: 0, unrestricted: 0, limited: 0, other: 0, results, cancelled };
  for (const r of results) summary[r.outcome] += 1;
  return summary;
}

/** 工具区一行汇总文案（全部完成或取消后显示）。 */
export function probeAllSummaryText(summary: ProbeAllSummary): string {
  const counts = '已解除 ' + summary.cleared + ' 个，已不在休息 ' + summary.unrestricted + ' 个，仍限流 ' + summary.limited + ' 个，其它 ' + summary.other + ' 个';
  if (summary.cancelled) return '已取消测试：完成 ' + summary.results.length + ' / ' + summary.total + ' 个（' + counts + '）';
  return '已测试 ' + summary.total + ' 个休息账号：' + counts;
}

/** 运行中的进度文案：probing 为「正在测试 2/5：<账号名>…」，waiting 为「已完成 1/5，等待 3 秒后测试下一个：<账号名>…」。 */
export function probeAllProgressText(progress: ProbeAllProgress, labelOf: (account: string) => string): string {
  const label = labelOf(progress.account) || progress.account;
  if (progress.phase === 'waiting') {
    const seconds = Math.max(1, Math.ceil(Number(progress.waitMs ?? REST_PROBE_INTERVAL_MS) / 1000));
    return '已完成 ' + progress.index + '/' + progress.total + '，等待 ' + seconds + ' 秒后测试下一个：' + label + '…';
  }
  return '正在测试 ' + progress.index + '/' + progress.total + '：' + label + '…';
}

/** 当前仍在休息的账号 key（保持传入账号列表顺序；until 缺失或已过期的不算）。 */
export function restingAccountKeys(accounts: Array<{ key: string }>, restMap: any, now: number): string[] {
  const map = restMap && typeof restMap === 'object' ? restMap : {};
  const keys: string[] = [];
  for (const a of accounts) {
    const entry = map[a.key];
    if (entry && Number(entry.until ?? entry) > now) keys.push(a.key);
  }
  return keys;
}
