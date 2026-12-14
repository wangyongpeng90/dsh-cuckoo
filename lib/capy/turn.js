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
  cacheRead: ["cacheReadTokens", "cache_read_input_tokens", "cache_read_tokens", "cached_tokens"],
  cacheWrite: ["cacheWriteTokens", "cache_creation_input_tokens", "cache_write_tokens"],
  reasoning: ["reasoningTokens", "reasoning_tokens"],
};

/** Prompt-token totals from OpenAI-style backends include the cached share. */
const CACHE_INCLUSIVE_INPUT = ["promptTokens", "prompt_tokens"];

const CHARS_PER_TOKEN = 3;

function pick(source, keys) {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) return { key, value };
  }
  return null;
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
  const nested = [usage.prompt_tokens_details, usage.input_tokens_details]
    .find((value) => value && typeof value === "object");
  const source = nested ? { ...nested, ...usage } : usage;

  const inputHit = pick(source, USAGE_KEYS.input);
  const outputHit = pick(source, USAGE_KEYS.output);
  if (inputHit === null && outputHit === null) {
    if (!fallback) return null;
    const inputTokens = estimateTokens(fallback.inputText);
    const outputTokens = estimateTokens(fallback.outputText);
    if (inputTokens === 0 && outputTokens === 0) return null;
    return { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens, estimated: true };
  }

  const cacheRead = pick(source, USAGE_KEYS.cacheRead);
  const cacheWrite = pick(source, USAGE_KEYS.cacheWrite);
  const reasoning = pick(source, USAGE_KEYS.reasoning);
  const inclusive = CACHE_INCLUSIVE_INPUT.includes(inputHit === null ? "" : inputHit.key);
  let inputTokens = inputHit === null ? 0 : inputHit.value;
  if (inclusive && cacheRead !== null) inputTokens = Math.max(0, inputTokens - cacheRead.value);
  const outputTokens = outputHit === null ? 0 : outputHit.value;
  const cachedIn = cacheRead === null ? 0 : cacheRead.value;
  const cachedOut = cacheWrite === null ? 0 : cacheWrite.value;
  const reportedTotal = pick(source, USAGE_KEYS.total);

  const mapped = {
    inputTokens,
    outputTokens,
    totalTokens: reportedTotal === null ? inputTokens + cachedIn + cachedOut + outputTokens : reportedTotal.value,
  };
  if (cacheRead !== null) mapped.cacheReadTokens = cacheRead.value;
  if (cacheWrite !== null) mapped.cacheWriteTokens = cacheWrite.value;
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
