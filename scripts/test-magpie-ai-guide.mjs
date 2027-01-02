// Magpie AI 引导（270101-vn587t）回归测试：指南定位、工具定义与只读输出、写操作直接执行、市场排序与链接、
// 登录工具（OAuth / API Key / 状态轮询 / 取消）、/cuckoo 命令（只返回提示、不自动跳转）、
// 按会话作用域启用工具（不常驻）与客户端「问 AI」纯逻辑。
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
const {
  createMagpieTools, registerMagpieAssistant, handleCuckooCommand, summarizeStatus, describeProvider,
  armAiSession, disarmAiSession, armedAiSessions,
} = await import("../lib/magpie/assistant.js");
const { mountMagpieRoutes } = await import("../lib/magpie/routes.js");
const {
  buildAskAiPrompt, askAi, setAskAiHost, setAskAiServicesForTests, resetAskAiHostForTests, ASK_AI_QUICK_QUESTIONS,
  ASK_AI_EVENT, openAskAi, closeAskAi, getAskAiDialogState, resetAskAiDialogForTests, setAskAiDialogState,
} = await import("../src/client/magpieAskAi.ts");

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
      { package: "@vendor/alpha-plugin", name: "Alpha AI", summary: { zh: "Alpha 服务", en: "Alpha" }, providers: ["alpha"], providerNames: ["Alpha AI"], source: "community", installSpec: "@vendor/alpha-plugin", installed: true, users: 100, likes: 10, version: "1.2.0", github: { url: "https://github.com/vendor/alpha", stars: 30 }, npm: { version: "1.2.0", homepage: "https://alpha.example.test" } },
      { package: "@vendor/gamma-plugin", name: "Gamma", summary: { zh: "Gamma 服务", en: "Gamma" }, providers: ["gamma"], providerNames: ["Gamma"], source: "github", installSpec: "@vendor/gamma-plugin", installed: false, users: 50, likes: 5, github: { url: "https://github.com/vendor/gamma", stars: 70 } },
      { package: "@vendor/delta-plugin", name: "Delta", summary: { zh: "Delta 服务", en: "Delta" }, providers: ["delta"], providerNames: ["Delta"], source: "community", installSpec: "@vendor/delta-plugin", installed: false, users: 50, likes: 20, homepage: "https://delta.example.test", github: { url: "https://github.com/vendor/delta", stars: 5 } },
      { package: "@vendor/omega-plugin", name: "Omega", summary: { zh: "Omega 服务", en: "Omega" }, providers: ["omega"], providerNames: ["Omega"], source: "third", installSpec: "@vendor/omega-plugin", installed: false, users: 10, likes: 40, github: { url: "https://github.com/vendor/omega", stars: 1 } },
    ] }),
    detail: async (name) => ({ ok: true, installed: name === "@vendor/alpha-plugin", name, version: "1.2.0", description: "Alpha 插件", source: "community", installSpec: name, installable: true, readme: "# Alpha\n" + "x".repeat(5000), providers: [{ id: "alpha", name: "Alpha" }], homepage: "https://alpha.example.test", repository: "https://github.com/vendor/alpha", github: { url: "https://github.com/vendor/alpha", stars: 30 } }),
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
    loginNext: async (provider, method, inputs) => { calls.push(["loginNext", provider, method, inputs]); return null; },
    loginAuthorize: async (provider, method, inputs) => { calls.push(["loginAuthorize", provider, method, inputs]); return { ok: true, session: "sess-1", url: "https://auth.example.test/authorize?state=1", instructions: "打开链接完成授权", method: "auto" }; },
    loginCallback: (session, code) => { calls.push(["loginCallback", session, code]); return { pending: true }; },
    loginResult: (session) => { calls.push(["loginResult", session]); return { status: "ok", provider: "alpha", account: "a@example.test" }; },
    loginApiKey: async (provider, method, inputs, key, account) => { calls.push(["loginApiKey", provider, method, inputs, key, account]); return { ok: true, provider, account: "api-account" }; },
    loginCancel: async (session) => { calls.push(["loginCancel", session]); return { ok: true }; },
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
  assert.doesNotMatch(guide.text, /confirmToken|pending_confirmation|预览 → 确认/);
  assert.match(guide.text, /写操作直接执行/);
  assert.match(guide.text, /magpie_login_start/);
  assert.match(guide.text, /侧栏浏览器/);
  assert.ok(guide.text.includes("[打开登录页](url)"), "指南包含 Markdown 登录链接写法");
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
    "magpie_usage", "magpie_check_plugin_updates",
    "magpie_install", "magpie_uninstall", "magpie_update_plugin", "magpie_set_plugin_enabled",
    "magpie_select_models", "magpie_set_routing", "magpie_set_quota_limit",
    "magpie_login_start", "magpie_login_status", "magpie_login_cancel",
  ];
  assert.deepEqual(names.slice().sort(), expected.slice().sort());
  assert.equal(names.length, 17, "工具总数 17");
  assert.ok(!names.includes("magpie_open"), "没有自动跳转页面的导航工具");
  assert.equal(new Set(names).size, names.length, "工具名不重复");
  for (const tool of list) {
    assert.ok(typeof tool.description === "string" && tool.description.length > 10, tool.name + " description");
    assert.equal(tool.parameters.properties.confirmToken, undefined, tool.name + " 不再有 confirmToken 参数");
    assertSchemaSubset(tool.parameters, tool.name + ".parameters");
    assert.equal(tool.parameters.type, "object");
    assert.equal(tool.parameters.additionalProperties, false);
    assertSchemaSubset(tool.output.schema, tool.name + ".output");
    assert.equal(typeof tool.output.render, "function");
    const rendered = tool.output.render({}, "hello");
    assert.deepEqual(rendered, [{ type: "text", text: "hello" }]);
  }
  // 写操作工具描述明确「直接执行；仅在用户明确要求时调用」
  for (const name of ["magpie_install", "magpie_uninstall", "magpie_update_plugin", "magpie_set_plugin_enabled", "magpie_select_models", "magpie_set_routing", "magpie_set_quota_limit"]) {
    const desc = list.find((t) => t.name === name).description;
    assert.match(desc, /直接执行/, name + " 描述直接执行");
    assert.match(desc, /仅在用户明确要求时才调用/, name + " 描述调用条件");
    assert.doesNotMatch(desc, /confirmToken|预览|确认后/, name + " 描述不含旧流程");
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
  assert.deepEqual(detail.provider.methods[0].labels, { zh: "授权登录" });
  assert.equal(detail.provider.methods[0].placeholder, "");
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
  assert.equal(all.items.length, 4);
  assert.equal(all.sort, "hot");
  const byProvider = await callTool(byName.get("magpie_market_search"), { query: "Alpha AI" });
  assert.equal(byProvider.items.length, 1);
  assert.equal(byProvider.items[0].package, "@vendor/alpha-plugin");

  const plugin = await callTool(byName.get("magpie_plugin_detail"), { name: "@vendor/alpha-plugin" });
  assert.equal(plugin.ok, true);
  assert.equal(plugin.version, "1.2.0");
  assert.equal(plugin.readmeTruncated, true);
  assert.equal(plugin.readme.length, 4000);
  assert.deepEqual(plugin.links, {
    npm: "https://www.npmjs.com/package/@vendor/alpha-plugin",
    github: "https://github.com/vendor/alpha",
    homepage: "https://alpha.example.test",
    repository: "https://github.com/vendor/alpha",
  });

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

  assert.equal(byName.get("magpie_open"), undefined, "不提供自动导航工具");
  assert.equal(svc.calls.length, 0, "只读工具不调用写方法");
});

/* ---------- market sorting / links, plugin detail links ---------- */

function marketPackages(out) {
  return out.items.map((item) => item.package);
}

