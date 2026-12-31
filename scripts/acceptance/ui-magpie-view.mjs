// 真实浏览器验收（二）：MagpieView 已安装页的账号导出/导入、账号详情额度紧凑化、密码登录框。
// 使用真实 client/client.js，无头 Chrome + 本地 mock 路由；不触碰真实 ~/.dsh / ~/.config/magpie。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { spawn } from 'node:child_process';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
if (!fs.existsSync(path.join(ROOT, 'tmp/acceptance/react-browser.js'))) { console.log('需要先运行 node scripts/acceptance/build-react-browser.mjs 生成验收用 React bundle'); process.exit(2); }
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckoo-accept-view-'));
const results = [];
function check(name, pass, detail) { results.push({ name, pass: !!pass, detail: detail || '' }); console.log((pass ? 'PASS' : 'FAIL') + ' | ' + name + (detail ? ' | ' + detail : '')); }
const now = Date.now();
const resetAt = new Date(now + 3 * 3600 * 1000).toISOString();
const usage = { plan: 'Free', until: '2027-01-31T00:00:00.000Z', balance: '1,234 credits', windows: [
  { name: 'Credits', used: 100, limit: 100, amount: 100, display: '100 / 100', resetsAt: resetAt },
  { name: 'Extra credits', used: 28.9, limit: 375, amount: 108.33, display: '108.33 / 375', resetsAt: resetAt },
  { name: 'Total credits', used: 43.86, limit: 475, amount: 208.33, display: '208.33 / 475', resetsAt: resetAt, aside: true },
  { name: 'deepseek-v4.1-flash tokens (est.)', used: 100, limit: 5e7, amount: 53.2e6, display: '53.2M / ~50M', resetSecs: 2 * 86400, aside: true },
] };
const providers = [{ id: 'acme', spec: '@fixture/acme-auth', name: 'Acme AI', displayName: 'Acme AI', npm: '@ai-sdk/openai-compatible', api: 'https://example.invalid/v1', methods: [{ index: 0, type: 'api', label: 'API key', labels: { zh: 'API 密钥' }, keyless: false, hasPrompts: false, hasSecretPrompt: false }, { index: 1, type: 'oauth', label: 'Sign in with Acme AI', labels: null, keyless: false, hasPrompts: true, hasSecretPrompt: true }], accounts: [{ key: 'acme', label: 'acme@example.test', type: 'api', models: [{ id: 'acme-fast', name: 'Acme Fast', contextWindow: 128000 }] }, { key: 'acme#b', label: 'acme-b@example.test', type: 'oauth', models: [{ id: 'acme-fast', name: 'Acme Fast', contextWindow: 128000 }] }], allModels: [{ id: 'acme-fast', name: 'Acme Fast', contextWindow: 128000, maxOutput: 8192, free: true, rate: 0.03, rateWas: 0.1, efforts: [], image: true }], selectedModels: ['acme-fast'], routing: 'quota', usage: true, checkin: false, options: [], optionValues: {} }];
// 见 261229-o6npsf：额度优先（quota）的「额度使用上限」。mock provider 初始 quotaLimit=80；
// POST /cuckoo/magpie/quota-limit 更新 status.providers[0].quotaLimit，非法值返回 ok:false（不写盘）。
let quotaLimitCalls = [];
let quotaLimitMode = 'ok';
const status = { ok: true, ready: true, error: '', installed: [{ name: '@fixture/acme-auth', version: '1.0.0', spec: '1.0.0', source: 'npm', enabled: true }], loadResults: [{ spec: '@fixture/acme-auth', ok: true }], providers, routes: [{ routeId: 'cuckoo-magpie-acme', providerId: 'acme', account: 'acme', name: 'Acme AI · 账号轮询（额度优先）', modelCount: 1, listError: '' }], rests: {}, drains: {}, quotaPicks: {}, inFlight: {}, activeUse: {}, recentSessions: {}, recentSessionWindowMs: 5 * 60 * 1000, pluginUpdates: { checkedAt: now, updates: [], updatable: [] }, marketSource: 'official' };

// 见 261229-uo5425：账号详情弹窗打开期间每 2 秒轮询 status，账号行「使用中 · N」跟随实时在途请求数。
// statusPollCount 用于断言「打开时轮询、关闭后停止轮询」。
let statusPollCount = 0;
// 见 261229-n5g5q2：打开详情默认只读快照（refresh:false，不请求上游），点「刷新用量」才传 refresh:true。
// 上次刷新时间用本地时间展示；这里按同样的规则算出期望文案，避免测试依赖运行机器的时区。
const snapshotAt = new Date(now - 5 * 60 * 1000);
const refreshedAt = new Date(now - 1000);
const pad2 = (n) => String(n).padStart(2, '0');
const expectRefreshLabel = (ms) => {
  const d = new Date(ms); const n = new Date();
  const time = pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  if (d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()) return time;
  if (d.getFullYear() === n.getFullYear()) return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + time;
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + time;
};
const expectRefreshFull = (ms) => {
  const d = new Date(ms);
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
};
let usageHasSnapshot = true;
let usageRefreshCount = 0;
// 见 261229-22g7lg：休息账号手动「测试是否解除限制」。第一次探测模拟仍限流，第二次模拟已解除。
let probeMode = 'limited';
let probeDelayMs = 0;
const probeCalls = [];
// 见 261229-gn84a7：一键测试休息账号。probeBatchPlan 非空时按账号返回不同结果并逐个解除/保留休息；
// probeRestCalls 记录每次探测请求到达的时间，用于断言两次请求之间的间隔。
let probeBatchPlan = null;
const probeRestCalls = [];
const restError429 = '上游 HTTP 429：{"error":{"message":"usage exceeds frequency limit"}}';
const usageSnapshotResp = () => (usageHasSnapshot
  ? { ok: true, provider: 'acme', accounts: [{ account: 'acme', label: 'acme@example.test', ok: true, usage }, { account: 'acme#b', label: 'acme-b@example.test', ok: true, usage }], at: snapshotAt.toISOString(), lastRefreshAt: snapshotAt.toISOString(), cached: true, refreshed: false }
  : { ok: true, provider: 'acme', accounts: [], at: '', lastRefreshAt: '', cached: false, refreshed: false });
