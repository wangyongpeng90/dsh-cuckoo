// 隔离验收：真实 loader-host 子进程 + 合成插件 + 本地 SSE 上游，验证流式 terminated / 空响应 / 重试切号。
// 不读写 ~/.dsh / ~/.config/magpie：所有数据用系统临时目录，HOME/USERPROFILE/XDG_CONFIG_HOME 都指向临时目录。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const LOADER = path.join(ROOT, 'lib/magpie/loader-host.js');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckoo-accept-stream-'));
process.env.DSH_CUCKOO_DATA = path.join(tmpRoot, 'cuckoo-data');
const results = [];
function check(name, pass, detail) { results.push({ name, pass: !!pass, detail: detail || '' }); console.log((pass ? 'PASS' : 'FAIL') + ' | ' + name + (detail ? ' | ' + detail : '')); }

// --- 本地上游：按路径/请求序号返回不同行为 ---
const sse = (obj) => 'data: ' + JSON.stringify(obj) + '\n\n';
const upstreamHits = [];
let mode = 'ok';
let modeSeq = [];
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    let parsed = null; try { parsed = JSON.parse(body); } catch (_) {}
    const auth = req.headers.authorization || '';
    upstreamHits.push({ url: req.url, auth, model: parsed && parsed.model });
    // 场景 2 需要在第 6 次（A 用完）后让 B 恢复正常；用 modeSeq 控制按命中次数切换行为。
    const effectiveMode = modeSeq.length ? (modeSeq.length > 1 ? modeSeq.shift() : modeSeq[0]) : mode;
    if (effectiveMode === 'terminated') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(sse({ choices: [{ delta: { reasoning_content: 'partial-think' } }] }));
      setTimeout(() => { try { res.socket.destroy(); } catch (_) {} }, 80);
      return;
    }
    if (effectiveMode === 'reasoning-only') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(sse({ choices: [{ delta: { reasoning_content: 'only thinking' } }] }));
      res.write(sse({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 } }));
      res.end();
      return;
    }
    if (effectiveMode === 'empty-stop') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(sse({ choices: [{ delta: {}, finish_reason: 'stop' }] }));
      res.end();
      return;
    }
    // 正常正文
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(sse({ choices: [{ delta: { content: 'hello from ' + (auth.includes('token-b') ? 'B' : 'A') } }] }));
    res.write(sse({ choices: [{ delta: {}, finish_reason: 'stop' }] }));
    res.end();
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

// --- 合成插件：两个账号共用上游，loader 返回 apiKey=token-a/token-b，fetch 直连本地 ---
const pluginDir = path.join(tmpRoot, 'fixture-plugin');
fs.mkdirSync(pluginDir, { recursive: true });
fs.writeFileSync(path.join(pluginDir, 'package.json'), JSON.stringify({ name: '@fixture/accept-auth', version: '1.0.0', type: 'module', main: './index.mjs' }));
fs.writeFileSync(path.join(pluginDir, 'index.mjs'), [
  'export default async function fixture() {',
  '  return {',
  '    config(c) { c.provider ??= {}; c.provider["accept-demo"] = { name: "Accept Demo", npm: "@ai-sdk/openai-compatible", api: "http://127.0.0.1:' + port + '/v1", models: { "demo-model": { name: "Demo Model" } } }; },',
  '    provider: { id: "accept-demo", async models() { return { "demo-model": { name: "Demo Model" } }; } },',
  '    auth: {',
  '      provider: "accept-demo",',
  '      methods: [{ type: "api", label: "API Key" }],',
  '      async loader(getAuth) { const a = await getAuth(); return { baseURL: "http://127.0.0.1:' + port + '/v1", apiKey: a && a.key ? a.key : "token-a" }; },',
  '    },',
  '  };',
  '}',
].join('\n'));

const home = path.join(tmpRoot, 'home');
fs.mkdirSync(home, { recursive: true });
const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: '', HOMEDRIVE: path.parse(home).root.replace(/\\$/, ''), HOMEPATH: home.slice(path.parse(home).root.length - 1) };
const authPath = path.join(tmpRoot, 'cuckoo-data', 'magpie', 'auth.json');
fs.mkdirSync(path.dirname(authPath), { recursive: true });
fs.writeFileSync(authPath, JSON.stringify({ 'accept-demo': { type: 'api', key: 'token-a' }, 'accept-demo#b': { type: 'api', key: 'token-b' } }));

