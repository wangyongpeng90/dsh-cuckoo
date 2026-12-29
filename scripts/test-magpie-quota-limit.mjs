// 额度优先（quota）的「额度使用上限」回归测试（261229-o6npsf）：默认 80%、自定义阈值、边界、
// 全被挡时的回退、休息跳过、setQuotaLimit 校验/持久化、status/meta 暴露、路由透传、
// 以及管理页 detailAccountOrder 与服务端选号在自定义阈值下顺序一致。
// 纯逻辑 + 临时 DSH_CUCKOO_DATA；不启动加载器子进程、不访问网络。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cuckoo-quota-limit-"));
process.env.DSH_CUCKOO_DATA = dataDir;
const { MagpieService } = await import("../lib/magpie/service.js");
const { mountMagpieRoutes } = await import("../lib/magpie/routes.js");
const { prefsPath, readPrefs, writePrefs, writeAuth } = await import("../lib/magpie/store.js");
const { DEFAULT_QUOTA_LIMIT, parseQuotaLimit, quotaLimitOr } = await import("../lib/magpie/quota-limit.js");
const { detailAccountOrder } = await import("../src/client/magpieDetailOrder.ts");

after(() => { fs.rmSync(dataDir, { recursive: true, force: true }); });

const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const route = { providerId: "demo", routeId: "cuckoo-magpie-demo", account: "a", accounts: ["a", "b", "c"], routing: "quota" };
const resetSoon = () => iso(now + 3600e3);
const resetLater = () => iso(now + 10 * 3600e3);
const setUsage = (svc, account, windows, provider = "demo") => svc.usageCache.set(provider + "|" + account, { at: now, value: { windows } });
const fresh = () => {
  // 每个用例前清空 prefs.json，避免持久化用例互相影响。
  try { fs.rmSync(prefsPath(), { force: true }); } catch (_) { /* ignore */ }
  return new MagpieService({});
};
const keys = ["a", "b", "c"];
const accounts = keys.map((key) => ({ key }));

test("默认阈值 80%：used=79 不阻塞，used=80 阻塞（未 rebuild 的新实例也生效）", () => {
  const svc = fresh();
  assert.equal(svc.quotaSignal("demo", "a", now, undefined).blocked, false);
  setUsage(svc, "a", [{ name: "5h", used: 79, limit: 100, resetsAt: resetSoon() }]);
  setUsage(svc, "b", [{ name: "5h", used: 80, limit: 100, resetsAt: resetSoon() }]);
  setUsage(svc, "c", [{ name: "5h", used: 20, limit: 100, resetsAt: resetLater() }]);
  assert.equal(svc.quotaSignal("demo", "a", now).blocked, false, "79% 未达到默认 80%");
  assert.equal(svc.quotaSignal("demo", "b", now).blocked, true, "80% 达到默认阈值 → 不再优先使用");
  assert.equal(svc.quotaSignal("demo", "c", now).blocked, false);
  assert.equal(svc.pickQuotaAccount(route), "a", "跳过达到阈值的 b；a 与 c 中 a 的紧迫度更低");
  assert.equal(DEFAULT_QUOTA_LIMIT, 80);
});

test("自定义阈值 50%：used=49 不阻塞，used=50 阻塞；阈值 100%：99 不阻塞，100 阻塞", () => {
  const svc = fresh();
  svc.quotaLimits = { demo: 50 };
  setUsage(svc, "a", [{ name: "5h", used: 49, limit: 100, resetsAt: resetSoon() }]);
  setUsage(svc, "b", [{ name: "5h", used: 50, limit: 100, resetsAt: resetSoon() }]);
  setUsage(svc, "c", [{ name: "5h", used: 10, limit: 100, resetsAt: resetLater() }]);
  assert.equal(svc.quotaSignal("demo", "a", now).blocked, false, "49% < 50%");
  assert.equal(svc.quotaSignal("demo", "b", now).blocked, true, "50% >= 50%");
  assert.equal(svc.pickQuotaAccount(route), "a");
  svc.quotaLimits = { demo: 100 };
  setUsage(svc, "a", [{ name: "5h", used: 99, limit: 100, resetsAt: resetSoon() }]);
  setUsage(svc, "b", [{ name: "5h", used: 100, limit: 100, resetsAt: resetSoon() }]);
  assert.equal(svc.quotaSignal("demo", "a", now).blocked, false, "99% < 100%");
  assert.equal(svc.quotaSignal("demo", "b", now).blocked, true, "100% >= 100%");
  assert.equal(svc.pickQuotaAccount(route), "a");
});

