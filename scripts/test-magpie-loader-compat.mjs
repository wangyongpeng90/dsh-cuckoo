// 加载器端到端兼容性回归测试（见 docs/requirements/261229-d5pl4y-compat-audit.md）：
// - 插件 config 模型的 free / rate / rateWas（含 "x0.03" 字符串）不再被丢弃；
// - provider.models 返回的模型若把 reasoning / attachment / modalities 放在顶层，会并入 capabilities；
// - 请求 URL 使用模型级 api.url（modelUrl），loader 给了 provider 级 baseURL 时按 magpie pluginRequestBase 规则处理 /v1；
// - chat.headers 收到 sessionID 并能加请求头；
// - 插件 auth.same(a, b) 判定同一账号：返回 true 合并、false 不合并、undefined 回退通用规则。
// 只用合成插件与本地 fixture fetch，不访问网络。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOADER = path.join(HERE, '..', 'lib', 'magpie', 'loader-host.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckoo-loader-compat-'));
const home = path.join(dir, 'home');
const authPath = path.join(dir, 'cuckoo', 'auth.json');
fs.mkdirSync(home, { recursive: true });
fs.mkdirSync(path.dirname(authPath), { recursive: true });

const plugin = path.join(dir, 'fixture-compat.mjs');
fs.writeFileSync(plugin, [
  'export function AcmeCompatAuthPlugin() {',
  '  return {',
  '    config(c) {',
  '      c.provider ??= {};',
  '      c.provider["acme-compat"] = {',
  '        name: "Acme Compat",',
  '        api: "https://api.acme.test/v2",',
  '        npm: "@ai-sdk/openai-compatible",',
  '        models: {',
  '          "acme-chat": { name: "Acme Chat", limit: { context: 128000, output: 8192 }, reasoning: true, attachment: true, modalities: { input: ["text", "image"], output: ["text"] }, free: true, rate: "x0.03", rateWas: "x0.1" },',
  '          "acme-plain": { name: "Acme Plain" },',
  '        },',
  '      };',
  '    },',
  '    auth: {',
  '      provider: "acme-compat",',
  '      methods: [{ type: "api", label: "API key", labels: { zh: "API 密钥（中文标签）", "zh-TW": "API 金鑰" }, authorize: async (inputs) => ({ type: "success", key: inputs.key, metadata: { uid: inputs.uid, tenant: inputs.tenant } }) }],',
  '      same(a, b) {',
  '        const ua = a?.metadata?.uid, ub = b?.metadata?.uid;',
  '        if (!ua || !ub) return undefined;',
  '        if (ua !== ub) return false;',
  '        const ta = a?.metadata?.tenant || "", tb = b?.metadata?.tenant || "";',
  '        return ta === tb;',
  '      },',
  '      loader: async () => ({',
  '        baseURL: "https://api.acme.test/v2",',
  '        fetch: async (url, init) => {',
  '          const h = {};',
  '          for (const [k, v] of init.headers.entries()) h[k] = v;',
  '          return new Response(JSON.stringify({ url, headers: h }), { status: 200, headers: { "content-type": "application/json" } });',
  '        },',
  '      }),',
  '    },',
  '    provider: {',
  '      id: "acme-compat",',
  '      async models() {',
  '        return {',
  '          "acme-live": { name: "Acme Live", api: { id: "acme-live", url: "https://api.acme.test/v3", npm: "@ai-sdk/openai-compatible" }, limit: { context: 200000, output: 16384 }, reasoning: true, attachment: true, modalities: { input: ["text", "image"], output: ["text"] }, variants: { low: {}, high: {} }, free: true, rate: "x0.5" },',
  '        };',
  '      },',
  '    },',
  '    "chat.headers": async (input, output) => { output.headers["x-acme-session"] = String(input.sessionID || ""); },',
  '  };',
  '}',
].join('\n'));

const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: '', HOMEDRIVE: path.parse(home).root.replace(/\\$/, ''), HOMEPATH: home.slice(path.parse(home).root.length - 1) };
const child = spawn(process.execPath, [LOADER], { cwd: HERE, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
let buf = ''; let nextId = 1;
const pending = new Map();
const events = new Map();
const ready = new Promise((resolve, reject) => {
  child.once('error', reject);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk; let pos;
    while ((pos = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, pos); buf = buf.slice(pos + 1); if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.event === 'ready') { resolve(); continue; }
      if (msg.event) {
        if (msg.id && events.has(msg.id)) events.get(msg.id).push(msg);
        continue;
      }
      if (msg.id && pending.has(msg.id)) { const p = pending.get(msg.id); pending.delete(msg.id); if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result); }
    }
  });
});
const request = (method, params) => new Promise((resolve, reject) => { const id = nextId++; pending.set(id, { resolve, reject }); child.stdin.write(JSON.stringify({ id, method, params }) + '\n'); });
const fetchStream = (params) => new Promise((resolve, reject) => {
  const id = nextId++;
  events.set(id, []);
  const timer = setTimeout(() => { pending.delete(id); events.delete(id); reject(new Error('fetch 超时')); }, 8000);
  pending.set(id, {
    resolve: (result) => {
      clearTimeout(timer);
      const list = events.get(id) || []; events.delete(id);
      let head = null; const chunks = [];
      for (const m of list) { if (m.event === 'head') head = m.status; else if (m.event === 'chunk') chunks.push(Buffer.from(m.data, 'base64')); }
      resolve({ result, head, chunks });
    },
    reject: (error) => { clearTimeout(timer); events.delete(id); reject(error); },
  });
  child.stdin.write(JSON.stringify({ id, method: 'fetch', params }) + '\n');
});
const stop = () => new Promise((resolve) => { if (child.exitCode !== null) return resolve(); child.once('exit', resolve); child.stdin.end(); setTimeout(() => { try { child.kill(); } catch (_) {} resolve(); }, 2500).unref(); });

