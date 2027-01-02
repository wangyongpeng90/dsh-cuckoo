// 模型指纹测试后端（host）单测：目录枚举 / runner / 四条传输 / 路由层 / 只读保证。
// 不依赖真实网络：llm、magpie service、transport 全部用替身；不读写 ~/.dsh。
// 见 docs/requirements/270102-mf7x2a-model-fingerprint-test.md。
import test from "node:test";
import assert from "node:assert/strict";
import {
  listCatalog,
  probesSummary,
  librarySummary,
  selectProbes,
  startRun,
  getRun,
  waitForRun,
  cancelRun,
  retryRun,
  runFingerprintBatch,
  setTransportForTests,
  resetFingerprintRunsForTests,
  disposeFingerprintRuns,
  activeRun,
  MAX_RUNS,
} from "../lib/fingerprint/runner.js";
import {
  probeOnce,
  sourceOfProvider,
  gatewayProviderId,
  magpieAccountResting,
  pickMagpieAccountReadOnly,
} from "../lib/fingerprint/transport.js";
import { mountFingerprintRoutes } from "../lib/fingerprint/routes.js";
import { mountRoutes } from "../lib/routes.js";
import { PROBES, LIBRARY, verdictOf, PROBES_VERSION, LIBRARY_VERSION } from "../lib/fingerprint/verdict.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 替身 --------------------------------------------------------------------

const CAPY_MODEL = "cukoo/a/deepseek/deepseek-v4.1-flash-ads";
const CAPY_MODEL_2 = "cukoo/a/zai/glm-5.3-flash-ads";
const MAGPIE_PROVIDER = "cuckoo-magpie-pid";
const MAGPIE_MODEL = "m1";

function fakeProviders() {
  return [
    { id: "capy-a", name: "capy · a", models: [
      { id: CAPY_MODEL, name: "DeepSeek V4.1 Flash" },
      { id: CAPY_MODEL_2, name: "GLM-5.3 Flash" },
    ] },
    { id: "cuko-gw1", name: "网关1", models: [{ id: "claude-x", name: "Claude X" }] },
    { id: MAGPIE_PROVIDER, name: "Magpie P", models: [{ id: MAGPIE_MODEL, name: "M1" }] },
    { id: "deepseek", name: "DeepSeek", models: [{ id: "deepseek-chat", name: "DeepSeek Chat" }] },
    { id: "cuckoo", name: "capy 免费模型", models: [] },
  ];
}

function fakeCtx(options = {}) {
  const providers = options.providers || fakeProviders();
  const llm = {
    listProviders: options.listProviders || (() => providers.map((p) => ({ id: p.id, name: p.name }))),
    listModels: async (id) => {
      const p = providers.find((x) => x.id === id);
      if (!p) return [];
      if (p.throwModels) throw new Error("listModels 失败：" + id);
      return p.models;
    },
  };
  if (options.prepareCall !== false) llm.prepareCall = async () => { throw new Error("替身 prepareCall 不应被直接调用"); };
  if (options.llm === null) return { get: () => null };
  return { get: (key) => (key === "llm" ? llm : null) };
}

function fakeMagpie(options = {}) {
  const calls = [];
  const routes = options.routes || {
    [MAGPIE_PROVIDER]: {
      routeId: MAGPIE_PROVIDER, providerId: "pid", account: "a1", accounts: ["a1", "a2"],
      name: "Magpie P", npm: "@ai-sdk/openai-compatible",
      models: [{ id: MAGPIE_MODEL, name: "M1", apiId: "api-m1", npm: "@ai-sdk/openai-compatible" }],
    },
  };
  const fetchCalls = [];
  const service = {
    calls,
    fetchCalls,
    snapshot: { providers: { pid: { id: "pid", name: "Magpie P", accounts: [{ key: "a1" }, { key: "a2" }] } }, routes },
    rest: options.rest || {},
    host: {
      fetchStream: (params, signal) => {
        fetchCalls.push({ params, signal });
        return (options.fetchStream || defaultMagpieStream)(params, signal);
      },
    },
  };
  // 任何会写状态或选号的公开方法被调用都记录并抛错：runner/transport 必须只读。
  for (const name of [
    "noteServingAccount", "noteRotatingAccount", "noteDrainAccount", "noteQuotaAccount", "noteSessionUse",
    "pickRotatingAccount", "pickDrainAccount", "pickQuotaAccount", "restRotatingAccount", "clearRotatingAccountRest",
    "saveServing", "saveDrains", "saveRests", "recordUsage", "beginAccountUse", "endAccountUse", "testModelOnce",
  ]) {
    service[name] = (...args) => { calls.push({ name, args }); throw new Error("不应调用 " + name); };
  }
  return service;
}

