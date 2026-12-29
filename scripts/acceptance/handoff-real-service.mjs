// 隔离验收：热重载期间安装插件后刷新交接（service 层 + 真实 loader-host 子进程 + 合成插件），
// 以及 provider 展示名、config 模型 free/rate、登录方式 labels 透传。不读写真实 ~/.dsh / ~/.config/magpie。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckoo-accept-handoff-'));
process.env.DSH_CUCKOO_DATA = path.join(tmpRoot, 'cuckoo-data');
const home = path.join(tmpRoot, 'home'); fs.mkdirSync(home, { recursive: true });
process.env.HOME = home; process.env.USERPROFILE = home; process.env.XDG_CONFIG_HOME = '';
const results = [];
function check(name, pass, detail) { results.push({ name, pass: !!pass, detail: detail || '' }); console.log((pass ? 'PASS' : 'FAIL') + ' | ' + name + (detail ? ' | ' + detail : '')); }
const imp = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const { MagpieService } = await imp('lib/magpie/service.js');
const { MagpieHost } = await imp('lib/magpie/host.js');

// 合成两个插件包：acme（配置里带 free/rate + 中文 labels）与 beta（另一个通用 provider）
function writePlugin(dir, { id, label, models }) {
  const pkg = path.join(dir, 'fixture-' + id); fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@fixture/' + id + '-auth', version: '1.0.0', type: 'module', main: './index.mjs' }));
  fs.writeFileSync(path.join(pkg, 'index.mjs'), [
    'export default async function fixture() { return {',
    '  config(c) { c.provider ??= {}; c.provider["' + id + '"] = { name: ' + JSON.stringify(label) + ', npm: "@ai-sdk/openai-compatible", api: "https://example.invalid/v1", models: ' + JSON.stringify(models) + ' }; },',
    '  provider: { id: "' + id + '", async models() { return {}; } },',
    '  auth: { provider: "' + id + '", methods: [{ type: "api", label: "API key", labels: { zh: "API 密钥" } }, { type: "oauth", label: "Sign in with ' + label + '", prompts: [{ type: "text", key: "phone", message: "Phone" }, { type: "password", key: "password", message: "Password" }] }], async loader() { return { baseURL: "https://example.invalid/v1", apiKey: "k" }; } },',
    '}; }',
  ].join('\n'));
  return pkg;
}
const pluginsDir = path.join(process.env.DSH_CUCKOO_DATA, 'magpie', 'plugins');
fs.mkdirSync(pluginsDir, { recursive: true });
const acmePkg = writePlugin(tmpRoot, { id: 'acme', label: 'Acme AI', models: { 'acme-fast': { name: 'Acme Fast', limit: { context: 128000, output: 8192 }, reasoning: true, modalities: { input: ['text', 'image'] }, free: true, rate: 'x0.03', rateWas: 'x0.1' } } });
const betaPkg = writePlugin(tmpRoot, { id: 'beta', label: 'Beta Cloud', models: { 'beta-1': { name: 'Beta 1' } } });
// 把合成包复制到隔离的 plugins/node_modules 下（service 的 pluginTarget 读这里）
function installPluginDir(pkg, name) {
  const dest = path.join(pluginsDir, 'node_modules', name);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(pkg, dest, { recursive: true });
  return dest;
}
installPluginDir(acmePkg, '@fixture/acme-auth');
fs.writeFileSync(path.join(pluginsDir, 'package.json'), JSON.stringify({ name: 'dsh-cuckoo-magpie-plugins', private: true, dependencies: { '@fixture/acme-auth': '1.0.0' } }));
const authPath = path.join(process.env.DSH_CUCKOO_DATA, 'magpie', 'auth.json');
fs.writeFileSync(authPath, JSON.stringify({ acme: { type: 'api', key: 'sk-acme' } }));

// 用真实 MagpieService + 真实 loader-host 子进程：start() 会真实 load 插件、拉 provider 与模型
const ctx = { get: () => null };
const oldGen = new MagpieService(ctx);
await oldGen.start();
await oldGen.refresh();
const st1 = oldGen.status();
check('真实 service + loader-host 启动并加载 acme', st1.ready === true && st1.providers.some((p) => p.id === 'acme'), 'providers=' + st1.providers.map((p) => p.id).join(','));
const acme = st1.providers.find((p) => p.id === 'acme');
check('config 模型 free/rate 保留', acme.allModels.some((m) => m.id === 'acme-fast' && m.free === true && m.rate === 0.03 && m.rateWas === 0.1), JSON.stringify(acme.allModels.map((m) => ({ id: m.id, free: m.free, rate: m.rate, rateWas: m.rateWas }))));
check('登录方式 labels 透传 + 密码 prompt 标记', acme.methods[0].labels && acme.methods[0].labels.zh === 'API 密钥' && acme.methods[1].hasPrompts === true && acme.methods[1].hasSecretPrompt === true, JSON.stringify(acme.methods));

// 模拟热重载：旧一代 dispose，新一代启动（此时读到的是安装前的清单）
oldGen.dispose();
const newGen = new MagpieService(ctx);
const starting = newGen.start();
await new Promise((r) => setTimeout(r, 150));
// 旧一代上在途安装完成：写 package.json + 安装 beta 包，再调用旧一代 refresh()
installPluginDir(betaPkg, '@fixture/beta-auth');
fs.writeFileSync(path.join(pluginsDir, 'package.json'), JSON.stringify({ name: 'dsh-cuckoo-magpie-plugins', private: true, dependencies: { '@fixture/acme-auth': '1.0.0', '@fixture/beta-auth': '1.0.0' } }));
await oldGen.refresh();
await starting;
await new Promise((r) => setTimeout(r, 900));
const st2 = newGen.status();
check('热重载交接：旧一代 refresh 转交当前一代，新 provider 出现', st2.ready === true && st2.providers.some((p) => p.id === 'beta') && st2.providers.some((p) => p.id === 'acme'), 'providers=' + st2.providers.map((p) => p.id).join(',') + ' installed=' + st2.installed.map((p) => p.name).join(','));
newGen.dispose();

// 展示名：只取插件 name，无 name 回退 id；不再有内置 id → 展示名硬映射（纯函数）
const { providerDisplayName } = await imp('lib/magpie/display-name.js');
check('provider 展示名：内置 id 也只返回插件 name', providerDisplayName('workbuddy-ai', 'WorkBuddy AI') === 'WorkBuddy AI' && providerDisplayName('qoder', 'Qoder') === 'Qoder', '');
check('provider 展示名：未知/空 name 回退 id', providerDisplayName('acme', 'Acme AI') === 'Acme AI' && providerDisplayName('unknown-provider') === 'unknown-provider' && providerDisplayName('workbuddy-ai') === 'workbuddy-ai', '');

try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {}
const failed = results.filter((r) => !r.pass);
console.log('\nSUMMARY: ' + (results.length - failed.length) + '/' + results.length + ' passed');
process.exit(failed.length ? 1 : 0);