/**
 * 把 DSH 走 magpie 插件的用量记进我们自己的 usage 账本（~/.dsh/cuckoo/magpie/usage.jsonl），
 * 并且每天（北京时间 0 点）把账本重置成 0。
 *
 * 背景：WorkBuddy 插件的 auth.usage 会从 usage 账本算「deepseek-v4.1-flash tokens (est.)」窗口
 * （24h 滚动、cap 1e8，in + cache_read + out 求和；按 providerAccount = accountId 归属）。
 * 插件读账本的顺序是 process.cwd()（loader-host 的 cwd 就是 magpieDir()）→
 * $XDG_CONFIG_HOME/magpie → ~/.config/magpie，第一个有内容的为准 —— 所以我们自己的账本
 * 会挡住 magpie 网关那份（两边各算各的，不去改 magpie 自己的账本）。
 *
 * 插件的窗口是「链式」的：从 24h 内的第一条 answered 行开始，隔 ≥24h 才开新窗口。
 * 用户要求每天重置 → 每天换日时把文件重写成每个账号一行 0 用量（status 200, in/out/cache_read=0）：
 * 这样窗口 start = 当天 0 点、used 0、resetsAt = 24h 后（次日 0 点）。不能把文件清空 ——
 * 空文件会被插件跳过（stat.size 为 0 → continue）、落到 magpie 自己的账本上。
 */
import fs from "node:fs";
import path from "node:path";
import { magpieDir, readAuth } from "./store.js";

const ZERO_PROVIDER = "workbuddy-ai";
const ZERO_MODEL = "deepseek-v4.1-flash";

export function ledgerPath() { return path.join(magpieDir(), "usage.jsonl"); }
function ledgerStatePath() { return path.join(magpieDir(), "usage-state.json"); }

export function ledgerDay(now = Date.now()) {
  return new Date(now + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

/** 换日（北京时间）时把账本重写成一行一个账号的 0 用量；同一天只做一次。 */
export function ensureLedgerDay(now = Date.now()) {
  try {
    const day = ledgerDay(now);
    let state = null;
    try { state = JSON.parse(fs.readFileSync(ledgerStatePath(), "utf8")); } catch (_) { /* 第一次 */ }
    if (state && state.day === day) return false;
    const auth = readAuth();
    const accounts = new Set();
    for (const [key, a] of Object.entries(auth || {})) {
      if (!key.startsWith(ZERO_PROVIDER)) continue;
      const id = a && (a.accountId || a.user || a.uid);
      if (id) accounts.add(String(id));
    }
    const lines = [...accounts].map((accountId) => JSON.stringify({
      t: new Date(now).toISOString(), provider: ZERO_PROVIDER, providerAccount: accountId, model: ZERO_MODEL,
      status: 200, in: 0, out: 0, cache_read: 0, cache_write: 0, reasoning: 0, reset: true,
    }));
    fs.writeFileSync(ledgerPath(), lines.length ? lines.join("\n") + "\n" : "");
    fs.writeFileSync(ledgerStatePath(), JSON.stringify({ day, at: new Date(now).toISOString() }));
    return true;
  } catch (_) { return false; }
}

export function recordUsageLedger({ provider, account, model, usage }) {
  try {
    ensureLedgerDay();
    const auth = readAuth();
    const a = (auth && auth[account]) || {};
    const providerAccount = a.accountId || a.user || a.uid || "";
    if (!providerAccount || !model) return;
    const row = {
      t: new Date().toISOString(),
      provider: String(provider || ""),
      providerAccount,
      model: String(model),
      status: 200,
      in: Number(usage && usage.inputTokens) || 0,
      out: Number(usage && usage.outputTokens) || 0,
      cache_read: Number(usage && usage.cacheReadTokens) || 0,
      cache_write: Number(usage && usage.cacheWriteTokens) || 0,
      reasoning: Number(usage && usage.reasoningTokens) || 0,
    };
    fs.appendFileSync(ledgerPath(), JSON.stringify(row) + "\n");
  } catch (_) { /* 记账失败不影响对话 */ }
}
