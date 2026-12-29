// 服务商详情「默认不自动刷新用量 + 刷新按钮后显示上次刷新时间」回归测试（261229-n5g5q2）。
// 不启动加载器子进程、不访问网络：临时 DSH_CUCKOO_DATA + 假 host 请求。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cuckoo-manual-usage-refresh-"));
process.env.DSH_CUCKOO_DATA = dataDir;
const { MagpieService } = await import("../lib/magpie/service.js");
const { mountMagpieRoutes } = await import("../lib/magpie/routes.js");
const { usageSnapshotPath, readUsageSnapshot, writeUsageSnapshot } = await import("../lib/magpie/store.js");
const { formatLastRefresh, formatLastRefreshFull } = await import("../src/client/magpieDetail.ts");

const usage = (tag) => ({ plan: "Free", windows: [{ name: "Credits", used: 10, limit: 100, display: "10 / 100", resetsAt: "2027-01-01T00:00:00.000Z" }], tag });

function makeService(providers, respond) {
  const svc = new MagpieService({});
  svc.snapshot = { providers: {}, routes: {} };
  svc.snapshot.providers = Object.fromEntries((providers || []).map((p) => [p.id, p]));
  svc.host = { request: async (method, params) => respond(method, params) };
  return svc;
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

const PROVIDERS = [
  { id: "alpha", usage: true, actions: true, accounts: [{ key: "alpha", label: "a@example.test" }, { key: "alpha#b", label: "b@example.test" }] },
  { id: "beta", usage: true, actions: false, accounts: [{ key: "beta", label: "beta@example.test" }] },
  { id: "empty", usage: true, actions: false, accounts: [] },
];

/** 每个用例从空快照开始，避免前一个用例落盘的数据影响断言。 */
function resetSnapshots() {
  try { fs.rmSync(usageSnapshotPath(), { force: true }); } catch (_) { /* ignore */ }
}

test("默认只读快照：打开详情不请求上游；从未刷新返回空时间；刷新后更新并落盘；新实例可读回", async () => {
  resetSnapshots();
  const calls = [];
  const svc = makeService(PROVIDERS, async (method, params) => {
    calls.push({ method, params });
    return { ok: true, usage: usage(params.account) };
  });
  try {
    // 1. 从未刷新：不调用 host.request，时间字段为空，前端据此显示「尚未刷新」。
    const cold = await svc.usage("alpha");
    assert.equal(cold.ok, true);
    assert.equal(cold.provider, "alpha");
    assert.deepEqual(cold.accounts, []);
    assert.equal(cold.at, "");
    assert.equal(cold.lastRefreshAt, "");
    assert.equal(cold.cached, false);
    assert.equal(cold.refreshed, false);
    assert.equal(calls.length, 0, "默认打开不请求上游");
    assert.equal(fs.existsSync(usageSnapshotPath()), false, "没刷新过不写快照文件");

    // 2. refresh:true 才实时读，每个账号一次，返回数据时间与上次刷新时间并落盘。
    const fresh = await svc.usage("alpha", { refresh: true });
    assert.equal(fresh.ok, true);
    assert.equal(fresh.refreshed, true);
    assert.equal(fresh.cached, false);
    assert.equal(calls.filter((c) => c.method === "usage").length, 2);
    assert.deepEqual(calls.map((c) => c.params.account), ["alpha", "alpha#b"]);
    assert.equal(fresh.accounts.length, 2);
    assert.equal(fresh.accounts[0].ok, true);
    assert.equal(fresh.accounts[0].usage.tag, "alpha");
    assert.equal(fresh.accounts[1].usage.tag, "alpha#b");
    assert.equal(fresh.at, fresh.lastRefreshAt);
    assert.ok(Number.isFinite(Date.parse(fresh.at)), "at 是 ISO 时间");
    const saved = JSON.parse(fs.readFileSync(usageSnapshotPath(), "utf8"));
    assert.equal(saved.version, 1);
    assert.equal(saved.providers.alpha.accounts.length, 2);
    assert.equal(saved.providers.alpha.lastRefreshAt, fresh.lastRefreshAt);
    assert.equal(JSON.stringify(saved).includes("auth.json"), false);
    assert.equal(fs.existsSync(path.join(dataDir, "magpie", "auth.json")), false, "快照不写进 auth.json");

    // 3. 再次默认打开：不请求上游，返回快照与上次刷新时间。
    calls.length = 0;
    const cached = await svc.usage("alpha");
    assert.equal(calls.length, 0, "打开详情不请求上游");
    assert.equal(cached.cached, true);
    assert.equal(cached.refreshed, false);
    assert.equal(cached.at, fresh.at);
    assert.equal(cached.lastRefreshAt, fresh.lastRefreshAt);
    assert.equal(cached.accounts.length, 2);
    assert.equal(cached.accounts[1].usage.tag, "alpha#b");

    // 4. 另一个 provider 没有快照：不串数据、不请求上游。
    const other = await svc.usage("beta");
    assert.equal(other.ok, true);
    assert.equal(other.accounts.length, 0);
    assert.equal(other.lastRefreshAt, "");
    assert.equal(calls.length, 0);

    // 5. 新实例（模拟热重载/重启）从 usage-snapshot.json 读回。
    const svc2 = makeService(PROVIDERS, async () => { throw new Error("不应请求上游"); });
    try {
      const restored = await svc2.usage("alpha");
      assert.equal(restored.cached, true);
      assert.equal(restored.at, fresh.at);
      assert.equal(restored.lastRefreshAt, fresh.lastRefreshAt);
      assert.equal(restored.accounts.length, 2);
      assert.equal(restored.accounts[0].usage.tag, "alpha");
    } finally { svc2.dispose(); }

    // 6. 未知 provider 仍然报错。
    assert.equal((await svc.usage("ghost")).ok, false);
  } finally { svc.dispose(); }
});

test("刷新失败不覆盖上次成功快照；空账号 provider 刷新也记录时间", async () => {
  resetSnapshots();
  const svc = makeService(PROVIDERS, async (method, params) => {
    if (params.provider === "alpha") return { ok: true, usage: usage("first") };
    if (params.provider === "beta") return { ok: false, error: "上游 500" };
    return { ok: true, usage: usage(params.account) };
  });
  try {
    const first = await svc.usage("alpha", { refresh: true });
    assert.equal(first.ok, true);
    assert.ok(first.lastRefreshAt);
    // 之后所有账号都失败：返回本次失败结果供页面提示，但快照与上次刷新时间保留。
    svc.host.request = async () => ({ ok: false, error: "上游超时" });
    const failed = await svc.usage("alpha", { refresh: true });
    assert.equal(failed.ok, true);
    assert.equal(failed.refreshed, true);
    assert.equal(failed.refreshFailed, true);
    assert.equal(failed.accounts.every((a) => a.ok === false), true);
    assert.equal(failed.at, first.at, "全失败不覆盖数据时间");
    assert.equal(failed.lastRefreshAt, first.lastRefreshAt, "全失败不覆盖上次刷新时间");
    const kept = await svc.usage("alpha");
    assert.equal(kept.accounts[0].usage.tag, "first", "快照仍保留上次成功读数");
    assert.equal(kept.lastRefreshAt, first.lastRefreshAt);
    // beta 从未成功过：全失败不产生快照。
    const betaFailed = await svc.usage("beta", { refresh: true });
    assert.equal(betaFailed.refreshFailed, true);
    assert.equal(betaFailed.lastRefreshAt, "");
    assert.equal((await svc.usage("beta")).lastRefreshAt, "");
    // 没有账号的 provider 也算一次成功刷新：记录时间、accounts 为空。
    const empty = await svc.usage("empty", { refresh: true });
    assert.equal(empty.ok, true);
    assert.deepEqual(empty.accounts, []);
    assert.ok(Number.isFinite(Date.parse(empty.lastRefreshAt)));
    const emptyCached = await svc.usage("empty");
    assert.equal(emptyCached.cached, true);
    assert.equal(emptyCached.lastRefreshAt, empty.lastRefreshAt);
    assert.equal(emptyCached.at, empty.at);
  } finally { svc.dispose(); }
});

test("用量卡按钮 usageAction 重读成功后更新快照与上次刷新时间，失败不覆盖", async () => {
  resetSnapshots();
  const svc = makeService(PROVIDERS, async (method, params) => {
    if (method === "action") return { ok: true, message: "done" };
    if (method === "usage") return { ok: true, usage: usage("action-" + params.account) };
    return null;
  });
  try {
    const act = await svc.usageAction("alpha", "alpha#b", "claim");
    assert.equal(act.ok, true);
    const snap = await svc.usage("alpha");
    assert.equal(snap.cached, true);
    assert.equal(snap.accounts.length, 1);
    assert.equal(snap.accounts[0].account, "alpha#b");
    assert.equal(snap.accounts[0].label, "b@example.test");
    assert.equal(snap.accounts[0].usage.tag, "action-alpha#b");
    assert.ok(Number.isFinite(Date.parse(snap.lastRefreshAt)));
    assert.equal(snap.at, snap.lastRefreshAt);
    // 动作成功但重读失败：保留上次成功快照与时间。
    const before = snap.lastRefreshAt;
    svc.host.request = async (method) => (method === "action" ? { ok: true } : { ok: false, error: "读取失败" });
    assert.equal((await svc.usageAction("alpha", "alpha", "claim")).ok, true);
    const after = await svc.usage("alpha");
    assert.equal(after.lastRefreshAt, before);
    assert.equal(after.accounts[0].usage.tag, "action-alpha#b");
  } finally { svc.dispose(); }
});

test("路由 POST /cuckoo/magpie/usage：默认 refresh:false，只有 body.refresh===true 才传 true", async () => {
  const seen = [];
  const service = {
    async usage(provider, options) { seen.push({ provider, options }); return { ok: true, provider, accounts: [], at: "", lastRefreshAt: "", cached: false, refreshed: false }; },
  };
  const call = routeHarness(service);
  assert.equal((await call("GET", "/cuckoo/magpie/usage")).status, 405);
  await call("POST", "/cuckoo/magpie/usage", { provider: "alpha" });
  await call("POST", "/cuckoo/magpie/usage", { provider: "alpha", refresh: false });
  await call("POST", "/cuckoo/magpie/usage", { provider: "alpha", refresh: "true" });
  await call("POST", "/cuckoo/magpie/usage", { provider: "alpha", refresh: 1 });
  await call("POST", "/cuckoo/magpie/usage", { provider: "alpha", refresh: true });
  assert.deepEqual(seen.map((x) => x.provider), ["alpha", "alpha", "alpha", "alpha", "alpha"]);
  assert.deepEqual(seen.map((x) => x.options.refresh), [false, false, false, false, true], "只有布尔 true 才刷新");
});

test("快照文件容错：坏 JSON / 字段不合法按无快照处理，不影响服务构造", () => {
  resetSnapshots();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cuckoo-usage-snapshot-bad-"));
  const prevEnv = process.env.DSH_CUCKOO_DATA;
  process.env.DSH_CUCKOO_DATA = dir;
  try {
    fs.mkdirSync(path.join(dir, "magpie"), { recursive: true });
    fs.writeFileSync(usageSnapshotPath(), "{not json", "utf8");
    assert.deepEqual(readUsageSnapshot(), {});
    fs.writeFileSync(usageSnapshotPath(), JSON.stringify({ version: 1, providers: { alpha: { accounts: [{ account: "alpha", ok: true, usage: usage("kept") }], at: "2026-12-29T08:00:00.000Z", lastRefreshAt: "2026-12-29T08:00:00.000Z" }, bad: { accounts: "nope" }, weird: null } }), "utf8");
    const read = readUsageSnapshot();
    assert.deepEqual(Object.keys(read), ["alpha"]);
    assert.equal(read.alpha.accounts[0].usage.tag, "kept");
    assert.equal(read.alpha.lastRefreshAt, "2026-12-29T08:00:00.000Z");
    // 重新写入后再读一致（原子替换，无残留临时文件）。
    writeUsageSnapshot({ alpha: { accounts: [], at: "2026-12-29T09:00:00.000Z", lastRefreshAt: "2026-12-29T09:00:00.000Z" } });
    assert.equal(readUsageSnapshot().alpha.lastRefreshAt, "2026-12-29T09:00:00.000Z");
    assert.deepEqual(fs.readdirSync(path.join(dir, "magpie")), ["usage-snapshot.json"]);
  } finally {
    if (prevEnv === undefined) delete process.env.DSH_CUCKOO_DATA; else process.env.DSH_CUCKOO_DATA = prevEnv;
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }
});

test("上次刷新时间格式化：今天只显示时分秒、同年带日期、跨年带年份、空/非法返回空串", () => {
  const now = new Date(2026, 11, 29, 23, 50, 0).getTime();
  const at = (y, mo, d, h, mi, s) => new Date(y, mo - 1, d, h, mi, s).toISOString();
  assert.equal(formatLastRefresh(at(2026, 12, 29, 23, 40, 5), now), "23:40:05");
  assert.equal(formatLastRefresh(at(2026, 12, 28, 9, 5, 7), now), "12-28 09:05:07");
  assert.equal(formatLastRefresh(at(2025, 12, 31, 23, 59, 59), now), "2025-12-31 23:59:59");
  assert.equal(formatLastRefresh("", now), "");
  assert.equal(formatLastRefresh(null, now), "");
  assert.equal(formatLastRefresh("not-a-date", now), "");
  assert.equal(formatLastRefreshFull(at(2026, 12, 29, 23, 40, 5)), "2026-12-29 23:40:05");
  assert.equal(formatLastRefreshFull(""), "");
  assert.equal(formatLastRefreshFull("bad"), "");
});

try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
console.log("magpie manual usage refresh tests passed");
