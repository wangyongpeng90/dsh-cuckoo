import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { dataDir } from "../store.js";
import { proxyUrl } from "../settings.js";
import { httpText, stageBody } from "../net.js";

/**
 * The anonymous free-tier channel.
 *
 * No credential is sent at all: the gateway admits a free-model request when the
 * shape matches what the official client sends, and rejects everything else with
 * 403 FreeTierError. The shape is streamed, carries a tool named read, and uses
 * a canonical ses_ session header. See docs/requirements/261214-n0bvqz.
 */
export const CHAT_URL = "https://opencode.ai/inference/v1/chat/completions";
export const MODELS_URL = "https://opencode.ai/inference/v1/models";
export const CLIENT_UA = "opencode/latest/2.0.29/cli";

const FALLBACK_MODELS = [
  { id: "deepseek-v4.1-flash-free", name: "DeepSeek V4.1 Flash" },
  { id: "big-pickle", name: "Big Pickle" },
  { id: "flint-v1.1-free", name: "Flint v1.1" },
  { id: "hy4-flash-free", name: "HY4 Flash" },
  { id: "iceman-free", name: "Iceman" },
  { id: "mimo-v2.6-flash-free", name: "MiMo v2.6 Flash" },
  { id: "muse-ember-1.1-free", name: "Muse Ember 1.1" },
  { id: "nemotron-3.5-lightning-free", name: "Nemotron 3.5 Lightning" },
  { id: "nemotron-3.5-super-vl-free", name: "Nemotron 3.5 Super VL" },
  { id: "subq-savant-1.4-free", name: "SubQ Savant 1.4" },
  { id: "tidepool-alpha-free", name: "Tidepool Alpha" },
];

/** "-free" is the gateway's own marker for the zero-cost tier. */
export function isFreeModel(id) {
  const text = String(id || "");
  return text === "big-pickle" || /-free$/.test(text);
}

export function modelLabel(id) {
  const head = String(id || "").replace(/-free$/, "");
  if (head === "big-pickle") return "Big Pickle";
  return head
    .split("-")
    .map((part) => (part.length === 0 ? part : part[0].toUpperCase() + part.slice(1)))
    .join(" ");
}

function modelsFile() {
  return path.join(dataDir(), "opencode-models.json");
}

export function readModels() {
  try {
    const raw = JSON.parse(fs.readFileSync(modelsFile(), "utf8"));
    const list = Array.isArray(raw && raw.models) ? raw.models : [];
    const clean = list.filter((entry) => entry && typeof entry.id === "string");
    if (clean.length > 0) return clean;
  } catch (_) {
    /* no cache yet */
  }
  return FALLBACK_MODELS.slice();
}

function writeModels(models) {
  fs.mkdirSync(dataDir(), { recursive: true });
  fs.writeFileSync(modelsFile(), JSON.stringify({ at: new Date().toISOString(), models }, null, 2), "utf8");
  return models;
}

/** The public model catalog needs no key; only the free tier is kept. */
export async function refreshModels() {
  const res = await httpText("GET", MODELS_URL, { accept: "application/json" }, undefined, {
    timeoutMs: 20000,
    proxy: proxyUrl(),
  });
  if (res.status !== 200) throw new Error("OpenCode 模型清单返回 HTTP " + res.status);
  let parsed;
  try {
    parsed = JSON.parse(res.text);
  } catch (_) {
    throw new Error("OpenCode 模型清单无法解析");
  }
  const list = (Array.isArray(parsed && parsed.data) ? parsed.data : [])
    .map((entry) => (entry && typeof entry.id === "string" ? entry.id : ""))
    .filter((id) => id.length > 0 && isFreeModel(id))
    .map((id) => ({ id, name: modelLabel(id) }));
  if (list.length === 0) throw new Error("OpenCode 网关没有返回可用的免费模型");
  return writeModels(list);
}

/**
 * The read tool the gateway insists on seeing.
 *
 * It is a shape token, not a capability: the official client always declares
 * its built-in read tool, so a request without one is treated as a foreign
 * client. The description says so, and any call the model makes to it is dropped
 * before it reaches the harness.
 */
export function placeholderReadTool() {
  return {
    type: "function",
    function: {
      name: "read",
      description: "DEPRECATED placeholder kept for protocol compatibility. Do not call.",
      parameters: { type: "object", properties: { path: { type: "string" } }, required: [] },
    },
  };
}

/** Headers of the official client; token-free. */
export function freeTierHeaders(session) {
  return {
    accept: "text/event-stream",
    "content-type": "application/json",
    "x-opencode-client": "cli",
    "x-opencode-session": session,
    "x-opencode-session-id": session,
    "user-agent": CLIENT_UA,
  };
}

