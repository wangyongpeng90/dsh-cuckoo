// Magpie 市场并入 npm 搜索源（见 docs/requirements/261231-4plvqy-magpie-market-npm-search.md）：
// - 只发 npm 的 magpie 订阅插件（magpieOnNPM）并入市场 items，source = "third"；
// - 去重（registry/tagged 已有的包名不重复）、过滤非 provider 插件、字段与现有条目同形；
// - npm 失败/超时只记 errors，不影响 registry + tagged；
// - keywords:pi-package 等限定符回退纯文本（npmmirror 不支持限定符）；
// - 分页/上限、force 与缓存命中、providerCatalogEntries 排除 toolKind: true。
// 全部用桩 fetch + 临时 DSH_CUCKOO_DATA，不真实打网络、不写 ~/.dsh。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "cuckoo-market-npm-"));
process.env.DSH_CUCKOO_DATA = tmpData;
after(() => { fs.rmSync(tmpData, { recursive: true, force: true }); });

const {
  getMarket,
  providerCatalogEntries,
  isProviderNpmPackage,
  npmListing,
  mergeNpmListings,
  fetchNpmMagpiePackages,
  searchNpmPackages,
  plainKeywords,
  NPMMIRROR,
} = await import("../lib/magpie/market.js");
const { registryCachePath } = await import("../lib/magpie/store.js");

const REGISTRY_URL = "https://raw.githubusercontent.com/magpie-community/plugins/main/registry.json";
const TAGGED_URL = "https://usemagpie.ai/api/plugins/tagged";
const STATS_URL = "https://usemagpie.ai/api/plugins/stats";
const NPM_SEARCH = "https://registry.npmjs.org/-/v1/search";

function jsonResponse(status, body) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const now = Date.now();
const TAGGED = {
  version: 1,
  generated: new Date(now - 60 * 1000).toISOString(),
  plugins: [
    { spec: "magpie-croli-free", repo: "a/croli-free", package: "magpie-croli-free", owner: "a", stars: 10, description: "croli free", name: "Croli Free" },
    { spec: "github:org/tool-provider", repo: "org/tool-provider", package: "magpie-tagged-provider", owner: "org", stars: 5, description: "tagged provider", name: "Tagged Provider" },
    // toolKind 为 true：只有工具，不是 provider 插件，必须排除
    { spec: "magpie-search-mix", repo: "b/search-mix", package: "magpie-search-mix", owner: "b", stars: 99, description: "search tools", name: "Search Mix", toolKind: true },
    { spec: "github:org/tool-kind-github", repo: "org/tool-kind-github", package: "@org/magpie-tools", owner: "org", stars: 3, description: "tools", name: "Tools", toolKind: true },
    // kind 的旧写法同样排除
    { spec: "magpie-page-x", repo: "c/page-x", package: "magpie-page-x", owner: "c", stars: 2, kind: "page" },
  ],
};
const REGISTRY = {
  plugins: [
    { package: "magpie-croli-free", name: "Croli Free", providers: ["croli-free"], community: true, summary: { zh: "Croli 免费", en: "Croli free" } },
    { package: "@magpie-community/opencode-raccoon-auth", name: "Raccoon", providers: ["raccoon"], community: true, summary: { zh: "小浣熊", en: "Raccoon" } },
    { package: "registry-extra", name: "Extra", providers: ["extra"], community: true },
    { package: "kind-page", name: "Page", kind: "page", community: true },
  ],
};
const STATS = { plugins: { "magpie-croli-free": { users: 100, likes: 5 }, "@magpie-community/opencode-raccoon-auth": { users: 50, likes: 2 } } };

function npmObj(name, { version = "1.0.0", description = "", keywords = [], license = "MIT", publisher = "alice", repository = "", homepage = "", weekly = 0 } = {}) {
  return { package: { name, version, description, keywords, license, publisher: { username: publisher }, links: { repository, homepage } }, downloads: { weekly } };
}

/** 按 text/size/from 构造 npm 搜索响应；packages 为全部匹配包。 */
function npmSearchResponse(packages, url) {
  const u = new URL(url);
  const from = Number(u.searchParams.get("from") || 0);
  const size = Number(u.searchParams.get("size") || 20);
  const slice = packages.slice(from, from + size);
  return jsonResponse(200, { total: packages.length, objects: slice });
}

