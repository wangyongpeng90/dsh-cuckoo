// 账号休息（429/402/5xx）时手动「测试是否解除限制」回归测试（261229-22g7lg）。
// 不启动加载器子进程、不访问网络：临时 DSH_CUCKOO_DATA + 假 host.fetchStream。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cuckoo-rest-probe-"));
process.env.DSH_CUCKOO_DATA = dataDir;
const { MagpieService } = await import("../lib/magpie/service.js");
const { mountMagpieRoutes } = await import("../lib/magpie/routes.js");
const { restsPath, writeRests } = await import("../lib/magpie/store.js");
const { REST_MS } = await import("../lib/magpie/rests.js");
const { REST_MS: GENERATE_REST_MS } = await import("../lib/magpie/generate.js");

after(() => { fs.rmSync(dataDir, { recursive: true, force: true }); });

const PROVIDERS = [{
  id: "alpha", npm: "@ai-sdk/openai-compatible", api: "https://example.invalid/v1",
  configModels: { "alpha-config": { name: "Alpha Config" } },
  accounts: [
    { key: "alpha", label: "a@example.test", models: [{ id: "alpha-fast" }] },
    { key: "alpha#b", label: "b@example.test", models: [{ id: "alpha-fast" }] },
  ],
  allModels: [{ id: "alpha-fast", name: "Alpha Fast", contextWindow: 128000 }],
}];

function makeService(options = {}) {
  const svc = new MagpieService({});
  const providers = options.providers || PROVIDERS;
  svc.snapshot = { providers: Object.fromEntries(providers.map((p) => [p.id, p])), routes: options.routes || {} };
  svc.providers = options.rawProviders || providers;
  svc.modelCache = options.modelCache || { "alpha#b": { models: [{ id: "alpha-fast", name: "Alpha Fast", apiId: "alpha-fast-api", npm: "@ai-sdk/openai-compatible", url: "https://example.invalid/v1" }] } };
  const calls = [];
  svc.host = {
    fetchStream(params, signal) { calls.push({ params, signal }); const gen = options.stream(params, signal); return typeof gen === "function" ? gen() : gen; },
  };
  return { svc, calls };
}

function okStream() {
  return async function* () {
    yield { type: "head", status: 200, headers: {} };
    yield { type: "chunk", data: Buffer.from("data: {\"choices\":[{\"delta\":{\"content\":\"pong\"}}]}\n\n", "utf8") };
  };
}

function errorStream(status, body) {
  return async function* () {
    yield { type: "head", status, headers: {} };
    yield { type: "chunk", data: Buffer.from(JSON.stringify(body || { error: { message: "upstream error " + status } }), "utf8") };
  };
}

function seedRest(rest) {
  writeRests(rest);
  return JSON.parse(fs.readFileSync(restsPath(), "utf8"));
}

function readSavedRests() {
  return JSON.parse(fs.readFileSync(restsPath(), "utf8"));
}

function routeHarness(service) {
  const routes = new Map();
  mountMagpieRoutes(
    (route, fn) => routes.set(route, fn),
    async (req) => { let raw = ""; for await (const c of req) raw += c; return raw ? JSON.parse(raw) : {}; },
    (res, status, body) => { res.result = { status, body }; },
    () => service,
  );
  return async (method, route, body) => {
    const req = Readable.from(body !== undefined ? [Buffer.from(JSON.stringify(body))] : []);
    req.method = method; req.url = route;
    const res = {};
    await routes.get(route)(req, res);
    return res.result;
  };
}

const restUntil = () => Date.now() + 20 * 60 * 1000;
const restError429 = "上游 HTTP 429：{\"error\":{\"message\":\"usage exceeds frequency limit\"}}";

