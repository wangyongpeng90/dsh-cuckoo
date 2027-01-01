// 真实浏览器验收：Magpie「不会用？问 AI」入口（新建独立对话 + 只为该会话启用工具 + 预填提问不自动发送）；
// 确认不再有 /cuckoo/magpie/ui-nav 轮询与自动跳转。
// 使用真实 client/client.js，无头 Chrome + 本地 mock 路由；不触碰真实 ~/.dsh / ~/.config/magpie。
// 见 docs/requirements/270101-vn587t-magpie-ai-guide.md。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { spawn } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
if (!fs.existsSync(path.join(ROOT, 'tmp/acceptance/react-browser.js'))) {
  console.log('需要先运行 node scripts/acceptance/build-react-browser.mjs 生成验收用 React bundle');
  process.exit(2);
}

const results = [];
function check(name, pass, detail) {
  results.push({ name, pass: !!pass, detail: detail || '' });
  console.log((pass ? 'PASS' : 'FAIL') + ' | ' + name + (detail ? ' | ' + detail : ''));
}

const now = Date.now();
const acme = {
  id: 'acme', spec: '@fixture/acme-auth', name: 'Acme AI', displayName: 'Acme AI',
  npm: '@ai-sdk/openai-compatible', api: 'https://example.invalid/v1',
  methods: [{ index: 0, type: 'api', label: 'API key', labels: { zh: 'API 密钥' }, keyless: false, hasPrompts: false, hasSecretPrompt: false }],
  accounts: [{ key: 'acme', label: 'acme@example.test', type: 'api', models: [{ id: 'acme-fast', name: 'Acme Fast', contextWindow: 128000 }] }],
  allModels: [{ id: 'acme-fast', name: 'Acme Fast', contextWindow: 128000, free: true }, { id: 'acme-pro', name: 'Acme Pro', contextWindow: 200000, free: false }],
  selectedModels: ['acme-fast'], routing: 'quota', quotaLimit: 80, usage: true, checkin: false, options: [{ key: 'region', label: '区域', labels: { zh: '区域' } }], optionValues: { region: 'auto' },
};
const status = {
  ok: true, ready: true, error: '',
  installed: [{ name: '@fixture/acme-auth', version: '1.0.0', spec: '@fixture/acme-auth', source: 'npm', enabled: true }],
  loadResults: [{ spec: '@fixture/acme-auth', ok: true }],
  providers: [acme],
  routes: [{ routeId: 'cuckoo-magpie-acme', providerId: 'acme', account: 'acme', name: 'Acme AI · 账号轮询（额度优先）', modelCount: 1, listError: '' }],
  rests: {}, drains: {}, quotaPicks: {}, inFlight: {}, activeUse: {}, recentSessions: {}, recentSessionWindowMs: 5 * 60 * 1000,
  pluginUpdates: { checkedAt: now, updates: [], updatable: [] }, marketSource: 'official',
};

