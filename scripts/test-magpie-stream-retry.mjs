// cuckoo 自控流式重试 / 每账号 5 次重试后切换账号回归测试（见 docs/requirements/261229-8m2k4p-magpie-stream-retry.md）：
// - 未 yield 前失败：同账号初始 1 次 + 最多 5 次重试（6 次尝试）后切下一个候选账号；每个账号预算独立；全部耗尽 exhaustedError/原错误；
// - 5xx 重试 5 次后休息 30 分钟并换号；429/402 保持立即休息换号；4xx/上下文超限保持既有行为；
// - 流式中途 terminated / 网络错误：不重复输出，抛 MAGPIE_STREAM_RETRY 交 DSH 整步重跑；重跑/换号由 cuckoo 链状态控制，
//   与 DSH normal mode 的 maxRetries=账号数×6−1 上限配合，不 5×5 放大；
// - 流式中途加载器错误：同账号 6 次尝试后终止、不换号；
// - fetch-error：loader-host 回传的 message/code/causeCode/status/hasHead/phase 经 host.js 保留到父进程 Error；
// - 链键/链状态：跨调用续跑、system/developer 消息不换键、TTL/容量清理、账号列表变化 reconcile。
// 不启动真实加载器子进程、不访问网络；用临时 DSH_CUCKOO_DATA 隔离落盘。
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "cuckoo-stream-retry-"));
process.env.DSH_CUCKOO_DATA = tmpData;
after(() => { fs.rmSync(tmpData, { recursive: true, force: true }); });

const {
  MAGPIE_LOADER_RETRY_CODE,
} = await import("../lib/magpie/retry.js");
const {
  MAGPIE_RETRY_MAX,
  MAGPIE_ATTEMPTS_PER_ACCOUNT,
  MAGPIE_STREAM_RETRY_CODE,
  RETRY_CHAIN_TTL_MS,
  RETRY_CHAIN_MAX,
  magpieRetryPolicyFor,
  internalRetryDelayMs,
  streamRetryKey,
  acquireRetryChain,
  saveRetryChain,
  clearRetryChain,
  streamRetryChainCount,
  resetStreamRetryChains,
  reconcileRetryChain,
} = await import("../lib/magpie/stream-retry.js");
const {
  magpieGenerate,
  REST_MS,
  EMPTY_RESPONSE_CODE,
  EMPTY_RESPONSE_MESSAGE,
  isVisibleOutputChunk,
} = await import("../lib/magpie/generate.js");
const { MagpieService } = await import("../lib/magpie/service.js");
const { fetchErrorFacts, errorFromFacts, errorPayload, isTerminatedError } = await import("../lib/magpie/fetch-error.js");
const { MagpieHost } = await import("../lib/magpie/host.js");

beforeEach(() => { resetStreamRetryChains(); });

function makeService(host) {
  const svc = new MagpieService({});
  svc.host = host;
  svc.ready = true;
  svc.disposed = false;
  svc.snapshot = { providers: {}, routes: {} };
  return svc;
}

function makeHost(plans) {
  const queue = plans.slice();
  const calls = [];
  return {
    child: {},
    stopped: false,
    calls,
    fetchStream(params, signal) {
      calls.push({ params, signal });
      const next = queue.length > 1 ? queue.shift() : queue[0];
      return next(params, signal);
    },
  };
}

function sse(obj) {
  return Buffer.from("data: " + JSON.stringify(obj) + "\n\n", "utf8");
}

function textChunk(text) {
  return sse({ choices: [{ delta: { content: text }, finish_reason: "stop" }] });
}

function okStream(text) {
  return async function* () {
    yield { type: "head", status: 200, headers: {} };
    yield { type: "chunk", data: textChunk(text) };
  };
}

function failBeforeHead(error) {
  return async function* () { throw error; };
}

function failMidStream(partial, error) {
  return async function* () {
    yield { type: "head", status: 200, headers: {} };
    for (const chunk of partial) yield { type: "chunk", data: chunk };
    throw error;
  };
}

function httpErrorStream(status, message) {
  return async function* () {
    yield { type: "head", status, headers: {} };
    yield { type: "chunk", data: Buffer.from(JSON.stringify({ error: { message } }), "utf8") };
  };
}

// 空响应流：仅 reasoning + usage + stop（复现真实会话 620e7937：只有 reasoning，无正文/工具调用）。
function emptyReasoningStream() {
  return async function* () {
    yield { type: "head", status: 200, headers: {} };
    yield { type: "chunk", data: sse({ choices: [{ delta: { reasoning_content: "think only" } }] }) };
    yield { type: "chunk", data: sse({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } }) };
  };
}

// 上游直接空 stop：除 head 外只产生 finish stop，没有任何 chunk yield 给 DSH（走内部重试路径）。
function emptyDirectStream() {
  return async function* () {
    yield { type: "head", status: 200, headers: {} };
    yield { type: "chunk", data: sse({ choices: [{ delta: {}, finish_reason: "stop" }] }) };
  };
}

function whitespaceOnlyStream() {
  return async function* () {
    yield { type: "head", status: 200, headers: {} };
    yield { type: "chunk", data: sse({ choices: [{ delta: { content: "  \n\t " } }] }) };
  };
}

function usageOnlyStream() {
  return async function* () {
    yield { type: "head", status: 200, headers: {} };
    yield { type: "chunk", data: sse({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 0, total_tokens: 5 } }) };
  };
}

function toolCallStream() {
  return async function* () {
    yield { type: "head", status: 200, headers: {} };
    yield { type: "chunk", data: sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "run_code", arguments: "{\"code\":\"1\"}" } }] } }] }) };
    yield { type: "chunk", data: sse({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }) };
  };
}

function reasoningMaxTokensStream() {
  return async function* () {
    yield { type: "head", status: 200, headers: {} };
    yield { type: "chunk", data: sse({ choices: [{ delta: { reasoning_content: "thinking until cutoff" } }] }) };
    yield { type: "chunk", data: sse({ choices: [{ delta: {}, finish_reason: "length" }] }) };
  };
}

function emptyMaxTokensStream() {
  return async function* () {
    yield { type: "head", status: 200, headers: {} };
    yield { type: "chunk", data: sse({ choices: [{ delta: {}, finish_reason: "length" }] }) };
  };
}

function toolCallsFinishWithoutBlockStream() {
  return async function* () {
    yield { type: "head", status: 200, headers: {} };
    yield { type: "chunk", data: sse({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }) };
  };
}

function routeFor(providerId, accounts = [providerId], routing = "order", apiId = providerId + "-api") {
  const routeId = "cuckoo-magpie-" + providerId;
  return {
    routeId, providerId, account: accounts[0], accounts, routing,
    name: providerId + " route", npm: "@ai-sdk/openai-compatible", api: "",
    models: [{ id: providerId + "-model", name: "Demo", apiId, npm: "@ai-sdk/openai-compatible", inputModalities: ["text"] }],
    listError: "",
  };
}

function optionsFor(route, extra = {}) {
  return {
    provider: route.routeId,
    model: route.models[0].id,
    messages: [{ role: "user", content: [{ type: "text", text: "hi" }], source: { kind: "user" } }],
    sessionId: "sess-" + route.providerId,
    signal: new AbortController().signal,
    ...extra,
  };
}