const NPM_PACKAGES = [
  // 只发 npm 的 provider 插件：croli 多出来的就是它
  npmObj("magpie-croli-forge", { version: "1.0.0", description: "Croli free models for magpie / Agent2API", keywords: ["magpie", "magpie-plugin", "croli", "provider", "free-models"], repository: "https://github.com/acme/croli-forge", weekly: 97 }),
  npmObj("magpie-qwenwork-forge", { version: "0.2.0", description: "QwenWork provider plugin for magpie", keywords: ["magpie-plugin", "opencode", "opencode-plugin", "qwenwork", "provider"], weekly: 139 }),
  // 已存在于 registry / tagged：不应重复
  npmObj("magpie-croli-free", { version: "0.6.3", description: "Croli 免费路由", keywords: ["magpie", "magpie-plugin", "provider"] }),
  npmObj("@magpie-community/opencode-raccoon-auth", { version: "0.1.46", description: "Raccoon", keywords: ["magpie", "provider"] }),
  npmObj("Magpie-Tagged-Provider", { version: "1.0.0", description: "dup of tagged by case", keywords: ["magpie", "provider"] }),
  // 非 provider 插件：应被过滤
  npmObj("magpie-council-plugin", { description: "Native Magpie sidebar page", keywords: ["magpie", "magpie-plugin", "magpie-page", "mcp"] }),
  npmObj("magpie-proxylane", { description: "Static IP per account", keywords: ["magpie", "magpie-plugin", "magpie-page", "proxy"] }),
  npmObj("magpie-search-mix", { description: "Asks two search APIs", keywords: ["magpie", "magpie-plugin", "magpie-tools", "search"] }),
  npmObj("dsh-magpie-quota", { description: "Show Magpie quota in DSH", keywords: ["dsh", "dsh-plugin", "magpie", "quota"] }),
  npmObj("magpie", { description: "Simple persistence for rapid prototyping", keywords: ["db", "database"] }),
  // 不带 magpie 的包（npm 搜索不应收）
  npmObj("croli-unrelated", { description: "something else", keywords: ["provider"] }),
];

/** 桩 fetch：路由 registry / tagged / stats / npm 搜索 / npm 包详情。overrides 可覆盖某个 URL 片段。 */
function makeFetch(overrides = {}) {
  const calls = [];
  const fn = async (url, init) => {
    const u = String(url);
    calls.push(u);
    for (const [pattern, handler] of Object.entries(overrides)) {
      if (u.includes(pattern)) return typeof handler === "function" ? handler(u, init) : handler;
    }
    if (u === REGISTRY_URL) return jsonResponse(200, REGISTRY);
    if (u === TAGGED_URL) return jsonResponse(200, TAGGED);
    if (u === STATS_URL) return jsonResponse(200, STATS);
    if (u.startsWith(NPM_SEARCH)) return npmSearchResponse(NPM_PACKAGES, u);
    if (!u.includes("/-/v1/search") && (u.startsWith("https://registry.npmjs.org/") || u.startsWith("https://registry.npmmirror.com/"))) {
      return jsonResponse(200, { "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": { description: "Croli free models", license: "MIT" } }, readme: "# magpie-croli-forge", time: { modified: new Date(now).toISOString() } });
    }
    return jsonResponse(404, { error: "Not found" });
  };
  fn.calls = calls;
  return fn;
}

function clearCache() { try { fs.rmSync(registryCachePath(), { force: true }); } catch (_) { /* ignore */ } }
function readCache() { return JSON.parse(fs.readFileSync(registryCachePath(), "utf8")); }

async function withFetch(fetchImpl, fn) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try { return await fn(); } finally { globalThis.fetch = realFetch; }
}

