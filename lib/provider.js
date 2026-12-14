import fs from "node:fs";
import path from "node:path";
import { dataDir, log } from "./store.js";
import { dropJam, forgetAlias, getJam, setJam } from "./jams.js";
import { PROVIDER_ID, PROVIDER_NAME, aliasOfProvider, contextWindowFor, listModelInfos, parseModelId, providerIdFor, reasoningFor } from "./models.js";
import { readAccounts, startTunnel, tunnelStatus } from "./capy/accounts.js";
import { mintSessionToken } from "./capy/auth.js";
import { callApp } from "./capy/api.js";
import { mapUsage, newJamId, newRequestId, runTurn } from "./capy/turn.js";
import { contentText, conversationText, openingText, scenarioInstruction, toolText, userText } from "./capy/format.js";
import { streamTurn } from "./cuko/client.js";
import { sessionIdFor } from "./opencode/session.js";
import { chatStream, placeholderReadTool, readModels as readOpencodeModels } from "./opencode/api.js";
import { readGateways, readOverrides, readScenario, readSectionPolicy } from "./settings.js";
import { filterSystem } from "./promptfilter.js";
import { ulid } from "./capy/ids.js";
import { buildCapture, writeCapture } from "./capture.js";

/**
 * sessionId -> upstream conversation, persisted by ./jams.js.
 *
 * Keeping this in memory only was the reason a DSH restart (or a plugin reload)
 * silently opened a second capy jam for a conversation that was already running.
 * Entries are written after every turn and read back on the next one, so one DSH
 * session keeps one jam for its whole life.
 */
const EXECUTABLE = new Set(["", "cuckoo", "cukoo", "ts", "typescript", "js", "javascript"]);

export const GATEWAY_PREFIX = "cuko-";

/** Route for the OpenCode client gateway; one provider, its own free-model list. */
export const OPENCODE_PROVIDER = "opencode";
export const OPENCODE_NAME = "OpenCode 免费模型";

export function gatewayProviderId(gateway) {
  return GATEWAY_PREFIX + String(gateway.id || "").replace(/[^a-zA-Z0-9_-]/g, "");
}

function gatewayFor(provider) {
  if (!String(provider || "").startsWith(GATEWAY_PREFIX)) return null;
  return readGateways().find((g) => gatewayProviderId(g) === provider) || null;
}

/**
 * DSH learns the context capacity only from the resolved model: the agent logs
 * `request/context` from `preparedCall.context.contextWindow`, and token-meter
 * pairs it with the provider-reported prompt size. Settings overrides win, then
 * a gateway's own catalog entry.
 */