test("市场搜索：hot/liked/name 排序、limit 截断与 links/version/stars 字段", async () => {
  const { byName } = toolsByService(makeService());
  const tool = byName.get("magpie_market_search");

  const hot = await callTool(tool, {});
  assert.equal(hot.ok, true);
  assert.equal(hot.sort, "hot");
  assert.equal(hot.source, "official");
  assert.equal(hot.stale, false);
  assert.equal(hot.total, 4);
  assert.equal(hot.shown, 4);
  // hot：users 降序 → github.stars 降序 → name 升序（gamma 与 delta 同为 50 用户，gamma 星数 70 > delta 5）
  assert.deepEqual(marketPackages(hot), ["@vendor/alpha-plugin", "@vendor/gamma-plugin", "@vendor/delta-plugin", "@vendor/omega-plugin"]);

  const liked = await callTool(tool, { sort: "liked" });
  assert.equal(liked.sort, "liked");
  assert.deepEqual(marketPackages(liked), ["@vendor/omega-plugin", "@vendor/delta-plugin", "@vendor/alpha-plugin", "@vendor/gamma-plugin"]);

  const byNameSort = await callTool(tool, { sort: "name" });
  assert.equal(byNameSort.sort, "name");
  assert.deepEqual(marketPackages(byNameSort), ["@vendor/alpha-plugin", "@vendor/delta-plugin", "@vendor/gamma-plugin", "@vendor/omega-plugin"]);

  // 未知 sort 回退 hot；limit 截断并反映在 shown 上
  const fallback = await callTool(tool, { sort: "bogus", limit: 2 });
  assert.equal(fallback.sort, "hot");
  assert.equal(fallback.total, 4);
  assert.equal(fallback.shown, 2);
  assert.deepEqual(marketPackages(fallback), ["@vendor/alpha-plugin", "@vendor/gamma-plugin"]);
  // limit 低于 1 时钳到 1
  const tiny = await callTool(tool, { limit: 0 });
  assert.equal(tiny.shown, 1);
  assert.equal(tiny.items.length, 1);
  // 搜索后再排序：query 过滤 total 为过滤后的数量
  const searched = await callTool(tool, { query: "服务", sort: "liked", limit: 2 });
  assert.equal(searched.total, 4);
  assert.equal(searched.shown, 2);
  assert.deepEqual(marketPackages(searched), ["@vendor/omega-plugin", "@vendor/delta-plugin"]);

  // 每条返回 links（npm 始终有；github/homepage 可为空串）、stars、version、github
  const alpha = hot.items.find((x) => x.package === "@vendor/alpha-plugin");
  assert.equal(alpha.links.npm, "https://www.npmjs.com/package/@vendor/alpha-plugin");
  assert.equal(alpha.links.github, "https://github.com/vendor/alpha");
  assert.equal(alpha.links.homepage, "https://alpha.example.test");
  assert.equal(alpha.stars, 30);
  assert.equal(alpha.version, "1.2.0");
  assert.equal(alpha.github.url, "https://github.com/vendor/alpha");
  assert.equal(alpha.users, 100);
  assert.equal(alpha.likes, 10);
  assert.equal(alpha.installed, true);
  assert.equal(alpha.installSpec, "@vendor/alpha-plugin");
  assert.deepEqual(alpha.providers, ["alpha"]);
  assert.deepEqual(alpha.providerNames, ["Alpha AI"]);
  const gamma = hot.items.find((x) => x.package === "@vendor/gamma-plugin");
  assert.equal(gamma.links.npm, "https://www.npmjs.com/package/@vendor/gamma-plugin");
  assert.equal(gamma.links.github, "https://github.com/vendor/gamma");
  assert.equal(gamma.links.homepage, "");
  assert.equal(gamma.version, "");
  assert.equal(gamma.stars, 70);
  const delta = hot.items.find((x) => x.package === "@vendor/delta-plugin");
  assert.equal(delta.links.homepage, "https://delta.example.test");
  assert.equal(delta.stars, 5);
  assert.equal(delta.version, "");
  const omega = hot.items.find((x) => x.package === "@vendor/omega-plugin");
  assert.equal(omega.links.npm, "https://www.npmjs.com/package/@vendor/omega-plugin");
  assert.equal(omega.links.github, "https://github.com/vendor/omega");
  assert.equal(omega.stars, 1);
});

test("插件详情 links：repository 回退 github.url，homepage 取 out.homepage", async () => {
  const base = makeService();
  const svc = {
    ...base,
    detail: async (name) => (name === "@vendor/gamma-plugin"
      ? { ok: true, installed: false, name, version: "2.0.0", description: "", source: "github", installSpec: name, installable: true, readme: "", repository: "", homepage: "", github: { url: "https://github.com/vendor/gamma-plugin", stars: 3 } }
      : { ok: false, error: "没有找到这个插件：" + name }),
  };
  const { byName } = toolsByService(svc);
  const out = await callTool(byName.get("magpie_plugin_detail"), { name: "@vendor/gamma-plugin" });
  assert.equal(out.ok, true);
  assert.equal(out.links.npm, "https://www.npmjs.com/package/@vendor/gamma-plugin");
  assert.equal(out.links.github, "https://github.com/vendor/gamma-plugin");
  assert.equal(out.links.repository, "https://github.com/vendor/gamma-plugin");
  assert.equal(out.links.homepage, "");
  assert.equal(out.repository, "https://github.com/vendor/gamma-plugin");
  const blank = await callTool(byName.get("magpie_plugin_detail"), { name: "  " });
  assert.equal(blank.ok, false);
  assert.match(blank.error, /name 不能为空/);
  const missing = await callTool(byName.get("magpie_plugin_detail"), { name: "@vendor/nope" });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /没有找到这个插件：@vendor\/nope/);
});

/* ---------- write tools: direct execution ---------- */

test("写操作直接执行并返回结果：非法参数与未知 provider 不调用 service；同值返回 unchanged", async () => {
  const { byName, svc } = toolsByService(makeService());
  const quota = byName.get("magpie_set_quota_limit");

  const done = await callTool(quota, { provider: "alpha", limit: 50 });
  assert.equal(done.ok, true);
  assert.equal(done.quotaLimit, 50);
  assert.equal(done.provider, "alpha");
  assert.deepEqual(svc.calls, [["setQuotaLimit", "alpha", 50]]);

  const invalid = await callTool(quota, { provider: "alpha", limit: 150 });
  assert.equal(invalid.ok, false);
  assert.match(invalid.error, /1–100/);
  const zero = await callTool(quota, { provider: "alpha", limit: 0 });
  assert.equal(zero.ok, false);
  assert.match(zero.error, /1–100/);
  const unknown = await callTool(quota, { provider: "ghost", limit: 50 });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /没有这个 provider：ghost/);
  const blank = await callTool(quota, { provider: "  ", limit: 50 });
  assert.equal(blank.ok, false);
  assert.match(blank.error, /provider 不能为空/);
  assert.equal(svc.calls.length, 1, "校验失败不调用 service");

  // 同值：返回 unchanged，不重复调用 service
  const same = await callTool(quota, { provider: "alpha", limit: 80 });
  assert.equal(same.ok, true);
  assert.equal(same.unchanged, true);
  assert.equal(same.quotaLimit, 80);
  assert.match(same.message, /已经是 80%/);
  assert.equal(svc.calls.length, 1);
});

test("选模型：直接替换并校验模型 id；同值 unchanged；空数组清空", async () => {
  const { byName, svc } = toolsByService(makeService());
  const tool = byName.get("magpie_select_models");

  const bad = await callTool(tool, { provider: "alpha", models: ["alpha-fast", "ghost-model"] });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /ghost-model/);
  assert.match(bad.error, /alpha-pro/);
  const notArray = await callTool(tool, { provider: "alpha", models: "alpha-fast" });
  assert.equal(notArray.ok, false);
  assert.match(notArray.error, /models 必须是模型 id 数组/);
  const unknown = await callTool(tool, { provider: "ghost", models: ["x"] });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /没有这个 provider：ghost/);
  assert.equal(svc.calls.length, 0);

  const same = await callTool(tool, { provider: "alpha", models: ["alpha-fast"] });
  assert.equal(same.ok, true);
  assert.equal(same.unchanged, true);
  assert.deepEqual(same.selectedModels, ["alpha-fast"]);
  assert.equal(svc.calls.length, 0);

  const done = await callTool(tool, { provider: "alpha", models: ["alpha-pro"] });
  assert.equal(done.ok, true);
  assert.equal(done.provider, "alpha");
  assert.deepEqual(done.selectedModels, ["alpha-pro"]);
  assert.deepEqual(done.added, ["alpha-pro"]);
  assert.deepEqual(done.removed, ["alpha-fast"]);
  assert.deepEqual(svc.calls, [["setModelSelection", "alpha", ["alpha-pro"]]]);

  const clear = await callTool(tool, { provider: "alpha", models: [] });
  assert.equal(clear.ok, true);
  assert.deepEqual(clear.selectedModels, []);
  assert.deepEqual(svc.calls.pop(), ["setModelSelection", "alpha", []]);

  // 去重：重复 id 只保留一个
  const dup = await callTool(tool, { provider: "alpha", models: ["alpha-pro", "alpha-pro"] });
  assert.equal(dup.ok, true);
  assert.deepEqual(svc.calls.pop(), ["setModelSelection", "alpha", ["alpha-pro"]]);
});

test("路由策略/启停/安装/卸载/更新：直接执行、校验与同值处理（通用 provider，无单插件特判）", async () => {
  const { byName, svc } = toolsByService(makeService());
  const routing = byName.get("magpie_set_routing");
  const bad = await callTool(routing, { provider: "alpha", routing: "round-robin" });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /quota \/ drain \/ rotate \/ order/);
  const single = await callTool(routing, { provider: "beta", routing: "rotate" });
  assert.equal(single.ok, false);
  assert.match(single.error, /只能使用 order/);
  const same = await callTool(routing, { provider: "alpha", routing: "quota" });
  assert.equal(same.ok, true);
  assert.equal(same.unchanged, true);
  assert.equal(svc.calls.length, 0);
  const rdone = await callTool(routing, { provider: "alpha", routing: "rotate" });
  assert.equal(rdone.ok, true);
  assert.equal(rdone.routing, "rotate");
  assert.deepEqual(svc.calls.pop(), ["setRouting", "alpha", "rotate"]);

  const enabled = byName.get("magpie_set_plugin_enabled");
  const noChange = await callTool(enabled, { name: "@vendor/alpha-plugin", enabled: true });
  assert.equal(noChange.ok, true);
  assert.equal(noChange.unchanged, true);
  const badEnabled = await callTool(enabled, { name: "@vendor/alpha-plugin", enabled: "yes" });
  assert.equal(badEnabled.ok, false);
  assert.match(badEnabled.error, /enabled 必须是 true 或 false/);
  const edone = await callTool(enabled, { name: "@vendor/alpha-plugin", enabled: false });
  assert.equal(edone.ok, true);
  assert.deepEqual(svc.calls.pop(), ["setEnabled", "@vendor/alpha-plugin", false]);
  const missing = await callTool(enabled, { name: "@vendor/nope", enabled: false });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /没有安装这个插件/);

  const install = byName.get("magpie_install");
  const idone = await callTool(install, { spec: "@vendor/gamma-plugin" });
  assert.equal(idone.ok, true);
  assert.equal(idone.spec, "@vendor/gamma-plugin");
  assert.equal(idone.version, "1.2.0");
  assert.deepEqual(svc.calls.pop(), ["install", "@vendor/gamma-plugin"]);
  const blank = await callTool(install, { spec: "  " });
  assert.equal(blank.ok, false);
  assert.match(blank.error, /spec 不能为空/);
  const spaced = await callTool(install, { spec: "@vendor/bad plugin" });
  assert.equal(spaced.ok, false);
  assert.match(spaced.error, /spec 不能包含空白字符/);

  const uninstall = byName.get("magpie_uninstall");
  const udone = await callTool(uninstall, { name: "@vendor/alpha-plugin" });
  assert.equal(udone.ok, true);
  assert.deepEqual(svc.calls.pop(), ["uninstall", "@vendor/alpha-plugin"]);
  const missingUninstall = await callTool(uninstall, { name: "@vendor/nope" });
  assert.equal(missingUninstall.ok, false);
  assert.match(missingUninstall.error, /没有安装这个插件/);

  const update = byName.get("magpie_update_plugin");
  const pdone = await callTool(update, { name: "@vendor/alpha-plugin" });
  assert.equal(pdone.ok, true);
  assert.equal(pdone.name, "@vendor/alpha-plugin");
  assert.equal(pdone.to, "1.2.0");
  assert.deepEqual(svc.calls.pop(), ["updatePlugin", "@vendor/alpha-plugin"]);
  const missingUpdate = await callTool(update, { name: "@vendor/nope" });
  assert.equal(missingUpdate.ok, false);
  assert.match(missingUpdate.error, /没有安装这个插件/);
});

