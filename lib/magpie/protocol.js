/**
 * Wire formats for magpie provider plugins.
 *
 * DSH speaks its own StreamChunk vocabulary; a plugin's model names an AI SDK package
 * (`npm`) which picks one of three upstream protocols: Anthropic Messages,
 * OpenAI Chat Completions, OpenAI Responses. This file encodes a DSH request into
 * the chosen protocol's body and translates its SSE events back into StreamChunks.
 */
import { mapUsage } from "../capy/turn.js";

// 对齐 magpie internal/provider/plugins.go pluginProtocol：按 AI SDK 包名分协议。
//  - @ai-sdk/anthropic、@ai-sdk/google-vertex/anthropic → anthropic（Messages）
//  - @ai-sdk/openai、@ai-sdk/azure → responses（Responses）
//  - @ai-sdk/google → gemini 的 Code Assist 内层请求格式（DSH 侧暂按 responses 编码不可行，见下）
//  - 其余（@ai-sdk/openai-compatible 等）→ chat（Chat Completions）
// 以前只认 openai / responses，@ai-sdk/azure 会被当成 chat；补上。
export function protocolForNpm(npm) {
  const n = String(npm || "");
  if (n.includes("anthropic")) return "anthropic";
  if (n === "@ai-sdk/openai" || n === "@ai-sdk/azure" || n.includes("openai-responses") || n.includes("responses")) return "responses";
  return "chat";
}

function textOf(content) {
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const block of content) {
    if (!block) continue;
    if (block.type === "text") parts.push(String(block.text || ""));
  }
  return parts.join("\n");
}

function parseToolArgs(raw) {
  try {
    const value = JSON.parse(String(raw || "{}"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch (_) {
    return {};
  }
}

function dataUrl(img) {
  return "data:" + img.mediaType + ";base64," + img.data;
}

// ---- request encoders -------------------------------------------------------

function anthropicUserBlocks(content, images) {
  const out = [];
  for (const block of content || []) {
    if (!block) continue;
    if (block.type === "text") { if (block.text) out.push({ type: "text", text: block.text }); continue; }
    if (block.type === "image" && block.offloaded !== true) {
      const img = images.get(block.attachment && block.attachment.attachmentId);
      if (img) out.push({ type: "image", source: { type: "base64", media_type: img.mediaType, data: img.data } });
    }
  }
  return out;
}

export function encodeAnthropic(options, model, images) {
  const systemParts = [];
  if (typeof options.system === "string" && options.system.length > 0) systemParts.push(options.system);
  const messages = [];
  const push = (role, content) => {
    if (content.length === 0) return;
    const last = messages[messages.length - 1];
    if (last && last.role === role) last.content.push(...content);
    else messages.push({ role, content });
  };
  for (const message of options.messages || []) {
    if (!message) continue;
    if (message.role === "system") {
      const text = textOf(message.content).trim();
      if (text) systemParts.push(text);
      continue;
    }
    if (message.role === "developer") continue;
    if (message.role === "assistant") {
      const content = [];
      const replay = message.source && message.source.replayState && Array.isArray(message.source.replayState.blocks) ? message.source.replayState.blocks : null;
      const blocks = message.content || [];
      for (let i = 0; i < blocks.length; i += 1) {
        const block = blocks[i];
        if (!block) continue;
        if (block.type === "text") { if (block.text) content.push({ type: "text", text: block.text }); }
        else if (block.type === "reasoning") {
          const signature = replay && replay[i] && typeof replay[i].signature === "string" ? replay[i].signature : "";
          if (signature) content.push({ type: "thinking", thinking: block.text || "", signature });
        } else if (block.type === "tool-call") {
          content.push({ type: "tool_use", id: block.id, name: block.name, input: parseToolArgs(block.arguments) });
        }
      }
      push("assistant", content);
    } else if (message.role === "tool") {
      const inner = anthropicUserBlocks(message.content, images);
      push("user", [{ type: "tool_result", tool_use_id: message.toolCallId, content: inner.length > 0 ? inner : [{ type: "text", text: "" }], ...(message.isError ? { is_error: true } : {}) }]);
    } else {
      push("user", anthropicUserBlocks(message.content, images));
    }
  }
  const body = {
    model: model.apiId || model.id,
    max_tokens: options.maxTokens || model.maxOutput || 8192,
    messages,
    stream: true,
  };
  if (systemParts.length > 0) body.system = systemParts.join("\n\n");
  if (Array.isArray(options.tools) && options.tools.length > 0) {
    body.tools = options.tools.map((t) => ({
      name: t.name,
      description: t.description || "",
      input_schema: t.parameters && typeof t.parameters === "object" ? t.parameters : { type: "object", properties: {} },
    }));
  }
  if (options.temperature !== undefined) body.temperature = options.temperature;
  if (Array.isArray(options.stop) && options.stop.length > 0) body.stop_sequences = options.stop;
  return body;
}

export function encodeChat(options, model, images) {
  const messages = [];
  if (typeof options.system === "string" && options.system.length > 0) messages.push({ role: "system", content: options.system });
  for (const message of options.messages || []) {
    if (!message) continue;
    if (message.role === "system") {
      const text = textOf(message.content);
      if (text.trim()) messages.push({ role: "system", content: text });
      continue;
    }
    if (message.role === "developer") continue;
    if (message.role === "assistant") {
      const text = textOf(message.content);
      const calls = (message.content || []).filter((b) => b && b.type === "tool-call");
      const out = { role: "assistant", content: text || (calls.length > 0 ? null : "") };
      if (calls.length > 0) {
        out.tool_calls = calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments || "{}" } }));
      }
      messages.push(out);
      continue;
    }
    if (message.role === "tool") {
      messages.push({ role: "tool", tool_call_id: message.toolCallId, content: textOf(message.content) });
      continue;
    }
    const parts = [];
    let hasImage = false;
    for (const block of message.content || []) {
      if (!block) continue;
      if (block.type === "text") { if (block.text) parts.push({ type: "text", text: block.text }); }
      else if (block.type === "image" && block.offloaded !== true) {
        const img = images.get(block.attachment && block.attachment.attachmentId);
        if (img) { hasImage = true; parts.push({ type: "image_url", image_url: { url: dataUrl(img) } }); }
      }
    }
    if (hasImage) messages.push({ role: "user", content: parts });
    else messages.push({ role: "user", content: parts.map((p) => p.text).filter(Boolean).join("\n") });
  }
  const body = { model: model.apiId || model.id, messages, stream: true, stream_options: { include_usage: true } };
  if (Array.isArray(options.tools) && options.tools.length > 0) {
    body.tools = options.tools.map((t) => ({
      type: "function",
      function: { name: t.name, description: t.description || "", parameters: t.parameters && typeof t.parameters === "object" ? t.parameters : { type: "object", properties: {} } },
    }));
  }
  if (options.temperature !== undefined) body.temperature = options.temperature;
  if (options.maxTokens) body.max_tokens = options.maxTokens;
  if (Array.isArray(options.stop) && options.stop.length > 0) body.stop = options.stop;
  return body;
}