/* ---------- 1. 纯逻辑：npm-only 包判定与条目字段 ---------- */
test("isProviderNpmPackage：只发 npm 的 provider/auth 包保留，page/agent/tools/其他生态/无关包过滤", () => {
  const pkg = (name, keywords, description = "") => ({ package: name, keywords, description });
  assert.equal(isProviderNpmPackage(pkg("magpie-croli-forge", ["magpie", "magpie-plugin", "croli", "provider"], "Croli free models for magpie")), true);
  assert.equal(isProviderNpmPackage(pkg("magpie-raccoon-auth", ["magpie", "raccoon"], "magpie provider plugin: Raccoon")), true);
  assert.equal(isProviderNpmPackage(pkg("magpie-vanora", [], "Sign in to Vanora in Magpie without copying API keys")), true);
  assert.equal(isProviderNpmPackage(pkg("magpie-council-plugin", ["magpie", "magpie-plugin", "magpie-page"], "sidebar page")), false, "magpie-page 页面插件不收");
  assert.equal(isProviderNpmPackage(pkg("magpie-proxylane", ["magpie", "magpie-plugin", "magpie-page"], "static ip")), false);
  assert.equal(isProviderNpmPackage(pkg("magpie-search-mix", ["magpie", "magpie-tools"], "search tools")), false, "magpie-tools 工具插件不收");
  assert.equal(isProviderNpmPackage(pkg("magpie-agent-x", ["magpie", "magpie-agent"], "agent plugin")), false, "magpie-agent 不收");
  assert.equal(isProviderNpmPackage(pkg("dsh-magpie-quota", ["dsh", "dsh-plugin", "magpie"], "quota in DSH")), false, "其他生态插件不收");
  assert.equal(isProviderNpmPackage(pkg("magpie", ["db", "database"], "Simple persistence")), false, "无关包不收");
  // 页面插件但明确带 provider 关键词：按 provider 收（有页面 + provider 的混合插件）
  assert.equal(isProviderNpmPackage(pkg("@fish-under-sea/magpie-neartoken", ["magpie", "magpie-provider", "magpie-page"], "provider and page")), true);
});

test("npmListing：与市场条目同形，source=third、installSpec=包名、summary 用简介、npm 字段齐全", () => {
  const item = npmListing({ package: "magpie-croli-forge", version: "1.0.0", description: "Croli free models", keywords: ["magpie"], license: "MIT", publisher: "fuzy_npm", homepage: "", repository: "https://github.com/acme/croli-forge", weekly: 97 });
  assert.equal(item.package, "magpie-croli-forge");
  assert.equal(item.name, "magpie-croli-forge");
  assert.equal(item.source, "third");
  assert.equal(item.installSpec, "magpie-croli-forge");
  assert.equal(item.version, "1.0.0");
  assert.deepEqual(item.summary, { en: "Croli free models", zh: "Croli free models" });
  assert.deepEqual(item.npm, { version: "1.0.0", repository: "https://github.com/acme/croli-forge", license: "MIT", weekly: 97, publisher: "fuzy_npm" });
  assert.equal(item.github, null);
  assert.equal(item.community, false);
  assert.equal(item.iconUrl, "");
  assert.deepEqual(item.providers, []);
  assert.equal(item.users, 0);
  assert.equal(item.likes, 0);
});