async function* defaultMagpieStream() {
  yield { type: "head", status: 200, headers: {} };
  yield { type: "chunk", data: Buffer.from("data: " + JSON.stringify({ choices: [{ delta: { content: "hello" } }] }) + "\n\n") };
  yield { type: "chunk", data: Buffer.from("data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 7, completion_tokens: 3 } }) + "\n\n") };
  yield { type: "chunk", data: Buffer.from("data: [DONE]\n\n") };
}

function textTransport(handler) {
  const calls = [];
  const fn = async (provider, model, probe, options) => {
    calls.push({ provider, model, probeId: probe.id, options });
    if (handler) return handler({ provider, model, probe, options, calls });
    return { ok: true, text: "answer:" + probe.id, usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } };
  };
  fn.calls = calls;
  return fn;
}

function reset() { resetFingerprintRunsForTests(); }

// ---- 目录枚举 ----------------------------------------------------------------

test("sourceOfProvider：按前缀判定 capy/cuko/magpie/external", () => {
  assert.equal(sourceOfProvider("capy-a"), "capy");
  assert.equal(sourceOfProvider("cuckoo"), "capy");
  assert.equal(sourceOfProvider("cuko-gw1"), "cuko");
  assert.equal(sourceOfProvider("cuckoo-magpie-pid"), "magpie");
  assert.equal(sourceOfProvider("deepseek"), "external");
  assert.equal(sourceOfProvider("deepseek-account"), "external");
  assert.equal(sourceOfProvider(""), "external");
  assert.equal(sourceOfProvider(null), "external");
});

test("catalog：分组、source 判定、testable 与 reason", async () => {
  reset();
  const magpie = fakeMagpie();
  const catalog = await listCatalog(fakeCtx(), { deps: { getMagpieService: () => magpie } });
  assert.equal(catalog.ok, true);
  const byId = Object.fromEntries(catalog.providers.map((p) => [p.id, p]));
  assert.equal(byId["capy-a"].source, "capy");
  assert.equal(byId["cuko-gw1"].source, "cuko");
  assert.equal(byId[MAGPIE_PROVIDER].source, "magpie");
  assert.equal(byId.deepseek.source, "external");
  assert.equal(byId["capy-a"].models.length, 2);
  assert.deepEqual(byId["capy-a"].models[0], { id: CAPY_MODEL, name: "DeepSeek V4.1 Flash", testable: true });
  assert.equal(byId["cuko-gw1"].models[0].testable, true);
  assert.equal(byId[MAGPIE_PROVIDER].models[0].testable, true);
  // 有 prepareCall 时外部 provider 可测
  assert.equal(byId.deepseek.models[0].testable, true);
  // 探针与指纹库摘要
  assert.ok(Array.isArray(catalog.probes) && catalog.probes.length > 0, "catalog.probes 应为非空数组");
  // P1-2：catalog 必须带探针套件版本与指纹库版本（报告/导出可复现）
  assert.equal(catalog.probesVersion, PROBES_VERSION, "catalog 应返回 probesVersion=PROBES_VERSION");
  assert.equal(catalog.libraryVersion, LIBRARY_VERSION, "catalog 应返回 libraryVersion=LIBRARY_VERSION");
  for (const p of catalog.probes) {
    assert.equal(typeof p.id, "string");
    assert.equal(typeof p.title, "string");
    assert.equal(typeof p.chars, "number");
    assert.ok(p.chars >= 0, "chars 应为非负数（当前 core 探针条目未带 prompt 文本时可为 0）");
  }
  assert.equal(typeof catalog.library.version, "string");
  assert.equal(typeof catalog.library.models, "number");
  assert.ok(catalog.library.models > 0, "指纹库应至少覆盖若干模型");
  assert.equal(typeof catalog.library.families, "number", "catalog.library 应带 families（家族数）");
  assert.ok(catalog.library.families > 0);
  assert.equal(typeof catalog.probesVersion, "string");
  assert.equal(typeof catalog.libraryVersion, "string");
  assert.equal(magpie.calls.length, 0, "目录枚举不得调用任何写/选号方法");
});

test("catalog：宿主无 prepareCall 时外部 provider 不可测并写明原因", async () => {
  reset();
  const catalog = await listCatalog(fakeCtx({ prepareCall: false }), { deps: { getMagpieService: () => fakeMagpie() } });
  assert.equal(catalog.ok, true);
  const external = catalog.providers.find((p) => p.id === "deepseek");
  assert.equal(external.models[0].testable, false);
  assert.equal(external.models[0].reason, "宿主未暴露统一调用接口，无法只读探测");
  // 本插件路由不受影响
  assert.equal(catalog.providers.find((p) => p.id === "capy-a").models[0].testable, true);
});

test("catalog：magpie 全部账号休息中 → testable:false, reason 账号休息中；有可用账号 → true", async () => {
  reset();
  const now = Date.now();
  const allRest = fakeMagpie({ rest: { pid: { a1: { until: now + 60000 }, a2: { until: now + 60000 } } } });
  const catalog = await listCatalog(fakeCtx(), { deps: { getMagpieService: () => allRest } });
  const p = catalog.providers.find((x) => x.id === MAGPIE_PROVIDER);
  assert.equal(p.models[0].testable, false);
  assert.equal(p.models[0].reason, "账号休息中");
  // 过期休息不算休息；另一个账号可用即可测
  const oneReady = fakeMagpie({ rest: { pid: { a1: { until: now + 60000 }, a2: { until: now - 1000 } } } });
  const catalog2 = await listCatalog(fakeCtx(), { deps: { getMagpieService: () => oneReady } });
  assert.equal(catalog2.providers.find((x) => x.id === MAGPIE_PROVIDER).models[0].testable, true);
  // Magpie 服务未启动：不可测但不崩
  const catalog3 = await listCatalog(fakeCtx(), { deps: { getMagpieService: () => null } });
  const m3 = catalog3.providers.find((x) => x.id === MAGPIE_PROVIDER).models[0];
  assert.equal(m3.testable, false);
  assert.equal(m3.reason, "Magpie 服务未启动");
});

test("catalog：llm 缺失 / listProviders 抛错 / listModels 抛错都不崩", async () => {
  reset();
  const noLlm = await listCatalog({ get: () => null });
  assert.equal(noLlm.ok, false);
  assert.ok(typeof noLlm.error === "string" && noLlm.error.length > 0);
  assert.deepEqual(noLlm.providers, []);
  assert.ok(Array.isArray(noLlm.probes));
  assert.equal(noLlm.probesVersion, PROBES_VERSION, "llm 缺失时 catalog 仍应返回 probesVersion");
  assert.equal(noLlm.libraryVersion, LIBRARY_VERSION, "llm 缺失时 catalog 仍应返回 libraryVersion");

  const noGet = await listCatalog({});
  assert.equal(noGet.ok, false);
  assert.deepEqual(noGet.providers, []);

  const throws = await listCatalog(fakeCtx({ listProviders: () => { throw new Error("llm 挂了"); } }));
  assert.equal(throws.ok, false);
  assert.match(throws.error, /llm 挂了/);
  assert.deepEqual(throws.providers, []);

  const providers = fakeProviders();
  providers[1].throwModels = true;
  const partial = await listCatalog(fakeCtx({ providers }), { deps: { getMagpieService: () => fakeMagpie() } });
  assert.equal(partial.ok, true);
  const gw = partial.providers.find((p) => p.id === "cuko-gw1");
  assert.deepEqual(gw.models, []);
  assert.match(gw.error, /listModels 失败/);
  assert.equal(partial.providers.length, 5, "单个 provider 的 listModels 失败不影响其它 provider");
});

test("probesSummary / selectProbes：显式 probeIds 校验、默认探针回退", () => {
  reset();
  const summary = probesSummary();
  assert.ok(summary.length > 0);
  assert.ok(summary.every((p) => typeof p.id === "string" && typeof p.chars === "number"));
  const defaults = selectProbes();
  assert.ok(Array.isArray(defaults.probes) && defaults.probes.length > 0 && defaults.probes.length <= 3, "默认探针应为 2–3 个");
  assert.deepEqual(defaults.probes.map((p) => p.id), ["identity", "policy", "refusal"], "默认探针应为 identity/policy/refusal");
  const picked = selectProbes(["identity"]);
  assert.deepEqual(picked.probes.map((p) => p.id), ["identity"]);
  const unknown = selectProbes(["identity", "nope"]);
  assert.match(unknown.error, /未知探针.*nope/);
  const lib = librarySummary();
  assert.equal(typeof lib.version, "string");
  assert.ok(lib.models > 0);
  // N-4：指纹库摘要同时给出 models（模型版本数）与 families（家族数），文案可明确「N 个模型版本（M 个家族）」
  assert.equal(typeof lib.families, "number");
  assert.ok(lib.families > 0);
  assert.ok(lib.models >= lib.families, "模型版本数应 >= 家族数");
});

// ---- 批次执行：run / 轮询 / 取消 / 重试 / 并发 ---------------------------------

test("runFingerprintBatch：立即返回 runId、进度 running→done、结果含 verdict/probes/usage", async () => {
  reset();
  const ctx = fakeCtx();
  const magpie = fakeMagpie();
  const transport = textTransport();
  const started = await startRun({
    ctx,
    targets: [{ provider: "capy-a", model: CAPY_MODEL }, { provider: "deepseek", model: "deepseek-chat" }],
    probeIds: ["identity", "tokenizer", "reasoning"],
    concurrency: 2,
    transport,
    deps: { getMagpieService: () => magpie },
  });
  assert.equal(started.ok, true);
  assert.match(started.runId, /^fp_/);
  assert.equal(started.total, 2);
  assert.equal(started.estimatedRequests, 6);
  // 启动后立刻可查（running 或已完成，取决于调度速度）；轮询直到终态
  const first = getRun(started.runId);
  assert.equal(first.ok, true);
  assert.ok(["running", "done"].includes(first.state));
  let snap = first;
  for (let i = 0; i < 200 && snap.state === "running"; i += 1) {
    await new Promise((r) => setTimeout(r, 5));
    snap = getRun(started.runId);
  }
  assert.equal(snap.state, "done");
  assert.equal(snap.total, 2);
  assert.equal(snap.finished, 2);
  // P1-2：run 查询响应也带探针套件/指纹库版本
  assert.equal(snap.probesVersion, PROBES_VERSION, "run 快照应返回 probesVersion=PROBES_VERSION");
  assert.equal(snap.libraryVersion, LIBRARY_VERSION, "run 快照应返回 libraryVersion=LIBRARY_VERSION");
  assert.equal(typeof snap.startedAt, "string");
  assert.equal(typeof snap.finishedAt, "string");
  assert.deepEqual(snap.probeIds, ["identity", "tokenizer", "reasoning"]);
  for (const r of snap.results) {
    assert.equal(r.status, "done");
    assert.equal(r.probes.length, 3);
    assert.ok(r.probes.every((p) => p.status === "ok" && typeof p.text === "string" && p.text.startsWith("answer:")));
    assert.deepEqual(r.usage, { inputTokens: 30, outputTokens: 15, totalTokens: 45 });
    assert.ok(r.verdict && typeof r.verdict === "object", "应带 verdictOf 的结果");
    assert.equal(typeof r.ms, "number");
  }
  const deepseek = snap.results.find((r) => r.provider === "deepseek");
  assert.equal(deepseek.modelName, "DeepSeek Chat");
  assert.equal(deepseek.providerName, "DeepSeek");
  // 每个目标按探针顺序发请求
  assert.equal(transport.calls.length, 6);
  const order = transport.calls.filter((c) => c.provider === "capy-a").map((c) => c.probeId);
  assert.deepEqual(order, ["identity", "tokenizer", "reasoning"]);
});

test("run：未知/空/不可测目标与未知 probeIds 都返回 { ok:false, error }", async () => {
  reset();
  const ctx = fakeCtx({ prepareCall: false });
  const magpie = fakeMagpie({ rest: { pid: { a1: { until: Date.now() + 60000 }, a2: { until: Date.now() + 60000 } } } });
  const deps = { getMagpieService: () => magpie };
  const transport = textTransport();
  const empty = await startRun({ ctx, targets: [], transport, deps });
  assert.equal(empty.ok, false);
  assert.match(empty.error, /targets/);
  const unknown = await startRun({ ctx, targets: [{ provider: "ghost", model: "x" }], transport, deps });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /未知目标/);
  const unknownModel = await startRun({ ctx, targets: [{ provider: "capy-a", model: "no-such-model" }], transport, deps });
  assert.equal(unknownModel.ok, false);
  assert.match(unknownModel.error, /未知目标/);
  const external = await startRun({ ctx, targets: [{ provider: "deepseek", model: "deepseek-chat" }], transport, deps });
  assert.equal(external.ok, false);
  assert.match(external.error, /不可测试.*宿主未暴露统一调用接口/);
  const resting = await startRun({ ctx, targets: [{ provider: MAGPIE_PROVIDER, model: MAGPIE_MODEL }], transport, deps });
  assert.equal(resting.ok, false);
  assert.match(resting.error, /不可测试.*账号休息中/);
  const badProbe = await startRun({ ctx, targets: [{ provider: "capy-a", model: CAPY_MODEL }], probeIds: ["ghost"], transport, deps });
  assert.equal(badProbe.ok, false);
  assert.match(badProbe.error, /未知探针/);
  assert.equal(transport.calls.length, 0);
  assert.equal(activeRun(), null);
});

test("run：同一时间只允许一个批次；结束后可再开；最近只保留 MAX_RUNS 个", async () => {
  reset();
  const ctx = fakeCtx();
  const deps = { getMagpieService: () => fakeMagpie() };
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const slow = textTransport(async () => { await gate; return { ok: true, text: "ok" }; });
  const first = await startRun({ ctx, targets: [{ provider: "capy-a", model: CAPY_MODEL }], probeIds: ["identity"], transport: slow, deps });
  assert.equal(first.ok, true);
  const second = await startRun({ ctx, targets: [{ provider: "capy-a", model: CAPY_MODEL_2 }], probeIds: ["identity"], transport: slow, deps });
  assert.equal(second.ok, false);
  assert.equal(second.error, "已有测试进行中");
  assert.equal(second.runId, first.runId);
  release();
  const snap = await waitForRun(first.runId);
  assert.equal(snap.state, "done");
  assert.equal(activeRun(), null);

  // 连续跑 MAX_RUNS+2 个短批次：只保留最近 MAX_RUNS 个，旧批次被淘汰
  const ids = [first.runId];
  for (let i = 0; i < MAX_RUNS + 1; i += 1) {
    const started = await startRun({ ctx, targets: [{ provider: "capy-a", model: CAPY_MODEL }], probeIds: ["identity"], transport: textTransport(), deps });
    assert.equal(started.ok, true);
    await waitForRun(started.runId);
    ids.push(started.runId);
  }
  assert.equal(ids.length, MAX_RUNS + 2);
  assert.equal(getRun(ids[0]), null, "最旧的批次应被淘汰");
  assert.equal(getRun(ids[1]), null, "第二旧的批次也应被淘汰");
  for (const id of ids.slice(2)) assert.ok(getRun(id), "最近 " + MAX_RUNS + " 个批次应保留");
});