test("写操作失败或抛错时返回 { ok:false, error }，不再有令牌/预览状态", async () => {
  const failing = makeService({
    setQuotaLimit: async () => ({ ok: false, error: "磁盘写入失败" }),
    setRouting: async () => { throw new Error("路由写入异常"); },
  });
  const { byName } = toolsByService(failing);
  const failed = await callTool(byName.get("magpie_set_quota_limit"), { provider: "alpha", limit: 30 });
  assert.deepEqual(failed, { ok: false, error: "磁盘写入失败" });
  assert.equal(failed.status, undefined);
  assert.equal(failed.confirmToken, undefined);
  const thrown = await callTool(byName.get("magpie_set_routing"), { provider: "alpha", routing: "rotate" });
  assert.deepEqual(thrown, { ok: false, error: "路由写入异常" });
});

test("magpie_install 成功后返回 providers（id/displayName/accounts/methods，按 spec 或 npm 匹配）", async () => {
  const base = makeService();
  const providers = [
    {
      id: "newp", displayName: "New Provider", spec: "@vendor/new-plugin", routing: "quota",
      accounts: [{ key: "newp", label: "a@example.test" }, { key: "newp#2", label: "b@example.test" }],
      allModels: [], selectedModels: [], options: [],
      methods: [
        { index: 0, type: "oauth", label: "OAuth 登录", labels: { zh: "授权登录" }, placeholder: "粘贴回调", keyless: false, hasPrompts: true, hasSecretPrompt: false },
        { index: 1, type: "api", label: "API Key", labels: null, placeholder: "", keyless: true, hasPrompts: false, hasSecretPrompt: true },
      ],
    },
    { id: "other", displayName: "Other", spec: "@vendor/other-plugin", accounts: [], allModels: [], selectedModels: [], methods: [], options: [] },
  ];
  const svc = { ...base, status: () => ({ ...base.status(), providers }) };
  const { byName } = toolsByService(svc);
  const install = byName.get("magpie_install");

  const out = await callTool(install, { spec: "@vendor/new-plugin" });
  assert.equal(out.ok, true);
  assert.equal(out.spec, "@vendor/new-plugin");
  assert.deepEqual(out.providers, [{
    id: "newp",
    displayName: "New Provider",
    accounts: 2,
    methods: [
      { index: 0, type: "oauth", label: "OAuth 登录", labels: { zh: "授权登录" }, placeholder: "粘贴回调", keyless: false, hasPrompts: true, hasSecretPrompt: false },
      { index: 1, type: "api", label: "API Key", labels: null, placeholder: "", keyless: true, hasPrompts: false, hasSecretPrompt: true },
    ],
  }]);

  // 通过 npm 字段匹配（provider.spec 为空、p.npm === spec）
  const npmSvc = { ...base, status: () => ({ ...base.status(), providers: [{ id: "npmp", displayName: "NPM P", spec: "", npm: "@vendor/npm-plugin", accounts: [], methods: [{ index: 0, type: "oauth", label: "OAuth 登录", hasPrompts: false }], allModels: [], selectedModels: [] }] }) };
  const npmOut = await callTool(toolsByService(npmSvc).byName.get("magpie_install"), { spec: "@vendor/npm-plugin" });
  assert.equal(npmOut.ok, true);
  assert.equal(npmOut.providers.length, 1);
  assert.equal(npmOut.providers[0].id, "npmp");
  assert.equal(npmOut.providers[0].methods[0].label, "OAuth 登录");
  assert.equal(npmOut.providers[0].methods[0].labels, null);

  // 没有匹配 provider 时返回空数组
  const none = await callTool(install, { spec: "@vendor/gamma-plugin" });
  assert.equal(none.ok, true);
  assert.deepEqual(none.providers, []);

  // 安装失败时不带 providers
  const failSvc = makeService({ install: async () => ({ ok: false, error: "网络失败" }) });
  const failed = await callTool(toolsByService(failSvc).byName.get("magpie_install"), { spec: "@vendor/new-plugin" });
  assert.deepEqual(failed, { ok: false, error: "网络失败" });
});

/* ---------- login tools ---------- */

function providerWithMethods(base, providers) {
  return { ...base, status: () => ({ ...base.status(), providers }) };
}

test("登录：OAuth auto 流程（无 prompts → authorize → callback → status ok）", async () => {
  const { byName, svc } = toolsByService(makeService());
  const start = await callTool(byName.get("magpie_login_start"), { provider: "alpha" });
  assert.equal(start.ok, true);
  assert.equal(start.status, "authorize");
  assert.equal(start.flow, "auto");
  assert.equal(start.session, "sess-1");
  assert.equal(start.url, "https://auth.example.test/authorize?state=1");
  assert.equal(start.instructions, "打开链接完成授权");
  assert.match(start.message, /完成后告诉我/);
  assert.deepEqual(svc.calls, [
    ["loginNext", "alpha", 0, {}],
    ["loginAuthorize", "alpha", 0, {}],
    ["loginCallback", "sess-1", ""],
  ]);

  const status = await callTool(byName.get("magpie_login_status"), { session: "sess-1" });
  assert.equal(status.ok, true);
  assert.equal(status.status, "ok");
  assert.equal(status.provider, "alpha");
  assert.equal(status.account, "a@example.test");
  assert.deepEqual(svc.calls.pop(), ["loginResult", "sess-1"]);
});

test("登录：OAuth 带 select prompt → need_input → 带 inputs 再调 → authorize", async () => {
  const base = makeService();
  const svc = {
    ...base,
    loginNext: async (provider, method, inputs) => {
      base.calls.push(["loginNext", provider, method, inputs]);
      if (!inputs || !inputs.region) {
        return { type: "select", key: "region", message: "选择区域", placeholder: "", options: [{ label: "中国", value: "cn" }, { label: "美国", value: "us" }] };
      }
      return null;
    },
  };
  const { byName } = toolsByService(svc);
  const first = await callTool(byName.get("magpie_login_start"), { provider: "alpha" });
  assert.equal(first.ok, true);
  assert.equal(first.status, "need_input");
  assert.equal(first.prompt.type, "select");
  assert.equal(first.prompt.key, "region");
  assert.equal(first.prompt.message, "选择区域");
  assert.equal(first.prompt.placeholder, "");
  assert.deepEqual(first.prompt.options, [{ label: "中国", value: "cn" }, { label: "美国", value: "us" }]);
  assert.deepEqual(first.inputs, {});
  assert.ok(!svc.calls.some((c) => c[0] === "loginAuthorize" || c[0] === "loginCallback"), "need_input 时不启动授权");

  const second = await callTool(byName.get("magpie_login_start"), { provider: "alpha", inputs: { region: "cn" } });
  assert.equal(second.ok, true);
  assert.equal(second.status, "authorize");
  assert.equal(second.flow, "auto");
  assert.equal(second.session, "sess-1");
  const authCall = svc.calls.find((c) => c[0] === "loginAuthorize");
  assert.deepEqual(authCall, ["loginAuthorize", "alpha", 0, { region: "cn" }]);
  assert.deepEqual(svc.calls.find((c) => c[0] === "loginCallback"), ["loginCallback", "sess-1", ""]);
});

test("登录：password prompt → manual_required，不返回密码值也不启动授权", async () => {
  const base = makeService();
  const svc = {
    ...base,
    loginNext: async (provider, method, inputs) => {
      base.calls.push(["loginNext", provider, method, inputs]);
      return { type: "password", key: "pwd", message: "请输入密码", placeholder: "密码", options: undefined };
    },
  };
  const { byName } = toolsByService(svc);
  const out = await callTool(byName.get("magpie_login_start"), { provider: "alpha" });
  assert.equal(out.ok, false);
  assert.equal(out.status, "manual_required");
  assert.equal(out.reason, "该登录方式需要在管理页输入密码");
  assert.deepEqual(out.prompt, { type: "password", key: "pwd", message: "请输入密码", placeholder: "密码" });
  assert.equal(out.prompt.options, undefined);
  assert.equal(out.method.index, 0);
  assert.equal(out.method.type, "oauth");
  assert.ok(!svc.calls.some((c) => c[0] === "loginAuthorize" || c[0] === "loginCallback"), "password 提示不调用 authorize");
});

