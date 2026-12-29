// 热重载期间安装插件后 provider 不出现（「这个插件没有提供可用的 provider」）回归测试。
// 见 docs/requirements/261229-r4cc0n-raccoon-provider.md：
// - 通用插件包（main 指向 OpenCode 1.x 入口、exports["."] 指向 OpenCode 2.x 包装）能被 loader-host 正确加载，
//   并原样暴露插件 config/provider/auth 的 provider 与全部登录方式（含 prompts 提问）；
// - 安装/更新/登录等操作在途时发生热重载（旧一代被 dispose）：旧一代完成后的 refresh() 必须交接给当前一代，
//   不能静默丢弃；新旧交替空窗里的刷新挂起到新一代启动后补跑；
// - 若本机已安装真实社区包，则只读加载它验证 provider 与登录方式，不读取/打印任何真实令牌。
// 不访问网络；合成插件与临时数据目录隔离运行。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOADER = path.join(HERE, "..", "lib", "magpie", "loader-host.js");
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cuckoo-raccoon-provider-"));
process.env.DSH_CUCKOO_DATA = path.join(tmpRoot, "cuckoo-data");
after(() => { try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) { /* ignore */ } });

const { MagpieService } = await import("../lib/magpie/service.js");

function spawnLoader(env) {
  const child = spawn(process.execPath, [LOADER], { cwd: HERE, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  let buf = ""; const pending = new Map(); let nextId = 1;
  const ready = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buf += chunk; let pos;
      while ((pos = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, pos); buf = buf.slice(pos + 1); if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (msg.event === "ready") resolve();
        else if (msg.id && pending.has(msg.id)) { const p = pending.get(msg.id); pending.delete(msg.id); if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result); }
      }
    });
  });
  const request = (method, params) => new Promise((resolve, reject) => { const id = nextId++; pending.set(id, { resolve, reject }); child.stdin.write(JSON.stringify({ id, method, params }) + "\n"); });
  const stop = () => new Promise((resolve) => { if (child.exitCode !== null) return resolve(); child.once("exit", resolve); child.stdin.end(); setTimeout(() => { try { child.kill(); } catch (_) {} resolve(); }, 2500).unref(); });
  return { ready, request, stop };
}

const syntheticEnv = (dir) => {
  const home = path.join(dir, "home");
  fs.mkdirSync(home, { recursive: true });
  return { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: "", HOMEDRIVE: path.parse(home).root.replace(/\\$/, ""), HOMEPATH: home.slice(path.parse(home).root.length - 1) };
};

/** 合成一个现代 magpie 插件包：main 是 OpenCode 1.x 入口，exports["."] 是 OpenCode 2.x 包装。 */
function writeSyntheticPackage(dir, { id, label, methods }) {
  const pkg = path.join(dir, "fixture-" + id);
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({
    name: "@fixture/" + id + "-auth", version: "1.2.3", type: "module", main: "./opencode.mjs", exports: { ".": "./opencode2.mjs" },
  }, null, 2));
  fs.writeFileSync(path.join(pkg, "opencode.mjs"), "export { " + id + "AuthPlugin } from \"./index.mjs\"\n");
  fs.writeFileSync(path.join(pkg, "opencode2.mjs"), "export default { id: \"fixture-2x\", setup() {} }\n");
  fs.writeFileSync(path.join(pkg, "index.mjs"), [
    "export const " + id + "AuthPlugin = async ({ client, magpie } = {}) => ({",
    "  config: async (config) => {",
    "    config.provider ??= {};",
    "    config.provider[\"" + id + "\"] = { name: " + JSON.stringify(label) + ", npm: \"@ai-sdk/openai-compatible\", api: \"https://example.invalid/v1\", models: { \"" + id + "-fast\": { name: \"" + label + " Fast\", limit: { context: 128000, output: 8192 }, modalities: { input: [\"text\", \"image\"] } } } };",
    "  },",
    "  provider: { id: \"" + id + "\", async models() { return {}; } },",
    "  auth: {",
    "    provider: \"" + id + "\",",
    "    methods: " + JSON.stringify(methods) + ",",
    "    async loader(getAuth) { const auth = await getAuth(); return auth ? { baseURL: \"https://example.invalid/v1\", apiKey: \"k\" } : {}; },",
    "  },",
    "});",
  ].join("\n"));
  return pkg;
}