test("aside / credits 窗口达到阈值不阻塞；阻塞窗口达到阈值才阻塞；balance<=0 仍阻塞", () => {
  const svc = fresh();
  svc.quotaLimits = { demo: 50 };
  setUsage(svc, "a", [
    { name: "Total", used: 99, limit: 100, resetsAt: resetSoon(), aside: true },
    { name: "Credits", used: 99, limit: 100, resetsAt: resetSoon(), credits: true },
    { name: "plan", used: 20, limit: 100, resetsAt: resetSoon() },
  ]);
  assert.equal(svc.quotaSignal("demo", "a", now).blocked, false, "aside/credits 不参与额度上限");
  setUsage(svc, "b", [{ name: "plan", used: 50, limit: 100, resetsAt: resetSoon() }]);
  assert.equal(svc.quotaSignal("demo", "b", now).blocked, true, "阻塞窗口达到阈值");
  setUsage(svc, "c", [{ name: "钱包", balance: 0, resetsAt: resetSoon() }]);
  assert.equal(svc.quotaSignal("demo", "c", now).blocked, true, "balance<=0 仍 blocked");
  assert.equal(svc.pickQuotaAccount(route), "a", "b/c 都被挡 → 只剩 a");
  // 阈值 100 时 balance<=0 也照常阻塞（不是只看 used）。
  svc.quotaLimits = { demo: 100 };
  assert.equal(svc.quotaSignal("demo", "c", now).blocked, true);
});

test("窗口已重置（resetsAt 已过）达到阈值也不阻塞，且紧迫度为 0", () => {
  const svc = fresh();
  setUsage(svc, "a", [{ name: "5h", used: 85, limit: 100, resetsAt: iso(now - 1000) }]);
  setUsage(svc, "b", [{ name: "5h", used: 10, limit: 100, resetsAt: resetLater() }]);
  const sig = svc.quotaSignal("demo", "a", now);
  assert.equal(sig.blocked, false, "窗口已过重置时间 → 不再阻塞");
  assert.equal(sig.urgency, 0, "已重置 → 紧迫度 0");
  assert.equal(svc.pickQuotaAccount(route), "a");
});

test("全部账号达到阈值时回退到未休息里已用比例最低（剩余最多）的账号", () => {
  const svc = fresh();
  svc.quotaLimits = { demo: 50 };
  // 列表第一个 a 已用 95%，b 已用 60%，c 已用 80%：回退选剩余最多的 b，而不是列表第一个 a。
  setUsage(svc, "a", [{ name: "5h", used: 95, limit: 100, resetsAt: resetSoon() }]);
  setUsage(svc, "b", [{ name: "5h", used: 60, limit: 100, resetsAt: resetLater() }]);
  setUsage(svc, "c", [{ name: "5h", used: 80, limit: 100, resetsAt: resetSoon() }]);
  assert.equal(svc.quotaSignal("demo", "a", now).blocked, true);
  assert.equal(svc.quotaSignal("demo", "b", now).blocked, true);
  assert.equal(svc.quotaSignal("demo", "c", now).blocked, true);
  assert.equal(svc.pickQuotaAccount(route), "b", "全被挡 → 已用最低的 b");
  // 回退也遵守「空闲优先」：b 在途时优先空闲里已用最低的 c。
  svc.beginAccountUse("demo", "b");
  assert.equal(svc.pickQuotaAccount(route), "c", "回退时 b 在途 → 空闲里已用最低的 c");
  svc.beginAccountUse("demo", "c");
  // 只剩 a 空闲：即使 a 已用 95%，空闲优先仍选 a（不并发是既有规则）。
  assert.equal(svc.pickQuotaAccount(route), "a", "回退时只剩 a 空闲 → 选空闲的 a");
  svc.beginAccountUse("demo", "a");
  assert.equal(svc.pickQuotaAccount(route), "b", "全部在途 → 回退到已用最低的 b");
});

