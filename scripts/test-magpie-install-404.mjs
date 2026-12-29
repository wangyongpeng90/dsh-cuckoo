// 安装 404 / dist 分支回退 / 市场详情与更新检查回归测试。
// 见 docs/requirements/261229-bpunyo-magpie-install-404.md：
// - 404（npm 上没有）不再被当成网络错误重试镜像，也不再输出误导性的镜像 404；
// - @magpie-community/* 在 npm 上缺失时，自动回退到社区仓库 dist 分支的 tgz（校验 sha512）；
// - 市场详情/更新检查对 dist-only 包给出版本与来源；readInstalled 不把 file:dist/... 当版本号。
// 不启动真实加载器、不访问真实网络；pnpm 与 fetch 都用桩注入。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "cuckoo-install-404-"));
process.env.DSH_CUCKOO_DATA = tmpData;
after(() => { fs.rmSync(tmpData, { recursive: true, force: true }); });

const {
  classifyInstallFailure,
  looksLikeNetworkFailure,
  installPlugin,
  versionFromSpecOrDisk,
} = await import("../lib/magpie/install.js");
const {
  parseDistSpec,
  readDistIndex,
  clearDistCache,
  fetchDistTarball,
  installFromDist,
  distLatestVersion,
  DIST_INDEX_URLS,
  DIST_TARBALL_BASES,
} = await import("../lib/magpie/dist.js");
const { readInstalled, writeRegistryCache, pluginsDir, distDir } = await import("../lib/magpie/store.js");
const { fetchPluginLatest, fetchPackageDetail } = await import("../lib/magpie/market.js");
const { MagpieService } = await import("../lib/magpie/service.js");

const RACCOON = "@magpie-community/opencode-raccoon-auth";
const TARBALL_BYTES = Buffer.from("fake-tarball-bytes-for-raccoon-0.1.46");
const TARBALL_SHA = "sha512-" + crypto.createHash("sha512").update(TARBALL_BYTES).digest("base64");
const DIST_INDEX = {
  version: 1,
  packages: {
    [RACCOON]: {
      latest: "0.1.46",
      readme: "# 商汤小浣熊\nfrom dist",
      versions: {
        "0.1.46": {
          file: "tgz/magpie-community-opencode-raccoon-auth-0.1.46.tgz",
          integrity: TARBALL_SHA,
          manifest: { name: RACCOON, version: "0.1.46", description: "商汤小浣熊 dist 版本", license: "MIT" },
        },
      },
    },
  },
};

function jsonResponse(status, body) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return new Response(text, { status, headers: { "content-type": "application/json" } });
}
function bytesResponse(status, bytes) {
  return new Response(bytes, { status, headers: { "content-type": "application/octet-stream" } });
}

/** 路由式 fetch 桩：npm 404 / dist index / dist tarball；可覆盖某个 URL 的响应。 */
function makeFetch(overrides = {}) {
  const calls = [];
  const fn = async (url, init) => {
    const u = String(url);
    calls.push(u);
    for (const [pattern, handler] of Object.entries(overrides)) {
      if (u.includes(pattern)) return typeof handler === "function" ? handler(u, init) : handler;
    }
    if (u.includes("dist/index.json")) return jsonResponse(200, DIST_INDEX);
    if (u.includes("/dist/tgz/")) return bytesResponse(200, TARBALL_BYTES);
    if (u.startsWith("https://registry.npmjs.org/") || u.startsWith("https://registry.npmmirror.com/")) return jsonResponse(404, { error: "Not found" });
    if (u.startsWith("https://api.npmjs.org/")) return jsonResponse(404, { error: "Not found" });
    return jsonResponse(404, { error: "Not found" });
  };
  fn.calls = calls;
  return fn;
}

