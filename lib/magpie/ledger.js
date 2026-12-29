/**
 * 把 DSH 走 magpie 插件的用量记进我们自己的 usage 账本（~/.dsh/cuckoo/magpie/usage.jsonl），
 * 并且每天（北京时间 0 点）把账本重置成 0。
 *
 * 背景：有些插件的 auth.usage 会从 magpie 的 usage 账本算「24h 滚动 token 窗口」（例如
 * WorkBuddy 的「deepseek-v4.1-flash tokens (est.)」：cap 1e8，in + cache_read + out 求和，
 * 按 providerAccount = accountId 归属；另有 5 小时的 kimi 窗口）。插件读账本的顺序是
 * process.cwd()（loader-host 的 cwd 就是 magpieDir()）→ $XDG_CONFIG_HOME/magpie →
 * ~/.config/magpie，第一个有内容的为准 —— 所以我们自己的账本会挡住 magpie 网关那份
 * （两边各算各的，不去改 magpie 自己的账本）。
 *
 * 插件的窗口是「链式」的：从 24h 内的第一条 answered 行开始，隔 ≥24h 才开新窗口。
 * 用户要求每天重置 → 每天换日时把账本重写成「每个已出现过的 provider + 账号 + 模型」一行
 * 0 用量（status 200, in/out/cache_read=0, reset: true）：这样窗口 start = 当天 0 点、
 * used 0、resetsAt = 24h 后（次日 0 点）。不能把文件清空 —— 空文件会被插件跳过
 * （stat.size 为 0 → continue）、落到 magpie 自己的账本上。
 *
 * 泛化（见 docs/requirements/261229-bpunyo-magpie-install-404.md）：以前换日只给
 * provider === "workbuddy-ai"、model === "deepseek-v4.1-flash" 写 0 行，既写死了插件，
 * 又把账本里其他 provider（qoder/trae/…）的历史行整文件覆盖掉。现在不硬编码任何
 * provider / 模型：从换日前的账本里收集出现过的 (provider, providerAccount, model) 组合，
 * 原样保留成 0 行；任何插件、任何模型、任何账号都同样处理，不再丢其他 provider 的记录。
 * 换日前账本为空（全新安装/首次运行）时没有可保留的组合，就不写行：第一次真实请求会由
 * 插件自己打开窗口，不会伪造一个不存在的模型名。
 */
import fs from "node:fs";
import path from "node:path";
import { magpieDir, readAuth } from "./store.js";

export function ledgerPath() { return path.join(magpieDir(), "usage.jsonl"); }
function ledgerStatePath() { return path.join(magpieDir(), "usage-state.json"); }

export function ledgerDay(now = Date.now()) {
  return new Date(now + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function tripleKey(provider, providerAccount, model) {
  return provider + "\u0000" + providerAccount + "\u0000" + model;
}

/**
 * 从账本原文收集出现过的 (provider, providerAccount, model) 组合。
 * 坏行/缺字段的行直接跳过；只保留三个字段都是非空字符串的行。
 */
export function ledgerTriples(text) {
  const out = new Map();
  for (const line of String(text || "").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let row;
    try { row = JSON.parse(trimmed); } catch (_) { continue; }
    if (!row || typeof row !== "object") continue;
    const provider = typeof row.provider === "string" ? row.provider.trim() : "";
    const providerAccount = typeof row.providerAccount === "string" ? row.providerAccount.trim() : "";
    const model = typeof row.model === "string" ? row.model.trim() : "";
    if (!provider || !providerAccount || !model) continue;
    const key = tripleKey(provider, providerAccount, model);
    if (!out.has(key)) out.set(key, { provider, providerAccount, model });
  }
  return [...out.values()];
}

/**
 * 换日 0 行的完整集合：账本里出现过的组合，再加上同一 provider 下 auth 里所有账号 ×
 * 该 provider 在账本里出现过的模型（和以前「每个账号都写一行 0」的语义一致，只是不再
 * 写死 provider / 模型 / 账号字段：accountId、user、uid 任一可用即可）。
 * 账本为空（全新安装、还没有任何真实请求）时返回空：不凭空编造模型名，第一次真实请求
 * 会由插件自己打开窗口。
 */
export function ledgerZeroRows(auth, triples) {
  const out = new Map();
  const add = (provider, providerAccount, model) => {
    if (!provider || !providerAccount || !model) return;
    const key = tripleKey(provider, providerAccount, model);
    if (!out.has(key)) out.set(key, { provider, providerAccount, model });
  };
  const modelsByProvider = new Map();
  for (const t of triples) {
    add(t.provider, t.providerAccount, t.model);
    if (!modelsByProvider.has(t.provider)) modelsByProvider.set(t.provider, new Set());
    modelsByProvider.get(t.provider).add(t.model);
  }
  for (const [provider, models] of modelsByProvider) {
    for (const [key, a] of Object.entries(auth || {})) {
      if (key !== provider && !key.startsWith(provider + "#")) continue;
      const id = a && (a.accountId || a.user || a.uid);
      if (!id) continue;
      for (const model of models) add(provider, String(id), model);
    }
  }
  return [...out.values()];
}

/** 换日（北京时间）时把账本重写成一行一个 (provider, 账号, 模型) 的 0 用量；同一天只做一次。 */
export function ensureLedgerDay(now = Date.now()) {
  try {
    const day = ledgerDay(now);
    let state = null;
    try { state = JSON.parse(fs.readFileSync(ledgerStatePath(), "utf8")); } catch (_) { /* 第一次 */ }
    if (state && state.day === day) return false;
    let previous = "";
    try { previous = fs.readFileSync(ledgerPath(), "utf8"); } catch (_) { /* 还没有账本 */ }
    const triples = ledgerZeroRows(readAuth(), ledgerTriples(previous));
    const stamp = new Date(now).toISOString();
    const lines = triples.map(({ provider, providerAccount, model }) => JSON.stringify({
      t: stamp, provider, providerAccount, model,
      status: 200, in: 0, out: 0, cache_read: 0, cache_write: 0, reasoning: 0, reset: true,
    }));
    fs.writeFileSync(ledgerPath(), lines.length ? lines.join("\n") + "\n" : "");
    fs.writeFileSync(ledgerStatePath(), JSON.stringify({ day, at: stamp }));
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
