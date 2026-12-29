// 隔离验收（三）：真实 MagpieService + 真实 loader-host + 真实 routes + 本地 HTTP，验证账号导出/导入端到端
// （只导出勾选账号、下载文件名/内容、导入预览/确认、只追加缺失、幂等、备份）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckoo-accept-export-'));
process.env.DSH_CUCKOO_DATA = path.join(tmpRoot, 'cuckoo-data');
const home = path.join(tmpRoot, 'home'); fs.mkdirSync(home, { recursive: true });
process.env.HOME = home; process.env.USERPROFILE = home; process.env.XDG_CONFIG_HOME = '';
const results = [];
function check(name, pass, detail) { results.push({ name, pass: !!pass, detail: detail || '' }); console.log((pass ? 'PASS' : 'FAIL') + ' | ' + name + (detail ? ' | ' + detail : '')); }
const imp = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const { MagpieService } = await imp('lib/magpie/service.js');
const { mountMagpieRoutes } = await imp('lib/magpie/routes.js');

const pluginsDir = path.join(process.env.DSH_CUCKOO_DATA, 'magpie', 'plugins');
fs.mkdirSync(pluginsDir, { recursive: true });
const pkgDir = path.join(pluginsDir, 'node_modules', '@fixture', 'acme-auth');
fs.mkdirSync(pkgDir, { recursive: true });
fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: '@fixture/acme-auth', version: '1.0.0', type: 'module', main: './index.mjs' }));
fs.writeFileSync(path.join(pkgDir, 'index.mjs'), [
  'export default async function fixture() { return {',
  '  config(c) { c.provider ??= {}; c.provider["acme"] = { name: "Acme AI", npm: "@ai-sdk/openai-compatible", api: "https://example.invalid/v1", models: { "acme-fast": { name: "Acme Fast", free: true, rate: "x0.03" } } }; },',
  '  provider: { id: "acme", async models() { return { "acme-fast": { name: "Acme Fast" } }; } },',
  '  auth: { provider: "acme", methods: [{ type: "api", label: "API key" }], async loader(getAuth) { const a = await getAuth(); return { baseURL: "https://example.invalid/v1", apiKey: a && a.key || "k" }; } },',
  '}; }',
].join('\n'));
fs.writeFileSync(path.join(pluginsDir, 'package.json'), JSON.stringify({ name: 'dsh-cuckoo-magpie-plugins', private: true, dependencies: { '@fixture/acme-auth': '1.0.0' } }));
const authPath = path.join(process.env.DSH_CUCKOO_DATA, 'magpie', 'auth.json');
const initialAuth = {
  acme: { type: 'api', key: 'sk-acme-secret' },
  'acme#second': { type: 'oauth', access: 'access-second', refresh: 'refresh-second', expires: 9999999999999, accountId: 'acct-second', uid: 'uid-second', tokenType: 'Bearer', domain: 'example.invalid' },
  'acme#local-only': { type: 'api', key: 'sk-local-only' },
};
fs.writeFileSync(authPath, JSON.stringify(initialAuth, null, 2));
const prefsPath = path.join(process.env.DSH_CUCKOO_DATA, 'magpie', 'prefs.json');
fs.writeFileSync(prefsPath, JSON.stringify({ modelSelection: { acme: ['acme-fast'] } }));

const service = new MagpieService({ get: () => null });
await service.start();
await service.refresh();
const st = service.status();
check('真实 service 就绪并加载 provider 与 3 个账号', st.ready === true && st.providers.some((p) => p.id === 'acme' && p.accounts.length === 3), 'ready=' + st.ready + ' providers=' + st.providers.map((p) => p.id + ':' + p.accounts.length).join(','));

const routes = new Map();
mountMagpieRoutes((route, fn) => routes.set(route, fn), async (req) => { let raw = ''; for await (const c of req) raw += c; return raw ? JSON.parse(raw) : {}; }, (res, status, body) => { res.statusCode = status; res.setHeader('content-type', 'application/json; charset=utf-8'); res.end(JSON.stringify(body)); }, () => service);
const server = http.createServer((req, res) => { const fn = routes.get(new URL(req.url, 'http://x').pathname); if (!fn) { res.statusCode = 404; res.end('no route'); return; } fn(req, res); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + server.address().port;
const get = async (p) => (await fetch(base + p)).json();
const post = async (p, body) => (await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) })).json();

// 1) 可导出清单只含元数据
const list = await get('/cuckoo/magpie/accounts/exportable');
const listStr = JSON.stringify(list);
check('exportable 只含元数据（不含凭据）', list.ok === true && list.total === 3 && !listStr.includes('sk-acme-secret') && !listStr.includes('access-second') && !listStr.includes('refresh-second') && list.providers[0].accounts.length === 3, 'total=' + list.total);