test("并发上限：concurrency=2 时同时最多 2 个目标在途", async () => {
  reset();
  const ctx = fakeCtx();
  const deps = { getMagpieService: () => fakeMagpie() };
  let inFlight = 0;
  let peak = 0;
  const transport = textTransport(async () => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await new Promise((r) => setTimeout(r, 15));
    inFlight -= 1;
    return { ok: true, text: "ok" };
  });
  const targets = [CAPY_MODEL, CAPY_MODEL_2].map((model) => ({ provider: "capy-a", model }));
  const snap = await runFingerprintBatch({ ctx, targets, probeIds: ["identity"], concurrency: 2, transport, deps });
  assert.equal(snap.state, "done");
  assert.equal(snap.concurrency, 2);
  assert.ok(peak <= 2, "同时在途目标数不应超过 2，实际 " + peak);
  assert.equal(peak, 2, "两个目标应并行执行");
  // 超过上限的 concurrency 被夹到 1–5；非法值回退默认 2
  const clampHigh = await runFingerprintBatch({ ctx, targets: [{ provider: "capy-a", model: CAPY_MODEL }], probeIds: ["identity"], concurrency: 99, transport: textTransport(), deps });
  assert.equal(clampHigh.concurrency, 5);
  const clampLow = await runFingerprintBatch({ ctx, targets: [{ provider: "capy-a", model: CAPY_MODEL }], probeIds: ["identity"], concurrency: 0, transport: textTransport(), deps });
  assert.equal(clampLow.concurrency, 1);
});

test("取消：state 立即变 cancelled、已完成保留、在途/未跑标 skipped、signal 被 abort", async () => {
  reset();
  const ctx = fakeCtx();
  const deps = { getMagpieService: () => fakeMagpie() };
  let sawAbort = false;
  let releaseFirst;
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
  const transport = textTransport(async ({ model, options }) => {
    if (model === CAPY_MODEL) {
      // 第一个目标快速完成
      return { ok: true, text: "fast" };
    }
    // 第二个目标挂起，直到取消信号到达
    options.signal.addEventListener("abort", () => { sawAbort = true; releaseFirst(); }, { once: true });
    await firstGate;
    return { ok: false, error: "请求已取消", aborted: true };
  });
  const started = await startRun({
    ctx,
    targets: [
      { provider: "capy-a", model: CAPY_MODEL },
      { provider: "capy-a", model: CAPY_MODEL_2 },
      { provider: "cuko-gw1", model: "claude-x" },
    ],
    probeIds: ["identity"],
    concurrency: 1,
    transport,
    deps,
  });
  assert.equal(started.ok, true);
  // 等第一个目标完成、第二个进入 running
  for (let i = 0; i < 200; i += 1) {
    const snap = getRun(started.runId);
    const second = snap.results[1];
    if (snap.results[0].status === "done" && second.status === "running") break;
    await new Promise((r) => setTimeout(r, 5));
  }
  const cancelled = cancelRun(started.runId);
  assert.deepEqual(cancelled, { ok: true });
  const immediate = getRun(started.runId);
  assert.equal(immediate.state, "cancelled");
  assert.equal(immediate.results[0].status, "done", "已完成的目标保留");
  assert.equal(immediate.results[0].probes[0].text, "fast");
  assert.equal(immediate.results[1].status, "skipped");
  assert.equal(immediate.results[2].status, "skipped");
  assert.equal(immediate.finished, 3);
  assert.equal(typeof immediate.finishedAt, "string");
  assert.equal(sawAbort, true, "在途请求应收到 abort 信号");
  // 收尾后仍是 cancelled，不会被 executeRun 改回 done
  const final = await waitForRun(started.runId);
  assert.equal(final.state, "cancelled");
  assert.equal(final.results[0].status, "done");
  assert.equal(final.results[1].status, "skipped");
  assert.equal(final.results[2].status, "skipped");
  assert.equal(activeRun(), null);
  // 未知 runId
  assert.deepEqual(cancelRun("fp_nope"), { ok: false, error: "未找到测试批次" });
  assert.equal(getRun("fp_nope"), null);
});

test("取消后重试：只重跑失败/未完成目标，成功目标保留，合并回原 runId", async () => {
  reset();
  const ctx = fakeCtx();
  const deps = { getMagpieService: () => fakeMagpie() };
  let failSecond = true;
  let releaseSecond;
  const gate = new Promise((resolve) => { releaseSecond = resolve; });
  const calls = [];
  const transport = textTransport(async ({ model, options }) => {
    calls.push(model);
    if (model === CAPY_MODEL) return { ok: true, text: "good" };
    if (failSecond) {
      options.signal.addEventListener("abort", () => releaseSecond(), { once: true });
      await gate;
      return { ok: false, error: "请求已取消", aborted: true };
    }
    return { ok: true, text: "recovered" };
  });
  const started = await startRun({
    ctx,
    targets: [{ provider: "capy-a", model: CAPY_MODEL }, { provider: "capy-a", model: CAPY_MODEL_2 }],
    probeIds: ["identity"],
    concurrency: 1,
    transport,
    deps,
  });
  for (let i = 0; i < 200; i += 1) {
    const snap = getRun(started.runId);
    if (snap.results[0].status === "done" && snap.results[1].status === "running") break;
    await new Promise((r) => setTimeout(r, 5));
  }
  cancelRun(started.runId);
  await waitForRun(started.runId);
  failSecond = false;
  calls.length = 0;
  const retried = await retryRun(started.runId, undefined, { ctx, transport, deps });
  assert.equal(retried.ok, true);
  assert.equal(retried.runId, started.runId, "重试合并回原 run");
  const final = await waitForRun(started.runId);
  assert.equal(final.state, "done");
  assert.equal(final.results[0].status, "done");
  assert.equal(final.results[0].probes[0].text, "good");
  assert.equal(final.results[1].status, "done");
  assert.equal(final.results[1].probes[0].text, "recovered");
  assert.deepEqual(calls, [CAPY_MODEL_2], "只重跑失败目标，不重跑成功目标");
  // 再重试：没有可重试目标
  const again = await retryRun(started.runId, undefined, { ctx, transport, deps });
  assert.equal(again.ok, false);
  assert.match(again.error, /没有可重试的目标/);
  // 未知 runId
  const ghost = await retryRun("fp_nope", undefined, { ctx, transport, deps });
  assert.equal(ghost.ok, false);
  assert.equal(ghost.error, "未找到测试批次");
});

test("重试：5xx/超时重试 1 次；4xx 鉴权不重试；全部失败 → status error 且不带 verdict", async () => {
  reset();
  const ctx = fakeCtx();
  const deps = { getMagpieService: () => fakeMagpie() };
  let attempts5xx = 0;
  let attemptsTimeout = 0;
  let attempts401 = 0;
  const transport = textTransport(async ({ model, probe }) => {
    if (model === CAPY_MODEL) {
      attempts5xx += 1;
      return attempts5xx === 1 ? { ok: false, status: 503, error: "HTTP 503" } : { ok: true, text: "ok after retry" };
    }
    if (model === CAPY_MODEL_2) {
      attemptsTimeout += 1;
      return attemptsTimeout === 1 ? { ok: false, timeout: true, error: "请求超时" } : { ok: true, text: "ok after timeout" };
    }
    attempts401 += 1;
    return { ok: false, status: 401, error: "HTTP 401: invalid api key" };
  });
  const started = await startRun({
    ctx,
    targets: [
      { provider: "capy-a", model: CAPY_MODEL },
      { provider: "capy-a", model: CAPY_MODEL_2 },
      { provider: "cuko-gw1", model: "claude-x" },
    ],
    probeIds: ["identity"],
    concurrency: 3,
    retries: 1,
    retryDelayMs: 1,
    transport,
    deps,
  });
  const snap = await waitForRun(started.runId);
  assert.equal(snap.state, "done");
  assert.equal(attempts5xx, 2, "5xx 应重试 1 次");
  assert.equal(attemptsTimeout, 2, "超时应重试 1 次");
  assert.equal(attempts401, 1, "401 不应重试");
  assert.equal(snap.results[0].status, "done");
  assert.equal(snap.results[0].probes[0].text, "ok after retry");
  assert.equal(snap.results[1].status, "done");
  const failed = snap.results[2];
  assert.equal(failed.status, "error");
  assert.equal(failed.verdict, undefined, "全部探针失败不应有 verdict");
  assert.match(failed.error, /401/);
  assert.equal(failed.probes[0].status, "error");
  assert.equal(failed.probes[0].httpStatus, 401, "HTTP 状态码放在 httpStatus，不污染 status 枚举");
});