const usageRefreshedResp = () => ({ ok: true, provider: 'acme', accounts: [{ account: 'acme', label: 'acme@example.test', ok: true, usage }, { account: 'acme#b', label: 'acme-b@example.test', ok: true, usage }], at: refreshedAt.toISOString(), lastRefreshAt: refreshedAt.toISOString(), cached: false, refreshed: true });
const manyExportAccounts = Array.from({ length: 40 }, (_, i) => ({ key: 'acct-' + i, label: 'user' + i + '@example.test', type: i % 2 ? 'oauth' : 'api' }));
const exportableBase = { ok: true, providers: [{ id: 'acme', name: 'Acme AI', displayName: 'Acme AI', accounts: [{ key: 'acme', label: 'acme@example.test', type: 'api' }, { key: 'acme#b', label: 'acme-b@example.test', type: 'oauth' }] }], total: 2 };
const exportableLarge = { ok: true, providers: [{ id: 'acme', name: 'Acme AI', displayName: 'Acme AI', accounts: manyExportAccounts }], total: manyExportAccounts.length };
let exportable = exportableBase;
let importPreviewLarge = false;
const importPreviewBase = { ok: true, preview: true, total: 1, selected: 1, imported: 1, existing: 0, ignored: 0, skipped: 0, byProvider: { acme: 1 }, accounts: [{ key: 'acme', provider: 'acme', providerName: 'Acme AI', label: 'acme@example.test', status: 'new' }], missingProviders: [] };
const importPreviewLargeResp = { ok: true, preview: true, total: manyExportAccounts.length, selected: manyExportAccounts.length, imported: manyExportAccounts.length, existing: 0, ignored: 0, skipped: 0, byProvider: { acme: manyExportAccounts.length }, accounts: manyExportAccounts.map((a) => ({ key: a.key, provider: 'acme', providerName: 'Acme AI', label: a.label, status: 'new' })), missingProviders: [] };
const exportedContent = JSON.stringify({ format: 'cuckoo-magpie-accounts', version: 1, exportedAt: '2026-12-29T08:00:00.000Z', accounts: [{ provider: 'acme', key: 'acme', credential: { type: 'api', key: 'sk-acme-secret' } }] }, null, 2);
const log = [];
// 见 261231-o3uhog。另起一份空配置，避免沿用管理页验收留下的账号、模型和登录弹窗。
// 只在后面的整页导航时切换，所有请求仍在同一个本地模拟宿主内处理。
let firstRun = false;
const fresh = { ...structuredClone(status), installed: [], loadResults: [], providers: [], routes: [] };
const listings = ['Aurora', 'Nimbus'].map((name) => {
  const id = name.toLowerCase();
  const pkg = '@fixture/' + id + '-auth';
  return {
    package: pkg, name: name + ' AI', providers: [id], providerNames: [id], installSpec: pkg,
    source: 'community', community: true, summary: { zh: name + ' AI 接入', en: name + ' AI' },
    version: '1.0.0', users: 0, likes: 0,
  };
});
const nimbus = {
  id: 'nimbus', spec: listings[1].package, name: 'Nimbus AI', displayName: 'Nimbus AI',
  methods: [{ index: 0, type: 'api', label: 'API key', keyless: false, hasPrompts: false, hasSecretPrompt: false }],
  accounts: [], selectedModels: [], allModels: [], routing: 'drain', usage: false, checkin: false, options: [], optionValues: {},
};
const routeName = 'Nimbus AI · 账号轮询（用尽再换）';
function firstRunResponse(endpoint, body) {
  if (endpoint === '/cuckoo/magpie/status') return fresh;
  if (endpoint === '/cuckoo/magpie/market') return { ok: true, items: listings, source: 'official' };
  if (endpoint === '/cuckoo/magpie/detail') return { ok: true, installable: true, installSpec: nimbus.spec, version: '1.0.0' };
  if (endpoint === '/cuckoo/magpie/install') {
    if (body.spec !== nimbus.spec || fresh.installed.length) return { ok: false, error: '安装项错误或重复安装' };
    fresh.installed = [{ name: nimbus.spec, version: '1.0.0', spec: '1.0.0', source: 'npm', enabled: true }];
    fresh.loadResults = [{ spec: nimbus.spec, ok: true }];
    fresh.providers = [nimbus];
    return { ok: true, version: '1.0.0' };
  }
  if (endpoint === '/cuckoo/magpie/login/next' || endpoint === '/cuckoo/magpie/login/apikey') {
    if (!fresh.providers.length || body.provider !== nimbus.id || body.method !== 0 || nimbus.accounts.length) {
      return { ok: false, error: '登录目标错误或重复登录' };
    }
    if (endpoint.endsWith('/next')) return { ok: true, prompt: null };
    if (body.key !== 'fixture-only') return { ok: false, error: '未收到测试输入' };
    nimbus.accounts = [{ key: 'nimbus', label: 'pilot@example.test', type: 'api', models: [] }];
    nimbus.allModels = [
      { id: 'nimbus-pro', name: 'Nimbus Pro', contextWindow: 64000, free: false },
      { id: 'nimbus-lite', name: 'Nimbus Lite', contextWindow: 32000, free: true },
    ];
    fresh.routes = [{ routeId: 'cuckoo-magpie-nimbus', providerId: nimbus.id, account: 'nimbus', name: routeName, modelCount: 0, listError: '' }];
    return { ok: true, account: 'nimbus' };
  }
  if (endpoint === '/cuckoo/magpie/models') {
    if (!nimbus.accounts.length || body.provider !== nimbus.id || !Array.isArray(body.ids)) return { ok: false, error: '选择模型请求无效' };
    const models = nimbus.allModels.filter((m) => body.ids.includes(m.id));
    nimbus.selectedModels = models.map((m) => m.id);
    nimbus.accounts[0].models = models;
    fresh.routes[0].modelCount = models.length;
    return { ok: true, provider: nimbus.id, selectedModels: nimbus.selectedModels };
  }
  return null;
}
const server = http.createServer((req, res) => {
  let body = ''; req.on('data', (c) => body += c);
  req.on('end', () => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const json = (obj, code = 200) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
    log.push({ method: req.method, path: u.pathname, body: body ? JSON.parse(body) : null });
    if (firstRun) {
      const reply = firstRunResponse(u.pathname, log.at(-1).body || {});
      if (reply) { json(reply); return; }
    }
    if (u.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html); return; }
    if (u.pathname === '/react-browser.js') { res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' }); res.end(fs.readFileSync(path.join(ROOT, 'tmp/acceptance/react-browser.js'))); return; }
    if (u.pathname === '/client/client.js') { res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' }); res.end(fs.readFileSync(path.join(ROOT, 'client/client.js'))); return; }
    if (u.pathname === '/cuckoo/magpie/status') { statusPollCount += 1; json(status); return; }
    if (u.pathname === '/cuckoo/magpie/market') { json({ ok: true, items: [], source: 'official' }); return; }
    if (u.pathname === '/cuckoo/magpie/plugin-updates') { json({ ok: true, checkedAt: now, updates: [], updatable: [] }); return; }
    if (u.pathname === '/cuckoo/magpie/usage') { const b = body ? JSON.parse(body) : {}; if (b.refresh === true) { usageRefreshCount += 1; json(usageRefreshedResp()); } else json(usageSnapshotResp()); return; }
    if (u.pathname === '/cuckoo/magpie/quota-limit') {
      const b = body ? JSON.parse(body) : {};
      quotaLimitCalls.push(b);
      const n = typeof b.limit === 'number' && Number.isInteger(b.limit) && b.limit >= 1 && b.limit <= 100 ? b.limit : null;
      if (quotaLimitMode === 'error') { json({ ok: false, error: '模拟保存失败' }); return; }
      if (n == null) { json({ ok: false, error: '额度使用上限必须是 1–100 的整数（百分比）' }); return; }
      if (b.provider !== 'acme') { json({ ok: false, error: '没有这个 provider：' + String(b.provider || '') }); return; }
      providers[0].quotaLimit = n;
      json({ ok: true, provider: b.provider, quotaLimit: n });
      return;
    }
    if (u.pathname === '/cuckoo/magpie/account/probe-rest') {
      const b = body ? JSON.parse(body) : {};
      probeCalls.push(b);
      probeRestCalls.push({ provider: b.provider, account: b.account, at: Date.now() });
      const reply = () => {
        if (probeBatchPlan) {
          const mode = probeBatchPlan[b.account] || 'cleared';
          const rests = (status.rests && status.rests.acme) || {};
          if (mode === 'limited') {
            rests[b.account] = { until: Date.now() + 30 * 60 * 1000, status: 429, error: restError429, at: Date.now() };
            status.rests = { ...(status.rests || {}), acme: rests };
            json({ ok: false, cleared: false, limited: true, status: 429, error: 'HTTP 429：usage exceeds frequency limit', message: '仍被限流，休息 30 分钟后会自动再试这个账号', rest: rests[b.account] });
            return;
          }
          delete rests[b.account];
          if (Object.keys(rests).length) status.rests = { ...(status.rests || {}), acme: rests };
          else delete (status.rests || {}).acme;
          if (mode === 'unrestricted') json({ ok: true, cleared: false, status: 200, message: '账号当前未被限制，探测成功' });
          else json({ ok: true, cleared: true, status: 200, message: '限制已解除，账号恢复可用' });
          return;
        }
        if (probeMode === 'cleared') {
          status.rests = {};
          json({ ok: true, cleared: true, status: 200, message: '限制已解除，账号恢复可用' });
        } else {
          status.rests = { acme: { 'acme#b': { until: Date.now() + 30 * 60 * 1000, status: 429, error: restError429, at: Date.now() } } };
          json({ ok: false, cleared: false, limited: true, status: 429, error: 'HTTP 429：usage exceeds frequency limit', message: '仍被限流，休息 30 分钟后会自动再试这个账号', rest: status.rests.acme['acme#b'] });
        }
      };
      if (probeDelayMs > 0) setTimeout(reply, probeDelayMs); else reply();
      return;
    }
    if (u.pathname === '/cuckoo/magpie/accounts/exportable') { json(exportable); return; }
    if (u.pathname === '/cuckoo/magpie/accounts/export') { const keys = (body ? JSON.parse(body) : {}).keys || []; json({ ok: true, fileName: 'cuckoo-magpie-accounts-2026-12-29.json', content: exportedContent, count: keys.length, exportedAt: '2026-12-29T08:00:00.000Z', providers: [] }); return; }
    if (u.pathname === '/cuckoo/magpie/accounts/import-file') { const b = body ? JSON.parse(body) : {}; if (b.preview) json(importPreviewLarge ? importPreviewLargeResp : importPreviewBase); else json({ ok: true, imported: 1, existing: 0, ignored: 0, skipped: 0, byProvider: { acme: 1 }, total: 1, selected: 1, accounts: [{ key: 'acme', provider: 'acme', providerName: 'Acme AI', label: 'acme@example.test', status: 'new' }], missingProviders: [], backupCreated: true }); return; }
    // 见 261230-ixnzz1：模型勾选保存（详情未选模型守卫的验收）。按 provider 更新 selectedModels 与 accounts[].models，返回与后端一致的 {ok, provider, selectedModels}。
    if (u.pathname === '/cuckoo/magpie/models') {
      const b = body ? JSON.parse(body) : {};
      const p = providers.find((x) => x.id === b.provider);
      if (!p) { json({ ok: false, error: '没有这个 provider：' + String(b.provider || '') }); return; }
      const all = new Set((p.allModels || []).map((m) => m.id));
      const ids = Array.isArray(b.ids) ? Array.from(new Set(b.ids.map(String).filter((id) => all.has(id)))) : [];
      p.selectedModels = ids;
      const models = (p.allModels || []).filter((m) => ids.includes(m.id)).map((m) => ({ id: m.id, name: m.name, contextWindow: m.contextWindow || 0 }));
      p.accounts = (p.accounts || []).map((a) => ({ ...a, models }));
      json({ ok: true, provider: b.provider, selectedModels: ids });
      return;
    }
    // 见 261230-ixnzz1：模型页「重新获取模型」只刷新 status，不改变 selectedModels。
    if (u.pathname === '/cuckoo/magpie/refresh') { json({ ok: true }); return; }
    if (u.pathname === '/cuckoo/magpie/login/next') { json({ ok: true, prompt: { type: 'password', key: 'password', message: 'Password' } }); return; }
    if (u.pathname === '/cuckoo/magpie/login/authorize') { json({ ok: false, error: '未在验收中真实登录' }); return; }
    if (u.pathname === '/cuckoo/status') { json({ ok: true, flow: { step: 'idle', message: '' }, accounts: [], models: [], gateways: [], update: { current: '0.0.19', latest: '0.0.19', available: false } }); return; }
    if (u.pathname === '/cuckoo/prompt-sections') { json({ sections: [] }); return; }
    if (u.pathname === '/cuckoo/section-policy') { json({ policy: {} }); return; }
    if (u.pathname === '/cuckoo/scenario') { json({ text: '' }); return; }
    json({ ok: false, error: 'not mocked: ' + u.pathname }, 404);
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const html = [
  '<!doctype html><html><head><meta charset="utf-8"><title>accept-view</title>',
  '<style>html,body,#root{height:100%;margin:0} .cuckoo-root{height:100%}</style>',
  '</head><body>',
  '<script>window.__ModuleLoader__={load(def){window.__plugin=def;}};</script>',
  '<script src="/react-browser.js"></script>',
  '<script src="/client/client.js"></script>',
  '<script>',
  '  (function(){',
  '    const mod = window.__plugin.factory((spec) => { if (spec === "react") return window.React; throw new Error("require " + spec); });',
  '    window.__mod = mod;',
  '    const slots = {};',
  '    const ctx = { slots: { inject(name, fn) { fn(); }, register(spec, comp) { slots[spec.name + ":" + (spec.id || spec.key || "")] = comp; } } };',
  '    mod.apply(ctx);',
  '    const root = document.createElement("div"); root.id = "root"; document.body.appendChild(root);',
  '    const main = slots["main:cuckoo"];',
  '    const r = window.ReactDOMClient.createRoot(root);',
  '    r.render(window.React.createElement(main));',
  '  })();',
  '</script>',
  '</body></html>',
].join('\n');
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find((p) => fs.existsSync(p)) || '';
if (!chrome) { console.log('SKIP: 未找到 Chrome/Edge，跳过无头浏览器验收（可设 CHROME_PATH）'); process.exit(0); }
const debugPort = 9300 + Math.floor(Math.random() * 500);
const child = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--remote-debugging-port=' + debugPort, '--user-data-dir=' + path.join(tmpRoot, 'profile'), '--window-size=1280,900', 'http://127.0.0.1:' + port + '/'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
async function waitCdp() { for (let i = 0; i < 80; i += 1) { try { const list = await (await fetch('http://127.0.0.1:' + debugPort + '/json/list')).json(); const page = list.find((t) => t.type === 'page'); if (page) return page; } catch (_) {} await new Promise((r) => setTimeout(r, 150)); } throw new Error('no cdp'); }
const page = await waitCdp();
const ws = new WebSocket(page.webSocketDebuggerUrl); let id = 0; const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
const send = (method, params = {}) => new Promise((resolve) => { const i = ++id; pend.set(i, resolve); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expression) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.result && r.result.exceptionDetails) throw new Error('EVAL ' + JSON.stringify(r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description || r.result.exceptionDetails.text)); return r.result && r.result.result ? r.result.result.value : undefined; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await send('Page.enable'); await send('Runtime.enable');
for (let i = 0; i < 80; i += 1) { if (await ev('!!document.querySelector(".cuckoo-root")')) break; await sleep(150); }
await sleep(900);
check('有插件时首次打开直接进入已安装', await ev('document.body.innerText.includes("Acme AI") && document.body.innerText.includes("已登录 · 2 个账号")'));
// 切到「已安装」
const navOk = await ev('(() => { const els = [...document.querySelectorAll("button, a, [role=button], [role=tab], li")]; const all = els.filter((e) => (e.innerText || "").trim().replace(/\\s+/g, " ") === "已安装 1" || (e.innerText || "").trim() === "已安装"); return all.map((e) => ({ tag: e.tagName, cls: e.className && String(e.className).slice(0, 80), text: (e.innerText || "").trim().slice(0, 40) })); })()');
console.log('NAV_CANDIDATES', JSON.stringify(navOk));
const clicked = await ev('(() => { const els = [...document.querySelectorAll("button.astryx-side-nav-item")]; const b = els.find((e) => (e.innerText || "").trim().startsWith("已安装")); if (!b) return 0; b.click(); return 1; })()');
check('切到 Magpie 已安装页', clicked > 0, 'clicked=' + clicked);
await sleep(700);
const installedText = await ev('document.querySelector(".cuckoo-root").innerText.slice(0, 900)');
check('已安装页展示插件、provider 与账号', installedText.includes('Acme AI') && installedText.includes('已登录 · 2 个账号'), String(installedText).replace(/\n+/g, ' | ').slice(0, 400));
// 打开账号详情弹窗
const detailOpened = await ev('(() => { const btns = [...document.querySelectorAll("button")]; const all = btns.filter((e) => (e.innerText || "").trim() === "详情"); if (!all.length) return { found: 0 }; all[0].click(); return { found: all.length }; })()');
await sleep(1200);
// 见 261229-o6npsf：quota 模式且多账号时显示「额度使用上限（%）」输入，默认 80；非 quota 模式不显示。
const quotaLimitInfo = () => ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); if (!d) return null; const row = d.querySelector(".cuckoo-quota-limit"); const input = row ? row.querySelector("input") : null; const save = row && [...row.querySelectorAll("button")].find((b) => (b.innerText || "").trim() === "保存"); const desc = [...d.querySelectorAll(".astryx-text")].map((e) => e.innerText || "").find((t) => t.includes("额度即将重置")); const label = input && input.id ? [...d.querySelectorAll("label")].find((l) => l.getAttribute("for") === input.id) : null; const note = d.querySelector(".cuckoo-quota-limit-note"); return { found: !!input, value: input ? input.value : null, placeholder: input ? input.placeholder : null, ariaLabel: label ? label.innerText : null, hasSave: !!save, saveDisabled: !!save && (save.disabled || save.getAttribute("aria-disabled") === "true"), invalid: !!input && input.getAttribute("aria-invalid") === "true", desc: desc || null, note: note ? note.innerText.trim() : "", statusText: row ? row.innerText.replace(/\\s+/g, " ").trim() : "", dialogText: d.innerText.slice(0, 700) }; })()');
const quotaBefore = await quotaLimitInfo();
check('quota 模式多账号：账号控制区显示「额度使用上限（%）」输入，默认值 80，说明文字包含 80%', quotaBefore && quotaBefore.found === true && quotaBefore.value === '80' && quotaBefore.hasSave === true && quotaBefore.desc && quotaBefore.desc.includes('80%') && quotaBefore.desc.includes('额度即将重置') && quotaBefore.desc.includes('回退到已用最少的账号'), JSON.stringify(quotaBefore));
// 见 261229-o6npsf：输入非法（0 / 150 / abc）不提交并提示；输入 50 点保存 → POST /cuckoo/magpie/quota-limit {provider:'acme', limit:50}，说明文字与输入框更新为 50%。
const setQuotaDraft = (value) => ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); const row = d && d.querySelector(".cuckoo-quota-limit"); const input = row && row.querySelector("input"); if (!input) return null; input.focus(); const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set; setter.call(input, ' + JSON.stringify(value) + '); input.dispatchEvent(new Event("input", { bubbles: true })); return input.value; })()');
const clickQuotaSave = () => ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); if (!d) return false; const row = d.querySelector(".cuckoo-quota-limit"); const b = row && [...row.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === "保存"); if (!b || b.disabled || b.getAttribute("aria-disabled") === "true") return false; b.click(); return true; })()');
const invalidDrafts = ['0', '150', 'abc'];
const invalidResults = [];
for (const bad of invalidDrafts) {
  const before = quotaLimitCalls.length;
  await setQuotaDraft(bad);
  await sleep(120);
  const clicked = await clickQuotaSave();
  await sleep(300);
  const info = await quotaLimitInfo();
  invalidResults.push({ bad, clicked, posts: quotaLimitCalls.length - before, value: info && info.value, note: info && info.note, invalid: info && info.invalid, hasError: !!(info && info.note.includes("1–100 的整数百分比") && info.invalid === true) });
}
check('额度使用上限非法输入（0 / 150 / abc）：不提交请求并提示 1–100 的整数百分比', invalidResults.length === 3 && invalidResults.every((x) => x.clicked === true && x.posts === 0 && x.hasError === true) && quotaLimitCalls.length === 0, JSON.stringify(invalidResults));
// 清空输入后点保存同样不提交并提示（不把空串当 0）。
await setQuotaDraft('');
await sleep(120);
const emptyClicked = await clickQuotaSave();
await sleep(300);
const emptyInfo = await quotaLimitInfo();
check('额度使用上限为空：不提交请求并提示', emptyClicked === true && quotaLimitCalls.length === 0 && emptyInfo && emptyInfo.note.includes("1–100 的整数百分比") && emptyInfo.invalid === true, JSON.stringify({ emptyClicked, calls: quotaLimitCalls.length, note: emptyInfo && emptyInfo.note, invalid: emptyInfo && emptyInfo.invalid }));
// 合法值 50：点击保存 → 请求体 {provider:'acme', limit:50}；refreshStatus 后输入框与说明文字更新为 50%。
await setQuotaDraft('50');
await sleep(120);
const save50 = await clickQuotaSave();
await sleep(700);
const after50 = await quotaLimitInfo();
const quotaReqs = log.filter((x) => x.path === '/cuckoo/magpie/quota-limit');
check('额度使用上限改为 50 并保存：POST {provider:\'acme\', limit:50}，说明文字与输入框更新为 50%', save50 === true && quotaReqs.length === 1 && quotaReqs[0].body && quotaReqs[0].body.provider === 'acme' && quotaReqs[0].body.limit === 50 && providers[0].quotaLimit === 50 && after50 && after50.value === '50' && after50.desc && after50.desc.includes('50%') && after50.desc.includes('回退到已用最少的账号') && after50.note.includes('已保存') && after50.note.includes('50%') && after50.invalid === false && after50.saveDisabled === true, JSON.stringify({ save50, reqs: quotaReqs.map((x) => x.body), after50, quotaLimit: providers[0].quotaLimit }));
// 保存失败：mock 返回 ok:false → 显示错误，不把输入框/说明改成新值。
quotaLimitMode = 'error';
await setQuotaDraft('60');
await sleep(120);
const saveFail = await clickQuotaSave();
await sleep(500);
const afterFail = await quotaLimitInfo();
check('额度使用上限保存失败：显示后端错误，生效值保持 50%', saveFail === true && afterFail && afterFail.note.includes('模拟保存失败') && afterFail.desc && afterFail.desc.includes('50%') && providers[0].quotaLimit === 50, JSON.stringify({ saveFail, afterFail, quotaLimit: providers[0].quotaLimit }));
quotaLimitMode = 'ok';
// 恢复 50 的输入状态：保存失败后草稿仍是 60，这里改回 50（与生效值相同 → 不发请求）。
await setQuotaDraft('50');
await sleep(120);
const sameSave = await clickQuotaSave();
await sleep(300);
const afterSame = await quotaLimitInfo();
check('额度使用上限改回当前生效值：保存按钮禁用、不重复提交请求，提示清空', sameSave === false && log.filter((x) => x.path === '/cuckoo/magpie/quota-limit').length === 2 && afterSame && afterSame.value === '50' && afterSame.desc.includes('50%') && afterSame.note === '' && afterSame.saveDisabled === true && afterSame.invalid === false, JSON.stringify({ sameSave, calls: log.filter((x) => x.path === '/cuckoo/magpie/quota-limit').map((x) => x.body), afterSame }));
// 见 261229-n5g5q2：打开详情默认不自动刷新积分（只读后端快照），刷新按钮后显示上次刷新时间。
const usageReqsOnOpen = log.filter((x) => x.path === '/cuckoo/magpie/usage');
check('打开详情默认不自动刷新用量（未发送 refresh:true 的 usage 请求）', detailOpened && detailOpened.found > 0 && usageReqsOnOpen.length === 1 && usageReqsOnOpen[0].body && usageReqsOnOpen[0].body.refresh === false && usageRefreshCount === 0, JSON.stringify({ reqs: usageReqsOnOpen.map((x) => x.body), refreshCount: usageRefreshCount }));
const lastRefreshInfo = () => ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); if (!d) return null; const el = d.querySelector(".cuckoo-detail-last-refresh"); const btn = [...d.querySelectorAll("button")].find((b) => (b.innerText || "").trim() === "刷新用量"); return { text: el ? el.innerText.trim() : null, title: el ? el.getAttribute("title") : null, btn: !!btn }; })()');
const refreshBefore = await lastRefreshInfo();
const expectSnapshotText = '上次刷新：' + expectRefreshLabel(snapshotAt.getTime());
check('刷新按钮后显示上次刷新时间（来自后端快照，非当前时间）', refreshBefore && refreshBefore.btn && refreshBefore.text === expectSnapshotText && refreshBefore.title === expectRefreshFull(snapshotAt.getTime()), JSON.stringify(refreshBefore));
console.log('DETAIL_DEBUG', JSON.stringify(await ev('(() => { const roles = {}; for (const e of document.querySelectorAll("[role]")) roles[e.getAttribute("role")] = (roles[e.getAttribute("role")] || 0) + 1; const dialogs = [...document.querySelectorAll("dialog.astryx-dialog, dialog, [aria-modal=true]")].map((d) => ({ tag: d.tagName, role: d.getAttribute("role"), cls: String(d.className).slice(0, 100), parent: d.parentElement && d.parentElement.tagName, w: d.getBoundingClientRect().width })); return { roles, dialogs, count: document.querySelectorAll("dialog.astryx-dialog").length }; })()')));
// 服务商详情默认折叠用量（见 261229-d3t4il-magpie-detail-integrate）：折叠态账号行前显示进度环，点「显示用量」后展开紧凑明细。
const collapsedInfo = await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); if (!d) return null; const rings = [...d.querySelectorAll(".cuckoo-detail-ring")]; const tabs = [...d.querySelectorAll("[role=tab]")].map((t) => (t.innerText || "").trim()); const showBtn = [...d.querySelectorAll("button")].some((b) => (b.innerText || "").trim() === "显示用量"); return { rings: rings.length, cells: d.querySelectorAll(".cuckoo-usage-cell").length, tabs, showBtn, text: d.innerText.slice(0, 400) }; })()');
// 高级设置页签只在插件声明了 auth.options 时出现（mock provider 没有 options，所以这里只要求账号/模型两个页签）。
check('账号详情弹窗打开：页签 + 折叠态进度环（默认不展开明细）', detailOpened && detailOpened.found > 0 && collapsedInfo && collapsedInfo.rings >= 2 && collapsedInfo.cells === 0 && collapsedInfo.showBtn && collapsedInfo.tabs.some((t) => t.startsWith('账号')) && collapsedInfo.tabs.some((t) => t.startsWith('模型')), JSON.stringify({ rings: collapsedInfo && collapsedInfo.rings, cells: collapsedInfo && collapsedInfo.cells, tabs: collapsedInfo && collapsedInfo.tabs, showBtn: collapsedInfo && collapsedInfo.showBtn }));
// 261229-c72akp。三个窗口共用重置点，另一个窗口在两天后重置。
const resetLabels = () => ev('Array.from(document.querySelectorAll("#cuckoo-detail-panel-accounts .cuckoo-detail-next-reset"), el => el.innerText.replace(/\\s+/g, " "))');
const dates = await resetLabels();
check('账号行合并相同重置点并按先后显示倒计时', dates.length === 2 && dates.every(label => label.includes('3 小时 / 2 天')), JSON.stringify(dates));
// 见 261229-41op4k。手动开关应只影响目标账号，不能改写批量偏好。
const rowUsage = async (index, target) => ev(`(async () => {
  const rows = [...document.querySelectorAll('#cuckoo-detail-panel-accounts .cuckoo-detail-account-item')];
  rows[${index}].querySelector(${JSON.stringify(target)}).click();
  await new Promise(resolve => setTimeout(resolve, 100));
  return {
    expanded: rows.map(row => row.querySelector('.cuckoo-detail-identity button')?.getAttribute('aria-expanded')),
    cells: rows.map(row => row.querySelectorAll('.cuckoo-usage-cell').length),
    preference: localStorage.getItem('cuckoo.magpie.hideUsage'),
  };
})()`);
const single = await rowUsage(0, '.cuckoo-detail-identity [title]');
check('单独展开不影响列表倒计时', JSON.stringify(await resetLabels()) === JSON.stringify(dates));
check('点账号名称仅展开目标行，不改全局偏好', single.expanded.join() === 'true,false' && single.cells.join() === '4,0' && single.preference === null, JSON.stringify(single));
const multiple = await rowUsage(1, '.cuckoo-detail-account-line');
check('允许同时展开多个账号', multiple.expanded.join() === 'true,true' && multiple.cells.join() === '4,4', JSON.stringify(multiple));
const again = await rowUsage(0, '.cuckoo-detail-identity button');
check('单行收起保留其他明细', again.expanded.join() === 'false,true' && again.cells.join() === '0,4', JSON.stringify(again));
await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); const b = d && [...d.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === "显示用量"); if (b) b.click(); })()');
await sleep(400);
const detailInfo = await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); if (!d) return null; const cells = [...d.querySelectorAll(".cuckoo-usage-cell")]; const grid = d.querySelector(".cuckoo-quota-parts"); return { rings: d.querySelectorAll(".cuckoo-detail-ring").length, summaries: d.querySelectorAll(".cuckoo-quota-main > svg").length, main: d.querySelector(".cuckoo-quota-main")?.innerText, text: d.innerText.slice(0, 1200), cells: cells.length, cellHeights: cells.map((c) => c.getBoundingClientRect().height), gridCols: grid ? getComputedStyle(grid).gridTemplateColumns : null, dialogW: d.getBoundingClientRect().width, scrollW: d.scrollWidth, clientW: d.clientWidth }; })()');
check('展开用量后展示额度窗口', detailInfo && detailInfo.cells >= 8, JSON.stringify({ cells: detailInfo && detailInfo.cells, cols: detailInfo && detailInfo.gridCols, heights: detailInfo && detailInfo.cellHeights.slice(0, 4) }));
check('展开后仍有状态环，主额度取插件汇总窗口，三项明细并排', detailInfo && detailInfo.rings === 2 && detailInfo.summaries === 2 && detailInfo.main.includes('总积分') && detailInfo.main.includes('44%') && detailInfo.gridCols.split(' ').filter((c) => parseFloat(c) > 0).length === 3 && detailInfo.scrollW <= detailInfo.clientW, JSON.stringify(detailInfo));
const meterInfo = await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); const bars = [...d.querySelectorAll(".cuckoo-quota-part .astryx-progress-bar-track")]; return { count: bars.length, masked: bars.every((b) => b.getBoundingClientRect().width > 0 && getComputedStyle(b).maskImage !== "none") }; })()');
check('两账号各三条可见分段刻度', meterInfo.count === 6 && meterInfo.masked, JSON.stringify(meterInfo));
const afterShowAllUsage = await rowUsage(1, '.cuckoo-detail-account-line');
check('批量展开清除单行状态，之后仍可单独收起', afterShowAllUsage.expanded.join() === 'true,false' && afterShowAllUsage.cells.join() === '4,0' && afterShowAllUsage.preference === 'false', JSON.stringify(afterShowAllUsage));
// 见 261229-n5g5q2：只有点「刷新用量」才发送 refresh:true，并把「上次刷新」更新为后端返回的新时间。
const refreshClicked = await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); const b = d && [...d.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === "刷新用量"); if (!b) return false; b.click(); return true; })()');
await sleep(800);
const refreshReqs = log.filter((x) => x.path === '/cuckoo/magpie/usage');
const refreshAfter = await lastRefreshInfo();
const expectRefreshedText = '上次刷新：' + expectRefreshLabel(refreshedAt.getTime());
check('点击「刷新用量」才发送 refresh:true，并更新上次刷新时间', refreshClicked === true && usageRefreshCount === 1 && refreshReqs.length === 2 && refreshReqs[1].body && refreshReqs[1].body.refresh === true && refreshAfter && refreshAfter.text === expectRefreshedText && refreshAfter.text !== expectSnapshotText && refreshAfter.title === expectRefreshFull(refreshedAt.getTime()), JSON.stringify({ clicked: refreshClicked, refreshCount: usageRefreshCount, reqs: refreshReqs.map((x) => x.body), before: refreshBefore && refreshBefore.text, after: refreshAfter }));
const afterRefreshState = await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); return { cells: d ? d.querySelectorAll(".cuckoo-usage-cell").length : 0, rings: d ? d.querySelectorAll(".cuckoo-detail-ring").length : 0, loadingText: d ? d.innerText.includes("正在刷新用量") : false }; })()');
check('刷新用量后保留旧数据不闪空、展开明细仍在', afterRefreshState.cells >= 4 && afterRefreshState.rings === 2 && afterRefreshState.loadingText === false, JSON.stringify(afterRefreshState));
// 见 261229-22g7lg：休息中的账号行始终显示「上游限流…休息 30 分钟后会自动再试这个账号」和「测试是否解除限制」按钮；
// 只有点击才发 POST /cuckoo/magpie/account/probe-rest {provider, account}，不自动轮询。
const restInfo = async () => ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); if (!d) return null; const rows = [...d.querySelectorAll("#cuckoo-detail-panel-accounts .cuckoo-detail-account-item")]; return rows.map((row) => { const rest = row.querySelector(".cuckoo-detail-rest"); const btn = rest && rest.querySelector("button"); return { text: row.innerText.replace(/\\s+/g, " "), hasRest: !!rest, restText: rest ? rest.innerText.replace(/\\s+/g, " ") : "", hasProbeBtn: !!btn, btnDisabled: !!btn && (btn.disabled || btn.getAttribute("aria-disabled") === "true"), btnBusy: !!btn && (btn.getAttribute("aria-busy") === "true" || btn.disabled === true), note: row.querySelector(".cuckoo-detail-probe-note")?.innerText.trim() || "", ringResting: !!row.querySelector(".cuckoo-detail-ring-resting") }; }); })()');
// 给第二个账号（acme#b）加 429 休息记录，再重新打开详情（status 在打开时刷新）。
status.rests = { acme: { 'acme#b': { until: now + 25 * 60 * 1000, status: 429, error: restError429, at: now } } };
await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); const b = d && [...d.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === "关闭"); if (b) b.click(); })()');
await sleep(300);
await ev('(() => { const btns = [...document.querySelectorAll("button")]; const all = btns.filter((e) => (e.innerText || "").trim() === "详情"); if (!all.length) return { found: 0 }; all[0].click(); return { found: all.length }; })()');
await sleep(1000);
const restBefore = await restInfo();
const restBtnLabel = await ev('(() => { const row = [...document.querySelectorAll("#cuckoo-detail-panel-accounts .cuckoo-detail-account-item")][1]; const b = row && row.querySelector(".cuckoo-detail-rest button"); return b ? (b.innerText || "").trim() : ""; })()');
check('休息账号行显示 429 限流提示，旁边有「测试是否解除限制」按钮（不需要先展开用量）', Array.isArray(restBefore) && restBefore.length === 2 && restBefore[0].hasRest === false && restBefore[1].hasRest === true && restBefore[1].restText.includes('上游限流（HTTP 429）：使用频率超限，休息 30 分钟后会自动再试这个账号') && restBefore[1].hasProbeBtn === true && restBtnLabel === '测试是否解除限制' && restBefore[1].ringResting === true && probeCalls.length === 0, JSON.stringify({ restBefore, restBtnLabel }));
// 点按钮 → 请求体 {provider, account}，进行中按钮 isLoading（不可重复点），mock 返回仍限流 → 提示 + 休息保留。
probeDelayMs = 400;
const probeClicked = await ev('(() => { const row = [...document.querySelectorAll("#cuckoo-detail-panel-accounts .cuckoo-detail-account-item")][1]; const b = row && [...row.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === "测试是否解除限制"); if (!b) return false; b.click(); return true; })()');
await sleep(120);
const restLoading = await restInfo();
await sleep(900);
probeDelayMs = 0;
const restAfterLimited = await restInfo();
check('点击「测试是否解除限制」：请求体 {provider, account}，进行中显示加载态，仍限流时显示提示并保留休息', probeClicked === true && probeCalls.length === 1 && probeCalls[0] && probeCalls[0].provider === 'acme' && probeCalls[0].account === 'acme#b' && restLoading && restLoading[1].hasProbeBtn === true && restLoading[1].btnBusy === true && restAfterLimited && restAfterLimited[1].btnBusy === false && restAfterLimited[1].hasRest === true && restAfterLimited[1].restText.includes('使用频率超限') && restAfterLimited[1].note.includes('仍被限流') && restAfterLimited[1].ringResting === true && status.rests.acme && status.rests.acme['acme#b'], JSON.stringify({ clicked: probeClicked, calls: probeCalls, loading: restLoading && restLoading[1], limited: restAfterLimited && restAfterLimited[1] }));
// 再点一次，mock 返回已解除 → refreshStatus 刷新 status.rests，休息提示/按钮/环状态消失，显示「限制已解除」。
probeMode = 'cleared';
const probeClicked2 = await ev('(() => { const row = [...document.querySelectorAll("#cuckoo-detail-panel-accounts .cuckoo-detail-account-item")][1]; const b = row && [...row.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === "测试是否解除限制"); if (!b) return false; b.click(); return true; })()');
await sleep(900);
const restAfterCleared = await restInfo();
const probeRestReqs = log.filter((x) => x.path === '/cuckoo/magpie/account/probe-rest');
check('mock 返回解除后：status.rests 刷新，休息提示与按钮消失，显示「限制已解除」', probeClicked2 === true && probeRestReqs.length === 2 && probeRestReqs.every((x) => x.body && x.body.provider === 'acme' && x.body.account === 'acme#b') && restAfterCleared && restAfterCleared[1].hasRest === false && restAfterCleared[1].hasProbeBtn === false && restAfterCleared[1].ringResting === false && restAfterCleared[1].note.includes('限制已解除') && Object.keys(status.rests).length === 0, JSON.stringify({ clicked2: probeClicked2, reqs: probeRestReqs.map((x) => x.body), cleared: restAfterCleared && restAfterCleared[1] }));
// 详情弹窗调大（见 261229-22g7lg）：1280×900 视口下宽度为 1040、maxHeight 90dvh，不溢出视口、无横向滚动。
const dialogSize = await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); if (!d) return null; const r = d.getBoundingClientRect(); const pane = d.querySelector("#cuckoo-detail-panel-accounts"); return { width: Math.round(r.width), height: Math.round(r.height), left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), vw: window.innerWidth, vh: window.innerHeight, maxHeight: d.style.maxHeight, maxHeightPx: Math.round(parseFloat(getComputedStyle(d).maxHeight)), scrollW: d.scrollWidth, clientW: d.clientWidth, paneOverflowX: pane ? pane.scrollWidth - pane.clientWidth : null }; })()');
check('详情弹窗调大：1280 宽视口下 dialog 宽 1040、maxHeight 90dvh、不溢出视口且无横向滚动', dialogSize && dialogSize.width === 1040 && dialogSize.maxHeightPx === Math.round(dialogSize.vh * 0.9) && dialogSize.left >= 0 && dialogSize.right <= dialogSize.vw && dialogSize.top >= 0 && dialogSize.bottom <= dialogSize.vh && dialogSize.scrollW <= dialogSize.clientW && dialogSize.paneOverflowX <= 0, JSON.stringify(dialogSize));
// 窄视口（1100 / 860 / 700 / 375）：弹窗被 Astryx 夹到视口内，不溢出、无横向滚动。
const narrowSizes = [];
for (const w of [1100, 860, 700, 375]) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: 800, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  narrowSizes.push(await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); if (!d) return { w: window.innerWidth, missing: true }; const r = d.getBoundingClientRect(); const pane = d.querySelector("#cuckoo-detail-panel-accounts"); const line = d.querySelector(".cuckoo-detail-account-line"); return { vw: window.innerWidth, width: Math.round(r.width), left: Math.round(r.left), right: Math.round(r.right), overflowViewport: r.left < -1 || r.right > window.innerWidth + 1, docScrollW: document.documentElement.scrollWidth, dialogScrollW: d.scrollWidth, dialogClientW: d.clientWidth, paneOverflowX: pane ? pane.scrollWidth - pane.clientWidth : null, lineOverflowX: line ? line.scrollWidth - line.clientWidth : null }; })()'));
}
await send('Emulation.clearDeviceMetricsOverride');
await sleep(300);
check('窄视口（1100 / 860 / 700 / 375）：详情弹窗不溢出视口、无横向滚动，账号行不溢出', narrowSizes.every((x) => !x.missing && x.overflowViewport === false && x.docScrollW <= x.vw && x.dialogScrollW <= x.dialogClientW && x.paneOverflowX <= 0 && x.lineOverflowX <= 0), JSON.stringify(narrowSizes));
// 关闭详情弹窗
await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); const b = d && [...d.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === "关闭"); if (b) b.click(); })()');
await sleep(300);
// 从未刷新过的 provider（没有快照）：打开详情不请求上游，显示「尚未刷新」；不显示假数据/假倒计时。
usageHasSnapshot = false;
const coldOpened = await ev('(() => { const btns = [...document.querySelectorAll("button")]; const all = btns.filter((e) => (e.innerText || "").trim() === "详情"); if (!all.length) return { found: 0 }; all[0].click(); return { found: all.length }; })()');
await sleep(900);
const coldInfo = await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); if (!d) return null; const el = d.querySelector(".cuckoo-detail-last-refresh"); return { lastRefresh: el ? el.innerText.trim() : null, title: el ? el.getAttribute("title") : null, rings: d.querySelectorAll(".cuckoo-detail-ring").length, resetLabels: [...d.querySelectorAll(".cuckoo-detail-next-reset")].map((x) => x.innerText.replace(/\\s+/g, " ")), text: d.innerText.slice(0, 500) }; })()');
check('无快照打开详情：不请求上游、显示尚未刷新、不显示假进度环与假倒计时', coldOpened && coldOpened.found > 0 && usageRefreshCount === 1 && log.filter((x) => x.path === '/cuckoo/magpie/usage').length === 4 && coldInfo && coldInfo.lastRefresh === '上次刷新：尚未刷新' && coldInfo.title === null && coldInfo.rings === 2 && coldInfo.resetLabels.length === 0, JSON.stringify({ coldOpened, refreshCount: usageRefreshCount, reqs: log.filter((x) => x.path === '/cuckoo/magpie/usage').map((x) => x.body), coldInfo }));
await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); const b = d && [...d.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === "关闭"); if (b) b.click(); })()');
await sleep(300);
usageHasSnapshot = true;
// 见 261229-gn84a7：一键测试所有休息中的账号。两个账号（acme、acme#b）都处于休息：
// 按账号列表顺序逐个 POST /cuckoo/magpie/account/probe-rest，两次请求之间间隔 REST_PROBE_INTERVAL_MS（3000ms，允许少量调度误差）；
// 运行期间显示进度并禁用批量/单账号按钮；完成后显示汇总，已解除账号的休息标记消失，仍限流的保留。
const PROBE_ALL_INTERVAL_MS = 3000; // 与 src/client/magpieProbeAll.ts 的 REST_PROBE_INTERVAL_MS 一致
const probeAllInfo = () => ev(`(() => {
  const d = document.querySelector("dialog.astryx-dialog");
  if (!d) return null;
  const rows = [...d.querySelectorAll("#cuckoo-detail-panel-accounts .cuckoo-detail-account-item")];
  // 按钮 isLoading 时 innerText 末尾会带 Loading（加载指示器的可访问文本），用前缀匹配。
  const batchBtn = [...d.querySelectorAll("button")].find((b) => (b.innerText || "").trim().startsWith("一键测试休息账号"));
  const singleBtns = [...d.querySelectorAll("#cuckoo-detail-panel-accounts .cuckoo-detail-rest button")];
  const disabled = (b) => !!b && (b.disabled || b.getAttribute("aria-disabled") === "true");
  return {
    rows: rows.map((row) => ({
      name: row.querySelector(".cuckoo-detail-identity .astryx-text")?.innerText.trim() || "",
      hasRest: !!row.querySelector(".cuckoo-detail-rest"),
      restText: row.querySelector(".cuckoo-detail-rest")?.innerText.replace(/\\s+/g, " ") || "",
      note: row.querySelector(".cuckoo-detail-probe-note")?.innerText.trim() || "",
      ringResting: !!row.querySelector(".cuckoo-detail-ring-resting"),
    })),
    hasBatchBtn: !!batchBtn,
    batchBusy: !!batchBtn && (batchBtn.getAttribute("aria-busy") === "true" || disabled(batchBtn)),
    singleAllDisabled: singleBtns.length > 0 && singleBtns.every(disabled),
    progress: d.querySelector(".cuckoo-detail-probe-all")?.innerText.replace(/\\s+/g, " ").trim() || "",
  };
})()`);
// 账号行顺序会随额度/休息截止时间重排（429 会把 until 刷新为 +30 分钟），断言按账号名查找而不是按下标。
const rowByName = (info, name) => (info && info.rows ? info.rows.find((r) => r.name === name) : null) || null;
status.rests = { acme: {
  acme: { until: now + 25 * 60 * 1000, status: 429, error: restError429, at: now },
  'acme#b': { until: now + 25 * 60 * 1000, status: 429, error: restError429, at: now },
} };
probeBatchPlan = { acme: 'limited', 'acme#b': 'cleared' };
const probeRestBeforeBatch = probeRestCalls.length;
await ev('(() => { const btns = [...document.querySelectorAll("button")]; const all = btns.filter((e) => (e.innerText || "").trim() === "详情"); if (!all.length) return { found: 0 }; all[0].click(); return { found: all.length }; })()');
await sleep(1000);
const batchBefore = await probeAllInfo();
check('有休息账号时显示「一键测试休息账号」按钮，两账号都在休息、尚未发探测请求', batchBefore && batchBefore.rows.length === 2 && batchBefore.rows.every((r) => r.hasRest) && batchBefore.hasBatchBtn === true && batchBefore.batchBusy === false && batchBefore.progress === '' && probeRestCalls.length === probeRestBeforeBatch, JSON.stringify(batchBefore));
// 批量探测每个账号的 mock 回包延迟 500ms，便于观察「正在测试 n/N」与「等待间隔」两个阶段。
probeDelayMs = 500;
const batchClickAt = Date.now();
const batchClicked = await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); const b = d && [...d.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === "一键测试休息账号"); if (!b) return false; b.click(); return true; })()');
await sleep(200);
const batchProbing1 = await probeAllInfo();
const batchCallsDuring1 = probeRestCalls.slice(probeRestBeforeBatch);
check('点击「一键测试休息账号」：立即开始第 1 个账号，显示「正在测试 1/2」进度，批量与单账号按钮均禁用', batchClicked === true && batchCallsDuring1.length === 1 && batchCallsDuring1[0].account === 'acme' && batchProbing1 && batchProbing1.progress.includes('正在测试 1/2：acme@example.test') && batchProbing1.batchBusy === true && batchProbing1.singleAllDisabled === true, JSON.stringify({ clicked: batchClicked, calls: batchCallsDuring1, info: batchProbing1 }));
await sleep(Math.max(0, batchClickAt + 3300 - Date.now()));
const batchWaiting = await probeAllInfo();
const batchCallsWaiting = probeRestCalls.slice(probeRestBeforeBatch);
check('第 1 个测完进入间隔等待：显示等待提示，尚未开始第 2 个账号', batchWaiting && batchWaiting.progress.includes('已完成 1/2，等待 3 秒后测试下一个：acme-b@example.test') && batchCallsWaiting.length === 1 && batchWaiting.batchBusy === true, JSON.stringify({ info: batchWaiting, calls: batchCallsWaiting }));
await sleep(Math.max(0, batchClickAt + 3750 - Date.now()));
const batchProbing2 = await probeAllInfo();
const batchCallsDuring2 = probeRestCalls.slice(probeRestBeforeBatch);
check('间隔结束后才开始第 2 个账号：显示「正在测试 2/2」进度，两次请求间隔不小于约定间隔（允许少量调度误差）', batchCallsDuring2.length === 2 && batchCallsDuring2[1].account === 'acme#b' && batchCallsDuring2.every((c) => c.provider === 'acme') && batchCallsDuring2[1].at - batchCallsDuring2[0].at >= PROBE_ALL_INTERVAL_MS - 200 && batchProbing2 && batchProbing2.progress.includes('正在测试 2/2：acme-b@example.test'), JSON.stringify({ calls: batchCallsDuring2, gap: batchCallsDuring2.length === 2 ? batchCallsDuring2[1].at - batchCallsDuring2[0].at : null, info: batchProbing2 }));
await sleep(Math.max(0, batchClickAt + 4800 - Date.now()));
probeDelayMs = 0;
const batchDone = await probeAllInfo();
const batchCallsDone = probeRestCalls.slice(probeRestBeforeBatch);
check('全部完成：显示汇总（已解除 1、仍限流 1、已不在休息 0、其它 0），已解除账号休息标记消失、仍限流账号保留，按钮恢复可用', batchCallsDone.length === 2 && batchDone && batchDone.progress.includes('已测试 2 个休息账号：已解除 1 个，已不在休息 0 个，仍限流 1 个，其它 0 个') && batchDone.batchBusy === false && rowByName(batchDone, 'acme@example.test')?.hasRest === true && rowByName(batchDone, 'acme@example.test')?.ringResting === true && rowByName(batchDone, 'acme@example.test')?.note.includes('仍被限流') && rowByName(batchDone, 'acme-b@example.test')?.hasRest === false && rowByName(batchDone, 'acme-b@example.test')?.ringResting === false && rowByName(batchDone, 'acme-b@example.test')?.note.includes('限制已解除') && status.rests.acme && Object.keys(status.rests.acme).join() === 'acme', JSON.stringify({ calls: batchCallsDone, info: batchDone, rests: status.rests }));
// 单账号「测试是否解除限制」在批量测试后仍正常：对仍休息的 acme 点击 → mock 按 probeMode='cleared' 解除 → 休息标记与「一键测试」入口消失。
probeBatchPlan = null;
probeMode = 'cleared';
const singleAfterBatch = await ev('(() => { const row = [...document.querySelectorAll("#cuckoo-detail-panel-accounts .cuckoo-detail-account-item")].find((r) => (r.querySelector(".cuckoo-detail-identity .astryx-text")?.innerText.trim() || "") === "acme@example.test"); const b = row && row.querySelector(".cuckoo-detail-rest button"); if (!b) return false; b.click(); return true; })()');
await sleep(800);
const afterSingleInfo = await probeAllInfo();
const afterSingleCalls = probeRestCalls.slice(probeRestBeforeBatch);
check('批量测试后单账号「测试是否解除限制」仍可用：解除后休息标记消失，「一键测试休息账号」按钮随休息账号清空而隐藏', singleAfterBatch === true && afterSingleCalls.length === 3 && afterSingleCalls[2].account === 'acme' && afterSingleInfo && rowByName(afterSingleInfo, 'acme@example.test')?.hasRest === false && rowByName(afterSingleInfo, 'acme@example.test')?.note.includes('限制已解除') && afterSingleInfo.rows.every((r) => !r.hasRest) && afterSingleInfo.hasBatchBtn === false && Object.keys(status.rests).length === 0, JSON.stringify({ clicked: singleAfterBatch, calls: afterSingleCalls, info: afterSingleInfo, rests: status.rests }));
await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); const b = d && [...d.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === "关闭"); if (b) b.click(); })()');
await sleep(300);
// 取消：再次让两个账号都休息，开始一键测试后在间隔等待期间关闭弹窗 → 第 2 个账号不应再被探测；重新打开详情不残留进度/汇总。
status.rests = { acme: {
  acme: { until: now + 25 * 60 * 1000, status: 429, error: restError429, at: now },
  'acme#b': { until: now + 25 * 60 * 1000, status: 429, error: restError429, at: now },
} };
probeBatchPlan = { acme: 'limited', 'acme#b': 'cleared' };
probeDelayMs = 200;
await ev('(() => { const btns = [...document.querySelectorAll("button")]; const all = btns.filter((e) => (e.innerText || "").trim() === "详情"); if (!all.length) return { found: 0 }; all[0].click(); return { found: all.length }; })()');
await sleep(1000);
const cancelBefore = probeRestCalls.length;
const cancelClicked = await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); const b = d && [...d.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === "一键测试休息账号"); if (!b) return false; b.click(); return true; })()');
await sleep(700); // 第 1 个已测完，正处于 3 秒间隔等待中
const cancelMid = await probeAllInfo();
await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); const b = d && [...d.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === "关闭"); if (b) b.click(); })()');
const cancelCallsAtClose = probeRestCalls.slice(cancelBefore);
await sleep(3300); // 超过一个完整间隔，确认取消后不会继续探测第 2 个账号
probeDelayMs = 0;
const cancelCallsAfterWait = probeRestCalls.slice(cancelBefore);
check('间隔等待期间关闭详情弹窗：取消后续探测，不再对第 2 个账号发请求', cancelClicked === true && cancelMid && cancelMid.progress.includes('已完成 1/2') && cancelCallsAtClose.length === 1 && cancelCallsAfterWait.length === 1 && cancelCallsAfterWait[0].account === 'acme', JSON.stringify({ clicked: cancelClicked, mid: cancelMid, atClose: cancelCallsAtClose, afterWait: cancelCallsAfterWait }));
probeBatchPlan = null;
status.rests = {};
await ev('(() => { const btns = [...document.querySelectorAll("button")]; const all = btns.filter((e) => (e.innerText || "").trim() === "详情"); if (!all.length) return { found: 0 }; all[0].click(); return { found: all.length }; })()');
await sleep(900);
const reopenedInfo = await probeAllInfo();
check('取消后重新打开详情：不残留进度与汇总，无休息账号时不显示「一键测试休息账号」', reopenedInfo && reopenedInfo.progress === '' && reopenedInfo.hasBatchBtn === false && reopenedInfo.rows.every((r) => !r.hasRest && r.note === ''), JSON.stringify(reopenedInfo));
await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); const b = d && [...d.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === "关闭"); if (b) b.click(); })()');
await sleep(300);
// 见 261231-m3zt8l（调整自 261231-njdbzx）：服务商详情弹窗未选择模型时，关闭前先弹提醒弹窗（不再关闭后在页面顶部显示 Banner）。
// 弹窗有「去选择模型」（关闭提醒、详情保持打开并切到「模型」页签）与「暂不设置」（关闭提醒并真正关闭详情）两个按钮；
// 底部「关闭」/ 标题栏 X / 详情内 Escape 未选模型时都先弹提醒；提醒弹窗 Escape / 点遮罩视为取消、只关提醒、留在详情；
// 选到模型后关闭不再提醒；「添加账号」保持不提醒直接进入登录方式选择框；模型设置子弹窗的 Escape 只关闭它自己。
const closeNoticeInfo = () => ev(`(() => {
  const alerts = [...document.querySelectorAll('[role=alertdialog]')];
  const details = [...document.querySelectorAll('dialog.astryx-dialog')];
  const detail = details.find((d) => d.querySelector('#cuckoo-detail-panel-models')) || null;
  const warn = alerts.find((a) => a.getAttribute('data-cuckoo-detail-model-warn') === '1') || null;
  const tabs = detail ? [...detail.querySelectorAll('[role=tab]')] : [];
  const selectedTab = tabs.find((t) => t.getAttribute('aria-selected') === 'true') || null;
  const modelsPanel = detail ? detail.querySelector('#cuckoo-detail-panel-models') : null;
  const modelsPane = detail ? detail.querySelector('.cuckoo-detail-pane[role=tabpanel][id=cuckoo-detail-panel-models]') : null;
  const toolbar = detail ? detail.querySelector('.cuckoo-detail-models-toolbar') : null;
  const banners = [...document.querySelectorAll('.astryx-banner')].map((b) => ({
    status: b.getAttribute('data-status') || '',
    text: (b.innerText || '').replace(/\\s+/g, ' ').trim(),
  }));
  const warnButtons = warn ? [...warn.querySelectorAll('button')].map((b) => (b.innerText || '').trim()).filter(Boolean) : [];
  return {
    alertCount: alerts.length,
    warnOpen: !!warn && warn.open === true && warn.getBoundingClientRect().height > 0,
    warnText: warn ? (warn.innerText || '').replace(/\\s+/g, ' ').trim() : '',
    warnButtons,
    detailOpen: !!detail,
    detailVisible: !!detail && detail.open === true && detail.getBoundingClientRect().height > 0,
    detailCount: details.length,
    selectedTab: selectedTab ? (selectedTab.innerText || '').replace(/\\s+/g, ' ').trim() : '',
    modelsHidden: modelsPanel ? modelsPanel.hasAttribute('hidden') : null,
    modelsVisible: !!modelsPane && !modelsPane.hasAttribute('hidden') && modelsPane.getBoundingClientRect().height > 0,
    modelsScrollTop: modelsPane ? modelsPane.scrollTop : null,
    toolbarVisible: !!toolbar && toolbar.getBoundingClientRect().height > 0,
    toolbarText: toolbar ? toolbar.innerText.replace(/\\s+/g, ' ').trim().slice(0, 120) : '',
    bannerCount: banners.length,
    modelNoticeCount: banners.filter((b) => b.text.includes('还没有选择模型') || b.text.includes('已关闭：')).length,
    noticeHasGoBtn: [...document.querySelectorAll('.astryx-banner button')].some((b) => (b.innerText || '').trim() === '去选择模型'),
    chooserOpen: !!document.querySelector('.cuckoo-choice-list'),
  };
})()`);
const clickDetailClose = () => ev('(() => { const d = [...document.querySelectorAll("dialog.astryx-dialog")].find((x) => x.querySelector("#cuckoo-detail-panel-models")); if (!d) return false; const b = [...d.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === "关闭"); if (!b) return false; b.click(); return true; })()');
const clickDetailHeaderX = () => ev('(() => { const d = [...document.querySelectorAll("dialog.astryx-dialog")].find((x) => x.querySelector("#cuckoo-detail-panel-models")); if (!d) return false; const h = d.querySelector(".astryx-dialog-header"); const b = h && [...h.querySelectorAll("button")].find((e) => e.getAttribute("aria-label") === "Close" || (e.innerText || "").trim() === "Close"); if (!b) return false; b.click(); return true; })()');
const pressEscape = () => ev('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))');
const openAcmeDetail = async () => {
  await ev('(() => { const btns = [...document.querySelectorAll("button")]; const all = btns.filter((e) => (e.innerText || "").trim() === "详情"); if (all.length) all[0].click(); })()');
  await sleep(900);
};
// 页面内刷新 status（模拟页面重新拉取 /cuckoo/magpie/status），让 UI 拿到恢复后的 mock 状态；不依赖内部 refreshStatus。
const refreshStatusForNotice = async () => {
  await ev('(() => { const b = [...document.querySelectorAll("button")].find((e) => (e.getAttribute("aria-label") || "").includes("刷新") || (e.innerText || "").trim() === "刷新"); if (b) b.click(); })()');
  await sleep(700);
};
const clickWarnButton = (label) => ev('(() => { const a = document.querySelector("[role=alertdialog]"); if (!a) return false; const b = [...a.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === ' + JSON.stringify(label) + '); if (!b) return false; b.click(); return true; })()');
const clickWarnBackdrop = () => ev('(() => { const a = document.querySelector("[role=alertdialog]"); if (!a) return false; a.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true })); a.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true })); a.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); return true; })()');
const detailUsageReqs = () => log.filter((x) => x.path === '/cuckoo/magpie/usage').length;
// 先把 mock provider 的模型清空（模拟用户默认一个都不选），再打开详情。
providers[0].selectedModels = [];
providers[0].accounts = providers[0].accounts.map((a) => ({ ...a, models: [] }));
await openAcmeDetail();
const noticeOpen = await closeNoticeInfo();
check('未选模型打开详情：正常显示（无提示框、无提醒），默认在「账号」页签', noticeOpen.detailOpen === true && noticeOpen.alertCount === 0 && noticeOpen.modelNoticeCount === 0 && noticeOpen.selectedTab.startsWith('账号') && noticeOpen.modelsHidden === true, JSON.stringify(noticeOpen));
// a) 点底部「关闭」→ 详情不关闭，弹出提醒弹窗（role=alertdialog），没有 #17 那种「已关闭：…」Banner。
const noticeClose1 = await clickDetailClose();
await sleep(500);
const noticeAfterClose1 = await closeNoticeInfo();
check('未选模型点「关闭」：详情保持打开，弹出含「还没有选择模型」「DSH 模型菜单」的提醒弹窗，不再出现已关闭 Banner', noticeClose1 === true && noticeAfterClose1.detailOpen === true && noticeAfterClose1.detailVisible === true && noticeAfterClose1.warnOpen === true && noticeAfterClose1.warnText.includes('还没有选择模型') && noticeAfterClose1.warnText.includes('DSH 模型菜单') && noticeAfterClose1.warnText.includes('至少勾选一个模型') && !noticeAfterClose1.warnText.includes('已关闭') && noticeAfterClose1.modelNoticeCount === 0 && noticeAfterClose1.noticeHasGoBtn === false, JSON.stringify(noticeAfterClose1));
// b) 提醒弹窗有「去选择模型」和「暂不设置」两个按钮。
check('提醒弹窗带「去选择模型」「暂不设置」两个按钮', noticeAfterClose1.warnButtons.includes('去选择模型') && noticeAfterClose1.warnButtons.includes('暂不设置') && noticeAfterClose1.warnButtons.length === 2, JSON.stringify(noticeAfterClose1.warnButtons));
// c) 点「去选择模型」→ 提醒弹窗消失、详情仍打开且当前页签为「模型」，模型目录可见、从顶部展示，不重新请求详情用量。
const usageBeforeGo = detailUsageReqs();
const noticeGo = await clickWarnButton('去选择模型');
await sleep(700);
const noticeAfterGo = await closeNoticeInfo();
check('提醒弹窗点「去选择模型」：提醒消失、详情保持打开并切到「模型」页签（模型目录可见、从顶部展示），不重新请求详情', noticeGo === true && noticeAfterGo.warnOpen === false && noticeAfterGo.alertCount === 0 && noticeAfterGo.detailOpen === true && noticeAfterGo.detailVisible === true && noticeAfterGo.selectedTab.startsWith('模型') && noticeAfterGo.modelsHidden === false && noticeAfterGo.modelsVisible === true && noticeAfterGo.modelsScrollTop === 0 && noticeAfterGo.toolbarVisible === true && noticeAfterGo.toolbarText.includes('模型目录') && detailUsageReqs() === usageBeforeGo && noticeAfterGo.modelNoticeCount === 0, JSON.stringify({ after: noticeAfterGo, usageBeforeGo, usageAfter: detailUsageReqs() }));
// 仍在模型页且未选模型时再点「关闭」→ 再次弹出提醒（详情不关闭）。
const noticeCloseAgain = await clickDetailClose();
await sleep(450);
const noticeAgain = await closeNoticeInfo();
check('仍未选模型时再次点「关闭」：再次弹出提醒弹窗，详情保持打开', noticeCloseAgain === true && noticeAgain.detailOpen === true && noticeAgain.warnOpen === true && noticeAgain.warnText.includes('还没有选择模型') && noticeAgain.selectedTab.startsWith('模型'), JSON.stringify(noticeAgain));
// 提醒弹窗按 Escape → 只关提醒、详情仍在（不关闭详情）；随后在详情内按 Escape（未选模型）→ 弹出提醒、详情不关闭。
await pressEscape();
await sleep(450);
const noticeWarnEsc = await closeNoticeInfo();
check('提醒弹窗按 Escape：只关闭提醒弹窗（视为取消、留在详情），详情保持打开且仍在「模型」页签', noticeWarnEsc.warnOpen === false && noticeWarnEsc.alertCount === 0 && noticeWarnEsc.detailOpen === true && noticeWarnEsc.detailVisible === true && noticeWarnEsc.selectedTab.startsWith('模型') && noticeWarnEsc.modelsVisible === true && noticeWarnEsc.modelNoticeCount === 0, JSON.stringify(noticeWarnEsc));
await pressEscape();
await sleep(450);
const noticeAfterEsc = await closeNoticeInfo();
check('未选模型在详情内按 Escape：详情不关闭，弹出提醒弹窗', noticeAfterEsc.detailOpen === true && noticeAfterEsc.detailVisible === true && noticeAfterEsc.warnOpen === true && noticeAfterEsc.warnText.includes('还没有选择模型') && noticeAfterEsc.modelNoticeCount === 0, JSON.stringify(noticeAfterEsc));
// 提醒弹窗点遮罩（点它自己）→ 只关提醒、留在详情；提醒弹窗不误关详情。
const warnBackdropClick = await clickWarnBackdrop();
await sleep(450);
const noticeWarnBackdrop = await closeNoticeInfo();
check('提醒弹窗点遮罩：只关闭提醒弹窗（视为取消、留在详情），详情保持打开', warnBackdropClick === true && noticeWarnBackdrop.warnOpen === false && noticeWarnBackdrop.alertCount === 0 && noticeWarnBackdrop.detailOpen === true && noticeWarnBackdrop.detailVisible === true, JSON.stringify(noticeWarnBackdrop));
// 标题栏 X（未选模型）→ 同样只弹提醒、详情不关闭；随后点「去选择模型」回到模型页。
const noticeHeaderX = await clickDetailHeaderX();
await sleep(500);
const noticeAfterX = await closeNoticeInfo();
check('未选模型点标题栏关闭（X）：不关闭详情，弹出提醒弹窗', noticeHeaderX === true && noticeAfterX.detailOpen === true && noticeAfterX.detailVisible === true && noticeAfterX.warnOpen === true && noticeAfterX.warnText.includes('还没有选择模型') && noticeAfterX.modelNoticeCount === 0, JSON.stringify(noticeAfterX));
await clickWarnButton('去选择模型');
await sleep(500);
const noticeBeforeRefresh = await closeNoticeInfo();
const refreshModelsClick = await ev('(() => { const d = [...document.querySelectorAll("dialog.astryx-dialog")].find((x) => x.querySelector("#cuckoo-detail-panel-models")); const pane = d && d.querySelector("#cuckoo-detail-panel-models"); const b = pane && [...pane.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === "重新获取模型"); if (!b) return false; b.click(); return true; })()');
await sleep(900);
const noticeAfterRefresh = await closeNoticeInfo();
const noticeCloseAfterRefresh = await clickDetailClose();
await sleep(500);
const noticeAfterRefreshClose = await closeNoticeInfo();
const noticeRefreshReqs = log.filter((x) => x.path === '/cuckoo/magpie/refresh');
check('模型页「重新获取模型」后 selectedModels 仍为空：点「关闭」仍只弹提醒、详情不关闭', refreshModelsClick === true && noticeRefreshReqs.length === 1 && noticeBeforeRefresh.detailOpen === true && noticeBeforeRefresh.selectedTab.startsWith('模型') && noticeAfterRefresh.detailOpen === true && noticeAfterRefresh.modelsVisible === true && noticeCloseAfterRefresh === true && noticeAfterRefreshClose.detailOpen === true && noticeAfterRefreshClose.detailVisible === true && noticeAfterRefreshClose.warnOpen === true && noticeAfterRefreshClose.warnText.includes('还没有选择模型') && noticeAfterRefreshClose.modelNoticeCount === 0, JSON.stringify({ refreshModelsClick, refreshReqs: noticeRefreshReqs.length, before: noticeBeforeRefresh, afterRefresh: noticeAfterRefresh, closed: noticeAfterRefreshClose }));
// d) 点提醒弹窗「暂不设置」→ 提醒消失、详情真正关闭，不出现任何残留提醒/Banner。
const noticeCancel = await clickWarnButton('暂不设置');
await sleep(500);
const noticeAfterCancel = await closeNoticeInfo();
check('提醒弹窗点「暂不设置」：提醒消失、详情真正关闭，无残留提醒与 Banner', noticeCancel === true && noticeAfterCancel.warnOpen === false && noticeAfterCancel.alertCount === 0 && noticeAfterCancel.detailOpen === false && noticeAfterCancel.detailCount === 0 && noticeAfterCancel.modelNoticeCount === 0 && noticeAfterCancel.noticeHasGoBtn === false, JSON.stringify(noticeAfterCancel));
// 重新打开详情并点「关闭」弹出提醒，点「去选择模型」回到模型页，随后在模型页勾选一个模型 → POST /cuckoo/magpie/models {provider:'acme', ids:['acme-fast']}。
await openAcmeDetail();
await clickDetailClose();
await sleep(450);
const noticeBeforeGoPick = await closeNoticeInfo();
await clickWarnButton('去选择模型');
await sleep(600);
const noticeBeforePick = await closeNoticeInfo();
const pickModel = () => ev('(() => { const d = [...document.querySelectorAll("dialog.astryx-dialog")].find((x) => x.querySelector("#cuckoo-detail-panel-models")); const pane = d && d.querySelector("#cuckoo-detail-panel-models"); const btn = pane && [...pane.querySelectorAll("button[aria-pressed]")].find((b) => (b.innerText || "").includes("Acme Fast")); if (!btn) return { clicked: false }; const before = btn.getAttribute("aria-pressed"); btn.click(); return { clicked: true, before }; })()');
const pickResult = await pickModel();
await sleep(700);
const picked = await ev('(() => { const d = [...document.querySelectorAll("dialog.astryx-dialog")].find((x) => x.querySelector("#cuckoo-detail-panel-models")); const pane = d && d.querySelector("#cuckoo-detail-panel-models"); const btn = pane && [...pane.querySelectorAll("button[aria-pressed]")].find((b) => (b.innerText || "").includes("Acme Fast")); const tab = d && [...d.querySelectorAll("[role=tab]")].find((t) => (t.innerText || "").trim().startsWith("模型")); return { pressed: btn ? btn.getAttribute("aria-pressed") : null, tabText: tab ? (tab.innerText || "").replace(/\\s+/g, " ").trim() : "", detailOpen: !!d }; })()');
const pickReqs = log.filter((x) => x.path === '/cuckoo/magpie/models');
check('模型页勾选一个模型：POST /cuckoo/magpie/models {provider:\'acme\', ids:[\'acme-fast\']}，勾选态与页签计数更新', noticeBeforeGoPick.warnOpen === true && noticeBeforePick.modelsVisible === true && noticeBeforePick.selectedTab.startsWith('模型') && pickResult.clicked === true && pickResult.before === 'false' && pickReqs.length === 1 && pickReqs[0].body && pickReqs[0].body.provider === 'acme' && Array.isArray(pickReqs[0].body.ids) && pickReqs[0].body.ids.join() === 'acme-fast' && picked.pressed === 'true' && picked.tabText.includes('1 / 1') && providers[0].selectedModels.join() === 'acme-fast', JSON.stringify({ before: noticeBeforePick, pick: pickResult, picked, reqs: pickReqs.map((x) => x.body) }));
// e) 选了模型后点「关闭」→ 详情直接关闭，不出现提醒弹窗。
const noticeClose3 = await clickDetailClose();
await sleep(500);
const noticeAfterClose3 = await closeNoticeInfo();
check('选了模型后点「关闭」：详情直接关闭，不出现未选模型提醒弹窗', noticeClose3 === true && noticeAfterClose3.detailOpen === false && noticeAfterClose3.detailCount === 0 && noticeAfterClose3.warnOpen === false && noticeAfterClose3.alertCount === 0 && noticeAfterClose3.modelNoticeCount === 0, JSON.stringify(noticeAfterClose3));
// f) 回归：已选模型的 provider 打开详情后点「关闭」直接关闭、不提醒。
await openAcmeDetail();
const selectedOpen = await closeNoticeInfo();
const noticeClose4 = await clickDetailClose();
await sleep(450);
const closedSelected = await closeNoticeInfo();
check('已选模型的 provider：打开详情后点「关闭」直接关闭，不出现未选模型提醒', selectedOpen.detailOpen === true && selectedOpen.warnOpen === false && noticeClose4 === true && closedSelected.detailCount === 0 && closedSelected.warnOpen === false && closedSelected.alertCount === 0 && closedSelected.modelNoticeCount === 0, JSON.stringify({ open: selectedOpen, closed: closedSelected }));
// 模型设置子弹窗（嵌套 Dialog）：未选模型时按 Escape 只关闭子弹窗，不关闭详情、不弹出未选模型提醒。
providers[0].selectedModels = [];
providers[0].accounts = providers[0].accounts.map((a) => ({ ...a, models: [] }));
await openAcmeDetail();
await ev('(() => { const d = [...document.querySelectorAll("dialog.astryx-dialog")].find((x) => x.querySelector("#cuckoo-detail-panel-models")); const tab = d && [...d.querySelectorAll("[role=tab]")].find((t) => (t.innerText || "").trim().startsWith("模型")); if (tab) tab.click(); })()');
await sleep(450);
const settingsOpened = await ev('(() => { const d = [...document.querySelectorAll("dialog.astryx-dialog")].find((x) => x.querySelector("#cuckoo-detail-panel-models")); const pane = d && d.querySelector("#cuckoo-detail-panel-models"); const b = pane && [...pane.querySelectorAll("button")].find((e) => (e.getAttribute("aria-label") || "").startsWith("设置 ")); if (!b) return false; b.click(); return true; })()');
await sleep(500);
const settingsBeforeEsc = await ev('(() => ({ dialogs: document.querySelectorAll("dialog.astryx-dialog").length, settingsOpen: [...document.querySelectorAll("dialog.astryx-dialog")].some((d) => (d.innerText || "").includes("模型设置")) }))()');
await pressEscape();
await sleep(450);
const settingsAfterEsc = await closeNoticeInfo();
check('未选模型时打开「模型设置」子弹窗按 Escape：只关闭子弹窗，详情保持打开且不弹出未选模型提醒', settingsOpened === true && settingsBeforeEsc.settingsOpen === true && settingsAfterEsc.warnOpen === false && settingsAfterEsc.modelNoticeCount === 0 && settingsAfterEsc.detailOpen === true && settingsAfterEsc.selectedTab.startsWith('模型'), JSON.stringify({ settingsOpened, before: settingsBeforeEsc, after: settingsAfterEsc }));
// 提醒弹窗打开时模型设置等其它行为不回归：先点「关闭」弹提醒，按 Escape 关掉提醒回到详情，再打开模型设置并用 Escape 只关它自己。
await clickDetailClose();
await sleep(450);
const reopenWarn = await closeNoticeInfo();
await pressEscape();
await sleep(400);
const afterReopenWarnEsc = await closeNoticeInfo();
const settingsOpened2 = await ev('(() => { const d = [...document.querySelectorAll("dialog.astryx-dialog")].find((x) => x.querySelector("#cuckoo-detail-panel-models")); const pane = d && d.querySelector("#cuckoo-detail-panel-models"); const b = pane && [...pane.querySelectorAll("button")].find((e) => (e.getAttribute("aria-label") || "").startsWith("设置 ")); if (!b) return false; b.click(); return true; })()');
await sleep(500);
await pressEscape();
await sleep(450);
const settingsAfterEsc2 = await closeNoticeInfo();
check('提醒弹窗打开后按 Escape 关掉提醒再打开「模型设置」：Escape 只关子弹窗，详情保持打开且不残留提醒', reopenWarn.warnOpen === true && afterReopenWarnEsc.warnOpen === false && afterReopenWarnEsc.detailOpen === true && settingsOpened2 === true && settingsAfterEsc2.warnOpen === false && settingsAfterEsc2.detailOpen === true && settingsAfterEsc2.selectedTab.startsWith('模型'), JSON.stringify({ reopenWarn: reopenWarn.warnOpen, afterReopenWarnEsc, settingsOpened2, settingsAfterEsc2 }));
// g) 「添加账号」保持不提醒：未选模型时正常关闭详情并打开登录方式选择框，不出现未选模型提醒。
await ev('(() => { const d = [...document.querySelectorAll("dialog.astryx-dialog")].find((x) => x.querySelector("#cuckoo-detail-panel-models")); const tab = d && [...d.querySelectorAll("[role=tab]")].find((t) => (t.innerText || "").trim().startsWith("账号")); if (tab) tab.click(); })()');
await sleep(450);
const addAccountClick = await ev('(() => { const d = [...document.querySelectorAll("dialog.astryx-dialog")].find((x) => x.querySelector("#cuckoo-detail-panel-models")); const b = d && [...d.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === "添加账号"); if (!b) return false; b.click(); return true; })()');
await sleep(500);
const addAccountAfter = await closeNoticeInfo();
const chooserOpen = await ev('(() => { const d = [...document.querySelectorAll("dialog.astryx-dialog")].find((x) => (x.innerText || "").includes("用哪种方式登录 Acme AI")); return !!d && !!d.querySelector(".cuckoo-choice-list"); })()');
// 关闭动画期间旧详情可能还在 DOM 里，断言看详情面板是否仍可见/可交互，而不是只看节点数。
check('未选模型点「添加账号」：直接关闭详情并打开登录方式选择框，不弹出未选模型提醒', addAccountClick === true && addAccountAfter.detailOpen === false && addAccountAfter.chooserOpen === true && addAccountAfter.warnOpen === false && addAccountAfter.alertCount === 0 && addAccountAfter.modelNoticeCount === 0 && chooserOpen === true, JSON.stringify({ addAccountClick, after: addAccountAfter, chooserOpen }));
// 关掉选择框，恢复原状（已选 acme-fast、账号带模型）再关闭详情，继续原有验收用例。
await ev('(() => { const d = [...document.querySelectorAll("dialog.astryx-dialog")].find((x) => (x.innerText || "").includes("用哪种方式登录 Acme AI")); const b = d && [...d.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === "取消"); if (b) b.click(); })()');
await sleep(450);
providers[0].selectedModels = ['acme-fast'];
providers[0].accounts = providers[0].accounts.map((a) => ({ ...a, models: [{ id: 'acme-fast', name: 'Acme Fast', contextWindow: 128000 }] }));
await refreshStatusForNotice();
const guardReset = await ev('(() => ({ details: document.querySelectorAll("dialog.astryx-dialog").length, alerts: document.querySelectorAll("[role=alertdialog]").length, notices: [...document.querySelectorAll(".astryx-banner")].filter((b) => (b.innerText || "").includes("还没有选择模型") || (b.innerText || "").includes("已关闭：")).length }))()');
if (guardReset.details !== 0 || guardReset.alerts !== 0 || guardReset.notices !== 0) { console.log('GUARD_RESET_WARN', JSON.stringify(guardReset)); }
// 见 261229-uo5425：账号详情弹窗打开时每个账号行显示「使用中 · N / 空闲」，并在弹窗打开期间每 2 秒轮询 status 实时更新。
// mock：先让 acme#b 有 2 个在途请求（inFlight 键为 provider|account），另一个账号空闲；随后改为 1 个并带最近活跃会话，验证数字与悬停说明跟随刷新；关闭弹窗后不再轮询。
const activeRows = () => ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); if (!d) return null; return [...d.querySelectorAll("#cuckoo-detail-panel-accounts .cuckoo-detail-account-item")].map((row) => { const el = row.querySelector(".cuckoo-detail-active"); const dot = el && el.querySelector("[role=img]"); return { name: row.querySelector(".cuckoo-detail-name")?.innerText.trim() || "", text: el ? el.innerText.replace(/\\s+/g, " ").trim() : "", title: el ? el.getAttribute("title") : null, dot: dot ? dot.getAttribute("aria-label") : null }; }); })()');
status.inFlight = {};
status.activeUse = {};
status.recentSessions = {};
await ev('(() => { const btns = [...document.querySelectorAll("button")]; const all = btns.filter((e) => (e.innerText || "").trim() === "详情"); if (!all.length) return { found: 0 }; all[0].click(); return { found: all.length }; })()');
await sleep(900);
const activeIdle = await activeRows();
check('账号行显示使用中状态：初始无在途请求时两个账号都显示「空闲」，并带悬停说明', Array.isArray(activeIdle) && activeIdle.length === 2 && activeIdle.every((r) => r.text === '空闲' && r.dot === '空闲' && r.title === '当前没有在途请求（空闲）。'), JSON.stringify(activeIdle));
// 让 acme#b 有 2 个在途请求（键为 provider|account），等待弹窗内的 2 秒轮询把数字刷新出来。
status.inFlight = { 'acme|acme#b': 2 };
status.activeUse = { acme: { 'acme#b': 2 } };
status.recentSessions = { acme: { 'acme#b': 1, acme: 9 } };
await sleep(2600);
const activeBusy = await activeRows();
const busyRow = activeBusy && activeBusy.find((r) => r.name === 'acme-b@example.test');
const idleRow = activeBusy && activeBusy.find((r) => r.name === 'acme@example.test');
check('弹窗打开期间轮询 status：acme#b 显示「使用中 · 2」，空闲账号仍显示「空闲」', activeBusy && activeBusy.length === 2 && busyRow && busyRow.text === '使用中 · 2' && busyRow.dot === '使用中 · 2' && idleRow && idleRow.text === '空闲' && idleRow.title.includes('当前没有在途请求（空闲）'), JSON.stringify(activeBusy));
check('使用中悬停说明：在途请求数（含辅助请求）+ 最近活跃会话参考 + 空闲含义', !!busyRow && busyRow.title.includes('当前有 2 个请求正在使用这个账号') && busyRow.title.includes('含正在进行的对话/辅助请求') && busyRow.title.includes('最近 5 分钟有 1 个对话由它回答') && busyRow.title.includes('仅供参考，不代表当前在途') && busyRow.title.includes('空闲表示当前没有在途请求'), JSON.stringify(busyRow));
// 在途数降为 1：轮询后数字随 mock 更新，不再显示旧的 2。
status.inFlight = { 'acme|acme#b': 1 };
await sleep(2600);
const activeOne = await activeRows();
const oneRow = activeOne && activeOne.find((r) => r.name === 'acme-b@example.test');
check('轮询后数字随 inFlight 变化更新：「使用中 · 2」→「使用中 · 1」', oneRow && oneRow.text === '使用中 · 1' && oneRow.title.includes('当前有 1 个请求正在使用这个账号') && activeOne.every((r) => r.name === 'acme-b@example.test' || r.text === '空闲'), JSON.stringify(activeOne));
// 关闭详情弹窗后不再轮询 status（清理定时器）。
await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); const b = d && [...d.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === "关闭"); if (b) b.click(); })()');
await sleep(350);
const pollCountClosed = statusPollCount;
await sleep(2600);
check('关闭详情弹窗后不再轮询 status（2.6 秒内无额外 status 请求）', statusPollCount === pollCountClosed, JSON.stringify({ closed: pollCountClosed, after: statusPollCount }));
status.inFlight = {};
status.activeUse = {};
status.recentSessions = {};
// 迁移操作按需展开，保留导出与备份恢复各自的流程。
const showMigration = await ev('(() => { const buttons = [...document.querySelectorAll("button")]; const b = buttons.find(e => e.innerText.trim() === "账号迁移"); if (!b || buttons.some(e => e.innerText.trim() === "导出账号")) return false; b.click(); return true; })()');
await sleep(200);
check('展开账号迁移后区分本机复制、恢复备份和导出', showMigration && await ev('["从本机 Magpie 复制", "恢复 Cuckoo 备份", "导出账号"].every(t => document.body.innerText.includes(t))'));
// 打开导出账号弹窗
const exportOpened = await ev('(() => { const btns = [...document.querySelectorAll("button")]; const b = btns.find((e) => (e.innerText || "").trim() === "导出账号"); if (!b) return false; b.click(); return true; })()');
await sleep(700);
const exportInfo = await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); if (!d) return null; const checks = [...d.querySelectorAll("input[type=checkbox]")]; const spinners = [...d.querySelectorAll("[aria-label=\\"正在读取账号列表\\"]")].map((e) => ({ tag: e.tagName, cls: String(e.className).slice(0, 60), html: e.outerHTML.slice(0, 200), display: getComputedStyle(e).display, rect: e.getBoundingClientRect().height })); return { text: d.innerText.slice(0, 900), checks: checks.length, checked: checks.filter((c) => c.checked).length, spinners }; })()');
console.log('SPINNER_DEBUG', JSON.stringify(await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); if (!d) return null; const walker = document.createTreeWalker(d, NodeFilter.SHOW_TEXT); const hits = []; let n; while ((n = walker.nextNode())) { if ((n.nodeValue || "").includes("正在读取账号列表")) { const el = n.parentElement; hits.push({ tag: el && el.tagName, cls: el && String(el.className).slice(0, 80), aria: el && el.getAttribute("aria-label"), role: el && el.getAttribute("role"), html: el && el.outerHTML.slice(0, 260), rect: el && (() => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })(), display: el && getComputedStyle(el).display, vis: el && getComputedStyle(el).visibility, overflow: el && getComputedStyle(el).overflow }); } } return hits; })()')));
check('导出弹窗打开：按 provider 分组列出账号并默认全选', exportOpened === true && exportInfo && exportInfo.checks === 3 && exportInfo.checked === 3 && exportInfo.text.includes('已选 2 / 2 个账号'), JSON.stringify(exportInfo));
// 取消勾选第二个账号（acme#b），点击导出并下载
await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); const checks = [...d.querySelectorAll("input[type=checkbox]")]; if (checks.length < 3) return "only " + checks.length; checks[2].click(); return "clicked"; })()');
await sleep(300);
const selectedAfter = await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); return d ? d.innerText.match(/已选 \\d+ \\/ \\d+ 个账号/) : null; })()');
check('取消勾选单个账号后已选数量更新为 1/2', selectedAfter && selectedAfter[0] === '已选 1 / 2 个账号', String(selectedAfter));
// 拦截 a[download] 点击记录下载信息
await ev('(() => { window.__downloads = []; const orig = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download) { window.__downloads.push({ name: this.download, href: this.href }); return; } return orig.call(this); }; })()');
await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); const b = [...d.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === "导出并下载"); if (b) b.click(); })()');
await sleep(800);
const exportReq = log.filter((x) => x.path === '/cuckoo/magpie/accounts/export').pop();
check('导出请求只带勾选的账号 key', exportReq && exportReq.body && Array.isArray(exportReq.body.keys) && exportReq.body.keys.length === 1 && exportReq.body.keys[0] === 'acme', JSON.stringify(exportReq && exportReq.body));
const dl = await ev('window.__downloads');
check('触发浏览器下载，文件名 cuckoo-magpie-accounts-2026-12-29.json', dl && dl.length === 1 && dl[0].name === 'cuckoo-magpie-accounts-2026-12-29.json' && dl[0].href.startsWith('blob:'), JSON.stringify(dl));
const exportDoneText = await ev('document.querySelector(".cuckoo-root").innerText');
check('导出成功后页面提示文件名与凭据敏感提醒', exportDoneText.includes('已导出 1 个账号：cuckoo-magpie-accounts-2026-12-29.json') && exportDoneText.includes('文件含登录凭据'), String(exportDoneText).replace(/\n+/g, ' | ').slice(-400));
// 关闭导出弹窗
await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); const b = d && [...d.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === "关闭"); if (b) b.click(); })()');
await sleep(300);
// 多账号回归（见 docs/requirements/261229-x7k2pd-export-dialog-scroll.md）：40 个账号时中间列表区必须出现纵向滚动条，
// DialogHeader 与底部按钮固定、能滚到最底部看到敏感提醒 Banner；「全不选」清空选择并禁用导出，「全选」恢复全选。
exportable = exportableLarge;
await ev('(() => { const btns = [...document.querySelectorAll("button")]; const b = btns.find((e) => (e.innerText || "").trim() === "导出账号"); if (b) b.click(); })()');
await sleep(900);
const largeExportInfo = await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); if (!d) return null; const s = d.querySelector(".cuckoo-dialog-scroll"); if (!s) return { err: "no scroll" }; const cs = getComputedStyle(s); const before = { scrollTop: s.scrollTop, scrollHeight: s.scrollHeight, clientHeight: s.clientHeight, overflowY: cs.overflowY }; s.scrollTop = s.scrollHeight; const after = { scrollTop: s.scrollTop }; const banner = [...s.querySelectorAll(".astryx-banner-frame")].find((e) => (e.innerText || "").includes("导出文件含登录令牌")); const dRect = d.getBoundingClientRect(); const header = d.querySelector(".astryx-dialog-header"); const actions = d.querySelector(".cuckoo-dialog-actions"); const btn = actions && [...actions.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === "导出并下载"); const bRect = banner && banner.getBoundingClientRect(); const sRect = s.getBoundingClientRect(); const br = btn && btn.getBoundingClientRect(); const ar = actions && actions.getBoundingClientRect(); const hr = header && header.getBoundingClientRect(); const checks = [...d.querySelectorAll("input[type=checkbox]")]; return { before, after, maxScroll: s.scrollHeight - s.clientHeight, bannerVisible: !!bRect && bRect.top >= sRect.top - 1 && bRect.bottom <= sRect.bottom + 1, headerFixed: !!hr && hr.top >= dRect.top - 1, actionsVisible: !!ar && ar.bottom <= dRect.bottom + 1, exportBtnVisible: !!br && br.bottom <= dRect.bottom + 1 && br.top >= sRect.bottom - 1, dialogH: Math.round(dRect.height), dialogMaxH: getComputedStyle(d).maxHeight, checks: checks.length, checked: checks.filter((c) => c.checked).length }; })()');
check('导出弹窗（40 个账号）：中间列表出现纵向滚动条，可滚到底部看到敏感提醒 Banner', largeExportInfo && largeExportInfo.before.overflowY === 'auto' && largeExportInfo.before.scrollHeight > largeExportInfo.before.clientHeight + 100 && largeExportInfo.after.scrollTop > 0 && largeExportInfo.bannerVisible === true, JSON.stringify(largeExportInfo && { before: largeExportInfo.before, after: largeExportInfo.after, maxScroll: largeExportInfo.maxScroll, bannerVisible: largeExportInfo.bannerVisible, dialogH: largeExportInfo.dialogH, dialogMaxH: largeExportInfo.dialogMaxH }));
check('导出弹窗（40 个账号）：DialogHeader 与底部按钮固定、导出按钮可见', largeExportInfo && largeExportInfo.headerFixed === true && largeExportInfo.actionsVisible === true && largeExportInfo.exportBtnVisible === true, JSON.stringify(largeExportInfo && { headerFixed: largeExportInfo.headerFixed, actionsVisible: largeExportInfo.actionsVisible, exportBtnVisible: largeExportInfo.exportBtnVisible }));
const exportBatch = await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); if (!d) return null; const labels = [...d.querySelectorAll("button")].map((b) => (b.innerText || "").trim()).filter(Boolean); const click = (label) => { const b = [...d.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === label); if (!b) return false; b.click(); return true; }; return { clickedNone: click("全不选"), hasClear: labels.includes("清空"), hasAll: labels.includes("全选"), labels }; })()');
await sleep(300);
const afterNone = await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); if (!d) return null; const checks = [...d.querySelectorAll("input[type=checkbox]")]; const btn = [...d.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === "导出并下载"); const m = d.innerText.match(/已选 \\d+ \\/ \\d+ 个账号/); return { checked: checks.filter((c) => c.checked).length, total: checks.length, disabled: !!btn && (btn.disabled || btn.getAttribute("aria-disabled") === "true"), text: m && m[0] }; })()');
check('点「全不选」后已选 0、provider 复选框同步取消、导出按钮禁用', exportBatch && exportBatch.clickedNone === true && exportBatch.hasClear === false && exportBatch.hasAll === true && afterNone && afterNone.checked === 0 && afterNone.total === 41 && afterNone.disabled === true && afterNone.text === '已选 0 / 40 个账号', JSON.stringify({ batch: exportBatch, afterNone }));
await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); const b = [...d.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === "全选"); if (b) b.click(); })()');
await sleep(300);
const afterAll = await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); if (!d) return null; const checks = [...d.querySelectorAll("input[type=checkbox]")]; const btn = [...d.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === "导出并下载"); const m = d.innerText.match(/已选 \\d+ \\/ \\d+ 个账号/); return { checked: checks.filter((c) => c.checked).length, total: checks.length, disabled: !!btn && (btn.disabled || btn.getAttribute("aria-disabled") === "true"), text: m && m[0] }; })()');
check('点「全选」后恢复全选、导出按钮可用', afterAll && afterAll.checked === 41 && afterAll.total === 41 && afterAll.disabled === false && afterAll.text === '已选 40 / 40 个账号', JSON.stringify(afterAll));
await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); const b = d && [...d.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === "关闭"); if (b) b.click(); })()');
await sleep(300);
exportable = exportableBase;
// 打开从文件导入弹窗，粘贴内容并校验预览
const importOpened = await ev('(() => { const btns = [...document.querySelectorAll("button")]; const b = btns.find((e) => (e.innerText || "").trim() === "恢复 Cuckoo 备份"); if (!b) return false; b.click(); return true; })()');
await sleep(600);
const importInfo = await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); if (!d) return null; const ta = d.querySelector("textarea"); return { text: d.innerText.slice(0, 700), hasTextarea: !!ta }; })()');
check('从文件导入弹窗打开并含粘贴文本框', importOpened === true && importInfo && importInfo.hasTextarea, JSON.stringify(importInfo));
await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); const ta = d.querySelector("textarea"); const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set; setter.call(ta, ' + JSON.stringify(exportedContent) + '); ta.dispatchEvent(new Event("input", { bubbles: true })); })()');
await sleep(400);
const previewBtn = await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); const b = [...d.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === "校验并预览"); if (!b) return { found: false }; const disabled = b.disabled || b.getAttribute("aria-disabled") === "true"; if (!disabled) b.click(); return { found: true, disabled }; })()');
await sleep(700);
const previewInfo = await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); if (!d) return null; return { text: d.innerText.slice(0, 1200) }; })()');
const previewReq = log.filter((x) => x.path === '/cuckoo/magpie/accounts/import-file').pop();
check('校验并预览：请求 preview:true 且展示可新增/已存在与逐账号状态', previewBtn.found === true && previewReq && previewReq.body && previewReq.body.preview === true && previewInfo && previewInfo.text.includes('可新增 1 个，已存在 0 个') && previewInfo.text.includes('acme@example.test') && previewInfo.text.includes('新增'), JSON.stringify({ btn: previewBtn, req: previewReq && previewReq.body && { preview: previewReq.body.preview }, text: previewInfo && previewInfo.text.replace(/\n+/g, ' | ').slice(0, 500) }));
// 确认导入
const confirmBtn = await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); const b = [...d.querySelectorAll("button")].find((e) => (e.innerText || "").includes("确认导入")); if (!b) return false; b.click(); return true; })()');
await sleep(800);
const confirmReq = log.filter((x) => x.path === '/cuckoo/magpie/accounts/import-file').pop();
const resultInfo = await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); return d ? d.innerText.slice(0, 1000) : ""; })()');
check('确认导入：请求 preview:false，展示导入完成结果', confirmBtn === true && confirmReq && confirmReq.body && confirmReq.body.preview === false && resultInfo.includes('导入完成：新增 1 个账号') && resultInfo.includes('写入前已备份原账号文件'), String(resultInfo).replace(/\n+/g, ' | ').slice(0, 500));
// 多账号导入预览（见 docs/requirements/261229-x7k2pd-export-dialog-scroll.md）：40 条预览时中间列表同样滚动，头部与底部按钮固定。
importPreviewLarge = true;
await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); const b = [...d.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === "重新校验"); if (b) b.click(); })()');
await sleep(900);
const largeImportInfo = await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); if (!d) return null; const s = d.querySelector(".cuckoo-dialog-scroll"); if (!s) return { err: "no scroll" }; const cs = getComputedStyle(s); const before = { scrollTop: s.scrollTop, scrollHeight: s.scrollHeight, clientHeight: s.clientHeight, overflowY: cs.overflowY }; s.scrollTop = s.scrollHeight; const after = { scrollTop: s.scrollTop }; const dRect = d.getBoundingClientRect(); const header = d.querySelector(".astryx-dialog-header"); const actions = d.querySelector(".cuckoo-dialog-actions"); const btn = actions && [...actions.querySelectorAll("button")].find((e) => (e.innerText || "").trim().startsWith("确认导入")); const br = btn && btn.getBoundingClientRect(); const ar = actions && actions.getBoundingClientRect(); const hr = header && header.getBoundingClientRect(); const sRect = s.getBoundingClientRect(); const last = [...s.querySelectorAll(".astryx-text")].filter((e) => (e.innerText || "").trim() === "user39@example.test").pop(); const lRect = last && last.getBoundingClientRect(); return { before, after, headerFixed: !!hr && hr.top >= dRect.top - 1, actionsVisible: !!ar && ar.bottom <= dRect.bottom + 1, confirmBtnVisible: !!br && br.bottom <= dRect.bottom + 1 && br.top >= sRect.bottom - 1, lastRowVisible: !!lRect && lRect.top >= sRect.top - 1 && lRect.bottom <= sRect.bottom + 1, dialogH: Math.round(dRect.height), hasPreviewText: d.innerText.includes("可新增 40 个，已存在 0 个") }; })()');
check('导入弹窗（40 条预览）：中间列表出现纵向滚动条，可滚到底部看到最后一个账号', largeImportInfo && largeImportInfo.before.overflowY === 'auto' && largeImportInfo.before.scrollHeight > largeImportInfo.before.clientHeight + 100 && largeImportInfo.after.scrollTop > 0 && largeImportInfo.lastRowVisible === true && largeImportInfo.hasPreviewText === true, JSON.stringify(largeImportInfo && { before: largeImportInfo.before, after: largeImportInfo.after, lastRowVisible: largeImportInfo.lastRowVisible, dialogH: largeImportInfo.dialogH }));
check('导入弹窗（40 条预览）：DialogHeader 与底部按钮固定、确认导入按钮可见', largeImportInfo && largeImportInfo.headerFixed === true && largeImportInfo.actionsVisible === true && largeImportInfo.confirmBtnVisible === true, JSON.stringify(largeImportInfo && { headerFixed: largeImportInfo.headerFixed, actionsVisible: largeImportInfo.actionsVisible, confirmBtnVisible: largeImportInfo.confirmBtnVisible }));
// 关闭导入弹窗，测试密码登录框
await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); const b = d && [...d.querySelectorAll("button")].find((e) => (e.innerText || "").trim() === "关闭"); if (b) b.click(); })()');
await sleep(300);
// 点「添加账号」→ 选第二个登录方式（OAuth with prompts）→ 触发 password prompt
const chooserOpened = await ev('(() => { const btns = [...document.querySelectorAll("button")]; const b = btns.find((e) => (e.innerText || "").trim() === "添加账号"); if (!b) return false; b.click(); return true; })()');
await sleep(400);
const methodPicked = await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); if (!d) return null; const btns = [...d.querySelectorAll("button")]; return { text: d.innerText.slice(0, 500), labels: btns.map((b) => (b.innerText || "").trim()).filter(Boolean) }; })()');
check('添加账号弹窗展示登录方式（含中文 labels 与英文翻译）', chooserOpened === true && methodPicked && methodPicked.labels.some((l) => l.includes('API 密钥')) && methodPicked.labels.some((l) => l.includes('使用 Acme AI 登录')), JSON.stringify(methodPicked));
await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); const b = [...d.querySelectorAll("button")].find((e) => (e.innerText || "").includes("使用 Acme AI 登录")); if (b) b.click(); })()');
await sleep(900);
const pwInfo = await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); if (!d) return null; const inputs = [...d.querySelectorAll("input")]; return { text: d.innerText.slice(0, 700), inputs: inputs.map((i) => ({ type: i.type, placeholder: i.placeholder, value: i.value })) }; })()');
check('password 类型 prompt 渲染为密码输入框', pwInfo && pwInfo.inputs.length === 1 && pwInfo.inputs[0].type === 'password' && pwInfo.text.includes('Password'), JSON.stringify(pwInfo));