async function collect(gen) {
  const chunks = [];
  try {
    for await (const chunk of gen) chunks.push(chunk);
    return { chunks, error: null };
  } catch (error) {
    return { chunks, error };
  }
}

function depsFor(state, delayLog = []) {
  return {
    getService: () => state.service,
    getRoute: (provider) => state.routes[provider] || null,
    retrySleep: async (ms) => { delayLog.push(ms); },
    readyWait: { timeoutMs: 50, pollMs: 5 },
  };
}

function textOfChunks(chunks) {
  return chunks.filter((c) => c.type === "text-delta").map((c) => c.text).join("");
}

function terminatedMidStream() {
  return errorFromFacts({
    message: "terminated", name: "TypeError", causeCode: "UND_ERR_SOCKET", causeMessage: "other side closed",
    status: 200, hasHead: true, phase: "stream",
  }, "fetch 失败");
}

function terminatedBeforeHead() {
  return errorFromFacts({ message: "terminated", name: "TypeError", causeCode: "UND_ERR_SOCKET", causeMessage: "other side closed", hasHead: false, phase: "request" }, "fetch 失败");
}

const MID_PARTIAL = [sse({ choices: [{ delta: { reasoning_content: "partial reasoning" } }] })];

// 模拟 DSH llm-retry normal mode 的整步重跑：failure.code ∈ retryableCodes 且未达 maxRetries 才继续。
async function runWithDshRetry(route, options, state, delayLog) {
  const policy = magpieRetryPolicyFor(route);
  const deps = depsFor(state, delayLog);
  const attempts = [];
  let retries = 0;
  for (;;) {
    const result = await collect(magpieGenerate(options, null, deps));
    attempts.push(result);
    const error = result.error;
    const retryable = !!error && !!error.failure && policy.retryableCodes.includes(error.failure.code);
    if (retryable && retries < policy.maxRetries) { retries += 1; continue; }
    return { policy, attempts, retries, final: result, retryableAtStop: retryable };
  }
}

test("streamRetryKey：同一步请求稳定；新用户消息/工具结果/模型/purpose 变化换键；system/developer 消息不影响", () => {
  const base = { sessionId: "k-sess", provider: "p", model: "m", messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] };
  const k0 = streamRetryKey(base);
  assert.equal(streamRetryKey({ ...base, messages: [{ ...base.messages[0] }] }), k0);
  // DSH 整步重跑可能追加 system/developer 消息：不能因此新开链（否则预算会被放大）
  assert.equal(streamRetryKey({
    ...base,
    messages: [
      { role: "system", content: [{ type: "text", text: "sys" }] },
      ...base.messages,
      { role: "developer", content: [{ type: "text", text: "dev" }] },
    ],
  }), k0);
  assert.notEqual(streamRetryKey({ ...base, messages: [...base.messages, { role: "user", content: [{ type: "text", text: "again" }] }] }), k0, "新用户消息换键");
  assert.notEqual(streamRetryKey({ ...base, messages: [...base.messages, { role: "tool", toolCallId: "t1", content: [{ type: "text", text: "out" }] }] }), k0, "工具结果换键");
  assert.notEqual(streamRetryKey({ ...base, model: "other" }), k0);
  assert.notEqual(streamRetryKey({ ...base, purpose: "title" }), k0);
  assert.notEqual(streamRetryKey({ ...base, sessionId: "k-sess2" }), k0);
  assert.notEqual(streamRetryKey({ ...base, provider: "p2" }), k0);
});

test("链状态：跨调用保留、TTL 过期清理、容量上限与主动清理", () => {
  resetStreamRetryChains();
  const opts = { sessionId: "chain-ttl", provider: "p", model: "m", messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] };
  const t0 = 1_000_000;
  const c1 = acquireRetryChain(opts, t0);
  c1.account = "a";
  c1.attemptsOnAccount = 2;
  saveRetryChain(c1, t0);
  const c2 = acquireRetryChain(opts, t0 + 1000);
  assert.equal(c2, c1, "同一请求命中同一链");
  assert.equal(c2.attemptsOnAccount, 2);
  const c3 = acquireRetryChain(opts, t0 + 1000 + RETRY_CHAIN_TTL_MS + 1);
  assert.notEqual(c3, c1, "TTL 过期后新链");
  assert.equal(c3.attemptsOnAccount, 0);
  resetStreamRetryChains();
  for (let i = 0; i < RETRY_CHAIN_MAX + 5; i += 1) {
    const o = { ...opts, sessionId: "chain-cap-" + i };
    const c = acquireRetryChain(o, t0 + 10);
    saveRetryChain(c, t0 + 10);
  }
  assert.ok(streamRetryChainCount() <= RETRY_CHAIN_MAX, "容量上限");
  const keep = acquireRetryChain(opts, t0 + 20);
  clearRetryChain(keep.key);
  assert.equal(acquireRetryChain(opts, t0 + 20) === keep, false, "主动清理后重建");
});

test("reconcileRetryChain：保留原候选顺序、追加新账号、当前账号被移除时落到下一个并重置预算", () => {
  const chain = { candidates: ["a", "b", "c"], index: 1, account: "b", attemptsOnAccount: 3 };
  reconcileRetryChain(chain, { accounts: ["a", "b", "c"] });
  assert.deepEqual(chain.candidates, ["a", "b", "c"]);
  assert.equal(chain.account, "b");
  assert.equal(chain.attemptsOnAccount, 3, "当前账号仍存在时保留预算");
  reconcileRetryChain(chain, { accounts: ["a", "c", "d"] });
  assert.deepEqual(chain.candidates, ["a", "c", "d"], "保留原顺序并追加新账号");
  assert.equal(chain.account, "c", "当前账号被移除 → 落到原顺序中它之后的第一个仍存在账号");
  assert.equal(chain.index, 1);
  assert.equal(chain.attemptsOnAccount, 0, "新账号重新获得 5 次重试预算");
});

test("内部退避：400/800/1600/2000/2000ms 封顶", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((n) => internalRetryDelayMs(n)), [400, 800, 1600, 2000, 2000, 2000]);
});

test("预发送失败（quota 候选）：账号 A 第 6 次失败后切到账号 B（第 7 次落到 B）并成功", async () => {
  const providerId = "stream-switch";
  const route = routeFor(providerId, [providerId, providerId + "#2"], "quota");
  const plans = [
    ...Array.from({ length: 6 }, () => failBeforeHead(terminatedBeforeHead())),
    okStream("from-b"),
  ];
  const host = makeHost(plans);
  const svc = makeService(host);
  const state = { service: svc, routes: { [route.routeId]: route } };
  const options = optionsFor(route);
  const delays = [];
  const res = await collect(magpieGenerate(options, null, depsFor(state, delays)));
  assert.equal(res.error, null);
  assert.equal(textOfChunks(res.chunks), "from-b");
  assert.deepEqual(host.calls.map((c) => c.params.account), [
    providerId, providerId, providerId, providerId, providerId, providerId, providerId + "#2",
  ], "第 6 次失败后切号，第 7 次落到新账号");
  assert.deepEqual(delays, [400, 800, 1600, 2000, 2000], "每账号内 5 次重试退避；切号不 sleep");
  assert.equal(svc.quotaPicks[providerId].account, providerId + "#2");
  assert.equal(svc.serving[options.sessionId].account, providerId + "#2");
  assert.equal(streamRetryChainCount(), 0, "成功后清理链");
  assert.equal(svc.accountInFlight(providerId, providerId), 0);
  assert.equal(svc.accountInFlight(providerId, providerId + "#2"), 0);
});