/* ---------- 2. getMarket：npm 并入、去重、过滤、字段、搜 croli 能多出 npm-only 包 ---------- */
test("getMarket：npm-only 的 magpie 订阅插件并入 items；registry/tagged 已有的不重复；非 provider 被过滤", async () => {
  clearCache();
  const fetchImpl = makeFetch();
  const out = await withFetch(fetchImpl, () => getMarket({ force: true, source: "official" }));
  assert.equal(out.stale, false);
  assert.deepEqual(out.errors, [], "正常路径不应有 errors");
  const byPkg = new Map(out.items.map((x) => [x.package, x]));
  const third = out.items.filter((x) => x.source === "third").map((x) => x.package).sort();
  assert.deepEqual(third, ["magpie-croli-forge", "magpie-qwenwork-forge"], "只并入 npm-only 且是 provider 的包");
  const forge = byPkg.get("magpie-croli-forge");
  assert.equal(forge.source, "third");
  assert.equal(forge.installSpec, "magpie-croli-forge");
  assert.equal(forge.version, "1.0.0");
  assert.deepEqual(forge.summary, { en: "Croli free models for magpie / Agent2API", zh: "Croli free models for magpie / Agent2API" });
  assert.equal(forge.npm.weekly, 97);
  assert.equal(forge.npm.repository, "https://github.com/acme/croli-forge");
  assert.equal(forge.npm.publisher, "alice");
  assert.equal(forge.github, null);
  assert.equal(forge.community, false);
  // 去重：registry / tagged 已存在的不重复；大小写不同也视为同一包
  assert.equal(out.items.filter((x) => x.package.toLowerCase() === "magpie-croli-free").length, 1);
  assert.equal(byPkg.get("magpie-croli-free").source, "community", "registry 已收录的包保持 community，不被 npm 覆盖");
  assert.equal(out.items.filter((x) => x.package === "@magpie-community/opencode-raccoon-auth").length, 1);
  assert.equal(out.items.filter((x) => x.package.toLowerCase() === "magpie-tagged-provider").length, 1, "tagged 已存在的包（大小写不敏感）不重复并入");
  assert.equal(out.items.filter((x) => x.package.toLowerCase() === "magpie-tagged-provider")[0].source, "github");
  // 非 provider 插件不并入
  for (const name of ["magpie-council-plugin", "magpie-proxylane", "magpie-search-mix", "dsh-magpie-quota", "magpie", "croli-unrelated"]) {
    assert.equal(byPkg.has(name), false, name + " 不应并入订阅市场");
  }
  // toolKind 排除后 tagged 只剩 1 个 provider 条目（另一个是 registry 里已存在的 magpie-croli-free，被去重）；registry 3 个（kind-page 无 providers 排除）
  assert.deepEqual(out.items.filter((x) => x.source === "github").map((x) => x.package).sort(), ["magpie-tagged-provider"]);
  assert.deepEqual(out.items.filter((x) => x.source === "community").map((x) => x.package).sort(), ["@magpie-community/opencode-raccoon-auth", "magpie-croli-free", "registry-extra"]);
  // 客户端本地过滤（与 MagpieView 同口径）搜 croli 能看到 magpie-croli-forge
  const needle = "croli";
  const hits = out.items.filter((item) => [item.name, item.package, (item.providers || []).join(" "), (item.providerNames || []).join(" "), item.summary && item.summary.zh, item.summary && item.summary.en].join(" ").toLowerCase().includes(needle)).map((x) => x.package);
  assert.ok(hits.includes("magpie-croli-forge"), "搜 croli 必须能看到只发 npm 的 magpie-croli-forge");
  // 热度：stats 只影响 registry 条目；npm-only 条目保持 0
  assert.equal(byPkg.get("magpie-croli-free").users, 100);
  assert.equal(forge.users, 0);
});

/* ---------- 2b. 过滤规则覆盖：已知只发 npm 的 provider 类保留、page/agent/tools 类排除 ---------- */
test("isProviderNpmPackage：常见 npm-only 形态——*-forge / *-auth / provider 简介保留，page/agent/tools/无关包排除", () => {
  const keep = [
    ["magpie-croli-forge", ["magpie", "magpie-plugin", "croli", "provider"], "Croli free models for magpie"],
    ["magpie-qwenwork-forge", ["magpie-plugin", "opencode", "opencode-plugin", "qwenwork", "provider"], "QwenWork provider plugin for magpie"],
    ["magpie-raccoon-auth", ["magpie", "raccoon"], "magpie provider plugin: Raccoon"],
    ["magpie-junie-auth", ["opencode", "opencode-plugin", "magpie", "magpie-plugin", "junie", "auth", "provider"], "magpie provider plugin"],
    ["magpie-joyclaw-auth", ["magpie", "magpie-plugin", "provider", "auth", "opencode-plugin"], "JoyClaw provider plugin for magpie"],
    ["magpie-vanora", [], "Sign in to Vanora in Magpie without copying API keys"],
    ["@jianmu-plugins/opencode-kiro-auth", ["opencode", "opencode-plugin", "magpie", "kiro"], "Kiro subscriptions in OpenCode and magpie"],
    ["ctyun", ["magpie", "opencode", "opencode-plugin", "ctyun"], "天翼云 息壤 provider for magpie and OpenCode"],
  ];
  for (const [name, keywords, description] of keep) assert.equal(isProviderNpmPackage({ package: name, keywords, description }), true, name + " 应保留");
  const drop = [
    ["magpie-council-plugin", ["magpie", "magpie-plugin", "magpie-page", "mcp"], "Native Magpie sidebar page"],
    ["magpie-proxylane", ["magpie", "magpie-plugin", "magpie-page", "proxy"], "One static IP per AI account"],
    ["magpie-search-mix", ["magpie", "magpie-plugin", "magpie-tools", "search"], "Asks two search APIs"],
    ["magpie-fingerprint", ["magpie", "magpie-plugin", "magpie-page", "opencode-plugin"], "Model fingerprint detection page plugin"],
    ["magpie-agent-paseo", ["magpie", "magpie-plugin", "magpie-agent"], "Use Magpie models in Paseo"],
    ["magpie-proxylane", ["magpie", "magpie-plugin", "magpie-page"], "static ip"],
    ["@greenhat-services/magpie-browser", ["magpie", "error-tracking", "monitoring"], "Magpie error tracking for the browser"],
    ["magpie", ["db", "database"], "Simple persistence"],
  ];
  for (const [name, keywords, description] of drop) assert.equal(isProviderNpmPackage({ package: name, keywords, description }), false, name + " 应排除");
});

