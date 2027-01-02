/**
 * 模型指纹探针的传输层：按 provider 前缀分派到四条只读路径。
 * 见 docs/requirements/270102-mf7x2a-model-fingerprint-test.md（方案 §3「三条传输复用细节」、§6 成本与安全）。
 *
 * 只读约定（每条路径都不写用户状态）：
 * - capy（capy-<alias> / cuckoo）：创建独立临时 jam，结束后尽力 DELETE；不写 jams.json，不碰会话/账号指针。
 * - cuko（cuko-<网关id>）：一次性 POST /v1/responses，不传 providerSessionId，不落 jams.json。
 * - magpie（cuckoo-magpie-<providerId>）：只读挑一个未休息账号，直接 host.fetchStream + 协议编解码；
 *   不走 generate.js（那里会 rotate/note/recordUsage/rest，属于用户真实会话的状态机）。
 * - external：宿主 llm.prepareCall + prepared.stream；不传 sessionId/tools/purpose，不进会话历史。
 */
import { dataDir } from "../store.js";
import { readAccounts } from "../capy/accounts.js";
import { mintSessionToken } from "../capy/auth.js";
import { callApp } from "../capy/api.js";
import { mapUsage, newJamId, newRequestId, runTurn } from "../capy/turn.js";
import { ulid } from "../capy/ids.js";
import { readGateways } from "../settings.js";
import { parseModelId } from "../models.js";
import { MAGPIE_PREFIX } from "../magpie/state.js";
import { getMagpieService } from "../magpie/service.js";
import { protocolForNpm, encodeRequest, translateStream } from "../magpie/protocol.js";

export const DEFAULT_TIMEOUT_MS = 25000;
/** 单次探针回答最多保留这么多字符（判定用全文，结果里由 runner 截断到 2000）。 */
const MAX_RESPONSE_CHARS = 20000;

const CAPY_PREFIX = "capy-";
const CAPY_LEGACY_ID = "cuckoo";
const GATEWAY_PREFIX = "cuko-";

/** 按 provider 前缀判定路由归属；未命中归 external。 */
export function sourceOfProvider(provider) {
  const id = String(provider || "");
  if (id === CAPY_LEGACY_ID || id.startsWith(CAPY_PREFIX)) return "capy";
  if (id.startsWith(GATEWAY_PREFIX)) return "cuko";
  if (id.startsWith(MAGPIE_PREFIX)) return "magpie";
  return "external";
}

/** 与 lib/provider.js 的 gatewayProviderId 保持一致（避免 transport 反向依赖 provider 的整张模块图）。 */
export function gatewayProviderId(gateway) {
  return GATEWAY_PREFIX + String(gateway && gateway.id || "").replace(/[^a-zA-Z0-9_-]/g, "");
}

function errText(error, max = 500) {
  const text = String(error && error.message ? error.message : error);
  return text.length > max ? text.slice(0, max) : text;
}

function statusOf(error) {
  if (!error) return undefined;
  const direct = Number(error.status);
  if (Number.isInteger(direct) && direct >= 100 && direct <= 599) return direct;
  const match = /\bHTTP\s+(\d{3})\b/i.exec(String(error.message || error));
  return match ? Number(match[1]) : undefined;
}

function abortError() {
  const error = new Error("请求已取消");
  error.name = "AbortError";
  return error;
}

function isAbort(error) {
  return !!(error && (error.name === "AbortError" || error.code === "ABORTED" || error.code === "ABORT_ERR"));
}

/** 账号休息判断只读 service.rest 快照；不写、不轮转。 */
export function magpieAccountResting(service, providerId, account, now = Date.now()) {
  const map = service && service.rest && service.rest[providerId];
  if (!map) return false;
  const entry = map[account];
  if (!entry) return false;
  const until = Number(entry.until || entry) || 0;
  return until > now;
}