export function encodeResponses(options, model, images) {
  const systemParts = [];
  if (typeof options.system === "string" && options.system.length > 0) systemParts.push(options.system);
  const input = [];
  for (const message of options.messages || []) {
    if (!message) continue;
    if (message.role === "system") { const text = textOf(message.content).trim(); if (text) systemParts.push(text); continue; }
    if (message.role === "developer") continue;
    if (message.role === "user") {
      const content = [];
      for (const block of message.content || []) {
        if (!block) continue;
        if (block.type === "text") { if (block.text) content.push({ type: "input_text", text: block.text }); }
        else if (block.type === "image" && block.offloaded !== true) {
          const img = images.get(block.attachment && block.attachment.attachmentId);
          if (img) content.push({ type: "input_image", image_url: dataUrl(img) });
        }
      }
      if (content.length > 0) input.push({ type: "message", role: "user", content });
      continue;
    }
    if (message.role === "assistant") {
      const texts = (message.content || []).filter((b) => b && b.type === "text" && b.text).map((b) => b.text);
      if (texts.length > 0) input.push({ type: "message", role: "assistant", content: texts.map((text) => ({ type: "output_text", text })) });
      for (const block of message.content || []) {
        if (block && block.type === "tool-call") input.push({ type: "function_call", call_id: block.id, name: block.name, arguments: block.arguments || "{}" });
      }
      continue;
    }
    if (message.role === "tool") {
      input.push({ type: "function_call_output", call_id: message.toolCallId, output: textOf(message.content) });
    }
  }
  const body = { model: model.apiId || model.id, input, stream: true };
  if (systemParts.length > 0) body.instructions = systemParts.join("\n\n");
  if (Array.isArray(options.tools) && options.tools.length > 0) {
    body.tools = options.tools.map((t) => ({
      type: "function", name: t.name, description: t.description || "",
      parameters: t.parameters && typeof t.parameters === "object" ? t.parameters : { type: "object", properties: {} },
    }));
  }
  if (options.temperature !== undefined) body.temperature = options.temperature;
  if (options.maxTokens) body.max_output_tokens = options.maxTokens;
  if (Array.isArray(options.stop) && options.stop.length > 0) body.stop = options.stop;
  return body;
}

