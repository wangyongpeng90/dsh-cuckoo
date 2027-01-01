// Magpie AI 引导（270101-vn587t）回归测试：指南定位、工具定义与只读输出、写操作预览→确认→执行、
// /cuckoo 命令、按会话作用域启用工具（不常驻）、UI 导航信号与客户端「问 AI」/导航纯逻辑。
// 纯逻辑 + 临时 DSH_CUCKOO_DATA；不启动加载器子进程、不访问网络、不写 ~/.dsh。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cuckoo-magpie-ai-guide-"));
process.env.DSH_CUCKOO_DATA = dataDir;

const { guidePath, readGuide } = await import("../lib/magpie/guide.js");
const { requestUiNav, getUiNav, normalizeUiTarget, resetUiNav } = await import("../lib/magpie/ui-nav.js");
const {
  createMagpieTools, registerMagpieAssistant, handleCuckooCommand, summarizeStatus, describeProvider,
  resetPendingConfirmations, CONFIRM_TTL_MS, armAiSession, disarmAiSession, armedAiSessions,
} = await import("../lib/magpie/assistant.js");
const { mountMagpieRoutes } = await import("../lib/magpie/routes.js");
const { buildAskAiPrompt, askAi, setAskAiHost, setAskAiServicesForTests, resetAskAiHostForTests, ASK_AI_QUICK_QUESTIONS } = await import("../src/client/magpieAskAi.ts");
const uiNav = await import("../src/client/magpieUiNav.ts");

after(() => { try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) { /* ignore */ } });

/* ---------- fake service ---------- */

function makeService(overrides = {}) {
  const calls = [];
  const providers = [
    {
      id: "alpha", name: "Alpha", displayName: "Alpha AI", spec: "@vendor/alpha-plugin", routing: "quota", quotaLimit: 80,
      accounts: [{ key: "alpha", label: "a@example.test", type: "oauth" }, { key: "alpha#b", label: "b@example.test", type: "api" }],
      allModels: [{ id: "alpha-fast", name: "Alpha Fast", free: true, contextWindow: 128000 }, { id: "alpha-pro", name: "Alpha Pro", free: false, contextWindow: 200000 }],
      selectedModels: ["alpha-fast"],
      methods: [{ index: 0, type: "oauth", labels: { zh: "授权登录" }, hasPrompts: false }],
      options: [{ key: "region", labels: { zh: "区域" } }], optionValues: { region: "auto" },
    },
    {
      id: "beta", name: "Beta", displayName: "Beta Cloud", spec: "@vendor/beta-plugin", routing: "order", quotaLimit: 80,
      accounts: [{ key: "beta", label: "beta@example.test", type: "api" }],
      allModels: [{ id: "beta-1", name: "Beta One", free: false, contextWindow: 64000 }],
      selectedModels: [], methods: [], options: [], optionValues: {},
    },
  ];
  const installed = [
    { name: "@vendor/alpha-plugin", version: "1.0.0", spec: "@vendor/alpha-plugin", source: "npm", enabled: true },
    { name: "@vendor/beta-plugin", version: "0.9.0", spec: "@vendor/beta-plugin", source: "npm", enabled: true },
  ];
  const status = {
    ok: true, ready: true, error: "", installed, loadResults: [{ spec: "@vendor/alpha-plugin", ok: true }],
    providers, routes: [{ routeId: "cuckoo-magpie-alpha", providerId: "alpha", name: "Alpha AI · 账号轮询（额度优先）", account: "alpha", modelCount: 1, listError: "" }],
    rests: { alpha: { "alpha#b": { until: Date.now() + 600000, status: 429, error: "HTTP 429" } } },
    pluginUpdates: { checkedAt: 1700000000000, updates: [{ name: "@vendor/alpha-plugin", version: "1.0.0", latest: "1.2.0", hasUpdate: true, error: "" }], updatable: [{ name: "@vendor/alpha-plugin", version: "1.0.0", latest: "1.2.0" }] },
    marketSource: "official",
  };
  const svc = {
    calls, status: () => status,
    market: async () => ({ ok: true, source: "official", stale: false, items: [
      { package: "@vendor/alpha-plugin", name: "Alpha AI", summary: { zh: "Alpha 服务", en: "Alpha" }, providers: ["alpha"], providerNames: ["Alpha AI"], source: "community", installSpec: "@vendor/alpha-plugin", installed: true, users: 100, likes: 10 },
      { package: "@vendor/gamma-plugin", name: "Gamma", summary: { zh: "Gamma 服务", en: "Gamma" }, providers: ["gamma"], providerNames: ["Gamma"], source: "github", installSpec: "@vendor/gamma-plugin", installed: false, users: 50, likes: 5 },
    ] }),
    detail: async (name) => ({ ok: true, installed: name === "@vendor/alpha-plugin", name, version: "1.2.0", description: "Alpha 插件", source: "community", installSpec: name, installable: true, readme: "# Alpha\n" + "x".repeat(5000), providers: [{ id: "alpha", name: "Alpha" }] }),
    usage: async (provider, options) => ({ ok: true, provider, at: "2027-01-01T00:00:00.000Z", lastRefreshAt: "2027-01-01T00:00:00.000Z", cached: options?.refresh !== true, refreshed: options?.refresh === true, accounts: [{ account: provider, label: "a@example.test", ok: true, usage: { windows: [{ name: "Credits", used: 10, limit: 100 }] } }] }),
    checkPluginUpdates: async (force) => ({ ok: true, checkedAt: 1700000001000, source: "official", updates: [{ name: "@vendor/alpha-plugin", version: "1.0.0", latest: "1.2.0", latestSource: "npm", hasUpdate: true, error: "" }] }),
    pluginUpdatesState: () => status.pluginUpdates,
    install: async (spec) => { calls.push(["install", spec]); return { ok: true, spec, version: "1.2.0", installSource: "npm" }; },
    uninstall: async (name) => { calls.push(["uninstall", name]); return { ok: true }; },
    updatePlugin: async (name) => { calls.push(["updatePlugin", name]); return { ok: true, name, from: "1.0.0", to: "1.2.0", latest: "1.2.0", stillBehind: false }; },
    setEnabled: async (name, enabled) => { calls.push(["setEnabled", name, enabled]); return { ok: true }; },
    setModelSelection: async (provider, ids) => { calls.push(["setModelSelection", provider, ids]); return { ok: true, provider, selectedModels: ids }; },
    setRouting: async (provider, routing) => { calls.push(["setRouting", provider, routing]); return { ok: true, provider, routing }; },
    setQuotaLimit: async (provider, limit) => { calls.push(["setQuotaLimit", provider, limit]); return { ok: true, provider, quotaLimit: limit }; },
    ...overrides,
  };
  return svc;
}

