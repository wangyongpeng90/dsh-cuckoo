import { ulid } from "./ids.js";

const WS_URL = "wss://realtime-production.cloud.capy.ai/realtime";
const AUTH_DELAY_MS = 400;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Pull the growing "text" field out of a partially streamed JSON argument string. */
export function partialJsonText(raw) {
  const key = raw.search(/"text"\s*:\s*"/);
  if (key === -1) return "";
  let i = raw.indexOf("\"", raw.indexOf(":", key) + 1);
  if (i === -1) return "";
  i += 1;
  let out = "";
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === "\\") {
      const next = raw[i + 1];
      if (next === undefined) break;
      if (next === "n") out += "\n";
      else if (next === "t") out += "\t";
      else if (next === "r") out += "\r";
      else if (next === "u") {
        const hex = raw.slice(i + 2, i + 6);
        if (hex.length < 4) break;
        out += String.fromCharCode(parseInt(hex, 16));
        i += 6;
        continue;
      } else out += next;
      i += 2;
      continue;
    }
    if (ch === "\"") break;
    out += ch;
    i += 1;
  }
  return out;
}

const USAGE_KEYS = {
  input: ["inputTokens", "input_tokens", "promptTokens", "prompt_tokens"],
  output: ["outputTokens", "output_tokens", "completionTokens", "completion_tokens"],
  total: ["totalTokens", "total_tokens"],
  // 注意：不要在这里直接放 cache_read_input_tokens 之类「可能是 0」的键做 first-present。
  // WorkBuddy 原始 usage 同时带 prompt_tokens_details.cached_tokens（真实命中）、prompt_cache_hit_tokens（真实命中）
  // 和 cache_read_input_tokens: 0（未使用 Anthropic 命名）；先到先得会把真实缓存命中读成 0。
};

// 缓存读/写与 reasoning 不放在 USAGE_KEYS 里走 first-present：见 mapUsage 里的 pickPositive 候选表。

/** Prompt-token totals from OpenAI-style backends include the cached share. */
const CACHE_INCLUSIVE_INPUT = ["promptTokens", "prompt_tokens"];

const CHARS_PER_TOKEN = 3;