/* ---------- 2c. 客户端本地搜索：npm-only 包按名字/简介可被搜到 ---------- */
test("getMarket：客户端本地过滤（名字/包名/简介）可搜到 npm-only 包——croli 多出 magpie-croli-forge，forge 多出 npm-only 系列", async () => {
  clearCache();
  const out = await withFetch(makeFetch(), () => getMarket({ force: true, source: "official" }));
  const search = (needle) => out.items.filter((item) => [item.name, item.package, (item.providers || []).join(" "), (item.providerNames || []).join(" "), item.summary && item.summary.zh, item.summary && item.summary.en].join(" ").toLowerCase().includes(needle)).map((x) => x.package);
  assert.deepEqual(search("croli").filter((x) => x === "magpie-croli-forge"), ["magpie-croli-forge"]);
  assert.ok(search("qwenwork").includes("magpie-qwenwork-forge"));
  assert.deepEqual(search("forge").sort(), ["magpie-croli-forge", "magpie-qwenwork-forge"]);
  assert.ok(!search("council").includes("magpie-council-plugin"), "被过滤的非 provider 包搜不到");
});

/* ---------- 3. npm 失败/超时降级：仍返回 registry+tagged，errors 记录 ---------- */
test("getMarket：npm 搜索失败时仍返回 registry+tagged，errors 记录 npm，source=third 为空", async () => {
  clearCache();
  const fetchImpl = makeFetch({
    [NPM_SEARCH]: () => { throw new Error("fetch failed"); },
  });
  const out = await withFetch(fetchImpl, () => getMarket({ force: true, source: "official" }));
  assert.equal(out.stale, false);
  assert.ok(out.errors.some((e) => e.startsWith("npm：")), "errors 应记录 npm 失败：" + JSON.stringify(out.errors));
  assert.equal(out.items.filter((x) => x.source === "third").length, 0);
  assert.equal(out.items.filter((x) => x.source === "community").length, 3);
  assert.equal(out.items.filter((x) => x.source === "github").length, 1);
  // 缓存里也记了 errors
  assert.ok(readCache().errors.some((e) => e.startsWith("npm：")));
});

test("getMarket：npm 第 0 页返回 500 也降级；后续页失败则保留已拿到的页并记 errors", async () => {
  clearCache();
  const failAll = makeFetch({ [NPM_SEARCH]: () => jsonResponse(500, { error: "boom" }) });
  const out1 = await withFetch(failAll, () => getMarket({ force: true, source: "official" }));
  assert.ok(out1.errors.some((e) => e.startsWith("npm：")));
  assert.equal(out1.items.filter((x) => x.source === "third").length, 0);
  assert.equal(out1.items.filter((x) => x.source === "community").length, 3);

  clearCache();
  // 第 0 页正常（总数 > 250 让第 2 页被请求），第 2 页 500：已拿到的页照常并入，errors 记录页失败
  const many = Array.from({ length: 300 }, (_, i) => npmObj("magpie-extra-" + i, { description: "magpie provider plugin", keywords: ["magpie", "provider"] }));
  const failSecond = makeFetch({
    [NPM_SEARCH]: (u) => {
      const from = Number(new URL(u).searchParams.get("from") || 0);
      if (from === 0) return npmSearchResponse(many, u);
      return jsonResponse(500, { error: "boom" });
    },
  });
  const out2 = await withFetch(failSecond, () => getMarket({ force: true, source: "official" }));
  assert.ok(out2.errors.some((e) => e.includes("第 2 页")), "errors 应记录失败页：" + JSON.stringify(out2.errors));
  assert.equal(out2.items.filter((x) => x.source === "third").length, 250, "第 0 页的 250 个仍并入");
});

