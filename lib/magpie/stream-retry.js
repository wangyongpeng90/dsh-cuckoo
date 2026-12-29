/**
 * cuckoo 自控的 Magpie 请求重试：每账号预算、候选账号切换、跨 DSH 整步重试的链状态，以及给 DSH 的 retry policy。
 *
 * 背景与方案见 docs/requirements/261229-8m2k4p-magpie-stream-retry.md：
 * - 未向 DSH yield 任何分片前的失败（加载器生命周期/网络/插件异常/5xx/terminated 等）：在 generate.js 内重试，
 *   同一账号最多重试 5 次（初始 1 次 + 5 次重试 = 6 次尝试）后切换下一个候选账号；全部账号耗尽按现状报错。
 * - 已向 DSH yield 过分片后的流式中途失败：generate.js 不能重放已输出的 block/delta（会重复/破坏流协议），
 *   所以把状态留在 globalThis（跨热重载的新模块图仍可读），抛一个 DSH 可重试的 MAGPIE_STREAM_RETRY code，
 *   由 DSH llm-retry 在 agent/request-finish 上整步重跑（失败尝试只记 assistant/attempt，UI 收到 llm/retry 重置半截输出）。
 *   下一次尝试由 cuckoo 的链状态决定继续同账号还是切到下一个账号；预算耗尽时抛非重试错误，DSH 立即停止。
 * - DSH 的 retryableCodes 只放 MAGPIE_STREAM_RETRY：只有 cuckoo 明确要求「整步重跑」时才触发；
 *   DSH maxRetries 设为「账号数 × 6 - 1」的安全上限（最坏每个账号 6 次都流式中途失败时所需的重试数），
 *   实际次数由 cuckoo 链状态控制，避免 5×5 放大。
 */
import { createHash } from "node:crypto";

// 每个账号：初始尝试 1 次 + 最多 5 次重试 = 6 次尝试后切换下一个账号。
export const MAGPIE_RETRY_MAX = 5;
export const MAGPIE_ATTEMPTS_PER_ACCOUNT = MAGPIE_RETRY_MAX + 1;
// DSH providerRetryPolicy 唯一可重试 code：只在「已经 yield 过分片、但 cuckoo 还有预算继续」时抛出。
export const MAGPIE_STREAM_RETRY_CODE = "MAGPIE_STREAM_RETRY";
// 未 yield 前的内部重试退避：400 / 800 / 1600 / 2000 / 2000ms（与既有 400ms 同账号短重试同源）。
export const RETRY_BACKOFF_INITIAL_MS = 400;
export const RETRY_BACKOFF_MAX_MS = 2000;
// 链状态的 TTL/容量：只用于跨 DSH 重试与热重载续跑；正常/终止请求都会主动清理。
export const RETRY_CHAIN_TTL_MS = 10 * 60 * 1000;
export const RETRY_CHAIN_MAX = 32;
const GLOBAL_CHAIN_STORE = "__dshCuckooMagpieStreamRetryChains";

/** 内部重试第 failedAttempts 次失败后的等待（failedAttempts 为当前账号已失败的尝试数 1..5）。 */
export function internalRetryDelayMs(failedAttempts) {
  const n = Math.max(1, Number(failedAttempts) || 1);
  return Math.min(RETRY_BACKOFF_INITIAL_MS * 2 ** (n - 1), RETRY_BACKOFF_MAX_MS);
}

/**
 * 给 DSH 的 provider retry policy（ResolvedRetryPolicy 扁平形状，退避字段必须在顶层）。
 * - retryableCodes 只含 MAGPIE_STREAM_RETRY：加载器最终错误（MAGPIE_LOADER_UNAVAILABLE）、429/5xx/上下文超限、
 *   exhaustedError 等都不是这个 code，DSH 不会重试。
 * - maxRetries：最坏情况下每个候选账号 6 次尝试全部流式中途失败，共 accounts×6 次尝试，DSH 需要 accounts×6−1 次重试；
 *   单账号路由即 5 次重试。这是安全上限；真实预算由 cuckoo 链状态逐次扣减，避免 DSH 层与 cuckoo 层叠加放大。
 * - 退避 1s → 2s → 4s → 4s → 4s（±10% 抖动）：给 swap() 时旧 adapter 注销 → 新 adapter 注册留时间，
 *   避开没有 provider policy 的 NO_ADAPTER 窗口。
 * DSH 在 registerAdapter / handle.replace 时按 provider 调用并捕获本返回值，不再调用 resolveRetryPolicy。
 */
export function magpieRetryPolicyFor(route) {
  const accounts = route && Array.isArray(route.accounts) && route.accounts.length > 0 ? route.accounts.length : 1;
  const maxRetries = Math.max(MAGPIE_RETRY_MAX, accounts * MAGPIE_ATTEMPTS_PER_ACCOUNT - 1);
  return Object.freeze({
    mode: "normal",
    maxRetries,
    retryableCodes: Object.freeze([MAGPIE_STREAM_RETRY_CODE]),
    initialDelayMs: 1000,
    maxDelayMs: 4000,
    jitterRatio: 0.1,
  });
}

/**
 * 给错误打上 DSH 可重试的 MAGPIE_STREAM_RETRY 失败码（与 asContextOverflow 同一约定：own data property 的
 * error.code 与 error.failure.code 相等，DSH normalizeLlmFailure 才会保留）。
 * message 保持原错误文本（如 terminated / magpie 插件加载器已停止），DSH 重试 UI 的失败原因直接用 message。
 */