// 2) 导出勾选的两个账号（acme#second 与 acme#local-only），不含未勾选的 acme
const exported = await post('/cuckoo/magpie/accounts/export', { keys: ['acme#second', 'acme#local-only'] });
check('导出只含勾选账号、文件名/内容格式正确', exported.ok === true && exported.count === 2 && exported.fileName === 'cuckoo-magpie-accounts-' + new Date().toISOString().slice(0, 10) + '.json', 'file=' + exported.fileName + ' count=' + exported.count);
const expObj = JSON.parse(exported.content);
const exportedKeys = expObj.accounts.map((a) => a.key).sort();
check('未勾选账号（acme / sk-acme-secret）绝不出现在导出内容', JSON.stringify(exportedKeys) === JSON.stringify(['acme#local-only', 'acme#second']) && !exported.content.includes('sk-acme-secret'), 'keys=' + exportedKeys.join(','));
check('oauth 全字段保留（access/refresh/accountId/uid/domain/tokenType）', (() => { const c = expObj.accounts.find((a) => a.key === 'acme#second').credential; return c.access === 'access-second' && c.refresh === 'refresh-second' && c.accountId === 'acct-second' && c.uid === 'uid-second' && c.domain === 'example.invalid' && c.tokenType === 'Bearer' && c.expires === 9999999999999; })());
check('导出格式元信息完整', expObj.format === 'cuckoo-magpie-accounts' && expObj.version === 1 && expObj.source === 'dsh-cuckoo' && !!expObj.exportedAt && expObj.accounts.every((a) => a.provider === 'acme' && a.providerName === 'Acme AI'), 'format=' + expObj.format + ' version=' + expObj.version);

// 3) 从导出文件导入到另一台机器的隔离 auth.json：只追加缺失、不覆盖已有令牌、幂等
const targetDir = path.join(tmpRoot, 'other-machine'); fs.mkdirSync(targetDir, { recursive: true });
const targetAuth = path.join(targetDir, 'auth.json');
const targetInitial = { 'acme#second': { type: 'oauth', access: 'LOCAL-access-keep', refresh: 'LOCAL-refresh-keep', expires: 1, accountId: 'acct-second', uid: 'uid-second' } };
fs.writeFileSync(targetAuth, JSON.stringify(targetInitial, null, 2));
// 通过真实 loader-host 的 importAccountsFile 落盘（service.importMagpieAccountsFile 走 host.request）
// 直接把 service 的 authPath 指向隔离目标？loader-host 的 authPath 来自 load 参数，这里是同一份隔离数据目录；为模拟另一台电脑，用独立 loader-host 进程 + 独立 authPath。
const { MagpieHost } = await imp('lib/magpie/host.js');
const host2 = new MagpieHost({ cwd: targetDir, onLog: () => {} });
await host2.start();
await host2.request('load', { authPath: targetAuth, directory: targetDir, plugins: [] }, 30000);
const preview = await host2.request('importAccountsFile', { text: exported.content, loadedProviders: [], dryRun: true }, 30000);
check('导入预览：acme#second 已存在（保留本地令牌）、acme#local-only 新增；不写盘', preview.ok === true && preview.preview === true && preview.imported === 1 && preview.existing === 1 && JSON.stringify(preview).includes('access-second') === false, JSON.stringify({ imported: preview.imported, existing: preview.existing }));
check('预览不写盘', fs.readFileSync(targetAuth, 'utf8') === JSON.stringify(targetInitial, null, 2));
const beforeConfirm = fs.readFileSync(targetAuth, 'utf8');
const first = await host2.request('importAccountsFile', { text: exported.content, loadedProviders: [] }, 30000);
const afterFirst = JSON.parse(fs.readFileSync(targetAuth, 'utf8'));
const backups = fs.readdirSync(targetDir).filter((f) => f.startsWith('auth.json.bak-magpie-export-import-'));
check('确认导入：只追加缺失账号、备份原文件、不覆盖已有令牌', first.ok === true && first.imported === 1 && first.existing === 1 && first.backupCreated === true && backups.length === 1 && afterFirst['acme#second'].access === 'LOCAL-access-keep' && afterFirst['acme#local-only'].key === 'sk-local-only' && JSON.stringify(first).includes('access-second') === false, JSON.stringify({ imported: first.imported, existing: first.existing, backups: backups.length }));
const second = await host2.request('importAccountsFile', { text: exported.content, loadedProviders: [] }, 30000);
const backupsAfterSecond = fs.readdirSync(targetDir).filter((f) => f.startsWith('auth.json.bak-magpie-export-import-'));
check('重复导入幂等：0 新增、不写盘、不再备份', second.ok === true && second.imported === 0 && second.existing === 2 && second.backupCreated === false && backupsAfterSecond.length === 1 && fs.readFileSync(targetAuth, 'utf8') === JSON.stringify(afterFirst, null, 2), JSON.stringify({ imported: second.imported, existing: second.existing, backups: backupsAfterSecond.length }));

// 4) 通过 service 路由的导入预览/确认（同一数据目录内）
const svcPreview = await post('/cuckoo/magpie/accounts/import-file', { text: exported.content, preview: true });
check('service 路由预览：只返回计数与元数据、不含凭据', svcPreview.ok === true && svcPreview.preview === true && JSON.stringify(svcPreview).includes('access-second') === false && JSON.stringify(svcPreview).includes('sk-local-only') === false, JSON.stringify({ imported: svcPreview.imported, existing: svcPreview.existing }));
const svcConfirm = await post('/cuckoo/magpie/accounts/import-file', { text: exported.content, preview: false });
check('service 路由确认：本机已存在的 acme#second 保留原令牌、acme#local-only 保留', svcConfirm.ok === true && svcConfirm.imported === 0 && svcConfirm.existing === 2, JSON.stringify({ imported: svcConfirm.imported, existing: svcConfirm.existing }));

await host2.stop();
server.close(); service.dispose();
try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {}
const failed = results.filter((r) => !r.pass);
console.log('\nSUMMARY: ' + (results.length - failed.length) + '/' + results.length + ' passed');
process.exit(failed.length ? 1 : 0);