test("每个账号预算独立：两个账号各 6 次首包前失败后抛 exhaustedError（不 5×5 放大）", async () => {
  const providerId = "stream-exhaust-pre";
  const route = routeFor(providerId, [providerId, providerId + "#2"], "rotate");
  const host = makeHost([failBeforeHead(terminatedBeforeHead())]);
  const svc = makeService(host);
  const state = { service: svc, routes: { [route.routeId]: route } };
  const delays = [];
  const res = await collect(magpieGenerate(optionsFor(route), null, depsFor(state, delays)));
  assert.equal(host.calls.length, 12, "2 个账号 × 6 次尝试");
  assert.deepEqual(host.calls.map((c) => c.params.account), [
    providerId, providerId, providerId, providerId, providerId, providerId,
    providerId + "#2", providerId + "#2", providerId + "#2", providerId + "#2", providerId + "#2", providerId + "#2",
  ]);
  assert.deepEqual(delays, [400, 800, 1600, 2000, 2000, 400, 800, 1600, 2000, 2000], "每个账号独立 5 次重试退避");
  assert.equal(res.error.message.includes("所有 Magpie 账号都请求失败，已依次尝试 2 个账号"), true, res.error.message);
  assert.equal(res.error.message.includes("terminated"), true, "聚合错误保留最后一次错误");
  assert.equal(res.error.code, undefined, "终态错误不带 DSH 可重试 code");
  assert.equal(streamRetryChainCount(), 0);
  assert.deepEqual(svc.rest[providerId] || {}, {}, "terminated 不按 429/5xx 记休息");
});

test("5xx（drain 候选）：同账号重试 5 次后休息 30 分钟并切下一个账号；全耗尽则 exhaustedError", async () => {
  // A) 首个账号 6 次 500 → 休息并切到第二个账号成功
  {
    const providerId = "stream-5xx";
    const route = routeFor(providerId, [providerId, providerId + "#2"], "drain");
    const plans = [
      ...Array.from({ length: 6 }, () => httpErrorStream(500, "upstream boom")),
      okStream("after-5xx"),
    ];
    const host = makeHost(plans);
    const svc = makeService(host);
    const state = { service: svc, routes: { [route.routeId]: route } };
    const delays = [];
    const res = await collect(magpieGenerate(optionsFor(route), null, depsFor(state, delays)));
    assert.equal(res.error, null);
    assert.equal(textOfChunks(res.chunks), "after-5xx");
    assert.deepEqual(host.calls.map((c) => c.params.account), [
      providerId, providerId, providerId, providerId, providerId, providerId, providerId + "#2",
    ]);
    assert.deepEqual(delays, [400, 800, 1600, 2000, 2000]);
    const rest = svc.rest[providerId] && svc.rest[providerId][providerId];
    assert.ok(rest, "5xx 账号耗尽后记休息");
    assert.ok(rest.until > Date.now() + REST_MS - 5000 && rest.until <= Date.now() + REST_MS + 5000, "固定休息 30 分钟");
    assert.equal(rest.status, 500);
    assert.equal(svc.drains[providerId].account, providerId + "#2", "drain 指针跟到成功的账号");
    assert.equal(streamRetryChainCount(), 0);
  }
  // B) 两个账号都 6 次 500 → 都休息 + exhaustedError
  {
    const providerId = "stream-5xx-all";
    const route = routeFor(providerId, [providerId, providerId + "#2"], "rotate");
    const host = makeHost([httpErrorStream(503, "unavailable")]);
    const svc = makeService(host);
    const state = { service: svc, routes: { [route.routeId]: route } };
    const res = await collect(magpieGenerate(optionsFor(route), null, depsFor(state)));
    assert.equal(host.calls.length, 12);
    assert.ok(svc.rest[providerId] && svc.rest[providerId][providerId]);
    assert.ok(svc.rest[providerId] && svc.rest[providerId][providerId + "#2"]);
    assert.equal(res.error.message.includes("所有 Magpie 账号都请求失败，已依次尝试 2 个账号"), true, res.error.message);
    assert.equal(res.error.message.includes("HTTP 503"), true, res.error.message);
    assert.equal(res.error.code, undefined);
    assert.equal(streamRetryChainCount(), 0);
  }
});

test("429/402/余额不足措辞：保持立即休息 30 分钟并换号，不在同一账号上重试", async () => {
  const cases = [
    { providerId: "stream-429", status: 429, message: "rate limited", restStatus: 429 },
    { providerId: "stream-402", status: 402, message: "payment required", restStatus: 402 },
    { providerId: "stream-broke", status: 429, message: "Credits exhausted", restStatus: 429 },
  ];
  for (const c of cases) {
    resetStreamRetryChains();
    const route = routeFor(c.providerId, [c.providerId, c.providerId + "#2"], "rotate");
    const host = makeHost([httpErrorStream(c.status, c.message), okStream("after-quota")]);
    const svc = makeService(host);
    const state = { service: svc, routes: { [route.routeId]: route } };
    const delays = [];
    const res = await collect(magpieGenerate(optionsFor(route), null, depsFor(state, delays)));
    assert.equal(res.error, null, c.providerId);
    assert.equal(textOfChunks(res.chunks), "after-quota", c.providerId);
    assert.deepEqual(host.calls.map((x) => x.params.account), [c.providerId, c.providerId + "#2"], c.providerId + "：立即换号，不重试");
    assert.deepEqual(delays, [], c.providerId + "：quota 类不等待重试");
    const rest = svc.rest[c.providerId] && svc.rest[c.providerId][c.providerId];
    assert.ok(rest && rest.until > Date.now(), c.providerId + "：记 30 分钟休息");
    assert.equal(rest.status, c.restStatus);
    assert.equal(streamRetryChainCount(), 0);
  }
});