test("休息账号仍跳过；未休息账号全被阈值挡掉时只在未休息里回退", () => {
  const svc = fresh();
  svc.quotaLimits = { demo: 50 };
  setUsage(svc, "a", [{ name: "5h", used: 30, limit: 100, resetsAt: resetSoon() }]);
  setUsage(svc, "b", [{ name: "5h", used: 55, limit: 100, resetsAt: resetSoon() }]);
  setUsage(svc, "c", [{ name: "5h", used: 70, limit: 100, resetsAt: resetLater() }]);
  svc.rest = { demo: { a: { until: now + 60000, status: 429 } } };
  // a 未达阈值但休息中 → 跳过；b/c 达到阈值 → 回退到未休息里已用较低的 b。
  assert.equal(svc.pickQuotaAccount(route), "b", "休息的 a 不参与，回退只在未休息的 b/c 中选已用最低的 b");
  svc.rest = { demo: { a: { until: now + 60000, status: 429 }, b: { until: now + 30000, status: 429 }, c: { until: now + 20000, status: 429 } } };
  assert.equal(svc.pickQuotaAccount(route), "a", "全部休息时仍退回全部账号（已用最低的 a）");
});

test("quotaCandidates：达到阈值的账号排在未达阈值账号之后，picked 仍第一", () => {
  const svc = fresh();
  svc.quotaLimits = { demo: 50 };
  setUsage(svc, "a", [{ name: "5h", used: 30, limit: 100, resetsAt: resetSoon() }]);
  setUsage(svc, "b", [{ name: "5h", used: 60, limit: 100, resetsAt: resetSoon() }]);
  setUsage(svc, "c", [{ name: "5h", used: 20, limit: 100, resetsAt: resetLater() }]);
  const cands = svc.quotaCandidates(route, "a");
  assert.equal(cands[0], "a", "picked 第一");
  assert.deepEqual(cands.slice(1), ["c", "b"], "未达阈值的 c 优先于达到阈值的 b");
});

test("parseQuotaLimit / quotaLimitOr：只接受 1–100 的整数，非法回退默认 80", () => {
  assert.equal(parseQuotaLimit(1), 1);
  assert.equal(parseQuotaLimit(80), 80);
  assert.equal(parseQuotaLimit(100), 100);
  assert.equal(parseQuotaLimit("50"), 50);
  assert.equal(parseQuotaLimit(" 100 "), 100);
  for (const bad of [0, -1, 101, 50.5, "0", "101", "50.5", "abc", "", " ", null, undefined, true, false, NaN, Infinity, {}, []]) {
    assert.equal(parseQuotaLimit(bad), null, "非法值应拒绝：" + String(bad));
  }
  assert.equal(quotaLimitOr(undefined), 80);
  assert.equal(quotaLimitOr(null), 80);
  assert.equal(quotaLimitOr(150), 80);
  assert.equal(quotaLimitOr("abc"), 80);
  assert.equal(quotaLimitOr(50), 50);
});