test("2xx 探测成功：解除该账号休息并写回 rests.json，其他账号与其他 provider 的休息不受影响", async () => {
  const until = restUntil();
  const seeded = seedRest({ alpha: { "alpha#b": { until, status: 429, error: restError429, at: 1 } }, beta: { beta: { until, status: 429, error: "x", at: 2 } } });
  const { svc, calls } = makeService({ stream: okStream });
  svc.rest = seeded;
  try {
    const out = await svc.probeRest("alpha", "alpha#b");
    assert.equal(out.ok, true);
    assert.equal(out.cleared, true);
    assert.equal(out.status, 200);
    assert.ok(out.message && out.message.includes("解除"), "成功文案说明已解除");
    assert.equal(calls.length, 1, "只发一次极小探测请求");
    assert.equal(calls[0].params.provider, "alpha");
    assert.equal(calls[0].params.account, "alpha#b");
    assert.equal(calls[0].params.model, "alpha-fast-api", "优先用 modelCache 里该账号的模型 apiId");
    const sent = JSON.parse(Buffer.from(calls[0].params.body, "base64").toString("utf8"));
    assert.equal(sent.max_tokens, 16, "探测请求 maxTokens 16");
    assert.equal(sent.model, "alpha-fast-api");
    assert.equal(sent.messages[0].content, "ping");
    assert.ok(calls[0].signal instanceof AbortSignal, "带超时 AbortSignal");
    // 内存与落盘都删掉了该账号，其余休息保留
    assert.equal(svc.rest.alpha && svc.rest.alpha["alpha#b"], undefined);
    assert.deepEqual(readSavedRests(), { beta: { beta: { until, status: 429, error: "x", at: 2 } } }, "该 provider 没有剩余休息时整组清掉，其他 provider 保留");
    assert.equal(svc.status().rests.alpha, undefined, "status().rests 不再包含该账号");
    assert.ok(svc.status().rests.beta && svc.status().rests.beta.beta, "其他 provider 休息保留");
    // 新实例（模拟热重载/重启）从 rests.json 读回：不再休息
    const { svc: svc2 } = makeService({ stream: okStream });
    assert.equal(svc2.rest.alpha && svc2.rest.alpha["alpha#b"], undefined);
    assert.ok(svc2.rest.beta && svc2.rest.beta.beta);
    svc2.dispose();
  } finally { svc.dispose(); }
});

test("429 仍限流：保持休息、按固定 30 分钟刷新 until 与 error，返回未解除", async () => {
  const oldUntil = Date.now() + 5 * 60 * 1000;
  const seeded = seedRest({ alpha: { "alpha#b": { until: oldUntil, status: 429, error: restError429, at: 1 } } });
  const { svc } = makeService({ stream: () => errorStream(429, { error: { message: "usage exceeds frequency limit" } }) });
  svc.rest = seeded;
  try {
    const before = Date.now();
    const out = await svc.probeRest("alpha", "alpha#b");
    const after = Date.now();
    assert.equal(out.ok, false);
    assert.equal(out.cleared, false);
    assert.equal(out.limited, true);
    assert.equal(out.status, 429);
    assert.ok(String(out.error).includes("HTTP 429"));
    assert.ok(String(out.message).includes("仍被限流"));
    const kept = svc.rest.alpha["alpha#b"];
    assert.ok(kept, "429 不清除休息");
    assert.ok(kept.until >= before + REST_MS - 50 && kept.until <= after + REST_MS + 50, "until 刷新为 now + 30 分钟");
    assert.equal(kept.status, 429);
    assert.ok(String(kept.error).includes("HTTP 429") && String(kept.error).includes("frequency limit"), "error 更新为本次响应");
    assert.ok(kept.until > oldUntil);
    const saved = readSavedRests();
    assert.ok(saved.alpha["alpha#b"].until >= before + REST_MS - 50, "刷新后的休息写回 rests.json");
    assert.equal(svc.status().rests.alpha["alpha#b"].status, 429);
    assert.equal(GENERATE_REST_MS, REST_MS, "与 generate.js 的固定休息时长同源");
  } finally { svc.dispose(); }
});

