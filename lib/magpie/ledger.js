/**
 * DSH 走 magpie 插件的请求记进 ~/.dsh/cuckoo/magpie/usage.jsonl。
 *
 * WorkBuddy 插件的 auth.usage 会从 magpie 的 usage 账本里算一个
 * 「deepseek-v4.1-flash tokens (est.)」窗口（24 小时滚动、1e8 上限，按
 * in + cache_read + out 求和）。magpie 网关会写这个账本；DSH 的请求不经过
 * 网关，所以之前这个窗口永远不出现。插件读账本的顺序是 process.cwd()
 * （loader-host 的 cwd 就是 magpieDir()）→ $XDG_CONFIG_HOME/magpie →
 * ~/.config/magpie，所以把行写进我们自己的 usage.jsonl 就能让它被读到，
 * 也不去碰 magpie 自己 ~/.config/magpie 的账本。
 */
import fs from "node:fs";
import path from "node:path";
import { magpieDir, readAuth } from "./store.js";

export function recordUsageLedger({ provider, account, model, usage }) {
  try {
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
    fs.appendFileSync(path.join(magpieDir(), "usage.jsonl"), JSON.stringify(row) + "\n");
  } catch (_) { /* 记账失败不影响对话 */ }
}
