/**
 * DSH 走 magpie 插件的请求记进 magpie 自己的 usage 账本（~/.config/magpie/usage.jsonl）。
 *
 * WorkBuddy 插件的 auth.usage 会从 magpie 的 usage 账本里算一个
 * 「deepseek-v4.1-flash tokens (est.)」窗口（24 小时滚动、1e8 上限，按
 * in + cache_read + out 求和）。账本是按账号（providerAccount）算的：
 * 之前我们写的是自己的 ~/.dsh/cuckoo/magpie/usage.jsonl（cwd 优先被插件读到），
 * 里面只有 cuckoo 路由的账号，magpie 网关（用 wangtunan90 等账号）的行进不来，
 * 所以 magpie 程序里 wangtunan90 有预估窗口、我们这里没有。
 * 现在删掉自己的账本，直接往 magpie 的账本里追加（同一份账本、同一批账号），
 * 窗口就和 magpie 一致；DSH 走 cuckoo 路由的用量也会算进同一份账本。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readAuth } from "./store.js";

export function magpieUsageLedgerPath() {
  return path.join(os.homedir(), ".config", "magpie", "usage.jsonl");
}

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
    fs.appendFileSync(magpieUsageLedgerPath(), JSON.stringify(row) + "\n");
  } catch (_) { /* 记账失败不影响对话 */ }
}