test("5xx / 402 / 其它 4xx / 网络错误：保持休息不变，不清除也不改 until", async () => {
  const cases = [
    { name: "500", stream: () => errorStream(500, { error: { message: "internal" } }), status: 500 },
    { name: "402", stream: () => errorStream(402, { error: { message: "insufficient balance" } }), status: 402 },
    { name: "400", stream: () => errorStream(400, { error: { message: "bad request" } }), status: 400 },
    { name: "网络错误", stream: () => (async function* () { throw new Error("fetch 失败：ECONNRESET"); })(), status: 0 },
  ];
  for (const c of cases) {
    const until = restUntil();
    const seeded = seedRest({ alpha: { "alpha#b": { until, status: 429, error: restError429, at: 1 } } });
    const { svc } = makeService({ stream: c.stream });
    svc.rest = seeded;
    try {
      const out = await svc.probeRest("alpha", "alpha#b");
      assert.equal(out.ok, false, c.name + "：返回失败");
      assert.equal(out.cleared, false, c.name + "：不清除休息");
      const kept = svc.rest.alpha["alpha#b"];
      assert.ok(kept, c.name + "：休息保留");
      assert.equal(kept.until, until, c.name + "：until 不变");
      assert.equal(kept.status, 429, c.name + "：status 不变");
      assert.equal(kept.error, restError429, c.name + "：error 不变");
      assert.deepEqual(readSavedRests().alpha["alpha#b"], { until, status: 429, error: restError429, at: 1 }, c.name + "：落盘不变");
      assert.ok(out.error, c.name + "：返回错误信息供提示");
      if (c.status) assert.equal(out.status, c.status);
    } finally { svc.dispose(); }
  }
});

test("账号当前不在休息：允许探测并直接返回当前状态，不凭空写 rests.json", async () => {
  const seeded = seedRest({});
  const { svc, calls } = makeService({ stream: okStream });
  svc.rest = seeded;
  try {
    const out = await svc.probeRest("alpha", "alpha#b");
    assert.equal(out.ok, true);
    assert.equal(out.cleared, false, "本来就不在休息，无需解除");
    assert.equal(calls.length, 1);
    assert.deepEqual(readSavedRests(), {}, "不写 rests.json");
    // 未休息但探测仍 429：保持未休息（不因一次探测给原本可用的账号加休息）
    const { svc: svc2 } = makeService({ stream: () => errorStream(429, { error: { message: "usage exceeds frequency limit" } }) });
    svc2.rest = seeded;
    try {
      const limited = await svc2.probeRest("alpha", "alpha#b");
      assert.equal(limited.ok, false);
      assert.equal(limited.cleared, false);
      assert.equal(svc2.rest.alpha && svc2.rest.alpha["alpha#b"], undefined, "探测不替真实请求新增休息");
      assert.deepEqual(readSavedRests(), {});
    } finally { svc2.dispose(); }
  } finally { svc.dispose(); }
});

test("边界：provider/账号不存在、没有可用模型时不发请求、不改休息", async () => {
  const until = restUntil();
  const seeded = seedRest({ alpha: { "alpha#b": { until, status: 429, error: restError429, at: 1 } } });
  const { svc, calls } = makeService({ stream: okStream });
  svc.rest = seeded;
  try {
    const noProvider = await svc.probeRest("ghost", "alpha#b");
    assert.equal(noProvider.ok, false);
    assert.equal(noProvider.cleared, false);
    assert.ok(noProvider.error.includes("provider"));
    const noAccount = await svc.probeRest("alpha", "alpha#nope");
    assert.equal(noAccount.ok, false);
    assert.equal(noAccount.cleared, false);
    assert.ok(noAccount.error.includes("账号"));
    assert.equal(calls.length, 0, "不存在时不发探测请求");
    assert.deepEqual(readSavedRests().alpha["alpha#b"], { until, status: 429, error: restError429, at: 1 });
    // 没有可用模型的 provider：账号存在但模型目录为空
    const emptyProvider = [{ id: "alpha", npm: "@ai-sdk/openai-compatible", api: "", accounts: [{ key: "alpha", label: "a@example.test" }, { key: "alpha#b", label: "b@example.test" }], allModels: [] }];
    const { svc: svc2, calls: calls2 } = makeService({ providers: emptyProvider, rawProviders: [{ id: "alpha", npm: "@ai-sdk/openai-compatible", api: "" }], modelCache: {}, stream: okStream });
    svc2.rest = seeded;
    try {
      const none = await svc2.probeRest("alpha", "alpha#b");
      assert.equal(none.ok, false);
      assert.equal(none.cleared, false);
      assert.equal(none.error, "这个账号没有可用模型，无法测试");
      assert.equal(calls2.length, 0, "无模型不发请求");
      assert.deepEqual(readSavedRests().alpha["alpha#b"], { until, status: 429, error: restError429, at: 1 }, "无模型时休息保持");
    } finally { svc2.dispose(); }
  } finally { svc.dispose(); }
});