/** 只读挑一个未休息账号；全部休息返回 null。 */
export function pickMagpieAccountReadOnly(service, route, now = Date.now()) {
  if (!route) return null;
  const accounts = Array.isArray(route.accounts) && route.accounts.length > 0 ? route.accounts : (route.account ? [route.account] : []);
  const providerId = route.providerId || "";
  return accounts.find((account) => !magpieAccountResting(service, providerId, account, now)) || null;
}

// ---- capy -------------------------------------------------------------------

/** 默认凭据解析：与 provider.js 的 resolveCredentials 同语义（只读账号 + 换短期 JWT）。 */
async function defaultResolveCredentials(deps, alias) {
  const account = (deps.readAccounts() || []).find((a) => a && a.alias === alias);
  if (!account) throw new Error("cuckoo 账号不存在：" + alias);
  if (!account.orgId) throw new Error("账号没有可用组织，请在 cuckoo 管理里重新登录：" + alias);
  const jwt = await deps.mintSessionToken(account);
  return { account: Object.assign({}, account, { jwt }), orgId: account.orgId };
}

/** 创建一次性临时 jam；不调用 setJam/jams.json，也不触碰用户会话绑定。 */
async function defaultCreateJam(deps, account, orgId, modelId, text) {
  const jamId = deps.newJamId();
  const body = {
    jamId, requestId: deps.newRequestId(), message: text, model: { modelId }, mentions: [], files: [],
  };
  if (account.device && account.device.deviceId) {
    body.device = { deviceId: account.device.deviceId, workspace: { kind: "worktree" } };
  }
  await deps.callApp(account.jwt, "POST", "/orgs/" + orgId + "/jams", body, 60000);
  return jamId;
}

/** 结束即删临时 jam；上游不支持删除时本地丢弃即可（不写任何本地状态）。 */
async function defaultDeleteJam(deps, jwt, orgId, jamId) {
  await deps.callApp(jwt, "DELETE", "/orgs/" + orgId + "/jams/" + jamId, undefined, 15000);
}

async function probeCapy(input, deps) {
  const parsed = parseModelId(input.model);
  if (parsed === null) throw new Error("无法识别的 capy 模型 id：" + input.model);
  const resolve = deps.resolveCredentials || ((alias) => defaultResolveCredentials(deps, alias));
  const createJam = deps.createJam || ((account, orgId, modelId, text) => defaultCreateJam(deps, account, orgId, modelId, text));
  const deleteJam = deps.deleteJam || ((jwt, orgId, jamId) => defaultDeleteJam(deps, jwt, orgId, jamId));
  const { account, orgId } = await resolve(parsed.alias);
  const jamId = await createJam(account, orgId, parsed.model, input.prompt);
  try {
    let text = "";
    let rawUsage = null;
    for await (const chunk of deps.runTurn({
      token: account.jwt, orgId, jamId, send: async () => {}, text: "", signal: input.signal, timeoutMs: input.timeoutMs,
    })) {
      if (!chunk) continue;
      if (chunk.type === "delta") text += chunk.text || "";
      else if (chunk.type === "usage") rawUsage = chunk.usage || rawUsage;
      else if (chunk.type === "error") throw new Error(chunk.message || "capy 返回错误");
      else if (chunk.type === "aborted") throw abortError();
      else if (chunk.type === "done") {
        if (typeof chunk.text === "string" && chunk.text.length > 0) text = chunk.text;
        if (chunk.usage) rawUsage = chunk.usage;
      }
      // think / compacted：推理过程不算可见正文，忽略。
    }
    const usage = rawUsage ? mapUsage(rawUsage) : null;
    return { text, usage: usage || undefined };
  } finally {
    try { await deleteJam(account.jwt, orgId, jamId); } catch (_) { /* 删除失败只丢本地绑定，不影响结果 */ }
  }
}

// ---- cuko -------------------------------------------------------------------

