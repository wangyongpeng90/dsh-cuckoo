// 加载器生命周期错误 / 等待新代就绪回归测试（见 docs/requirements/261229-k7m2qx-magpie-loader-stopped.md、
// docs/requirements/261229-8m2k4p-magpie-stream-retry.md）：
// - 分类：只把加载器生命周期错误识别为 loader；取消/上下文超限/普通上游错误不误判；
// - 打标：tag 后的 code/failure 快照满足 DSH normalizeLlmFailure 契约，providerRetryPolicy 只给 Magpie 路由；
// - 等待：轮询新一代 service（过滤 null/disposed 旧代/ready=false/route 暂缺/host 不可用），有上限、可取消；
// - 集成：加载器错误在 cuckoo 侧最多 6 次尝试后终止（不换号、不耗尽 13 账号）；流式中途加载器错误交 DSH 整步重跑；
//   429/上下文超限/普通异常 failover 与记账保持既有语义。
// 不启动真实加载器子进程、不访问网络；用临时 DSH_CUCKOO_DATA 隔离 serving/ledger 等落盘。
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "cuckoo-loader-retry-"));
process.env.DSH_CUCKOO_DATA = tmpData;
after(() => { fs.rmSync(tmpData, { recursive: true, force: true }); });

const {
  MAGPIE_LOADER_RETRY_CODE,
  isLoaderLifecycleError,
  tagLoaderLifecycleError,
  isMagpieServiceReady,
  waitForMagpieReady,
  notReadyError,
} = await import("../lib/magpie/retry.js");
const {
  MAGPIE_RETRY_MAX,
  MAGPIE_ATTEMPTS_PER_ACCOUNT,
  MAGPIE_STREAM_RETRY_CODE,
  magpieRetryPolicyFor,
  tagStreamRetryError,
  internalRetryDelayMs,
  resetStreamRetryChains,
  streamRetryChainCount,
} = await import("../lib/magpie/stream-retry.js");
const { magpieGenerate } = await import("../lib/magpie/generate.js");
const { MagpieService } = await import("../lib/magpie/service.js");
const { adapterInstance } = await import("../lib/provider.js");
const { setMagpieSnapshot } = await import("../lib/magpie/state.js");

beforeEach(() => { resetStreamRetryChains(); });

const LOADER_MESSAGES = [
  "magpie 插件加载器已停止",
  "magpie 插件加载器未运行",
  "magpie 插件加载器未运行：Error: write EPIPE",
  "magpie 插件加载器已退出（code 1）",
  "magpie 插件加载器启动后立即退出（code 1）",
  "magpie 插件加载器输入流已关闭：Error: write EPIPE",
  "magpie 插件加载器进程错误：Error: spawn ENOENT",
  "magpie 插件加载器启动失败：Error: spawn ENOENT",
  "无法启动 magpie 插件加载器：Error: spawn ENOENT",
  "Magpie 插件服务未启动",
  "未知的 Magpie 插件路由：cuckoo-magpie-demo",
];

const NOT_RETRY_MESSAGES = [
  "上游 HTTP 400：bad request",
  "上游 HTTP 429：rate limited",
  "上游 HTTP 500：internal error",
  "所有 Magpie 账号都请求失败，已依次尝试 13 个账号：a 请求异常 → b 请求异常\n最后一次错误：invalid token",
  "所有 Magpie 账号都被限流（429），已自动依次尝试 3 个账号：a 21:00 恢复 → b 21:00 恢复",
  "所有 Magpie 账号都额度不足或请求失败，已依次尝试 2 个账号：a 额度不足（402） → b 请求异常",
  "magpie 插件调用超时：models",
  "magpie 插件调用超时：load",
  "magpie 插件调用失败",
  "magpie 插件没有返回响应",
  "magpie 插件响应格式错误",
  "fetch 失败",
  "上游 HTTP 500：magpie 插件加载器已停止",
  "Error: magpie 插件加载器已停止",
  "prompt is too long: 120000 tokens > 64000 maximum",
];

// 镜像 DSH 0.4.0-rc.1 dsh-llm 的 normalizeLlmFailure：只信任 own data property 且
// error.code 与 error.failure.code 相等的快照；否则普通 Error 归一成 UNKNOWN。
function normalizeLikeDsh(error) {
  const codeDesc = Object.getOwnPropertyDescriptor(error, "code");
  const failureDesc = Object.getOwnPropertyDescriptor(error, "failure");
  const ownCode = codeDesc && "value" in codeDesc ? codeDesc.value : undefined;
  const carried = failureDesc && "value" in failureDesc ? failureDesc.value : undefined;
  if (carried && typeof carried === "object" && carried.code === ownCode) {
    assert.equal(typeof carried.message, "string");
    assert.ok(carried.message.length > 0);
    assert.equal(typeof carried.code, "string");
    assert.ok(carried.code.length > 0);
    if (carried.status !== undefined) assert.ok(Number.isInteger(carried.status) && carried.status >= 100 && carried.status <= 599);
    return carried;
  }
  return { message: String(error && error.message ? error.message : error), code: "UNKNOWN" };
}