test("其它 4xx 非上下文超限：不重试不换号直接抛；最后候选遇到 4xx 时保留 exhaustedError 聚合", async () => {
  // 首个账号 400：直接抛，不重试/不换号
  {
    const providerId = "stream-400";
    const route = routeFor(providerId, [providerId, providerId + "#2"], "rotate");
    const host = makeHost([httpErrorStream(400, "bad request")]);
    const svc = makeService(host);
    const state = { service: svc, routes: { [route.routeId]: route } };
    const res = await collect(magpieGenerate(optionsFor(route), null, depsFor(state)));
    assert.equal(host.calls.length, 1);
    assert.equal(res.error.message, "上游 HTTP 400：bad request");
    assert.equal(res.error.code, undefined);
    assert.deepEqual(svc.rest[providerId] || {}, {});
    assert.equal(streamRetryChainCount(), 0);
  }
  // 前两个账号 429 耗尽、最后一个账号 400：沿用既有 exhaustedError 聚合（attempts.length > 1 且最后一个候选）
  {
    const providerId = "stream-400-last";
    const route = routeFor(providerId, [providerId, providerId + "#2", providerId + "#3"], "rotate");
    const host = makeHost([httpErrorStream(429, "rate limited"), httpErrorStream(429, "rate limited"), httpErrorStream(400, "bad request")]);
    const svc = makeService(host);
    const state = { service: svc, routes: { [route.routeId]: route } };
    const res = await collect(magpieGenerate(optionsFor(route), null, depsFor(state)));
    assert.equal(host.calls.length, 3);
    // 与既有 exhaustedError 一致：attempts 只有前两个 429 账号，最后错误是第三个账号的 400
    assert.equal(res.error.message.includes("所有 Magpie 账号都被限流（429），已自动依次尝试 2 个账号"), true, res.error.message);
    assert.equal(res.error.message.includes("最后一次错误：上游 HTTP 400：bad request"), true, res.error.message);
    assert.equal(res.error.code, undefined);
  }
});

test("流式中途 terminated（已 yield 分片）：不内部重放，抛 MAGPIE_STREAM_RETRY；重试成功且只输出新内容", async () => {
  const providerId = "stream-mid";
  const route = routeFor(providerId, [providerId], "order");
  const host = makeHost([failMidStream(MID_PARTIAL, terminatedMidStream()), okStream("hello")]);
  const svc = makeService(host);
  const state = { service: svc, routes: { [route.routeId]: route } };
  const options = optionsFor(route);
  const deps = depsFor(state);
  const first = await collect(magpieGenerate(options, null, deps));
  assert.deepEqual(first.chunks.map((c) => c.type), ["block-start", "reasoning-delta"]);
  assert.equal(first.error.message, "terminated");
  assert.equal(first.error.code, MAGPIE_STREAM_RETRY_CODE, "已 yield 后交 DSH 整步重跑");
  assert.deepEqual(first.error.failure, { message: "terminated", code: MAGPIE_STREAM_RETRY_CODE });
  assert.equal(first.error.causeCode, "UND_ERR_SOCKET", "保留 undici 的 causeCode 供诊断");
  assert.equal(first.error.status, 200);
  assert.equal(first.error.hasHead, true);
  assert.equal(host.calls.length, 1, "generate.js 不在内部重放已 yield 的流");
  assert.equal(streamRetryChainCount(), 1, "链状态保留给 DSH 整步重跑");
  // 模拟 DSH 重试（同一步、同一 options）：新一次 stream 重新从头输出，不重复旧分片
  const second = await collect(magpieGenerate(options, null, deps));
  assert.equal(second.error, null);
  assert.equal(textOfChunks(second.chunks), "hello");
  assert.deepEqual(second.chunks.map((c) => c.type), ["block-start", "text-delta", "block-end", "finish"]);
  assert.equal(host.calls.length, 2);
  assert.equal(streamRetryChainCount(), 0, "成功后清理链");
  // 单账号路由 DSH 安全上限是 5 次重试（总 6 次尝试），本次只用了 1 次
  assert.equal(magpieRetryPolicyFor(route).maxRetries, 5);
  assert.equal(magpieRetryPolicyFor(route).retryableCodes.includes(MAGPIE_STREAM_RETRY_CODE), true);
});

test("流内上下文超限：保持 CONTEXT_WINDOW_EXCEEDED 交 compaction，不重试/不换号", async () => {
  const providerId = "stream-mid-overflow";
  const route = routeFor(providerId, [providerId, providerId + "#2"], "rotate");
  const host = makeHost([async function* () {
    yield { type: "head", status: 200, headers: {} };
    yield { type: "chunk", data: sse({ error: { message: "prompt is too long: 120000 tokens > 64000 maximum" } }) };
  }]);
  const svc = makeService(host);
  const state = { service: svc, routes: { [route.routeId]: route } };
  const res = await collect(magpieGenerate(optionsFor(route), null, depsFor(state)));
  assert.equal(res.error.code, "CONTEXT_WINDOW_EXCEEDED");
  assert.notEqual(res.error.code, MAGPIE_STREAM_RETRY_CODE);
  assert.equal(host.calls.length, 1, "上下文超限不走重试/换号");
  assert.equal(streamRetryChainCount(), 0);
});

test("流式中途 terminated：账号 A 6 次失败后第 7 次切到账号 B；DSH 重试 6 次（≤ 11），不放大", async () => {
  const providerId = "stream-mid-switch";
  const route = routeFor(providerId, [providerId, providerId + "#2"], "rotate");
  const plans = [
    ...Array.from({ length: 6 }, () => failMidStream(MID_PARTIAL, terminatedMidStream())),
    okStream("from-b"),
  ];
  const host = makeHost(plans);
  const svc = makeService(host);
  const state = { service: svc, routes: { [route.routeId]: route } };
  const options = optionsFor(route);
  const delays = [];
  const run = await runWithDshRetry(route, options, state, delays);
  assert.equal(run.policy.maxRetries, 11, "2 个账号 × 6 次尝试 - 1 = 11 次 DSH 重试上限");
  assert.equal(run.retries, 6, "6 次流式中途失败触发 6 次 DSH 重跑");
  assert.equal(run.attempts.length, 7, "6 次 A + 1 次 B");
  assert.equal(run.final.error, null);
  assert.equal(textOfChunks(run.final.chunks), "from-b");
  assert.deepEqual(host.calls.map((c) => c.params.account), [
    providerId, providerId, providerId, providerId, providerId, providerId, providerId + "#2",
  ], "第 6 次失败后切到 B，第 7 次（DSH 第 6 次重试）落到 B");
  for (let i = 0; i < 6; i += 1) {
    assert.equal(run.attempts[i].error.code, MAGPIE_STREAM_RETRY_CODE, "第 " + (i + 1) + " 次交 DSH 重跑");
    assert.equal(run.attempts[i].chunks.some((c) => c.type === "reasoning-delta"), true, "已 yield 半截 reasoning");
  }
  assert.equal(delays.length, 0, "已 yield 的流式中途重试由 DSH 退避控制，cuckoo 不叠加内部 sleep");
  assert.equal(streamRetryChainCount(), 0);
  assert.equal(svc.sticks[providerId][options.sessionId].account, providerId + "#2");
  assert.equal(svc.serving[options.sessionId].account, providerId + "#2");
});