/* ---------- 1. 失败分类：404 不是网络错误 ---------- */
test("classifyInstallFailure / looksLikeNetworkFailure：404 不重试镜像，真实网络错误才回退", () => {
  const pnpm404 = "[ERR_PNPM_FETCH_404] GET https://registry.npmmirror.com/@magpie-community%2Fopencode-raccoon-auth: Not Found - 404\n\nThis error happened while installing a direct dependency\n\n@magpie-community/opencode-raccoon-auth is not in the npm registry, or you have no permission to fetch it.";
  assert.equal(classifyInstallFailure(pnpm404), "not-found");
  assert.equal(looksLikeNetworkFailure(pnpm404), false, "ERR_PNPM_FETCH_404 不能被当成网络错误");
  assert.equal(classifyInstallFailure("ERR_PNPM_NO_MATCHING_VERSION No matching version found for foo@9.9.9"), "not-found");
  assert.equal(classifyInstallFailure("ERR_PNPM_FETCH_403 403 Forbidden - GET https://registry.npmjs.org/foo"), "rejected");
  assert.equal(classifyInstallFailure("ERR_PNPM_FETCH_401 401 Unauthorized"), "rejected");
  assert.equal(classifyInstallFailure("ERR_PNPM_META_FETCH_FAIL GET https://registry.npmjs.org/foo: fetch failed"), "network");
  assert.equal(classifyInstallFailure("ERR_PNPM_FETCH_503 503 Service Unavailable"), "network");
  assert.equal(classifyInstallFailure("ETIMEDOUT connect ETIMEDOUT 1.2.3.4:443"), "network");
  assert.equal(classifyInstallFailure("pnpm 超时"), "network");
  assert.equal(looksLikeNetworkFailure("ETIMEDOUT"), true);
  assert.equal(looksLikeNetworkFailure("ERR_PNPM_FETCH_500"), true);
  assert.equal(classifyInstallFailure("some unexpected pnpm failure"), "other");
  // 版本号里的 429 / 502 等不能被误判为网络错误（以前裸 \b50[234]\b / \b429\b 会命中）
  assert.equal(classifyInstallFailure("pnpm 退出码 1：No matching version found for foo@0.2.429"), "not-found");
  assert.equal(classifyInstallFailure("package foo@1.0.502 has no license"), "other");
  assert.equal(classifyInstallFailure("HTTP 503 Service Unavailable"), "network");
  assert.equal(classifyInstallFailure("HTTP 429 Too Many Requests"), "network");
  assert.equal(classifyInstallFailure("HTTP 408 Request Timeout"), "network");
});

/* ---------- 2. dist spec 解析与缓存 ---------- */
test("parseDistSpec：只接管 @magpie-community 的精确版本 / latest / 裸包名", () => {
  assert.deepEqual(parseDistSpec(RACCOON), { name: RACCOON, version: "latest" });
  assert.deepEqual(parseDistSpec(RACCOON + "@0.1.46"), { name: RACCOON, version: "0.1.46" });
  assert.deepEqual(parseDistSpec(RACCOON + "@latest"), { name: RACCOON, version: "latest" });
  assert.deepEqual(parseDistSpec(" @magpie-community/opencode-elevenlabs-auth "), { name: "@magpie-community/opencode-elevenlabs-auth", version: "latest" });
  for (const bad of ["lodash", "magpie-raccoon-auth", RACCOON + "@^0.1.0", RACCOON + "@next", "github:a/b", "file:./x.tgz", "@magpie-community/", "https://example.com/x.tgz", "", null]) {
    assert.equal(parseDistSpec(bad), null, "不应接管：" + String(bad));
  }
});

test("readDistIndex 按数据源顺序取 raw / jsDelivr，并缓存；镜像模式 jsDelivr 在前", async () => {
  clearDistCache();
  const calls = [];
  const fetchStub = async (url) => { calls.push(String(url)); return jsonResponse(200, DIST_INDEX); };
  const official = await readDistIndex({ source: "official", fetch: fetchStub, force: true });
  assert.equal(official.packages[RACCOON].latest, "0.1.46");
  assert.equal(calls[0], DIST_INDEX_URLS[0], "官方模式先问 raw.githubusercontent");
  const cached = await readDistIndex({ source: "official", fetch: async () => { throw new Error("不应再请求"); } });
  assert.equal(cached.packages[RACCOON].latest, "0.1.46", "TTL 内命中缓存");
  calls.length = 0;
  await readDistIndex({ source: "mirror", fetch: fetchStub, force: true });
  assert.equal(calls[0], DIST_INDEX_URLS[1], "镜像模式先问 jsDelivr");
  assert.equal(await distLatestVersion("@magpie-community/opencode-not-there", { source: "official", fetch: fetchStub, force: true }), "");
});

