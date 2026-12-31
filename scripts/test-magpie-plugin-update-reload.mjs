// 更新 Magpie 插件后插件加载失败（ENOENT ... .pnpm\@...@旧版本\...\index.mjs）回归测试。
// 见 docs/requirements/261231-gd8f3i-magpie-plugin-update-reload.md：
// - 根因：Node ESM 按真实路径缓存解析结果；pnpm 更新把 node_modules/<pkg> 链接从旧版本指向新版本后，
//   常驻 loader 子进程再次 import 同一链接路径仍解析到旧 .pnpm/<pkg>@旧 目录；旧目录被 pnpm 清理后即 ENOENT。
// - 修复：loader-host 的 entries() 返回入口 realpath；service 用 withPluginFsLock 把 pnpm 安装/更新/卸载
//   与 refresh 的 load 互斥。
// 只用合成插件与临时目录，不访问网络、不启动真实 pnpm。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOADER = path.join(HERE, '..', 'lib', 'magpie', 'loader-host.js');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckoo-update-reload-'));
process.env.DSH_CUCKOO_DATA = path.join(tmpRoot, 'cuckoo-data');
after(() => { try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) { /* ignore */ } });

const { MagpieService } = await import('../lib/magpie/service.js');
const { writeRegistryCache } = await import('../lib/magpie/store.js');

const PKG = '@fixture/demo-auth';
const PKG_SLUG = '@fixture+demo-auth';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 写一个 pnpm 形状的插件目录：node_modules/<pkg> 是符号链接 → .pnpm/<pkg>@<version>/node_modules/<pkg>。 */
function makePnpmLayout(pluginsDir, version, label) {
  const nm = path.join(pluginsDir, 'node_modules');
  const pnpm = path.join(nm, '.pnpm');
  const scope = path.join(nm, '@fixture');
  fs.mkdirSync(scope, { recursive: true });
  const real = path.join(pnpm, PKG_SLUG + '@' + version, 'node_modules', '@fixture', 'demo-auth');
  fs.mkdirSync(real, { recursive: true });
  fs.writeFileSync(path.join(real, 'package.json'), JSON.stringify({ name: PKG, version, type: 'module', main: './opencode.mjs', exports: { '.': './opencode2.mjs' } }));
  fs.writeFileSync(path.join(real, 'opencode2.mjs'), 'export default { id: "demo-2x", setup() {} }\n');
  fs.writeFileSync(path.join(real, 'opencode.mjs'), 'export { DemoAuthPlugin } from "./index.mjs"\n');
  fs.writeFileSync(path.join(real, 'index.mjs'), [
    'export const DemoAuthPlugin = async () => ({',
    '  config: async (c) => { c.provider ??= {}; c.provider["demo"] = { name: ' + JSON.stringify(label) + ', npm: "@ai-sdk/openai-compatible", api: "https://example.invalid/v1", models: { "demo-m": { name: "Demo M" } } }; },',
    '  auth: { provider: "demo", methods: [] },',
    '  provider: { id: "demo", async models() { return {}; } },',
    '});',
  ].join('\n'));
  const link = path.join(scope, 'demo-auth');
  try { fs.rmSync(link, { recursive: true, force: true }); } catch (_) { /* none */ }
  fs.symlinkSync(path.relative(scope, real), link, 'junction');
  return { real, link, versionDir: path.join(pnpm, PKG_SLUG + '@' + version) };
}

function spawnLoader(env) {
  const child = spawn(process.execPath, [LOADER], { cwd: HERE, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let buf = ''; const pending = new Map(); let nextId = 1;
  const ready = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buf += chunk; let pos;
      while ((pos = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, pos); buf = buf.slice(pos + 1); if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (msg.event === 'ready') resolve();
        else if (msg.id && pending.has(msg.id)) { const p = pending.get(msg.id); pending.delete(msg.id); if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result); }
      }
    });
  });
  const request = (method, params) => new Promise((resolve, reject) => { const id = nextId++; pending.set(id, { resolve, reject }); child.stdin.write(JSON.stringify({ id, method, params }) + '\n'); });
  const stop = () => new Promise((resolve) => { if (child.exitCode !== null) return resolve(); child.once('exit', resolve); child.stdin.end(); setTimeout(() => { try { child.kill(); } catch (_) {} resolve(); }, 2500).unref(); });
  return { ready, request, stop };
}