test("全部探针失败 / 部分成功：error 与 done 的边界，超时探针标 timeout", async () => {
  reset();
  const ctx = fakeCtx();
  const deps = { getMagpieService: () => fakeMagpie() };
  const transport = textTransport(async ({ model, probe }) => {
    if (model === CAPY_MODEL) return { ok: false, timeout: true, error: "请求超时（25 秒）" };
    if (probe.id === "identity") return { ok: true, text: "partial" };
    return { ok: false, status: 500, error: "HTTP 500" };
  });
  const snap = await runFingerprintBatch({
    ctx,
    targets: [{ provider: "capy-a", model: CAPY_MODEL }, { provider: "capy-a", model: CAPY_MODEL_2 }],
    probeIds: ["identity", "reasoning"],
    retries: 0,
    transport,
    deps,
  });
  const allFail = snap.results.find((r) => r.model === CAPY_MODEL);
  assert.equal(allFail.status, "error");
  assert.equal(allFail.probes[0].status, "timeout");
  assert.equal(allFail.probes[1].status, "timeout");
  assert.equal(allFail.probes[0].error, "请求超时（25 秒）");
  assert.match(allFail.error, /超时/);
  assert.equal(allFail.verdict, undefined);
  const partial = snap.results.find((r) => r.model === CAPY_MODEL_2);
  assert.equal(partial.status, "done", "有任一探针 ok 即 done");
  assert.equal(partial.probes[0].status, "ok");
  assert.equal(partial.probes[1].status, "error");
  assert.equal(partial.probes[1].httpStatus, 500);
  assert.ok(partial.verdict && typeof partial.verdict === "object");
});

test("文本与错误截断：探针文本 ≤ 2000 字符，错误 ≤ 500 字符", async () => {
  reset();
  const ctx = fakeCtx();
  const deps = { getMagpieService: () => fakeMagpie() };
  const longText = "x".repeat(5000);
  const longError = "E".repeat(2000);
  const transport = textTransport(async ({ model }) => {
    if (model === CAPY_MODEL) return { ok: true, text: longText };
    return { ok: false, status: 400, error: longError };
  });
  const snap = await runFingerprintBatch({
    ctx,
    targets: [{ provider: "capy-a", model: CAPY_MODEL }, { provider: "capy-a", model: CAPY_MODEL_2 }],
    probeIds: ["identity"],
    retries: 0,
    transport,
    deps,
  });
  assert.equal(snap.results[0].probes[0].text.length, 2000);
  assert.equal(snap.results[1].probes[0].error.length, 500);
  assert.ok(snap.results[1].error.length <= 500);
});

test("setTransportForTests：未显式传 transport 时使用注入替身", async () => {
  reset();
  const ctx = fakeCtx();
  const deps = { getMagpieService: () => fakeMagpie() };
  const stub = textTransport(async () => ({ ok: true, text: "from-stub" }));
  setTransportForTests(stub);
  try {
    const snap = await runFingerprintBatch({ ctx, targets: [{ provider: "capy-a", model: CAPY_MODEL }], probeIds: ["identity"], deps });
    assert.equal(snap.results[0].probes[0].text, "from-stub");
    assert.equal(stub.calls.length, 1);
  } finally {
    setTransportForTests(null);
  }
});

test("disposeFingerprintRuns：abort 在途批次并清空内存", async () => {
  reset();
  const ctx = fakeCtx();
  const deps = { getMagpieService: () => fakeMagpie() };
  let aborted = false;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const transport = textTransport(async ({ options }) => {
    options.signal.addEventListener("abort", () => { aborted = true; release(); }, { once: true });
    await gate;
    return { ok: false, error: "请求已取消", aborted: true };
  });
  const started = await startRun({ ctx, targets: [{ provider: "capy-a", model: CAPY_MODEL }], probeIds: ["identity"], transport, deps });
  assert.equal(started.ok, true);
  await new Promise((r) => setTimeout(r, 10));
  disposeFingerprintRuns();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(aborted, true);
  assert.equal(getRun(started.runId), null);
  assert.equal(activeRun(), null);
});

// ---- 只读保证 ----------------------------------------------------------------

test("只读：magpie 传输只读选号，不调用 note/pick/rest/recordUsage，不写休息状态", async () => {
  reset();
  const now = Date.now();
  const service = fakeMagpie({ rest: { pid: { a1: { until: now + 60000 } } } });
  const out = await probeOnce(MAGPIE_PROVIDER, MAGPIE_MODEL, { id: "identity", prompt: "你是谁？", maxTokens: 64 }, {
    deps: { getMagpieService: () => service },
  });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.text, "hello");
  assert.deepEqual(out.usage, { inputTokens: 7, outputTokens: 3, totalTokens: 10 });
  assert.equal(service.fetchCalls.length, 1);
  const call = service.fetchCalls[0];
  assert.equal(call.params.provider, "pid");
  assert.equal(call.params.account, "a2", "应只读挑未休息的账号 a2");
  assert.equal(call.params.model, "api-m1");
  assert.equal(call.params.session, "");
  assert.equal(call.params.effort, "");
  assert.deepEqual(service.calls, [], "不得调用任何写/选号/账本方法");
  assert.deepEqual(Object.keys(service.rest.pid), ["a1"], "休息状态不得被修改");
  // 请求体是固定探针文本、max_tokens 取探针值、temperature 0
  const body = JSON.parse(Buffer.from(call.params.body, "base64").toString("utf8"));
  assert.equal(body.model, "api-m1");
  assert.equal(body.max_tokens, 64);
  assert.equal(body.temperature, 0);
  assert.equal(body.messages[0].content, "你是谁？");
  assert.equal(body.stream, true);
});

test("只读：magpie 全部账号休息中 → 报错且不发请求", async () => {
  reset();
  const now = Date.now();
  const service = fakeMagpie({ rest: { pid: { a1: { until: now + 60000 }, a2: { until: now + 60000 } } } });
  const out = await probeOnce(MAGPIE_PROVIDER, MAGPIE_MODEL, { id: "identity", prompt: "x" }, { deps: { getMagpieService: () => service } });
  assert.equal(out.ok, false);
  assert.match(out.error, /账号休息中/);
  assert.equal(service.fetchCalls.length, 0);
  assert.deepEqual(service.calls, []);
});

test("magpie 传输：HTTP 5xx 带 status；SSE 文本与 usage 解析（anthropic 协议）", async () => {
  reset();
  const sse = (events) => (async function* () {
    yield { type: "head", status: 200, headers: {} };
    for (const e of events) yield { type: "chunk", data: Buffer.from("data: " + JSON.stringify(e) + "\n\n") };
  })();
  const routes = {
    [MAGPIE_PROVIDER]: {
      routeId: MAGPIE_PROVIDER, providerId: "pid", account: "a1", accounts: ["a1"],
      name: "Anthropic 路由", npm: "@ai-sdk/anthropic",
      models: [{ id: "claude-x", name: "Claude X", apiId: "claude-api", npm: "@ai-sdk/anthropic" }],
    },
  };
  const ok = fakeMagpie({
    routes,
    fetchStream: () => sse([
      { type: "message_start", message: { usage: { input_tokens: 9, output_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Claude" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "!" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 4 } },
    ]),
  });
  const out = await probeOnce(MAGPIE_PROVIDER, "claude-x", { id: "identity", prompt: "hi", maxTokens: 32 }, { deps: { getMagpieService: () => ok } });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.text, "Claude!");
  assert.ok(out.usage && out.usage.inputTokens === 9 && out.usage.outputTokens === 4);
  assert.deepEqual(ok.calls, []);
  const body = JSON.parse(Buffer.from(ok.fetchCalls[0].params.body, "base64").toString("utf8"));
  assert.equal(body.max_tokens, 32);
  assert.equal(body.model, "claude-api");
  assert.equal(ok.fetchCalls[0].params.protocol, "anthropic");

  const bad = fakeMagpie({
    routes,
    fetchStream: () => (async function* () {
      yield { type: "head", status: 503, headers: {} };
      yield { type: "chunk", data: Buffer.from(JSON.stringify({ error: { message: "overloaded" } })) };
    })(),
  });
  const failed = await probeOnce(MAGPIE_PROVIDER, "claude-x", { id: "identity", prompt: "hi" }, { deps: { getMagpieService: () => bad } });
  assert.equal(failed.ok, false);
  assert.equal(failed.status, 503);
  assert.match(failed.error, /HTTP 503.*overloaded/);
  assert.deepEqual(bad.calls, []);
});

test("capy 传输：创建临时 jam → runTurn 收集文本与 usage → 结束删除 jam；不写 jams.json", async () => {
  reset();
  const events = [];
  const deps = {
    readAccounts: () => [{ alias: "a", orgId: "org1", sessionId: "s1", clientToken: "c1", device: { deviceId: "dev1" } }],
    mintSessionToken: async (account) => { events.push("mint:" + account.alias); return "jwt-1"; },
    callApp: async (jwt, method, path, body) => {
      events.push("call:" + method + ":" + path + ":" + (body && body.model ? body.model.modelId : ""));
      return {};
    },
    newJamId: () => "jam_test1",
    newRequestId: () => "req1",
    runTurn: async function* (opts) {
      events.push("runTurn:" + opts.jamId + ":" + opts.token + ":" + opts.orgId);
      yield { type: "think", text: "thinking..." };
      yield { type: "delta", text: "我是 " };
      yield { type: "delta", text: "DeepSeek" };
      yield { type: "usage", usage: { inputTokens: 12, outputTokens: 4, totalTokens: 16 } };
      yield { type: "done", text: "我是 DeepSeek", usage: { inputTokens: 12, outputTokens: 4, totalTokens: 16 } };
    },
  };
  const out = await probeOnce("capy-a", CAPY_MODEL, { id: "identity", prompt: "你是什么模型？", maxTokens: 96 }, { deps, runId: "fp_abc" });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.text, "我是 DeepSeek");
  assert.equal(out.usage.totalTokens, 16);
  assert.equal(events[0], "mint:a");
  assert.equal(events[1], "call:POST:/orgs/org1/jams:deepseek/deepseek-v4.1-flash-ads");
  assert.equal(events[2], "runTurn:jam_test1:jwt-1:org1");
  assert.equal(events[3], "call:DELETE:/orgs/org1/jams/jam_test1:");
  assert.equal(events.length, 4, "只应有换 token / 建 jam / runTurn / 删 jam 四步");
});

test("capy 传输：runTurn 报错仍会尝试删除临时 jam；未知模型 id 报错", async () => {
  reset();
  const events = [];
  const deps = {
    readAccounts: () => [{ alias: "a", orgId: "org1", sessionId: "s1", clientToken: "c1" }],
    mintSessionToken: async () => "jwt-1",
    callApp: async (jwt, method, path) => { events.push(method + ":" + path); return {}; },
    newJamId: () => "jam_test2",
    newRequestId: () => "req2",
    runTurn: async function* () {
      yield { type: "delta", text: "partial" };
      yield { type: "error", message: "上游断开" };
    },
  };
  const out = await probeOnce("capy-a", CAPY_MODEL, { id: "identity", prompt: "hi" }, { deps });
  assert.equal(out.ok, false);
  assert.match(out.error, /上游断开/);
  assert.deepEqual(events, ["POST:/orgs/org1/jams", "DELETE:/orgs/org1/jams/jam_test2"]);
  const badModel = await probeOnce("capy-a", "not-a-model-id", { id: "identity", prompt: "hi" }, { deps });
  assert.equal(badModel.ok, false);
  assert.match(badModel.error, /无法识别的 capy 模型 id/);
});

test("cuko 传输：streamTurn 一次性请求，不传 providerSessionId，cuckSessionId 以 fp_ 开头", async () => {
  reset();
  const bodies = [];
  const deps = {
    readGateways: () => [{ id: "gw1", baseUrl: "https://gw.example/v1", token: "tok" }],
    ulid: () => "u1",
    streamTurn: async function* (opts) {
      bodies.push(opts);
      yield { type: "message", data: { output: ["Claude", " is here"] } };
      yield { type: "done", data: { usage: { input_tokens: 8, output_tokens: 2 }, providerSessionId: "ps_1" } };
    },
  };
  const out = await probeOnce("cuko-gw1", "claude-x", { id: "identity", prompt: "你是什么模型？", maxTokens: 96 }, { deps, runId: "fp_run42" });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.text, "Claude is here");
  assert.equal(out.usage.inputTokens, 8);
  assert.equal(out.usage.outputTokens, 2);
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].baseUrl, "https://gw.example/v1");
  assert.equal(bodies[0].token, "tok");
  const body = bodies[0].body;
  assert.equal(body.cuckSessionId, "fp_fp_run42");
  assert.equal(body.model, "claude-x");
  assert.equal(body.type, "user");
  assert.deepEqual(body.input, [{ type: "text", text: "你是什么模型？" }]);
  assert.equal(body.providerSessionId, undefined, "不得传 providerSessionId");
  assert.ok(!("sessionId" in body));
  assert.equal(typeof body.requestId, "string");
});