/* ---------- 3. dist tarball 下载与 sha512 校验 ---------- */
test("fetchDistTarball：校验 sha512 通过才返回；不一致 / 非法文件名直接拒绝", async () => {
  clearDistCache();
  const good = await fetchDistTarball(RACCOON, "latest", { source: "official", fetch: makeFetch(), force: true });
  assert.equal(good.version, "0.1.46");
  assert.equal(good.file, "magpie-community-opencode-raccoon-auth-0.1.46.tgz");
  assert.equal(good.data.length, TARBALL_BYTES.length);

  const badIntegrity = { version: 1, packages: { [RACCOON]: { latest: "0.1.46", versions: { "0.1.46": { file: "tgz/x.tgz", integrity: "sha512-AAAA" } } } } };
  await assert.rejects(
    () => fetchDistTarball(RACCOON, "latest", { source: "official", fetch: makeFetch({ "dist/index.json": jsonResponse(200, badIntegrity) }), force: true }),
    /sha512 不一致/,
  );
  const badFile = { version: 1, packages: { [RACCOON]: { latest: "0.1.46", versions: { "0.1.46": { file: "../evil.tgz", integrity: TARBALL_SHA } } } } };
  await assert.rejects(
    () => fetchDistTarball(RACCOON, "latest", { source: "official", fetch: makeFetch({ "dist/index.json": jsonResponse(200, badFile) }), force: true }),
    /文件名不合法/,
  );
  await assert.rejects(
    () => fetchDistTarball("@magpie-community/opencode-not-there", "latest", { source: "official", fetch: makeFetch(), force: true }),
    /dist 分支没有这个包/,
  );
});

/* ---------- 4. installFromDist：落盘 + 调 pnpm 本地 tarball ---------- */
test("installFromDist：tgz 写入 plugins/dist，再用 pnpm add ./dist/<file> 安装", async () => {
  clearDistCache();
  const pnpmCalls = [];
  const out = await installFromDist(RACCOON, {
    distDir: distDir(),
    source: "official",
    fetch: makeFetch(),
    runPnpm: async (args) => { pnpmCalls.push(args); return { ok: true, output: "Done" }; },
  });
  assert.equal(out.ok, true);
  assert.equal(out.installSource, "dist");
  assert.equal(out.version, "0.1.46");
  assert.equal(out.spec, RACCOON);
  assert.equal(pnpmCalls.length, 1);
  assert.deepEqual(pnpmCalls[0], ["add", "--save-exact", "./dist/magpie-community-opencode-raccoon-auth-0.1.46.tgz"]);
  const file = path.join(distDir(), "magpie-community-opencode-raccoon-auth-0.1.46.tgz");
  assert.ok(fs.existsSync(file), "tarball 已落盘");
  assert.deepEqual(fs.readFileSync(file), TARBALL_BYTES);
});

/* ---------- 5. installPlugin：npm 404 → 不重试镜像 → dist 回退成功 ---------- */
test("installPlugin：社区包 npm 404 不重试镜像，自动回退 dist 并返回真实版本", async () => {
  clearDistCache();
  const calls = [];
  const runPnpm = async (args) => {
    calls.push(args);
    if (args.includes("--registry=https://registry.npmmirror.com")) return { ok: false, error: "不应重试镜像", output: "" };
    if (args.some((a) => a.startsWith("./dist/"))) return { ok: true, output: "Done in 4.9s" };
    return { ok: false, error: "pnpm 退出码 1：[ERR_PNPM_FETCH_404] GET https://registry.npmjs.org/@magpie-community%2Fopencode-raccoon-auth: Not Found - 404", output: "@magpie-community/opencode-raccoon-auth is not in the npm registry" };
  };
  const result = await installPlugin(RACCOON, {
    fallbackRegistry: "https://registry.npmmirror.com",
    source: "official",
    runPnpm,
    dist: { fetch: makeFetch(), urls: DIST_INDEX_URLS, bases: DIST_TARBALL_BASES, force: true },
  });
  assert.equal(result.ok, true);
  assert.equal(result.installSource, "dist");
  assert.equal(result.version, "0.1.46");
  assert.equal(result.registryUsed, "dist");
  assert.equal(result.retriedWithMirror, false, "404 不应再用镜像重试");
  assert.equal(calls.some((args) => args.includes("--registry=https://registry.npmmirror.com")), false);
  assert.equal(calls.length, 2, "一次 npm 尝试 + 一次 dist tarball 安装");
});