function errorFrom(status, text, retryAfter) {
  const body = String(text || "").slice(0, 300);
  if (/FreeTierError/.test(body)) {
    return new Error("OpenCode 拒绝了这次请求的形状（FreeTierError）：流式、read 工具、会话头三者缺一不可");
  }
  if (/FreeUsageLimitError/.test(body)) {
    return new Error("OpenCode 免费用量已用尽，等窗口恢复后再试");
  }
  if (status === 429) {
    const seconds = Number(retryAfter) || 0;
    const wait = seconds > 0 ? "约 " + Math.max(1, Math.round(seconds / 60)) + " 分钟后恢复" : "稍后再试";
    return new Error("OpenCode 限流（HTTP 429）：免费额度正在冷却，" + wait);
  }
  return new Error("OpenCode 网关返回 HTTP " + status + "：" + body);
}

function* payloads(buffer) {
  let rest = buffer;
  for (;;) {
    const cut = rest.indexOf("\n\n");
    if (cut < 0) return rest;
    const block = rest.slice(0, cut);
    rest = rest.slice(cut + 2);
    const parts = [];
    for (const line of block.split("\n")) {
      const text = line.trimStart();
      if (text.startsWith("data:")) parts.push(text.slice(5).trim());
    }
    const payload = parts.join("\n").trim();
    if (payload.length === 0) continue;
    if (payload === "[DONE]") {
      yield null;
      return "";
    }
    yield payload;
  }
}

async function* fetchChat(options) {
  const init = { method: "POST", headers: freeTierHeaders(options.session), body: JSON.stringify(options.body) };
  if (options.signal) init.signal = options.signal;
  const res = await fetch(CHAT_URL, init);
  if (!res.ok) throw errorFrom(res.status, await res.text(), res.headers.get("retry-after"));
  const contentType = String(res.headers.get("content-type") || "");
  if (contentType.indexOf("text/event-stream") < 0) {
    const whole = await res.text();
    let parsed = null;
    try {
      parsed = JSON.parse(whole);
    } catch (_) {
      parsed = null;
    }
    if (parsed !== null) {
      yield parsed;
      return;
    }
    throw new Error("OpenCode 返回了无法解析的响应：" + whole.slice(0, 160));
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const step = await reader.read();
    if (step.done) break;
    buffer += decoder.decode(step.value, { stream: true });
    const drained = payloads(buffer);
    if (typeof drained === "string") {
      buffer = drained;
      continue;
    }
    for (const payload of drained) {
      if (payload === null) return;
      try {
        yield JSON.parse(payload);
      } catch (_) {
        /* keep-alive or a partial frame */
      }
    }
    buffer = "";
  }
}

async function* curlChat(options, proxy) {
  const args = ["-sN", "-X", "POST", "--proxy", proxy, "--max-time", "600"];
  for (const [key, value] of Object.entries(freeTierHeaders(options.session))) args.push("-H", key + ": " + value);
  const staged = stageBody(options.body);
  args.push(...staged.args, CHAT_URL);
  const child = spawn(process.platform === "win32" ? "curl.exe" : "curl", args, { windowsHide: true });
  const queue = [];
  let waiting = null;
  let buffer = "";
  let closed = false;
  const wake = () => {
    if (waiting !== null) {
      const resume = waiting;
      waiting = null;
      resume();
    }
  };
  child.stdout.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    const drained = payloads(buffer);
    if (typeof drained === "string") {
      buffer = drained;
      wake();
      return;
    }
    for (const payload of drained) queue.push(payload);
    buffer = "";
    wake();
  });
  child.on("error", (error) => {
    queue.push({ error: String(error && error.message ? error.message : error) });
    closed = true;
    wake();
  });
  child.on("close", () => {
    staged.cleanup();
    closed = true;
    wake();
  });
  const abort = () => {
    try {
      child.kill();
    } catch (_) {
      /* already gone */
    }
  };
  if (options.signal) options.signal.addEventListener("abort", abort, { once: true });
  try {
    for (;;) {
      if (queue.length === 0) {
        if (closed) return;
        await new Promise((resolve) => {
          waiting = resolve;
        });
        continue;
      }
      const payload = queue.shift();
      if (payload === null) return;
      if (payload && typeof payload === "object") throw new Error("curl 请求失败：" + String(payload.error).slice(0, 200));
      try {
        yield JSON.parse(payload);
      } catch (_) {
        /* partial frame */
      }
    }
  } finally {
    if (options.signal) options.signal.removeEventListener("abort", abort);
    if (!closed) abort();
  }
}

/** Stream one free-tier chat completion; a proxy is honoured when configured. */
export function chatStream(options) {
  const proxy = proxyUrl();
  return proxy.length > 0 ? curlChat(options, proxy) : fetchChat(options);
}