test("流式中途 terminated：所有账号耗尽 → 12 次尝试后 exhaustedError，DSH 不再重试（不 5×5 放大）", async () => {
  const providerId = "stream-mid-exhaust";
  const route = routeFor(providerId, [providerId, providerId + "#2"], "rotate");
  const host = makeHost([failMidStream(MID_PARTIAL, terminatedMidStream())]);
  const svc = makeService(host);
  const state = { service: svc, routes: { [route.routeId]: route } };
  const options = optionsFor(route);
  const run = await runWithDshRetry(route, options, state, []);
  assert.equal(run.policy.maxRetries, 11);
  assert.equal(run.attempts.length, 12, "2 个账号 × 6 次尝试，总尝试数受控");
  assert.equal(run.retries, 11, "DSH 重试用满安全上限即停止");
  assert.equal(run.retryableAtStop, false, "最后一次抛的是不可重试错误（exhaustedError）");
  assert.equal(run.final.error.code, undefined, "exhaustedError 不带 MAGPIE_STREAM_RETRY code");
  assert.equal(run.final.error.message.includes("所有 Magpie 账号都请求失败，已依次尝试 2 个账号"), true, run.final.error.message);
  assert.equal(run.final.error.message.includes("terminated"), true, run.final.error.message);
  assert.equal(host.calls.length, 12);
  assert.deepEqual(host.calls.map((c) => c.params.account), [
    providerId, providerId, providerId, providerId, providerId, providerId,
    providerId + "#2", providerId + "#2", providerId + "#2", providerId + "#2", providerId + "#2", providerId + "#2",
  ]);
  assert.equal(streamRetryChainCount(), 0);
  for (const a of run.attempts.slice(0, 11)) assert.equal(a.error.code, MAGPIE_STREAM_RETRY_CODE);
});

test("混合计数：A 流式中途失败 1 次（DSH 重跑）；同一次重跑内 A 再 5 次首包前失败 → 内部切 B 成功", async () => {
  const providerId = "stream-mixed";
  const route = routeFor(providerId, [providerId, providerId + "#2"], "rotate");
  const plans = [
    failMidStream(MID_PARTIAL, terminatedMidStream()),
    ...Array.from({ length: 5 }, () => failBeforeHead(terminatedBeforeHead())),
    okStream("from-b"),
  ];
  const host = makeHost(plans);
  const svc = makeService(host);
  const state = { service: svc, routes: { [route.routeId]: route } };
  const options = optionsFor(route);
  const delays = [];
  const run = await runWithDshRetry(route, options, state, delays);
  assert.equal(run.retries, 1, "只有第 1 次流式中途失败需要 DSH 重跑；其余 5 次首包前失败在 generate 内消化");
  assert.equal(run.attempts.length, 2, "DSH 层只看到 2 次整步尝试");
  assert.equal(host.calls.length, 7, "A：1 次流式中途 + 5 次首包前；B：1 次成功");
  assert.deepEqual(host.calls.map((c) => c.params.account), [
    providerId, providerId, providerId, providerId, providerId, providerId, providerId + "#2",
  ]);
  assert.deepEqual(delays, [800, 1600, 2000, 2000], "第 2..5 次 A 失败后的内部重试退避；第 6 次耗尽切号");
  assert.equal(run.final.error, null);
  assert.equal(textOfChunks(run.final.chunks), "from-b");
  assert.equal(streamRetryChainCount(), 0);
});

test("流式中途加载器错误：同账号 6 次尝试后终止、不换号；DSH 重试 5 次后停止", async () => {
  const providerId = "stream-mid-loader";
  const route = routeFor(providerId, [providerId, providerId + "#2"], "rotate");
  const host = makeHost([failMidStream(MID_PARTIAL, new Error("magpie 插件加载器已停止"))]);
  const svc = makeService(host);
  const state = { service: svc, routes: { [route.routeId]: route } };
  const options = optionsFor(route);
  const run = await runWithDshRetry(route, options, state, []);
  assert.equal(run.retries, 5, "加载器错误也占账号预算：5 次 DSH 重试后第 6 次尝试终止");
  assert.equal(run.attempts.length, 6);
  assert.equal(run.retryableAtStop, false);
  assert.equal(run.final.error.message, "magpie 插件加载器已停止");
  assert.equal(run.final.error.code, MAGPIE_LOADER_RETRY_CODE, "终态是加载器 code，不是 STREAM code");
  assert.deepEqual(host.calls.map((c) => c.params.account), Array(6).fill(providerId), "加载器问题不换号（账号 B 从未请求）");
  assert.equal(streamRetryChainCount(), 0);
  assert.deepEqual(svc.rest[providerId] || {}, {});
});

test("流式中途中止（用户取消）：不重试、不打 STREAM code、清理链状态", async () => {
  const providerId = "stream-abort";
  const route = routeFor(providerId, [providerId], "order");
  const controller = new AbortController();
  const abortError = new Error("请求已取消");
  abortError.name = "AbortError";
  // 流式输出中途用户取消：先 yield head + 半截 reasoning，再 abort 并抛 AbortError
  const host = makeHost([async function* () {
    yield { type: "head", status: 200, headers: {} };
    yield { type: "chunk", data: MID_PARTIAL[0] };
    controller.abort();
    throw abortError;
  }]);
  const svc = makeService(host);
  const state = { service: svc, routes: { [route.routeId]: route } };
  const options = optionsFor(route, { signal: controller.signal });
  const res = await collect(magpieGenerate(options, null, depsFor(state)));
  assert.equal(res.chunks.some((c) => c.type === "reasoning-delta"), true, "取消前已 yield 半截输出");
  assert.equal(res.error.name, "AbortError");
  assert.equal(res.error.code, undefined, "取消不打 MAGPIE_STREAM_RETRY");
  assert.equal(host.calls.length, 1, "取消不重试");
  assert.equal(streamRetryChainCount(), 0, "取消后清理链");
});

test("fetch-error：facts 保留 message/code/causeCode/status/hasHead/phase；errorFromFacts/errorPayload 可往返", () => {
  const cause = Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" });
  const terminated = new TypeError("terminated", { cause });
  const streamFacts = fetchErrorFacts(terminated, 200);
  assert.deepEqual(streamFacts, {
    message: "terminated", name: "TypeError", causeCode: "UND_ERR_SOCKET", causeMessage: "other side closed",
    hasHead: true, status: 200, phase: "stream",
  });
  const beforeFacts = fetchErrorFacts(terminated, null);
  assert.equal(beforeFacts.message, "terminated");
  assert.equal(beforeFacts.hasHead, false);
  assert.equal(beforeFacts.phase, "request");
  assert.equal(beforeFacts.status, undefined);
  const reset = Object.assign(new Error("socket reset"), { code: "ECONNRESET" });
  assert.equal(fetchErrorFacts(reset, null).code, "ECONNRESET");
  // 还原成父进程 Error：message 保持原样，字段为 own property
  const restored = errorFromFacts(streamFacts, "fetch 失败");
  assert.equal(restored.message, "terminated");
  assert.equal(restored.name, "TypeError");
  assert.equal(restored.causeCode, "UND_ERR_SOCKET");
  assert.equal(restored.status, 200);
  assert.equal(restored.hasHead, true);
  assert.equal(restored.phase, "stream");
  assert.equal(isTerminatedError(restored), true);
  assert.equal(isTerminatedError(new Error("上游 HTTP 400")), false);
  // 序列化 payload 保留全部事实（loader-host → host.js）
  assert.deepEqual(errorPayload(restored), {
    message: "terminated", name: "TypeError", causeCode: "UND_ERR_SOCKET", causeMessage: "other side closed",
    status: 200, hasHead: true, phase: "stream",
  });
  assert.deepEqual(errorPayload(new Error("plain")), { message: "plain" });
});

