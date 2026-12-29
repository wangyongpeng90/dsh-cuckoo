// 隔离验收（四）：空响应/terminated 真实上游的 429/5xx 边界与配置模型展示（纯逻辑 + 本地 mock）。
// 这里补充验证「真实上游 429/5xx/400 上下文超限」在 generate.js 的分类与休息/切号行为。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckoo-accept-http-'));
process.env.DSH_CUCKOO_DATA = path.join(tmpRoot, 'cuckoo-data');
const results = [];
function check(name, pass, detail) { results.push({ name, pass: !!pass, detail: detail || '' }); console.log((pass ? 'PASS' : 'FAIL') + ' | ' + name + (detail ? ' | ' + detail : '')); }
const imp = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const { MagpieHost } = await imp('lib/magpie/host.js');
const { MagpieService } = await imp('lib/magpie/service.js');
const { magpieGenerate, REST_MS, asContextOverflow } = await imp('lib/magpie/generate.js');
const { resetStreamRetryChains, magpieRetryPolicyFor } = await imp('lib/magpie/stream-retry.js');
const { setMagpieSnapshot } = await imp('lib/magpie/state.js');
const hits = [];
let seq = [];
const server = http.createServer((req, res) => {
  let body = ''; req.on('data', (c) => body += c);
  req.on('end', () => {
    const auth = req.headers.authorization || '';
    const who = auth.includes('token-b') ? 'B' : 'A';
    hits.push(who);
    const mode = seq.length ? (seq.length > 1 ? seq.shift() : seq[0]) : 'ok';
    if (mode === '429') { res.writeHead(429, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'rate limit' } })); return; }
    if (mode === '402') { res.writeHead(402, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'insufficient balance' } })); return; }
    if (mode === '500') { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'upstream error' } })); return; }
    if (mode === 'ctx') { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'prompt is too long: 120000 tokens > 100000 maximum' } })); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'ok-' + who } }] }) + '\n\n');
    res.write('data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n\n');
    res.end();
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const pluginDir = path.join(tmpRoot, 'fixture'); fs.mkdirSync(pluginDir, { recursive: true });
fs.writeFileSync(path.join(pluginDir, 'package.json'), JSON.stringify({ name: '@fixture/http-auth', version: '1.0.0', type: 'module', main: './index.mjs' }));
fs.writeFileSync(path.join(pluginDir, 'index.mjs'), 'export default async function fixture(){return {config(c){c.provider??={};c.provider["http-demo"]={name:"Http Demo",npm:"@ai-sdk/openai-compatible",api:"http://127.0.0.1:' + port + '/v1",models:{"m":{name:"M"}}};},provider:{id:"http-demo",async models(){return {"m":{name:"M"}};}},auth:{provider:"http-demo",methods:[{type:"api",label:"API Key"}],async loader(getAuth){const a=await getAuth();return {baseURL:"http://127.0.0.1:' + port + '/v1",apiKey:a&&a.key||"token-a"};}}}}');
const home = path.join(tmpRoot, 'home'); fs.mkdirSync(home, { recursive: true });
const authPath = path.join(tmpRoot, 'cuckoo-data', 'magpie', 'auth.json'); fs.mkdirSync(path.dirname(authPath), { recursive: true });
fs.writeFileSync(authPath, JSON.stringify({ 'http-demo': { type: 'api', key: 'token-a' }, 'http-demo#b': { type: 'api', key: 'token-b' } }));
const host = new MagpieHost({ cwd: path.join(tmpRoot, 'cuckoo-data', 'magpie'), onLog: () => {} }); await host.start();
await host.request('load', { authPath, directory: path.join(tmpRoot, 'cuckoo-data', 'magpie'), plugins: [{ spec: '@fixture/http-auth', target: pluginDir, options: {} }] }, 30000);
const providers = await host.request('providers', {}, 10000);
const svc = new MagpieService(null); svc.host = host; svc.ready = true; svc.providers = providers;
const route = { routeId: 'cuckoo-magpie-http-demo', providerId: 'http-demo', account: 'http-demo', accounts: ['http-demo', 'http-demo#b'], routing: 'drain', name: 'Http Demo', npm: '@ai-sdk/openai-compatible', api: 'http://127.0.0.1:' + port + '/v1', models: [{ id: 'm', name: 'M', apiId: 'm', npm: '@ai-sdk/openai-compatible', url: '', inputModalities: ['text'] }], listError: '' };
svc.snapshot = { providers: { 'http-demo': { id: 'http-demo', accounts: [{ key: 'http-demo', label: 'A' }, { key: 'http-demo#b', label: 'B' }], routing: 'drain', allModels: [], selectedModels: ['m'], displayName: 'Http Demo', usage: false, checkin: false, options: [] } }, routes: { [route.routeId]: route } };
setMagpieSnapshot(svc.snapshot);
const deps = { getService: () => svc, getRoute: (id) => (id === route.routeId ? route : null), retrySleep: async () => {}, readyWait: { timeoutMs: 200, pollMs: 10 } };
const opts = (sid) => ({ provider: route.routeId, model: 'm', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } }], sessionId: sid, signal: new AbortController().signal });
async function collect(gen) { const chunks = []; try { for await (const c of gen) chunks.push(c); return { chunks, error: null }; } catch (e) { return { chunks, error: e }; } }
const policy = magpieRetryPolicyFor(route);

