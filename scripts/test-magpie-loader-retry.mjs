// 加载器生命周期错误重试回归测试（见 docs/requirements/261229-k7m2qx-magpie-loader-stopped.md）：
// - 分类：只重试我们插件自身的加载器生命周期错误，不误伤上游/429/上下文超限/取消；
// - 打标：tag 后的 code/failure 快照满足 DSH normalizeLlmFailure 契约，providerRetryPolicy 只给 Magpie 路由；
// - 等待：轮询新一代 service（过滤 null/disposed 旧代/ready=false/route 暂缺/host 不可用），有上限、可取消；
// - 集成：流式中途失败打码、不进入 13 账号耗尽；等待新代后重跑成功并记账；5 次重试耗尽后按原错误失败。
// 不启动真实加载器子进程、不访问网络；用临时 DSH_CUCKOO_DATA 隔离 serving/ledger 等落盘。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "cuckoo-loader-retry-"));
process.env.DSH_CUCKOO_DATA = tmpData;
after(() => { fs.rmSync(tmpData, { recursive: true, force: true }); });

const {
  MAGPIE_LOADER_RETRY_CODE,
  MAGPIE_RETRY_MAX,
  MAGPIE_RETRY_POLICY,
  isLoaderLifecycleError,
  tagLoaderLifecycleError,
  isMagpieServiceReady,
  waitForMagpieReady,
  notReadyError,
} = await import("../lib/magpie/retry.js");
const { magpieGenerate } = await import("../lib/magpie/generate.js");
const { MagpieService } = await import("../lib/magpie/service.js");
const { adapterInstance } = await import("../lib/provider.js");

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

test("DSH 失败码保留：tagged 错误的 code/failure 快照满足 normalizeLlmFailure 契约", () => {
  // 未打标的普通 Error 会被 DSH 归一成 UNKNOWN，providerRetryPolicy 不会重试。
  assert.deepEqual(normalizeLikeDsh(new Error("magpie 插件加载器已停止")), { message: "magpie 插件加载器已停止", code: "UNKNOWN" });
  const error = tagLoaderLifecycleError(new Error("magpie 插件加载器已停止"));
  assert.deepEqual(normalizeLikeDsh(error), { message: "magpie 插件加载器已停止", code: MAGPIE_LOADER_RETRY_CODE });
});

// 镜像 DSH 0.4.0-rc.1 dsh-llm-retry 的 localDelay / retryPolicyKey：直接读顶层扁平退避字段。
// 如果 MAGPIE_RETRY_POLICY 误写成配置形状（backoff 嵌套），这里会得到 NaN，与 DSH 运行时一致。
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