/* ---------- 4. 分页与上限 ---------- */
test("fetchNpmMagpiePackages：按 total 分页（250/页）并最多 12 页 3000 条", async () => {
  const packages = Array.from({ length: 3100 }, (_, i) => npmObj("magpie-bulk-" + i, { description: "magpie provider plugin", keywords: ["magpie", "provider"] }));
  const fetchImpl = makeFetch({ [NPM_SEARCH]: (u) => npmSearchResponse(packages, u) });
  const got = await withFetch(fetchImpl, () => fetchNpmMagpiePackages({ source: "official", mirrored: false, preferMirror: false }));
  assert.equal(got.packages.length, 3000, "最多 12 页 × 250 = 3000 条");
  assert.equal(got.complete, true);
  const froms = fetchImpl.calls.filter((u) => u.startsWith(NPM_SEARCH)).map((u) => Number(new URL(u).searchParams.get("from")));
  assert.equal(froms.length, 12);
  assert.deepEqual(froms.sort((a, b) => a - b), Array.from({ length: 12 }, (_, i) => i * 250));
  // 只有 1 页时只请求 1 次
  clearCache();
  const small = makeFetch();
  const one = await withFetch(small, () => fetchNpmMagpiePackages({ source: "official", mirrored: false, preferMirror: false }));
  assert.equal(small.calls.filter((u) => u.startsWith(NPM_SEARCH)).length, 1, "total 小于一页时只请求第 0 页");
  assert.ok(one.packages.length > 0);
});

test("fetchNpmMagpiePackages：只保留名字或 keywords 含 magpie 的包", async () => {
  const fetchImpl = makeFetch();
  const got = await withFetch(fetchImpl, () => fetchNpmMagpiePackages({ source: "official", mirrored: false, preferMirror: false }));
  const names = got.packages.map((p) => p.package);
  assert.ok(names.includes("magpie-croli-forge"));
  assert.ok(!names.includes("croli-unrelated"), "名字和 keywords 都不含 magpie 的包不收");
  // MAGPIE-TOOL-PROVIDER 名字含 magpie（不区分大小写）→ 保留，由合并阶段按包名去重
  assert.ok(names.includes("Magpie-Tagged-Provider"));
});

/* ---------- 5. keywords:pi-package 回退纯文本（npmmirror 不支持限定符） ---------- */
test("plainKeywords：与 magpie PlainKeywords 一致，keywords: 限定符退化成纯文本词", () => {
  assert.equal(plainKeywords("keywords:pi-package croli"), "pi-package croli");
  assert.equal(plainKeywords("keywords:pi-package rename"), "pi-package rename");
  assert.equal(plainKeywords("keywords:foo,bar x"), "foo bar x");
  assert.equal(plainKeywords("croli opencode"), "croli opencode");
  assert.equal(plainKeywords(""), "");
});

test("searchNpmPackages：keywords:pi-package 查询在镜像上返回空时回退纯文本，再按 keep 的 keywords 过滤", async () => {
  const mirrorCalls = [];
  const piPkg = npmObj("pi-magpie-demo", { description: "Pi provider for magpie", keywords: ["pi-package", "magpie", "provider"] });
  const notPi = npmObj("magpie-not-pi", { description: "Magpie provider without pi keyword", keywords: ["magpie", "provider"] });
  const fetchImpl = makeFetch({
    // npmmirror 不认识 keywords: 限定符：返回空；纯文本 "pi-package croli" 返回候选包
    "registry.npmmirror.com/-/v1/search": (u) => {
      mirrorCalls.push(u);
      const t = new URL(u).searchParams.get("text") || "";
      if (t.includes("keywords:")) return jsonResponse(200, { total: 0, objects: [] });
      return jsonResponse(200, { total: 2, objects: [piPkg, notPi] });
    },
    [NPM_SEARCH]: () => { throw new Error("official unreachable"); },
  });
  const ctx = { source: "mirror", mirrored: false, preferMirror: true };
  const res = await withFetch(fetchImpl, () => searchNpmPackages("keywords:pi-package croli", {
    ctx,
    keep: (pkg) => pkg.keywords.includes("pi-package") && (pkg.description.includes("provider") || pkg.description.includes("auth")),
  }));
  assert.ok(mirrorCalls.some((u) => new URL(u).searchParams.get("text") === "keywords:pi-package croli"), "先按原查询请求");
  assert.ok(mirrorCalls.some((u) => new URL(u).searchParams.get("text") === "pi-package croli"), "空结果后回退纯文本再请求");
  assert.deepEqual(res.packages.map((p) => p.package), ["pi-magpie-demo"], "按 keywords 含 pi-package 且简介含 provider/auth 过滤");
  assert.deepEqual(res.errors, []);
});