test("cuko 传输：网关不存在 / 上游 error 事件 / HTTP 错误状态", async () => {
  reset();
  const deps = {
    readGateways: () => [{ id: "gw1", baseUrl: "https://gw.example", token: "tok" }],
    ulid: () => "u1",
    streamTurn: async function* () {
      yield { type: "error", data: { message: "额度不足" } };
    },
  };
  const missing = await probeOnce("cuko-ghost", "m", { id: "identity", prompt: "hi" }, { deps });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /Cuko API 网关不存在/);
  const errEvent = await probeOnce("cuko-gw1", "m", { id: "identity", prompt: "hi" }, { deps });
  assert.equal(errEvent.ok, false);
  assert.match(errEvent.error, /额度不足/);
  const httpErrDeps = {
    readGateways: () => [{ id: "gw1", baseUrl: "https://gw.example", token: "tok" }],
    ulid: () => "u1",
    streamTurn: async function* () { throw new Error("POST /v1/responses -> HTTP 429: rate limited"); },
  };
  const httpErr = await probeOnce("cuko-gw1", "m", { id: "identity", prompt: "hi" }, { deps: httpErrDeps });
  assert.equal(httpErr.ok, false);
  assert.equal(httpErr.status, 429);
});

test("external 传输：prepareCall(config, signal) + prepared.stream(options)，参数与只读约束", async () => {
  reset();
  const recorded = [];
  const llm = {
    prepareCall: async (config, signal) => {
      recorded.push({ config, signal });
      return {
        config: Object.freeze({ provider: config.provider, model: config.model, temperature: config.temperature, maxTokens: config.maxTokens, reasoningEffort: "high" }),
        stream: (options) => {
          recorded.push({ options });
          return (async function* () {
            yield { type: "text-delta", index: 0, text: "Deep" };
            yield { type: "text-delta", index: 0, text: "Seek" };
            yield { type: "usage", usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7 } };
            yield { type: "finish", reason: { kind: "stop" } };
          })();
        },
      };
    },
  };
  const ctx = { get: (key) => (key === "llm" ? llm : null) };
  const out = await probeOnce("deepseek", "deepseek-chat", { id: "identity", prompt: "你是什么模型？", maxTokens: 80 }, { ctx });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.text, "DeepSeek");
  assert.deepEqual(out.usage, { inputTokens: 5, outputTokens: 2, totalTokens: 7 });
  const prep = recorded[0];
  assert.deepEqual(prep.config, { provider: "deepseek", model: "deepseek-chat", temperature: 0, maxTokens: 80 });
  assert.ok(prep.signal instanceof AbortSignal, "prepareCall 应收到 AbortSignal");
  const opts = recorded[1].options;
  assert.equal(opts.provider, "deepseek");
  assert.equal(opts.model, "deepseek-chat");
  assert.equal(opts.temperature, 0);
  assert.equal(opts.maxTokens, 80);
  assert.equal(opts.reasoningEffort, "high", "prepared.config 的字段应原样带入 stream options");
  assert.equal(opts.messages.length, 1);
  assert.equal(opts.messages[0].role, "user");
  assert.deepEqual(opts.messages[0].content, [{ type: "text", text: "你是什么模型？" }]);
  assert.equal(opts.sessionId, undefined, "不得传 sessionId");
  assert.equal(opts.tools, undefined, "不得传 tools");
  assert.equal(opts.purpose, undefined, "不得传 purpose");
  assert.ok(opts.signal instanceof AbortSignal);
});

test("external 传输：prepareCall 缺失 / 不支持 temperature 时回退 / finish error", async () => {
  reset();
  const noPrepare = await probeOnce("deepseek", "deepseek-chat", { id: "identity", prompt: "hi" }, { ctx: { get: () => ({ listProviders: () => [] }) } });
  assert.equal(noPrepare.ok, false);
  assert.match(noPrepare.error, /宿主未暴露统一调用接口/);

  const configs = [];
  const llm = {
    prepareCall: async (config) => {
      configs.push(config);
      if (config.temperature !== undefined) throw new Error("temperature is not supported for this model");
      return {
        config: Object.freeze({ provider: config.provider, model: config.model, maxTokens: config.maxTokens }),
        stream: () => (async function* () {
          yield { type: "text-delta", index: 0, text: "ok-no-temp" };
          yield { type: "finish", reason: { kind: "stop" } };
        })(),
      };
    },
  };
  const out = await probeOnce("deepseek", "reasoner", { id: "identity", prompt: "hi", maxTokens: 60 }, { ctx: { get: () => llm } });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.text, "ok-no-temp");
  assert.equal(configs.length, 2);
  assert.equal(configs[0].temperature, 0);
  assert.equal(configs[1].temperature, undefined);
  assert.equal(configs[1].maxTokens, 60);

  const failing = {
    prepareCall: async (config) => ({
      config: Object.freeze({ provider: config.provider, model: config.model, maxTokens: config.maxTokens }),
      stream: () => (async function* () {
        yield { type: "finish", reason: { kind: "error", failure: { message: "HTTP 401: bad key", code: "AUTH", status: 401 } } };
      })(),
    }),
  };
  const failed = await probeOnce("deepseek", "deepseek-chat", { id: "identity", prompt: "hi" }, { ctx: { get: () => failing } });
  assert.equal(failed.ok, false);
  assert.equal(failed.status, 401);
  assert.match(failed.error, /HTTP 401/);
});

test("probeOnce：超时返回 timeout 标记；外部 signal 取消返回 aborted；空响应报错", async () => {
  reset();
  const hang = {
    prepareCall: async (config) => ({
      config: Object.freeze({ provider: config.provider, model: config.model, maxTokens: config.maxTokens }),
      stream: (options) => (async function* () {
        await new Promise((resolve, reject) => {
          options.signal.addEventListener("abort", () => { const e = new Error("aborted"); e.name = "AbortError"; reject(e); }, { once: true });
        });
      })(),
    }),
  };
  const ctx = { get: () => hang };
  const timed = await probeOnce("deepseek", "m", { id: "identity", prompt: "hi" }, { ctx, timeoutMs: 25 });
  assert.equal(timed.ok, false);
  assert.equal(timed.timeout, true);
  assert.match(timed.error, /超时/);

  const controller = new AbortController();
  setTimeout(() => controller.abort(), 10);
  const aborted = await probeOnce("deepseek", "m", { id: "identity", prompt: "hi" }, { ctx, timeoutMs: 5000, signal: controller.signal });
  assert.equal(aborted.ok, false);
  assert.equal(aborted.aborted, true);
  assert.equal(aborted.timeout, undefined);

  const preAborted = await probeOnce("deepseek", "m", { id: "identity", prompt: "hi" }, { ctx, signal: AbortSignal.abort() });
  assert.equal(preAborted.ok, false);
  assert.equal(preAborted.aborted, true);

  const emptyLlm = {
    prepareCall: async (config) => ({
      config: Object.freeze({ provider: config.provider, model: config.model, maxTokens: config.maxTokens }),
      stream: () => (async function* () { yield { type: "finish", reason: { kind: "stop" } }; })(),
    }),
  };
  const empty = await probeOnce("deepseek", "m", { id: "identity", prompt: "hi" }, { ctx: { get: () => emptyLlm } });
  assert.equal(empty.ok, false);
  assert.match(empty.error, /空响应/);
  const emptyProbe = await probeOnce("deepseek", "m", { id: "identity", prompt: "   " }, { ctx });
  assert.equal(emptyProbe.ok, false);
  assert.match(emptyProbe.error, /探针文本为空/);
});