test("重试策略：ResolvedRetryPolicy 扁平形状、normal mode、最多 5 次、只重试专属 code、退避有限", () => {
  const policy = MAGPIE_RETRY_POLICY;
  assert.equal(policy.mode, "normal");
  assert.equal(policy.maxRetries, 5);
  assert.equal(MAGPIE_RETRY_MAX, 5);
  assert.deepEqual([...policy.retryableCodes], [MAGPIE_LOADER_RETRY_CODE]);
  assert.ok(policy.retryableCodes.every((code) => typeof code === "string" && code.length > 0));
  assert.equal(new Set(policy.retryableCodes).size, policy.retryableCodes.length);
  // DSH 把 providerRetryPolicy() 返回值直接当 ResolvedRetryPolicy 用，不做 resolve：
  // 退避字段必须在顶层且为有限数，不能是配置形态的 backoff 嵌套。
  for (const key of ["initialDelayMs", "maxDelayMs", "jitterRatio"]) {
    assert.equal(typeof policy[key], "number", key + " 应在顶层");
    assert.ok(Number.isFinite(policy[key]), key + " 必须是有限数");
  }
  assert.ok(policy.initialDelayMs > 0 && policy.initialDelayMs <= policy.maxDelayMs);
  assert.ok(policy.maxDelayMs > 0);
  assert.ok(policy.jitterRatio >= 0 && policy.jitterRatio <= 1);
  assert.equal("backoff" in policy, false, "ResolvedRetryPolicy 是扁平形状，不能带 backoff 配置嵌套");
  assert.deepEqual(Object.keys(policy).sort(), ["initialDelayMs", "jitterRatio", "maxDelayMs", "maxRetries", "mode", "retryableCodes"].sort());
  // 与 DSH localDelay 同公式：retry=1 约 900–1100ms；retry>=3 封顶 4000ms 内，全部有限正数（不会退化成 NaN）。
  for (let retry = 1; retry <= policy.maxRetries; retry += 1) {
    for (const random of [0, 0.5, 1]) {
      const delay = dshLocalDelay(policy, retry, () => random);
      assert.ok(Number.isFinite(delay) && delay > 0, "retry " + retry + " random " + random + " -> " + delay);
      assert.ok(delay <= policy.maxDelayMs, "retry " + retry + " random " + random + " -> " + delay);
    }
  }
  assert.ok(dshLocalDelay(policy, 1, () => 0) >= 900 && dshLocalDelay(policy, 1, () => 0) <= 1100, "retry 1 应落在 900–1100ms");
  assert.ok(dshLocalDelay(policy, 1, () => 1) >= 900 && dshLocalDelay(policy, 1, () => 1) <= 1100, "retry 1 应落在 900–1100ms");
  assert.equal(dshLocalDelay(policy, 3, () => 0), 3600);
  assert.equal(dshLocalDelay(policy, 3, () => 0.5), 4000);
  assert.equal(dshLocalDelay(policy, 3, () => 1), 4000);
  assert.equal(dshLocalDelay(policy, 5, () => 0.5), 4000);
  // retryPolicyKey 也读扁平字段：不能出现 undefined（否则投影键/重试计数键不稳定）
  const policyKey = dshRetryPolicyKey(policy);
  assert.equal(policyKey.includes("undefined"), false, policyKey);
  assert.equal(dshRetryPolicyKey({ ...policy, retryableCodes: [...policy.retryableCodes].reverse() }), policyKey, "retryableCodes 顺序不影响策略键");
  // DSH 默认可重试 code 不能混进来：上游限流/5xx/传输错误/空响应等不走我们的 provider 重试
  for (const code of ["RATE_LIMIT", "SERVER", "TIMEOUT", "TRANSPORT", "EMPTY_RESPONSE", "INVALID_TOOL_ARGUMENTS", "CONTEXT_WINDOW_EXCEEDED"]) {
    assert.equal(policy.retryableCodes.includes(code), false, code);
  }
  // adapterInstance 只给 Magpie 路由返回策略；其他路由仍返回 undefined（DSH 默认策略）
  const adapter = adapterInstance({});
  assert.equal(adapter.providerRetryPolicy("cuckoo-magpie-demo"), MAGPIE_RETRY_POLICY);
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
  // 依次经历：无 service → 已 dispose 旧代 → 新代启动中（无 route）→ 启动中（route 暂缺→出现）→ ready 但 route 暂缺 → 全就绪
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
  // 其它状态映射回现状已有的错误文案
  assert.equal(notReadyError("p", { service: fakeService({ disposed: true }), route: null }).message, "Magpie 插件服务未启动");
  assert.equal(notReadyError("cuckoo-magpie-demo", { service: fakeService(), route: null }).message, "未知的 Magpie 插件路由：cuckoo-magpie-demo");
  assert.equal(notReadyError("p", { service: { disposed: false, ready: true, host: { child: null, stopped: true } }, route: {} }).message, "magpie 插件加载器已停止");
  assert.equal(notReadyError("p", { service: { disposed: false, ready: true, host: { child: null, stopped: false } }, route: {} }).message, "magpie 插件加载器未运行");
  // 超时错误打标后是 DSH 可重试的失败码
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
      // 第 2 次 sleep 后 host 重新 spawn 但 refresh 尚未完成（ready=false）；第 3 次后完成
      if (polls === 2 && refreshFinished) service.host = { child: {}, stopped: false };
      if (polls === 3) service.ready = true;
    },
    timeoutMs: 500, pollMs: 10, restartCooldownMs: 100,
  });
  assert.equal(res.ready, true);
  assert.equal(res.service, service);
  assert.equal(refreshCalls, 1, "冷却期内不重复排队 refresh；host 重新 spawn 后仍等 ready=true");
  // disposed 的旧代即使 host.child 为空也不触发 refresh，且绝不返回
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