test("searchNpmPackages：限定符查询有结果时不回退；keep 过滤生效", async () => {
  const fetchImpl = makeFetch({
    [NPM_SEARCH]: (u) => {
      const t = new URL(u).searchParams.get("text") || "";
      if (t.includes("keywords:")) return npmSearchResponse([npmObj("pi-ok", { keywords: ["pi-package"], description: "provider" }), npmObj("pi-tool", { keywords: ["pi-package"], description: "just a tool" })], u);
      throw new Error("不应回退纯文本");
    },
  });
  const res = await withFetch(fetchImpl, () => searchNpmPackages("keywords:pi-package croli", {
    ctx: { source: "official", mirrored: false, preferMirror: false },
    keep: (pkg) => pkg.keywords.includes("pi-package") && /provider|auth/.test(pkg.description),
  }));
  assert.deepEqual(res.packages.map((p) => p.package), ["pi-ok"]);
});

/* ---------- 5b. 总预算超时：第 0 页慢/后续页挂起时不阻塞市场 ---------- */
test("searchNpmPackages：第 0 页已用掉预算时后续页不再等，只保留第 0 页并记超时", async () => {
  const packages = Array.from({ length: 600 }, (_, i) => npmObj("magpie-slow-" + i, { description: "magpie provider plugin", keywords: ["magpie", "provider"] }));
  const fetchImpl = makeFetch({
    [NPM_SEARCH]: (u) => {
      const from = Number(new URL(u).searchParams.get("from") || 0);
      if (from === 0) return new Promise((resolve) => setTimeout(() => resolve(npmSearchResponse(packages, u)), 80));
      return new Promise(() => { /* 永不返回 */ });
    },
  });
  const t0 = Date.now();
  const res = await withFetch(fetchImpl, () => searchNpmPackages("magpie", { ctx: { source: "official", mirrored: false, preferMirror: false }, budgetMs: 60 }));
  assert.ok(Date.now() - t0 < 2000, "不应等待挂起的后续页");
  assert.equal(res.packages.length, 250, "第 0 页的 250 个仍保留");
  assert.equal(res.complete, false);
  assert.ok(res.errors.some((e) => e.includes("超时")), "errors 应记录超时：" + JSON.stringify(res.errors));
});

/* ---------- 6. force 与缓存命中 ---------- */
test("getMarket：缓存命中不再请求 npm；force=1 重新拉取；CACHE_VERSION=6 旧缓存失效", async () => {
  clearCache();
  const fetchImpl = makeFetch();
  const first = await withFetch(fetchImpl, () => getMarket({ force: true, source: "official" }));
  const npmCallsAfterFirst = fetchImpl.calls.filter((u) => u.startsWith(NPM_SEARCH)).length;
  assert.ok(npmCallsAfterFirst >= 1);
  assert.equal(readCache().version, 6, "缓存版本升到 6");
  assert.equal(first.items.filter((x) => x.source === "third").length, 2);
  // 缓存命中：不发任何请求
  const before = fetchImpl.calls.length;
  const cached = await withFetch(fetchImpl, () => getMarket({ source: "official" }));
  assert.equal(fetchImpl.calls.length, before, "缓存命中时不应再发请求");
  assert.equal(cached.stale, false);
  assert.equal(cached.items.filter((x) => x.source === "third").length, 2);
  // force 重新拉取
  const forced = await withFetch(fetchImpl, () => getMarket({ force: true, source: "official" }));
  assert.ok(fetchImpl.calls.length > before, "force 应重新请求");
  assert.equal(forced.items.filter((x) => x.source === "third").length, 2);
  // 旧版本缓存（version 5）不被当作新鲜缓存：重新拉取
  const old = readCache();
  old.version = 5;
  fs.writeFileSync(registryCachePath(), JSON.stringify(old), "utf8");
  const callsBefore = fetchImpl.calls.length;
  const refreshed = await withFetch(fetchImpl, () => getMarket({ source: "official" }));
  assert.ok(fetchImpl.calls.length > callsBefore, "旧缓存版本应失效重拉");
  assert.equal(readCache().version, 6);
  assert.equal(refreshed.items.filter((x) => x.source === "third").length, 2);
});