test("host.js：handleLine / fetchStream 把 loader-host 的 causeCode/status/hasHead 保留到父进程 Error", async () => {
  const host = new MagpieHost({});
  const sent = [];
  host.child = { stdin: { destroyed: false, writable: true, write(line, enc, cb) { sent.push(JSON.parse(line)); if (typeof cb === "function") cb(); } } };
  host.ready = Promise.resolve();
  const stream = host.fetchStream({ provider: "p", account: "a" }, new AbortController().signal);
  const iterator = stream[Symbol.asyncIterator]();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].method, "fetch");
  const fetchId = sent[0].id;
  // 先回 head，再回结构化 error（模拟 200 后 terminated + UND_ERR_SOCKET）
  host.handleLine(JSON.stringify({ id: fetchId, event: "head", status: 200, headers: {} }));
  const head = await iterator.next();
  assert.equal(head.value.type, "head");
  assert.equal(head.value.status, 200);
  const pending = iterator.next();
  host.handleLine(JSON.stringify({
    id: fetchId,
    error: { message: "terminated", name: "TypeError", causeCode: "UND_ERR_SOCKET", causeMessage: "other side closed", status: 200, hasHead: true, phase: "stream" },
  }));
  await assert.rejects(pending, (error) => {
    assert.equal(error.message, "terminated");
    assert.equal(error.name, "TypeError");
    assert.equal(error.causeCode, "UND_ERR_SOCKET");
    assert.equal(error.causeMessage, "other side closed");
    assert.equal(error.status, 200);
    assert.equal(error.hasHead, true);
    assert.equal(error.phase, "stream");
    return true;
  });
  // 控制面请求（非 fetch）的错误也保留同一组字段
  const pendingReq = host.request("models", {}, 0);
  const reqId = sent[sent.length - 1].id;
  host.handleLine(JSON.stringify({ id: reqId, error: { message: "plugin boom", code: "E_PLUGIN", causeCode: "UND_ERR_SOCKET" } }));
  await assert.rejects(pendingReq, (error) => {
    assert.equal(error.message, "plugin boom");
    assert.equal(error.code, "E_PLUGIN");
    assert.equal(error.causeCode, "UND_ERR_SOCKET");
    assert.equal(error.hasHead, undefined, "控制面错误没有 hasHead 字段");
    return true;
  });
});

test("isVisibleOutputChunk：非空白正文/tool-call block-end 算可见；reasoning/usage/空白/未完成 tool-call 不算", () => {
  assert.equal(isVisibleOutputChunk({ type: "text-delta", text: "hi" }), true);
  assert.equal(isVisibleOutputChunk({ type: "text-delta", text: "  \n\t" }), false, "空白正文不算可见");
  assert.equal(isVisibleOutputChunk({ type: "block-end", index: 0, block: { type: "text", text: " ok " } }), true);
  assert.equal(isVisibleOutputChunk({ type: "block-end", index: 0, block: { type: "text", text: " \n" } }), false);
  assert.equal(isVisibleOutputChunk({ type: "block-end", index: 0, block: { type: "reasoning", text: "lots of reasoning" } }), false, "reasoning 不算可见");
  assert.equal(isVisibleOutputChunk({ type: "reasoning-delta", index: 0, text: "think" }), false);
  assert.equal(isVisibleOutputChunk({ type: "block-start", index: 0, blockType: "reasoning" }), false);
  assert.equal(isVisibleOutputChunk({ type: "block-end", index: 0, block: { type: "tool-call", id: "c", name: "run_code", arguments: "{}" } }), true, "完成 tool-call 算可见");
  assert.equal(isVisibleOutputChunk({ type: "tool-call" }), true);
  assert.equal(isVisibleOutputChunk({ type: "block-end", index: 0, block: { type: "image" } }), true);
  assert.equal(isVisibleOutputChunk({ type: "block-end", index: 0, block: { type: "file" } }), true);
  assert.equal(isVisibleOutputChunk({ type: "block-start", index: 0, blockType: "tool-call" }), false, "仅 started tool-call 不算已完成输出");
  assert.equal(isVisibleOutputChunk({ type: "tool-call-delta", index: 0, id: "c", name: "run_code", argumentsDelta: "{" }), false);
  assert.equal(isVisibleOutputChunk({ type: "block-start", index: 0, blockType: "text" }), false);
  assert.equal(isVisibleOutputChunk({ type: "usage", usage: { outputTokens: 100 } }), false);
  assert.equal(isVisibleOutputChunk({ type: "finish", reason: { kind: "stop" } }), false);
});

test("仅 reasoning + stop：判定空响应，抛 MAGPIE_STREAM_RETRY 并保留链；DSH 重跑成功且只输出新内容", async () => {
  const providerId = "empty-reasoning";
  const route = routeFor(providerId, [providerId], "order");
  const host = makeHost([emptyReasoningStream(), okStream("hello")]);
  const svc = makeService(host);
  const state = { service: svc, routes: { [route.routeId]: route } };
  const options = optionsFor(route);
  const deps = depsFor(state);
  const first = await collect(magpieGenerate(options, null, deps));
  assert.deepEqual(first.chunks.map((c) => c.type), ["block-start", "reasoning-delta", "block-end", "usage"], "reasoning/usage 正常 yield；finish 暂存");
  assert.equal(first.chunks.some((c) => c.type === "finish"), false, "空响应不能先 yield finish stop（否则同 attempt 双 finish）");
  assert.equal(first.error.message, EMPTY_RESPONSE_MESSAGE);
  assert.equal(first.error.code, MAGPIE_STREAM_RETRY_CODE, "已 yield 分片 → 交 DSH 整步重跑");
  assert.deepEqual(first.error.failure, { message: EMPTY_RESPONSE_MESSAGE, code: MAGPIE_STREAM_RETRY_CODE });
  assert.equal(host.calls.length, 1, "已 yield reasoning，不在本次生成器内重放");
  assert.equal(streamRetryChainCount(), 1, "链状态保留给 DSH 重跑");
  // 模拟 DSH 重试（同一步、同一 options）：从头输出新内容，不重复旧 reasoning
  const second = await collect(magpieGenerate(options, null, deps));
  assert.equal(second.error, null);
  assert.equal(textOfChunks(second.chunks), "hello");
  assert.deepEqual(second.chunks.map((c) => c.type), ["block-start", "text-delta", "block-end", "finish"]);
  assert.equal(second.chunks.some((c) => c.type === "finish" && c.reason.kind === "stop"), true, "正常结束仍 yield finish stop");
  assert.equal(host.calls.length, 2);
  assert.equal(streamRetryChainCount(), 0, "成功后清理链");
});