test("流式中途失败：打加载器 code，不内部重跑；等待新代 ready 后重跑成功并重新记账", async () => {
  // 写入临时 auth，让 recordUsageLedger 能落一行账（验证重新 resolve 后 usage ledger 仍记账）
  fs.mkdirSync(path.join(tmpData, "magpie"), { recursive: true });
  fs.writeFileSync(path.join(tmpData, "magpie", "auth.json"), JSON.stringify({ "demo-mid": { accountId: "acct-1" } }), "utf8");

  const providerId = "demo-mid";
  const oldRoute = routeFor(providerId, [providerId], "order", "old-api");
  const newRoute = routeFor(providerId, [providerId], "order", "new-api-v2");
  // 旧代：已输出 reasoning 分片后，加载器被热重载停掉（复现实测 mid-stream 失败）
  const oldError = new Error("magpie 插件加载器已停止");
  const oldHost = makeHost([failMidStream([sse({ choices: [{ delta: { reasoning_content: "old thinking" } }] })], oldError)]);
  const oldSvc = makeService(oldHost);
  // 新代：正常返回文本 hello + usage + finish
  const newHost = makeHost([okStream([
    sse({ choices: [{ delta: { content: "hel" } }] }),
    sse({ choices: [{ delta: { content: "lo" }, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } }),
  ])]);
  const newSvc = makeService(newHost);
  const state = { service: oldSvc, routes: { [oldRoute.routeId]: oldRoute } };
  const options = optionsFor(oldRoute);
  const first = await collect(magpieGenerate(options, null, depsFor(state)));
  // 第一次尝试：已 yield 了半截 reasoning 后失败，错误被打上 DSH 可重试 code
  assert.deepEqual(first.chunks.map((c) => c.type), ["block-start", "reasoning-delta"]);
  assert.equal(first.error.message, "magpie 插件加载器已停止");
  assert.equal(first.error.code, MAGPIE_LOADER_RETRY_CODE);
  assert.deepEqual(normalizeLikeDsh(first.error), { message: "magpie 插件加载器已停止", code: MAGPIE_LOADER_RETRY_CODE });
  assert.equal(oldHost.calls.length, 1, "generate.js 不在内部重跑已 yield 的流");
  assert.equal((oldSvc.rest[providerId] || {})[providerId], undefined, "加载器错误不给账号记休息");

  // 模拟 DSH 重试：旧代已 dispose、snapshot 清空 → 新代启动（ready=false、route 暂缺）→ 就绪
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
  // 新代记账：serving 与 usage ledger 都落在实际回答的新 service/route 上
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

test("13 个账号：加载器错误在首个账号立即上抛，不 400ms 重试、不换号、不写 exhausted、不记休息", async () => {
  const providerId = "demo-13";
  const accounts = Array.from({ length: 13 }, (_, i) => (i === 0 ? providerId : providerId + "#" + (i + 1)));
  const route = routeFor(providerId, accounts, "quota");
  const host = makeHost([failBeforeHead(new Error("magpie 插件加载器未运行"))]);
  const svc = makeService(host);
  const state = { service: svc, routes: { [route.routeId]: route } };
  const started = Date.now();
  const res = await collect(magpieGenerate(optionsFor(route), null, depsFor(state)));
  const elapsed = Date.now() - started;
  assert.equal(res.error.message, "magpie 插件加载器未运行");
  assert.equal(res.error.code, MAGPIE_LOADER_RETRY_CODE);
  assert.equal(res.error.message.includes("所有 Magpie 账号"), false, "不能被包成账号耗尽错误");
  assert.equal(host.calls.length, 1, "只试了首个账号一次，不进入 13 账号轮询");
  assert.ok(elapsed < 350, "没有走 400ms 同账号短重试，实际 " + elapsed + "ms");
  assert.deepEqual(svc.rest[providerId] || {}, {}, "不把加载器错误算到账号休息里");
  assert.equal(svc.quotaPicks, undefined, "不记 quota 当前账号");
  assert.equal(svc.accountInFlight(providerId, providerId), 0, "在途计数已归零");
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
    // 模拟 refresh(): host.start() 重新 spawn → load/rebuild 完成 → ready=true
    svc.host = newHost;
    svc.ready = true;
    return Promise.resolve();
  };
  const state = { service: svc, routes: { [route.routeId]: route } };
  const options = optionsFor(route);
  const first = await collect(magpieGenerate(options, null, depsFor(state)));
  assert.equal(first.error.message, "magpie 插件加载器已退出（code 1）");
  assert.equal(first.error.code, MAGPIE_LOADER_RETRY_CODE);
  assert.equal(oldHost.calls.length, 1);
  // host 已退出：MagpieHost.exit 会把 child 与 ready 都置 null；service 未 dispose、ready 还是旧 true
  svc.host = { child: null, ready: null, stopped: false };
  const clock = makeClock();
  const second = await collect(magpieGenerate(options, null, depsFor(state, clock)));
  assert.equal(second.error, null);
  assert.equal(textOfChunks(second.chunks), "restarted");
  assert.equal(refreshCalls, 1, "重试入口只触发一次 refresh");
  assert.equal(newHost.calls.length, 1);
  assert.ok(clock.t >= 10, "等到 ready 后再发请求");
  assert.equal(svc.ready, true);
});

test("上游异常/429/上下文超限仍走原有逻辑，不被加载器重试接管", async () => {
  // 1) 429：原有换号/休息逻辑不变，不打加载器 code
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
    assert.equal(host.calls.length, 1);
    assert.ok(svc.rest[providerId] && svc.rest[providerId][providerId].until > Date.now(), "429 仍按原逻辑记 30 分钟休息");
  }
  // 2) 上下文超限：仍打 CONTEXT_WINDOW_EXCEEDED，交给 compaction，不当加载器错误重试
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
    assert.notEqual(res.error.code, MAGPIE_LOADER_RETRY_CODE);
    assert.equal(host.calls.length, 1);
  }
  // 3) 上游 in-band 错误文本碰巧与加载器错误相同：来自 translateStream，不当加载器错误重试
  {
    const providerId = "demo-inband";
    const route = routeFor(providerId, [providerId], "order");
    const host = makeHost([okStream([sse({ error: { message: "magpie 插件加载器已停止" } })])]);
    const svc = makeService(host);
    const state = { service: svc, routes: { [route.routeId]: route } };
    const res = await collect(magpieGenerate(optionsFor(route), null, depsFor(state)));
    assert.equal(res.error.message, "magpie 插件加载器已停止");
    assert.equal(res.error.code, undefined, "不按 message 给 translateStream 错误打码");
    assert.equal(host.calls.length, 1);
  }
  // 4) 普通上游异常仍走原逻辑：同账号 400ms 重试 1 次后换下一个账号成功（保持既有 failover）
  {
    const providerId = "demo-failover";
    const route = routeFor(providerId, [providerId, providerId + "#2"], "rotate");
    const host = makeHost([
      failBeforeHead(new Error("fetch 失败")),
      failBeforeHead(new Error("fetch 失败")),
      okStream([sse({ choices: [{ delta: { content: "from-2" }, finish_reason: "stop" }] })]),
    ]);
    const svc = makeService(host);
    const state = { service: svc, routes: { [route.routeId]: route } };
    const options = optionsFor(route);
    const res = await collect(magpieGenerate(options, null, depsFor(state)));
    assert.equal(res.error, null);
    assert.equal(textOfChunks(res.chunks), "from-2");
    assert.equal(host.calls.length, 3, "首个账号 400ms 重试 1 次 + 第二个账号成功");
    assert.equal(svc.sticks[providerId][options.sessionId].account, providerId + "#2");
  }
});

