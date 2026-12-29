// 真实浏览器验收：启动无头 Chrome（独立临时 user-data-dir），本地 HTTP 服务模拟 DSH 管理页接口，
// 用真实 client/client.js（__ModuleLoader__ 加载）渲染 MagpieAccountBadge 与 MagpieView，CDP 驱动交互。
// 不触碰真实 ~/.dsh / ~/.config/magpie。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { spawn } from 'node:child_process';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
if (!fs.existsSync(path.join(ROOT, 'tmp/acceptance/react-browser.js'))) { console.log('需要先运行 node scripts/acceptance/build-react-browser.mjs 生成验收用 React bundle'); process.exit(2); }
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckoo-accept-ui-'));
const results = [];
function check(name, pass, detail) { results.push({ name, pass: !!pass, detail: detail || '' }); console.log((pass ? 'PASS' : 'FAIL') + ' | ' + name + (detail ? ' | ' + detail : '')); }
const now = Date.now();
const resetAt = new Date(now + 3 * 3600 * 1000).toISOString();
const sessionAccount = {
  ok: true, found: true, provider: 'acme', providerName: 'Acme AI', routing: 'quota',
  account: { key: 'acme', label: 'acme@example.test' },
  accounts: [{ key: 'acme', label: 'acme@example.test', resting: false, until: 0 }], resting: false, rest: null,
  usage: { plan: 'Free', until: '2027-01-31T00:00:00.000Z', balance: '1,234 credits', windows: [
    { name: 'Credits', used: 100, limit: 100, amount: 100, display: '100 / 100', resetsAt: resetAt },
    { name: 'Extra credits', used: 28.9, limit: 375, amount: 108.33, display: '108.33 / 375', resetsAt: resetAt },
    { name: 'Total credits', used: 43.86, limit: 475, amount: 208.33, display: '208.33 / 475', resetsAt: resetAt, aside: true },
    { name: 'deepseek-v4.1-flash tokens (est.)', used: 100, limit: 5e7, amount: 53.2e6, display: '53.2M / ~50M', resetsAt: resetAt, aside: true },
  ] },
};
const providers = [{ id: 'acme', spec: '@fixture/acme-auth', name: 'Acme AI', displayName: 'Acme AI', npm: '@ai-sdk/openai-compatible', api: 'https://example.invalid/v1', methods: [{ index: 0, type: 'api', label: 'API key', labels: { zh: 'API 密钥' }, keyless: false, hasPrompts: false, hasSecretPrompt: false }, { index: 1, type: 'oauth', label: 'Sign in with Acme AI', labels: null, keyless: false, hasPrompts: true, hasSecretPrompt: true }], accounts: [{ key: 'acme', label: 'acme@example.test', type: 'api', models: [{ id: 'acme-fast', name: 'Acme Fast', contextWindow: 128000 }] }], allModels: [{ id: 'acme-fast', name: 'Acme Fast', contextWindow: 128000, maxOutput: 8192, free: true, rate: 0.03, rateWas: 0.1, efforts: [], image: true }], selectedModels: ['acme-fast'], routing: 'quota', usage: true, checkin: false, options: [], optionValues: {} }];
const status = { ok: true, ready: true, error: '', installed: [{ name: '@fixture/acme-auth', version: '1.0.0', spec: '1.0.0', source: 'npm', enabled: true }], loadResults: [{ spec: '@fixture/acme-auth', ok: true }], providers, routes: [{ routeId: 'cuckoo-magpie-acme', providerId: 'acme', account: 'acme', name: 'Acme AI · 账号轮询（额度优先）', modelCount: 1, listError: '' }], rests: {}, drains: {}, quotaPicks: {}, inFlight: {}, pluginUpdates: { checkedAt: now, updates: [], updatable: [] }, marketSource: 'official' };
const usageResp = { ok: true, provider: 'acme', accounts: [{ account: 'acme', label: 'acme@example.test', ok: true, usage: sessionAccount.usage }], at: new Date().toISOString() };
const exportable = { ok: true, providers: [{ id: 'acme', name: 'Acme AI', displayName: 'Acme AI', accounts: [{ key: 'acme', label: 'acme@example.test', type: 'api' }, { key: 'acme#b', label: 'acme-b@example.test', type: 'oauth' }] }], total: 2 };
const exportedContent = JSON.stringify({ format: 'cuckoo-magpie-accounts', version: 1, exportedAt: '2026-12-29T08:00:00.000Z', accounts: [{ provider: 'acme', key: 'acme', credential: { type: 'api', key: 'sk-acme-secret' } }] }, null, 2);
const log = [];
const server = http.createServer((req, res) => {
  let body = ''; req.on('data', (c) => body += c);
  req.on('end', () => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const json = (obj, code = 200) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
    log.push({ method: req.method, path: u.pathname, body: body ? JSON.parse(body) : null });
    if (u.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html); return; }
    if (u.pathname === '/client/client.js') { res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' }); res.end(fs.readFileSync(path.join(ROOT, 'client/client.js'))); return; }
    if (u.pathname === '/react-browser.js') { res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' }); res.end(fs.readFileSync(path.join(ROOT, 'tmp/acceptance/react-browser.js'))); return; }
    if (u.pathname === '/cuckoo/magpie/session-account') { json(sessionAccount); return; }
    if (u.pathname === '/cuckoo/magpie/status') { json(status); return; }
    if (u.pathname === '/cuckoo/magpie/market') { json({ ok: true, items: [], source: 'official' }); return; }
    if (u.pathname === '/cuckoo/magpie/plugin-updates') { json({ ok: true, checkedAt: now, updates: [], updatable: [] }); return; }
    if (u.pathname === '/cuckoo/magpie/accounts/exportable') { json(exportable); return; }
    if (u.pathname === '/cuckoo/magpie/accounts/export') { const keys = (body ? JSON.parse(body) : {}).keys || []; json({ ok: true, fileName: 'cuckoo-magpie-accounts-2026-12-29.json', content: exportedContent, count: keys.length, exportedAt: '2026-12-29T08:00:00.000Z', providers: [] }); return; }
    if (u.pathname === '/cuckoo/magpie/accounts/import-file') { const b = body ? JSON.parse(body) : {}; if (b.preview) json({ ok: true, preview: true, total: 1, selected: 1, imported: 1, existing: 0, ignored: 0, skipped: 0, byProvider: { acme: 1 }, accounts: [{ key: 'acme', provider: 'acme', providerName: 'Acme AI', label: 'acme@example.test', status: 'new' }], missingProviders: [] }); else json({ ok: true, imported: 1, existing: 0, ignored: 0, skipped: 0, byProvider: { acme: 1 }, total: 1, selected: 1, accounts: [{ key: 'acme', provider: 'acme', providerName: 'Acme AI', label: 'acme@example.test', status: 'new' }], missingProviders: [], backupCreated: true }); return; }
    if (u.pathname === '/cuckoo/magpie/usage') { json(usageResp); return; }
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
  '<!doctype html><html><head><meta charset="utf-8"><title>accept</title>',
  '<style>:root{--dsw-alias-tooltip-bg:#1f2430;--dsw-alias-tooltip-label:#fff;--dsw-alias-bg-layer-2:#fff;--dsw-alias-label-primary:#111;--dsw-alias-label-secondary:#333;--dsw-alias-label-tertiary:#666;--dsw-alias-border-l2:rgba(0,0,0,.1);--dsw-alias-interactive-bg-hover:rgba(0,0,0,.05);--dsw-alias-state-success-primary:#22c55e;--dsw-alias-state-warn-primary:#f59e0b;--dsw-alias-state-idle-primary:#9ca3af;--dsw-alias-state-warn-label:#b45309;--dsw-alias-state-error-primary:#dc2626;--dsw-alias-chart-system:#888;--dsw-alias-chart-tools:#a78bfa;--dsw-alias-chart-messages:#60a5fa;--dsw-alias-state-business-primary:#3b82f6} body{margin:0;font-family:system-ui,sans-serif}</style>',
  '</head><body>',
  '<script>window.__ModuleLoader__={load(def){window.__plugin=def;}};</script>',
  '<script src="/react-browser.js"></script>',
  '<script src="/client/client.js"></script>',
  '<script>',
  '  (function(){',
  '    const host = window.__plugin;',
  '    const React = window.React;',
  '    const mod = host.factory((spec) => { if (spec === "react") return window.React; throw new Error("require " + spec); });',
  '    window.__mod = mod;',
  '    const slots = {};',
  '    const ctx = { slots: { inject(name, fn) { fn(); }, register(spec, comp) { slots[spec.name + ":" + (spec.id || spec.key || "")] = comp; } } };',
  '    mod.apply(ctx);',
  '    window.__slots = slots;',
  '    const seat = document.createElement("div"); seat.id = "seat"; seat.style.cssText = "position:fixed;left:0;right:0;bottom:0;height:48px;display:flex;justify-content:flex-end;align-items:center;padding:0 16px;overflow:hidden;will-change:transform;background:#fafafa"; document.body.appendChild(seat);',
  '    const root = document.createElement("div"); root.id = "root"; seat.appendChild(root);',
  '    const badge = slots["conversation.composer.dock:cuckoo-magpie-account"];',
  '    const hostRoot = window.ReactDOMClient.createRoot(root);',
  '    hostRoot.render(React.createElement(badge, { sessionId: "sess-ui" }));',
  '  })();',
  '</script>',
  '</body></html>',
].join('\n');

const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find((p) => fs.existsSync(p)) || '';
if (!chrome) { console.log('SKIP: 未找到 Chrome/Edge，跳过无头浏览器验收（可设 CHROME_PATH）'); process.exit(0); }
const profile = path.join(tmpRoot, 'chrome-profile');
const debugPort = 9300 + Math.floor(Math.random() * 500);
const child = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--remote-debugging-port=' + debugPort, '--user-data-dir=' + profile, '--window-size=1280,800', 'http://127.0.0.1:' + port + '/'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
let chromeLog = ''; child.stderr.on('data', (d) => { chromeLog += String(d); });
async function waitCdp() {
  for (let i = 0; i < 80; i += 1) {
    try { const list = await (await fetch('http://127.0.0.1:' + debugPort + '/json/list')).json(); const page = list.find((t) => t.type === 'page'); if (page) return page; } catch (_) {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('CDP not ready: ' + chromeLog.slice(-500));
}
let page;
try { page = await waitCdp(); } catch (e) { console.log('CHROME_FAIL', e.message); process.exit(2); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
let msgId = 0; const pending = new Map();
ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
const send = (method, params = {}) => new Promise((resolve) => { const id = ++msgId; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expression) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.result && r.result.exceptionDetails) throw new Error('EVAL ' + JSON.stringify(r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description || r.result.exceptionDetails.text)); return r.result && r.result.result ? r.result.result.value : undefined; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.method === 'Runtime.exceptionThrown') console.log('EXC', JSON.stringify(m.params.exceptionDetails.exception && m.params.exceptionDetails.exception.description || m.params.exceptionDetails.text).slice(0, 1200)); });
await send('Page.enable'); await send('Runtime.enable');
for (let i = 0; i < 60; i += 1) { const ready = await ev('!!(window.__mod && document.querySelector(".cuckoo-account-pill"))'); if (ready) break; await sleep(150); }
const hasPill = await ev('!!document.querySelector(".cuckoo-account-pill")');
check('真实 client.js 加载并渲染账号胶囊', hasPill === true, 'pill=' + hasPill);
const pillInfo = await ev('(() => { const p = document.querySelector(".cuckoo-account-pill"); if(!p) return null; const r = p.getBoundingClientRect(); return { text: p.innerText, html: p.innerHTML.slice(0, 300), rect: {x:r.x,y:r.y,w:r.width,h:r.height}, aria: p.getAttribute("aria-label") }; })()');
check('胶囊只显示数值、不显示窗口名/正常文字', pillInfo && pillInfo.text.includes('100 / 100 · 100%') && !pillInfo.text.includes('积分') && !pillInfo.text.includes('正常'), JSON.stringify(pillInfo));
// 悬停 tooltip
await ev('(() => { const p = document.querySelector(".cuckoo-account-pill"); p.dispatchEvent(new MouseEvent("mouseover", {bubbles:true})); })()');
await sleep(220);
const tip = await ev('(() => { const t = document.querySelector("[role=tooltip]"); if(!t) return null; const r = t.getBoundingClientRect(); return { text: t.innerText, parent: t.parentElement && t.parentElement.tagName, rect: {x:r.x,y:r.y,w:r.width,h:r.height}, vis: getComputedStyle(t).visibility }; })()');
const pillRect = pillInfo.rect;
check('悬停 120ms 后出现黑色 tooltip（portal 到 body，位于胶囊上方）', tip && tip.parent === 'BODY' && tip.vis === 'visible' && tip.rect.y + tip.rect.h <= pillRect.y + 1 && tip.text.includes('积分') && tip.text.includes('100 / 100 · 100%'), JSON.stringify(tip));
await ev('(() => { const p = document.querySelector(".cuckoo-account-pill"); p.dispatchEvent(new MouseEvent("mouseout", {bubbles:true, relatedTarget: document.body})); })()');
await sleep(80);
const tipGone = await ev('!document.querySelector("[role=tooltip]")');
check('移开后 tooltip 消失', tipGone === true, '');
// 点击打开详情卡片
await ev('document.querySelector(".cuckoo-account-pill").click()');
await sleep(150);
const card = await ev('(() => { const d = document.querySelector("[role=dialog]"); if(!d) return null; const r = d.getBoundingClientRect(); const inner = d.firstElementChild; const ir = inner ? inner.getBoundingClientRect() : null; return { text: d.innerText, parent: d.parentElement && d.parentElement.tagName, rect: {x:r.x,y:r.y,w:r.width,h:r.height}, card: ir ? {w:ir.width,h:ir.height} : null, scrollH: inner ? inner.scrollHeight : 0, clientH: inner ? inner.clientHeight : 0, expanded: document.querySelector(".cuckoo-account-pill").getAttribute("aria-expanded"), progress: (() => { const pb = d.querySelector("[role=progressbar]"); return pb ? pb.getAttribute("aria-valuenow") : null; })() }; })()');
check('点击胶囊打开白色详情卡片（portal 到 body、带进度条）', card && card.parent === 'BODY' && card.expanded === 'true' && card.progress === '100' && card.text.includes('额度详情') && card.text.includes('acme@example.test') && card.text.includes('套餐：免费版'), JSON.stringify(card));
check('详情卡片无横向溢出且不超出视口', card && card.rect.x >= 0 && card.rect.x + card.rect.w <= 1280 && card.card && card.card.w <= 300.5, 'rect=' + JSON.stringify(card && card.rect) + ' card=' + JSON.stringify(card && card.card));
// Escape 关闭且焦点回胶囊
await ev('document.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", bubbles:true}))');
await sleep(100);
const closed = await ev('(() => ({ open: !!document.querySelector("[role=dialog]"), focused: document.activeElement && document.activeElement.classList.contains("cuckoo-account-pill"), expanded: document.querySelector(".cuckoo-account-pill").getAttribute("aria-expanded") }))()');
check('Escape 关闭详情卡片并把焦点还给胶囊', closed.open === false && closed.focused === true && closed.expanded === 'false', JSON.stringify(closed));
// 再次打开，点外部关闭
await ev('document.querySelector(".cuckoo-account-pill").click()');
await sleep(120);
const opened2 = await ev('!!document.querySelector("[role=dialog]")');
await ev('document.body.dispatchEvent(new PointerEvent("pointerdown", {bubbles:true}))');
await sleep(100);
const closed2 = await ev('!document.querySelector("[role=dialog]")');
check('再次打开后点外部关闭', opened2 === true && closed2 === true, 'opened=' + opened2 + ' closed=' + closed2);
// 页面级：渲染 CuckooPage 的 MagpieView（通过 mod 内部组件不可直接拿，改为重新 apply main slot 渲染 CuckooPage）
// 注意 entry.apply 只注册了 main/sidebar/dock，main 组件内部渲染 CuckooPage；这里直接用 slot 注册的 CuckooHost。
const pageExpr = ['(async () => {', '  const host = window.__plugin;', '  const React = window.React;', '  const slots = {};', '  const ctx = { slots: { inject(name, fn) { fn(); }, register(spec, comp) { slots[spec.name + ":" + (spec.id || spec.key || "")] = comp; } } };', '  const mod = host.factory((spec) => { if (spec === "react") return window.React; throw new Error("require " + spec); });', '  mod.apply(ctx);', '  const main = slots["main:cuckoo"];', '  const div = document.createElement("div"); div.id = "page"; document.body.appendChild(div);', '  const r = window.ReactDOMClient.createRoot(div); r.render(React.createElement(main));', '  await new Promise((res) => setTimeout(res, 1500));', '  const root = document.querySelector(".cuckoo-root");', '  return root ? root.innerText.slice(0, 1500) : "NO_ROOT";', '})()'].join('\n');
const pageRendered = await ev(pageExpr);
check('CuckooPage / MagpieView 真实渲染（无头 Chrome）', typeof pageRendered === 'string' && pageRendered !== 'NO_ROOT', String(pageRendered).replace(/\n+/g, ' | ').slice(0, 500));
ws.close();
try { child.kill(); } catch (_) {}
server.close();
await sleep(300);
try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {}
const failed = results.filter((r) => !r.pass);
console.log('\nSUMMARY: ' + (results.length - failed.length) + '/' + results.length + ' passed');
console.log('REQUESTS: ' + log.map((x) => x.method + ' ' + x.path).join(', ').slice(0, 800));
process.exit(failed.length ? 1 : 0);