export function encodeRequest(protocol, options, model, images) {
  if (protocol === "anthropic") return encodeAnthropic(options, model, images);
  if (protocol === "responses") return encodeResponses(options, model, images);
  return encodeChat(options, model, images);
}

// ---- SSE --------------------------------------------------------------------

/** Split a byte stream into Server-Sent Events: { event, data } with data joined by newlines. */
export async function* sseEvents(chunks) {
  const decoder = new TextDecoder();
  let buffer = "";
  let event = "";
  let data = [];
  const consume = (line) => {
    if (line === "") {
      if (data.length > 0) return { event: event || "message", data: data.join("\n") };
      event = "";
      data = [];
      return null;
    }
    if (line.startsWith(":")) return null;
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) {
      let value = line.slice(5);
      if (value.startsWith(" ")) value = value.slice(1);
      data.push(value);
    }
    return null;
  };
  for await (const chunk of chunks) {
    buffer += decoder.decode(chunk, { stream: true });
    let cut;
    while ((cut = buffer.indexOf("\n")) >= 0) {
      let line = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      const out = consume(line);
      if (out) { yield out; event = ""; data = []; }
    }
  }
  buffer += decoder.decode();
  if (buffer.length > 0) {
    let line = buffer.endsWith("\r") ? buffer.slice(0, -1) : buffer;
    consume(line);
  }
  if (data.length > 0) yield { event: event || "message", data: data.join("\n") };
}

// ---- translators ------------------------------------------------------------

function* closeSimpleBlock(current) {
  if (!current) return;
  yield { type: "block-end", index: current.index, block: current.type === "text" ? { type: "text", text: current.text } : { type: "reasoning", text: current.text } };
}

async function* anthropicChunks(events) {
  const blocks = new Map();
  const replayBlocks = [];
  let next = 0;
  const usage = {};
  let stop = null;
  const finishBlock = function* (block) {
    if (!block || block.closed || !block.type) return;
    block.closed = true;
    let content;
    if (block.type === "text") content = { type: "text", text: block.text };
    else if (block.type === "reasoning") content = { type: "reasoning", text: block.text };
    else if (block.type === "tool-call") content = { type: "tool-call", id: block.id, name: block.name, arguments: block.json || JSON.stringify(block.input || {}) };
    else return;
    yield { type: "block-end", index: block.index, block: content };
  };
  for await (const ev of events) {
    let data;
    try { data = JSON.parse(ev.data); } catch (_) { continue; }
    const type = data.type || ev.event;
    if (type === "message_start") {
      const u = data.message && data.message.usage;
      if (u && typeof u === "object") Object.assign(usage, u);
      continue;
    }
    if (type === "content_block_start") {
      const cb = data.content_block || {};
      const kind = cb.type === "thinking" ? "reasoning" : cb.type === "tool_use" ? "tool-call" : cb.type === "text" ? "text" : null;
      if (kind === null) { blocks.set(data.index, { skip: true }); continue; }
      const block = { index: next++, type: kind, text: "", id: cb.id, name: cb.name, json: "", signature: "", input: cb.input, closed: false };
      blocks.set(data.index, block);
      replayBlocks.push(kind === "reasoning" ? { signature: "" } : {});
      yield { type: "block-start", index: block.index, blockType: kind };
      if (kind === "text" || kind === "reasoning") {
        const initial = kind === "text" ? cb.text : cb.thinking;
        if (typeof initial === "string" && initial.length > 0) {
          block.text += initial;
          yield { type: kind === "text" ? "text-delta" : "reasoning-delta", index: block.index, text: initial };
        }
      } else if (kind === "tool-call") {
        if (!block.id) block.id = "call_" + block.index;
        if (!block.name) block.name = "";
        yield { type: "tool-call-delta", index: block.index, id: block.id, name: block.name, argumentsDelta: "" };
        if (cb.input && typeof cb.input === "object" && Object.keys(cb.input).length > 0) block.json = JSON.stringify(cb.input);
      }
      continue;
    }
    if (type === "content_block_delta") {
      const block = blocks.get(data.index);
      if (!block || block.skip) continue;
      const d = data.delta || {};
      if (d.type === "text_delta" && block.type === "text") { const t = String(d.text || ""); block.text += t; yield { type: "text-delta", index: block.index, text: t }; }
      else if (d.type === "thinking_delta" && block.type === "reasoning") { const t = String(d.thinking || ""); block.text += t; yield { type: "reasoning-delta", index: block.index, text: t }; }
      else if (d.type === "signature_delta") { block.signature += String(d.signature || ""); replayBlocks[block.index] = { signature: block.signature }; }
      else if (d.type === "input_json_delta" && block.type === "tool-call") { const t = String(d.partial_json || ""); block.json += t; yield { type: "tool-call-delta", index: block.index, id: block.id, argumentsDelta: t }; }
      continue;
    }
    if (type === "content_block_stop") { const block = blocks.get(data.index); if (block && !block.skip) yield* finishBlock(block); continue; }
    if (type === "message_delta") { if (data.delta && data.delta.stop_reason) stop = data.delta.stop_reason; if (data.usage && typeof data.usage === "object") Object.assign(usage, data.usage); continue; }
    if (type === "error") { throw new Error((data.error && data.error.message) || "上游返回错误"); }
  }
  for (const block of [...blocks.values()].sort((a, b) => a.index - b.index)) { if (block && !block.skip) yield* finishBlock(block); }
  const mapped = mapUsage(usage);
  if (mapped) yield { type: "usage", usage: mapped };
  const reason = stop === "tool_use" ? { kind: "tool-calls" } : stop === "max_tokens" ? { kind: "max-tokens" } : { kind: "stop" };
  yield { type: "finish", reason, replayState: { response: { stop }, blocks: replayBlocks } };
}

