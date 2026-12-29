// 只读加载本机已安装的真实 Magpie 社区插件（不读取/打印任何真实 auth；authPath/HOME 均指向临时目录）。
// 断言通用结构：provider id、展示名、登录方式、configModels，不针对具体插件做业务断言。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const LOADER = path.join(ROOT, 'lib/magpie/loader-host.js');
const realBase = path.join(os.homedir(), '.dsh', 'cuckoo', 'magpie', 'plugins', 'node_modules', '@magpie-community');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckoo-accept-real-plugins-'));
const home = path.join(tmpRoot, 'home'); fs.mkdirSync(home, { recursive: true });
const authPath = path.join(tmpRoot, 'auth.json'); fs.writeFileSync(authPath, '{}');
const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: '', HOMEDRIVE: path.parse(home).root.replace(/\\$/, ''), HOMEPATH: home.slice(path.parse(home).root.length - 1) };
const results = [];
function check(name, pass, detail) { results.push({ name, pass: !!pass, detail: detail || '' }); console.log((pass ? 'PASS' : 'FAIL') + ' | ' + name + (detail ? ' | ' + detail : '')); }
const names = fs.existsSync(realBase) ? fs.readdirSync(realBase).filter((n) => fs.existsSync(path.join(realBase, n, 'package.json'))) : [];
check('本机存在已安装的真实社区插件目录（只读）', names.length > 0, names.join(', '));
const plugins = names.map((name) => ({ spec: '@magpie-community/' + name, target: path.join(realBase, name), options: {} }));
const child = spawn(process.execPath, [LOADER], { cwd: path.join(ROOT, 'lib/magpie'), env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
let buf = ''; const pending = new Map(); let nextId = 1; const logs = [];
const ready = new Promise((resolve, reject) => { child.once('error', reject); child.stdout.setEncoding('utf8'); child.stdout.on('data', (chunk) => { buf += chunk; let pos; while ((pos = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, pos); buf = buf.slice(pos + 1); if (!line.trim()) continue; const msg = JSON.parse(line); if (msg.event === 'ready') resolve(); else if (msg.event === 'log') logs.push(String(msg.message || '').slice(0, 200)); else if (msg.id && pending.has(msg.id)) { const p = pending.get(msg.id); pending.delete(msg.id); if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result); } } }); });
const request = (method, params) => new Promise((resolve, reject) => { const id = nextId++; pending.set(id, { resolve, reject }); child.stdin.write(JSON.stringify({ id, method, params }) + '\n'); });
const stop = () => new Promise((resolve) => { if (child.exitCode !== null) return resolve(); child.once('exit', resolve); child.stdin.end(); setTimeout(() => { try { child.kill(); } catch (_) {} resolve(); }, 2500).unref(); });
try {
  await ready;
  const loaded = await request('load', { authPath, directory: tmpRoot, plugins });
  check('全部真实插件包可被 loader-host 加载', loaded.results.every((r) => r.ok), JSON.stringify(loaded.results.map((r) => ({ spec: r.spec, ok: r.ok, error: r.ok ? undefined : String(r.error).slice(0, 120) }))));
  const providers = await request('providers', {});
  check('至少暴露一个 provider，且都有 id/displayName/methods/configModels', providers.length > 0 && providers.every((p) => typeof p.id === 'string' && p.id && typeof p.displayName === 'string' && p.displayName && Array.isArray(p.methods) && p.configModels && typeof p.configModels === 'object'), providers.map((p) => p.id + ':' + p.displayName + ':' + p.methods.length + 'methods:' + Object.keys(p.configModels).length + 'models').join(' | '));
  const withSecret = providers.filter((p) => (p.methods || []).some((m) => m.hasSecretPrompt));
  check('带 prompts 的登录方式标记 hasSecretPrompt（任意插件通用）', providers.some((p) => (p.methods || []).some((m) => m.hasPrompts)), 'hasPrompts providers=' + providers.filter((p) => (p.methods || []).some((m) => m.hasPrompts)).map((p) => p.id).join(',') + ' hasSecret=' + withSecret.map((p) => p.id).join(','));
  // 每个 provider 用空 auth 调 models：应返回 ok 或 ok:false（未登录），不得抛异常或泄露真实令牌
  for (const p of providers) {
    const r = await request('models', { provider: p.id });
    check('models（未登录、隔离 auth）安全返回：' + p.id, r && typeof r === 'object' && typeof r.ok === 'boolean' && Array.isArray(r.models || {}) === false, 'ok=' + (r && r.ok) + ' error=' + String((r && r.error) || '').slice(0, 100));
  }
  check('加载日志不含真实凭据（无 access/refresh 输出）', !logs.some((l) => /access-token|refresh-token/i.test(l)), logs.length + ' log lines');
} finally { await stop(); try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {} }
const failed = results.filter((r) => !r.pass);
console.log('\nSUMMARY: ' + (results.length - failed.length) + '/' + results.length + ' passed');
process.exit(failed.length ? 1 : 0);