test("探测期间休息被其他请求解除或改写：以最新状态为准，不覆盖", async () => {
  // A) 探测前在休息；探测请求在途时被其他请求解除（rests.json 里已没有该账号）→ 2xx 后不报错、不写回
  const until = restUntil();
  const seeded = seedRest({ alpha: { "alpha#b": { until, status: 429, error: restError429, at: 1 } } });
  let svcRef = null;
  const { svc } = makeService({
    stream: () => { svcRef.clearRotatingAccountRest("alpha", "alpha#b"); return okStream()(); },
  });
  svcRef = svc;
  svc.rest = seeded;
  try {
    const out = await svc.probeRest("alpha", "alpha#b");
    assert.equal(out.ok, true);
    assert.equal(out.cleared, true, "最新状态已是解除，返回已解除");
    assert.equal(svc.rest.alpha && svc.rest.alpha["alpha#b"], undefined);
    assert.deepEqual(readSavedRests(), {}, "不把旧休息写回");
  } finally { svc.dispose(); }

  // B) 探测前在休息；探测在途时被真实请求改写成了新的休息条目 → 2xx 不解除新休息（以最新状态为准）
  const seededB = seedRest({ alpha: { "alpha#b": { until, status: 429, error: restError429, at: 1 } } });
  const newUntil = Date.now() + 29 * 60 * 1000;
  let svcB = null;
  const { svc: svcB2 } = makeService({
    stream: () => { svcB.restRotatingAccount({ providerId: "alpha" }, "alpha#b", newUntil, { status: 429, error: "新的 429" }); return okStream()(); },
  });
  svcB = svcB2;
  svcB.rest = seededB;
  try {
    const out = await svcB.probeRest("alpha", "alpha#b");
    assert.equal(out.ok, true);
    assert.equal(out.cleared, false, "新休息不被覆盖");
    assert.equal(svcB.rest.alpha["alpha#b"].until, newUntil);
    assert.equal(svcB.rest.alpha["alpha#b"].error, "新的 429");
    assert.equal(readSavedRests().alpha["alpha#b"].until, newUntil);
  } finally { svcB.dispose(); }

  // C) 探测在途时休息被改写成新条目，探测返回 429 → 不覆盖新条目的 until/error
  const seededC = seedRest({ alpha: { "alpha#b": { until, status: 429, error: restError429, at: 1 } } });
  let svcC = null;
  const { svc: svcC2 } = makeService({
    stream: () => { svcC.restRotatingAccount({ providerId: "alpha" }, "alpha#b", newUntil, { status: 429, error: "新的 429" }); return errorStream(429, { error: { message: "still limited" } })(); },
  });
  svcC = svcC2;
  svcC.rest = seededC;
  try {
    const out = await svcC.probeRest("alpha", "alpha#b");
    assert.equal(out.ok, false);
    assert.equal(out.cleared, false);
    assert.equal(out.limited, true);
    assert.equal(svcC.rest.alpha["alpha#b"].until, newUntil, "不覆盖其他请求刚写入的 until");
    assert.equal(svcC.rest.alpha["alpha#b"].error, "新的 429", "不覆盖其他请求刚写入的 error");
    assert.equal(readSavedRests().alpha["alpha#b"].until, newUntil);
  } finally { svcC.dispose(); }
});