test("入口等待期间 route 暂缺超时：打加载器 code 并抛现状文案，不发请求", async () => {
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
  assert.ok(clock.t >= 200, "等待到上限");
});

test("连续 5 次失败后按原错误失败：初始 1 次 + 最多 5 次重试（共 6 次），不自动再多试", async () => {
  // 用 DSH llm-retry normal mode 的判定模拟外层循环：code 命中 + 未达 maxRetries 才重试。
  function shouldRetry(error, retryIndex) {
    return MAGPIE_RETRY_POLICY.mode === "normal"
      && retryIndex < MAGPIE_RETRY_POLICY.maxRetries
      && !!error && !!error.failure
      && MAGPIE_RETRY_POLICY.retryableCodes.includes(error.failure.code);
  }
  // 场景 A：每次尝试都在首包前遇到加载器已停止 → 6 次都抛出原错误文案/code
  {
    const providerId = "demo-exhaust";
    const route = routeFor(providerId, [providerId], "order");
    const host = makeHost([failBeforeHead(new Error("magpie 插件加载器已停止"))]);
    const svc = makeService(host);
    const state = { service: svc, routes: { [route.routeId]: route } };
    const options = optionsFor(route);
    const deps = depsFor(state);
    let attempts = 0;
    let lastError = null;
    for (let retry = 0; ; retry += 1) {
      attempts += 1;
      const res = await collect(magpieGenerate(options, null, deps));
      lastError = res.error;
      assert.ok(lastError, "第 " + attempts + " 次失败");
      assert.equal(lastError.message, "magpie 插件加载器已停止");
      assert.equal(lastError.code, MAGPIE_LOADER_RETRY_CODE);
      if (!shouldRetry(lastError, retry)) break;
    }
    assert.equal(attempts, 6, "初始 1 次 + 5 次重试；第 5 次重试失败后不再重试");
    assert.equal(host.calls.length, 6);
    assert.equal(lastError.failure.code, MAGPIE_LOADER_RETRY_CODE);
    assert.equal(lastError.failure.message, "magpie 插件加载器已停止", "最终仍是原错误文案");
  }
  // 场景 B：新代一直没 ready → 每次等待到上限后抛加载器文案，6 次后停止（总耗时受等待上限约束）
  {
    const providerId = "demo-never-ready";
    const route = routeFor(providerId, [providerId], "order");
    const svc = fakeService({ ready: false, host: { child: {}, stopped: false } });
    const state = { service: svc, routes: { [route.routeId]: route } };
    const clock = makeClock();
    const deps = depsFor(state, clock);
    deps.readyWait.timeoutMs = 30;
    deps.readyWait.pollMs = 10;
    let attempts = 0;
    let lastError = null;
    for (let retry = 0; ; retry += 1) {
      attempts += 1;
      const res = await collect(magpieGenerate(optionsFor(route), null, deps));
      lastError = res.error;
      assert.equal(lastError.message, "Magpie 插件服务未启动");
      assert.equal(lastError.code, MAGPIE_LOADER_RETRY_CODE);
      if (!shouldRetry(lastError, retry)) break;
    }
    assert.equal(attempts, 6);
    assert.ok(clock.t <= 6 * 30 + 60, "总等待有上限，实际虚拟耗时 " + clock.t + "ms");
  }
});

test("正常请求：新代已就绪时等待立即通过、不 sleep、不改行为", async () => {
  const providerId = "demo-normal";
  const route = routeFor(providerId, [providerId], "order");
  const host = makeHost([okStream([sse({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })])]);
  const svc = makeService(host);
  const state = { service: svc, routes: { [route.routeId]: route } };
  let sleeps = 0;
  const deps = depsFor(state, makeClock(), () => { sleeps += 1; });
  const res = await collect(magpieGenerate(optionsFor(route), null, deps));
  assert.equal(res.error, null);
  assert.equal(textOfChunks(res.chunks), "ok");
  assert.equal(sleeps, 0, "ready 时首轮即返回，无额外等待");
  assert.equal(host.calls.length, 1);
  assert.equal(isMagpieServiceReady(svc, route.routeId, (id) => state.routes[id] || null), true);
});

console.log("loader retry tests done");