test("同账号连续 6 次空响应（每次已 yield reasoning）→ 第 7 次切到下一账号成功；DSH 重试不放大", async () => {
  const providerId = "empty-mid-switch";
  const route = routeFor(providerId, [providerId, providerId + "#2"], "rotate");
  const plans = [
    ...Array.from({ length: 6 }, () => emptyReasoningStream()),
    okStream("from-b"),
  ];
  const host = makeHost(plans);
  const svc = makeService(host);
  const state = { service: svc, routes: { [route.routeId]: route } };
  const options = optionsFor(route);
  const run = await runWithDshRetry(route, options, state, []);
  assert.equal(run.policy.maxRetries, 11, "2 账号 × 6 次尝试 - 1 = 11");
  assert.equal(run.retries, 6, "6 次空响应触发 6 次 DSH 重跑");
  assert.equal(run.attempts.length, 7, "6 次 A + 1 次 B");
  assert.equal(run.final.error, null);
  assert.equal(textOfChunks(run.final.chunks), "from-b");
  assert.deepEqual(host.calls.map((c) => c.params.account), [
    providerId, providerId, providerId, providerId, providerId, providerId, providerId + "#2",
  ], "第 6 次空响应后切到 B，第 7 次（DSH 第 6 次重试）落到 B");
  for (let i = 0; i < 6; i += 1) {
    assert.equal(run.attempts[i].error.code, MAGPIE_STREAM_RETRY_CODE, "第 " + (i + 1) + " 次交 DSH 重跑");
    assert.equal(run.attempts[i].error.message, EMPTY_RESPONSE_MESSAGE);
    assert.equal(run.attempts[i].chunks.some((c) => c.type === "reasoning-delta"), true, "已 yield 半截 reasoning");
    assert.equal(run.attempts[i].chunks.some((c) => c.type === "finish"), false, "空响应 attempt 不含 finish stop");
  }
  assert.equal(streamRetryChainCount(), 0);
  assert.equal(svc.sticks[providerId][options.sessionId].account, providerId + "#2");
  assert.equal(svc.serving[options.sessionId].account, providerId + "#2");
});

test("全部账号耗尽：2×6 次空响应 → exhaustedError，DSH 不再重试（不 5×5 放大）", async () => {
  const providerId = "empty-mid-exhaust";
  const route = routeFor(providerId, [providerId, providerId + "#2"], "rotate");
  const host = makeHost([emptyReasoningStream()]);
  const svc = makeService(host);
  const state = { service: svc, routes: { [route.routeId]: route } };
  const options = optionsFor(route);
  const run = await runWithDshRetry(route, options, state, []);
  assert.equal(run.policy.maxRetries, 11);
  assert.equal(run.attempts.length, 12, "2 账号 × 6 次尝试，总尝试数受控");
  assert.equal(run.retries, 11, "DSH 重试用满安全上限即停止");
  assert.equal(run.retryableAtStop, false, "最后一次抛不可重试错误（exhaustedError）");
  assert.equal(run.final.error.code, undefined, "exhaustedError 不带 MAGPIE_STREAM_RETRY");
  assert.equal(run.final.error.message.includes("所有 Magpie 账号都请求失败，已依次尝试 2 个账号"), true, run.final.error.message);
  assert.equal(run.final.error.message.includes(EMPTY_RESPONSE_MESSAGE), true, run.final.error.message);
  assert.equal(host.calls.length, 12);
  assert.deepEqual(host.calls.map((c) => c.params.account), [
    providerId, providerId, providerId, providerId, providerId, providerId,
    providerId + "#2", providerId + "#2", providerId + "#2", providerId + "#2", providerId + "#2", providerId + "#2",
  ]);
  assert.equal(streamRetryChainCount(), 0);
  for (const a of run.attempts.slice(0, 11)) assert.equal(a.error.code, MAGPIE_STREAM_RETRY_CODE);
});

test("未 yield 的空响应（上游直接空 stop）：内部重试 5 次后切下一账号；全耗尽报错", async () => {
  // A) A 连续 6 次空 stop → 第 7 次切 B 成功（内部重试，不需要 DSH 重跑）
  {
    const providerId = "empty-direct-switch";
    const route = routeFor(providerId, [providerId, providerId + "#2"], "quota");
    const plans = [...Array.from({ length: 6 }, () => emptyDirectStream()), okStream("from-b")];
    const host = makeHost(plans);
    const svc = makeService(host);
    const state = { service: svc, routes: { [route.routeId]: route } };
    const delays = [];
    const res = await collect(magpieGenerate(optionsFor(route), null, depsFor(state, delays)));
    assert.equal(res.error, null);
    assert.equal(textOfChunks(res.chunks), "from-b");
    assert.deepEqual(host.calls.map((c) => c.params.account), [
      providerId, providerId, providerId, providerId, providerId, providerId, providerId + "#2",
    ], "第 6 次失败后切号，第 7 次落到新账号");
    assert.deepEqual(delays, [400, 800, 1600, 2000, 2000], "内部退避");
    assert.equal(streamRetryChainCount(), 0);
  }
  // B) 两个账号都 6 次空 stop → 12 次尝试后 exhaustedError（单次调用内完成，不经过 DSH 重试）
  {
    const providerId = "empty-direct-exhaust";
    const route = routeFor(providerId, [providerId, providerId + "#2"], "rotate");
    const host = makeHost([emptyDirectStream()]);
    const svc = makeService(host);
    const state = { service: svc, routes: { [route.routeId]: route } };
    const delays = [];
    const res = await collect(magpieGenerate(optionsFor(route), null, depsFor(state, delays)));
    assert.equal(host.calls.length, 12);
    assert.deepEqual(delays, [400, 800, 1600, 2000, 2000, 400, 800, 1600, 2000, 2000]);
    assert.equal(res.error.message.includes("所有 Magpie 账号都请求失败，已依次尝试 2 个账号"), true, res.error.message);
    assert.equal(res.error.message.includes(EMPTY_RESPONSE_MESSAGE), true, res.error.message);
    assert.equal(res.error.code, undefined);
    assert.equal(streamRetryChainCount(), 0);
  }
});

test("最终错误表现：单账号 6 次空响应后保留 EMPTY_RESPONSE code/failure 与原中文文案", async () => {
  const providerId = "empty-final";
  const route = routeFor(providerId, [providerId], "order");
  const host = makeHost([emptyDirectStream()]);
  const svc = makeService(host);
  const state = { service: svc, routes: { [route.routeId]: route } };
  const delays = [];
  const res = await collect(magpieGenerate(optionsFor(route), null, depsFor(state, delays)));
  assert.equal(host.calls.length, 6, "初始 1 次 + 5 次重试");
  assert.deepEqual(delays, [400, 800, 1600, 2000, 2000]);
  assert.equal(res.error.message, EMPTY_RESPONSE_MESSAGE);
  assert.equal(res.error.code, EMPTY_RESPONSE_CODE, "最终保留 EMPTY_RESPONSE 语义（DSH policy 只重试 STREAM code）");
  assert.deepEqual(res.error.failure, { message: EMPTY_RESPONSE_MESSAGE, code: EMPTY_RESPONSE_CODE });
  assert.notEqual(res.error.code, MAGPIE_STREAM_RETRY_CODE);
  assert.equal(streamRetryChainCount(), 0);
});