const aiSessionCalls = [];
let aiSessionReply = { ok: true, armed: true, tools: 17 };
const log = [];

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => body += c);
  req.on('end', () => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const json = (obj, code = 200) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
    log.push({ method: req.method, path: u.pathname, body: body ? JSON.parse(body) : null });
    if (u.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html); return; }
    if (u.pathname === '/react-browser.js') { res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' }); res.end(fs.readFileSync(path.join(ROOT, 'tmp/acceptance/react-browser.js'))); return; }
    if (u.pathname === '/client/client.js') { res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' }); res.end(fs.readFileSync(path.join(ROOT, 'client/client.js'))); return; }
    if (u.pathname === '/cuckoo/magpie/ai-session') {
      const b = body ? JSON.parse(body) : {};
      aiSessionCalls.push(b);
      json({ ...aiSessionReply, ...(b.sessionId ? {} : { ok: false, error: '缺少 sessionId' }) });
      return;
    }
    if (u.pathname === '/cuckoo/magpie/status') { json(status); return; }
    if (u.pathname === '/cuckoo/magpie/market') { json({ ok: true, items: [], source: 'official' }); return; }
    if (u.pathname === '/cuckoo/magpie/plugin-updates') { json({ ok: true, checkedAt: now, updates: [], updatable: [] }); return; }
    if (u.pathname === '/cuckoo/magpie/usage') {
      json({ ok: true, provider: 'acme', accounts: [{ account: 'acme', label: 'acme@example.test', ok: true, usage: { windows: [{ name: 'Credits', used: 10, limit: 100, display: '10 / 100' }] } }], at: new Date().toISOString(), lastRefreshAt: new Date().toISOString(), cached: true, refreshed: false });
      return;
    }
    if (u.pathname === '/cuckoo/status') { json({ ok: true, flow: { step: 'idle', message: '' }, accounts: [], models: [], gateways: [], update: { current: '0.0.22', latest: '0.0.22' } }); return; }
    if (u.pathname === '/cuckoo/prompt-sections') { json({ sections: [] }); return; }
    if (u.pathname === '/cuckoo/section-policy') { json({ policy: {} }); return; }
    if (u.pathname === '/cuckoo/scenario') { json({ text: '' }); return; }
    json({ ok: false, error: 'not mocked: ' + u.pathname }, 404);
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const html = [
  '<!doctype html><html><head><meta charset="utf-8"><title>accept-magpie-ai</title>',
  '<style>html,body,#root{height:100%;margin:0} .cuckoo-root{height:100%}</style>',
  '</head><body>',
  '<script>window.__ModuleLoader__={load(def){window.__plugin=def;}};</script>',
  '<script src="/react-browser.js"></script>',
  '<script src="/client/client.js"></script>',
  '<script>',
  '  (function(){',
  '    const mod = window.__plugin.factory((spec) => { if (spec === "react") return window.React; throw new Error("require " + spec); });',
  '    const slots = {};',
  '    const harness = window.__harness = { panelCalls: [], creates: [], opens: [], inits: [], submits: [], focuses: [], sessionId: "sess-old", drafts: {} };',
  '    const shellFor = (id) => ({',
  '      get snapshot() { return { phase: "plain", draft: harness.drafts[id] || "" }; },',
  '      requestDraftInitialization: (options) => { harness.inits.push({ id, options }); if (options.whenDraftExists === "replace") harness.drafts[id] = options.prompt || ""; return "applied"; },',
  '      focus: () => { harness.focuses.push(id); },',
  '      actions: {',
  '        setDraft: (text) => { harness.drafts[id] = text; },',
  '        submit: () => { harness.submits.push({ id, text: harness.drafts[id] || "" }); },',
  '      },',
  '    });',
  '    const conversation = { input: { shell: (id) => { if (!id) throw new Error("no session"); return shellFor(id); } } };',
  '    const uiWorkspace = {',
  '      selection: { getSnapshot: () => ({ sessionId: harness.sessionId }) },',
  '      openSession: (id) => { harness.opens.push(id); harness.sessionId = id; },',
  '    };',
  '    const sessions = {',
  '      list: { getSnapshot: () => ({ current: harness.sessionId }) },',
  '      create: async (opts) => { harness.creates.push(opts); return "sess-ai-" + (harness.creates.length); },',
  '    };',
  '    const workspaces = { list: { getSnapshot: () => ({ items: [{ workspaceId: "ws-1", sessionIds: ["sess-old"] }] }) } };',
  '    const ctx = {',
  '      slots: { inject(name, fn) { fn(); }, register(spec, comp) { slots[spec.name + ":" + (spec.id || spec.key || "")] = comp; } },',
  '      layout: { selectPanel: (id) => { harness.panelCalls.push(id); } },',
  '      inject: (deps, cb) => {',
  '        const host = {};',
  '        if (deps.includes("conversation")) host.conversation = conversation;',
  '        if (deps.includes("uiWorkspace")) host.uiWorkspace = uiWorkspace;',
  '        if (deps.includes("sessions")) host.sessions = sessions;',
  '        if (deps.includes("workspaces")) host.workspaces = workspaces;',
  '        return cb(host);',
  '      },',
  '    };',
  '    mod.apply(ctx);',
  '    const root = document.createElement("div"); root.id = "root"; document.body.appendChild(root);',
  '    const main = slots["main:cuckoo"];',
  '    const r = window.ReactDOMClient.createRoot(root);',
  '    r.render(window.React.createElement(main));',
  '  })();',
  '</script>',
  '</body></html>',
].join('\n');

const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find((p) => fs.existsSync(p));
if (!chrome) { console.log('SKIP: 未找到 Chrome/Edge，跳过无头浏览器验收（可设 CHROME_PATH）'); process.exit(0); }
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckoo-accept-ai-'));
const debugPort = 9800 + Math.floor(Math.random() * 500);
const child = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--remote-debugging-port=' + debugPort, '--user-data-dir=' + path.join(tmpRoot, 'profile'), 'about:blank'], { stdio: 'ignore' });
async function waitCdp() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const list = await (await fetch('http://127.0.0.1:' + debugPort + '/json/list')).json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page;
    } catch (_) { /* retry */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Chrome CDP 未就绪');
}
const page = await waitCdp();
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
const send = (method, params = {}) => new Promise((resolve) => { const i = ++id; pend.set(i, resolve); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.result && r.result.exceptionDetails) throw new Error('EVAL ' + JSON.stringify(r.result.exceptionDetails).slice(0, 500));
  return r.result && r.result.result ? r.result.result.value : undefined;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (name, fn, timeoutMs = 8000) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await ev('(' + fn.toString() + ')()');
    if (value) return value;
    if (Date.now() > deadline) throw new Error(name + '，页面：' + await ev('document.body?.innerText.slice(0, 500)'));
    await sleep(120);
  }
};
await send('Page.enable');
await send('Runtime.enable');
await send('Page.navigate', { url: 'http://127.0.0.1:' + port + '/' });
for (let i = 0; i < 80; i += 1) { if (await ev('!!document.querySelector(".cuckoo-root")')) break; await sleep(150); }
await sleep(900);