function count(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function pick(source, keys) {
  for (const key of keys) {
    const value = source[key];
    if (count(value)) return { key, value };
  }
  return null;
}

/**
 * 取第一个为正数的候选；都缺失或为 0 时，只要有候选字段存在就返回 0（保留「已报告、确实没有」）。
 * 用于缓存读写：不同上游把同一个数放在不同命名下，且会同时带上别家命名的 0 占位。
 */
function pickPositive(candidates) {
  let presentZero = false;
  for (const [source, key] of candidates) {
    if (!source || typeof source !== "object") continue;
    const value = source[key];
    if (!count(value)) continue;
    if (value > 0) return { key, value };
    presentZero = true;
  }
  return presentZero ? { key: "zero", value: 0 } : null;
}

function estimateTokens(text) {
  const chars = String(text || "").length;
  return chars === 0 ? 0 : Math.ceil(chars / CHARS_PER_TOKEN);
}

/**
 * Normalize a backend's usage report into DSH's TokenUsage.
 * capy sends camelCase, the Cuko API specification uses snake_case; both are accepted.
 * DSH keeps uncached input separate, so a prompt total that includes the cached share is split.
 */
export function mapUsage(raw, fallback) {
  const usage = raw && typeof raw === "object" ? raw : {};
  // 两套 details 都要看：OpenAI Responses 的 input_tokens_details.cached_tokens，与 Chat Completions 的
  // prompt_tokens_details.cached_tokens / cache_write_tokens。以前只挑第一个存在的对象，另一边就丢了。
  const promptDetails = [usage.prompt_tokens_details, usage.input_tokens_details]
    .filter((value) => value && typeof value === "object");
  const completionDetails = [usage.completion_tokens_details, usage.output_tokens_details]
    .filter((value) => value && typeof value === "object");
  // details 里的字段覆盖顶层同名键：顶层同名键可能是别家命名的 0 占位（WorkBuddy 的顶层 cached_tokens: 0），
  // details 才是 OpenAI 口径的权威值。缓存字段另有 pickPositive 显式排序，不依赖这里的合并顺序。
  const source = Object.assign({}, usage, ...promptDetails);

  const inputHit = pick(source, USAGE_KEYS.input);
  const outputHit = pick(source, USAGE_KEYS.output);
  if (inputHit === null && outputHit === null) {
    if (!fallback) return null;
    const inputTokens = estimateTokens(fallback.inputText);
    const outputTokens = estimateTokens(fallback.outputText);
    if (inputTokens === 0 && outputTokens === 0) return null;
    return { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens, estimated: true };
  }

  // 缓存命中/写入按「正数优先」在所有命名里找：WorkBuddy 的原始 usage 同时给
  // prompt_tokens_details.cached_tokens = prompt_cache_hit_tokens = 346624（真实命中）和 cache_read_input_tokens: 0（占位）。
  // 旧写法取第一个存在的键（cache_read_input_tokens: 0）→ 缓存命中永远显示 0、命中率错误、未缓存 input 被显示成整个 prompt。
  // 注意：旧口径 inputTokens 仍保留了完整 prompt_tokens，所以 DSH 的 pressureTokens（input + cacheRead + cacheWrite）
  // 修复前后都是完整 prompt 大小；本修复不改变上下文压力总和，只纠正各分桶与 reasoning 的归属。
  const cacheRead = pickPositive([
    ...promptDetails.map((d) => [d, "cached_tokens"]),
    [usage, "prompt_cache_hit_tokens"],
    [usage, "cacheReadTokens"],
    [usage, "cache_read_input_tokens"],
    [usage, "cache_read_tokens"],
    [usage, "num_cached_tokens"],
    [usage, "cached_tokens"],
  ]);
  const cacheWrite = pickPositive([
    ...promptDetails.map((d) => [d, "cache_write_tokens"]),
    [usage, "cacheWriteTokens"],
    [usage, "cache_creation_input_tokens"],
    [usage, "cache_write_tokens"],
    [usage, "prompt_cache_write_tokens"],
  ]);
  // reasoning 在 completion_tokens_details / output_tokens_details 里（嵌套），顶层 reasoning_tokens 是 Copilot 口径的备选。
  const reasoning = pickPositive([
    ...completionDetails.map((d) => [d, "reasoning_tokens"]),
    [usage, "reasoningTokens"],
    [usage, "reasoning_tokens"],
    [usage, "completion_thinking_tokens"],
  ]);

  const inputKey = inputHit === null ? "" : inputHit.key;
  const promptTotal = inputHit === null ? 0 : inputHit.value;
  const cachedIn = cacheRead === null ? 0 : cacheRead.value;
  const cachedOut = cacheWrite === null ? 0 : cacheWrite.value;
  // 同一个 input 计数在不同协议里口径不同：
  // - prompt_tokens / promptTokens（OpenAI Chat、DeepSeek、WorkBuddy、中转的 Anthropic 命名）含缓存份额，要减掉缓存读/写；
  // - inputTokens（capy、Cuko API）本来就只算未缓存部分，原样保留；
  // - input_tokens 看缓存字段来自哪套命名：带 input_tokens_details.cached_tokens 等 OpenAI 命名（Responses）时含缓存；
  //   带 cache_read_input_tokens / cache_creation_input_tokens（Anthropic 原生）时只是未缓存部分，不能再减。
  const anthropicNames = cacheRead !== null && cacheRead.key === "cache_read_input_tokens";
  const openaiInput = CACHE_INCLUSIVE_INPUT.includes(inputKey)
    || (inputKey === "input_tokens" && cacheRead !== null && !anthropicNames && cacheRead.key !== "cacheReadTokens");
  // 有的中转在 prompt_tokens 里只给未缓存部分、另列缓存：此时 prompt_tokens 小于缓存读+写，就不减
  // （同 magpie gateway cUsage.counted 的 whole 判定）。
  const whole = openaiInput && promptTotal >= cachedIn + cachedOut;
  const inputTokens = whole ? promptTotal - cachedIn - cachedOut : promptTotal;
  const outputTokens = outputHit === null ? 0 : outputHit.value;
  const partsTotal = inputTokens + cachedIn + cachedOut + outputTokens;
  const reportedTotal = pick(source, USAGE_KEYS.total);
  // DSH 的 normalizeUsage 对带 cacheRead + cacheWrite 的 usage 要求 totalTokens - outputTokens 恰好等于
  // inputTokens + cacheRead + cacheWrite（见 dsh-token-meter turn-usage.js），否则整条 usage 被丢弃、界面不显示。
  // 所以：只有「没同时给出两种缓存」且上游 total 不小于各项之和」才采用上游 total；其余一律用自算和。
  const bothCaches = cacheRead !== null && cacheWrite !== null;
  const usableReported = reportedTotal !== null && reportedTotal.value >= partsTotal && (!bothCaches || reportedTotal.value === partsTotal);
  const totalTokens = usableReported ? reportedTotal.value : partsTotal;

  const mapped = { inputTokens, outputTokens, totalTokens };
  if (cacheRead !== null) mapped.cacheReadTokens = cachedIn;
  if (cacheWrite !== null) mapped.cacheWriteTokens = cachedOut;
  if (reasoning !== null) mapped.reasoningTokens = reasoning.value;
  return mapped;
}

function connectOnce(WS, timeoutMs) {
  return new Promise((resolve, reject) => {
    const sock = new WS(WS_URL);
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { sock.close(); } catch (_) { /* ignore */ }
      reject(new Error("WS 连接超时"));
    }, timeoutMs);
    sock.addEventListener("open", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(sock);
    });
    sock.addEventListener("error", (event) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error("WS 连接失败：" + String(event && event.message ? event.message : "未知")));
    });
    sock.addEventListener("close", (event) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error("WS 握手被关闭 code=" + String(event && event.code)));
    });
  });
}