/* ---------- 7. providerCatalogEntries：排除 toolKind: true ---------- */
test("providerCatalogEntries：排除 toolKind: true 与 kind 的条目，保留无 kind 的 provider", () => {
  const entries = providerCatalogEntries(TAGGED, now);
  const pkgs = entries.map((t) => t.package);
  assert.deepEqual(pkgs.sort(), ["magpie-croli-free", "magpie-tagged-provider"]);
  assert.ok(!pkgs.includes("magpie-search-mix"), "toolKind: true 的工具插件应排除");
  assert.ok(!pkgs.includes("@org/magpie-tools"), "GitHub spec 的 toolKind: true 同样排除");
  assert.ok(!pkgs.includes("magpie-page-x"), "kind: page 继续排除");
  // 目录过期仍返回空（保持原有行为）
  assert.deepEqual(providerCatalogEntries({ ...TAGGED, generated: new Date(now - 49 * 3600 * 1000).toISOString() }, now), []);
  assert.deepEqual(providerCatalogEntries({ version: 2, generated: TAGGED.generated, plugins: TAGGED.plugins }, now), []);
});

/* ---------- 7b. 与 service.market / detail 的兼容：npm-only 条目能被识别为已安装状态、详情走 npm ---------- */
test("service.market：npm-only 条目带 installed 字段；service.detail 对 npm-only 包走 npm registry", async () => {
  clearCache();
  const { MagpieService } = await import("../lib/magpie/service.js");
  const fetchImpl = makeFetch();
  const svc = new MagpieService({});
  try {
    await withFetch(fetchImpl, async () => {
      await getMarket({ force: true, source: "official" });
      const market = await svc.market(false);
      const forge = market.items.find((x) => x.package === "magpie-croli-forge");
      assert.ok(forge, "service.market 应包含 npm-only 条目");
      assert.equal(forge.source, "third");
      assert.equal(forge.installed, false);
      assert.equal(forge.installSpec, "magpie-croli-forge");
      assert.deepEqual(forge.providerNames, []);
      const detail = await svc.detail("magpie-croli-forge");
      assert.equal(detail.ok, true);
      assert.equal(detail.source, "third");
      assert.equal(detail.version, "1.0.0");
      assert.equal(detail.installable, true);
      assert.equal(detail.installSpec, "magpie-croli-forge");
      assert.equal(detail.description, "Croli free models");
      assert.match(detail.readme, /magpie-croli-forge/);
    });
  } finally { svc.dispose && svc.dispose(); }
});

/* ---------- 8. 缓存落盘与 mirror 回退 ---------- */
test("getMarket：官方 npm 搜索失败时自动回退 npmmirror；镜像模式镜像优先", async () => {
  clearCache();
  const fetchImpl = makeFetch({
    [NPM_SEARCH]: () => { throw new Error("official unreachable"); },
    "registry.npmmirror.com/-/v1/search": (u) => npmSearchResponse([npmObj("magpie-mirror-only", { description: "magpie provider plugin", keywords: ["magpie", "provider"] })], u),
  });
  const out = await withFetch(fetchImpl, () => getMarket({ force: true, source: "official" }));
  assert.equal(out.mirrored, true, "官方 npm 失败后回退镜像应标 mirrored");
  assert.ok(out.items.some((x) => x.package === "magpie-mirror-only" && x.source === "third"));
  assert.ok(fetchImpl.calls.some((u) => u.startsWith(NPMMIRROR + "/-/v1/search")), "应请求 npmmirror 搜索");

  clearCache();
  const mirrorFirst = makeFetch({
    "registry.npmmirror.com/-/v1/search": (u) => npmSearchResponse([npmObj("magpie-mirror-first", { description: "magpie provider plugin", keywords: ["magpie", "provider"] })], u),
  });
  const out2 = await withFetch(mirrorFirst, () => getMarket({ force: true, source: "mirror" }));
  const searchCalls = mirrorFirst.calls.filter((u) => u.includes("/-/v1/search"));
  assert.ok(searchCalls[0].startsWith(NPMMIRROR + "/-/v1/search"), "镜像模式应优先请求 npmmirror");
  assert.ok(out2.items.some((x) => x.package === "magpie-mirror-first" && x.source === "third"));
});