test("分类：只把加载器生命周期错误标为可重试，并排除上游/上下文/取消", () => {
  for (const message of LOADER_MESSAGES) {
    const error = new Error(message);
    assert.equal(isLoaderLifecycleError(error), true, message);
    assert.equal(Object.prototype.hasOwnProperty.call(error, "code"), false, "未打标前保持原样");
    tagLoaderLifecycleError(error);
    assert.equal(error.code, MAGPIE_LOADER_RETRY_CODE);
    assert.equal(error.failure.code, MAGPIE_LOADER_RETRY_CODE);
    assert.equal(error.failure.message, message);
    assert.ok(Object.isFrozen(error.failure));
  }
  for (const message of NOT_RETRY_MESSAGES) {
    const error = new Error(message);
    assert.equal(isLoaderLifecycleError(error), false, message);
    tagLoaderLifecycleError(error);
    assert.equal(error.code, undefined, message);
    assert.equal(error.failure, undefined, message);
  }
  // 取消：AbortError 或 signal 已取消都不重试，即使文案碰巧是加载器错误
  const aborted = new Error("magpie 插件加载器已停止");
  aborted.name = "AbortError";
  assert.equal(isLoaderLifecycleError(aborted), false);
  assert.equal(isLoaderLifecycleError(new Error("magpie 插件加载器已停止"), { aborted: true }), false);
  // 上下文超限失败码优先于文本
  const overflow = new Error("magpie 插件加载器已停止");
  overflow.code = "CONTEXT_WINDOW_EXCEEDED";
  assert.equal(isLoaderLifecycleError(overflow), false);
  tagLoaderLifecycleError(overflow);
  assert.equal(overflow.code, "CONTEXT_WINDOW_EXCEEDED");
  assert.equal(overflow.failure, undefined);
});

test("DSH 失败码保留：stream-retry 与 loader 终态错误的 code/failure 快照满足 normalizeLlmFailure 契约", () => {
  // 未打标的普通 Error 会被 DSH 归一成 UNKNOWN，providerRetryPolicy 不会重试。
  assert.deepEqual(normalizeLikeDsh(new Error("terminated")), { message: "terminated", code: "UNKNOWN" });
  const retry = tagStreamRetryError(new Error("terminated"));
  assert.deepEqual(normalizeLikeDsh(retry), { message: "terminated", code: MAGPIE_STREAM_RETRY_CODE });
  const loader = tagLoaderLifecycleError(new Error("magpie 插件加载器已停止"));
  assert.deepEqual(normalizeLikeDsh(loader), { message: "magpie 插件加载器已停止", code: MAGPIE_LOADER_RETRY_CODE });
});

// 镜像 DSH 0.4.0-rc.1 dsh-llm-retry 的 localDelay / retryPolicyKey：直接读顶层扁平退避字段。
function dshLocalDelay(policy, retry, random) {
  const exponent = Math.min(retry - 1, 1024);
  const exponential = Math.min(policy.initialDelayMs * 2 ** exponent, policy.maxDelayMs);
  const jitter = 1 - policy.jitterRatio + 2 * policy.jitterRatio * random();
  return Math.min(exponential * jitter, policy.maxDelayMs);
}

function dshRetryPolicyKey(policy) {
  return JSON.stringify([
    policy.mode, policy.maxRetries, [...policy.retryableCodes].sort(),
    policy.initialDelayMs, policy.maxDelayMs, policy.jitterRatio,
  ]);
}