function writePluginsProject(pluginsDir, version) {
  fs.mkdirSync(pluginsDir, { recursive: true });
  fs.writeFileSync(path.join(pluginsDir, 'package.json'), JSON.stringify({ name: 'dsh-cuckoo-magpie-plugins', private: true, dependencies: { [PKG]: version } }, null, 2));
}

test('loader-host：pnpm 链接从旧版本切到新版本并删除旧目录后，重新 load 仍成功且加载到新版本代码', async () => {
  const dir = path.join(tmpRoot, 'loader-switch');
  const pluginsDir = path.join(dir, 'plugins');
  fs.mkdirSync(path.join(dir, 'magpie'), { recursive: true });
  const authPath = path.join(dir, 'magpie', 'auth.json');
  fs.writeFileSync(authPath, '{}');
  const oldLayout = makePnpmLayout(pluginsDir, '0.2.92', 'Demo OLD');
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, XDG_CONFIG_HOME: '', HOMEDRIVE: path.parse(dir).root.replace(/\\$/, ''), HOMEPATH: dir.slice(path.parse(dir).root.length - 1) };
  const loader = spawnLoader(env);
  try {
    await loader.ready;
    const load = () => loader.request('load', { authPath, directory: path.join(dir, 'magpie'), plugins: [{ spec: PKG, target: oldLayout.link, options: {} }], optionValues: {} });
    const r1 = await load();
    assert.deepEqual(r1.results, [{ spec: PKG, ok: true }]);
    let providers = await loader.request('providers', {});
    assert.deepEqual(providers.map((p) => p.name), ['Demo OLD']);
    // 模拟 pnpm 更新：链接指向新版本目录，旧版本 .pnpm 目录被清理
    const newLayout = makePnpmLayout(pluginsDir, '0.2.103', 'Demo NEW');
    fs.rmSync(oldLayout.versionDir, { recursive: true, force: true });
    const r2 = await load();
    assert.deepEqual(r2.results, [{ spec: PKG, ok: true }], '更新后重新加载不能报 ENOENT');
    providers = await loader.request('providers', {});
    assert.deepEqual(providers.map((p) => p.name), ['Demo NEW'], '应加载到新版本的插件代码，而不是 Node ESM 缓存的旧版本');
    assert.equal(fs.realpathSync(path.join(newLayout.link, 'index.mjs')), path.join(newLayout.real, 'index.mjs'));
  } finally { await loader.stop(); }
});

test('service：withPluginFsLock 把安装/更新与 refresh 的 load 串行化，load 不会在 pnpm 改写 node_modules 期间执行', async () => {
  const dataDir = path.join(tmpRoot, 'svc-lock');
  process.env.DSH_CUCKOO_DATA = dataDir;
  const pluginsDir = path.join(dataDir, 'magpie', 'plugins');
  writePluginsProject(pluginsDir, '0.2.92');
  const svc = new MagpieService({});
  const order = [];
  let releaseLoad; const loadGate = new Promise((resolve) => { releaseLoad = resolve; });
  let releaseInstall; const installGate = new Promise((resolve) => { releaseInstall = resolve; });
  svc.host = {
    child: {},
    async start() { return this; },
    async request(method, params) {
      if (method === 'load') { order.push('load-start'); await loadGate; order.push('load-end'); return { results: params.plugins.map((p) => ({ spec: p.spec, ok: true })) }; }
      if (method === 'providers') return [];
      return null;
    },
  };
  svc.rebuild = async () => {};
  // 1) refresh 先排入 load，load 未完成时发起改写：改写必须等 load 结束
  const refreshP = svc.refresh();
  await sleep(20);
  const writeP = svc.withPluginFsLock(async () => { order.push('pnpm-write-start'); await installGate; order.push('pnpm-write-end'); });
  await sleep(20);
  assert.deepEqual(order, ['load-start'], 'load 进行中时 pnpm 改写必须等待');
  releaseLoad();
  await refreshP;
  await sleep(20);
  assert.deepEqual(order, ['load-start', 'load-end', 'pnpm-write-start'], 'load 完成后 pnpm 改写才开始');
  releaseInstall();
  await writeP;
  assert.deepEqual(order, ['load-start', 'load-end', 'pnpm-write-start', 'pnpm-write-end']);
  // 2) 改写进行中发起 refresh：load 必须等改写结束（模拟更新完成后再加载新版本）
  order.length = 0;
  let releaseWrite2; const writeGate2 = new Promise((resolve) => { releaseWrite2 = resolve; });
  const write2 = svc.withPluginFsLock(async () => { order.push('write2-start'); await writeGate2; order.push('write2-end'); });
  await sleep(10);
  const refresh2 = svc.refresh();
  await sleep(20);
  assert.deepEqual(order, ['write2-start'], '改写进行中时 refresh 的 load 必须等待');
  releaseWrite2();
  await write2; await refresh2;
  assert.deepEqual(order, ['write2-start', 'write2-end', 'load-start', 'load-end'], '改写完成后 load 才执行');
  svc.dispose();
});