function contextWindowOf(provider, model) {
  const parsed = parseModelId(model);
  const plain = parsed === null ? model : parsed.model;
  const known = contextWindowFor(plain) ?? contextWindowFor(model);
  if (known !== undefined) return known;
  const gateway = gatewayFor(provider);
  if (gateway === null) return undefined;
  const listed = (gateway.models || []).find((m) => m && (m.id === plain || m.id === model));
  const value = listed ? listed.contextWindow : undefined;
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

function sessionKey(options) {
  return options.sessionId === undefined || options.sessionId === null ? "default" : String(options.sessionId);
}

function findAccount(dir, alias) {
  return readAccounts(dir).find((a) => a.alias === alias) || null;
}

/**
 * Rewrite the DSH system prompt for one of our scopes. Append keeps the PTC
 * convention intact and adds the user's text; replace swaps the whole prompt.
 */
function capturePrompt(scope, base, final) {
  try {
    fs.mkdirSync(dataDir(), { recursive: true });
    fs.writeFileSync(path.join(dataDir(), "last-prompt.txt"),
      "=== scope: " + scope + " ===\n" + base + "\n\n=== final ===\n" + final + "\n", "utf8");
  } catch (_) { /* capture is diagnostic only */ }
}

/** Global sections from a bare assembly; used to bound and label the prompt. */
async function loadSections(hostCtx) {
  try {
    const sp = hostCtx && typeof hostCtx.get === "function" ? hostCtx.get("systemPrompt") : undefined;
    if (!sp || typeof sp.assemble !== "function") return [];
    const assembly = await sp.assemble({});
    return (assembly.sections || []).map((s) => ({ name: s.name, order: s.order, text: s.text }));
  } catch (_) {
    return [];
  }
}

/** Apply the section switches, then user overrides, for one backend. */
async function buildSystem(hostCtx, scope, options) {
  const base = systemTextOf(options);
  const sections = await loadSections(hostCtx);
  const filtered = filterSystem(base, sections, readSectionPolicy()).text;
  return rewriteSystem(scope, filtered);
}

/** Replace whole sections by their exact registered text, keeping everything else. */
function applyOverrides(base) {
  let out = base;
  const overrides = readOverrides();
  for (const name of Object.keys(overrides)) {
    const entry = overrides[name];
    if (!entry || typeof entry.original !== "string" || entry.original.length === 0) continue;
    if (out.indexOf(entry.original) < 0) continue;
    out = out.split(entry.original).join(entry.text);
  }
  return out;
}

/** The editable scenario prompt, falling back to the built-in text. */
function scenarioText() {
  const custom = readScenario().trim();
  return custom.length > 0 ? custom : scenarioInstruction();
}

function rewriteSystem(scope, base) {
  const final = applyOverrides(base);
  capturePrompt(scope, base, final);
  return final;
}

function systemTextOf(options) {
  const parts = [];
  if (typeof options.system === "string" && options.system.length > 0) parts.push(options.system);
  for (const message of options.messages || []) {
    if (message && message.role === "system") {
      const text = contentText(message.content);
      if (text.length > 0) parts.push(text);
    }
  }
  return parts.join("\n\n");
}

/** Split the new tail into the user's own words and tool results. */
function tailSplit(messages, from) {
  const user = [];
  const tool = [];
  for (let i = from; i < messages.length; i += 1) {
    const message = messages[i];
    if (!message) continue;
    if (message.role === "user") user.push(userText(message));
    else if (message.role === "tool") tool.push(toolText(message));
  }
  return { user: user.filter((t) => t.length > 0).join("\n\n"), tool: tool.filter((t) => t.length > 0).join("\n\n") };
}

/** DSH injects runtime context as user-role messages; keep them apart from the task. */
function isInjectedContext(message) {
  if (!message) return false;
  const source = message.source;
  if (source && typeof source === "object" && source.kind !== undefined && source.kind !== "user") return true;
  const text = contentText(message.content).trimStart();
  return text.startsWith("<system-reminder>") || text.startsWith("Time sampled while preparing");
}

function splitUserContent(messages) {
  const context = [];
  const task = [];
  for (const message of messages || []) {
    if (!message || message.role !== "user") continue;
    if (isInjectedContext(message)) context.push(userText(message));
    else task.push(userText(message));
  }
  return { context: context.join("\n\n"), task: task.join("\n\n") };
}

/** The new tail of a conversation: tool results first, then the user's own words. */
function tailText(messages, from) {
  const split = tailSplit(messages, from);
  const parts = [];
  if (split.tool) parts.push(split.tool);
  if (split.user) parts.push(split.user);
  return parts.length > 0 ? parts.join("\n\n") : "（继续）";
}

/** Split an answer into prose and executable fenced blocks. */
export function splitFences(source) {
  const segments = [];
  const lines = String(source || "").split("\n");
  let prose = [];
  let code = null;
  let lang = "";
  const flushProse = () => {
    const text = prose.join("\n");
    if (text.trim().length > 0) segments.push({ kind: "text", text });
    prose = [];
  };
  for (const line of lines) {
    const fence = /^\s*\x60\x60\x60([A-Za-z0-9_-]*)\s*$/.exec(line);
    if (code === null && fence) {
      lang = fence[1].toLowerCase();
      if (EXECUTABLE.has(lang)) {
        flushProse();
        code = [];
        continue;
      }
    } else if (code !== null && fence) {
      const program = code.join("\n").trim();
      if (program.length > 0) segments.push({ kind: "code", code: program, lang });
      code = null;
      continue;
    }
    if (code !== null) code.push(line);
    else prose.push(line);
  }
  if (code !== null) {
    const program = code.join("\n").trim();
    if (program.length > 0) segments.push({ kind: "code", code: program, lang });
  } else {
    flushProse();
  }
  return segments;
}

function describeCode(code) {
  const first = String(code).split("\n").find((line) => line.trim().length > 0) || "";
  return "run_code " + first.trim().slice(0, 60);
}

/** cuckoo-code gates every turn on a device tunnel: the agent runs on the device. */
async function waitForTunnel(account, timeoutMs) {
  const device = account.device;
  if (!device || !device.deviceId || !device.token) throw new Error("账号还没注册虚拟设备，请在 cuckoo 管理里重新登录");
  if (tunnelStatus(account.userId) !== "ready") {
    startTunnel(account.userId, device);
    const deadline = Date.now() + (timeoutMs && timeoutMs > 0 ? timeoutMs : 20000);
    while (Date.now() < deadline) {
      if (tunnelStatus(account.userId) === "ready") return;
      if (tunnelStatus(account.userId) === "error") break;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  const status = tunnelStatus(account.userId);
  if (status !== "ready") throw new Error("虚拟设备未就绪（" + status + "），稍后重试或在 cuckoo 管理里刷新设备");
}

/** capy carries the reasoning level as model.reasoningMode on every message. */
function modelRef(modelId, effort) {
  const ref = { modelId };
  if (typeof effort === "string" && effort.length > 0) ref.reasoningMode = effort;
  return ref;
}

async function createJam(account, orgId, modelId, text, effort) {
  const jamId = newJamId();
  const body = {
    jamId, requestId: newRequestId(), message: text, model: modelRef(modelId, effort), mentions: [], files: [],
  };
  if (account.device && account.device.deviceId) {
    body.device = { deviceId: account.device.deviceId, workspace: { kind: "worktree" } };
  }
  await callApp(account.jwt, "POST", "/orgs/" + orgId + "/jams", body, 60000);
  return jamId;
}

async function sendJamMessage(account, orgId, jamId, modelId, text, effort) {
  await callApp(account.jwt, "POST", "/orgs/" + orgId + "/jams/" + jamId + "/message", {
    text, model: modelRef(modelId, effort),
  }, 60000);
}

async function resolveCredentials(alias) {
  const account = findAccount(dataDir(), alias);
  if (account === null) throw new Error("cuckoo 账号不存在：" + alias);
  const orgId = account.orgId;
  if (!orgId) throw new Error("账号没有可用组织，请在 cuckoo 管理里重新登录：" + alias);
  const jwt = await mintSessionToken(account);
  return { account: Object.assign({}, account, { jwt }), orgId };
}

export function adapterInstance(hostCtx) {
  return {
    providerInfo(provider) {
      const gateway = gatewayFor(provider);
      if (gateway) return { id: provider, name: gateway.name || provider };
      if (provider === OPENCODE_PROVIDER) return { id: provider, name: OPENCODE_NAME };
    const account = aliasOfProvider(provider);
    return { id: provider, name: account === null ? PROVIDER_NAME : PROVIDER_NAME + " · " + account };
    },

    providerRetryPolicy() {
      return undefined;
    },

    imageRequestPricing() {
      return undefined;
    },

    imageRequestTarget(_provider, _model, image) {
      return { width: image.width, height: image.height, maxBytes: image.bytes };
    },

    async listModels(provider) {
      const gateway = gatewayFor(provider);
      if (gateway) {
        return (gateway.models || [])
          .filter((m) => m && typeof m.id === "string")
          .map((m) => ({ provider, id: m.id, name: m.name || m.id }));
      }
      if (provider === OPENCODE_PROVIDER) {
        return readOpencodeModels().map((m) => ({ provider, id: m.id, name: m.name || m.id }));
      }
      // The legacy route still resolves model ids for sessions already bound to
      // it, but it must not offer models any more: every capy account has its
      // own route now, and listing both made the picker show the group twice.
      if (provider === PROVIDER_ID) return [];
      return listModelInfos(dataDir(), provider);
    },

    async resolveModel(provider, model) {
      const infos = await this.listModels(provider);
      const known = infos.find((info) => info.id === model);
      const parsed = parseModelId(model);
      const info = known || { provider, id: model, name: parsed ? parsed.model : model };
      const plain = parsed === null ? model : parsed.model;
      const contextWindow = contextWindowOf(provider, model);
      const reasoning = reasoningFor(plain);
      const extra = {};
      if (contextWindow !== undefined) extra.context = { contextWindow };
      if (reasoning !== undefined) extra.reasoning = reasoning;
      return Object.keys(extra).length === 0 ? info : Object.assign({}, info, extra);
    },

    async prepareCall(provider, model) {
      const self = this;
      return {
        model: await self.resolveModel(provider, model),
        stream: (options) => self.stream(options),
      };
    },

    stream(options) {
      if (String(options.provider || "") === OPENCODE_PROVIDER) return opencodeGenerate(options, hostCtx);
      const isGateway = String(options.provider || "").startsWith(GATEWAY_PREFIX);
      return isGateway ? gatewayGenerate(options, hostCtx) : capyGenerate(options, hostCtx);
    },
  };
}

/** Shared block bookkeeping for both transports. */
function blockWriter() {
  let nextIndex = 0;
  let open = null;
  function* closeOpen() {
    if (open === null) return;
    const block = open.type === "reasoning"
      ? { type: "reasoning", text: open.text }
      : { type: "text", text: open.text };
    yield { type: "block-end", index: open.index, block };
    open = null;
  }
  function* ensure(type) {
    if (open !== null && open.type === type) return;
    yield* closeOpen();
    open = { index: nextIndex, type, text: "" };
    yield { type: "block-start", index: nextIndex, blockType: type };
    nextIndex += 1;
  }
  return {
    ensure,
    closeOpen,
    append(text) { if (open) open.text += text; },
    get index() { return open ? open.index : -1; },
    take() { const i = nextIndex; nextIndex += 1; return i; },
    get hasOpen() { return open !== null; },
  };
}

const CHARS_PER_TOKEN = 3;

function estimateTokens(text) {
  const chars = String(text || "").length;
  return chars === 0 ? 0 : Math.ceil(chars / CHARS_PER_TOKEN);
}

/** Prompt-side size of one sample; DSH's pressureTokens deliberately excludes the response. */
function promptTokensOf(usage) {
  return usage.inputTokens + (usage.cacheReadTokens || 0) + (usage.cacheWriteTokens || 0);
}

/**
 * One turn's DSH usage.
 *
 * A stateful backend reports the prompt it actually sent, which for a jam or a
 * providerSessionId is the whole conversation — exactly what DSH displays as
 * context occupancy. When it reports nothing, carry the previous turn's known
 * size forward and price only what this turn added, so the figure keeps growing
 * instead of collapsing to the size of one delta.
 */
function usageForTurn(raw, state, sentText, collected) {
  const mapped = mapUsage(raw, null);
  if (mapped !== null) return mapped;
  const inputTokens = (Number(state && state.contextTokens) || 0) + estimateTokens(sentText);
  const outputTokens = estimateTokens(collected);
  if (inputTokens === 0 && outputTokens === 0) return null;
  return { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens, estimated: true };
}

async function* gatewayGenerate(options, hostCtx) {
  if (isTitleRequest(options)) { yield* localTitle(options); return; }
  const gateway = gatewayFor(options.provider);
  if (gateway === null) throw new Error("Cuko API 网关不存在：" + String(options.provider));
  const sessionId = isAuxiliary(options) ? sessionKey(options) + "!aux" : sessionKey(options);
  const stateKey = "gw|" + sessionId + "|" + options.provider + "|" + options.model;
  const existing = getJam(stateKey);
  const messages = options.messages || [];
  const hasTools = Array.isArray(options.tools) && options.tools.length > 0;

  let input;
  if (existing !== null && typeof existing.jamId === "string" && existing.jamId.length > 0) {
    input = tailText(messages, Math.min(Number(existing.sentCount) || 0, messages.length));
  } else {
    const split = splitUserContent(messages);
    const history = split.task || "（开始）";
    const system = [await buildSystem(hostCtx, gateway.id, options), scenarioText()].filter((part) => part.length > 0).join("\n\n");
    input = openingText(system, split.context, history);
    await captureTurn(hostCtx, {
      scope: gateway.id, provider: options.provider, model: options.model,
      systemText: system, messages, outgoing: input,
    });
  }

  const body = {
    cuckSessionId: "cuck_" + sessionId.replace(/[^a-zA-Z0-9_]/g, "").slice(0, 40),
    model: options.model,
    requestId: "req_" + ulid(),
    type: "user",
    input: [{ type: "text", text: input }],
  };
  if (existing !== null && typeof existing.jamId === "string") body.providerSessionId = existing.jamId;

  const controller = new AbortController();
  const signal = options.signal === undefined ? controller.signal : AbortSignal.any([controller.signal, options.signal]);
  const blocks = blockWriter();
  let collected = "";
  let usage = null;
  let providerSessionId = existing !== null && typeof existing.jamId === "string" ? existing.jamId : null;

  for await (const event of streamTurn({ baseUrl: gateway.baseUrl, token: gateway.token, body, signal })) {
    if (event.type === "error") {
      const message = event.data && event.data.message ? String(event.data.message) : "Cuko API 返回错误";
      throw new Error(message);
    }
    if (event.type === "message") {
      if (event.data && typeof event.data.providerSessionId === "string") providerSessionId = event.data.providerSessionId;
      const out = event.data && Array.isArray(event.data.output) ? event.data.output : [];
      for (const piece of out) {
        const text = String(piece);
        if (text.length === 0) continue;
        collected += text;
        if (!hasTools) {
          yield* blocks.ensure("text");
          blocks.append(text);
          yield { type: "text-delta", index: blocks.index, text };
        }
      }
      const think = event.data && typeof event.data.think === "string" ? event.data.think : "";
      if (think.length > 0) {
        yield* blocks.ensure("reasoning");
        blocks.append(think);
        yield { type: "reasoning-delta", index: blocks.index, text: think };
      }
    } else if (event.type === "done") {
      if (event.data && event.data.providerSessionId) providerSessionId = event.data.providerSessionId;
      if (event.data && event.data.usage) usage = event.data.usage;
    }
  }

  const mapped = usageForTurn(usage, existing, input, collected);
  if (providerSessionId) {
    const binding = {
      jamId: providerSessionId, sentCount: messages.length,
      provider: options.provider, model: options.model, scope: gateway.id,
    };
    if (mapped !== null) binding.contextTokens = promptTokensOf(mapped);
    setJam(stateKey, binding);
  }
  if (isAuxiliary(options)) dropJam(stateKey);

  yield* emitFinal(blocks, collected, hasTools, mapped);
}

/** True for a DSH auxiliary request that must not run inside the conversation's jam. */
function isAuxiliary(options) {
  return String(options.purpose || "") === "compaction";
}

/** DSH asks the same provider for a session title; answer locally instead of paying a jam turn. */
function isTitleRequest(options) {
  try {
    if (isAuxiliary(options)) return false;
    if (/create a concise title/i.test(systemTextOf(options))) return true;
    const last = (options.messages || []).slice(-1)[0];
    const text = last ? contentText(last.content) : "";
    return /generate the session title/i.test(text);
  } catch (_) {
    return false;
  }
}

function titleFrom(options) {
  for (const message of options.messages || []) {
    if (!message || message.role !== "user") continue;
    const body = contentText(message.content);
    const match = body.match(/"text"\s*:\s*"([^"]{1,60})"/);
    const candidate = (match ? match[1] : body).replace(/\s+/g, " ").trim();
    if (candidate.length > 0) return candidate.length > 18 ? candidate.slice(0, 18) : candidate;
  }
  return "新会话";
}

async function* localTitle(options) {
  const title = titleFrom(options);
  yield { type: "block-start", index: 0, blockType: "text" };
  yield { type: "text-delta", index: 0, text: title };
  yield { type: "block-end", index: 0, block: { type: "text", text: title } };
  yield { type: "finish", reason: { kind: "stop" } };
}

/** Why a conversation has no usable jam yet, for the log line. */
function missingReason(state, parsed, orgId) {
  if (state === null) return "首次对话";
  if (!state.alias) return "无账号记录";
  if (state.alias !== parsed.alias) return "账号切换 " + state.alias + "->" + parsed.alias;
  if (state.orgId !== orgId) return "组织变化";
  return "无 jam";
}

/** Ask capy whether the jam can still take a message; exported for diagnostics. */
export async function jamStatus(account, orgId, jamId) {
  try {
    const jam = await callApp(account.jwt, "GET", "/orgs/" + orgId + "/jams/" + jamId, undefined, 20000);
    return String((jam && jam.status) || "unknown");
  } catch (error) {
    const text = String(error && error.message ? error.message : error);
    if (/HTTP 40[34]|HTTP 410/.test(text)) return "missing";
    return "unknown";
  }
}

/**
 * The full first message of a jam: system prompt, injected context, then the
 * whole conversation. Used when a jam is opened for the first time, and when a
 * dead jam has to be rebuilt.
 */
async function firstTurn(hostCtx, scope, options, messages) {
  const split = splitUserContent(messages);
  const system = [await buildSystem(hostCtx, scope, options), scenarioText()].filter((part) => part.length > 0).join("\n\n");
  const history = conversationText(messages) || split.task || "（开始）";
  return { system, text: openingText(system, split.context, history) };
}

/**
 * What the model must still know after capy compacts a jam's context.
 *
 * Compaction summarises the transcript, so the system prompt we sent when the
 * jam was created may no longer be in the window. Only the contract that makes
 * a tool call possible is restated, not the whole prompt.
 */
function reinjectText() {
  const fence = String.fromCharCode(96).repeat(3);
  return [
    "[系统约定重申：此前上下文已被压缩，以下规则继续有效]",
    "- 你只能通过工具调用行动：把要执行的程序写进 " + fence + "cuckoo" + fence + " 代码块，系统会把它作为 run_code 执行。",
    "- 不要用自然语言描述动作来代替工具调用，也不要用其它语言的围栏。",
    "- 每轮用 message_user 汇报结果，不要重复之前已经说过的内容。",
    "[约定结束]",
    "",
  ].join("\n");
}

/**
 * The full system prompt again, for the turn after capy compacts the jam.
 *
 * Compaction summarises the transcript, so the prompt sent when the jam was
 * created may no longer be in the window; this resends exactly the same
 * assembly. The short reminder is only a fallback when assembly fails.
 */
async function reinjectedMessage(hostCtx, options, body) {
  let system = "";
  try {
    system = [await buildSystem(hostCtx, "capy", options), scenarioText()].filter((part) => part.length > 0).join("\n\n");
  } catch (_) {
    system = "";
  }
  if (system.length === 0) return reinjectText() + body;
  return "[系统提示词重新注入：上文已被压缩，以下完整系统提示词继续有效]\n\n"
    + system
    + "\n\n[系统提示词结束]\n\n"
    + body;
}

async function* capyGenerate(options, hostCtx) {
  if (isTitleRequest(options)) { yield* localTitle(options); return; }
  const parsed = parseModelId(options.model);
  if (parsed === null) throw new Error("无法识别的模型 id：" + String(options.model));
  const { account, orgId } = await resolveCredentials(parsed.alias);
  const key = "capy|" + (isAuxiliary(options) ? sessionKey(options) + "!aux" : sessionKey(options));
  const messages = options.messages || [];
  const hasTools = Array.isArray(options.tools) && options.tools.length > 0;
  const state = getJam(key);
  const reusable = state !== null
    && typeof state.jamId === "string" && state.jamId.length > 0
    && state.alias === parsed.alias && state.orgId === orgId;

  let jamId = reusable ? state.jamId : "";
  let text = "";
  let fresh = !reusable;
  let reinjected = false;
  if (reusable) {
    text = tailText(messages, Math.min(Number(state.sentCount) || 0, messages.length));
    if (state.reinject === true) {
      text = await reinjectedMessage(hostCtx, options, text);
      reinjected = true;
      log("turn", "压缩后重新注入完整系统提示词");
    }
  } else {
    const opening = await firstTurn(hostCtx, "capy", options, messages);
    text = opening.text;
    await captureTurn(hostCtx, {
      scope: "capy", provider: options.provider, model: options.model,
      systemText: opening.system, messages, outgoing: text,
    });
  }

  await waitForTunnel(account, 20000);
  if (reusable) {
    try {
      await sendJamMessage(account, orgId, jamId, parsed.model, text, options.reasoningEffort);
    } catch (error) {
      // A failed or deleted jam never takes another message: appending to it just
      // fails forever, so rebuild the conversation with the full context.
      const status = await jamStatus(account, orgId, jamId);
      if (status !== "failed" && status !== "missing") throw error;
      log("turn", "旧 jam=" + String(jamId).slice(0, 18) + " 不可用（" + status + "），重建");
      fresh = true;
      const opening = await firstTurn(hostCtx, "capy", options, messages);
      text = opening.text;
    }
  }
  if (fresh) {
    if (!reusable) log("turn", "新建 jam：原因=" + missingReason(state, parsed, orgId));
    jamId = await createJam(account, orgId, parsed.model, text, options.reasoningEffort);
  }
  const binding = {
    jamId, alias: parsed.alias, orgId, sentCount: messages.length,
    provider: options.provider, model: options.model, scope: "capy",
  };
  setJam(key, binding);
  log("turn", "jam=" + String(jamId).slice(0, 18) + " model=" + parsed.model + " new=" + fresh);

  const blocks = blockWriter();
  let collected = "";
  let usage = null;
  let compacted = false;
  for await (const chunk of runTurn({
    token: account.jwt, orgId, jamId, send: async () => {}, text: "", signal: options.signal, timeoutMs: 600000,
  })) {
    if (chunk.type === "delta") {
      collected += chunk.text;
      if (!hasTools) {
        yield* blocks.ensure("text");
        blocks.append(chunk.text);
        yield { type: "text-delta", index: blocks.index, text: chunk.text };
      }
    } else if (chunk.type === "compacted") {
      compacted = true;
      log("turn", "capy 开始压缩上下文");
    } else if (chunk.type === "think") {
      yield* blocks.ensure("reasoning");
      blocks.append(chunk.text);
      yield { type: "reasoning-delta", index: blocks.index, text: chunk.text };
    } else if (chunk.type === "usage") {
      usage = chunk.usage;
    } else if (chunk.type === "error") {
      throw new Error(chunk.message);
    } else if (chunk.type === "aborted") {
      yield* blocks.closeOpen();
      yield { type: "finish", reason: { kind: "aborted", failure: { message: "请求已取消", code: "ABORTED" } } };
      return;
    } else if (chunk.type === "done") {
      usage = chunk.usage || usage;
    }
  }

  if (compacted || (state !== null && state.reinject === true && !reinjected)) {
    binding.reinject = true;
    setJam(key, binding);
  }

  captureAnswer("capy", collected);
  const mapped = usageForTurn(usage, state, text, collected);
  if (mapped !== null) {
    binding.contextTokens = promptTokensOf(mapped);
    setJam(key, binding);
  }
  yield* emitFinal(blocks, collected, hasTools, mapped);

  // A compaction call replays the whole conversation; running it in the
  // conversation's jam would corrupt the transcript, so it uses a temporary
  // jam that is dropped right away and leaves the real mapping untouched.
  if (isAuxiliary(options)) {
    dropJam(key);
    log("turn", "压缩请求使用临时 jam，已丢弃");
  }
}

/** Write a segmented snapshot of exactly what this turn sends. */
async function captureTurn(hostCtx, input) {
  try {
    let sections = [];
    let contexts = [];
    const sp = hostCtx && typeof hostCtx.get === "function" ? hostCtx.get("systemPrompt") : undefined;
    if (sp && typeof sp.assemble === "function") {
      const assembly = await sp.assemble({});
      sections = (assembly.sections || []).map((s) => ({ name: s.name, order: s.order, text: s.text, dynamic: /sdk$|^mcp|:mcp/i.test(String(s.name)), description: "" }));
      contexts = (assembly.contexts || []).map((c) => ({ name: c.name, order: c.order, text: c.text }));
    }
    writeCapture("last-turn-prompt.md", buildCapture({
      time: new Date().toISOString(),
      scope: input.scope,
      provider: input.provider,
      model: input.model,
      systemText: input.systemText,
      messages: input.messages,
      contexts,
      sections,
      outgoing: input.outgoing,
    }));
  } catch (_) { /* capture must never break a turn */ }
}

function captureAnswer(scope, text) {
  try {
    fs.mkdirSync(dataDir(), { recursive: true });
    fs.writeFileSync(path.join(dataDir(), "last-answer.txt"), "=== " + scope + " ===\n" + String(text) + "\n", "utf8");
  } catch (_) { /* diagnostic only */ }
}

/** A reply that skipped the fence but is plainly a program. */
function looksLikeCode(text) {
  const body = String(text || "").trim();
  if (body.length === 0) return false;
  if (/^(const|let|var|await|return|import|export|async|function|if|for|while)\b/.test(body)) return true;
  if (body.indexOf("await bash(") >= 0 || body.indexOf("await read(") >= 0) return true;
  return false;
}

/** Prose and run_code segments of a tool-bearing answer. */
function fenceSegments(collected) {
  const segments = splitFences(collected);
  if (segments.length === 1 && segments[0].kind === "text" && looksLikeCode(segments[0].text)) {
    return [{ kind: "code", code: String(segments[0].text).trim(), lang: "cuckoo" }];
  }
  return segments;
}

function* emitFinal(blocks, collected, hasTools, mapped) {
  let calls = 0;
  // Without tools the prose already streamed as text-delta while it arrived;
  // emitting it again here would duplicate the whole answer.
  const segments = hasTools ? fenceSegments(collected) : [];
  for (const segment of segments) {
    if (segment.kind === "text") {
      const body = segment.text.trim();
      if (body.length === 0) continue;
      yield* blocks.ensure("text");
      blocks.append(body);
      yield { type: "text-delta", index: blocks.index, text: body };
      continue;
    }
    yield* blocks.closeOpen();
    const callId = "call_" + ulid();
    const args = JSON.stringify({ code: segment.code, description: describeCode(segment.code) });
    const at = blocks.take();
    yield { type: "block-start", index: at, blockType: "tool-call" };
    yield { type: "tool-call-delta", index: at, id: callId, name: "run_code", argumentsDelta: args };
    yield { type: "block-end", index: at, block: { type: "tool-call", id: callId, name: "run_code", arguments: args } };
    calls += 1;
  }
  yield* blocks.closeOpen();

  if (mapped !== null && mapped !== undefined) yield { type: "usage", usage: mapped };
  yield { type: "finish", reason: calls > 0 ? { kind: "tool-calls" } : { kind: "stop" } };
}

function writeDiag(payload) {
  try {
    fs.mkdirSync(dataDir(), { recursive: true });
    fs.writeFileSync(path.join(dataDir(), "diag.json"), JSON.stringify(payload, null, 2), "utf8");
  } catch (_) { /* diagnostics must never break start-up */ }
}

/** Register the capy route and one route per enabled Cuko API gateway. */
export function registerProviders(ctx) {
  const llm = ctx.get("llm");
  if (!llm) throw new Error("dsh llm 服务不可用");
  const handles = [];
  const register = (providers) => {
    try {
      const handle = llm.registerAdapter(providers, adapterInstance(ctx));
      handles.push(handle);
      return true;
    } catch (error) {
      const message = String(error && error.message ? error.message : error);
      if (/already declared|already registered|is already (?:a|an) adapter/.test(message)) {
        log("llm", "适配器已存在，跳过注册：" + providers.join(","));
        return false;
      }
      throw error;
    }
  };
  const report = { at: new Date().toISOString(), results: [], models: {} };
  try {
    for (const account of readAccounts(dataDir())) {
      const id = providerIdFor(account.alias);
      if (id === null) continue;
      report.results.push({ providers: [id], ok: register([id]) });
    }
    for (const gateway of readGateways()) {
      if (gateway.enabled === false) continue;
      report.results.push({ providers: [gatewayProviderId(gateway)], ok: register([gatewayProviderId(gateway)]) });
    }
    report.results.push({ providers: [OPENCODE_PROVIDER], ok: register([OPENCODE_PROVIDER]) });
    report.accounts = readAccounts(dataDir()).map((a) => a.alias);
    report.modelCount = listModelInfos(dataDir(), PROVIDER_ID).length;
  } catch (error) {
    report.error = String(error && error.message ? error.message : error);
  }
  writeDiag(report);
  return handles;
}

/** Register one gateway added after start-up; safe to call again for the same id. */
export function registerGatewayRoute(ctx, gateway) {
  const llm = ctx.get("llm");
  if (!llm) throw new Error("dsh llm 服务不可用");
  try {
    llm.registerAdapter([gatewayProviderId(gateway)], adapterInstance(ctx));
    return true;
  } catch (error) {
    const message = String(error && error.message ? error.message : error);
    if (/already declared|already registered|is already (?:a|an) adapter/.test(message)) return false;
    throw error;
  }
}

/** Register the OpenCode route after the first credential import; safe to call again. */
export function registerOpencodeRoute(ctx) {
  const llm = ctx.get("llm");
  if (!llm) throw new Error("dsh llm 服务不可用");
  try {
    llm.registerAdapter([OPENCODE_PROVIDER], adapterInstance(ctx));
    return true;
  } catch (error) {
    const message = String(error && error.message ? error.message : error);
    if (/already declared|already registered|is already (?:a|an) adapter/.test(message)) return false;
    throw error;
  }
}

/** Register one account route added after start-up; safe to call again for the same alias. */
export function registerAccountRoute(ctx, alias) {
  const llm = ctx.get("llm");
  if (!llm) throw new Error("dsh llm 服务不可用");
  const id = providerIdFor(alias);
  if (id === null) return false;
  try {
    llm.registerAdapter([id], adapterInstance(ctx));
    return true;
  } catch (error) {
    const message = String(error && error.message ? error.message : error);
    if (/already declared|already registered|is already (?:a|an) adapter/.test(message)) return false;
    throw error;
  }
}

/** Drop every jam binding that belongs to one account alias. */
export function forgetSessions(alias) {
  const removed = forgetAlias(alias);
  if (removed > 0) log("sessions", "账号 " + alias + " 清掉了 " + removed + " 个会话绑定");
  return removed;
}


/* OpenCode gateway transport: OpenAI protocol with native tool calling. */

/** OpenAI tool declarations for a DSH request; the harness already uses that shape. */
function openaiTools(tools) {
  return (tools || [])
    .filter((tool) => tool && typeof tool.name === "string" && tool.name.length > 0)
    .map((tool) => ({
      type: "function",
      function: {
        name: tool.name,
        description: String(tool.description || ""),
        parameters: tool.parameters && typeof tool.parameters === "object" ? tool.parameters : { type: "object", properties: {} },
      },
    }));
}

/**
 * The conversation as OpenAI messages.
 *
 * The gateway is stateless and the harness carries a tool result as its own
 * message without a native call id, so a result is replayed as user text and an
 * assistant tool call stays in the prose the harness already renders for it.
 */
function opencodeHistory(messages) {
  const out = [];
  for (const message of messages || []) {
    if (!message || message.role === "system") continue;
    if (message.role === "assistant") {
      const text = contentText(message.content).trim();
      if (text.length > 0) out.push({ role: "assistant", content: text });
      continue;
    }
    if (message.role === "tool") {
      out.push({ role: "user", content: toolText(message) });
      continue;
    }
    const text = userText(message);
    if (text.length > 0) out.push({ role: "user", content: text });
  }
  return out;
}

const OPENCODE_HISTORY_CHARS = 160000;

/** Keep the newest turns; the free models have small windows. */
function clipOpencodeHistory(history) {
  const kept = [];
  let total = 0;
  for (let i = history.length - 1; i >= 0; i -= 1) {
    total += String(history[i].content || "").length;
    if (total > OPENCODE_HISTORY_CHARS && kept.length > 1) break;
    kept.unshift(history[i]);
  }
  return kept;
}

/** One turn's usage: the gateway's own numbers when it reports them, else an estimate. */
function opencodeUsage(raw, promptText, collected) {
  const prompt = raw ? Number(raw.prompt_tokens) : NaN;
  const completion = raw ? Number(raw.completion_tokens) : NaN;
  if (Number.isFinite(prompt) && prompt > 0) {
    const outputTokens = Number.isFinite(completion) && completion > 0 ? Math.floor(completion) : estimateTokens(collected);
    const reported = raw ? Number(raw.total_tokens) : NaN;
    const totalTokens = Number.isFinite(reported) && reported > 0 ? Math.floor(reported) : Math.floor(prompt) + outputTokens;
    return { inputTokens: Math.floor(prompt), outputTokens: outputTokens, totalTokens: totalTokens };
  }
  const inputTokens = estimateTokens(promptText);
  const outputTokens = estimateTokens(collected);
  if (inputTokens === 0 && outputTokens === 0) return null;
  return { inputTokens: inputTokens, outputTokens: outputTokens, totalTokens: inputTokens + outputTokens, estimated: true };
}

/**
 * One assistant turn against the OpenCode gateway.
 *
 * Tools go out as native OpenAI declarations and streamed tool_calls become the
 * harness tool-call chunks, so the fenced-code convention is not needed. A model
 * that answers with a fenced block anyway still works: when no native call was
 * seen, the shared fence path turns it into the same tool call.
 */
export async function* opencodeGenerate(options, hostCtx, deps) {
  if (isTitleRequest(options)) {
    yield* localTitle(options);
    return;
  }
  const tools = openaiTools(options.tools).concat([placeholderReadTool()]);
  const hasTools = Array.isArray(options.tools) && options.tools.length > 0;
  const session = sessionIdFor(sessionKey(options));
  const stream = deps && deps.chatStream ? deps.chatStream : chatStream;
  const system = [await buildSystem(hostCtx, OPENCODE_PROVIDER, options), scenarioText()].filter((part) => part.length > 0).join("\n\n");
  const history = clipOpencodeHistory(opencodeHistory(options.messages));
  const promptMessages = [{ role: "system", content: system }].concat(history);
  const body = { model: options.model, messages: promptMessages, stream: true, stream_options: { include_usage: true } };
  body.tools = tools;
  const maxTokens = Number(options.maxTokens);
  if (Number.isFinite(maxTokens) && maxTokens > 0) body.max_tokens = Math.floor(maxTokens);

  const blocks = blockWriter();
  const calls = new Map();
  let collected = "";
  let usage = null;

  for await (const chunk of stream({ session: session, body: body, signal: options.signal })) {
    if (chunk && chunk.usage) usage = chunk.usage;
    const choice = chunk && Array.isArray(chunk.choices) ? chunk.choices[0] : null;
    const delta = choice && choice.delta ? choice.delta : null;
    if (delta === null) continue;
    const reasoning = typeof delta.reasoning_content === "string" ? delta.reasoning_content : typeof delta.reasoning === "string" ? delta.reasoning : "";
    if (reasoning.length > 0 && !hasTools) {
      yield* blocks.ensure("reasoning");
      blocks.append(reasoning);
      yield { type: "reasoning-delta", index: blocks.index, text: reasoning };
    }
    const text = typeof delta.content === "string" ? delta.content : "";
    if (text.length > 0) {
      collected += text;
      if (!hasTools) {
        yield* blocks.ensure("text");
        blocks.append(text);
        yield { type: "text-delta", index: blocks.index, text: text };
      }
    }
    for (const call of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
      const slot = Number(call.index) || 0;
      let state = calls.get(slot);
      if (state === undefined) {
        state = { id: String(call.id || ("call_" + ulid())), name: "", args: "" };
        calls.set(slot, state);
      }
      if (typeof call.id === "string" && call.id.length > 0) state.id = call.id;
      const fn = call.function && typeof call.function === "object" ? call.function : null;
      if (fn && typeof fn.name === "string" && fn.name.length > 0) state.name = fn.name;
      if (state.name === "read") {
        calls.delete(slot);
        continue;
      }
      if (fn && typeof fn.arguments === "string") state.args += fn.arguments;
    }
  }

  const promptText = promptMessages.map((entry) => entry.content).join("\n");
  const mapped = opencodeUsage(usage, promptText, collected);

  if (calls.size === 0) {
    yield* emitFinal(blocks, collected, hasTools, mapped);
    return;
  }

  if (collected.trim().length > 0) {
    yield* blocks.ensure("text");
    blocks.append(collected);
    yield { type: "text-delta", index: blocks.index, text: collected };
  }
  yield* blocks.closeOpen();
  for (const state of calls.values()) {
    const index = blocks.take();
    const args = state.args.length > 0 ? state.args : "{}";
    yield { type: "block-start", index: index, blockType: "tool-call" };
    yield { type: "tool-call-delta", index: index, id: state.id, name: state.name, argumentsDelta: args };
    yield { type: "block-end", index: index, block: { type: "tool-call", id: state.id, name: state.name, arguments: args } };
  }
  if (mapped !== null) yield { type: "usage", usage: mapped };
  yield { type: "finish", reason: { kind: "tool-calls" } };
}