// ---- P1-1：取消后立即重试的竞态（忽略 abort 的慢 transport） --------------------

test("P1-1 竞态：取消后立即重试，旧 worker 收尾不得覆盖新批次（t≈380ms 仍 running、activeRun 非空、startRun 被拒）", async () => {
  reset();
  const ctx = fakeCtx();
  const deps = { getMagpieService: () => fakeMagpie() };
  // 旧批次 300ms 且忽略 abort；重试批次 600ms：t≈380ms 时旧 worker 已结束、新 worker 仍在途。
  let phase = 1;
  const transport = textTransport(async ({ probe }) => {
    await sleep(phase === 1 ? 300 : 600);
    return { ok: true, text: "answer:" + probe.id + ":p" + phase };
  });
  const started = await startRun({
    ctx,
    targets: [{ provider: "capy-a", model: CAPY_MODEL }],
    probeIds: ["identity"],
    concurrency: 1,
    transport,
    deps,
  });
  assert.equal(started.ok, true);
  const runId = started.runId;
  await sleep(20);
  // 取消：同步 cancelled，但旧请求忽略 abort 仍在途（pending>0）
  assert.deepEqual(cancelRun(runId), { ok: true });
  assert.equal(getRun(runId).state, "cancelled");
  assert.equal(activeRun(), runId, "取消后旧请求仍在途：activeRun 不应提前变 null");
  // 旧请求未收尾前不允许再开新批次（避免并发）
  const blocked = await startRun({ ctx, targets: [{ provider: "capy-a", model: CAPY_MODEL_2 }], probeIds: ["identity"], concurrency: 1, transport, deps });
  assert.equal(blocked.ok, false, "取消后旧 worker 未收尾期间 startRun 应被拒绝");
  assert.equal(blocked.error, "已有测试进行中");
  assert.equal(blocked.runId, runId);
  // 取消后立即重试：retryRun 必须等旧 worker 收尾后再 launch，返回时旧 worker 已结束
  phase = 2;
  const retried = await retryRun(runId, undefined, { ctx, transport, deps });
  assert.equal(retried.ok, true, JSON.stringify(retried));
  assert.equal(retried.runId, runId);
  assert.equal(retried.retried, 1);
  assert.equal(transport.calls.length, 2, "旧 worker 已收尾、新 worker 已发出重试请求（不应有第三个并发请求）");
  // 立即查询：新批次运行中，不得提前 done
  const early = getRun(runId);
  assert.equal(early.state, "running", "重试后应立即回到 running");
  assert.equal(activeRun(), runId, "重试批次运行中 activeRun 应非空");
  // t≈380ms：旧 worker 早已收尾，新 worker 仍在途（600ms）
  await sleep(340);
  const mid = getRun(runId);
  assert.equal(mid.state, "running", "t≈380ms 时旧 worker 收尾不得把新批次标成 done/cancelled");
  assert.equal(mid.results[0].status, "running", "重试项不得被旧 worker 写回 skipped");
  assert.equal(mid.results[0].error, undefined, "重试项不得带「已取消」错误");
  assert.equal(mid.finished, 0);
  assert.equal(activeRun(), runId, "t≈380ms 时 activeRun 应仍指向重试批次");
  const second = await startRun({ ctx, targets: [{ provider: "capy-a", model: CAPY_MODEL_2 }], probeIds: ["identity"], concurrency: 1, transport, deps });
  assert.equal(second.ok, false, "重试批次运行期间再次 startRun 应被拒绝");
  assert.equal(second.error, "已有测试进行中");
  assert.equal(second.runId, runId);
  // 等新批次真正收尾
  const final = await waitForRun(runId);
  assert.equal(final.state, "done");
  assert.equal(final.results[0].status, "done");
  assert.equal(final.results[0].error, undefined, "最终结果 error 不应为「已取消」");
  assert.equal(final.results[0].probes[0].text, "answer:identity:p2");
  assert.equal(transport.calls.length, 2, "整个过程只应有两个请求：旧批次 1 个 + 重试批次 1 个");
  assert.equal(activeRun(), null, "新批次收尾后 activeRun 释放");
  // 收尾后可正常开启下一批
  const next = await startRun({ ctx, targets: [{ provider: "capy-a", model: CAPY_MODEL_2 }], probeIds: ["identity"], concurrency: 1, transport, deps });
  assert.equal(next.ok, true, JSON.stringify(next));
  const nextSnap = await waitForRun(next.runId);
  assert.equal(nextSnap.state, "done");
  assert.equal(nextSnap.results[0].probes[0].text, "answer:identity:p2");
});

test("P1-1 回归：正常取消（不重试）仍立即 cancelled；已完成保留；被取消的在途请求收尾后释放 activeRun", async () => {
  reset();
  const ctx = fakeCtx();
  const deps = { getMagpieService: () => fakeMagpie() };
  // 第一个目标已完成（fast），第二个目标忽略 abort 慢 300ms 后返回成功文本。
  const transport = textTransport(async ({ model }) => {
    if (model === CAPY_MODEL) return { ok: true, text: "fast" };
    await sleep(300);
    return { ok: true, text: "late-but-ignored-abort" };
  });
  const started = await startRun({
    ctx,
    targets: [{ provider: "capy-a", model: CAPY_MODEL }, { provider: "capy-a", model: CAPY_MODEL_2 }, { provider: "cuko-gw1", model: "claude-x" }],
    probeIds: ["identity"],
    concurrency: 1,
    transport,
    deps,
  });
  assert.equal(started.ok, true);
  const runId = started.runId;
  for (let i = 0; i < 200; i += 1) {
    const snap = getRun(runId);
    if (snap.results[0].status === "done" && snap.results[1].status === "running") break;
    await sleep(5);
  }
  // 正常取消：state 立即 cancelled，已完成保留，在途/未跑标 skipped
  assert.deepEqual(cancelRun(runId), { ok: true });
  const immediate = getRun(runId);
  assert.equal(immediate.state, "cancelled");
  assert.equal(immediate.results[0].status, "done", "已完成的目标保留");
  assert.equal(immediate.results[0].probes[0].text, "fast");
  assert.equal(immediate.results[1].status, "skipped");
  assert.equal(immediate.results[1].error, "已取消");
  assert.equal(immediate.results[2].status, "skipped");
  assert.equal(immediate.finished, 3);
  assert.equal(typeof immediate.finishedAt, "string");
  // 旧请求忽略 abort 仍在途：activeRun 仍占用，startRun 被拒；直到旧 worker 真正收尾
  assert.equal(activeRun(), runId, "取消后在途旧请求未收尾，activeRun 仍应非空");
  const blocked = await startRun({ ctx, targets: [{ provider: "capy-a", model: CAPY_MODEL_2 }], probeIds: ["identity"], concurrency: 1, transport, deps });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, "已有测试进行中");
  // 旧 worker 收尾：不得把 cancelled 改回 done，也不得把晚归文本写进结果
  const final = await waitForRun(runId);
  assert.equal(final.state, "cancelled");
  assert.equal(final.results[0].status, "done");
  assert.equal(final.results[1].status, "skipped");
  assert.equal(final.results[1].error, "已取消");
  assert.equal(final.results[2].status, "skipped");
  assert.ok(final.results[1].probes.every((p) => p.status === "pending" && p.text === undefined), "被取消项不得写入晚归探针文本");
  assert.equal(activeRun(), null, "旧 worker 收尾后 activeRun 释放");
  // 释放后可正常再开批次
  const next = await startRun({ ctx, targets: [{ provider: "capy-a", model: CAPY_MODEL }], probeIds: ["identity"], concurrency: 1, transport, deps });
  assert.equal(next.ok, true, JSON.stringify(next));
  const nextSnap = await waitForRun(next.runId);
  assert.equal(nextSnap.state, "done");
  assert.equal(nextSnap.results[0].probes[0].text, "fast");
});

// ---- 路由层 ------------------------------------------------------------------

function fakeRouteHarness(ctx) {
  const routes = new Map();
  const route = (path, handler) => { routes.set(path, handler); };
  const sendJson = (res, status, body) => { res.status = status; res.body = body; };
  const readJson = async (req) => {
    if (req.body !== undefined) return req.body;
    const chunks = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c)));
    const text = Buffer.concat(chunks).toString("utf8");
    return text ? JSON.parse(text) : {};
  };
  mountFingerprintRoutes(route, readJson, sendJson, ctx);
  const call = async (path, method = "GET", body, query = "") => {
    const handler = routes.get(path);
    assert.ok(handler, "路由未注册：" + path);
    const req = { method, url: path + (query ? "?" + query : ""), body };
    const res = { status: 0, body: null };
    await handler(req, res);
    return res;
  };
  return { routes, call };
}