const FOUR_METHODS = [
  { type: "oauth", label: "Browser sign-in" },
  { type: "oauth", label: "Reuse desktop sign-in" },
  { type: "oauth", label: "Paste callback link or token" },
  { type: "oauth", label: "Phone and password", prompts: [
    { type: "text", key: "phone", message: "Phone number", placeholder: "+86 138..." },
    { type: "password", key: "password", message: "Password" },
  ] },
];

test("loader-host：main 优先于 exports[.]; 现代插件包的 provider 与 4 种登录方式原样暴露", async () => {
  const dir = path.join(tmpRoot, "loader-generic");
  fs.mkdirSync(dir, { recursive: true });
  const pkg = writeSyntheticPackage(dir, { id: "acme", label: "Acme AI", methods: FOUR_METHODS });
  const authPath = path.join(dir, "auth.json");
  fs.writeFileSync(authPath, "{}");
  const loader = spawnLoader(syntheticEnv(dir));
  try {
    await loader.ready;
    const loaded = await loader.request("load", { authPath, directory: dir, plugins: [{ spec: "@fixture/acme-auth", target: pkg, options: {} }] });
    assert.deepEqual(loaded.results, [{ spec: "@fixture/acme-auth", ok: true }], "main 指向的 1.x 入口应被选中，而非 exports[.] 的 2.x 包装");
    const providers = await loader.request("providers", {});
    const acme = providers.find((p) => p.id === "acme");
    assert.ok(acme, "应识别出插件 config/provider 声明的 provider");
    assert.equal(acme.name, "Acme AI");
    assert.equal(acme.spec, "@fixture/acme-auth");
    assert.equal(acme.api, "https://example.invalid/v1");
    assert.equal(acme.methods.length, 4, "四种登录方式都要返回");
    assert.deepEqual(acme.methods.map((m) => m.label), FOUR_METHODS.map((m) => m.label));
    assert.equal(acme.methods[3].hasPrompts, true, "带 prompts 的登录方式要标记提问") ;
    assert.equal(acme.methods[3].hasSecretPrompt, true, "密码 prompt 要标记为敏感输入");
    assert.ok(acme.configModels["acme-fast"], "config 里的模型要归一化返回");
    assert.equal(acme.configModels["acme-fast"].capabilities.input.image, true);
    const first = await loader.request("nextPrompt", { provider: "acme", method: 3, inputs: {} });
    assert.equal(first.key, "phone");
    const second = await loader.request("nextPrompt", { provider: "acme", method: 3, inputs: { phone: "+86 13800138000" } });
    assert.equal(second.key, "password");
    assert.equal(second.type, "password");
    const done = await loader.request("nextPrompt", { provider: "acme", method: 3, inputs: { phone: "+86 13800138000", password: "x" } });
    assert.equal(done, null, "所有 prompts 回答完后返回 null，进入 authorize");
  } finally { await loader.stop(); }
});

function writePluginsProject(pluginsDir, names) {
  fs.mkdirSync(pluginsDir, { recursive: true });
  const deps = {};
  for (const name of names) deps[name] = "1.0.0";
  fs.writeFileSync(path.join(pluginsDir, "package.json"), JSON.stringify({ name: "dsh-cuckoo-magpie-plugins", private: true, dependencies: deps }, null, 2));
}

const PROVIDERS_BY_SPEC = {
  "@fixture/trae-auth": [{ id: "trae-cn", spec: "@fixture/trae-auth", name: "Trae CN" }],
  "@fixture/acme-auth": [{ id: "acme", spec: "@fixture/acme-auth", name: "Acme AI" }],
};