test("重试策略：ResolvedRetryPolicy 扁平形状、仅 MAGPIE_STREAM_RETRY 可重试、maxRetries 覆盖账号×6−1", () => {
  const single = magpieRetryPolicyFor({ accounts: ["a"] });
  assert.equal(single.mode, "normal");
  assert.equal(single.maxRetries, 5, "单账号：初始 1 + 5 次重试 = 6 次尝试");
  assert.equal(MAGPIE_RETRY_MAX, 5);
  assert.equal(MAGPIE_ATTEMPTS_PER_ACCOUNT, 6);
  // DSH providerRetryPolicy 唯一可重试 code；加载器终态 code / 上下文超限 / 默认 code 都不在其中
  assert.deepEqual([...single.retryableCodes], [MAGPIE_STREAM_RETRY_CODE]);
  for (const code of [MAGPIE_LOADER_RETRY_CODE, "CONTEXT_WINDOW_EXCEEDED", "RATE_LIMIT", "SERVER", "TIMEOUT", "TRANSPORT", "EMPTY_RESPONSE", "INVALID_TOOL_ARGUMENTS"]) {
    assert.equal(single.retryableCodes.includes(code), false, code);
  }
  // 多账号路由：DSH 安全上限 = 账号数 × 6 - 1（最坏每账号 6 次都流式中途失败）
  assert.equal(magpieRetryPolicyFor({ accounts: ["a", "b"] }).maxRetries, 11);
  assert.equal(magpieRetryPolicyFor({ accounts: Array.from({ length: 13 }, (_, i) => "a" + i) }).maxRetries, 77);
  assert.equal(magpieRetryPolicyFor(null).maxRetries, 5, "route 暂缺时退回单账号上限");
  // DSH 把 providerRetryPolicy() 返回值直接当 ResolvedRetryPolicy 用，不做 resolve：退避字段必须在顶层且有限。
  for (const key of ["initialDelayMs", "maxDelayMs", "jitterRatio"]) {
    assert.equal(typeof single[key], "number", key + " 应在顶层");
    assert.ok(Number.isFinite(single[key]), key + " 必须是有限数");
  }
  assert.ok(single.initialDelayMs > 0 && single.initialDelayMs <= single.maxDelayMs);
  assert.ok(single.maxDelayMs > 0);
  assert.ok(single.jitterRatio >= 0 && single.jitterRatio <= 1);
  assert.equal("backoff" in single, false, "ResolvedRetryPolicy 是扁平形状，不能带 backoff 配置嵌套");
  assert.deepEqual(Object.keys(single).sort(), ["initialDelayMs", "jitterRatio", "maxDelayMs", "maxRetries", "mode", "retryableCodes"].sort());
  for (let retry = 1; retry <= single.maxRetries; retry += 1) {
    for (const random of [0, 0.5, 1]) {
      const delay = dshLocalDelay(single, retry, () => random);
      assert.ok(Number.isFinite(delay) && delay > 0 && delay <= single.maxDelayMs, "retry " + retry + " random " + random + " -> " + delay);
    }
  }
  assert.ok(dshLocalDelay(single, 1, () => 0) >= 900 && dshLocalDelay(single, 1, () => 0) <= 1100);
  assert.ok(dshLocalDelay(single, 1, () => 1) >= 900 && dshLocalDelay(single, 1, () => 1) <= 1100);
  assert.equal(dshLocalDelay(single, 3, () => 0), 3600);
  assert.equal(dshLocalDelay(single, 3, () => 0.5), 4000);
  const policyKey = dshRetryPolicyKey(single);
  assert.equal(policyKey.includes("undefined"), false, policyKey);
  // adapterInstance 只给 Magpie 路由返回策略，并按 route.accounts 计算上限；其他路由仍 undefined。
  const adapter = adapterInstance({});
  const routeId = "cuckoo-magpie-many";
  try {
    setMagpieSnapshot({ providers: {}, routes: { [routeId]: { accounts: Array.from({ length: 13 }, (_, i) => "a" + i) } } });
    const policy = adapter.providerRetryPolicy(routeId);
    assert.equal(policy.maxRetries, 77);
    assert.equal(policy.mode, "normal");
    assert.deepEqual([...policy.retryableCodes], [MAGPIE_STREAM_RETRY_CODE]);
  } finally {
    setMagpieSnapshot({ providers: {}, routes: {} });
  }
  assert.equal(adapter.providerRetryPolicy("cuckoo-magpie-missing").maxRetries, 5, "route 暂缺退回单账号上限");
  assert.equal(adapter.providerRetryPolicy("cukoo-gateway-1"), undefined);
  assert.equal(adapter.providerRetryPolicy("cuckoo"), undefined);
});

function makeClock() {
  let t = 0;
  return {
    now: () => t,
    sleep: async (ms) => { t += ms; },
    advance(ms) { t += ms; },
    get t() { return t; },
  };
}

function fakeService(overrides = {}) {
  return {
    ready: true,
    disposed: false,
    host: { child: {}, stopped: false },
    refreshCalls: 0,
    refresh() { this.refreshCalls += 1; return Promise.resolve(); },
    ...overrides,
  };
}