async function probeCuko(input, deps) {
  const gateways = (await deps.readGateways()) || [];
  const gateway = gateways.find((g) => g && gatewayProviderId(g) === input.provider) || null;
  if (!gateway) throw new Error("Cuko API 网关不存在：" + input.provider);
  // cuckSessionId 用 fp_ 前缀 + runId：一次性会话，不传 providerSessionId，上游不会把它绑到用户会话。
  const cuckSessionId = "fp_" + String(input.runId || "probe").replace(/[^a-zA-Z0-9_]/g, "").slice(0, 40);
  const body = {
    cuckSessionId,
    model: input.model,
    requestId: "req_" + deps.ulid(),
    type: "user",
    input: [{ type: "text", text: input.prompt }],
  };
  let text = "";
  let rawUsage = null;
  for await (const event of deps.streamTurn({ baseUrl: gateway.baseUrl, token: gateway.token, body, signal: input.signal })) {
    if (!event) continue;
    if (event.type === "error") {
      const message = event.data && event.data.message ? String(event.data.message) : "Cuko API 返回错误";
      throw new Error(message);
    }
    if (event.type === "message") {
      const out = event.data && Array.isArray(event.data.output) ? event.data.output : [];
      for (const piece of out) text += String(piece);
    } else if (event.type === "done") {
      if (event.data && event.data.usage) rawUsage = event.data.usage;
    }
  }
  const usage = rawUsage ? mapUsage(rawUsage) : null;
  return { text, usage: usage || undefined };
}

// ---- magpie -----------------------------------------------------------------

async function probeMagpie(input, deps) {
  const service = deps.getMagpieService ? deps.getMagpieService() : null;
  if (!service || !service.snapshot || !service.host || typeof service.host.fetchStream !== "function") {
    throw new Error("Magpie 插件服务未启动");
  }
  const route = service.snapshot.routes && service.snapshot.routes[input.provider];
  if (!route) throw new Error("Magpie 路由不存在：" + input.provider);
  const model = (route.models || []).find((m) => m && m.id === input.model);
  if (!model) throw new Error("Magpie 模型不存在：" + input.model);
  // 只读选号：不调用 pick*，不写 rest/serving/drains/quotaPicks，失败也不写休息状态。
  const account = pickMagpieAccountReadOnly(service, route);
  if (!account) throw new Error("账号休息中");
  const npm = model.npm || route.npm || "";
  const protocol = protocolForNpm(npm);
  const body = encodeRequest(protocol, {
    messages: [{ role: "user", content: [{ type: "text", text: input.prompt }] }],
    maxTokens: input.maxTokens,
    temperature: 0,
  }, model, new Map());
  const payload = Buffer.from(JSON.stringify(body), "utf8").toString("base64");
  const stream = service.host.fetchStream({
    provider: route.providerId,
    account,
    model: model.apiId || model.id,
    npm,
    protocol,
    modelUrl: model.url || "",
    url: "",
    method: "POST",
    headers: {},
    body: payload,
    session: "",
    effort: "",
  }, input.signal);
  const iterator = stream[Symbol.asyncIterator]();
  const first = await iterator.next();
  if (first.done) throw new Error("magpie 插件没有返回响应");
  const head = first.value;
  if (!head || head.type !== "head") throw new Error("magpie 插件响应格式错误");
  if (head.status < 200 || head.status >= 300) {
    const pieces = [];
    for (;;) {
      const next = await iterator.next();
      if (next.done) break;
      if (next.value && next.value.type === "chunk") pieces.push(next.value.data);
    }
    const raw = Buffer.concat(pieces).toString("utf8").slice(0, 1600);
    let detail = raw;
    try {
      const parsed = JSON.parse(raw);
      detail = (parsed && parsed.error && (parsed.error.message || parsed.error.type)) || (parsed && parsed.message) || raw;
    } catch (_) { /* 非 JSON 正文按原文展示 */ }
    const error = new Error("HTTP " + head.status + (detail ? "：" + String(detail).slice(0, 400) : ""));
    error.status = head.status;
    throw error;
  }
  const chunks = (async function* () {
    for (;;) {
      const next = await iterator.next();
      if (next.done) return;
      if (next.value && next.value.type === "chunk") yield next.value.data;
    }
  })();
  let text = "";
  let usage = null;
  for await (const chunk of translateStream(protocol, chunks)) {
    if (!chunk) continue;
    if (chunk.type === "text-delta") text += chunk.text || "";
    else if (chunk.type === "usage" && chunk.usage) usage = chunk.usage;
    else if (chunk.type === "finish") {
      const reason = chunk.reason || {};
      if (reason.kind === "error") {
        const failure = reason.failure || {};
        const error = new Error(failure.message || "magpie 上游返回错误");
        if (failure.status) error.status = failure.status;
        if (failure.code) error.code = failure.code;
        throw error;
      }
      if (reason.kind === "aborted") throw abortError();
    }
  }
  return { text, usage: usage || undefined, status: head.status };
}