test("登录：code flow 返回 authorize flow code，不启动后台 callback；authorize 失败返回 error", async () => {
  const base = makeService();
  const codeSvc = {
    ...base,
    loginAuthorize: async (provider, method, inputs) => {
      base.calls.push(["loginAuthorize", provider, method, inputs]);
      return { ok: true, session: "sess-code", url: "https://auth.example.test/code", instructions: "复制回调地址", method: "code" };
    },
  };
  const { byName, svc } = toolsByService(codeSvc);
  const out = await callTool(byName.get("magpie_login_start"), { provider: "alpha" });
  assert.equal(out.ok, true);
  assert.equal(out.status, "authorize");
  assert.equal(out.flow, "code");
  assert.equal(out.session, "sess-code");
  assert.equal(out.url, "https://auth.example.test/code");
  assert.equal(out.instructions, "复制回调地址");
  assert.match(out.message, /管理页登录弹窗粘贴回调地址或授权码/);
  assert.ok(!svc.calls.some((c) => c[0] === "loginCallback"), "code flow 不启动后台 callback");

  const failSvc = makeService({ loginAuthorize: async () => ({ ok: false, error: "授权被拒绝" }) });
  const failed = await callTool(toolsByService(failSvc).byName.get("magpie_login_start"), { provider: "alpha" });
  assert.deepEqual(failed, { ok: false, error: "授权被拒绝" });
  assert.ok(!failSvc.calls.some((c) => c[0] === "loginCallback"));
});

test("登录：need_method（多方法未指定）、按 index 匹配、无登录方式/未知 provider/未知 method", async () => {
  const base = makeService();
  const svc = providerWithMethods(base, [{
    id: "multi", displayName: "Multi", spec: "@vendor/multi-plugin", routing: "quota",
    accounts: [], allModels: [], selectedModels: [], options: [],
    methods: [
      { index: 0, type: "api", label: "API Key", labels: { zh: "密钥" }, placeholder: "sk-...", keyless: false, hasPrompts: false, hasSecretPrompt: false },
      { index: 2, type: "oauth", label: "OAuth 登录", labels: null, placeholder: "", keyless: false, hasPrompts: false, hasSecretPrompt: false },
    ],
  }, { id: "nomethods", displayName: "No Methods", spec: "@vendor/none", accounts: [], allModels: [], selectedModels: [], methods: [], options: [] }]);
  const { byName } = toolsByService(svc);
  const start = byName.get("magpie_login_start");

  const need = await callTool(start, { provider: "multi" });
  assert.equal(need.ok, true);
  assert.equal(need.status, "need_method");
  assert.equal(need.provider, "multi");
  assert.deepEqual(need.methods, [
    { index: 0, type: "api", label: "API Key", keyless: false, hasPrompts: false, hasSecretPrompt: false },
    { index: 2, type: "oauth", label: "OAuth 登录", keyless: false, hasPrompts: false, hasSecretPrompt: false },
  ]);
  assert.equal(base.calls.length, 0, "need_method 不调用登录方法");

  // method 按 methods[].index 匹配（index=2，不是数组下标）
  const chosen = await callTool(start, { provider: "multi", method: 2 });
  assert.equal(chosen.ok, true);
  assert.equal(chosen.status, "authorize");
  assert.deepEqual(base.calls.find((c) => c[0] === "loginAuthorize"), ["loginAuthorize", "multi", 2, {}]);

  const badMethod = await callTool(start, { provider: "multi", method: 1 });
  assert.equal(badMethod.ok, false);
  assert.match(badMethod.error, /没有这个登录方式：multi \/ 1/);
  assert.match(badMethod.error, /0（API Key）/);
  assert.match(badMethod.error, /2（OAuth 登录）/);

  const noMethods = await callTool(start, { provider: "nomethods" });
  assert.equal(noMethods.ok, false);
  assert.match(noMethods.error, /没有可用的登录方式/);
  const ghost = await callTool(start, { provider: "ghost" });
  assert.equal(ghost.ok, false);
  assert.match(ghost.error, /没有这个 provider：ghost/);
  const blank = await callTool(start, { provider: " " });
  assert.equal(blank.ok, false);
  assert.match(blank.error, /provider 不能为空/);
});

test("登录：API keyless 直接完成（含 need_input）；非 keyless → manual_required", async () => {
  const base = makeService();
  const svc = providerWithMethods(base, [
    { id: "keyless", displayName: "Keyless", spec: "@vendor/keyless", routing: "quota", accounts: [], allModels: [], selectedModels: [], options: [], methods: [{ index: 0, type: "api", label: "免密钥", keyless: true, hasPrompts: false }] },
    { id: "apikey", displayName: "API Key Cloud", spec: "@vendor/apikey", routing: "quota", accounts: [], allModels: [], selectedModels: [], options: [], methods: [{ index: 0, type: "api", label: "API Key", keyless: false }] },
    { id: "othertype", displayName: "Other", spec: "@vendor/other", routing: "quota", accounts: [], allModels: [], selectedModels: [], options: [], methods: [{ index: 0, type: "import", label: "从文件导入" }] },
  ]);
  const { byName } = toolsByService(svc);
  const start = byName.get("magpie_login_start");

  const keyless = await callTool(start, { provider: "keyless" });
  assert.equal(keyless.ok, true);
  assert.equal(keyless.status, "done");
  assert.equal(keyless.provider, "keyless");
  assert.equal(keyless.account, "api-account");
  assert.deepEqual(base.calls.find((c) => c[0] === "loginApiKey"), ["loginApiKey", "keyless", 0, {}, "", ""]);

  const manual = await callTool(start, { provider: "apikey" });
  assert.equal(manual.ok, false);
  assert.equal(manual.status, "manual_required");
  assert.match(manual.reason, /需要 API Key/);
  assert.equal(manual.method.index, 0);
  assert.ok(!base.calls.some((c) => c[0] === "loginApiKey" && c[1] === "apikey"), "非 keyless 不调用 loginApiKey");

  const other = await callTool(start, { provider: "othertype" });
  assert.equal(other.ok, false);
  assert.equal(other.status, "manual_required");
  assert.match(other.reason, /管理页/);
  assert.equal(other.method.index, 0);

  // keyless 但需要 select/text 输入：先 need_input，带 inputs 再调后完成
  const promptBase = makeService();
  const promptSvc = {
    ...promptBase,
    status: () => ({ ...promptBase.status(), providers: [{ id: "keylessp", displayName: "Keyless P", spec: "@vendor/keylessp", routing: "quota", accounts: [], allModels: [], selectedModels: [], options: [], methods: [{ index: 0, type: "api", label: "免密钥", keyless: true, hasPrompts: true }] }] }),
    loginNext: async (provider, method, inputs) => {
      promptBase.calls.push(["loginNext", provider, method, inputs]);
      if (!inputs || !inputs.workspace) return { type: "text", key: "workspace", message: "填写工作区标识", placeholder: "例如 acme" };
      return null;
    },
  };
  const pTools = toolsByService(promptSvc);
  const pStart = pTools.byName.get("magpie_login_start");
  const needInput = await callTool(pStart, { provider: "keylessp" });
  assert.equal(needInput.ok, true);
  assert.equal(needInput.status, "need_input");
  assert.deepEqual(needInput.prompt, { type: "text", key: "workspace", message: "填写工作区标识", placeholder: "例如 acme" });
  assert.equal(needInput.inputs.workspace, undefined);
  assert.ok(!promptBase.calls.some((c) => c[0] === "loginApiKey"), "need_input 时不调用 loginApiKey");
  const done = await callTool(pStart, { provider: "keylessp", inputs: { workspace: "acme" } });
  assert.equal(done.ok, true);
  assert.equal(done.status, "done");
  assert.deepEqual(promptBase.calls.find((c) => c[0] === "loginApiKey"), ["loginApiKey", "keylessp", 0, { workspace: "acme" }, "", ""]);

  // keyless + password prompt → manual_required
  const pwdBase = makeService();
  const pwdSvc = {
    ...pwdBase,
    status: () => ({ ...pwdBase.status(), providers: [{ id: "keylesspw", displayName: "Keyless PW", spec: "@vendor/keylesspw", routing: "quota", accounts: [], allModels: [], selectedModels: [], options: [], methods: [{ index: 0, type: "api", label: "免密钥", keyless: true, hasPrompts: true }] }] }),
    loginNext: async () => ({ type: "password", key: "secret", message: "请输入密码", placeholder: "" }),
  };
  const pwdOut = await callTool(toolsByService(pwdSvc).byName.get("magpie_login_start"), { provider: "keylesspw" });
  assert.equal(pwdOut.ok, false);
  assert.equal(pwdOut.status, "manual_required");
  assert.equal(pwdOut.prompt.type, "password");
  assert.ok(!pwdBase.calls.some((c) => c[0] === "loginApiKey"));

  // loginApiKey 失败返回 { ok:false, error }
  const failSvc = providerWithMethods(makeService({ loginApiKey: async () => ({ ok: false, error: "上游拒绝" }) }), [{ id: "keyless", displayName: "Keyless", spec: "@vendor/keyless", routing: "quota", accounts: [], allModels: [], selectedModels: [], options: [], methods: [{ index: 0, type: "api", label: "免密钥", keyless: true, hasPrompts: false }] }]);
  const failOut = await callTool(toolsByService(failSvc).byName.get("magpie_login_start"), { provider: "keyless" });
  assert.deepEqual(failOut, { ok: false, error: "上游拒绝" });
});