function toolsByService(svc) {
  const list = createMagpieTools(() => svc);
  return { list, byName: new Map(list.map((t) => [t.name, t])), svc };
}

async function callTool(tool, args) {
  const raw = await tool.execute(args || {});
  return JSON.parse(raw);
}

/* ---------- schema subset guard ---------- */

const ALLOWED_SCHEMA_KEYS = new Set(["type", "oneOf", "properties", "required", "additionalProperties", "items", "enum", "const", "description", "title", "default", "examples"]);
function assertSchemaSubset(node, where) {
  assert.equal(typeof node, "object", where + " schema must be object");
  for (const key of Object.keys(node)) assert.ok(ALLOWED_SCHEMA_KEYS.has(key), where + " uses unsupported keyword " + key);
  if (node.properties) for (const [k, v] of Object.entries(node.properties)) assertSchemaSubset(v, where + "." + k);
  if (node.items) assertSchemaSubset(node.items, where + "[]");
}

/* ---------- guide ---------- */

test("指南随包定位：install.json 优先，回退源码目录；readGuide 返回全文", () => {
  const real = path.join(ROOT, "docs", "magpie-guide.md");
  assert.equal(guidePath(), real);
  const guide = readGuide();
  assert.equal(guide.ok, true);
  assert.equal(guide.path, real);
  assert.match(guide.text, /magpie_guide/);
  assert.match(guide.text, /confirmToken/);
  assert.match(guide.text, /AI 工具清单/);
  assert.match(guide.text, /快速开始/);
  assert.match(guide.text, /\/cuckoo/);

  const fakeRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cuckoo-guide-root-"));
  fs.mkdirSync(path.join(fakeRoot, "docs"), { recursive: true });
  fs.writeFileSync(path.join(fakeRoot, "docs", "magpie-guide.md"), "sentinel-guide", "utf8");
  fs.writeFileSync(path.join(dataDir, "install.json"), JSON.stringify({ installDir: fakeRoot, at: "2027-01-01T00:00:00.000Z" }), "utf8");
  try {
    assert.equal(guidePath(), path.join(fakeRoot, "docs", "magpie-guide.md"));
    assert.equal(readGuide().text, "sentinel-guide");
  } finally {
    fs.rmSync(path.join(dataDir, "install.json"), { force: true });
    fs.rmSync(fakeRoot, { recursive: true, force: true });
  }
  assert.equal(guidePath(), real);
});

/* ---------- tool definitions & read-only tools ---------- */

test("工具定义符合 DSH JSON Schema 子集：名称、参数、输出 render", () => {
  const { list } = toolsByService(makeService());
  const names = list.map((t) => t.name);
  const expected = [
    "magpie_guide", "magpie_status", "magpie_provider_detail", "magpie_market_search", "magpie_plugin_detail",
    "magpie_usage", "magpie_check_plugin_updates", "magpie_open",
    "magpie_install", "magpie_uninstall", "magpie_update_plugin", "magpie_set_plugin_enabled",
    "magpie_select_models", "magpie_set_routing", "magpie_set_quota_limit",
  ];
  assert.deepEqual(names.slice().sort(), expected.slice().sort());
  assert.equal(new Set(names).size, names.length, "工具名不重复");
  for (const tool of list) {
    assert.ok(typeof tool.description === "string" && tool.description.length > 10, tool.name + " description");
    assertSchemaSubset(tool.parameters, tool.name + ".parameters");
    assert.equal(tool.parameters.type, "object");
    assert.equal(tool.parameters.additionalProperties, false);
    assertSchemaSubset(tool.output.schema, tool.name + ".output");
    assert.equal(typeof tool.output.render, "function");
    const rendered = tool.output.render({}, "hello");
    assert.deepEqual(rendered, [{ type: "text", text: "hello" }]);
  }
});