/**
 * Run one jam turn over capy's realtime channel.
 *
 * The assistant text arrives twice: streamed as text-delta for ordinary
 * answers, and (for the jam agent's message_user tool) as partial JSON inside
 * tool-input-delta. Both are folded into one growing string, so the caller sees
 * each character once.
 */
export async function* runTurn(deps) {
  const { token, orgId, jamId, send, text } = deps;
  const timeoutMs = deps.timeoutMs && deps.timeoutMs > 0 ? deps.timeoutMs : 600000;
  const stallMs = deps.stallMs && deps.stallMs > 0 ? deps.stallMs : 45000;
  const signal = deps.signal;
  const WS = globalThis.WebSocket;
  if (!WS) {
    yield { type: "error", message: "当前 Node 没有 WebSocket 全局对象" };
    return;
  }

  const queue = [];
  let notify = null;
  let closed = false;
  const push = (item) => {
    queue.push(item);
    if (notify) { notify(); notify = null; }
  };

  let ws = null;
  let lastError = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try { ws = await connectOnce(WS, 15000); break; }
    catch (error) {
      lastError = error;
      if (attempt < 3) await sleep(600 * attempt);
    }
  }
  if (ws === null) {
    yield { type: "error", message: String(lastError && lastError.message ? lastError.message : "WS 连接失败") };
    return;
  }

  const argsRaw = new Map();
  ws.addEventListener("message", (event) => {
    let msg = null;
    try { msg = JSON.parse(String(event.data)); } catch (_) { return; }
    if (msg.type !== "delta") return;
    if (msg.jamId !== undefined && msg.jamId !== jamId) return;
    const delta = msg.delta;
    if (!delta || !delta.type) return;
    if (delta.type === "llm-event") push({ kind: "llm", event: delta.event });
    else if (delta.type === "compaction-start") push({ kind: "compacted" });
    else if (delta.type === "turn-end") push({ kind: "turn-end" });
    else if (delta.type === "run-end") push({ kind: "run-end" });
  });
  ws.addEventListener("close", () => { closed = true; push({ kind: "closed" }); });
  ws.addEventListener("error", () => { closed = true; push({ kind: "closed" }); });

  ws.send(JSON.stringify({ type: "auth", token }));
  await sleep(AUTH_DELAY_MS);
  ws.send(JSON.stringify({ type: "subscribe", scopes: ["org:" + orgId, "jam:" + jamId] }));

  let sendError = null;
  try { await send(jamId, text); } catch (error) { sendError = error; }

  const startedAt = Date.now();
  let emitted = "";
  let textStreamed = "";
  let usage = null;
  let lastActivityAt = Date.now();
  let endedAt = 0;
  let sawLlm = false;
  let lastTool = "";

  try {
    while (true) {
      if (signal && signal.aborted) { yield { type: "aborted" }; return; }
      if (Date.now() - startedAt > timeoutMs) { yield { type: "error", message: "等待 capy 响应超时" }; return; }

      if (queue.length === 0) {
        const grace = emitted.length > 0 ? 2000 : lastTool === "end_turn" ? 2000 : 30000;
        if (endedAt > 0 && Date.now() - lastActivityAt > grace) break;
        if (Date.now() - lastActivityAt > stallMs) {
          if (emitted.length > 0) break;
          yield { type: "error", message: "capy 超过 " + Math.round(stallMs / 1000) + " 秒没有响应" + (sendError ? ("：" + String(sendError.message || sendError)) : "") };
          return;
        }
        if (closed) { yield { type: "error", message: "capy 实时通道已断开" }; return; }
        await Promise.race([new Promise((resolve) => { notify = resolve; }), sleep(1000)]);
        continue;
      }

      const item = queue.shift();
      lastActivityAt = Date.now();
      if (item.kind === "compacted") {
        yield { type: "compacted" };
        continue;
      }
      if (item.kind === "llm") {
        const ev = item.event || {};
        sawLlm = true;
        if (ev.type === "reasoning-delta" && typeof ev.text === "string" && ev.text.length > 0) {
          yield { type: "think", text: ev.text };
        } else if (ev.type === "text-delta" && ev.text) {
          textStreamed += ev.text;
          emitted += ev.text;
          yield { type: "delta", text: ev.text };
        } else if (ev.type === "tool-input-delta" && ev.name === "message_user" && textStreamed.length === 0) {
          const raw = (argsRaw.get(ev.id) || "") + (ev.text || "");
          argsRaw.set(ev.id, raw);
          const current = partialJsonText(raw);
          if (current.length > emitted.length && current.indexOf(emitted) === 0) {
            const chunk = current.slice(emitted.length);
            emitted = current;
            yield { type: "delta", text: chunk };
          }
        } else if (ev.type === "tool-call") {
          lastTool = ev.name || "?";
          const final = ev.input && typeof ev.input.text === "string" ? ev.input.text : "";
          if (lastTool === "message_user" && textStreamed.length === 0 && final !== emitted) {
            if (final.indexOf(emitted) === 0) yield { type: "delta", text: final.slice(emitted.length) };
            emitted = final;
          }
        } else if (ev.type === "finish") {
          if (ev.usage) usage = ev.usage;
          endedAt = Date.now();
        }
      } else if (item.kind === "turn-end" || item.kind === "run-end") {
        if (!sawLlm) continue;
        if (endedAt === 0) endedAt = Date.now();
      } else if (item.kind === "closed") {
        if (emitted.length > 0) break;
        yield { type: "error", message: "capy 实时通道已断开" };
        return;
      }
    }
  } finally {
    try { ws.close(); } catch (_) { /* ignore */ }
  }

  yield { type: "done", text: emitted, usage };
}

export function newJamId() {
  return "jam_" + ulid();
}

export function newRequestId() {
  return ulid();
}