// 1) 429：立即休息 30 分钟并换号，不重试
resetStreamRetryChains(); hits.length = 0; seq = ['429', 'ok'];
const r429 = await collect(magpieGenerate(opts('s-429'), null, deps));
check('429 立即换号成功，且账号 A 进入 30 分钟休息', !r429.error && hits.join('') === 'AB' && svc.rest['http-demo']['http-demo'].until - Date.now() > REST_MS - 5000, 'hits=' + hits.join('') + ' rest=' + JSON.stringify(svc.rest['http-demo']['http-demo']).slice(0, 120));

// 2) 402 余额不足：立即换号
resetStreamRetryChains(); svc.rest = {}; svc.drains = {}; hits.length = 0; seq = ['402', 'ok'];
const r402 = await collect(magpieGenerate(opts('s-402'), null, deps));
check('402 额度不足立即换号成功', !r402.error && hits.join('') === 'AB', 'hits=' + hits.join(''));

// 3) 500：同账号重试 5 次后休息 30 分钟并换号（6 次 A + 第 7 次 B）
resetStreamRetryChains(); svc.rest = {}; svc.drains = {}; hits.length = 0; seq = ['500','500','500','500','500','500','ok'];
const r500 = await collect(magpieGenerate(opts('s-500'), null, deps));
check('5xx 同账号 6 次尝试后休息并换号成功', !r500.error && hits.join('') === 'AAAAAAB' && !!svc.rest['http-demo']['http-demo'], 'hits=' + hits.join('') + ' text=' + r500.chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''));

// 4) 400 上下文超限：不重试不换号，保留 CONTEXT_WINDOW_EXCEEDED 交 compaction
resetStreamRetryChains(); svc.rest = {}; svc.drains = {}; hits.length = 0; seq = ['ctx'];
const rctx = await collect(magpieGenerate(opts('s-ctx'), null, deps));
check('上下文超限保留 CONTEXT_WINDOW_EXCEEDED，不重试/不换号', rctx.error && rctx.error.code === 'CONTEXT_WINDOW_EXCEEDED' && rctx.error.failure && rctx.error.failure.code === 'CONTEXT_WINDOW_EXCEEDED' && hits.join('') === 'A' && !policy.retryableCodes.includes(rctx.error.failure.code), 'hits=' + hits.join('') + ' code=' + (rctx.error && rctx.error.code) + ' msg=' + (rctx.error && rctx.error.message.slice(0, 80)));

// 5) 多语言 CONTEXT_OVERFLOW 措辞通用识别（中/英/多厂商）
const patterns = ['prompt is too long: 120000 tokens > 100000 maximum', 'context_length_exceeded', 'This model\'s maximum context length is 128000 tokens', '输入内容超过模型最大长度', '提示词长度超出限制', '输入内容超长', 'input token count 5000 exceeds the maximum']; 
const failedPatterns = patterns.filter((p) => { const e = new Error(p); asContextOverflow(e, 400, p); return e.code !== 'CONTEXT_WINDOW_EXCEEDED'; });
check('多语言上下文超限措辞通用识别', failedPatterns.length === 0, 'failed=' + JSON.stringify(failedPatterns));

svc.dispose(); server.close(); try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {}
const failed = results.filter((r) => !r.pass);
console.log('\nSUMMARY: ' + (results.length - failed.length) + '/' + results.length + ' passed');
process.exit(failed.length ? 1 : 0);