test("只读工具：指南、总览、服务商详情、市场搜索、插件详情、用量、更新检查", async () => {
  const { byName, svc } = toolsByService(makeService());
  const guide = await callTool(byName.get("magpie_guide"), {});
  assert.equal(guide.ok, true);
  assert.ok(guide.text.includes("Magpie 使用指南"));
  assert.ok(guide.path.endsWith("magpie-guide.md"));

  const status = await callTool(byName.get("magpie_status"), {});
  assert.equal(status.ok, true);
  assert.equal(status.ready, true);
  assert.equal(status.installed.length, 2);
  assert.equal(status.providers.length, 2);
  const alpha = status.providers.find((p) => p.id === "alpha");
  assert.equal(alpha.routing, "quota");
  assert.equal(alpha.quotaLimit, 80);
  assert.deepEqual(alpha.selectedModels, ["alpha-fast"]);
  assert.equal(alpha.restingAccounts.length, 1);
  assert.equal(alpha.restingAccounts[0].account, "alpha#b");
  assert.equal(status.pluginUpdates.updatable[0].name, "@vendor/alpha-plugin");

  const detail = await callTool(byName.get("magpie_provider_detail"), { provider: "alpha" });
  assert.equal(detail.ok, true);
  assert.equal(detail.provider.displayName, "Alpha AI");
  assert.equal(detail.provider.accounts.length, 2);
  assert.equal(detail.provider.accounts.find((a) => a.key === "alpha#b").resting, true);
  assert.equal(detail.provider.accounts.find((a) => a.key === "alpha").resting, false);
  assert.deepEqual(detail.provider.allModels.map((m) => m.id), ["alpha-fast", "alpha-pro"]);
  assert.equal(detail.provider.methods[0].label, "授权登录");
  const missing = await callTool(byName.get("magpie_provider_detail"), { provider: "nope" });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /没有这个 provider：nope/);
  assert.match(missing.error, /alpha/);

  const market = await callTool(byName.get("magpie_market_search"), { query: "gamma" });
  assert.equal(market.ok, true);
  assert.equal(market.total, 1);
  assert.equal(market.items[0].package, "@vendor/gamma-plugin");
  assert.equal(market.items[0].installed, false);
  const all = await callTool(byName.get("magpie_market_search"), {});
  assert.equal(all.items.length, 2);
  const byProvider = await callTool(byName.get("magpie_market_search"), { query: "Alpha AI" });
  assert.equal(byProvider.items.length, 1);
  assert.equal(byProvider.items[0].package, "@vendor/alpha-plugin");

  const plugin = await callTool(byName.get("magpie_plugin_detail"), { name: "@vendor/alpha-plugin" });
  assert.equal(plugin.ok, true);
  assert.equal(plugin.version, "1.2.0");
  assert.equal(plugin.readmeTruncated, true);
  assert.equal(plugin.readme.length, 4000);

  const usageCached = await callTool(byName.get("magpie_usage"), { provider: "alpha" });
  assert.equal(usageCached.ok, true);
  assert.equal(usageCached.cached, true);
  assert.equal(usageCached.refreshed, false);
  const usageFresh = await callTool(byName.get("magpie_usage"), { provider: "alpha", refresh: true });
  assert.equal(usageFresh.refreshed, true);
  assert.equal(usageFresh.accounts[0].ok, true);

  const updates = await callTool(byName.get("magpie_check_plugin_updates"), { force: true });
  assert.equal(updates.ok, true);
  assert.equal(updates.updates[0].hasUpdate, true);

  const nav = await callTool(byName.get("magpie_open"), { view: "installed", provider: "alpha", tab: "models" });
  assert.equal(nav.ok, true);
  assert.deepEqual(nav.target, { view: "installed", provider: "alpha", tab: "models" });
  const badNav = await callTool(byName.get("magpie_open"), { view: "nope" });
  assert.equal(badNav.ok, false);
  assert.equal(svc.calls.length, 0, "只读工具不调用写方法");
});

/* ---------- write tools: preview → confirm ---------- */

test("写操作先预览不执行，带 confirmToken 确认后才执行；令牌一次性", async () => {
  resetPendingConfirmations();
  const { byName, svc } = toolsByService(makeService());
  const tool = byName.get("magpie_set_quota_limit");
  const preview = await callTool(tool, { provider: "alpha", limit: 50 });
  assert.equal(preview.status, "pending_confirmation");
  assert.ok(preview.confirmToken && preview.confirmToken.length >= 16);
  assert.match(preview.preview, /从 80% 调整为 50%/);
  assert.equal(preview.details.from, 80);
  assert.equal(preview.details.to, 50);
  assert.equal(svc.calls.length, 0, "预览阶段不执行写操作");

  const done = await callTool(tool, { provider: "alpha", limit: 50, confirmToken: preview.confirmToken });
  assert.equal(done.status, "done");
  assert.equal(done.result.quotaLimit, 50);
  assert.deepEqual(svc.calls, [["setQuotaLimit", "alpha", 50]]);

  const replay = await callTool(tool, { provider: "alpha", limit: 50, confirmToken: preview.confirmToken });
  assert.equal(replay.status, "error");
  assert.match(replay.error, /无效、已使用或已过期/);
  assert.equal(svc.calls.length, 1, "令牌不能重复使用");
});

test("确认令牌与动作/参数绑定：改参数或换动作都会作废", async () => {
  resetPendingConfirmations();
  const { byName, svc } = toolsByService(makeService());
  const quota = byName.get("magpie_set_quota_limit");
  const routing = byName.get("magpie_set_routing");

  const p1 = await callTool(quota, { provider: "alpha", limit: 60 });
  const changed = await callTool(quota, { provider: "alpha", limit: 70, confirmToken: p1.confirmToken });
  assert.equal(changed.status, "error");
  assert.match(changed.error, /参数不匹配/);
  const afterChange = await callTool(quota, { provider: "alpha", limit: 60, confirmToken: p1.confirmToken });
  assert.equal(afterChange.status, "error", "参数不匹配后令牌作废");
  assert.equal(svc.calls.length, 0);

  const p2 = await callTool(quota, { provider: "alpha", limit: 60 });
  const cross = await callTool(routing, { provider: "alpha", routing: "rotate", confirmToken: p2.confirmToken });
  assert.equal(cross.status, "error");
  assert.match(cross.error, /与操作不匹配/);
  const afterCross = await callTool(quota, { provider: "alpha", limit: 60, confirmToken: p2.confirmToken });
  assert.equal(afterCross.status, "error");
  assert.equal(svc.calls.length, 0);

  const p3 = await callTool(quota, { provider: "alpha", limit: 60 });
  const ok = await callTool(quota, { provider: "alpha", limit: 60, confirmToken: p3.confirmToken });
  assert.equal(ok.status, "done");
  assert.equal(svc.calls.length, 1);
});