test("模型选择顺序：modelCache → 路由完整模型 → configModels → allModels，并补全 npm/apiId/url", async () => {
  // 1) 无 modelCache 时用路由里的完整模型（优先账号自己的路由）
  const routes = { "cuckoo-magpie-alpha": { routeId: "cuckoo-magpie-alpha", providerId: "alpha", account: "alpha", accounts: ["alpha", "alpha#b"], models: [{ id: "alpha-fast", name: "Alpha Fast", apiId: "route-api", npm: "@ai-sdk/openai-compatible", url: "https://example.invalid/v1" }] } };
  const { svc, calls } = makeService({ routes, modelCache: {}, stream: okStream });
  try {
    const out = await svc.probeRest("alpha", "alpha#b");
    assert.equal(out.ok, true);
    assert.equal(calls[0].params.model, "route-api");
  } finally { svc.dispose(); }

  // 2) 没有 modelCache 也没有路由模型、账号也没声明模型时退回 configModels 第一个（用 provider 的 npm/api 补齐）
  const configOnly = [{ id: "alpha", npm: "@ai-sdk/openai-compatible", api: "https://example.invalid/v1", configModels: { "alpha-config": { name: "Alpha Config" } }, accounts: [{ key: "alpha", label: "a@example.test" }, { key: "alpha#b", label: "b@example.test" }], allModels: [{ id: "alpha-all", name: "Alpha All" }] }];
  const { svc: svc2, calls: calls2 } = makeService({ providers: configOnly, rawProviders: configOnly, modelCache: {}, stream: okStream });
  try {
    const out = await svc2.probeRest("alpha", "alpha#b");
    assert.equal(out.ok, true);
    assert.equal(calls2.length, 1);
    assert.equal(calls2[0].params.model, "alpha-config");
    assert.equal(calls2[0].params.npm, "@ai-sdk/openai-compatible");
    assert.equal(calls2[0].params.modelUrl, "https://example.invalid/v1");
  } finally { svc2.dispose(); }

  // 3) 只有 snapshot 的 allModels（精简条目）时也能探测
  const allOnly = [{ id: "alpha", npm: "@ai-sdk/openai-compatible", api: "https://example.invalid/v1", accounts: [{ key: "alpha", label: "a@example.test" }, { key: "alpha#b", label: "b@example.test" }], allModels: [{ id: "alpha-all", name: "Alpha All" }] }];
  const { svc: svc3, calls: calls3 } = makeService({ providers: allOnly, rawProviders: [], modelCache: {}, stream: okStream });
  try {
    const out = await svc3.probeRest("alpha", "alpha#b");
    assert.equal(out.ok, true);
    assert.equal(calls3[0].params.model, "alpha-all");
    assert.equal(calls3[0].params.npm, "@ai-sdk/openai-compatible");
  } finally { svc3.dispose(); }
});

test("路由 POST /cuckoo/magpie/account/probe-rest：透传 provider/account，只接受 POST", async () => {
  const seen = [];
  const service = {
    async probeRest(provider, account) { seen.push({ provider, account }); return { ok: true, cleared: true, status: 200, message: "限制已解除，账号恢复可用" }; },
  };
  const call = routeHarness(service);
  assert.equal((await call("GET", "/cuckoo/magpie/account/probe-rest")).status, 405, "GET 不接受");
  const res = await call("POST", "/cuckoo/magpie/account/probe-rest", { provider: "alpha", account: "alpha#b" });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.cleared, true);
  assert.equal(res.body.status, 200);
  await call("POST", "/cuckoo/magpie/account/probe-rest", {});
  assert.deepEqual(seen, [{ provider: "alpha", account: "alpha#b" }, { provider: "", account: "" }], "缺字段按空串透传");
});

console.log("magpie rest probe tests passed");