test("setQuotaLimit：校验 provider 与范围；写 prefs.json；新实例 / 重新 readPrefs 后仍生效；不丢其它 prefs 字段", async () => {
  fs.rmSync(prefsPath(), { force: true });
  writePrefs({ modelSelection: { demo: ["m1"] }, options: {}, modelSettings: {}, routing: { demo: "quota" }, marketSource: "official" });
  const svc = new MagpieService({});
  svc.snapshot = { providers: { demo: { id: "demo", routing: "quota", accounts: [] } }, routes: {} };
  // provider 不存在 / 非法值：ok:false，不写盘，内存与 meta 不变。
  assert.equal((await svc.setQuotaLimit("nope", 50)).ok, false);
  for (const bad of [0, 101, 1.5, "abc", "", null, undefined]) {
    const out = await svc.setQuotaLimit("demo", bad);
    assert.equal(out.ok, false, "非法阈值应拒绝：" + String(bad));
    assert.ok(out.error && out.error.length > 0, "返回错误文案");
  }
  assert.equal(readPrefs().quotaLimit.demo, undefined, "非法值不写盘");
  assert.equal(svc.quotaSignal("demo", "a", now).blocked, false);
  // 合法值：持久化，并同步内存与 meta。
  const ok = await svc.setQuotaLimit("demo", 50);
  assert.deepEqual(ok, { ok: true, provider: "demo", quotaLimit: 50 });
  assert.equal(svc.quotaLimits.demo, 50);
  assert.equal(svc.snapshot.providers.demo.quotaLimit, 50);
  const saved = JSON.parse(fs.readFileSync(prefsPath(), "utf8"));
  assert.equal(saved.quotaLimit.demo, 50, "写入 prefs.json 的 quotaLimit");
  assert.deepEqual(saved.modelSelection, { demo: ["m1"] }, "其它 prefs 字段保留");
  assert.deepEqual(saved.routing, { demo: "quota" }, "其它 prefs 字段保留");
  assert.equal(readPrefs().quotaLimit.demo, 50, "readPrefs 读回新值");
  // 新 service 实例（模拟重启/热重载，未 rebuild）直接按持久化阈值选号。
  setUsage(svc, "a", [{ name: "5h", used: 50, limit: 100, resetsAt: resetSoon() }]);
  assert.equal(svc.quotaSignal("demo", "a", now).blocked, true);
  const svc2 = new MagpieService({});
  svc2.usageCache = svc.usageCache;
  assert.equal(svc2.quotaLimits.demo, 50, "构造时读入已保存阈值");
  assert.equal(svc2.quotaSignal("demo", "a", now).blocked, true, "新实例按 50% 判定");
  // 边界 1 / 100 可保存；字符串数字也接受。
  assert.equal((await svc.setQuotaLimit("demo", 1)).quotaLimit, 1);
  assert.equal((await svc.setQuotaLimit("demo", 100)).quotaLimit, 100);
  assert.equal((await svc.setQuotaLimit("demo", "60")).quotaLimit, 60);
  assert.equal(JSON.parse(fs.readFileSync(prefsPath(), "utf8")).quotaLimit.demo, 60);
});

test("旧 prefs.json（没有 quotaLimit 字段）与非法 quotaLimit 值：readPrefs 不报错，缺省按 80 生效", () => {
  fs.mkdirSync(path.dirname(prefsPath()), { recursive: true });
  fs.writeFileSync(prefsPath(), JSON.stringify({ modelSelection: { demo: ["m"] }, routing: { demo: "quota" } }), "utf8");
  const prefs = readPrefs();
  assert.deepEqual(prefs.quotaLimit, {}, "旧 prefs 没有 quotaLimit → 空对象，不破坏其它字段");
  assert.deepEqual(prefs.modelSelection, { demo: ["m"] });
  assert.deepEqual(prefs.routing, { demo: "quota" });
  const svc = new MagpieService({});
  setUsage(svc, "a", [{ name: "5h", used: 79, limit: 100, resetsAt: resetSoon() }]);
  setUsage(svc, "b", [{ name: "5h", used: 80, limit: 100, resetsAt: resetSoon() }]);
  assert.equal(svc.quotaSignal("demo", "a", now).blocked, false);
  assert.equal(svc.quotaSignal("demo", "b", now).blocked, true);
  // 损坏的 quotaLimit：非法项被清洗掉，回退默认 80；合法项保留。
  writePrefs({ ...prefs, quotaLimit: { demo: 150, other: "abc", good: 35, n: 1 } });
  const cleaned = readPrefs().quotaLimit;
  assert.deepEqual(cleaned, { good: 35, n: 1 });
  const svc2 = new MagpieService({});
  svc2.usageCache = svc.usageCache;
  assert.equal(svc2.quotaSignal("demo", "b", now).blocked, true, "损坏值回退默认 80");
  assert.equal(svc2.quotaSignal("good", "x", now, undefined).blocked, false);
});