test("确认令牌 5 分钟过期；无变化与非法参数不产生令牌", async () => {
  resetPendingConfirmations();
  const { byName, svc } = toolsByService(makeService());
  const tool = byName.get("magpie_set_quota_limit");
  const preview = await callTool(tool, { provider: "alpha", limit: 55 });
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + CONFIRM_TTL_MS + 1000;
    const expired = await callTool(tool, { provider: "alpha", limit: 55, confirmToken: preview.confirmToken });
    assert.equal(expired.status, "error");
    assert.match(expired.error, /无效、已使用或已过期/);
  } finally { Date.now = realNow; }
  assert.equal(svc.calls.length, 0);

  const noChange = await callTool(tool, { provider: "alpha", limit: 80 });
  assert.equal(noChange.status, "no_change");
  assert.equal(noChange.confirmToken, undefined);
  const invalid = await callTool(tool, { provider: "alpha", limit: 150 });
  assert.equal(invalid.status, "error");
  assert.match(invalid.error, /1–100/);
  const unknown = await callTool(tool, { provider: "ghost", limit: 50 });
  assert.equal(unknown.status, "error");
  assert.match(unknown.error, /没有这个 provider：ghost/);
  assert.equal(svc.calls.length, 0);
});

test("选模型预览列出新增/移除并做 id 校验；确认后调用 setModelSelection", async () => {
  resetPendingConfirmations();
  const { byName, svc } = toolsByService(makeService());
  const tool = byName.get("magpie_select_models");
  const bad = await callTool(tool, { provider: "alpha", models: ["alpha-fast", "ghost-model"] });
  assert.equal(bad.status, "error");
  assert.match(bad.error, /ghost-model/);
  assert.match(bad.error, /alpha-pro/);
  assert.equal(svc.calls.length, 0);

  const same = await callTool(tool, { provider: "alpha", models: ["alpha-fast"] });
  assert.equal(same.status, "no_change");

  const preview = await callTool(tool, { provider: "alpha", models: ["alpha-pro"] });
  assert.equal(preview.status, "pending_confirmation");
  assert.match(preview.preview, /从 1 个改为 1 个/);
  assert.match(preview.preview, /新增 Alpha Pro（alpha-pro）/);
  assert.match(preview.preview, /移除 Alpha Fast（alpha-fast）/);
  assert.deepEqual(preview.details.added, ["alpha-pro"]);
  assert.deepEqual(preview.details.removed, ["alpha-fast"]);
  assert.equal(svc.calls.length, 0);

  const done = await callTool(tool, { provider: "alpha", models: ["alpha-pro"], confirmToken: preview.confirmToken });
  assert.equal(done.status, "done");
  assert.deepEqual(svc.calls, [["setModelSelection", "alpha", ["alpha-pro"]]]);

  const clear = await callTool(tool, { provider: "alpha", models: [] });
  assert.equal(clear.status, "pending_confirmation");
  assert.match(clear.preview, /从 1 个改为 0 个/);
});

test("路由策略/启停/安装/卸载/更新的预览与校验（通用 provider，无单插件特判）", async () => {
  resetPendingConfirmations();
  const { byName, svc } = toolsByService(makeService());
  const routing = byName.get("magpie_set_routing");
  const bad = await callTool(routing, { provider: "alpha", routing: "round-robin" });
  assert.equal(bad.status, "error");
  assert.match(bad.error, /quota \/ drain \/ rotate \/ order/);
  const single = await callTool(routing, { provider: "beta", routing: "rotate" });
  assert.equal(single.status, "error");
  assert.match(single.error, /只能使用 order/);
  const same = await callTool(routing, { provider: "alpha", routing: "quota" });
  assert.equal(same.status, "no_change");
  const rp = await callTool(routing, { provider: "alpha", routing: "rotate" });
  assert.equal(rp.status, "pending_confirmation");
  assert.match(rp.preview, /从 额度优先（quota） 改为 轮询（rotate）/);
  const rdone = await callTool(routing, { provider: "alpha", routing: "rotate", confirmToken: rp.confirmToken });
  assert.equal(rdone.status, "done");
  assert.deepEqual(svc.calls.pop(), ["setRouting", "alpha", "rotate"]);

  const enabled = byName.get("magpie_set_plugin_enabled");
  const noChange = await callTool(enabled, { name: "@vendor/alpha-plugin", enabled: true });
  assert.equal(noChange.status, "no_change");
  const ep = await callTool(enabled, { name: "@vendor/alpha-plugin", enabled: false });
  assert.equal(ep.status, "pending_confirmation");
  assert.match(ep.preview, /停用 Magpie 插件：@vendor\/alpha-plugin/);
  const edone = await callTool(enabled, { name: "@vendor/alpha-plugin", enabled: false, confirmToken: ep.confirmToken });
  assert.equal(edone.status, "done");
  assert.deepEqual(svc.calls.pop(), ["setEnabled", "@vendor/alpha-plugin", false]);
  const missing = await callTool(enabled, { name: "@vendor/nope", enabled: false });
  assert.equal(missing.status, "error");
  assert.match(missing.error, /没有安装这个插件/);

  const install = byName.get("magpie_install");
  const ip = await callTool(install, { spec: "@vendor/gamma-plugin" });
  assert.equal(ip.status, "pending_confirmation");
  assert.match(ip.preview, /安装 Magpie 订阅插件：@vendor\/gamma-plugin/);
  const idone = await callTool(install, { spec: "@vendor/gamma-plugin", confirmToken: ip.confirmToken });
  assert.equal(idone.status, "done");
  assert.deepEqual(svc.calls.pop(), ["install", "@vendor/gamma-plugin"]);
  const blank = await callTool(install, { spec: "  " });
  assert.equal(blank.status, "error");

  const uninstall = byName.get("magpie_uninstall");
  const up = await callTool(uninstall, { name: "@vendor/alpha-plugin" });
  assert.equal(up.status, "pending_confirmation");
  assert.match(up.preview, /卸载已安装的 Magpie 插件：@vendor\/alpha-plugin/);
  assert.deepEqual(up.details.providers, ["alpha"]);
  const udone = await callTool(uninstall, { name: "@vendor/alpha-plugin", confirmToken: up.confirmToken });
  assert.equal(udone.status, "done");
  assert.deepEqual(svc.calls.pop(), ["uninstall", "@vendor/alpha-plugin"]);

  const update = byName.get("magpie_update_plugin");
  const pp = await callTool(update, { name: "@vendor/alpha-plugin" });
  assert.equal(pp.status, "pending_confirmation");
  assert.match(pp.preview, /已知最新版本 1.2.0/);
  const pdone = await callTool(update, { name: "@vendor/alpha-plugin", confirmToken: pp.confirmToken });
  assert.equal(pdone.status, "done");
  assert.deepEqual(svc.calls.pop(), ["updatePlugin", "@vendor/alpha-plugin"]);
});