try {
  // 1. 首次进入已安装页：页头有「不会用？问 AI」主按钮（大号实心强调色）
  await until('首次进入未落在已安装页', () => document.body.innerText.includes('已安装插件') && document.body.innerText.includes('Acme AI'));
  const header = await ev('(() => { const btn = [...document.querySelectorAll("button")].find((b) => (b.innerText || "").trim() === "不会用？问 AI"); return btn ? { found: true, text: document.querySelector(".cuckoo-page-head")?.innerText.slice(0, 200) || "" } : { found: false }; })()');
  check('已安装页头出现「不会用？问 AI」按钮', header && header.found === true && header.text.includes('不会用？问 AI'), JSON.stringify(header));
  await sleep(1500);
  check('客户端不再请求 /cuckoo/magpie/ui-nav（无自动导航轮询）', !log.some((x) => x.path === '/cuckoo/magpie/ui-nav'), 'requests=' + log.filter((x) => x.path.startsWith('/cuckoo/magpie/')).map((x) => x.path).join(','));

  // 2. 点击「不会用？问 AI」打开弹窗：快捷问题 + 输入框 + 「在新对话中打开」按钮
  await ev('(() => { const btn = [...document.querySelectorAll("button")].find((b) => (b.innerText || "").trim() === "不会用？问 AI"); btn.click(); })()');
  const dialogOpened = await until('「不会用？问 AI」弹窗未打开', () => {
    const d = document.querySelector('dialog.astryx-dialog');
    if (!d) return null;
    return { text: d.innerText.slice(0, 700), buttons: [...d.querySelectorAll('button')].map((b) => (b.innerText || '').trim()).filter(Boolean) };
  });
  check('弹窗包含「不会用？问 AI 关于 Magpie」标题、快捷问题与「在新对话中打开」按钮', dialogOpened && dialogOpened.text.includes('不会用？问 AI 关于 Magpie') && dialogOpened.text.includes('怎么接入一个新服务？') && dialogOpened.text.includes('账号为什么在休息中？') && dialogOpened.buttons.includes('在新对话中打开'), JSON.stringify(dialogOpened).slice(0, 300));
  check('弹窗说明会新建对话、不常驻', dialogOpened.text.includes('全新的对话') && dialogOpened.text.includes('点发送即可') && dialogOpened.text.includes('其它对话不受影响'), dialogOpened.text.replace(/\n/g, ' | ').slice(0, 260));

  // 3. 点快捷问题填入弹窗输入框，再点「在新对话中打开」：新建会话 → 只为新会话启用工具 → 打开新会话 → 把提问写进输入框并聚焦；不自动发送、不复用旧会话
  await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); const b = [...d.querySelectorAll("button")].find((x) => (x.innerText || "").trim() === "账号为什么在休息中？怎么恢复？"); b.click(); })()');
  await sleep(200);
  const filled = await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); const t = d.querySelector("textarea"); return t ? t.value : ""; })()');
  check('点快捷问题把问题填入输入框', filled === '账号为什么在休息中？怎么恢复？', String(filled));
  await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); const b = [...d.querySelectorAll("button")].find((x) => (x.innerText || "").trim() === "在新对话中打开"); b.click(); })()');
  const opened = await until('没有新建会话并填好提问', () => {
    const h = window.__harness;
    return h.inits.length ? { creates: h.creates.slice(), opens: h.opens.slice(), inits: h.inits.slice(), focuses: h.focuses.slice(), submits: h.submits.slice(), panelCalls: h.panelCalls.slice() } : null;
  });
  check('新建独立会话并打开（沿用当前工作区），不复用当前会话', opened.creates.length === 1 && opened.creates[0].workspaceId === 'ws-1' && opened.opens.length === 1 && opened.opens[0] === 'sess-ai-1', JSON.stringify({ creates: opened.creates, opens: opened.opens }));
  check('只为新会话启用 Magpie 工具', aiSessionCalls.length === 1 && aiSessionCalls[0].sessionId === 'sess-ai-1', JSON.stringify(aiSessionCalls));
  const init = opened.inits[0];
  const prompt = (init && init.options && init.options.prompt) || '';
  check('把写好的提问填进新对话输入框（替换草稿），不自动发送', init && init.id === 'sess-ai-1' && init.options.whenDraftExists === 'replace' && prompt.includes('账号为什么在休息中？怎么恢复？') && opened.submits.length === 0, 'inits=' + opened.inits.length + ' submits=' + opened.submits.length);
  check('提问附带指南、写操作直接执行、登录链接与不索要凭据规则', prompt.includes('【dsh-cuckoo · Magpie 使用助手】请帮我处理这个 Magpie 问题：') && prompt.includes('magpie_guide') && prompt.includes('docs/magpie-guide.md') && prompt.includes('magpie_login_start') && prompt.includes('直接调用') && prompt.includes('侧栏浏览器') && prompt.includes('不要向我索要密码'), prompt.slice(0, 320).replace(/\n/g, ' / '));
  check('新会话输入框获得焦点', opened.focuses.length === 1 && opened.focuses[0] === 'sess-ai-1', JSON.stringify(opened.focuses));
  check('打开新对话后切回对话主面板（layout.selectPanel(null)）', opened.panelCalls.includes(null), JSON.stringify(opened.panelCalls));
  const feedback = await until('弹窗未显示已打开反馈', () => {
    const d = document.querySelector('dialog.astryx-dialog');
    const text = d ? d.innerText : '';
    return text.includes('已打开新对话') ? text.slice(0, 400) : null;
  });
  check('弹窗显示已在新对话中填好提问的反馈', feedback.includes('已打开新对话') && feedback.includes('点击发送即可'), feedback.replace(/\n/g, ' | ').slice(0, 260));
  await ev('(() => { const d = document.querySelector("dialog.astryx-dialog"); const b = [...d.querySelectorAll("button")].find((x) => (x.innerText || "").trim() === "关闭"); if (b) b.click(); })()');
  await sleep(300);
  check('关闭后弹窗从 DOM 移除（不再多占一个 dialog 节点）', await ev('document.querySelectorAll("dialog.astryx-dialog").length === 0'));

  // 4. 不自动跳转：宿主不再下发导航信号，客户端也不监听 /cuckoo 命令去切页；页面保持在当前视图（不会自动打开服务商详情或切换子页）
  await sleep(1800);
  const afterOpen = await ev('(() => { const h = window.__harness; return { dialogs: document.querySelectorAll("dialog.astryx-dialog").length, creates: h.creates.length, opens: h.opens.slice(), inits: h.inits.length, submits: h.submits.length, bodyHasInstalled: document.body.innerText.includes("已安装插件") }; })()');
  check('打开新对话后不再自动切换管理页视图/弹详情', afterOpen.dialogs === 0 && afterOpen.bodyHasInstalled === true && afterOpen.creates === 1 && afterOpen.opens.length === 1, JSON.stringify(afterOpen));
  check('全程未请求 /cuckoo/magpie/ui-nav', !log.some((x) => x.path === '/cuckoo/magpie/ui-nav'));
  check('仅新会话启用工具一次（tools=17）', aiSessionCalls.length === 1 && aiSessionReply.tools === 17, JSON.stringify(aiSessionCalls));
} catch (e) {
  check('Magpie AI 引导验收', false, e.message);
} finally {
  ws.close();
  try { child.kill(); } catch (_) { /* ignore */ }
  server.close();
  await sleep(300);
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) { /* ignore */ }
}
const failed = results.filter((r) => !r.pass);
console.log('\nSUMMARY: ' + (results.length - failed.length) + '/' + results.length + ' passed');
process.exit(failed.length ? 1 : 0);