test("等待新代：过滤 null/disposed/未 ready/route 暂缺，直到 ready 且 host、route 都可用", async () => {
  const clock = makeClock();
  const oldSvc = fakeService({ disposed: true, ready: true, host: { child: null, stopped: true } });
  const startingSvc = fakeService({ ready: false, host: { child: {}, stopped: false } });
  const readySvc = fakeService({ ready: true, host: { child: {}, stopped: false } });
  const route = { routeId: "cuckoo-magpie-demo" };
  const states = [
    { svc: null, route: null },
    { svc: oldSvc, route: null },
    { svc: startingSvc, route: null },
    { svc: startingSvc, route },
    { svc: readySvc, route: null },
    { svc: readySvc, route },
  ];
  let i = 0;
  const sleep = async (ms) => { clock.advance(ms); i += 1; };
  const res = await waitForMagpieReady("cuckoo-magpie-demo", {
    getService: () => states[Math.min(i, states.length - 1)].svc,
    getRoute: () => states[Math.min(i, states.length - 1)].route,
    now: clock.now, sleep, timeoutMs: 1000, pollMs: 10,
  });
  assert.equal(res.ready, true);
  assert.equal(res.service, readySvc);
  assert.deepEqual(res.route, route);
  assert.equal(i, 5, "经过了所有中间状态，没有提前用旧代/半成品");
  assert.equal(oldSvc.refreshCalls, 0, "disposed 旧代绝不触发 refresh/复用");
});

test("等待超时：有上限，返回 not ready 并按当前状态给出既有错误文案", async () => {
  const clock = makeClock();
  const stalled = fakeService({ ready: false });
  const res = await waitForMagpieReady("cuckoo-magpie-demo", {
    getService: () => stalled, getRoute: () => ({ routeId: "r" }), now: clock.now,
    sleep: async (ms) => { clock.advance(ms); }, timeoutMs: 150, pollMs: 50,
  });
  assert.equal(res.ready, false);
  assert.ok(clock.t >= 150 && clock.t < 200, "有上限，不会无限等待");
  assert.equal(notReadyError("cuckoo-magpie-demo", res).message, "Magpie 插件服务未启动");
  assert.equal(notReadyError("p", { service: fakeService({ disposed: true }), route: null }).message, "Magpie 插件服务未启动");
  assert.equal(notReadyError("cuckoo-magpie-demo", { service: fakeService(), route: null }).message, "未知的 Magpie 插件路由：cuckoo-magpie-demo");
  assert.equal(notReadyError("p", { service: { disposed: false, ready: true, host: { child: null, stopped: true } }, route: {} }).message, "magpie 插件加载器已停止");
  assert.equal(notReadyError("p", { service: { disposed: false, ready: true, host: { child: null, stopped: false } }, route: {} }).message, "magpie 插件加载器未运行");
  const error = tagLoaderLifecycleError(notReadyError("p", res));
  assert.equal(error.code, MAGPIE_LOADER_RETRY_CODE);
});

test("等待中用户取消：立即抛 AbortError，不打加载器错误码", async () => {
  const controller = new AbortController();
  const clock = makeClock();
  let sleeps = 0;
  await assert.rejects(
    waitForMagpieReady("cuckoo-magpie-demo", {
      getService: () => fakeService({ ready: false }), getRoute: () => null,
      signal: controller.signal, now: clock.now,
      sleep: async (ms) => { clock.advance(ms); sleeps += 1; if (sleeps === 2) controller.abort(); },
      timeoutMs: 1000, pollMs: 10,
    }),
    (error) => {
      assert.equal(error.name, "AbortError");
      assert.equal(isLoaderLifecycleError(error), false);
      assert.equal(error.code, undefined);
      return true;
    },
  );
  assert.equal(sleeps, 2);
  assert.ok(clock.t < 1000, "取消后不再等到超时");
});

test("同一代 host 崩溃：触发 refresh() 重启（冷却去重），ready 置回 false 后等真正就绪；disposed 不触发", async () => {
  const clock = makeClock();
  const service = fakeService({ ready: true, host: { child: null, stopped: false } });
  let refreshCalls = 0;
  let refreshFinished = false;
  service.refresh = () => {
    refreshCalls += 1;
    assert.equal(service.ready, false, "触发 refresh 前先把 stale ready 置回 false");
    refreshFinished = true;
    return Promise.resolve();
  };
  let polls = 0;
  const res = await waitForMagpieReady("cuckoo-magpie-demo", {
    getService: () => service, getRoute: () => ({ routeId: "r" }), now: clock.now,
    sleep: async (ms) => {
      clock.advance(ms); polls += 1;
      if (polls === 2 && refreshFinished) service.host = { child: {}, stopped: false };
      if (polls === 3) service.ready = true;
    },
    timeoutMs: 500, pollMs: 10, restartCooldownMs: 100,
  });
  assert.equal(res.ready, true);
  assert.equal(res.service, service);
  assert.equal(refreshCalls, 1, "冷却期内不重复排队 refresh；host 重新 spawn 后仍等 ready=true");
  const disposed = fakeService({ disposed: true, ready: true, host: { child: null, stopped: false } });
  let disposedRestart = 0;
  const c2 = makeClock();
  const res2 = await waitForMagpieReady("cuckoo-magpie-demo", {
    getService: () => disposed, getRoute: () => ({ routeId: "r" }), now: c2.now,
    sleep: async (ms) => { c2.advance(ms); }, timeoutMs: 20, pollMs: 10,
    restart: () => { disposedRestart += 1; },
  });
  assert.equal(res2.ready, false);
  assert.equal(res2.service, null, "不返回 disposed 旧代");
  assert.equal(disposedRestart, 0);
});