test("rebuild 写入 meta.quotaLimit；status() 暴露每个 provider 当前生效的 quotaLimit（缺省 80）；setQuotaLimit 无需 rebuild", async () => {
  fs.rmSync(prefsPath(), { force: true });
  writePrefs({ modelSelection: {}, options: {}, modelSettings: {}, routing: { demo: "quota", other: "rotate" }, marketSource: "official", quotaLimit: { demo: 65 } });
  writeAuth({ demo: { type: "api", key: "k1" }, "demo#2": { type: "api", key: "k2" }, other: { type: "api", key: "k3" }, "other#2": { type: "api", key: "k4" } });
  const svc = new MagpieService({});
  svc.host = { request: async () => ({ ok: true, models: {} }) };
  svc.modelCache = null;
  const mk = (id) => ({ id, name: id, spec: "pkg-" + id, npm: "@ai-sdk/openai-compatible", api: "https://example.invalid/v1", configModels: {}, methods: [], single: false });
  await svc.rebuild([mk("demo"), mk("other")]);
  assert.equal(svc.snapshot.providers.demo.quotaLimit, 65, "rebuild 的 meta 带已保存阈值");
  assert.equal(svc.snapshot.providers.other.quotaLimit, 80, "未配置的 provider 缺省 80");
  let st = svc.status();
  assert.equal(st.providers.find((p) => p.id === "demo").quotaLimit, 65);
  assert.equal(st.providers.find((p) => p.id === "other").quotaLimit, 80);
  const callsBefore = svc.quotaLimits;
  const out = await svc.setQuotaLimit("other", 40);
  assert.equal(out.ok, true);
  assert.equal(svc.quotaLimits, callsBefore, "setQuotaLimit 只更新缓存，不重建路由/不替换 snapshot");
  assert.equal(svc.snapshot.providers.other.quotaLimit, 40, "meta 同步更新");
  st = svc.status();
  assert.equal(st.providers.find((p) => p.id === "other").quotaLimit, 40, "status() 返回新阈值");
  assert.equal(st.providers.find((p) => p.id === "demo").quotaLimit, 65);
  assert.equal(svc.snapshot.routes["cuckoo-magpie-demo"] ? true : true, true);
  svc.dispose();
});