async function* chatChunks(events) {
  let next = 0;
  let current = null;
  const toolBlocks = new Map();
  let finishReason = null;
  let usageRaw = null;
  const closeCurrent = function* () {
    if (!current) return;
    const c = current; current = null;
    yield { type: "block-end", index: c.index, block: c.type === "text" ? { type: "text", text: c.text } : { type: "reasoning", text: c.text } };
  };
  const ensure = function* (type) {
    if (current && current.type !== type) yield* closeCurrent();
    if (!current) { current = { index: next++, type, text: "" }; yield { type: "block-start", index: current.index, blockType: type }; }
  };
  for await (const ev of events) {
    const raw = ev.data;
    if (raw === "[DONE]") break;
    let j; try { j = JSON.parse(raw); } catch (_) { continue; }
    if (j.error) throw new Error((j.error && j.error.message) || JSON.stringify(j.error));
    if (j.usage) usageRaw = j.usage;
    const choice = j.choices && j.choices[0];
    if (!choice) continue;
    const d = choice.delta || {};
    const reasoning = typeof d.reasoning_content === "string" ? d.reasoning_content : typeof d.reasoning === "string" ? d.reasoning : "";
    if (reasoning.length > 0) { yield* ensure("reasoning"); current.text += reasoning; yield { type: "reasoning-delta", index: current.index, text: reasoning }; }
    if (typeof d.content === "string" && d.content.length > 0) { yield* ensure("text"); current.text += d.content; yield { type: "text-delta", index: current.index, text: d.content }; }
    if (Array.isArray(d.tool_calls)) {
      for (const tc of d.tool_calls) {
        const k = tc.index === undefined ? 0 : tc.index;
        let tb = toolBlocks.get(k);
        if (!tb) {
          yield* closeCurrent();
          tb = { index: next++, id: tc.id || ("call_" + k + "_" + Date.now()), name: (tc.function && tc.function.name) || "", args: "" };
          toolBlocks.set(k, tb);
          yield { type: "block-start", index: tb.index, blockType: "tool-call" };
          yield { type: "tool-call-delta", index: tb.index, id: tb.id, name: tb.name, argumentsDelta: "" };
        }
        if (tc.function && tc.function.name && !tb.name) tb.name = tc.function.name;
        const delta = tc.function && tc.function.arguments;
        if (typeof delta === "string" && delta.length > 0) { tb.args += delta; yield { type: "tool-call-delta", index: tb.index, id: tb.id, argumentsDelta: delta }; }
      }
    }
    if (choice.finish_reason) finishReason = choice.finish_reason;
  }
  yield* closeCurrent();
  for (const tb of [...toolBlocks.values()].sort((a, b) => a.index - b.index)) {
    yield { type: "block-end", index: tb.index, block: { type: "tool-call", id: tb.id, name: tb.name, arguments: tb.args || "{}" } };
  }
  const mapped = usageRaw ? mapUsage(usageRaw) : null;
  if (mapped) yield { type: "usage", usage: mapped };
  const kind = finishReason === "tool_calls" ? "tool-calls" : finishReason === "length" ? "max-tokens" : (toolBlocks.size > 0 ? "tool-calls" : "stop");
  yield { type: "finish", reason: { kind } };
}