test("执行失败时返回 failed 且令牌已消耗", async () => {
  resetPendingConfirmations();
  const svc = makeService({ setQuotaLimit: async () => ({ ok: false, error: "磁盘写入失败" }) });
  const { byName } = toolsByService(svc);
  const tool = byName.get("magpie_set_quota_limit");
  const p = await callTool(tool, { provider: "alpha", limit: 30 });
  const failed = await callTool(tool, { provider: "alpha", limit: 30, confirmToken: p.confirmToken });
  assert.equal(failed.status, "failed");
  assert.match(failed.error, /磁盘写入失败/);
  const again = await callTool(tool, { provider: "alpha", limit: 30, confirmToken: p.confirmToken });
  assert.equal(again.status, "error");
});

/* ---------- registration, prompt section, /cuckoo ---------- */

function fakeAgent(id) {
  const state = { id, tools: [], disposed: 0 };
  return {
    id,
    state,
    ctx: { tools: { register(def) { state.tools.push(def); return () => { state.disposed += 1; }; } } },
  };
}

/** 假宿主：提供 commands 与 agents 两个注入目标（没有 tools / systemPrompt）。 */
function fakeHostCtx(opts = {}) {
  const state = { globalTools: [], commands: [], sections: [], commandDisposed: 0, agents: new Map(), listeners: {}, offs: [] };
  state.addAgent = (id) => { const agent = fakeAgent(id); state.agents.set(id, agent); return agent; };
  const ctx = {
    inject(deps, cb) {
      const host = {
        on(name, fn) { (state.listeners[name] ||= []).push(fn); return () => { state.listeners[name] = (state.listeners[name] || []).filter((f) => f !== fn); }; },
      };
      if (deps.includes("tools")) host.tools = { register(def) { state.globalTools.push(def); return () => {}; } };
      if (deps.includes("commands")) host.commands = { register(def) { state.commands.push(def); return () => { state.commandDisposed += 1; }; } };
      if (deps.includes("systemPrompt")) host.systemPrompt = { section(sec) { state.sections.push(sec); return () => {}; } };
      if (deps.includes("agents")) host.agents = { get: (id) => state.agents.get(id), list: () => Array.from(state.agents.values()) };
      if (opts.injectImpl) return opts.injectImpl(deps, cb, host);
      return cb(host);
    },
  };
  state.emit = (name, payload) => { for (const fn of (state.listeners[name] || []).slice()) fn(payload); };
  return { ctx, state };
}

test("registerMagpieAssistant 不注册全局工具与系统提示词段；只注册 /cuckoo 命令与 agents 作用域", async () => {
  const svc = makeService();
  const { ctx, state } = fakeHostCtx();
  const dispose = await registerMagpieAssistant(ctx, svc);
  assert.equal(state.globalTools.length, 0, "不注册任何全局工具（不常驻）");
  assert.equal(state.sections.length, 0, "不注册系统提示词段（不常驻）");
  assert.equal(state.commands.length, 1);
  assert.equal(state.commands[0].name, "cuckoo");
  assert.ok(state.commands[0].input.hint.includes("start"));
  assert.deepEqual(armedAiSessions(), []);
  assert.equal(typeof dispose, "function");
  dispose();
  assert.equal(state.commandDisposed, 1);
  assert.deepEqual(armedAiSessions(), []);
});

test("按会话启用工具：只注册到目标会话的 agent.ctx，其它会话看不到；会话销毁/插件卸载时释放", async () => {
  const svc = makeService();
  const { ctx, state } = fakeHostCtx();
  const dispose = await registerMagpieAssistant(ctx, svc);
  const a = state.addAgent("sess-a");
  const b = state.addAgent("sess-b");
  // 未启用前：任何会话都没有 magpie_* 工具
  assert.equal(a.state.tools.length, 0);
  assert.equal(b.state.tools.length, 0);
  // 为 sess-a 启用
  const armed = armAiSession("sess-a");
  assert.equal(armed.ok, true);
  assert.equal(armed.armed, true);
  assert.equal(armed.tools, 15);
  assert.equal(a.state.tools.length, 15);
  assert.equal(b.state.tools.length, 0, "其它会话不受影响");
  assert.ok(a.state.tools.every((t) => t.name.startsWith("magpie_")));
  assert.deepEqual(armedAiSessions(), ["sess-a"]);
  // 重复启用幂等
  const again = armAiSession("sess-a");
  assert.equal(again.ok, true);
  assert.equal(a.state.tools.length, 15);
  // 会话销毁自动释放
  state.emit("agent/disposed", { agent: a });
  assert.equal(a.state.disposed, 15);
  assert.deepEqual(armedAiSessions(), []);
  // 会话尚未创建时先挂起，agent/created 后再注册
  const pending = armAiSession("sess-late");
  assert.equal(pending.ok, true);
  assert.equal(pending.pending, true);
  assert.equal(pending.armed, false);
  const late = state.addAgent("sess-late");
  state.emit("agent/created", { agent: late });
  assert.equal(late.state.tools.length, 15);
  assert.deepEqual(armedAiSessions(), ["sess-late"]);
  // 手动释放
  assert.equal(disarmAiSession("sess-late").ok, true);
  assert.equal(late.state.disposed, 15);
  // 卸载插件：已启用的会话工具全部释放，之后不能再启用
  armAiSession("sess-a");
  assert.equal(a.state.tools.length, 30);
  dispose();
  assert.equal(a.state.disposed, 30);
  assert.deepEqual(armedAiSessions(), []);
  assert.equal(armAiSession("sess-a").ok, false);
  assert.equal(armAiSession("").ok, false);
});