test("登录状态轮询：pending（waitSeconds:0 立即返回）、pending→ok（waitSeconds:1 每秒轮询）、error、unknown、超时 pending", async () => {
  // 立即返回 pending，带 stage/provider/account
  const pendingSvc = makeService();
  pendingSvc.loginResult = (session) => { pendingSvc.calls.push(["loginResult", session]); return { status: "pending", stage: "refreshing", provider: "alpha", account: "a@example.test" }; };
  const pendingOut = await callTool(toolsByService(pendingSvc).byName.get("magpie_login_status"), { session: "sess-p" });
  assert.deepEqual(pendingOut, { ok: true, status: "pending", stage: "refreshing", provider: "alpha", account: "a@example.test" });
  assert.equal(pendingSvc.calls.length, 1, "waitSeconds 默认 0 只查询一次");

  // 无 stage 字段时 pending 只含 status
  const plainPending = makeService();
  plainPending.loginResult = (session) => { plainPending.calls.push(["loginResult", session]); return { status: "pending" }; };
  const plainOut = await callTool(toolsByService(plainPending).byName.get("magpie_login_status"), { session: "sess-p2", waitSeconds: 0 });
  assert.deepEqual(plainOut, { ok: true, status: "pending" });
  assert.equal(plainPending.calls.length, 1);
  // 非数字/负数 waitSeconds 按 0 处理
  const badWait = await callTool(toolsByService(makeService({ loginResult: () => ({ status: "pending" }) })).byName.get("magpie_login_status"), { session: "s", waitSeconds: "abc" });
  assert.deepEqual(badWait, { ok: true, status: "pending" });

  // 第一次 pending、第二次 ok：waitSeconds:1 会等待约 1 秒后返回 ok
  let polls = 0;
  const polling = makeService({
    loginResult: (session) => {
      polls += 1;
      return polls === 1 ? { status: "pending", stage: "refreshing" } : { status: "ok", provider: "alpha", account: "acct-1" };
    },
  });
  const startedAt = Date.now();
  const polled = await callTool(toolsByService(polling).byName.get("magpie_login_status"), { session: "sess-wait", waitSeconds: 1 });
  const elapsed = Date.now() - startedAt;
  assert.deepEqual(polled, { ok: true, status: "ok", provider: "alpha", account: "acct-1" });
  assert.equal(polls, 2, "轮询两次：pending 后再次查询得到 ok");
  assert.ok(elapsed >= 900, "每秒轮询一次，实际等待约 1 秒，实际 " + elapsed + "ms");

  // error 分支
  const errorSvc = makeService({ loginResult: () => ({ status: "error", error: "授权被拒绝" }) });
  const errorOut = await callTool(toolsByService(errorSvc).byName.get("magpie_login_status"), { session: "sess-e" });
  assert.deepEqual(errorOut, { ok: false, status: "error", error: "授权被拒绝" });
  const errorNoMsg = makeService({ loginResult: () => ({ status: "error" }) });
  const errorNoMsgOut = await callTool(toolsByService(errorNoMsg).byName.get("magpie_login_status"), { session: "sess-e2" });
  assert.deepEqual(errorNoMsgOut, { ok: false, status: "error", error: "登录失败" });

  // unknown 分支
  const unknownSvc = makeService({ loginResult: () => ({ status: "unknown" }) });
  const unknownOut = await callTool(toolsByService(unknownSvc).byName.get("magpie_login_status"), { session: "sess-u" });
  assert.deepEqual(unknownOut, { ok: false, status: "unknown", error: "登录会话已失效，请重新开始登录" });

  // loginResult 抛错 → error
  const throwSvc = makeService({ loginResult: () => { throw new Error("查询异常"); } });
  const throwOut = await callTool(toolsByService(throwSvc).byName.get("magpie_login_status"), { session: "sess-t" });
  assert.deepEqual(throwOut, { ok: false, status: "error", error: "查询异常" });

  // session 为空
  const blank = await callTool(toolsByService(makeService()).byName.get("magpie_login_status"), { session: "  " });
  assert.equal(blank.ok, false);
  assert.match(blank.error, /session 不能为空/);

  // 一直 pending：waitSeconds:1 等待约 1 秒后仍返回 pending（不当作失败）
  let stuckPolls = 0;
  const stuck = makeService();
  stuck.loginResult = () => { stuckPolls += 1; return { status: "pending", stage: "refreshing" }; };
  const stuckStartedAt = Date.now();
  const stuckOut = await callTool(toolsByService(stuck).byName.get("magpie_login_status"), { session: "sess-stuck", waitSeconds: 1 });
  assert.deepEqual(stuckOut, { ok: true, status: "pending" }, "等待超时仍 pending 只返回最简 pending");
  assert.equal(stuckPolls, 2, "等待 1 秒期间共查询两次");
  assert.ok(Date.now() - stuckStartedAt >= 900, "超时返回前确实等待了约 1 秒");
});

test("magpie_login_cancel：调用 loginCancel 并返回 { ok:true }；取消失败也返回 ok", async () => {
  const { byName, svc } = toolsByService(makeService());
  const out = await callTool(byName.get("magpie_login_cancel"), { session: "sess-1" });
  assert.deepEqual(out, { ok: true });
  assert.deepEqual(svc.calls, [["loginCancel", "sess-1"]]);

  const failSvc = makeService({ loginCancel: async () => { throw new Error("会话不存在"); } });
  const failed = await callTool(toolsByService(failSvc).byName.get("magpie_login_cancel"), { session: "sess-2" });
  assert.deepEqual(failed, { ok: true });

  const blank = await callTool(byName.get("magpie_login_cancel"), { session: "" });
  assert.equal(blank.ok, false);
  assert.match(blank.error, /session 不能为空/);
});