test("installPlugin：非社区包 404 不回退 dist，报错明确说 npm 上没有、不是网络问题", async () => {
  const calls = [];
  const runPnpm = async (args) => { calls.push(args); return { ok: false, error: "pnpm 退出码 1：[ERR_PNPM_FETCH_404] GET https://registry.npmjs.org/magpie-nope: Not Found - 404", output: "magpie-nope is not in the npm registry" }; };
  const result = await installPlugin("magpie-nope", { fallbackRegistry: "https://registry.npmmirror.com", runPnpm });
  assert.equal(result.ok, false);
  assert.equal(result.failureKind, "not-found");
  assert.equal(result.retriedWithMirror, false);
  assert.equal(calls.length, 1);
  assert.match(result.error, /npm 上没有这个包：magpie-nope/);
  assert.match(result.error, /这不是网络问题/);
  assert.match(result.error, /没有社区 dist 分支可回退/);
});

test("installPlugin：社区包 npm 与 dist 都没有 → 同时说明 npm 404 与 dist 回退失败", async () => {
  clearDistCache();
  const missing = "@magpie-community/opencode-not-published-auth";
  const runPnpm = async () => ({ ok: false, error: "pnpm 退出码 1：[ERR_PNPM_FETCH_404] " + missing + ": Not Found - 404", output: missing + " is not in the npm registry" });
  const result = await installPlugin(missing, {
    fallbackRegistry: "https://registry.npmmirror.com",
    runPnpm,
    dist: { fetch: makeFetch(), force: true },
  });
  assert.equal(result.ok, false);
  assert.equal(result.failureKind, "not-found");
  assert.match(result.error, /npm 上没有这个包/);
  assert.match(result.error, /社区 dist 分支回退也失败/);
  assert.match(result.distError, /dist 分支没有这个包/);
});

test("installPlugin：真实网络错误才用镜像重试；镜像也失败后再回退 dist", async () => {
  clearDistCache();
  const calls = [];
  const runPnpm = async (args) => {
    calls.push(args);
    if (args.some((a) => a.startsWith("./dist/"))) return { ok: true, output: "Done" };
    if (args.includes("--registry=https://registry.npmmirror.com")) return { ok: false, error: "pnpm 退出码 1：ERR_PNPM_FETCH_503 503 Service Unavailable", output: "" };
    return { ok: false, error: "pnpm 退出码 1：ETIMEDOUT connect ETIMEDOUT", output: "" };
  };
  const result = await installPlugin(RACCOON, {
    fallbackRegistry: "https://registry.npmmirror.com",
    source: "official",
    runPnpm,
    dist: { fetch: makeFetch(), force: true },
  });
  assert.equal(result.ok, true);
  assert.equal(result.retriedWithMirror, true);
  assert.equal(result.installSource, "dist");
  assert.equal(calls.length, 3, "官方源失败 → 镜像重试失败 → dist tarball");
});