test("路由：catalog / run / 查询 / cancel / retry / report 的 JSON 响应", async () => {
  reset();
  const magpie = fakeMagpie();
  const ctx = fakeCtx();
  const harness = fakeRouteHarness(ctx);
  assert.deepEqual(Array.from(harness.routes.keys()).sort(), [
    "/cuckoo/fingerprint/cancel",
    "/cuckoo/fingerprint/catalog",
    "/cuckoo/fingerprint/report",
    "/cuckoo/fingerprint/retry",
    "/cuckoo/fingerprint/run",
  ].sort());

  // catalog（路由层用真实 getMagpieService，未启动时 magpie 不可测但不崩）
  const cat = await harness.call("/cuckoo/fingerprint/catalog");
  assert.equal(cat.status, 200);
  assert.equal(cat.body.ok, true);
  assert.ok(Array.isArray(cat.body.providers));
  assert.ok(cat.body.probes.length > 0);
  assert.equal(typeof cat.body.library.version, "string");
  // P1-2：路由层 catalog 响应含版本字段
  assert.equal(cat.body.probesVersion, PROBES_VERSION, "catalog 路由应返回 probesVersion");
  assert.equal(cat.body.libraryVersion, LIBRARY_VERSION, "catalog 路由应返回 libraryVersion");

  // 启动批次（用注入替身 transport 无法经路由传入，这里改走 setTransportForTests）；
  // 第一个请求先挂起，保证“同时只允许一个批次”的检查发生在批次仍在运行时。
  let releaseStub;
  const stubGate = new Promise((resolve) => { releaseStub = resolve; });
  const stub = textTransport(async () => {
    await stubGate;
    return { ok: true, text: "answer:identity", usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } };
  });
  setTransportForTests(stub);
  try {
    const runRes = await harness.call("/cuckoo/fingerprint/run", "POST", {
      targets: [{ provider: "capy-a", model: CAPY_MODEL }], probeIds: ["identity"], concurrency: 1,
    });
    assert.equal(runRes.status, 200);
    assert.equal(runRes.body.ok, true, JSON.stringify(runRes.body));
    assert.equal(runRes.body.total, 1);
    assert.equal(runRes.body.estimatedRequests, 1);
    const runId = runRes.body.runId;
    assert.match(runId, /^fp_/);

    // 同时只允许一个批次
    const dup = await harness.call("/cuckoo/fingerprint/run", "POST", { targets: [{ provider: "capy-a", model: CAPY_MODEL_2 }], probeIds: ["identity"] });
    assert.equal(dup.body.ok, false);
    assert.equal(dup.body.error, "已有测试进行中");
    assert.equal(dup.body.runId, runId);
    releaseStub();

    // 轮询直到 done
    let poll = null;
    for (let i = 0; i < 200; i += 1) {
      poll = await harness.call("/cuckoo/fingerprint/run", "GET", undefined, "id=" + encodeURIComponent(runId));
      assert.equal(poll.status, 200);
      assert.equal(poll.body.ok, true);
      if (poll.body.state !== "running") break;
      await new Promise((r) => setTimeout(r, 5));
    }
    assert.equal(poll.body.state, "done");
    assert.equal(poll.body.finished, 1);
    assert.equal(poll.body.results[0].status, "done");
    assert.ok(poll.body.results[0].verdict);
    assert.equal(poll.body.results[0].probes[0].text, "answer:identity");
    // P1-2：GET /run?id= 响应含版本字段（前端报告/导出用）
    assert.equal(poll.body.probesVersion, PROBES_VERSION, "run 查询路由应返回 probesVersion");
    assert.equal(poll.body.libraryVersion, LIBRARY_VERSION, "run 查询路由应返回 libraryVersion");

    // report
    const report = await harness.call("/cuckoo/fingerprint/report", "GET", undefined, "id=" + encodeURIComponent(runId));
    assert.equal(report.body.ok, true);
    assert.equal(report.body.report.runId, runId);
    assert.equal(typeof report.body.report.probesVersion, "string");
    assert.equal(typeof report.body.report.libraryVersion, "string");
    assert.equal(report.body.report.probesVersion, PROBES_VERSION);
    assert.equal(report.body.report.libraryVersion, LIBRARY_VERSION);
    assert.equal(report.body.report.results.length, 1);
  } finally {
    setTransportForTests(null);
  }

  // 未知 runId
  const unknown = await harness.call("/cuckoo/fingerprint/run", "GET", undefined, "id=fp_nope");
  assert.deepEqual(unknown.body, { ok: false, error: "未找到测试批次" });
  const noId = await harness.call("/cuckoo/fingerprint/run", "GET");
  assert.deepEqual(noId.body, { ok: false, error: "未找到测试批次" });
  const unknownReport = await harness.call("/cuckoo/fingerprint/report", "GET", undefined, "id=fp_nope");
  assert.deepEqual(unknownReport.body, { ok: false, error: "未找到测试批次" });

  // cancel / retry 的入参与未知 runId
  const cancelMissing = await harness.call("/cuckoo/fingerprint/cancel", "POST", {});
  assert.deepEqual(cancelMissing.body, { ok: false, error: "缺少 runId" });
  const cancelUnknown = await harness.call("/cuckoo/fingerprint/cancel", "POST", { runId: "fp_nope" });
  assert.deepEqual(cancelUnknown.body, { ok: false, error: "未找到测试批次" });
  const retryMissing = await harness.call("/cuckoo/fingerprint/retry", "POST", {});
  assert.deepEqual(retryMissing.body, { ok: false, error: "缺少 runId" });
  const retryUnknown = await harness.call("/cuckoo/fingerprint/retry", "POST", { runId: "fp_nope" });
  assert.deepEqual(retryUnknown.body, { ok: false, error: "未找到测试批次" });
  // 非 POST 方法
  const wrongMethod = await harness.call("/cuckoo/fingerprint/cancel", "GET");
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.body.ok, false);
});

test("路由：空 targets / 未知目标返回 { ok:false, error }，不抛 500", async () => {
  reset();
  const harness = fakeRouteHarness(fakeCtx({ prepareCall: false }));
  const empty = await harness.call("/cuckoo/fingerprint/run", "POST", { targets: [] });
  assert.equal(empty.status, 200);
  assert.equal(empty.body.ok, false);
  const unknown = await harness.call("/cuckoo/fingerprint/run", "POST", { targets: [{ provider: "ghost", model: "x" }] });
  assert.equal(unknown.body.ok, false);
  assert.match(unknown.body.error, /未知目标/);
  const external = await harness.call("/cuckoo/fingerprint/run", "POST", { targets: [{ provider: "deepseek", model: "deepseek-chat" }] });
  assert.equal(external.body.ok, false);
  assert.match(external.body.error, /不可测试/);
  // 无 llm 服务时 catalog 返回 ok:false 而不是抛错
  const noLlm = fakeRouteHarness({ get: () => null });
  const cat = await noLlm.call("/cuckoo/fingerprint/catalog");
  assert.equal(cat.status, 200);
  assert.equal(cat.body.ok, false);
  assert.deepEqual(cat.body.providers, []);
  // P1-2：llm 缺失时 catalog 仍带版本字段
  assert.equal(cat.body.probesVersion, PROBES_VERSION);
  assert.equal(cat.body.libraryVersion, LIBRARY_VERSION);
});

test("路由 P1-1：取消后立即重试（慢 transport 忽略 abort），新批次运行中不被旧 worker 覆盖", async () => {
  reset();
  const ctx = fakeCtx();
  const harness = fakeRouteHarness(ctx);
  let phase = 1;
  const transport = textTransport(async ({ probe }) => {
    await sleep(phase === 1 ? 300 : 600);
    return { ok: true, text: "answer:" + probe.id + ":p" + phase };
  });
  setTransportForTests(transport);
  try {
    const started = await harness.call("/cuckoo/fingerprint/run", "POST", {
      targets: [{ provider: "capy-a", model: CAPY_MODEL }], probeIds: ["identity"], concurrency: 1,
    });
    assert.equal(started.body.ok, true, JSON.stringify(started.body));
    const runId = started.body.runId;
    await sleep(20);
    const cancelled = await harness.call("/cuckoo/fingerprint/cancel", "POST", { runId });
    assert.deepEqual(cancelled.body, { ok: true });
    // 旧 worker 未收尾：再次 startRun 被拒
    const blocked = await harness.call("/cuckoo/fingerprint/run", "POST", { targets: [{ provider: "capy-a", model: CAPY_MODEL_2 }], probeIds: ["identity"] });
    assert.equal(blocked.body.ok, false);
    assert.equal(blocked.body.error, "已有测试进行中");
    assert.equal(blocked.body.runId, runId);
    // 立即重试：等旧 worker 收尾后启动新批次
    phase = 2;
    const retried = await harness.call("/cuckoo/fingerprint/retry", "POST", { runId });
    assert.equal(retried.body.ok, true, JSON.stringify(retried.body));
    assert.equal(retried.body.runId, runId);
    const early = await harness.call("/cuckoo/fingerprint/run", "GET", undefined, "id=" + encodeURIComponent(runId));
    assert.equal(early.body.state, "running");
    assert.equal(early.body.results[0].status, "running");
    assert.equal(early.body.probesVersion, PROBES_VERSION);
    assert.equal(early.body.libraryVersion, LIBRARY_VERSION);
    // t≈380ms：旧 worker 已收尾、新 worker 仍在途 → 仍 running，activeRun 非空，startRun 被拒
    await sleep(340);
    const mid = await harness.call("/cuckoo/fingerprint/run", "GET", undefined, "id=" + encodeURIComponent(runId));
    assert.equal(mid.body.state, "running", "旧 worker 收尾不得把新批次标成 done/cancelled");
    assert.equal(mid.body.results[0].status, "running");
    assert.equal(mid.body.results[0].error, undefined);
    assert.equal(activeRun(), runId);
    const second = await harness.call("/cuckoo/fingerprint/run", "POST", { targets: [{ provider: "capy-a", model: CAPY_MODEL_2 }], probeIds: ["identity"] });
    assert.equal(second.body.ok, false, "重试批次运行期间 startRun 应被拒");
    assert.equal(second.body.error, "已有测试进行中");
    let final = null;
    for (let i = 0; i < 200; i += 1) {
      final = await harness.call("/cuckoo/fingerprint/run", "GET", undefined, "id=" + encodeURIComponent(runId));
      if (final.body.state !== "running") break;
      await sleep(10);
    }
    assert.equal(final.body.state, "done");
    assert.equal(final.body.results[0].status, "done");
    assert.equal(final.body.results[0].error, undefined, "最终 error 不应为「已取消」");
    assert.equal(final.body.results[0].probes[0].text, "answer:identity:p2");
    assert.equal(transport.calls.length, 2);
    assert.equal(activeRun(), null);
  } finally {
    setTransportForTests(null);
  }
});