// ---- external (宿主 llm.prepareCall) -----------------------------------------

/** 收集宿主 StreamChunk 的可见正文与 usage；finish error/aborted 转成异常。 */
async function collectHostStream(iterable, signal) {
  let deltas = "";
  let blocks = "";
  let usage = null;
  for await (const chunk of iterable) {
    if (!chunk) continue;
    if (chunk.type === "text-delta") deltas += chunk.text || "";
    else if (chunk.type === "block-end" && chunk.block && chunk.block.type === "text") blocks += chunk.block.text || "";
    else if (chunk.type === "usage" && chunk.usage) usage = chunk.usage;
    else if (chunk.type === "finish") {
      const reason = chunk.reason || {};
      if (reason.kind === "error") {
        const failure = reason.failure || {};
        const error = new Error(failure.message || "模型请求失败");
        if (failure.code) error.code = failure.code;
        if (failure.status) error.status = failure.status;
        throw error;
      }
      if (reason.kind === "aborted") {
        if (signal && signal.aborted) throw abortError();
        const failure = reason.failure || {};
        throw new Error(failure.message || "请求已中止");
      }
    }
  }
  return { text: deltas.length > 0 ? deltas : blocks, usage: usage || undefined };
}

/** 宿主 prepareCall 返回的 config 冻结且与 stream(options) 逐字段比对，必须原样带上。 */
function externalOptions(prepared, input, prompt, withTemperature) {
  const config = prepared.config && typeof prepared.config === "object" ? prepared.config : {};
  const options = Object.assign({}, config, {
    provider: config.provider || input.provider,
    model: config.model || input.model,
    messages: [{ role: "user", content: [{ type: "text", text: prompt }] }],
    signal: input.signal,
  });
  // 不传 sessionId / tools / purpose：无会话绑定、不进会话历史、不触发工具声明。
  delete options.sessionId;
  delete options.tools;
  delete options.toolHistory;
  delete options.purpose;
  if (!withTemperature) delete options.temperature;
  return options;
}

async function probeExternal(input, deps) {
  const llm = deps.getLlm ? deps.getLlm() : null;
  if (!llm || typeof llm.prepareCall !== "function") {
    const error = new Error("宿主未暴露统一调用接口，无法只读探测");
    error.code = "NO_PREPARE_CALL";
    throw error;
  }
  const maxTokens = Number(input.maxTokens) > 0 ? Math.floor(Number(input.maxTokens)) : 120;
  // 先带 temperature: 0；个别推理模型拒绝 temperature 时去掉它重试一次（“如支持”）。
  for (const withTemperature of [true, false]) {
    const config = withTemperature
      ? { provider: input.provider, model: input.model, temperature: 0, maxTokens }
      : { provider: input.provider, model: input.model, maxTokens };
    let prepared;
    try {
      prepared = await llm.prepareCall(config, input.signal);
    } catch (error) {
      if (withTemperature && /temperature/i.test(String(error && error.message || error))) continue;
      throw error;
    }
    if (!prepared || typeof prepared.stream !== "function") throw new Error("宿主未返回可用的模型调用");
    try {
      const out = await collectHostStream(prepared.stream(externalOptions(prepared, input, input.prompt, withTemperature)), input.signal);
      return { text: out.text, usage: out.usage };
    } catch (error) {
      if (withTemperature && /temperature/i.test(String(error && error.message || error))) continue;
      throw error;
    }
  }
  throw new Error("模型请求失败");
}