test("登录：loginNext / loginAuthorize / loginApiKey 抛错时返回 { ok:false, error }", async () => {
  const nextFail = makeService({ loginNext: async () => { throw new Error("提示读取失败"); } });
  const a = await callTool(toolsByService(nextFail).byName.get("magpie_login_start"), { provider: "alpha" });
  assert.deepEqual(a, { ok: false, error: "提示读取失败" });
  const authFail = makeService({ loginAuthorize: async () => { throw new Error("授权异常"); } });
  const b = await callTool(toolsByService(authFail).byName.get("magpie_login_start"), { provider: "alpha" });
  assert.deepEqual(b, { ok: false, error: "授权异常" });
  const keyFail = providerWithMethods(makeService({ loginApiKey: async () => { throw new Error("Key 写入异常"); } }), [{ id: "keyless", displayName: "Keyless", spec: "@vendor/keyless", routing: "quota", accounts: [], allModels: [], selectedModels: [], options: [], methods: [{ index: 0, type: "api", label: "免密钥", keyless: true, hasPrompts: false }] }]);
  const c = await callTool(toolsByService(keyFail).byName.get("magpie_login_start"), { provider: "keyless" });
  assert.deepEqual(c, { ok: false, error: "Key 写入异常" });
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
  assert.equal(armed.tools, 17);
  assert.equal(a.state.tools.length, 17);
  assert.equal(b.state.tools.length, 0, "其它会话不受影响");
  assert.ok(a.state.tools.every((t) => t.name.startsWith("magpie_")));
  assert.deepEqual(armedAiSessions(), ["sess-a"]);
  // 重复启用幂等
  const again = armAiSession("sess-a");
  assert.equal(again.ok, true);
  assert.equal(a.state.tools.length, 17);
  // 会话销毁自动释放
  state.emit("agent/disposed", { agent: a });
  assert.equal(a.state.disposed, 17);
  assert.deepEqual(armedAiSessions(), []);
  // 会话尚未创建时先挂起，agent/created 后再注册
  const pending = armAiSession("sess-late");
  assert.equal(pending.ok, true);
  assert.equal(pending.pending, true);
  assert.equal(pending.armed, false);
  const late = state.addAgent("sess-late");
  state.emit("agent/created", { agent: late });
  assert.equal(late.state.tools.length, 17);
  assert.deepEqual(armedAiSessions(), ["sess-late"]);
  // 手动释放
  assert.equal(disarmAiSession("sess-late").ok, true);
  assert.equal(late.state.disposed, 17);
  // 卸载插件：已启用的会话工具全部释放，之后不能再启用
  armAiSession("sess-a");
  assert.equal(a.state.tools.length, 34);
  dispose();
  assert.equal(a.state.disposed, 34);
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

test("/cuckoo 命令：只返回入口提示（不自动跳转）、状态、指南、open 与未知子命令", async () => {
  const svc = makeService();
  const run = (rawInput) => handleCuckooCommand({ rawInput }, () => svc);

  const menu = run("");
  assert.equal(menu.kind, "success");
  for (const s of ["/cuckoo start", "/cuckoo installed", "/cuckoo market", "/cuckoo status", "/cuckoo guide", "/cuckoo open <provider>", "快速开始", "订阅市场", "不会自动跳转页面"]) {
    assert.ok(menu.text.includes(s), "菜单包含 " + s);
  }
  assert.equal(run("help").kind, "success");

  // 导航类子命令只返回入口路径提示，不写任何导航信号、不切页。
  for (const [cmd, expected] of [["start", "快速开始"], ["快速开始", "快速开始"], ["connect", "快速开始"], ["installed", "已安装"], ["已安装", "已安装"], ["market", "订阅市场"], ["订阅市场", "订阅市场"]]) {
    const out = run(cmd);
    assert.equal(out.kind, "success", cmd);
    assert.ok(out.text.includes(expected), cmd + " 提示包含 " + expected);
    assert.ok(out.text.includes("不会自动跳转页面"), cmd + " 明确不跳转");
    assert.ok(out.text.includes("cuckoo 管理页"), cmd + " 给出管理页路径");
  }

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
  assert.ok(open.text.includes("详情入口"));
  assert.ok(open.text.includes("不会自动跳转页面"));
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

  // 不自动跳转：导航信号模块、路由与客户端导航接收器都已移除
  assert.equal(fs.existsSync(path.join(ROOT, "lib", "magpie", "ui-nav.js")), false, "宿主 ui-nav 模块已移除");
  assert.equal(fs.existsSync(path.join(ROOT, "src", "client", "magpieUiNav.ts")), false, "客户端导航接收器已移除");
  const routes = new Map();
  mountMagpieRoutes(
    (route, fn) => routes.set(route, fn),
    async (req) => { let raw = ""; for await (const c of req) raw += c; return raw ? JSON.parse(raw) : {}; },
    (res, status, body) => { res.result = { status, body }; },
    () => null,
  );
  assert.equal(routes.has("/cuckoo/magpie/ui-nav"), false, "不再暴露导航路由");
  assert.equal(routes.has("/cuckoo/magpie/ai-session"), true, "按会话启用工具路由仍在");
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
    assert.equal(out.body.tools, 17);
    assert.equal(agent.state.tools.length, 17);
    out = await call("GET", "/cuckoo/magpie/ai-session");
    assert.deepEqual(out.body.armed, ["sess-route"]);
    out = await call("POST", "/cuckoo/magpie/ai-session", { sessionId: "" });
    assert.equal(out.body.ok, false);
    assert.match(out.body.error, /缺少 sessionId/);
    out = await call("POST", "/cuckoo/magpie/ai-session", { sessionId: "sess-route", disarm: true });
    assert.equal(out.body.ok, true);
    assert.equal(agent.state.disposed, 17);
    // 未知会话先挂起，等 agent/created 后自动注册
    out = await call("POST", "/cuckoo/magpie/ai-session", { sessionId: "sess-future" });
    assert.equal(out.body.ok, true);
    assert.equal(out.body.pending, true);
    const future = state.addAgent("sess-future");
    state.emit("agent/created", { agent: future });
    assert.equal(future.state.tools.length, 17);
  } finally {
    dispose();
  }
});

/* ---------- client pure logic: ask AI & navigation receiver ---------- */

test("问 AI 提问构造：附带指南路径、写操作直接执行、登录链接与不索要凭据", () => {
  const prompt = buildAskAiPrompt("账号为什么在休息？");
  assert.match(prompt, /账号为什么在休息？/);
  assert.match(prompt, /magpie_guide/);
  assert.match(prompt, /docs[\\/]magpie-guide\.md/);
  assert.match(prompt, /直接调用/);
  assert.match(prompt, /magpie_market_search/);
  assert.match(prompt, /sort=hot/);
  assert.match(prompt, /Markdown 链接/);
  assert.match(prompt, /magpie_login_start/);
  assert.match(prompt, /magpie_login_status/);
  assert.match(prompt, /侧栏浏览器/);
  assert.match(prompt, /不要向我索要密码/);
  assert.doesNotMatch(prompt, /confirmToken|预览|取得明确同意/);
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
  globalThis.fetch = async (url, init) => { fetchCalls.push({ url: String(url), body: JSON.parse(init.body) }); return { ok: true, json: async () => ({ ok: true, armed: true, tools: 17 }) }; };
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

test("客户端不再轮询导航、不提供自动切页能力", () => {
  const entry = fs.readFileSync(path.join(ROOT, "src", "client", "entry.tsx"), "utf8");
  const page = fs.readFileSync(path.join(ROOT, "src", "client", "CuckooPage.tsx"), "utf8");
  const view = fs.readFileSync(path.join(ROOT, "src", "client", "MagpieView.tsx"), "utf8");
  for (const [name, text] of [["entry.tsx", entry], ["CuckooPage.tsx", page], ["MagpieView.tsx", view]]) {
    assert.doesNotMatch(text, /magpieUiNav|subscribeUiNav|startUiNavPolling|pollUiNavNow|requestUiNav|getUiNavRequest/, name + " 不再有导航轮询/订阅");
  }
  assert.doesNotMatch(entry, /commandUi/, "entry 不再监听 /cuckoo 命令去触发导航");
  assert.doesNotMatch(page, /magpieFocus|setMagpieFocus/, "CuckooPage 不再保存 AI 导航目标");
  assert.doesNotMatch(view, /UiNavRequest|pendingFocusTabRef|appliedFocusRef/, "MagpieView 不再消费 AI 导航 focus");
  // 提问文本不再要求 AI 使用 magpie_open 带用户跳页
  const prompt = buildAskAiPrompt("帮我安装 workbuddy 插件");
  assert.doesNotMatch(prompt, /magpie_open/);
  assert.match(prompt, /不要自动跳转页面/);
  assert.match(prompt, /cuckoo 管理页/);
});

test("「不会用？问 AI」入口文案与显眼样式：primary/lg 胶囊按钮 + 主题 token 覆盖", () => {
  const ask = fs.readFileSync(path.join(ROOT, "src", "client", "AskAi.tsx"), "utf8");
  assert.ok(ask.includes("label = '不会用？问 AI'"), "按钮默认文案为「不会用？问 AI」");
  assert.ok(ask.includes('variant="primary"'), "按钮使用 primary 变体");
  assert.ok(ask.includes('size="lg"'), "按钮使用 lg 尺寸");
  assert.ok(ask.includes('className="cuckoo-ask-ai"'), "按钮带 cuckoo-ask-ai 强调类");
  assert.ok(ask.includes('title="不会用？问 AI 关于 Magpie"'), "弹窗标题同步新文案");
  assert.ok(!ask.includes("ChatBubbleLeftRightIcon"), "不再用旧的次级对话气泡图标");
  const css = fs.readFileSync(path.join(ROOT, "src", "client", "cuckoo.css"), "utf8");
  assert.match(css, /\.cuckoo-root \.cuckoo-page-head-actions \.cuckoo-ask-ai \{/, "有主入口按钮样式");
  assert.ok(css.includes("background-color: var(--color-accent) !important"), "实心强调色底（走主题 token）");
  assert.ok(css.includes("color: var(--color-on-accent) !important"), "强调色上的文字色（走主题 token）");
  assert.ok(css.includes("font-size: var(--font-size-lg) !important"), "字号比普通按钮大一档");
  assert.ok(css.includes("border-radius: var(--radius-full) !important"), "胶囊圆角");
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css.slice(css.indexOf(".cuckoo-ask-ai") - 600, css.indexOf(".cuckoo-ask-ai") + 1200)), "新增样式不写具体色值");
});

/* ---------- fillDraft 健壮性（P1-1）：shell 未就绪、blocked/preserved、phase、setDraft 回退 ---------- */

/** 跑一次 askAi 直到 fillDraft：mock fetch 成功，返回 { result, elapsed }。 */
async function runAskAiWithConversation(conversation, extra = {}) {
  resetAskAiHostForTests();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true, armed: true, tools: 17 }) });
  try {
    const opened = [];
    setAskAiServicesForTests({
      uiWorkspace: { selection: { getSnapshot: () => ({ sessionId: "" }) }, openSession: (id) => opened.push(id) },
      sessions: { create: async () => "sess-fill" },
      workspaces: { list: { getSnapshot: () => ({ items: [] }) } },
      conversation,
      ...extra,
    });
    const startedAt = Date.now();
    const result = await askAi("模型为什么没出现？");
    return { result, elapsed: Date.now() - startedAt, opened };
  } finally {
    globalThis.fetch = realFetch;
    resetAskAiHostForTests();
  }
}