// 使用全新页面重新挂载主面板。等目标控件真的可操作再继续，避免把安装或授权中的过渡态当成结果。
async function checkFirstRun() {
  firstRun = true;
  const start = log.length;
  const requests = (path) => log.slice(start).filter((r) => r.path === '/cuckoo/magpie/' + path);
  await send('Page.navigate', { url: 'http://127.0.0.1:' + port + '/?first-run' });
  const until = async (name, fn, ...args) => {
    const expression = '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')';
    for (let i = 0; i < 60; i++) {
      if (await ev(expression)) return;
      await sleep(100);
    }
    throw new Error(name + '，页面：' + await ev('document.body?.innerText.slice(0, 600)'));
  };
  const click = (label, rowText = '') => until('找不到可用按钮「' + label + '」', (name, row) => {
    const buttons = [...document.querySelectorAll('button')].filter((b) => b.innerText.trim() === name &&
      b.getClientRects().length && !b.disabled && b.getAttribute('aria-disabled') !== 'true');
    // 同名「启用」按钮按目标模型所在行定位，避免依赖付费和免费模型的排列次序。
    const button = !row ? buttons[0] : buttons.find((b) => {
      for (let el = b.parentElement; el; el = el.parentElement) {
        if (buttons.some((other) => other !== b && el.contains(other))) return false;
        if (el.innerText.includes(row)) return true;
      }
      return false;
    });
    if (!button) return false;
    button.click();
    return true;
  }, label, rowText);
  const fill = (selector, value) => until('未找到输入框 ' + selector, (sel, input) => {
    const node = document.querySelector(sel);
    if (!node || node.disabled) return false;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(node, input);
    node.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }, selector, value);

  await until('无插件时未自动进入模型接入', () => location.search === '?first-run' &&
    document.body?.innerText.includes('模型接入') && document.body.innerText.includes('你想用哪个服务？'));
  check('空配置直接进入模型接入，未自动安装', !requests('install').length);
  await send('Emulation.setDeviceMetricsOverride', { width: 860, height: 800, deviceScaleFactor: 1, mobile: false });
  await ev('window.__previousScheme = document.documentElement.style.colorScheme; document.documentElement.style.colorScheme = "dark"');
  await fill('input[placeholder="搜索服务名或插件名"]', 'Nimbus');
  await until('市场搜索没有筛出目标服务', () => /nimbus/i.test(document.body.innerText) && !/aurora/i.test(document.body.innerText));
  check('深色窄屏可搜索目标服务，内容列无横向溢出', await ev(`(() => {
    const content = document.querySelector('.astryx-layout-content');
    return innerWidth === 860 && getComputedStyle(document.documentElement).colorScheme === 'dark' &&
      document.documentElement.scrollWidth <= innerWidth && !!content && content.scrollWidth <= content.clientWidth + 1;
  })()`));
  await click('接入');
  await until('安装前缺少来源确认', (pkg) => document.body.innerText.includes(pkg) &&
    document.body.innerText.includes('安装并登录'), nimbus.spec);
  check('确认前未安装、未尝试登录', !requests('install').length && !requests('login/next').length);
  await click('安装并登录');
  await fill('dialog.astryx-dialog input', 'fixture-only');
  await click('提交');
  await until('登录后未显示可启用的免费模型', () => ['选一个模型开始', 'Nimbus Lite', '免费'].every((s) => document.body.innerText.includes(s)));
  check('登录后等待用户选择，不自动启用或测试', !requests('models').length && !requests('test').length && !nimbus.selectedModels.length);
  await click('启用', 'Nimbus Lite');
  await until('成功页缺少实际模型或路由名称', (route) => ['模型已启用', 'Nimbus Lite', route].every((s) => document.body.innerText.includes(s)), routeName);
  const saves = requests('models');
  check('只保存一次，启用明确标记免费的模型，成功页展示实际路由', saves.length === 1 &&
    saves[0].body.provider === nimbus.id && JSON.stringify(saves[0].body.ids) === '["nimbus-lite"]');
  await click('完成');
  await until('完成后未返回已安装列表', () => document.body.innerText.includes('Nimbus AI') &&
    document.body.innerText.includes('已登录') && [...document.querySelectorAll('button')].some((b) => b.innerText.trim() === '详情'));
  const actions = log.slice(start).filter((r) => r.path.startsWith('/cuckoo/magpie/') &&
    /\/(install|login\/[^/]+|models|test)$/.test(r.path)).map((r) => r.path.slice('/cuckoo/magpie/'.length));
  check('完成后返回管理，未重复安装、登录、保存或自动发起测试',
    actions.join(',') === 'install,login/next,login/apikey,models', actions.join(' → '));

  // 接入后继续管理。刷新页面模拟再次进入，只有一个账号正在休息。
  nimbus.accounts.push({ key: 'nimbus#two', label: 'second@example.test', type: 'api', models: [] });
  fresh.rests = { nimbus: { 'nimbus#two': { until: Date.now() + 600000, status: 429, error: 'HTTP 429' } } };
  await send('Page.navigate', { url: 'http://127.0.0.1:' + port + '/?returning' });
  await click('1 个休息中');
  await until('没有定位休息账号', () => {
    const rows = document.querySelectorAll('#cuckoo-detail-panel-accounts .cuckoo-detail-account-item');
    return rows.length === 1 && rows[0].innerText.includes('second@example.test');
  });
  await until('没有显示全部账号的选项', () => {
    const item = [...document.querySelectorAll('[role=radio]')].find(el => el.innerText.includes('全部 2'));
    if (!item) return false;
    item.click();
    return true;
  });
  await until('未恢复完整账号列表', () => document.querySelectorAll('#cuckoo-detail-panel-accounts .cuckoo-detail-account-item').length === 2);
  check('休息中入口直接筛出目标，返回全部账号不改路由', !requests('routing').length);
  await ev('document.getElementById("cuckoo-detail-tab-models").click()');
  await fill('input[placeholder="模型名 / id"]', 'Pro');
  await click('选中结果 1 项');
  await sleep(250);
  check('批量勾选只追加筛选结果', nimbus.selectedModels.length === 2 && nimbus.selectedModels.includes('nimbus-lite'));
  await click('取消结果 1 项');
  await sleep(250);
  check('批量取消不影响筛选外的原有选择', nimbus.selectedModels.join() === 'nimbus-lite' && !requests('test').length);
}
try {
  await checkFirstRun();
} catch (e) {
  check('首次接入流程', false, e.message);
} finally {
  await ev('if ("__previousScheme" in window) { document.documentElement.style.colorScheme = window.__previousScheme; delete window.__previousScheme; }');
  await send('Emulation.clearDeviceMetricsOverride');
}
ws.close();
try { child.kill(); } catch (_) {}
server.close();
await sleep(300);
try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {}
const failed = results.filter((r) => !r.pass);
console.log('\nSUMMARY: ' + (results.length - failed.length) + '/' + results.length + ' passed');
process.exit(failed.length ? 1 : 0);