test("空白正文 / 仅有 usage 后 stop 也算空响应；finish tool-calls 但无工具块同样不当作正常回答", async () => {
  // 仅空白正文：trim 后无可见输出；已 yield 文本分片 → DSH 重跑
  {
    const providerId = "empty-whitespace";
    const route = routeFor(providerId, [providerId], "order");
    const host = makeHost([whitespaceOnlyStream(), okStream("ok")]);
    const svc = makeService(host);
    const state = { service: svc, routes: { [route.routeId]: route } };
    const options = optionsFor(route);
    const deps = depsFor(state);
    const first = await collect(magpieGenerate(options, null, deps));
    assert.equal(first.error.code, MAGPIE_STREAM_RETRY_CODE);
    assert.equal(first.error.message, EMPTY_RESPONSE_MESSAGE);
    assert.equal(first.chunks.some((c) => c.type === "text-delta"), true, "空白 text-delta 已 yield");
    assert.equal(first.chunks.some((c) => c.type === "finish"), false);
    const second = await collect(magpieGenerate(options, null, deps));
    assert.equal(second.error, null);
    assert.equal(textOfChunks(second.chunks), "ok");
  }
  // 仅 usage + stop：usage 已 yield（算已触碰 DSH 流）→ DSH 重跑；无可见输出
  {
    const providerId = "empty-usage";
    const route = routeFor(providerId, [providerId], "order");
    const host = makeHost([usageOnlyStream(), okStream("ok2")]);
    const svc = makeService(host);
    const state = { service: svc, routes: { [route.routeId]: route } };
    const options = optionsFor(route);
    const deps = depsFor(state);
    const first = await collect(magpieGenerate(options, null, deps));
    assert.equal(first.error.code, MAGPIE_STREAM_RETRY_CODE);
    assert.equal(first.chunks.some((c) => c.type === "usage"), true, "usage 已 yield");
    assert.equal(first.chunks.some((c) => c.type === "finish"), false);
    const second = await collect(magpieGenerate(options, null, deps));
    assert.equal(second.error, null);
    assert.equal(textOfChunks(second.chunks), "ok2");
  }
  // finish tool-calls 但没有任何 tool-call 块：按「无可见输出且非 max-tokens」视为空响应（内部重试）
  {
    const providerId = "empty-toolcalls";
    const route = routeFor(providerId, [providerId], "order");
    const host = makeHost([toolCallsFinishWithoutBlockStream(), okStream("ok3")]);
    const svc = makeService(host);
    const state = { service: svc, routes: { [route.routeId]: route } };
    const delays = [];
    const res = await collect(magpieGenerate(optionsFor(route), null, depsFor(state, delays)));
    assert.equal(res.error, null);
    assert.equal(textOfChunks(res.chunks), "ok3");
    assert.equal(host.calls.length, 2, "第一次空 finish 未 yield 任何分片 → 内部重试一次成功");
    assert.deepEqual(delays, [400]);
  }
});

test("不误判：正常正文 / 完整 tool-call / max-tokens 截断（reasoning-only 或空）保持原行为", async () => {
  // 正常正文
  {
    const providerId = "normal-text";
    const route = routeFor(providerId, [providerId], "order");
    const host = makeHost([okStream("hello")]);
    const svc = makeService(host);
    const state = { service: svc, routes: { [route.routeId]: route } };
    const delays = [];
    const res = await collect(magpieGenerate(optionsFor(route), null, depsFor(state, delays)));
    assert.equal(res.error, null);
    assert.equal(textOfChunks(res.chunks), "hello");
    assert.equal(res.chunks.some((c) => c.type === "finish" && c.reason.kind === "stop"), true);
    assert.equal(host.calls.length, 1);
    assert.deepEqual(delays, []);
  }
  // 完整 tool-call（block-end tool-call + finish tool-calls）
  {
    const providerId = "normal-tool";
    const route = routeFor(providerId, [providerId], "order");
    const host = makeHost([toolCallStream()]);
    const svc = makeService(host);
    const state = { service: svc, routes: { [route.routeId]: route } };
    const delays = [];
    const res = await collect(magpieGenerate(optionsFor(route), null, depsFor(state, delays)));
    assert.equal(res.error, null);
    assert.equal(res.chunks.some((c) => c.type === "block-end" && c.block && c.block.type === "tool-call"), true, "tool-call block 正常输出");
    assert.equal(res.chunks.some((c) => c.type === "finish" && c.reason.kind === "tool-calls"), true);
    assert.equal(host.calls.length, 1, "有 tool-call 不重试");
    assert.deepEqual(delays, []);
  }
  // max-tokens 截断：即使只有 reasoning 也不按空响应重试，finish 原样交给 DSH
  {
    const providerId = "normal-maxtokens";
    const route = routeFor(providerId, [providerId], "order");
    const host = makeHost([reasoningMaxTokensStream()]);
    const svc = makeService(host);
    const state = { service: svc, routes: { [route.routeId]: route } };
    const delays = [];
    const res = await collect(magpieGenerate(optionsFor(route), null, depsFor(state, delays)));
    assert.equal(res.error, null);
    assert.equal(res.chunks.some((c) => c.type === "reasoning-delta"), true);
    assert.equal(res.chunks.some((c) => c.type === "finish" && c.reason.kind === "max-tokens"), true, "max-tokens 原样 yield");
    assert.equal(host.calls.length, 1);
    assert.deepEqual(delays, []);
  }
  // 直接空 stop 但 finish=max-tokens：同样不按空响应处理
  {
    const providerId = "normal-empty-maxtokens";
    const route = routeFor(providerId, [providerId], "order");
    const host = makeHost([emptyMaxTokensStream()]);
    const svc = makeService(host);
    const state = { service: svc, routes: { [route.routeId]: route } };
    const delays = [];
    const res = await collect(magpieGenerate(optionsFor(route), null, depsFor(state, delays)));
    assert.equal(res.error, null);
    assert.equal(res.chunks.some((c) => c.type === "finish" && c.reason.kind === "max-tokens"), true);
    assert.equal(host.calls.length, 1);
    assert.deepEqual(delays, []);
  }
});

test("空响应与其它 transport 失败共享同一账号预算与链：A 空响应 1 次（DSH 重跑）后 A 再 5 次首包前失败 → 内部切 B 成功", async () => {
  const providerId = "empty-mixed";
  const route = routeFor(providerId, [providerId, providerId + "#2"], "rotate");
  const plans = [
    emptyReasoningStream(),
    ...Array.from({ length: 5 }, () => failBeforeHead(terminatedBeforeHead())),
    okStream("from-b"),
  ];
  const host = makeHost(plans);
  const svc = makeService(host);
  const state = { service: svc, routes: { [route.routeId]: route } };
  const options = optionsFor(route);
  const delays = [];
  const run = await runWithDshRetry(route, options, state, delays);
  assert.equal(run.retries, 1, "只有第 1 次空响应（已 yield reasoning）需要 DSH 重跑；其余 5 次首包前失败在 generate 内消化");
  assert.equal(run.attempts.length, 2, "DSH 层只看到 2 次整步尝试");
  assert.equal(host.calls.length, 7, "A：1 次空响应 + 5 次首包前；B：1 次成功");
  assert.deepEqual(host.calls.map((c) => c.params.account), [
    providerId, providerId, providerId, providerId, providerId, providerId, providerId + "#2",
  ]);
  assert.deepEqual(delays, [800, 1600, 2000, 2000], "第 2..5 次 A 失败后的内部重试退避；第 6 次耗尽切号");
  assert.equal(run.final.error, null);
  assert.equal(textOfChunks(run.final.chunks), "from-b");
  assert.equal(streamRetryChainCount(), 0);
});

console.log("stream retry tests done");