test("fillDraft：shell 前 N 次抛 resolved no binding，之后可用 → 成功填入并聚焦（不提交）", async () => {
  let shellCalls = 0;
  let draft = "";
  let focused = 0;
  let inits = 0;
  const { result, elapsed, opened } = await runAskAiWithConversation({
    input: {
      shell: (id) => {
        shellCalls += 1;
        if (shellCalls <= 5) throw new Error('conversation.input: session "' + id + '" resolved no binding');
        return {
          snapshot: { phase: "plain", get draft() { return draft; } },
          requestDraftInitialization: (o) => { inits += 1; if (o.whenDraftExists === "replace") draft = o.prompt; return "applied"; },
          focus: () => { focused += 1; },
        };
      },
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.mode, "draft");
  assert.equal(result.sessionId, "sess-fill");
  assert.equal(shellCalls, 6, "前 5 次 no binding 被重试，第 6 次成功");
  assert.equal(inits, 1);
  assert.match(draft, /模型为什么没出现/);
  assert.equal(focused, 1, "填入后聚焦一次");
  assert.deepEqual(opened, ["sess-fill"]);
  assert.ok(elapsed < 1500, "等待 binding 约 5×100ms，明显小于 2 秒上限，实际 " + elapsed + "ms");
});

test("fillDraft：requestDraftInitialization 返回 blocked 一次后成功 → 成功；连续 blocked 快速失败（< 1s）", async () => {
  // blocked 一次后 applied
  let attempts = 0;
  let draft = "";
  let focused = 0;
  const once = await runAskAiWithConversation({
    input: {
      shell: () => ({
        snapshot: { phase: "plain" },
        requestDraftInitialization: (o) => {
          attempts += 1;
          if (attempts === 1) return "blocked";
          draft = o.prompt;
          return "applied";
        },
        focus: () => { focused += 1; },
      }),
    },
  });
  assert.equal(once.result.ok, true);
  assert.equal(once.result.mode, "draft");
  assert.equal(attempts, 2, "blocked 后重试一次成功");
  assert.match(draft, /模型为什么没出现/);
  assert.equal(focused, 1);

  // 连续 blocked：最多重试 3 次后快速失败，不傻等 2 秒
  let blockedCalls = 0;
  const alwaysBlocked = await runAskAiWithConversation({
    input: {
      shell: () => ({
        snapshot: { phase: "plain" },
        requestDraftInitialization: () => { blockedCalls += 1; return "blocked"; },
        focus: () => { throw new Error("blocked 时不应聚焦"); },
      }),
    },
  });
  assert.equal(alwaysBlocked.result.ok, false);
  assert.equal(alwaysBlocked.result.mode, "unavailable");
  assert.equal(alwaysBlocked.result.sessionId, "sess-fill");
  assert.match(alwaysBlocked.result.message, /输入框没有就绪/);
  assert.equal(blockedCalls, 4, "首次 + 最多 3 次重试 = 4 次调用");
  assert.ok(alwaysBlocked.elapsed < 1000, "连续 blocked 快速失败，实际 " + alwaysBlocked.elapsed + "ms");

  // preserved（replace 下不应出现）：按失败重试并快速失败
  let preservedCalls = 0;
  const preserved = await runAskAiWithConversation({
    input: {
      shell: () => ({
        snapshot: { phase: "plain" },
        requestDraftInitialization: () => { preservedCalls += 1; return "preserved"; },
        focus: () => { throw new Error("preserved 时不应聚焦"); },
      }),
    },
  });
  assert.equal(preserved.result.ok, false);
  assert.equal(preserved.result.mode, "unavailable");
  assert.equal(preservedCalls, 4, "preserved 同样首次 + 最多 3 次重试");
  assert.ok(preserved.elapsed < 1000, "preserved 快速失败，实际 " + preserved.elapsed + "ms");

  // 旧实现/无返回值：'replaced' / 'ok' / undefined 都视为成功
  for (const legacy of ["replaced", "ok", undefined]) {
    let legacyDraft = "";
    let legacyFocused = 0;
    const out = await runAskAiWithConversation({
      input: {
        shell: () => ({
          snapshot: { phase: "plain" },
          requestDraftInitialization: (o) => { legacyDraft = o.prompt; return legacy; },
          focus: () => { legacyFocused += 1; },
        }),
      },
    });
    assert.equal(out.result.ok, true, "旧返回值 " + String(legacy) + " 视为成功");
    assert.equal(out.result.mode, "draft");
    assert.match(legacyDraft, /模型为什么没出现/);
    assert.equal(legacyFocused, 1);
  }
});

test("fillDraft：phase 为 submitting/sending/adjudicating 时等待，回落到 plain/claimed 后成功", async () => {
  // submitting 3 次 → plain
  let phase = "submitting";
  let phaseReads = 0;
  let initDuringFrozen = 0;
  let draft = "";
  let focused = 0;
  const submitting = await runAskAiWithConversation({
    input: {
      shell: () => ({
        get snapshot() {
          phaseReads += 1;
          if (phaseReads > 3) phase = "plain";
          return { phase };
        },
        requestDraftInitialization: (o) => { initDuringFrozen += 1; draft = o.prompt; return "applied"; },
        focus: () => { focused += 1; },
      }),
    },
  });
  assert.equal(submitting.result.ok, true);
  assert.equal(submitting.result.mode, "draft");
  assert.equal(initDuringFrozen, 1, "只在 phase 可写后调用一次 requestDraftInitialization");
  assert.match(draft, /模型为什么没出现/);
  assert.equal(focused, 1);
  assert.ok(submitting.elapsed >= 250, "等待了约 3×100ms，实际 " + submitting.elapsed + "ms");

  // sending → claimed 也可写；未知新 phase 不会无限等，回落后成功
  const phases = ["sending", "adjudicating", "future-phase", "claimed"];
  let reads = 0;
  let draft2 = "";
  const other = await runAskAiWithConversation({
    input: {
      shell: () => ({
        get snapshot() { reads += 1; return { phase: phases[Math.min(reads - 1, phases.length - 1)] }; },
        requestDraftInitialization: (o) => { draft2 = o.prompt; return "applied"; },
        focus: () => {},
      }),
    },
  });
  assert.equal(other.result.ok, true);
  assert.equal(other.result.mode, "draft");
  assert.match(draft2, /模型为什么没出现/);
  assert.ok(other.elapsed >= 250 && other.elapsed < 1500, "等待回落约 3×100ms，实际 " + other.elapsed + "ms");

  // 一直停留在 submitting：不会误写草稿，等满 20 次（约 2 秒）后失败
  let stuckReads = 0;
  let stuckInit = 0;
  const stuck = await runAskAiWithConversation({
    input: {
      shell: () => ({
        snapshot: { phase: "submitting" },
        requestDraftInitialization: () => { stuckInit += 1; return "applied"; },
        focus: () => {},
      }),
    },
  });
  assert.equal(stuck.result.ok, false);
  assert.equal(stuck.result.mode, "unavailable");
  assert.equal(stuckInit, 0, "submitting 期间不写入草稿");
  assert.ok(stuck.elapsed >= 1700 && stuck.elapsed < 2800, "总等待上限收紧到约 2 秒（20×100ms），实际 " + stuck.elapsed + "ms");
});

test("fillDraft：requestDraftInitialization 不存在时回退 shell.actions.setDraft(prompt) 并聚焦", async () => {
  let draft = "";
  let focused = 0;
  const submitted = [];
  const { result, elapsed } = await runAskAiWithConversation({
    input: {
      shell: () => ({
        snapshot: { phase: "plain" },
        actions: { setDraft: (t) => { draft = t; }, submit: (t) => submitted.push(t) },
        focus: () => { focused += 1; },
      }),
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.mode, "draft");
  assert.match(draft, /模型为什么没出现/);
  assert.match(draft, /magpie_guide/);
  assert.equal(focused, 1);
  assert.deepEqual(submitted, [], "回退 setDraft 也不自动提交");
  assert.ok(elapsed < 500, "回退立即成功，实际 " + elapsed + "ms");
});

/* ---------- copyFallback 事件广播（P2-2） ---------- */

/** 临时替换 globalThis.window / navigator，跑完恢复。 */
async function withBrowserGlobals({ clipboard, dispatch }, fn) {
  const realWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const realNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "window", { configurable: true, value: dispatch ? { dispatchEvent: dispatch } : undefined });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: clipboard ? { clipboard } : {} });
  try {
    return await fn();
  } finally {
    if (realWindow) Object.defineProperty(globalThis, "window", realWindow);
    else delete globalThis.window;
    if (realNavigator) Object.defineProperty(globalThis, "navigator", realNavigator);
    else delete globalThis.navigator;
  }
}

test("copyFallback：剪贴板成功时仍广播一次 cuckoo:ask-ai（events===1、mode==='clipboard'）", async () => {
  resetAskAiHostForTests();
  const events = [];
  let copied = "";
  const result = await withBrowserGlobals({
    clipboard: { writeText: async (t) => { copied = t; } },
    dispatch: (e) => { events.push(e); },
  }, async () => {
    setAskAiServicesForTests({});
    return askAi("怎么接入新服务？");
  });
  resetAskAiHostForTests();
  assert.equal(result.ok, true);
  assert.equal(result.mode, "clipboard");
  assert.match(result.message, /已把提问复制到剪贴板/);
  assert.match(result.message, /当前环境没有可用的对话入口/);
  assert.match(copied, /怎么接入新服务/);
  assert.equal(events.length, 1, "剪贴板成功也广播一次事件");
  assert.equal(events[0].type, ASK_AI_EVENT);
  assert.equal(events[0].type, "cuckoo:ask-ai");
  assert.equal(events[0].detail.question, "怎么接入新服务？");
  assert.match(events[0].detail.prompt, /怎么接入新服务/);
  assert.match(events[0].detail.prompt, /magpie_guide/);
});

test("copyFallback：剪贴板不可用时广播一次 cuckoo:ask-ai（events===1、mode==='unavailable'）；广播抛错不影响返回值", async () => {
  resetAskAiHostForTests();
  // 没有 navigator.clipboard
  const events = [];
  const noClipboard = await withBrowserGlobals({
    clipboard: undefined,
    dispatch: (e) => { events.push(e); },
  }, async () => {
    setAskAiServicesForTests({});
    return askAi("账号为什么在休息？");
  });
  assert.equal(noClipboard.ok, false);
  assert.equal(noClipboard.mode, "unavailable");
  assert.match(noClipboard.message, /请打开 DSH 对话/);
  assert.equal(events.length, 1, "剪贴板不可用也广播一次事件");
  assert.equal(events[0].type, ASK_AI_EVENT);
  assert.equal(events[0].detail.question, "账号为什么在休息？");
  assert.match(events[0].detail.prompt, /账号为什么在休息/);

  // clipboard.writeText 抛错 → 同样走 unavailable + 广播一次
  const events2 = [];
  const writeFails = await withBrowserGlobals({
    clipboard: { writeText: async () => { throw new Error("剪贴板被拒绝"); } },
    dispatch: (e) => { events2.push(e); },
  }, async () => {
    setAskAiServicesForTests({});
    return askAi("额度上限怎么改？");
  });
  assert.equal(writeFails.ok, false);
  assert.equal(writeFails.mode, "unavailable");
  assert.equal(events2.length, 1);
  assert.equal(events2[0].type, ASK_AI_EVENT);

  // dispatchEvent 抛错不能影响返回值（剪贴板成功与失败两种情况）
  const throwDispatch = () => { throw new Error("监听器异常"); };
  const clipboardOk = await withBrowserGlobals({
    clipboard: { writeText: async () => {} },
    dispatch: throwDispatch,
  }, async () => {
    setAskAiServicesForTests({});
    return askAi("怎么更新已安装的插件？");
  });
  assert.equal(clipboardOk.ok, true);
  assert.equal(clipboardOk.mode, "clipboard");
  const clipboardBad = await withBrowserGlobals({
    clipboard: undefined,
    dispatch: throwDispatch,
  }, async () => {
    setAskAiServicesForTests({});
    return askAi("怎么更新已安装的插件？");
  });
  assert.equal(clipboardBad.ok, false);
  assert.equal(clipboardBad.mode, "unavailable");
  resetAskAiHostForTests();
});

/* ---------- AskAi 弹窗 store（P2-3） ---------- */

test("AskAi 弹窗 store：closeAskAi 复位 open/busy/draft/feedback/feedbackTone，不残留到下次打开", () => {
  resetAskAiDialogForTests();
  try {
    openAskAi("怎么接入新服务？");
    let st = getAskAiDialogState();
    assert.equal(st.open, true);
    assert.equal(st.draft, "怎么接入新服务？");
    assert.equal(st.busy, false);
    assert.equal(st.feedback, "");
    assert.equal(st.feedbackTone, "success");

    // 模拟提交中 → 成功反馈
    setAskAiDialogState({ busy: true, progress: "正在打开新对话并写入提问…", feedback: "" });
    st = getAskAiDialogState();
    assert.equal(st.busy, true);
    assert.equal(st.progress, "正在打开新对话并写入提问…");
    setAskAiDialogState({ busy: false, progress: "", feedback: "已在新对话中填好提问，点击发送即可。", feedbackTone: "warning" });
    st = getAskAiDialogState();
    assert.equal(st.feedback, "已在新对话中填好提问，点击发送即可。");
    assert.equal(st.feedbackTone, "warning");

    // 关闭：全部复位
    closeAskAi();
    st = getAskAiDialogState();
    assert.equal(st.open, false, "关闭后 open=false");
    assert.equal(st.busy, false, "关闭后 busy=false");
    assert.equal(st.progress, "", "关闭后 progress 清空");
    assert.equal(st.feedback, "", "关闭后 feedback 清空");
    assert.equal(st.feedbackTone, "success", "关闭后 feedbackTone 复位 success");
    assert.equal(st.draft, "", "关闭后 draft 清空");

    // 再次打开：不带上一次的问题与反馈
    openAskAi();
    st = getAskAiDialogState();
    assert.equal(st.open, true);
    assert.equal(st.draft, "");
    assert.equal(st.feedback, "");
    assert.equal(st.feedbackTone, "success");

    // 再次模拟带反馈的打开/关闭：draft 与 feedback 都不残留
    openAskAi("问题 A");
    setAskAiDialogState({ feedback: "失败提示", feedbackTone: "warning" });
    closeAskAi();
    assert.equal(getAskAiDialogState().open, false);
    assert.equal(getAskAiDialogState().draft, "");
    assert.equal(getAskAiDialogState().feedback, "");
    assert.equal(getAskAiDialogState().feedbackTone, "success");
  } finally {
    resetAskAiDialogForTests();
  }
});

/* ---------- currentSessionId 兜底（P2-4） ---------- */

test("currentSessionId 兜底：sessions.list 无 current 时按 byId 最近更新的会话匹配工作区；无 byId 回退 current", async () => {
  resetAskAiHostForTests();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true, armed: true, tools: 17 }) });
  try {
    const created = [];
    const shell = {
      snapshot: { phase: "plain" },
      requestDraftInitialization: (o) => { if (o.whenDraftExists === "replace") {} return "applied"; },
      focus: () => {},
    };
    const workspaces = { list: { getSnapshot: () => ({ items: [
      { workspaceId: "ws-a", sessionIds: ["sess-a"] },
      { workspaceId: "ws-b", sessionIds: ["sess-b"] },
    ] }) } };

    // 1) 真实 DSH 形状：SessionListState 没有 current，只有 ids/byId/phase/projectionsBySession
    setAskAiServicesForTests({
      uiWorkspace: { selection: { getSnapshot: () => ({}) }, openSession: () => {} },
      sessions: {
        list: { getSnapshot: () => ({ ids: ["sess-a", "sess-b"], byId: {
          "sess-a": { id: "sess-a", updatedAt: 1000, running: false, blank: false },
          "sess-b": { id: "sess-b", updatedAt: 3000, running: false, blank: false },
        }, phase: "ready", projectionsBySession: {} }) },
        create: async (opts) => { created.push(opts); return "sess-new"; },
      },
      workspaces,
      conversation: { input: { shell: () => shell } },
    });
    const byIdResult = await askAi("模型为什么没出现？");
    assert.equal(byIdResult.ok, true);
    assert.deepEqual(created[0], { workspaceId: "ws-b" }, "取 byId 里 updatedAt 最新的会话所在工作区");

    // 2) byId 是 Map 且行里用 sessionId（旧结构）也能取到
    created.length = 0;
    setAskAiServicesForTests({
      uiWorkspace: { selection: { getSnapshot: () => ({ sessionId: "" }) }, openSession: () => {} },
      sessions: {
        list: { getSnapshot: () => ({ ids: ["sess-a", "sess-b"], byId: new Map([
          ["sess-a", { sessionId: "sess-a", lastActivityAt: 9000 }],
          ["sess-b", { sessionId: "sess-b", lastActivityAt: 2000 }],
        ]) }) },
        create: async (opts) => { created.push(opts); return "sess-new"; },
      },
      workspaces,
      conversation: { input: { shell: () => shell } },
    });
    await askAi("模型为什么没出现？");
    assert.deepEqual(created[0], { workspaceId: "ws-a" }, "Map 形式 byId 也能按最近活跃时间匹配");

    // 3) 没有 byId 时兼容旧宿主/测试替身的 current 字段
    created.length = 0;
    setAskAiServicesForTests({
      uiWorkspace: { selection: { getSnapshot: () => ({ sessionId: "" }) }, openSession: () => {} },
      sessions: {
        list: { getSnapshot: () => ({ current: "sess-a" }) },
        create: async (opts) => { created.push(opts); return "sess-new"; },
      },
      workspaces,
      conversation: { input: { shell: () => shell } },
    });
    await askAi("模型为什么没出现？");
    assert.deepEqual(created[0], { workspaceId: "ws-a" }, "无 byId 时回退 current 字段");

    // 4) uiWorkspace.selection 可用时优先用它，不受 byId 影响
    created.length = 0;
    setAskAiServicesForTests({
      uiWorkspace: { selection: { getSnapshot: () => ({ sessionId: "sess-b" }) }, openSession: () => {} },
      sessions: {
        list: { getSnapshot: () => ({ byId: { "sess-a": { id: "sess-a", updatedAt: 99999 } } }) },
        create: async (opts) => { created.push(opts); return "sess-new"; },
      },
      workspaces,
      conversation: { input: { shell: () => shell } },
    });
    await askAi("模型为什么没出现？");
    assert.deepEqual(created[0], { workspaceId: "ws-b" }, "uiWorkspace.selection 优先");

    // 5) 都读不到时回退第一个工作区，不报错
    created.length = 0;
    setAskAiServicesForTests({
      uiWorkspace: { selection: { getSnapshot: () => ({}) }, openSession: () => {} },
      sessions: {
        list: { getSnapshot: () => ({ ids: [], byId: {}, phase: "pending", projectionsBySession: {} }) },
        create: async (opts) => { created.push(opts); return "sess-new"; },
      },
      workspaces,
      conversation: { input: { shell: () => shell } },
    });
    const fallbackResult = await askAi("模型为什么没出现？");
    assert.equal(fallbackResult.ok, true);
    assert.deepEqual(created[0], { workspaceId: "ws-a" }, "读不到当前会话时回退 items[0]");
  } finally {
    globalThis.fetch = realFetch;
    resetAskAiHostForTests();
  }
});