test('service：updatePlugin 在锁内调用 pnpm 安装（链接切到新版本并删旧目录），锁释放后 refresh 的 load 加载到新版本', async () => {
  const dataDir = path.join(tmpRoot, 'svc-update');
  process.env.DSH_CUCKOO_DATA = dataDir;
  const pluginsDir = path.join(dataDir, 'magpie', 'plugins');
  const layout = makePnpmLayout(pluginsDir, '0.2.92', 'Demo OLD');
  writePluginsProject(pluginsDir, '0.2.92');
  const svc = new MagpieService({});
  const order = [];
  let depth = 0;
  const origWithLock = svc.withPluginFsLock.bind(svc);
  svc.withPluginFsLock = (fn) => origWithLock(async () => { depth += 1; order.push('lock-enter'); try { return await fn(); } finally { depth -= 1; order.push('lock-exit'); } });
  // 模拟真实 pnpm 更新：改写 package.json 与链接、清理旧版本目录。必须在锁内执行。
  svc._installPlugin = async (spec) => {
    order.push('pnpm-install(depth=' + depth + ')');
    assert.equal(depth, 1, 'pnpm 安装必须在 withPluginFsLock 锁内');
    assert.match(spec, /^@fixture\/demo-auth@0\.2\.103$/);
    await sleep(30);
    const next = makePnpmLayout(pluginsDir, '0.2.103', 'Demo NEW');
    fs.rmSync(layout.versionDir, { recursive: true, force: true });
    writePluginsProject(pluginsDir, '0.2.103');
    return { ok: true, spec, version: '0.2.103', installSource: 'npm' };
  };
  // 真实 loader-host 子进程，加载 pnpm 形状的链接目录
  const env = { ...process.env, HOME: dataDir, USERPROFILE: dataDir, XDG_CONFIG_HOME: '', HOMEDRIVE: path.parse(dataDir).root.replace(/\\$/, ''), HOMEPATH: dataDir.slice(path.parse(dataDir).root.length - 1) };
  fs.mkdirSync(path.join(dataDir, 'magpie'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'magpie', 'auth.json'), '{}');
  const loader = spawnLoader(env);
  try {
    await loader.ready;
    svc.host = {
      child: {},
      async start() { return this; },
      async request(method, params) {
        order.push(method + '(depth=' + depth + ')');
        return loader.request(method, params);
      },
    };
    svc.rebuild = async () => {};
    // 初始加载：0.2.92
    await svc.refresh();
    let providers = await loader.request('providers', {});
    assert.deepEqual(providers.map((p) => p.name), ['Demo OLD']);
    order.length = 0;
    // 市场缓存写入 latest 0.2.103（fetchPluginLatest 走 fetchWithFallback；用全局 fetch mock 返回 npm 元数据）
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url) => ({
      ok: true, status: 200,
      async json() { return { 'dist-tags': { latest: '0.2.103' }, versions: { '0.2.103': { name: PKG, version: '0.2.103' } } }; },
      async text() { return JSON.stringify({ 'dist-tags': { latest: '0.2.103' } }); },
    });
    try {
      const out = await svc.updatePlugin(PKG);
      assert.equal(out.ok, true, JSON.stringify(out));
      assert.equal(out.from, '0.2.92');
      assert.equal(out.to, '0.2.103');
    } finally { globalThis.fetch = realFetch; }
    // 顺序：先在锁内完成 pnpm 安装（depth=1），锁释放后再进入锁内 load（depth=1）→ providers
    assert.deepEqual(order.slice(0, 7), ['lock-enter', 'pnpm-install(depth=1)', 'lock-exit', 'lock-enter', 'load(depth=1)', 'lock-exit', 'providers(depth=0)'], JSON.stringify(order));
    assert.ok(order.indexOf('pnpm-install(depth=1)') < order.indexOf('load(depth=1)'), 'load 必须在 pnpm 安装完成之后');
    providers = await loader.request('providers', {});
    assert.deepEqual(providers.map((p) => p.name), ['Demo NEW'], '更新后应加载到新版本，而不是旧版本或报 ENOENT');
  } finally { await loader.stop(); svc.dispose(); }
});