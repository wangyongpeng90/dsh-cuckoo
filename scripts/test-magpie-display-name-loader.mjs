// 加载器端到端验证：providers 返回 displayName（官方内置订阅中文名优先，插件 name 回退）。不访问网络。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOADER = path.join(HERE, '..', 'lib', 'magpie', 'loader-host.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckoo-display-name-'));
const home = path.join(dir, 'home');
const authPath = path.join(dir, 'cuckoo', 'auth.json');
fs.mkdirSync(home, { recursive: true });
fs.mkdirSync(path.dirname(authPath), { recursive: true });

// 合成插件：按 WorkBuddy / Qoder 的真实插件形态导出 config.provider[id].name
const plugin = path.join(dir, 'fixture-display.mjs');
fs.writeFileSync(plugin, [
  'export function WorkBuddyAIAuthPlugin() { return { config: (c) => { c.provider ??= {}; c.provider["workbuddy-ai"] = { name: "WorkBuddy AI", api: "https://www.workbuddy.ai/v2", models: {} }; }, auth: { provider: "workbuddy-ai", methods: [] } }; }',
  'export function WorkBuddyAuthPlugin() { return { config: (c) => { c.provider ??= {}; c.provider["workbuddy"] = { name: "WorkBuddy", api: "https://copilot.tencent.com/v2", models: {} }; }, auth: { provider: "workbuddy", methods: [] } }; }',
  'export function AcmeAuthPlugin() { return { config: (c) => { c.provider ??= {}; c.provider["acme"] = { name: "Acme AI", api: "https://acme.example/v1", models: {} }; }, auth: { provider: "acme", methods: [] } }; }',
].join('\n'));

const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: '', HOMEDRIVE: path.parse(home).root.replace(/\\$/, ''), HOMEPATH: home.slice(path.parse(home).root.length - 1) };
const child = spawn(process.execPath, [LOADER], { cwd: HERE, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
let buf = ''; let nextId = 1; const pending = new Map();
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

try {
  await ready;
  const loaded = await request('load', { authPath, directory: dir, plugins: [{ spec: 'fixture-display', target: plugin, options: {} }] });
  assert.ok(loaded.results.every((r) => r.ok), '合成插件应加载成功');
  const providers = await request('providers', {});
  const byId = Object.fromEntries(providers.map((p) => [p.id, p]));
  assert.equal(byId['workbuddy-ai'].name, 'WorkBuddy AI', '插件原始 name 保持不动');
  assert.equal(byId['workbuddy-ai'].displayName, 'WorkBuddy 国际版 (WorkBuddy AI)');
  assert.equal(byId['workbuddy'].name, 'WorkBuddy');
  assert.equal(byId['workbuddy'].displayName, 'WorkBuddy (CodeBuddy)');
  assert.equal(byId['acme'].name, 'Acme AI');
  assert.equal(byId['acme'].displayName, 'Acme AI', '非内置订阅沿用插件 name');
} finally {
  await stop();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
}
console.log('display name loader tests passed');