function fakeHost(delayMs) {
  let loaded = [];
  return {
    child: {}, stopped: false,
    async start() { return this; },
    async request(method, params) {
      if (method === "load") {
        loaded = params.plugins.map((p) => p.spec);
        await new Promise((r) => setTimeout(r, delayMs));
        return { results: loaded.map((spec) => ({ spec, ok: true })) };
      }
      if (method === "providers") return loaded.flatMap((spec) => PROVIDERS_BY_SPEC[spec] || []);
      if (method === "models") return { ok: true, models: {} };
      return null;
    },
  };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("热重载交接：旧一代在途安装完成后 refresh 转交当前一代，新 provider 出现在 providers", async () => {
  const pluginsDir = path.join(process.env.DSH_CUCKOO_DATA, "magpie", "plugins");
  fs.mkdirSync(path.dirname(pluginsDir), { recursive: true });
  writePluginsProject(pluginsDir, ["@fixture/trae-auth"]);
  const oldGen = new MagpieService({});
  oldGen.host = fakeHost(10);
  await oldGen.start();
  await oldGen.refresh();
  assert.deepEqual(oldGen.status().providers.map((p) => p.id), ["trae-cn"]);
  // 模拟热重载：旧一代被 dispose，新一代启动并开始首轮 refresh（读到的仍是安装前的清单）
  oldGen.dispose();
  const newGen = new MagpieService({});
  newGen.host = fakeHost(120);
  const starting = newGen.start();
  await sleep(30);
  // 旧一代上在途的安装此刻落盘完成，然后调用旧一代的 refresh()
  writePluginsProject(pluginsDir, ["@fixture/trae-auth", "@fixture/acme-auth"]);
  await oldGen.refresh();
  await starting;
  await sleep(500);
  const st = newGen.status();
  assert.equal(st.ready, true);
  assert.deepEqual(st.installed.map((p) => p.name).sort(), ["@fixture/acme-auth", "@fixture/trae-auth"]);
  assert.deepEqual(st.providers.map((p) => p.id).sort(), ["acme", "trae-cn"], "旧一代的刷新必须交接给当前一代，新 provider 不能丢");
  newGen.dispose();
});

test("热重载交接：新旧交替空窗里旧一代的 refresh 挂起，新一代启动后补跑", async () => {
  const pluginsDir = path.join(process.env.DSH_CUCKOO_DATA, "magpie", "plugins");
  writePluginsProject(pluginsDir, ["@fixture/trae-auth"]);
  const oldGen = new MagpieService({});
  oldGen.host = fakeHost(10);
  await oldGen.start();
  await oldGen.refresh();
  oldGen.dispose();
  // 新一代尚未创建（swap 的 build/import 空窗）：安装完成，旧一代 refresh 无存活一代可交
  writePluginsProject(pluginsDir, ["@fixture/trae-auth", "@fixture/acme-auth"]);
  await oldGen.refresh();
  const newGen = new MagpieService({});
  newGen.host = fakeHost(20);
  await newGen.start();
  await sleep(400);
  const st = newGen.status();
  assert.equal(st.ready, true);
  assert.deepEqual(st.providers.map((p) => p.id).sort(), ["acme", "trae-cn"], "空窗期挂起的刷新要在新一代启动后补跑");
  newGen.dispose();
});

test("热重载交接：没有安装变更时不会多跑一轮 refresh", async () => {
  const pluginsDir = path.join(process.env.DSH_CUCKOO_DATA, "magpie", "plugins");
  writePluginsProject(pluginsDir, ["@fixture/trae-auth"]);
  const oldGen = new MagpieService({});
  oldGen.host = fakeHost(10);
  await oldGen.start();
  await oldGen.refresh();
  let loads = 0;
  const newGen = new MagpieService({});
  const host = fakeHost(10);
  const baseRequest = host.request.bind(host);
  host.request = async (method, params) => { if (method === "load") loads += 1; return baseRequest(method, params); };
  newGen.host = host;
  oldGen.dispose();
  await newGen.start();
  await sleep(250);
  assert.equal(loads, 1, "没有交接请求时只跑新一代自己的首轮加载");
  newGen.dispose();
});

test("热重载交接：新旧模块图（不同 query 的 service.js 实例）之间经全局槽交接", async () => {
  const pluginsDir = path.join(process.env.DSH_CUCKOO_DATA, "magpie", "plugins");
  writePluginsProject(pluginsDir, ["@fixture/trae-auth"]);
  const serviceUrl = new URL("../lib/magpie/service.js", import.meta.url).href;
  const oldMod = await import(serviceUrl + "?generation=old");
  const newMod = await import(serviceUrl + "?generation=new");
  const oldGen = new oldMod.MagpieService({});
  oldGen.host = fakeHost(10);
  await oldGen.start();
  await oldGen.refresh();
  assert.deepEqual(oldGen.status().providers.map((p) => p.id), ["trae-cn"]);
  // 旧一代 dispose 后，新一代来自另一份模块图（生产里 lib/hotload.js 每次重建都是新 URL）
  oldGen.dispose();
  writePluginsProject(pluginsDir, ["@fixture/trae-auth", "@fixture/acme-auth"]);
  await oldGen.refresh();
  const newGen = new newMod.MagpieService({});
  newGen.host = fakeHost(20);
  await newGen.start();
  await sleep(400);
  const st = newGen.status();
  assert.equal(st.ready, true);
  assert.deepEqual(st.providers.map((p) => p.id).sort(), ["acme", "trae-cn"], "跨模块图的旧一代刷新也要由当前一代补跑");
  newGen.dispose();
});

const realPkg = path.join(os.homedir(), ".dsh", "cuckoo", "magpie", "plugins", "node_modules", "@magpie-community", "opencode-raccoon-auth");
const hasRealPkg = fs.existsSync(path.join(realPkg, "package.json"));
test("真实已安装小浣熊包（只读）：provider 与 4 种登录方式可被加载器识别", { skip: hasRealPkg ? false : "本机未安装 @magpie-community/opencode-raccoon-auth" }, async () => {
  const dir = path.join(tmpRoot, "real-raccoon");
  fs.mkdirSync(dir, { recursive: true });
  const authPath = path.join(dir, "auth.json");
  fs.writeFileSync(authPath, "{}");
  const loader = spawnLoader(syntheticEnv(dir));
  try {
    await loader.ready;
    const loaded = await loader.request("load", { authPath, directory: dir, plugins: [{ spec: "@magpie-community/opencode-raccoon-auth", target: realPkg, options: {} }] });
    assert.deepEqual(loaded.results, [{ spec: "@magpie-community/opencode-raccoon-auth", ok: true }]);
    const providers = await loader.request("providers", {});
    const raccoon = providers.find((p) => p.id === "raccoon");
    assert.ok(raccoon, "应识别出 raccoon provider");
    assert.equal(raccoon.name, "商汤小浣熊");
    assert.equal(raccoon.methods.length, 4, "浏览器 / 桌面端 / 手动粘贴 / 手机号密码 四种登录方式");
    assert.ok(raccoon.methods.every((m) => m.type === "oauth"));
    assert.equal(raccoon.methods[3].hasPrompts, true);
    assert.equal(raccoon.methods[3].hasSecretPrompt, true);
    assert.ok(Object.keys(raccoon.configModels).length > 0, "config 应提供模型清单");
    const phonePrompt = await loader.request("nextPrompt", { provider: "raccoon", method: 3, inputs: {} });
    assert.equal(phonePrompt.key, "phone");
    const passwordPrompt = await loader.request("nextPrompt", { provider: "raccoon", method: 3, inputs: { phone: "+86 13800138000" } });
    assert.equal(passwordPrompt.key, "password");
    assert.equal(passwordPrompt.type, "password");
  } finally { await loader.stop(); }
});