test("registerMagpieAssistant 在服务缺失或注册抛错时不崩，且不注册 Skill", async () => {
  const svc = makeService();
  const { ctx } = fakeHostCtx({
    injectImpl(deps, cb, host) {
      if (deps.includes("commands")) { host.commands = { register() { throw new Error("command \"cuckoo\" is already registered"); } }; return cb(host); }
      return cb(host);
    },
  });
  const dispose = await registerMagpieAssistant(ctx, svc);
  assert.equal(typeof dispose, "function");
  dispose();
  // 宿主没有 commands / agents 服务
  const empty = { inject() { return undefined; } };
  const d2 = await registerMagpieAssistant(empty, svc);
  assert.equal(typeof d2, "function");
  assert.equal(armAiSession("sess-x").ok, false);
  d2();
});

test("/cuckoo 命令：菜单、导航子命令、状态、指南、open 与未知子命令", async () => {
  resetUiNav();
  const svc = makeService();
  const run = (rawInput) => handleCuckooCommand({ rawInput }, () => svc);

  const menu = run("");
  assert.equal(menu.kind, "success");
  for (const s of ["/cuckoo start", "/cuckoo installed", "/cuckoo market", "/cuckoo status", "/cuckoo guide", "/cuckoo open <provider>", "快速开始", "订阅市场"]) {
    assert.ok(menu.text.includes(s), "菜单包含 " + s);
  }
  assert.equal(run("help").kind, "success");

  assert.equal(run("start").kind, "success");
  assert.deepEqual(getUiNav(0).target, { view: "connect" });
  const seq1 = getUiNav(0).seq;
  assert.equal(run("快速开始").kind, "success");
  assert.equal(getUiNav(seq1).target.view, "connect", "重复请求产生新 seq");
  assert.ok(getUiNav(seq1).seq > seq1);

  assert.equal(run("installed").kind, "success");
  assert.deepEqual(getUiNav(0).target, { view: "installed" });
  assert.equal(run("market").kind, "success");
  assert.deepEqual(getUiNav(0).target, { view: "market" });

  const status = run("status");
  assert.equal(status.kind, "success");
  assert.match(status.text, /加载器就绪/);
  assert.match(status.text, /@vendor\/alpha-plugin v1\.0\.0/);
  assert.match(status.text, /Alpha AI（alpha）/);
  assert.match(status.text, /2 个账号/);
  assert.match(status.text, /已选 1\/2 个模型/);
  assert.match(status.text, /1 个账号休息中/);
  assert.match(status.text, /@vendor\/alpha-plugin → 1\.2\.0/);

  const guide = run("guide");
  assert.equal(guide.kind, "success");
  assert.ok(guide.text.includes("docs"));
  assert.ok(guide.text.includes("magpie-guide.md"));
  assert.ok(guide.text.includes("magpie_guide"));

  const open = run("open alpha");
  assert.equal(open.kind, "success");
  assert.match(open.text, /Alpha AI/);
  assert.deepEqual(getUiNav(0).target, { view: "installed", provider: "alpha" });
  const openMissing = run("open ghost");
  assert.equal(openMissing.kind, "error");
  assert.match(openMissing.text, /没有这个 provider：ghost/);
  assert.match(openMissing.text, /alpha/);
  const openBlank = run("open");
  assert.equal(openBlank.kind, "error");
  assert.match(openBlank.text, /用法：\/cuckoo open <provider>/);

  const unknown = run("frobnicate");
  assert.equal(unknown.kind, "error");
  assert.match(unknown.text, /未知的 \/cuckoo 子命令：frobnicate/);
  assert.ok(unknown.text.includes("/cuckoo start"));

  // 服务未启动时 status/open 给出明确错误，不抛异常
  const noSvc = (raw) => handleCuckooCommand({ rawInput: raw }, () => null);
  assert.equal(noSvc("status").kind, "error");
  assert.match(noSvc("status").text, /尚未启动/);
  assert.equal(noSvc("open alpha").kind, "error");
});

/* ---------- ui-nav state & route ---------- */

test("ui-nav 信号：校验、递增 seq、after 去重", () => {
  resetUiNav();
  assert.equal(normalizeUiTarget({ view: "nope" }).ok, false);
  assert.equal(normalizeUiTarget({ view: "connect", provider: "alpha", tab: "bad" }).ok, false);
  assert.equal(normalizeUiTarget({ view: "connect", tab: "models" }).ok, false);
  assert.deepEqual(normalizeUiTarget({ provider: "alpha" }).target, { view: "installed", provider: "alpha" });
  assert.deepEqual(normalizeUiTarget({ view: "connect", provider: "alpha" }).target, { view: "connect", provider: "alpha" });
  assert.equal(requestUiNav({ view: "bogus" }).ok, false);
  assert.deepEqual(getUiNav(0), { ok: true, seq: 0, target: null, at: 0 });
  const first = requestUiNav({ view: "connect" });
  assert.equal(first.ok, true);
  assert.equal(first.seq, 1);
  assert.deepEqual(getUiNav(0).target, { view: "connect" });
  assert.equal(getUiNav(1).target, null);
  const second = requestUiNav({ view: "installed", provider: "alpha", tab: "models" });
  assert.equal(second.seq, 2);
  assert.deepEqual(getUiNav(1).target, { view: "installed", provider: "alpha", tab: "models" });
  assert.equal(getUiNav(2).target, null);
});

