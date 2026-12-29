// 隔离验收（五）：首包前 terminated（上游 accept 后直接断 socket）→ 内部重试/切号成功；真实 loader-host + 本地 server。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckoo-accept-prehead-'));
process.env.DSH_CUCKOO_DATA = path.join(tmpRoot, 'cuckoo-data');
const results = [];
function check(name, pass, detail) { results.push({ name, pass: !!pass, detail: detail || '' }); console.log((pass ? 'PASS' : 'FAIL') + ' | ' + name + (detail ? ' | ' + detail : '')); }
const imp = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const { MagpieHost } = await imp('lib/magpie/host.js');
const { MagpieService } = await imp('lib/magpie/service.js');
const { magpieGenerate } = await imp('lib/magpie/generate.js');
const { resetStreamRetryChains } = await imp('lib/magpie/stream-retry.js');
const { setMagpieSnapshot } = await imp('lib/magpie/state.js');
const hits = [];
let plan = [];
const server = http.createServer((req, res) => {
  let body = ''; req.on('data', (c) => body += c);
  req.on('end', () => {
    const who = (req.headers.authorization || '').includes('token-b') ? 'B' : 'A';
    hits.push(who);
    const mode = plan.length ? (plan.length > 1 ? plan.shift() : plan[0]) : 'ok';
    if (mode === 'destroy') { req.socket.destroy(); return; }
    if (mode === 'hangup') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.flushHeaders(); setTimeout(() => req.socket.destroy(), 30); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'ok-' + who } }] }) + '\n\n');
    res.write('data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n\n');
    res.end();
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const pluginDir = path.join(tmpRoot, 'fixture'); fs.mkdirSync(pluginDir, { recursive: true });
fs.writeFileSync(path.join(pluginDir, 'package.json'), JSON.stringify({ name: '@fixture/pre-auth', version: '1.0.0', type: 'module', main: './index.mjs' }));
fs.writeFileSync(path.join(pluginDir, 'index.mjs'), 'export default async function fixture(){return {config(c){c.provider??={};c.provider["pre-demo"]={name:"Pre Demo",npm:"@ai-sdk/openai-compatible",api:"http://127.0.0.1:' + port + '/v1",models:{"m":{name:"M"}}};},provider:{id:"pre-demo",async models(){return {"m":{name:"M"}};}},auth:{provider:"pre-demo",methods:[{type:"api",label:"API Key"}],async loader(getAuth){const a=await getAuth();return {baseURL:"http://127.0.0.1:' + port + '/v1",apiKey:a&&a.key||"token-a"};}}}}');
const home = path.join(tmpRoot, 'home'); fs.mkdirSync(home, { recursive: true });
const authPath = path.join(tmpRoot, 'cuckoo-data', 'magpie', 'auth.json'); fs.mkdirSync(path.dirname(authPath), { recursive: true });
fs.writeFileSync(authPath, JSON.stringify({ 'pre-demo': { type: 'api', key: 'token-a' }, 'pre-demo#b': { type: 'api', key: 'token-b' } }));
const host = new MagpieHost({ cwd: path.join(tmpRoot, 'cuckoo-data', 'magpie'), onLog: () => {} }); await host.start();
await host.request('load', { authPath, directory: path.join(tmpRoot, 'cuckoo-data', 'magpie'), plugins: [{ spec: '@fixture/pre-auth', target: pluginDir, options: {} }] }, 30000);
const providers = await host.request('providers', {}, 10000);
const svc = new MagpieService(null); svc.host = host; svc.ready = true; svc.providers = providers;
const route = { routeId: 'cuckoo-magpie-pre-demo', providerId: 'pre-demo', account: 'pre-demo', accounts: ['pre-demo', 'pre-demo#b'], routing: 'drain', name: 'Pre Demo', npm: '@ai-sdk/openai-compatible', api: 'http://127.0.0.1:' + port + '/v1', models: [{ id: 'm', name: 'M', apiId: 'm', npm: '@ai-sdk/openai-compatible', url: '', inputModalities: ['text'] }], listError: '' };
svc.snapshot = { providers: { 'pre-demo': { id: 'pre-demo', accounts: [{ key: 'pre-demo', label: 'A' }, { key: 'pre-demo#b', label: 'B' }], routing: 'drain', allModels: [], selectedModels: ['m'], displayName: 'Pre Demo', usage: false, checkin: false, options: [] } }, routes: { [route.routeId]: route } };
setMagpieSnapshot(svc.snapshot);
const deps = { getService: () => svc, getRoute: (id) => (id === route.routeId ? route : null), retrySleep: async () => {}, readyWait: { timeoutMs: 200, pollMs: 10 } };
const opts = () => ({ provider: route.routeId, model: 'm', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } }], sessionId: 's-pre', signal: new AbortController().signal });
async function collect(gen) { const chunks = []; try { for await (const c of gen) chunks.push(c); return { chunks, error: null }; } catch (e) { return { chunks, error: e }; } }
// 首包前 socket 断开：同账号重试 5 次后第 7 次切 B 成功（内部重试，不交 DSH）
resetStreamRetryChains(); hits.length = 0; plan = ['destroy','destroy','destroy','destroy','destroy','destroy','ok'];
const r1 = await collect(magpieGenerate(opts(), null, deps));
check('首包前 terminated：同账号 6 次后切 B 内部成功', !r1.error && hits.join('') === 'AAAAAAB' && r1.chunks.some((c) => c.type === 'text-delta' && c.text === 'ok-B'), 'hits=' + hits.join('') + ' text=' + r1.chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''));
// 200 已返回后立即断流（无任何分片 yield）：内部重试，不交 DSH
resetStreamRetryChains(); svc.rest = {}; svc.drains = {}; hits.length = 0; plan = ['hangup','ok'];
const r2 = await collect(magpieGenerate({ ...opts(), sessionId: 's-hangup' }, null, deps));
check('200 后无分片即断流：内部重试同账号成功、不重复输出', !r2.error && hits.join('') === 'AA' && r2.chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join('') === 'ok-A', 'hits=' + hits.join('') + ' err=' + (r2.error && r2.error.message));
svc.dispose(); server.close(); try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {}
const failed = results.filter((r) => !r.pass);
console.log('\nSUMMARY: ' + (results.length - failed.length) + '/' + results.length + ' passed');
process.exit(failed.length ? 1 : 0);