// 用真实 MagpieHost 子进程，避免自己重写协议细节
const { pathToFileURL } = await import('node:url');
const imp = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const { MagpieHost } = await imp('lib/magpie/host.js');
const { MagpieService } = await imp('lib/magpie/service.js');
const { magpieGenerate, EMPTY_RESPONSE_CODE } = await imp('lib/magpie/generate.js');
const { MAGPIE_STREAM_RETRY_CODE, magpieRetryPolicyFor, resetStreamRetryChains } = await imp('lib/magpie/stream-retry.js');

const host = new MagpieHost({ cwd: path.join(tmpRoot, 'cuckoo-data', 'magpie'), onLog: () => {} });
await host.start();
await host.request('load', { authPath, directory: path.join(tmpRoot, 'cuckoo-data', 'magpie'), plugins: [{ spec: '@fixture/accept-auth', target: pluginDir, options: {} }] }, 30000);
const providers = await host.request('providers', {}, 10000);
const prov = providers.find((p) => p.id === 'accept-demo');
check('真实 loader-host 加载合成插件', !!prov && prov.name === 'Accept Demo', 'provider=' + (prov && prov.id));

const svc = new MagpieService(null);
svc.host = host;
svc.ready = true;
svc.disposed = false;
svc.providers = providers;
const route = {
  routeId: 'cuckoo-magpie-accept-demo', providerId: 'accept-demo', account: 'accept-demo', accounts: ['accept-demo', 'accept-demo#b'], routing: 'drain',
  name: 'Accept Demo', npm: '@ai-sdk/openai-compatible', api: 'http://127.0.0.1:' + port + '/v1',
  models: [{ id: 'demo-model', name: 'Demo Model', apiId: 'demo-model', npm: '@ai-sdk/openai-compatible', url: '', inputModalities: ['text'] }], listError: '',
};
svc.snapshot = { providers: { 'accept-demo': { id: 'accept-demo', accounts: [{ key: 'accept-demo', label: 'A' }, { key: 'accept-demo#b', label: 'B' }], routing: 'drain', allModels: [], selectedModels: ['demo-model'], displayName: 'Accept Demo', usage: false, checkin: false, options: [] } }, routes: { [route.routeId]: route } };
const { setMagpieSnapshot } = await imp('lib/magpie/state.js');
setMagpieSnapshot(svc.snapshot);
const getService = () => svc;
const getRoute = (id) => (id === route.routeId ? route : null);
const opts = (extra = {}) => ({ provider: route.routeId, model: 'demo-model', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } }], sessionId: 'accept-sess', signal: new AbortController().signal, ...extra });
const deps = { getService, getRoute, retrySleep: async () => {}, readyWait: { timeoutMs: 200, pollMs: 10 } };
async function collect(gen) { const chunks = []; try { for await (const c of gen) chunks.push(c); return { chunks, error: null }; } catch (error) { return { chunks, error }; } }

// 场景 1：流式中途 socket 断开（terminated，HTTP 200 已返回）→ MAGPIE_STREAM_RETRY，重跑成功且只输出新内容
resetStreamRetryChains();
mode = 'terminated';
upstreamHits.length = 0;
const first = await collect(magpieGenerate(opts(), null, deps));
check('① 流式中途 terminated 被识别为可重试', first.error && first.error.code === MAGPIE_STREAM_RETRY_CODE && first.error.failure && first.error.failure.code === MAGPIE_STREAM_RETRY_CODE, 'code=' + (first.error && first.error.code) + ' msg=' + (first.error && first.error.message));
check('① 已 yield 的分片不重复/不提前 finish', first.chunks.some((c) => c.type === 'reasoning-delta') && !first.chunks.some((c) => c.type === 'finish'), 'chunks=' + first.chunks.map((c) => c.type).join(','));
mode = 'ok';
const second = await collect(magpieGenerate(opts(), null, deps));
const text2 = second.chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join('');
check('① DSH 整步重跑成功且只输出新内容', !second.error && text2 === 'hello from A', 'error=' + (second.error && second.error.message) + ' text=' + text2);
check('① 重跑走同账号（首轮仅 1 次失败，预算未尽）', upstreamHits.length === 2 && upstreamHits[1].auth.includes('token-a'), 'hits=' + upstreamHits.map((h) => h.auth).join(','));