test("GET /cuckoo/magpie/ui-nav 返回最新导航目标并按 after 去重（不依赖 MagpieService）", async () => {
  resetUiNav();
  const routes = new Map();
  mountMagpieRoutes(
    (route, fn) => routes.set(route, fn),
    async (req) => { let raw = ""; for await (const c of req) raw += c; return raw ? JSON.parse(raw) : {}; },
    (res, status, body) => { res.result = { status, body }; },
    () => null,
  );
  const get = async (url) => {
    const req = Readable.from([]);
    req.method = "GET"; req.url = url;
    const res = {};
    await routes.get("/cuckoo/magpie/ui-nav")(req, res);
    return res.result;
  };
  let out = await get("/cuckoo/magpie/ui-nav?after=0");
  assert.deepEqual(out, { status: 200, body: { ok: true, seq: 0, target: null, at: 0 } });
  requestUiNav({ view: "connect" });
  out = await get("/cuckoo/magpie/ui-nav?after=0");
  assert.equal(out.body.ok, true);
  assert.equal(out.body.seq, 1);
  assert.deepEqual(out.body.target, { view: "connect" });
  out = await get("/cuckoo/magpie/ui-nav?after=1");
  assert.equal(out.body.target, null);
  out = await get("/cuckoo/magpie/ui-nav");
  assert.deepEqual(out.body.target, { view: "connect" }, "缺省 after=0：尚未见过任何 seq 的客户端能拿到最新目标");
});

test("POST /cuckoo/magpie/ai-session 为指定会话启用工具；GET 列出已启用会话", async () => {
  resetAskAiHostForTests();
  const svc = makeService();
  const { ctx, state } = fakeHostCtx();
  const dispose = await registerMagpieAssistant(ctx, svc);
  const agent = state.addAgent("sess-route");
  const routes = new Map();
  mountMagpieRoutes(
    (route, fn) => routes.set(route, fn),
    async (req) => { let raw = ""; for await (const c of req) raw += c; return raw ? JSON.parse(raw) : {}; },
    (res, status, body) => { res.result = { status, body }; },
    () => svc,
  );
  const call = async (method, url, body) => {
    const req = Readable.from(body !== undefined ? [Buffer.from(JSON.stringify(body))] : []);
    req.method = method; req.url = url;
    const res = {};
    await routes.get("/cuckoo/magpie/ai-session")(req, res);
    return res.result;
  };
  try {
    let out = await call("GET", "/cuckoo/magpie/ai-session");
    assert.equal(out.body.ok, true);
    assert.deepEqual(out.body.armed, []);
    out = await call("POST", "/cuckoo/magpie/ai-session", { sessionId: "sess-route" });
    assert.equal(out.body.ok, true);
    assert.equal(out.body.armed, true);
    assert.equal(out.body.tools, 15);
    assert.equal(agent.state.tools.length, 15);
    out = await call("GET", "/cuckoo/magpie/ai-session");
    assert.deepEqual(out.body.armed, ["sess-route"]);
    out = await call("POST", "/cuckoo/magpie/ai-session", { sessionId: "" });
    assert.equal(out.body.ok, false);
    assert.match(out.body.error, /缺少 sessionId/);
    out = await call("POST", "/cuckoo/magpie/ai-session", { sessionId: "sess-route", disarm: true });
    assert.equal(out.body.ok, true);
    assert.equal(agent.state.disposed, 15);
    // 未知会话先挂起，等 agent/created 后自动注册
    out = await call("POST", "/cuckoo/magpie/ai-session", { sessionId: "sess-future" });
    assert.equal(out.body.ok, true);
    assert.equal(out.body.pending, true);
    const future = state.addAgent("sess-future");
    state.emit("agent/created", { agent: future });
    assert.equal(future.state.tools.length, 15);
  } finally {
    dispose();
  }
});

/* ---------- client pure logic: ask AI & navigation receiver ---------- */

test("问 AI 提问构造：附带指南路径、只读优先与写操作确认规则、不索要凭据", () => {
  const prompt = buildAskAiPrompt("账号为什么在休息？");
  assert.match(prompt, /账号为什么在休息？/);
  assert.match(prompt, /magpie_guide/);
  assert.match(prompt, /docs[\\/]magpie-guide\.md/);
  assert.match(prompt, /confirmToken/);
  assert.match(prompt, /取得明确同意/);
  assert.match(prompt, /不要向我索要密码/);
  assert.ok(ASK_AI_QUICK_QUESTIONS.length >= 4);
  assert.ok(ASK_AI_QUICK_QUESTIONS.some((q) => q.includes("接入")));
  assert.ok(ASK_AI_QUICK_QUESTIONS.some((q) => q.includes("休息")));
  assert.ok(ASK_AI_QUICK_QUESTIONS.some((q) => q.includes("额度")));
});

test("askAi 永远新建会话：不向当前会话提交；把提问写进新会话草稿并聚焦，等待用户点发送", async () => {
  resetAskAiHostForTests();
  const calls = [];
  const fetchCalls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { fetchCalls.push({ url: String(url), body: JSON.parse(init.body) }); return { ok: true, json: async () => ({ ok: true, armed: true, tools: 15 }) }; };
  try {
    let current = "sess-old";
    let draft = "旧会话里已经写了一半的草稿";
    let focused = 0;
    const shell = {
      snapshot: { phase: "plain", get draft() { return draft; } },
      requestDraftInitialization: (options) => { calls.push(["init", options]); if (options.whenDraftExists === "replace") draft = options.prompt; return "applied"; },
      focus: () => { focused += 1; },
      actions: { setDraft: (t) => { draft = t; }, submit: () => calls.push(["submit"]) },
    };
    setAskAiServicesForTests({
      uiWorkspace: {
        selection: { getSnapshot: () => ({ sessionId: current }) },
        openSession: (id) => { calls.push(["openSession", id]); current = id; },
        startSession: () => { calls.push(["startSession"]); },
      },
      sessions: { create: async (opts) => { calls.push(["create", opts]); return "sess-new"; } },
      workspaces: { list: { getSnapshot: () => ({ items: [{ workspaceId: "ws-1", sessionIds: ["sess-old"] }] }) } },
      conversation: { input: { shell: (id) => (id === "sess-new" ? shell : { snapshot: { phase: "plain" }, actions: { setDraft: () => calls.push(["old-draft"]), submit: () => calls.push(["old-submit"]) } }) } },
    });
    const result = await askAi("模型为什么没出现？");
    assert.equal(result.ok, true);
    assert.equal(result.mode, "draft");
    assert.equal(result.sessionId, "sess-new");
    assert.equal(result.toolsArmed, true);
    assert.deepEqual(calls[0], ["create", { workspaceId: "ws-1" }], "新建会话沿用当前工作区");
    assert.deepEqual(calls[1], ["openSession", "sess-new"]);
    assert.equal(calls[2][0], "init");
    assert.equal(calls[2][1].whenDraftExists, "replace");
    assert.match(calls[2][1].prompt, /模型为什么没出现/);
    assert.match(calls[2][1].prompt, /magpie_guide/);
    assert.ok(!calls.some((c) => c[0] === "submit" || c[0] === "old-submit" || c[0] === "old-draft" || c[0] === "startSession"), "不自动发送、不复用当前会话");
    assert.equal(focused, 1, "输入框获得焦点，用户点一下发送即可");
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].url, "/cuckoo/magpie/ai-session");
    assert.deepEqual(fetchCalls[0].body, { sessionId: "sess-new" });
  } finally {
    globalThis.fetch = realFetch;
    resetAskAiHostForTests();
  }
});