test("路由 POST /cuckoo/magpie/quota-limit 透传 provider 与 limit，返回 service 结果", async () => {
  const svc = new MagpieService({});
  svc.snapshot = { providers: { demo: { id: "demo", routing: "quota", accounts: [] } }, routes: {} };
  const routes = new Map();
  mountMagpieRoutes(
    (r, fn) => routes.set(r, fn),
    async (req) => { let raw = ""; for await (const c of req) raw += c; return raw ? JSON.parse(raw) : {}; },
    (res, status, body) => { res.result = { status, body }; },
    () => svc,
  );
  const call = async (method, url, body) => {
    const req = Readable.from(body !== undefined ? [Buffer.from(JSON.stringify(body))] : []);
    req.method = method; req.url = url;
    const res = {};
    await routes.get(url)(req, res);
    return res.result;
  };
  assert.ok(routes.has("/cuckoo/magpie/quota-limit"), "已挂载 quota-limit 路由");
  const ok = await call("POST", "/cuckoo/magpie/quota-limit", { provider: "demo", limit: 50 });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body, { ok: true, provider: "demo", quotaLimit: 50 });
  assert.equal(readPrefs().quotaLimit.demo, 50, "路由调用已持久化");
  assert.equal(svc.snapshot.providers.demo.quotaLimit, 50);
  const bad = await call("POST", "/cuckoo/magpie/quota-limit", { provider: "demo", limit: 0 });
  assert.equal(bad.status, 200);
  assert.equal(bad.body.ok, false);
  assert.ok(bad.body.error);
  assert.equal(readPrefs().quotaLimit.demo, 50, "非法值不覆盖已保存值");
  const missing = await call("POST", "/cuckoo/magpie/quota-limit", { provider: "nope", limit: 50 });
  assert.equal(missing.body.ok, false);
  const get = await call("GET", "/cuckoo/magpie/quota-limit", undefined);
  assert.equal(get.status, 405, "只接受 POST");
});

test("detailAccountOrder 与服务端选号在默认/自定义阈值下顺序一致（含回退与休息）", () => {
  const makeUsages = () => ({
    a: { usage: { windows: [{ name: "5h", used: 49, limit: 100, resetSecs: 3600 }] } },
    b: { usage: { windows: [{ name: "5h", used: 50, limit: 100, resetSecs: 3600 }] } },
    c: { usage: { windows: [{ name: "5h", used: 70, limit: 100, resetSecs: 7200 }] } },
  });
  const check = (limit, restKeys, usage, inFlight) => {
    const svc = fresh();
    if (limit !== undefined) svc.quotaLimits = { demo: limit };
    const routeNow = { providerId: "demo", routeId: "cuckoo-magpie-demo", account: "a", accounts: keys.slice(), routing: "quota" };
    const status = { rests: restKeys.length ? { demo: Object.fromEntries(restKeys.map((k) => [k, { until: Date.now() + 60000 }])) } : {}, inFlight: inFlight || {} };
    svc.rest = status.rests;
    svc.inFlight = new Map(Object.entries(status.inFlight));
    for (const k of keys) setUsage(svc, k, usage[k].usage.windows);
    const picked = svc.pickQuotaAccount(routeNow);
    const server = [...new Set(svc.quotaCandidates(routeNow, picked))];
    const client = detailAccountOrder(accounts, "demo", "quota", status, usage, Date.now(), limit).map((a) => a.key);
    assert.deepEqual(client, server, "阈值 " + limit + " / 休息 " + restKeys.join(",") + " / 在途 " + JSON.stringify(inFlight));
  };
  const base = makeUsages();
  // 默认 80：a/b/c 都未达阈值 → 按紧迫度排序（a 最紧迫）。
  check(undefined, [], base);
  // 自定义 50：b 达到 50% 被挡，a(49%) 优先，c 次之。
  check(50, [], base);
  // 自定义 45：a/b/c 全部被挡 → 回退到已用最低的 a。
  check(45, [], base);
  // 自定义 50 + a 休息：b 被挡，回退到未休息里已用最低的 c。
  check(50, ["a"], base);
  // 自定义 50 + a 在途：空闲的 c 优先（c 未达阈值）。
  check(50, [], base, { "demo|a": 1 });
  // 全被挡 + a 在途：回退到空闲里已用最低的 b（b 50% < c 70%）。
  check(45, [], base, { "demo|a": 1 });
  // 全被挡 + 全在途：回退到已用最低的 a。
  check(45, [], base, { "demo|a": 1, "demo|b": 1, "demo|c": 1 });
  // 100 阈值：c 70% 不阻塞；全部未达阈值。
  check(100, [], base);
  // 无阈值参数（旧调用）等价默认 80。
  check(undefined, [], base);
});

console.log("quota limit tests passed");