export function tagStreamRetryError(error) {
  if (!error || typeof error !== "object") return error;
  const code = MAGPIE_STREAM_RETRY_CODE;
  const message = typeof error.message === "string" && error.message.length > 0 ? error.message : "Magpie 流式请求中断";
  try {
    error.code = code;
    error.failure = Object.freeze({ message, code });
  } catch (_) { /* 不可扩展对象：按普通错误抛出，DSH 不重试（不会无限循环） */ }
  return error;
}

function safeJson(value) {
  try { return JSON.stringify(value === undefined ? "" : value); }
  catch (_) { return String(value); }
}

function hashText(text) {
  return createHash("sha1").update(String(text)).digest("hex").slice(0, 16);
}

/**
 * 一次「DSH 步骤请求」的链键：同一 session/provider/model/purpose/effort + 非 system/developer 消息计数 +
 * 最后一条 user/tool 消息指纹。
 * - DSH 整步重跑会重建同一份持久历史的请求：这些字段不变 → 命中同一条链；
 * - 新用户消息 / 工具结果 / 新会话 / 不同辅助请求 → 键不同；
 * - 仅追加 system/developer 消息（如 systemUpdates）不影响键，避免热重载/重试时误开新链导致预算放大。
 */
export function streamRetryKey(options = {}) {
  const messages = Array.isArray(options.messages) ? options.messages : [];
  let users = 0;
  let tools = 0;
  let tail = "";
  for (const m of messages) {
    if (!m || typeof m !== "object") continue;
    if (m.role === "user") users += 1;
    else if (m.role === "tool") tools += 1;
  }
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m && (m.role === "user" || m.role === "tool")) {
      tail = [m.role, m.toolCallId === undefined || m.toolCallId === null ? "" : String(m.toolCallId), safeJson(m.content)].join("|");
      break;
    }
  }
  return [
    options.sessionId === undefined || options.sessionId === null ? "" : String(options.sessionId),
    String(options.provider || ""),
    String(options.model || ""),
    options.purpose === undefined || options.purpose === null ? "" : String(options.purpose),
    options.reasoningEffort === undefined || options.reasoningEffort === null ? "" : String(options.reasoningEffort),
    users + ":" + tools,
    hashText(tail),
  ].join("|");
}

function chainMap() {
  let map = globalThis[GLOBAL_CHAIN_STORE];
  if (!(map instanceof Map)) {
    map = new Map();
    globalThis[GLOBAL_CHAIN_STORE] = map;
  }
  return map;
}

function pruneChains(map, now) {
  for (const [key, chain] of map) {
    if (!chain || typeof chain !== "object" || now - Number(chain.updatedAt || 0) > RETRY_CHAIN_TTL_MS) map.delete(key);
  }
  while (map.size > RETRY_CHAIN_MAX) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
}

/**
 * 取当前请求的链状态（不存在则新建）。状态挂在 globalThis 的 Map 上：热重载后新一代模块图仍能续跑同一链；
 * 不存 service/route 等会失效的对象，只存账号键、候选顺序、当前账号已用尝试数、已耗尽账号记录。
 */
export function acquireRetryChain(options, now = Date.now()) {
  const key = streamRetryKey(options);
  const map = chainMap();
  pruneChains(map, now);
  let chain = map.get(key);
  if (!chain) {
    chain = { key, candidates: [], index: 0, account: "", attemptsOnAccount: 0, attempts: [], createdAt: now, updatedAt: now };
    map.set(key, chain);
  }
  return chain;
}

export function saveRetryChain(chain, now = Date.now()) {
  if (!chain || typeof chain !== "object" || typeof chain.key !== "string") return;
  chain.updatedAt = now;
  const map = chainMap();
  // 重新插入保持 LRU 顺序，容量满时先淘汰最旧链。
  map.delete(chain.key);
  map.set(chain.key, chain);
  pruneChains(map, now);
}

export function clearRetryChain(key) {
  if (typeof key === "string" && key) chainMap().delete(key);
}

/** 当前进程里保留的链数量（单测/诊断用）。 */
export function streamRetryChainCount() {
  return chainMap().size;
}

/** 清空所有链状态（单测用；生产请求由 generate.js 在成功/终止时清理自己那条）。 */
export function resetStreamRetryChains() {
  chainMap().clear();
}

/**
 * 续跑时把链里存的候选账号与新一代 route 的账号列表对齐：
 * - 仍存在的账号保持原候选顺序（沿用本请求开始时的 rotating/draining/quota 候选顺序）；
 * - 新代新增的账号追加到末尾；被移除的账号跳过；
 * - 当前账号还在则保留其预算；若当前账号被移除，落到原顺序中它之后的第一个仍存在的账号并重置该账号预算。
 */
export function reconcileRetryChain(chain, route) {
  const fresh = route && Array.isArray(route.accounts) && route.accounts.length > 0
    ? route.accounts.slice()
    : (route && route.account ? [route.account] : []);
  const prior = Array.isArray(chain.candidates) ? chain.candidates.slice() : [];
  const merged = [];
  for (const a of prior) if (fresh.includes(a) && !merged.includes(a)) merged.push(a);
  for (const a of fresh) if (!merged.includes(a)) merged.push(a);
  if (merged.length === 0) merged.push(...fresh);
  const active = chain.account || prior[chain.index] || prior[0] || "";
  let index = active ? merged.indexOf(active) : -1;
  if (index < 0) {
    let fallback = -1;
    for (let i = (Number(chain.index) || 0) + 1; i < prior.length; i += 1) {
      const pos = merged.indexOf(prior[i]);
      if (pos >= 0) { fallback = pos; break; }
    }
    if (fallback < 0) fallback = 0;
    index = fallback;
    chain.attemptsOnAccount = 0;
  }
  chain.candidates = merged;
  chain.index = index;
  chain.account = merged[index] || "";
  return chain;
}