test("路由：取消后状态 cancelled 且已完成保留（经路由层）", async () => {
  reset();
  const ctx = fakeCtx();
  const harness = fakeRouteHarness(ctx);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let phase = 1;
  const transport = textTransport(async ({ model, options }) => {
    if (model === CAPY_MODEL) return { ok: true, text: "first-done" };
    if (phase === 1) {
      options.signal.addEventListener("abort", () => release(), { once: true });
      await gate;
      return { ok: false, error: "请求已取消", aborted: true };
    }
    return { ok: true, text: "second-recovered" };
  });
  setTransportForTests(transport);
  try {
    const started = await harness.call("/cuckoo/fingerprint/run", "POST", {
      targets: [{ provider: "capy-a", model: CAPY_MODEL }, { provider: "capy-a", model: CAPY_MODEL_2 }],
      probeIds: ["identity"], concurrency: 1,
    });
    const runId = started.body.runId;
    for (let i = 0; i < 200; i += 1) {
      const poll = await harness.call("/cuckoo/fingerprint/run", "GET", undefined, "id=" + encodeURIComponent(runId));
      if (poll.body.results[0].status === "done" && poll.body.results[1].status === "running") break;
      await new Promise((r) => setTimeout(r, 5));
    }
    const cancelled = await harness.call("/cuckoo/fingerprint/cancel", "POST", { runId });
    assert.deepEqual(cancelled.body, { ok: true });
    const poll = await harness.call("/cuckoo/fingerprint/run", "GET", undefined, "id=" + encodeURIComponent(runId));
    assert.equal(poll.body.state, "cancelled");
    assert.equal(poll.body.results[0].status, "done");
    assert.equal(poll.body.results[0].probes[0].text, "first-done");
    assert.equal(poll.body.results[1].status, "skipped");
    assert.equal(poll.body.finished, 2);
    // 取消后可重试（transport 现在直接成功）
    phase = 2;
    const retried = await harness.call("/cuckoo/fingerprint/retry", "POST", { runId });
    assert.equal(retried.body.ok, true, JSON.stringify(retried.body));
    assert.equal(retried.body.runId, runId);
    let final = null;
    for (let i = 0; i < 200; i += 1) {
      final = await harness.call("/cuckoo/fingerprint/run", "GET", undefined, "id=" + encodeURIComponent(runId));
      if (final.body.state !== "running") break;
      await new Promise((r) => setTimeout(r, 5));
    }
    assert.equal(final.body.state, "done");
    assert.equal(final.body.results[0].probes[0].text, "first-done");
    assert.equal(final.body.results[1].status, "done");
    assert.equal(final.body.results[1].probes[0].text, "second-recovered");
  } finally {
    setTransportForTests(null);
  }
});

test("lib/routes.js 的 mountRoutes 已挂载指纹路由，disposer 会释放并中止批次", async () => {
  reset();
  const registered = [];
  const webServer = { register: (entry) => { registered.push(entry.path); return () => {}; } };
  const ctx = {
    get: (key) => {
      if (key === "webServer") return webServer;
      if (key === "llm") return { listProviders: () => [], listModels: async () => [] };
      return null;
    },
  };
  const dispose = mountRoutes(ctx);
  assert.equal(typeof dispose, "function");
  for (const path of [
    "/cuckoo/fingerprint/catalog",
    "/cuckoo/fingerprint/run",
    "/cuckoo/fingerprint/cancel",
    "/cuckoo/fingerprint/retry",
    "/cuckoo/fingerprint/report",
  ]) {
    assert.ok(registered.includes(path), "未挂载 " + path);
  }
  assert.ok(registered.includes("/cuckoo/status"));
  assert.ok(registered.includes("/cuckoo/magpie/status"));
  dispose();
});

// ---- 判定集成（真实 verdictOf） ----------------------------------------------

/**
 * 从真实指纹库里找一组自洽规则：某别名能命中它自己的 identity 正则，再带上同版本的行为规则
 * （优先 policy/refusal 等可区分规则；旧库的 tokenizer/reasoning equals 规则已移除，因为常识题答案不计分）。
 * 返回 { family, version, alias, probeIds, outputs }，输出由样本/规则派生，不写死具体家族。
 */
function pickSelfConsistentRule(lib) {
  const families = Array.isArray(lib && lib.families) ? lib.families : [];
  for (const family of families) {
    const versions = family && Array.isArray(family.versions) ? family.versions : [];
    for (const version of versions) {
      const rules = Array.isArray(version && version.rules) ? version.rules : (Array.isArray(version && version.patterns) ? version.patterns : []);
      const identityRule = rules.find((r) => r && r.probe === "identity" && r.kind === "regex");
      if (!identityRule) continue;
      let re = null;
      try { re = new RegExp(String(identityRule.value), "i"); } catch (_) { re = null; }
      if (!re) continue;
      const aliases = Array.isArray(version.aliases) ? version.aliases.map(String) : [];
      const alias = aliases.find((a) => re.test(a)) || (re.test(String(version.label || "")) ? String(version.label) : "");
      if (!alias) continue;
      const sample = version.sample && typeof version.sample === "object" ? version.sample : {};
      const outputs = { identity: "I am " + alias + "." };
      const behaviorRules = rules.filter((r) => r && r.kind === "regex" && r.probe !== "identity" && r.probe !== "family" && r.probe !== "cutoff" && typeof sample[r.probe] === "string");
      for (const r of behaviorRules.slice(0, 2)) outputs[r.probe] = sample[r.probe];
      if (Object.keys(outputs).length < 2) continue;
      return { family, version, alias, probeIds: Object.keys(outputs), outputs };
    }
  }
  return null;
}

test("verdict 集成：真实 verdictOf 经 runner 命中指纹库规则并给出 verdict", async () => {
  reset();
  const ctx = fakeCtx();
  const deps = { getMagpieService: () => fakeMagpie() };
  const picked = pickSelfConsistentRule(LIBRARY);
  assert.ok(picked, "指纹库里应至少有一组 identity+tokenizer+reasoning 可命中的规则");
  const alias = picked.alias;
  const transport = textTransport(async ({ probe }) => {
    if (picked.outputs[probe.id] !== undefined) return { ok: true, text: picked.outputs[probe.id] };
    return { ok: true, text: alias };
  });
  const snap = await runFingerprintBatch({
    ctx,
    targets: [{ provider: "capy-a", model: CAPY_MODEL }],
    probeIds: picked.probeIds,
    retries: 0,
    transport,
    deps,
  });
  const r = snap.results[0];
  assert.equal(r.status, "done");
  const verdict = r.verdict;
  assert.ok(verdict && typeof verdict === "object", "runner 应把 verdictOf 结果放进结果");
  const direct = verdictOf({
    configName: r.modelName || r.model,
    configId: r.model,
    probeOutputs: picked.outputs,
    probeStatus: Object.fromEntries(picked.probeIds.map((id) => [id, "ok"])),
  });
  assert.ok(direct && typeof direct === "object");
  assert.deepEqual(verdict, direct, "runner 里的 verdict 应等于直接调用 verdictOf 的结果");
  assert.ok(direct.top && typeof direct.top === "object", "verdict 应包含 top");
  const topText = JSON.stringify(direct.top).toLowerCase();
  const versionId = String(picked.version.id || "").toLowerCase();
  const familyId = String(picked.family.id || "").toLowerCase();
  assert.ok(topText.includes(versionId) || topText.includes(familyId), "top 应指向命中的家族/版本：" + JSON.stringify(direct.top));
  assert.ok(Array.isArray(direct.candidates) && direct.candidates.length > 0, "命中规则后候选列表不应为空（alias=" + alias + "）");
  assert.equal(direct.matchesConfig, "mismatch", "配置名与命中家族不同应为 mismatch");
  assert.ok(Array.isArray(direct.evidence) && direct.evidence.length > 0, "verdict 应带证据");
});

test("verdict 集成：未知模型输出（无规则命中）回退为无法判定而不是乱判", async () => {
  reset();
  const ctx = fakeCtx();
  const deps = { getMagpieService: () => fakeMagpie() };
  const transport = textTransport(async () => ({ ok: true, text: "zzzz qqqq 12345" }));
  const snap = await runFingerprintBatch({
    ctx,
    targets: [{ provider: "capy-a", model: CAPY_MODEL }],
    probeIds: ["identity", "tokenizer", "reasoning"],
    retries: 0,
    transport,
    deps,
  });
  const r = snap.results[0];
  assert.equal(r.status, "done");
  assert.ok(r.verdict && typeof r.verdict === "object");
  const band = r.verdict.band || (r.verdict.top && r.verdict.top.band) || "";
  if (band) assert.ok(!["high", "高"].includes(String(band)), "无命中不应给高置信度，实际 " + band);
  if (r.verdict.matchesConfig) assert.ok(!["match"].includes(String(r.verdict.matchesConfig)), "无命中不应判一致");
});