function responsesUsage(u) {
  if (!u || typeof u !== "object") return null;
  const input = Number(u.input_tokens) || 0;
  const cached = Number(u.input_tokens_details && u.input_tokens_details.cached_tokens) || 0;
  const output = Number(u.output_tokens) || 0;
  const reasoning = Number(u.output_tokens_details && u.output_tokens_details.reasoning_tokens) || 0;
  const total = typeof u.total_tokens === "number" ? u.total_tokens : input + output;
  const out = { inputTokens: Math.max(0, input - cached), outputTokens: output, totalTokens: total };
  if (cached > 0) out.cacheReadTokens = cached;
  if (reasoning > 0) out.reasoningTokens = reasoning;
  return out;
}

async function* responsesChunks(events) {
  let next = 0;
  let current = null;
  const calls = new Map();
  let usageRaw = null;
  let incomplete = null;
  const closeCurrent = function* () {
    if (!current) return;
    const c = current; current = null;
    yield { type: "block-end", index: c.index, block: c.type === "text" ? { type: "text", text: c.text } : { type: "reasoning", text: c.text } };
  };
  const ensure = function* (type) {
    if (current && current.type !== type) yield* closeCurrent();
    if (!current) { current = { index: next++, type, text: "" }; yield { type: "block-start", index: current.index, blockType: type }; }
  };
  for await (const ev of events) {
    let j; try { j = JSON.parse(ev.data); } catch (_) { continue; }
    const type = j.type || ev.event;
    if (type === "response.output_item.added") {
      const item = j.item || {};
      if (item.type === "function_call") {
        yield* closeCurrent();
        const tb = { index: next++, id: item.call_id || item.id || ("call_" + next), name: item.name || "", args: "", done: false };
        calls.set(item.id || item.call_id, tb);
        yield { type: "block-start", index: tb.index, blockType: "tool-call" };
        yield { type: "tool-call-delta", index: tb.index, id: tb.id, name: tb.name, argumentsDelta: "" };
      }
      continue;
    }
    if (type === "response.output_text.delta") { yield* ensure("text"); const d = String(j.delta || ""); current.text += d; yield { type: "text-delta", index: current.index, text: d }; continue; }
    if (type === "response.reasoning_summary_text.delta" || type === "response.reasoning_text.delta") { yield* ensure("reasoning"); const d = String(j.delta || ""); current.text += d; yield { type: "reasoning-delta", index: current.index, text: d }; continue; }
    if (type === "response.function_call_arguments.delta") { const tb = calls.get(j.item_id); if (tb) { const d = String(j.delta || ""); tb.args += d; yield { type: "tool-call-delta", index: tb.index, id: tb.id, argumentsDelta: d }; } continue; }
    if (type === "response.output_item.done") {
      const item = j.item || {};
      if (item.type === "function_call") {
        const tb = calls.get(item.id || item.call_id) || [...calls.values()].find((x) => x.id === item.call_id);
        if (tb && !tb.done) { tb.done = true; if (!tb.args && typeof item.arguments === "string") tb.args = item.arguments; yield { type: "block-end", index: tb.index, block: { type: "tool-call", id: tb.id, name: tb.name, arguments: tb.args || "{}" } }; }
      } else if (item.type === "message" || item.type === "reasoning") { yield* closeCurrent(); }
      continue;
    }
    if (type === "response.completed" || type === "response.incomplete" || type === "response.failed") {
      const resp = j.response || {};
      if (resp.usage) usageRaw = resp.usage;
      if (type === "response.incomplete") incomplete = resp.incomplete_details || {};
      if (type === "response.failed") throw new Error((resp.error && resp.error.message) || "Responses 请求失败");
      continue;
    }
    if (type === "error") throw new Error(j.message || (j.error && j.error.message) || "上游返回错误");
  }
  yield* closeCurrent();
  for (const tb of [...calls.values()].sort((a, b) => a.index - b.index)) {
    if (tb.done) continue;
    tb.done = true;
    yield { type: "block-end", index: tb.index, block: { type: "tool-call", id: tb.id, name: tb.name, arguments: tb.args || "{}" } };
  }
  const usage = responsesUsage(usageRaw);
  if (usage) yield { type: "usage", usage };
  let kind = calls.size > 0 ? "tool-calls" : "stop";
  if (incomplete && incomplete.reason === "max_output_tokens") kind = "max-tokens";
  yield { type: "finish", reason: { kind } };
}

/** Translate an upstream SSE byte stream (or any chunk iterable) into DSH StreamChunks. */
export async function* translateStream(protocol, chunks) {
  const events = sseEvents(chunks);
  if (protocol === "anthropic") yield* anthropicChunks(events);
  else if (protocol === "responses") yield* responsesChunks(events);
  else yield* chatChunks(events);
}