test("askAi 新建会话失败或无宿主服务时回退剪贴板，不复用当前会话", async () => {
  resetAskAiHostForTests();
  const realNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  let copied = "";
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: async (t) => { copied = t; } } } });
  try {
    const calls = [];
    setAskAiServicesForTests({
      uiWorkspace: { selection: { getSnapshot: () => ({ sessionId: "sess-old" }) }, openSession: () => calls.push(["open"]), startSession: () => calls.push(["start"]) },
      sessions: { create: async () => { throw new Error("宿主拒绝创建"); } },
      workspaces: { list: { getSnapshot: () => ({ items: [] }) } },
      conversation: { input: { shell: () => ({ actions: { setDraft: () => calls.push(["draft"]), submit: () => calls.push(["submit"]) } }) } },
    });
    const failed = await askAi("额度上限怎么改？");
    assert.equal(failed.ok, true);
    assert.equal(failed.mode, "clipboard");
    assert.match(failed.message, /新建对话失败：宿主拒绝创建/);
    assert.match(copied, /额度上限怎么改/);
    assert.match(copied, /magpie_guide/);
    assert.deepEqual(calls, [], "不向当前会话填草稿或提交");
    resetAskAiHostForTests();

    copied = "";
    const result = await askAi("怎么接入新服务？");
    assert.equal(result.ok, true);
    assert.equal(result.mode, "clipboard");
    assert.match(copied, /怎么接入新服务/);
  } finally {
    if (realNavigator) Object.defineProperty(globalThis, "navigator", realNavigator);
    else delete globalThis.navigator;
    resetAskAiHostForTests();
  }
});

test("askAi 工具未能启用时仍打开新对话并如实提示", async () => {
  resetAskAiHostForTests();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: false, error: "agents 不可用" }) });
  try {
    const calls = [];
    let draft = "";
    setAskAiServicesForTests({
      uiWorkspace: { selection: { getSnapshot: () => ({ sessionId: "" }) }, openSession: (id) => calls.push(["open", id]) },
      sessions: { create: async () => "sess-2" },
      workspaces: { list: { getSnapshot: () => ({ items: [] }) } },
      conversation: { input: { shell: () => ({ snapshot: { phase: "plain" }, requestDraftInitialization: (o) => { draft = o.prompt; return "applied"; }, focus: () => {} }) } },
    });
    const result = await askAi("账号为什么在休息？");
    assert.equal(result.ok, true);
    assert.equal(result.mode, "draft");
    assert.equal(result.toolsArmed, false);
    assert.match(result.message, /Magpie 工具未能启用/);
    assert.match(draft, /账号为什么在休息/);
    assert.deepEqual(calls, [["open", "sess-2"]]);
  } finally {
    globalThis.fetch = realFetch;
    resetAskAiHostForTests();
  }
});

test("客户端导航接收：规范化目标、订阅通知、轮询去重并切到 cuckoo 面板", async () => {
  uiNav.resetUiNavForTests();
  const seen = [];
  const off = uiNav.subscribeUiNav((req) => seen.push(req));
  assert.equal(uiNav.applyUiNavTarget({ view: "bogus" }), null);
  const first = uiNav.applyUiNavTarget({ view: "installed", provider: "alpha", tab: "models" }, 3);
  assert.equal(first.target.view, "installed");
  assert.equal(first.target.provider, "alpha");
  assert.equal(first.target.tab, "models");
  assert.equal(seen.length, 1);
  const second = uiNav.applyUiNavTarget({ view: "market", tab: "models" }, 4);
  assert.equal(second.target.tab, undefined, "没有 provider 时不带 tab");
  assert.equal(seen.length, 2);
  off();

  uiNav.resetUiNavForTests();
  const panelCalls = [];
  uiNav.setUiNavHost({ layout: { selectPanel: (id) => panelCalls.push(id) } });
  const urls = [];
  const realFetch = globalThis.fetch;
  let reply = { ok: true, seq: 2, target: { view: "connect" } };
  globalThis.fetch = async (url) => { urls.push(String(url)); return { ok: true, json: async () => reply }; };
  try {
    await uiNav.pollUiNavNow();
    assert.equal(urls[0], "/cuckoo/magpie/ui-nav?after=0");
    assert.deepEqual(panelCalls, ["cuckoo"]);
    assert.deepEqual(uiNav.getUiNavRequest().target, { view: "connect" });
    assert.equal(uiNav.getUiNavRequest().seq, 2);
    await uiNav.pollUiNavNow();
    assert.equal(urls[1], "/cuckoo/magpie/ui-nav?after=2");
    assert.equal(panelCalls.length, 1, "同一 seq 不重复应用");
    reply = { ok: true, seq: 3, target: { view: "installed", provider: "alpha" } };
    await uiNav.pollUiNavNow();
    assert.equal(uiNav.getUiNavRequest().target.provider, "alpha");
    assert.equal(panelCalls.length, 2);
  } finally {
    globalThis.fetch = realFetch;
    uiNav.resetUiNavForTests();
  }
});