// ---- 集成：假 host + 真实 MagpieService（临时数据目录，不 spawn 子进程） ----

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

function okStream(chunks) {
  return async function* () {
    yield { type: "head", status: 200, headers: {} };
    for (const chunk of chunks) yield { type: "chunk", data: chunk };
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

function depsFor(state, clock = makeClock(), onSleep) {
  return {
    getService: () => state.service,
    getRoute: (provider) => state.routes[provider] || null,
    retrySleep: async () => {},
    readyWait: {
      timeoutMs: 200,
      pollMs: 10,
      now: () => clock.t,
      sleep: async (ms) => { clock.advance(ms); if (onSleep) onSleep(clock.t); },
    },
  };
}

function textOfChunks(chunks) {
  return chunks.filter((c) => c.type === "text-delta").map((c) => c.text).join("");
}

test("流式中途加载器错误：抛 MAGPIE_STREAM_RETRY 交 DSH 整步重跑；新代就绪后重跑成功并重新记账", async () => {
  fs.mkdirSync(path.join(tmpData, "magpie"), { recursive: true });
  fs.writeFileSync(path.join(tmpData, "magpie", "auth.json"), JSON.stringify({ "demo-mid": { accountId: "acct-1" } }), "utf8");

  const providerId = "demo-mid";
  const oldRoute = routeFor(providerId, [providerId], "order", "old-api");
  const newRoute = routeFor(providerId, [providerId], "order", "new-api-v2");
  const oldError = new Error("magpie 插件加载器已停止");
  const oldHost = makeHost([failMidStream([sse({ choices: [{ delta: { reasoning_content: "old thinking" } }] })], oldError)]);
  const oldSvc = makeService(oldHost);
  const newHost = makeHost([okStream([
    sse({ choices: [{ delta: { content: "hel" } }] }),
    sse({ choices: [{ delta: { content: "lo" }, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } }),
  ])]);
  const newSvc = makeService(newHost);
  const state = { service: oldSvc, routes: { [oldRoute.routeId]: oldRoute } };
  const options = optionsFor(oldRoute);
  const first = await collect(magpieGenerate(options, null, depsFor(state)));
  // 第一次尝试：已 yield 半截 reasoning 后失败，错误打上 DSH 可重试 code，链状态保留供整步重跑
  assert.deepEqual(first.chunks.map((c) => c.type), ["block-start", "reasoning-delta"]);
  assert.equal(first.error.message, "magpie 插件加载器已停止");
  assert.equal(first.error.code, MAGPIE_STREAM_RETRY_CODE);
  assert.deepEqual(normalizeLikeDsh(first.error), { message: "magpie 插件加载器已停止", code: MAGPIE_STREAM_RETRY_CODE });
  assert.equal(oldHost.calls.length, 1, "generate.js 不在内部重跑已 yield 的流");
  assert.equal(streamRetryChainCount(), 1, "链状态保留给 DSH 整步重跑");
  assert.equal((oldSvc.rest[providerId] || {})[providerId], undefined, "加载器错误不给账号记休息");

  // 模拟 DSH 重试：旧代 dispose、snapshot 清空 → 新代启动（ready=false、route 暂缺）→ 就绪
  oldSvc.disposed = true;
  oldSvc.ready = false;
  oldSvc.host = { child: null, stopped: true, calls: oldHost.calls };
  state.service = null;
  state.routes = {};
  const clock = makeClock();
  const starting = makeService({ child: {}, stopped: false });
  starting.ready = false;
  const second = await collect(magpieGenerate(options, null, depsFor(state, clock, (t) => {
    if (t === 10) state.service = starting;
    if (t === 20) state.routes[newRoute.routeId] = newRoute;
    if (t === 30) { starting.host = newHost; starting.ready = true; }
  })));
  assert.equal(second.error, null);
  assert.equal(textOfChunks(second.chunks), "hello", "只输出新代内容，没有旧代残片/重复");
  assert.deepEqual(second.chunks.filter((c) => c.type === "finish").map((c) => c.reason.kind), ["stop"]);
  assert.ok(clock.t >= 30, "确实等到了新代 ready 才发请求");
  assert.equal(oldHost.calls.length, 1, "旧代不再被使用");
  assert.equal(newHost.calls.length, 1);
  assert.equal(newHost.calls[0].params.model, "new-api-v2", "重新 resolve 后使用新 route 的 model/apiId");
  assert.equal(streamRetryChainCount(), 0, "成功后清理链状态");
  assert.equal(starting.serving[options.sessionId].provider, providerId);
  assert.equal(starting.serving[options.sessionId].account, providerId);
  assert.equal(starting.quotaPicks, undefined, "order 路由不写 quota 指针");
  const ledgerFile = path.join(tmpData, "magpie", "usage.jsonl");
  const rows = fs.readFileSync(ledgerFile, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const row = rows.find((r) => r.provider === providerId);
  assert.ok(row, "usage ledger 已记账");
  assert.equal(row.providerAccount, "acct-1");
  assert.equal(row.model, providerId + "-model");
  assert.equal(row.in, 3);
  assert.equal(row.out, 2);
});

test("13 个账号：加载器错误同账号重试 5 次后直接终止，不换号、不写 exhausted、不记休息", async () => {
  const providerId = "demo-13";
  const accounts = Array.from({ length: 13 }, (_, i) => (i === 0 ? providerId : providerId + "#" + (i + 1)));
  const route = routeFor(providerId, accounts, "quota");
  const host = makeHost([failBeforeHead(new Error("magpie 插件加载器未运行"))]);
  const svc = makeService(host);
  const state = { service: svc, routes: { [route.routeId]: route } };
  const delays = [];
  const deps = depsFor(state);
  deps.retrySleep = async (ms) => { delays.push(ms); };
  const started = Date.now();
  const res = await collect(magpieGenerate(optionsFor(route), null, deps));
  const elapsed = Date.now() - started;
  assert.equal(res.error.message, "magpie 插件加载器未运行");
  assert.equal(res.error.code, MAGPIE_LOADER_RETRY_CODE, "最终是加载器终态 code，不是 DSH 可重试的 STREAM code");
  assert.equal(res.error.message.includes("所有 Magpie 账号"), false, "不能被包成账号耗尽错误");
  assert.equal(host.calls.length, 6, "初始 1 次 + 5 次重试 = 6 次尝试，全部落在首个账号");
  assert.deepEqual(host.calls.map((c) => c.params.account), Array(6).fill(providerId), "加载器问题不换号");
  assert.deepEqual(delays, [400, 800, 1600, 2000, 2000], "内部重试退避");
  // 真实 5 次内部退避合计约 6.8s；并行跑全量测试时 CPU 抖动也可能超过 350ms，用 3s 上限区分是否真的 sleep。
  assert.ok(elapsed < 3000, "retrySleep 注入下无真实等待，实际 " + elapsed + "ms");
  assert.deepEqual(svc.rest[providerId] || {}, {}, "不把加载器错误算到账号休息里");
  assert.equal(svc.quotaPicks, undefined, "不记 quota 当前账号");
  assert.equal(svc.accountInFlight(providerId, providerId), 0, "在途计数已归零");
  assert.equal(streamRetryChainCount(), 0, "终止后清理链状态");
});

test("同一代 host 中途崩溃：重试入口触发 refresh() 重启并等待 ready，再请求成功", async () => {
  const providerId = "demo-crash";
  const route = routeFor(providerId, [providerId], "order");
  const oldHost = makeHost([failMidStream([sse({ choices: [{ delta: { reasoning_content: "partial" } }] })], new Error("magpie 插件加载器已退出（code 1）"))]);
  const newHost = makeHost([okStream([sse({ choices: [{ delta: { content: "restarted" }, finish_reason: "stop" }] })])]);
  const svc = makeService(oldHost);
  let refreshCalls = 0;
  svc.refresh = () => {
    refreshCalls += 1;
    svc.host = newHost;
    svc.ready = true;
    return Promise.resolve();
  };
  const state = { service: svc, routes: { [route.routeId]: route } };
  const options = optionsFor(route);
  const first = await collect(magpieGenerate(options, null, depsFor(state)));
  assert.equal(first.error.message, "magpie 插件加载器已退出（code 1）");
  assert.equal(first.error.code, MAGPIE_STREAM_RETRY_CODE, "中途失败交 DSH 整步重跑");
  assert.equal(oldHost.calls.length, 1);
  // 模拟 DSH 重试：host 已退出（child/ready 均为 null），service 未 dispose、ready 还是旧 true
  svc.host = { child: null, ready: null, stopped: false };
  const clock = makeClock();
  const second = await collect(magpieGenerate(options, null, depsFor(state, clock)));
  assert.equal(second.error, null);
  assert.equal(textOfChunks(second.chunks), "restarted");
  assert.equal(refreshCalls, 1, "重试入口只触发一次 refresh");
  assert.equal(newHost.calls.length, 1);
  assert.ok(clock.t >= 10, "等到 ready 后再发请求");
  assert.equal(svc.ready, true);
  assert.equal(streamRetryChainCount(), 0);
});

test("429/上下文超限/普通异常 failover 仍保持既有语义", async () => {
  // 1) 429：立即休息 30 分钟并换号（不重试 5 次）；单账号直接抛原错误
  {
    const providerId = "demo-429";
    const route = routeFor(providerId, [providerId], "order");
    const body = Buffer.from(JSON.stringify({ error: { message: "rate limited" } }), "utf8");
    const host = makeHost([async function* () {
      yield { type: "head", status: 429, headers: {} };
      yield { type: "chunk", data: body };
    }]);
    const svc = makeService(host);
    const state = { service: svc, routes: { [route.routeId]: route } };
    const res = await collect(magpieGenerate(optionsFor(route), null, depsFor(state)));
    assert.equal(res.error.message, "上游 HTTP 429：rate limited");
    assert.notEqual(res.error.code, MAGPIE_LOADER_RETRY_CODE);
    assert.notEqual(res.error.code, MAGPIE_STREAM_RETRY_CODE);
    assert.equal(host.calls.length, 1, "429 不重试");
    assert.ok(svc.rest[providerId] && svc.rest[providerId][providerId].until > Date.now(), "429 仍按原逻辑记 30 分钟休息");
  }
  // 2) 上下文超限（非 2xx）：仍打 CONTEXT_WINDOW_EXCEEDED，交给 compaction，不重试/不换号
  {
    const providerId = "demo-overflow";
    const route = routeFor(providerId, [providerId], "order");
    const body = Buffer.from(JSON.stringify({ error: { message: "prompt is too long: 120000 tokens > 64000 maximum" } }), "utf8");
    const host = makeHost([async function* () {
      yield { type: "head", status: 400, headers: {} };
      yield { type: "chunk", data: body };
    }]);
    const svc = makeService(host);
    const state = { service: svc, routes: { [route.routeId]: route } };
    const res = await collect(magpieGenerate(optionsFor(route), null, depsFor(state)));
    assert.equal(res.error.code, "CONTEXT_WINDOW_EXCEEDED");
    assert.equal(host.calls.length, 1);
  }
  // 3) 上游 in-band 错误文本碰巧与加载器错误相同：不被当成加载器错误（不换号、不改 loader code），
  //    按普通流式错误重试 5 次后抛原错误（未打码）。
  {
    const providerId = "demo-inband";
    const route = routeFor(providerId, [providerId], "order");
    const host = makeHost([okStream([sse({ error: { message: "magpie 插件加载器已停止" } })])]);
    const svc = makeService(host);
    const state = { service: svc, routes: { [route.routeId]: route } };
    const delays = [];
    const deps = depsFor(state);
    deps.retrySleep = async (ms) => { delays.push(ms); };
    const res = await collect(magpieGenerate(optionsFor(route), null, deps));
    assert.equal(res.error.message, "magpie 插件加载器已停止");
    assert.equal(res.error.code, undefined, "不按 message 把 translateStream 错误当成加载器错误打码");
    assert.equal(host.calls.length, 6, "按普通流式错误重试 5 次（单账号）");
    assert.deepEqual(delays, [400, 800, 1600, 2000, 2000]);
  }
  // 4) 普通上游异常：同账号重试 5 次（共 6 次尝试）后换下一个账号成功；保留既有 failover 与 sticks 记账
  {
    const providerId = "demo-failover";
    const route = routeFor(providerId, [providerId, providerId + "#2"], "rotate");
    const plans = [
      ...Array.from({ length: 6 }, () => failBeforeHead(new Error("fetch 失败"))),
      okStream([sse({ choices: [{ delta: { content: "from-2" }, finish_reason: "stop" }] })]),
    ];
    const host = makeHost(plans);
    const svc = makeService(host);
    const state = { service: svc, routes: { [route.routeId]: route } };
    const options = optionsFor(route);
    const delays = [];
    const deps = depsFor(state);
    deps.retrySleep = async (ms) => { delays.push(ms); };
    const res = await collect(magpieGenerate(options, null, deps));
    assert.equal(res.error, null);
    assert.equal(textOfChunks(res.chunks), "from-2");
    assert.deepEqual(host.calls.map((c) => c.params.account), [providerId, providerId, providerId, providerId, providerId, providerId, providerId + "#2"], "首个账号 6 次尝试后第 7 次落到第二个账号");
    assert.deepEqual(delays, [400, 800, 1600, 2000, 2000], "账号内重试 5 次退避；切号不额外 sleep");
    assert.equal(svc.sticks[providerId][options.sessionId].account, providerId + "#2");
  }
});

test("入口等待期间 route 暂缺超时：6 次尝试后抛加载器终态错误，不发请求", async () => {
  const providerId = "demo-route-missing";
  const route = routeFor(providerId, [providerId], "order");
  const host = makeHost([okStream([])]);
  const svc = makeService(host);
  const state = { service: svc, routes: {} };
  const clock = makeClock();
  const res = await collect(magpieGenerate(optionsFor(route), null, depsFor(state, clock)));
  assert.equal(res.error.message, "未知的 Magpie 插件路由：" + route.routeId);
  assert.equal(res.error.code, MAGPIE_LOADER_RETRY_CODE);
  assert.equal(host.calls.length, 0, "route 没就绪不发请求");
  assert.ok(clock.t >= 6 * 200, "初始 1 次 + 5 次重试，每次都等满上限，实际 " + clock.t + "ms");
  assert.equal(streamRetryChainCount(), 0);
});

test("加载器错误预算：初始 1 次 + 最多 5 次重试（共 6 次尝试）后终止，不交 DSH 再重试", async () => {
  // 每次尝试都在首包前遇到加载器已停止 → 6 次后抛加载器终态错误（不是 STREAM code），不循环。
  {
    const providerId = "demo-exhaust";
    const route = routeFor(providerId, [providerId], "order");
    const host = makeHost([failBeforeHead(new Error("magpie 插件加载器已停止"))]);
    const svc = makeService(host);
    const state = { service: svc, routes: { [route.routeId]: route } };
    const delays = [];
    const deps = depsFor(state);
    deps.retrySleep = async (ms) => { delays.push(ms); };
    const res = await collect(magpieGenerate(optionsFor(route), null, deps));
    assert.equal(res.error.message, "magpie 插件加载器已停止");
    assert.equal(res.error.code, MAGPIE_LOADER_RETRY_CODE);
    assert.equal(res.error.failure.code, MAGPIE_LOADER_RETRY_CODE);
    assert.equal(res.error.failure.message, "magpie 插件加载器已停止", "最终仍是原错误文案");
    assert.equal(host.calls.length, 6, "初始 1 次 + 5 次重试；第 5 次重试失败后不再重试");
    assert.deepEqual(delays, [400, 800, 1600, 2000, 2000]);
    assert.equal(streamRetryChainCount(), 0);
  }
  // 新代一直没 ready → 每次等待到上限算一次尝试，6 次后终止（总等待受上限约束）
  {
    const providerId = "demo-never-ready";
    const route = routeFor(providerId, [providerId], "order");
    const svc = fakeService({ ready: false, host: { child: {}, stopped: false } });
    const state = { service: svc, routes: { [route.routeId]: route } };
    const clock = makeClock();
    const deps = depsFor(state, clock);
    deps.readyWait.timeoutMs = 30;
    deps.readyWait.pollMs = 10;
    const res = await collect(magpieGenerate(optionsFor(route), null, deps));
    assert.equal(res.error.message, "Magpie 插件服务未启动");
    assert.equal(res.error.code, MAGPIE_LOADER_RETRY_CODE);
    assert.ok(clock.t <= 6 * 30 + 60, "总等待有上限，实际虚拟耗时 " + clock.t + "ms");
    assert.equal(streamRetryChainCount(), 0);
  }
});

test("正常请求：新代已就绪时等待立即通过、不 sleep、不改行为", async () => {
  const providerId = "demo-normal";
  const route = routeFor(providerId, [providerId], "order");
  const host = makeHost([okStream([sse({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })])]);
  const svc = makeService(host);
  const state = { service: svc, routes: { [route.routeId]: route } };
  let readySleeps = 0;
  let retrySleeps = 0;
  const deps = depsFor(state, makeClock(), () => { readySleeps += 1; });
  deps.retrySleep = async () => { retrySleeps += 1; };
  const res = await collect(magpieGenerate(optionsFor(route), null, deps));
  assert.equal(res.error, null);
  assert.equal(textOfChunks(res.chunks), "ok");
  assert.equal(readySleeps, 0, "ready 时首轮即返回，无额外等待");
  assert.equal(retrySleeps, 0, "正常请求不触发重试");
  assert.equal(host.calls.length, 1);
  assert.equal(streamRetryChainCount(), 0, "成功后链状态已清理");
  assert.equal(isMagpieServiceReady(svc, route.routeId, (id) => state.routes[id] || null), true);
});

console.log("loader retry tests done");