// ---- public entry -----------------------------------------------------------

function defaultDeps() {
  return {
    callApp,
    runTurn,
    mapUsage,
    newJamId,
    newRequestId,
    mintSessionToken,
    readAccounts: () => readAccounts(dataDir()),
    readGateways,
    streamTurn: null,
    getMagpieService,
    getLlm: null,
    ulid,
  };
}

/** 延迟取 streamTurn：便于单测用 deps.streamTurn 替身，不必触网。 */
async function streamTurnDefault(options) {
  const mod = await import("../cuko/client.js");
  return mod.streamTurn(options);
}

/**
 * 对指定 provider/model 跑一个探针，统一返回 { ok, text, usage?, error?, status?, timeout?, aborted? }。
 * 超时由本函数统一控制（AbortController + 定时器），并与外部 signal（批次取消）联动。
 * @param {string} provider DSH provider id
 * @param {string} model 模型 id
 * @param {{ id: string, prompt: string, maxTokens?: number }} probe 探针定义
 * @param {{ signal?: AbortSignal, timeoutMs?: number, runId?: string, ctx?: object, deps?: object }} [options]
 */
export async function probeOnce(provider, model, probe, options = {}) {
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const outer = options.signal;
  if (outer && outer.aborted) return { ok: false, error: "请求已取消", aborted: true };
  const prompt = String(probe && probe.prompt || "");
  if (prompt.trim().length === 0) return { ok: false, error: "探针文本为空" };
  const maxTokens = Number(probe && probe.maxTokens) > 0 ? Math.floor(Number(probe.maxTokens)) : 120;
  const deps = Object.assign(defaultDeps(), options.deps || {});
  if (typeof deps.streamTurn !== "function") deps.streamTurn = streamTurnDefault;
  if (typeof deps.getLlm !== "function") {
    const ctx = options.ctx;
    deps.getLlm = () => (ctx && typeof ctx.get === "function" ? ctx.get("llm") : null);
  }
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; try { controller.abort(); } catch (_) { /* ignore */ } }, timeoutMs);
  if (timer && typeof timer.unref === "function") timer.unref();
  const onOuterAbort = () => { try { controller.abort(); } catch (_) { /* ignore */ } };
  if (outer) outer.addEventListener("abort", onOuterAbort, { once: true });
  const input = { provider, model, prompt, maxTokens, signal: controller.signal, timeoutMs, runId: options.runId || "" };
  try {
    const source = sourceOfProvider(provider);
    let out;
    if (source === "capy") out = await probeCapy(input, deps);
    else if (source === "cuko") out = await probeCuko(input, deps);
    else if (source === "magpie") out = await probeMagpie(input, deps);
    else out = await probeExternal(input, deps);
    const text = String(out && out.text || "");
    if (text.trim().length === 0) {
      return { ok: false, error: "空响应", status: out && out.status, usage: out && out.usage };
    }
    return {
      ok: true,
      text: text.length > MAX_RESPONSE_CHARS ? text.slice(0, MAX_RESPONSE_CHARS) : text,
      usage: out && out.usage ? out.usage : undefined,
      status: out && out.status,
    };
  } catch (error) {
    if (timedOut) {
      return { ok: false, error: "请求超时（" + Math.round(timeoutMs / 1000) + " 秒）", timeout: true };
    }
    if (outer && outer.aborted) return { ok: false, error: "请求已取消", aborted: true };
    const message = errText(error);
    const isTimeout = /超时|timed?\s*out/i.test(message);
    return {
      ok: false,
      error: message,
      status: statusOf(error),
      timeout: isTimeout || undefined,
      aborted: isAbort(error) || undefined,
    };
  } finally {
    clearTimeout(timer);
    if (outer) outer.removeEventListener("abort", onOuterAbort);
  }
}