try {
  await ready;
  const loaded = await request('load', { authPath, directory: dir, plugins: [{ spec: 'fixture-compat', target: plugin, options: {} }] });
  assert.ok(loaded.results.every((r) => r.ok), '合成插件应加载成功');
  const providers = await request('providers', {});
  const p = providers.find((x) => x.id === 'acme-compat');
  assert.ok(p, '应加载 acme-compat provider');
  assert.deepEqual(p.methods[0].labels, { zh: "API 密钥（中文标签）", "zh-TW": "API 金鑰" }, '登录方式的 labels 本地化标签透传');
  // 1. config 模型保留 free / rate / rateWas（字符串倍率可解析）
  assert.equal(p.configModels['acme-chat'].free, true);
  assert.equal(p.configModels['acme-chat'].rate, 0.03);
  assert.equal(p.configModels['acme-chat'].rateWas, 0.1);
  assert.equal(p.configModels['acme-plain'].free, false);
  assert.equal(p.configModels['acme-plain'].rate, 0);

  // 3. auth.same：同 uid 同租户合并；同 uid 不同租户不合并；不同 uid 不合并
  const a1 = await request('apiKey', { provider: 'acme-compat', method: 0, inputs: { key: 'k1', uid: 'u1', tenant: 't1' } });
  assert.equal(a1.ok, true);
  assert.equal(a1.account, 'acme-compat');
  const a2 = await request('apiKey', { provider: 'acme-compat', method: 0, inputs: { key: 'k2', uid: 'u1', tenant: 't2' } });
  assert.equal(a2.ok, true);
  assert.notEqual(a2.account, 'acme-compat', '同 uid 不同租户不能合并');
  assert.match(a2.account, /^acme-compat#/);
  const a3 = await request('apiKey', { provider: 'acme-compat', method: 0, inputs: { key: 'k3', uid: 'u2', tenant: 't1' } });
  assert.match(a3.account, /^acme-compat#/);
  assert.notEqual(a3.account, a2.account);
  const a4 = await request('apiKey', { provider: 'acme-compat', method: 0, inputs: { key: 'k4', uid: 'u1', tenant: 't1' } });
  assert.equal(a4.account, 'acme-compat', '同 uid 同租户应合并回已有账号');
  const auth = JSON.parse(fs.readFileSync(authPath, 'utf8'));
  assert.equal(Object.keys(auth).filter((k) => k === 'acme-compat' || k.startsWith('acme-compat#')).length, 3, '三次不同账号 + 一次合并 = 3 个账号');
  assert.equal(auth['acme-compat'].key, 'k4');
  // 2. provider.models 返回的顶层 reasoning/attachment/modalities 并入 capabilities
  const listed = await request('models', { provider: 'acme-compat', account: 'acme-compat' });
  assert.equal(listed.ok, true);
  assert.equal(listed.models['acme-live'].capabilities.reasoning, true);
  assert.equal(listed.models['acme-live'].capabilities.attachment, true);
  assert.equal(listed.models['acme-live'].capabilities.input.image, true);
  assert.equal(listed.models['acme-live'].free, true);
  assert.equal(listed.models['acme-live'].rate, 0.5);
  // 4. fetch：模型级 api.url 决定端点；Anthropic 协议时 /v1 + /messages
  const body = Buffer.from(JSON.stringify({ model: 'acme-live', messages: [] }), 'utf8').toString('base64');
  const r1 = await fetchStream({ provider: 'acme-compat', account: 'acme-compat', model: 'acme-live', npm: '@ai-sdk/anthropic', protocol: 'anthropic', modelUrl: 'https://api.acme.test/v1', url: '', method: 'POST', headers: {}, body, session: 'sess-1', effort: '' });
  const json1 = JSON.parse(Buffer.concat(r1.chunks).toString('utf8'));
  assert.equal(json1.url, 'https://api.acme.test/v2/v1/messages', 'loader baseURL 为 /v2、模型 api.url 为 /v1 且走 Anthropic 时按 magpie pluginRequestBase 补 /v1');
  assert.equal(json1.headers['x-acme-session'], 'sess-1', 'chat.headers 收到 sessionID 并加头');
  const r2 = await fetchStream({ provider: 'acme-compat', account: 'acme-compat', model: 'acme-live', npm: '@ai-sdk/openai-compatible', protocol: 'chat', modelUrl: 'https://api.acme.test/v3', url: '', method: 'POST', headers: {}, body, session: '', effort: '' });
  const json2 = JSON.parse(Buffer.concat(r2.chunks).toString('utf8'));
  assert.equal(json2.url, 'https://api.acme.test/v2/chat/completions', 'loader baseURL 优先于模型 api.url（与 magpie pluginRequestBase 一致）');
} finally {
  await stop();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
}
console.log('loader compat tests passed');