test("installPlugin：网络错误且镜像成功时不再走 dist；401/403 被拒不回退 dist", async () => {
  const calls = [];
  const okMirror = await installPlugin(RACCOON, {
    fallbackRegistry: "https://registry.npmmirror.com",
    runPnpm: async (args) => {
      calls.push(args);
      if (args.includes("--registry=https://registry.npmmirror.com")) return { ok: true, output: "Done" };
      return { ok: false, error: "pnpm 退出码 1：ETIMEDOUT", output: "" };
    },
  });
  assert.equal(okMirror.ok, true);
  assert.equal(okMirror.installSource, "npm");
  assert.equal(okMirror.retriedWithMirror, true);
  assert.equal(calls.length, 2);

  const rejectedCalls = [];
  const rejected = await installPlugin(RACCOON, {
    fallbackRegistry: "https://registry.npmmirror.com",
    runPnpm: async (args) => { rejectedCalls.push(args); return { ok: false, error: "pnpm 退出码 1：ERR_PNPM_FETCH_403 403 Forbidden", output: "" }; },
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.failureKind, "rejected");
  assert.equal(rejectedCalls.length, 1, "403 不重试镜像也不回退 dist");
  assert.match(rejected.error, /npm 拒绝了安装请求/);
});

/* ---------- 6. readInstalled：file:dist 依赖的真实版本 ---------- */
test("readInstalled：file:dist/... 依赖从已安装 package.json / 文件名解析真实版本", () => {
  const plugins = pluginsDir();
  fs.mkdirSync(path.join(plugins, "node_modules", RACCOON), { recursive: true });
  fs.writeFileSync(path.join(plugins, "package.json"), JSON.stringify({
    name: "dsh-cuckoo-magpie-plugins", private: true,
    dependencies: {
      [RACCOON]: "file:dist/magpie-community-opencode-raccoon-auth-0.1.46.tgz",
      "@magpie-community/opencode-elevenlabs-auth": "./dist/magpie-community-opencode-elevenlabs-auth-0.3.2.tgz",
      "@magpie-community/opencode-qoder-auth": "0.2.114",
    },
  }, null, 2));
  fs.writeFileSync(path.join(plugins, "node_modules", RACCOON, "package.json"), JSON.stringify({ name: RACCOON, version: "0.1.46" }));
  const installed = readInstalled();
  const raccoon = installed.find((x) => x.name === RACCOON);
  assert.equal(raccoon.version, "0.1.46", "从已安装 package.json 读真实版本，而不是 file:dist/... 字符串");
  assert.equal(raccoon.source, "dist");
  const eleven = installed.find((x) => x.name === "@magpie-community/opencode-elevenlabs-auth");
  assert.equal(eleven.version, "0.3.2", "没装好时从 tgz 文件名解析版本");
  assert.equal(eleven.source, "dist");
  const qoder = installed.find((x) => x.name === "@magpie-community/opencode-qoder-auth");
  assert.equal(qoder.version, "0.2.114");
  assert.equal(qoder.source, "npm");
});

test("versionFromSpecOrDisk：优先已安装 package.json，其次 tgz 文件名", () => {
  assert.equal(versionFromSpecOrDisk(RACCOON, "file:dist/magpie-community-opencode-raccoon-auth-0.1.46.tgz"), "0.1.46");
  assert.equal(versionFromSpecOrDisk("@magpie-community/opencode-none-auth", "file:dist/magpie-community-opencode-none-auth-1.2.3.tgz"), "1.2.3");
});

/* ---------- 7. 市场：更新检查与详情对 dist-only 包给出正确来源 ---------- */
test("fetchPluginLatest：npm 404 的社区包回退 dist latest；非社区包不回退", async () => {
  clearDistCache();
  const realFetch = globalThis.fetch;
  globalThis.fetch = makeFetch();
  try {
    const r = await fetchPluginLatest(RACCOON, { source: "official" });
    assert.equal(r.ok, true);
    assert.equal(r.version, "0.1.46");
    assert.equal(r.source, "dist");
    assert.equal(r.npmMissing, true);
    const missing = await fetchPluginLatest("@magpie-community/opencode-not-published-auth", { source: "official" });
    assert.equal(missing.ok, false);
    assert.equal(missing.npmMissing, true);
    assert.match(missing.error, /社区 dist 分支也没有/);
    const nonCommunity = await fetchPluginLatest("magpie-nope", { source: "official" });
    assert.equal(nonCommunity.ok, false);
    assert.equal(nonCommunity.npmMissing, undefined);
    assert.match(nonCommunity.error, /HTTP 404/);
    // npm 不可达（超时/5xx）时，社区包也改看 dist latest；npm 可达时仍以 npm 为准
    globalThis.fetch = makeFetch({
      "registry.npmjs.org/": () => { throw new Error("fetch failed"); },
      "registry.npmmirror.com/": () => { throw new Error("fetch failed"); },
      "dist/index.json": jsonResponse(200, DIST_INDEX),
    });
    const unreachable = await fetchPluginLatest(RACCOON, { source: "official" });
    assert.equal(unreachable.ok, true);
    assert.equal(unreachable.version, "0.1.46");
    assert.equal(unreachable.source, "dist");
    assert.equal(unreachable.npmMissing, false);
  } finally { globalThis.fetch = realFetch; }
});

test("fetchPackageDetail：npm 404 的社区包用 dist 详情；dist 也没有时标 npmMissing；npm 有时仍走 npm", async () => {
  clearDistCache();
  const realFetch = globalThis.fetch;
  const npmPkg = { "dist-tags": { latest: "0.2.114" }, versions: { "0.2.114": { description: "qoder from npm", license: "MIT" } }, readme: "npm readme" };
  const qoderNpm = encodeURIComponent("@magpie-community/opencode-qoder-auth");
  globalThis.fetch = makeFetch({
    ["registry.npmjs.org/" + qoderNpm]: jsonResponse(200, npmPkg),
    ["registry.npmmirror.com/" + qoderNpm]: jsonResponse(200, npmPkg),
  });
  try {
    const dist = await fetchPackageDetail(RACCOON, null, { source: "official" });
    assert.equal(dist.version, "0.1.46");
    assert.equal(dist.description, "商汤小浣熊 dist 版本");
    assert.equal(dist.installSource, "dist");
    assert.equal(dist.npmMissing, true);
    assert.equal(dist.distAvailable, true);
    assert.match(dist.readme, /from dist/);

    const missing = await fetchPackageDetail("@magpie-community/opencode-not-published-auth", null, { source: "official" });
    assert.equal(missing.npmMissing, true);
    assert.equal(missing.distAvailable, false);
    assert.equal(missing.version, "");

    const npm = await fetchPackageDetail("@magpie-community/opencode-qoder-auth", null, { source: "official" });
    assert.equal(npm.version, "0.2.114");
    assert.equal(npm.installSource, "npm");
    assert.equal(npm.npmMissing, false);
    assert.equal(npm.distAvailable, false);
  } finally { globalThis.fetch = realFetch; }
});

test("service.detail：dist-only 包提示会自动从 dist 安装；npm 与 dist 都没有时标为不可安装", async () => {
  clearDistCache();
  writeRegistryCache({
    version: 5, at: new Date().toISOString(), source: "official", items: [
      { package: RACCOON, name: "商汤小浣熊", source: "community", providers: ["raccoon"], summary: { zh: "商汤小浣熊" }, installSpec: RACCOON, version: "", users: 19844, likes: 45, github: null },
      { package: "@magpie-community/opencode-not-published-auth", name: "未发布", source: "community", providers: ["nope"], summary: { zh: "未发布" }, installSpec: "@magpie-community/opencode-not-published-auth", version: "", users: 1, likes: 0, github: null },
    ],
  });
  // 上一个 readInstalled 测试在 plugins 目录写入了 package.json；这里清掉，模拟「未安装」状态。
  fs.rmSync(pluginsDir(), { recursive: true, force: true });
  const realFetch = globalThis.fetch;
  globalThis.fetch = makeFetch();
  try {
    const svc = new MagpieService({});
    const ok = await svc.detail(RACCOON);
    assert.equal(ok.ok, true);
    assert.equal(ok.version, "0.1.46");
    assert.equal(ok.installSource, "dist");
    assert.equal(ok.installable, true);
    assert.match(ok.installNote, /dist 分支/);
    const bad = await svc.detail("@magpie-community/opencode-not-published-auth");
    assert.equal(bad.ok, true);
    assert.equal(bad.installSource, "npm");
    assert.equal(bad.installable, false);
    assert.match(bad.installNote, /当前无法安装/);
  } finally { globalThis.fetch = realFetch; }
});