// 场景 2：只有 reasoning 无正文 → 空响应，按预算重试/切号；单账号耗尽保留 EMPTY_RESPONSE
resetStreamRetryChains();
mode = 'reasoning-only';
modeSeq = ['reasoning-only','reasoning-only','reasoning-only','reasoning-only','reasoning-only','reasoning-only','ok'];
upstreamHits.length = 0;
const r1 = await collect(magpieGenerate(opts({ sessionId: 'accept-empty' }), null, deps));
check('② 仅 reasoning 无正文判空响应并交 DSH 重跑', r1.error && r1.error.code === MAGPIE_STREAM_RETRY_CODE, 'code=' + (r1.error && r1.error.code) + ' msg=' + (r1.error && r1.error.message));
// 模拟 DSH 重试：同一请求 6 次都空响应 → 第 7 次切到账号 B；B 正常即成功
// 第 1 次已在上面调用过（r1），DSH 的重试从第 2 次开始；总共应恰好 7 次（6 次空响应 + 第 7 次 B 成功）。
let attempts = 1; let finalErr = null; let finalText = '';
const policy = magpieRetryPolicyFor(route);
for (let i = 0; i < 20; i += 1) {
  const res = await collect(magpieGenerate(opts({ sessionId: 'accept-empty' }), null, deps));
  attempts += 1;
  if (!res.error) { finalText = res.chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''); break; }
  const retryable = res.error.failure && policy.retryableCodes.includes(res.error.failure.code);
  if (!retryable) { finalErr = res.error; break; }
}
check('② 账号 A 6 次空响应后第 7 次切到账号 B 成功', finalErr === null && finalText === 'hello from B' && attempts === 7, 'attempts=' + attempts + ' text=' + finalText + ' err=' + (finalErr && finalErr.message));
const authSeq = upstreamHits.map((h) => h.auth.includes('token-b') ? 'B' : 'A').join('');
check('② 前 6 次打 A、第 7 次打 B（每账号 1+5 预算）', authSeq === 'AAAAAAB', 'seq=' + authSeq);

// 场景 2b：单账号耗尽 → 终态保留 EMPTY_RESPONSE
resetStreamRetryChains();
modeSeq = []; mode = 'reasoning-only';
const singleRoute = { ...route, account: 'accept-demo', accounts: ['accept-demo'], routing: 'order' };
svc.snapshot.routes[route.routeId] = singleRoute;
setMagpieSnapshot(svc.snapshot);
const getSingleRoute = (id) => (id === route.routeId ? singleRoute : null);
let singleErr = null; let singleAttempts = 0;
for (let i = 0; i < 20; i += 1) {
  const res = await collect(magpieGenerate(opts({ sessionId: 'accept-empty-single' }), null, { ...deps, getRoute: getSingleRoute }));
  singleAttempts += 1;
  if (res.error) { singleErr = res.error; if (!(res.error.failure && policy.retryableCodes.includes(res.error.failure.code))) break; }
}
check('② 单账号 6 次空响应后终态保留 EMPTY_RESPONSE', singleErr && singleErr.code === EMPTY_RESPONSE_CODE && singleAttempts === 6, 'attempts=' + singleAttempts + ' code=' + (singleErr && singleErr.code));

// 场景 3：加载器热重载打断请求 → 新代就绪后重试成功（真实子进程 stop + 新 host）
resetStreamRetryChains();
svc.snapshot.routes[route.routeId] = route; setMagpieSnapshot(svc.snapshot);
mode = 'ok'; modeSeq = [];
svc.drains = {}; svc.rest = {};
const origFetch = host.fetchStream.bind(host);
let interruptOnce = true;
host.fetchStream = (params, signal) => {
  if (interruptOnce) {
    interruptOnce = false;
    // 真实热重载：旧 loader 停止 → 在途 fetch 以「magpie 插件加载器已停止」失败
    host.stop();
    svc.ready = false;
    // 新一代：重新 spawn + load + ready
    const nextHost = new MagpieHost({ cwd: path.join(tmpRoot, 'cuckoo-data', 'magpie'), onLog: () => {} });
    svc.host = nextHost;
    (async () => {
      await nextHost.start();
      await nextHost.request('load', { authPath, directory: path.join(tmpRoot, 'cuckoo-data', 'magpie'), plugins: [{ spec: '@fixture/accept-auth', target: pluginDir, options: {} }] }, 30000);
      await new Promise((r) => setTimeout(r, 300));
      svc.ready = true;
    })().catch(() => {});
  }
  return origFetch(params, signal);
};
const hot = await collect(magpieGenerate(opts({ sessionId: 'accept-hot' }), null, { ...deps, readyWait: { timeoutMs: 4000, pollMs: 30 } }));
const hotText = hot.chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join('');
check('③ 加载器热重载打断后等待新代就绪并重试成功', !hot.error && hotText === 'hello from A', 'err=' + (hot.error && hot.error.message) + ' text=' + hotText);

svc.dispose();
server.close();
try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {}
const failed = results.filter((r) => !r.pass);
console.log('\nSUMMARY: ' + (results.length - failed.length) + '/' + results.length + ' passed');
process.exit(failed.length ? 1 : 0);