test("AskAi.tsx 源码：弹窗状态来自 magpieAskAi store，busy 期间显示「正在打开新对话并写入提问…」进度文案", () => {
  const ask = fs.readFileSync(path.join(ROOT, "src", "client", "AskAi.tsx"), "utf8");
  const bridge = fs.readFileSync(path.join(ROOT, "src", "client", "magpieAskAi.ts"), "utf8");
  assert.ok(ask.includes("openAskAi, closeAskAi, getAskAiDialogState, subscribeAskAiDialog, setAskAiDialogState, resetAskAiDialogForTests"), "AskAi 复用 magpieAskAi 的弹窗 store");
  assert.ok(!ask.includes("let state: AskAiDialogState"), "不再在 AskAi.tsx 里重复维护一份 state");
  assert.ok(ask.includes("DEFAULT_PROGRESS = '正在打开新对话并写入提问…'"), "默认进度文案明确");
  assert.ok(ask.includes("onProgress"), "askAi 进度回调接到弹窗 store");
  assert.ok(ask.includes('status="info"'), "busy 期间用 info Banner 显示进度");
  assert.ok(ask.includes("isDisabled={s.busy}"), "busy 期间输入框与快捷问题不可编辑");
  assert.ok(bridge.includes("export function closeAskAi"), "closeAskAi 由 store 统一提供");
  assert.ok(/closeAskAi\(\)[\s\S]{0,200}feedback: ''[\s\S]{0,120}draft: ''/.test(bridge), "closeAskAi 同时重置 feedback 与 draft");
  assert.ok(bridge.includes("broadcastAskAi(question, prompt)"), "copyFallback 无论剪贴板成败都广播事件");
  assert.ok(bridge.includes("'applied'") && bridge.includes("'preserved'") && bridge.includes("'blocked'"), "按真实 DraftInitializationResult 枚举处理");
});
