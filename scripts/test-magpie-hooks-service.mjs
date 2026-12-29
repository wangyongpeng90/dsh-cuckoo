// service 层通用 hook 回归测试（见 docs/requirements/261229-h00k5x-magpie-hooks-compat.md）：
// 后台续期排程（keepSignedIn）、用量卡按钮（auth.action）、从文件导入账号（auth.import）、
// 签到 action_required 当天不自动重试、filtersModels/placement 选项透传。
// 不启动加载器子进程、不访问网络：用临时 DSH_CUCKOO_DATA + 假 host 请求。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckoo-hooks-service-'));
process.env.DSH_CUCKOO_DATA = dataDir;
const { MagpieService } = await import('../lib/magpie/service.js');
const { authPath, writeAuth, readAuth, writeCheckinState, readCheckinState } = await import('../lib/magpie/store.js');

function makeService(providers, respond) {
  const svc = new MagpieService({});
  svc.snapshot = { providers: {}, routes: {} };
  svc.snapshot.providers = Object.fromEntries((providers || []).map((p) => [p.id, p]));
  svc.host = { request: async (method, params) => respond(method, params) };
  return svc;
}
const now = Date.now();

/* ---------- 1. 后台续期排程与一轮执行 ---------- */
{
  const oauth = (refresh, expires) => ({ type: 'oauth', refresh, access: 'a-' + refresh, expires });
  const auth = {
    acme: oauth('r-due', now - 1000),
    'acme#far': oauth('r-far', now + 3600e3),
    'acme#api': { type: 'api', key: 'k', expires: now - 1000 },
    nokeep: oauth('r-nk', now - 1000),
    norenew: oauth('r-nr', now - 1000),
  };
  writeAuth(auth);
  const providers = [
    { id: 'acme', renews: true, renewLead: 60000, accounts: ['acme', 'acme#far', 'acme#api'].map((key) => ({ key })) },
    { id: 'nokeep', renews: false, renewLead: 0, accounts: [{ key: 'nokeep' }] },
    { id: 'norenew', renews: false, renewLead: 0, accounts: [{ key: 'norenew' }] },
  ];
  const calls = [];
  const svc = makeService(providers, (method, params) => {
    calls.push({ method, params });
    if (method === 'keepSignedIn') {
      if (params.account === 'acme') return { due: true, renewed: true, waiting: false, gone: false, error: '' };
      return { due: true, renewed: false, waiting: false, gone: false, error: 'boom' };
    }
    return null;
  });
  const out = await svc.runKeepAlive();
  assert.equal(out.ok, true);
  assert.equal(out.renewed, 1);
  assert.equal(calls.filter((c) => c.method === 'keepSignedIn').length, 1, '只有 keepsAlive 且到期的 oauth 账号被续期');
  assert.equal(calls[0].params.provider, 'acme');
  assert.equal(calls[0].params.account, 'acme');
  // 失败记录进入退避：再次 runKeepAlive 不会立刻重试同一账号
  svc.renewFailed.set('acme', { secret: 'r-due', at: Date.now(), n: 1, gone: false });
  calls.length = 0;
  // acme 的凭据已在假续期里不变（r-due），退避中 → 不调用
  const out2 = await svc.runKeepAlive();
  assert.equal(out2.renewed, 0);
  assert.equal(calls.length, 0, '退避中的账号不再调用 keepSignedIn');
  // gone 的账号不再调用
  svc.renewFailed.set('acme', { secret: 'r-due', at: Date.now() - 10 * 3600e3, n: 1, gone: true });
  calls.length = 0;
  await svc.runKeepAlive();
  assert.equal(calls.length, 0, 'gone 的账号不再自动续期');
  // 凭据变化（重新登录）：退避/ gone 失效，重新续期
  writeAuth({ ...auth, acme: oauth('r-new', now - 1000) });
  calls.length = 0;
  const out3 = await svc.runKeepAlive();
  assert.equal(out3.renewed, 1, '凭据换新后重新按到期时间续期');
  assert.equal(calls.filter((c) => c.method === 'keepSignedIn')[0].params.account, 'acme');
  svc.dispose();
}

/* ---------- 2. scheduleKeepAlive：受管计时器 + dispose 后清理 ---------- */
{
  writeAuth({ acme: { type: 'oauth', refresh: 'r', access: 'a', expires: Date.now() + 120000 } });
  const svc = makeService([{ id: 'acme', renews: true, renewLead: 60000, accounts: [{ key: 'acme' }] }], () => null);
  svc.scheduleKeepAlive(0);
  assert.ok(svc.renewTimer, '有即将到期的账号时排程一个受管计时器');
  assert.ok(svc._timers.has(svc.renewTimer), '计时器句柄在 _timers 里（safeTimer 管理）');
  assert.ok(svc.renewAt > Date.now() && svc.renewAt <= Date.now() + 61000, 'renewAt 为到期时间');
  svc.dispose();
  assert.equal(svc._timers.size, 0, 'dispose 清理所有受管计时器');
  assert.equal(svc.renewTimer, null);
  // 没有 keepsAlive 账号：不排程
  writeAuth({ acme: { type: 'oauth', refresh: 'r', access: 'a', expires: Date.now() + 120000 } });
  const svc2 = makeService([{ id: 'acme', renews: false, renewLead: 0, accounts: [{ key: 'acme' }] }], () => null);
  svc2.scheduleKeepAlive(0);
  assert.equal(svc2.renewTimer, null, '没有需要续期的账号不空转排程');
  svc2.dispose();
}

/* ---------- 3. usageAction：执行按钮 + 重读用量缓存 ---------- */
{
  const calls = [];
  const svc = makeService([{ id: 'acme', actions: true, accounts: [{ key: 'acme' }] }], (method, params) => {
    calls.push({ method, params });
    if (method === 'action') {
      if (params.id === 'claim') return { ok: true, message: 'Claimed', messages: { zh: '已领取' }, url: 'https://acme.test/claim' };
      return { ok: false, error: '这个账号的用量卡上没有这个按钮：' + params.id };
    }
    if (method === 'usage') return { ok: true, usage: { plan: 'Pro', windows: [] } };
    return null;
  });
  const ok = await svc.usageAction('acme', 'acme', 'claim');
  assert.equal(ok.ok, true);
  assert.equal(ok.message, 'Claimed');
  assert.deepEqual(ok.messages, { zh: '已领取' });
  assert.equal(ok.url, 'https://acme.test/claim');
  assert.deepEqual(calls.map((c) => c.method), ['action', 'usage'], '按钮执行后重读用量');
  assert.equal(svc.cachedUsage('acme', 'acme').plan, 'Pro', '用量缓存被刷新');
  const bad = await svc.usageAction('acme', 'acme', 'nope');
  assert.equal(bad.ok, false);
  assert.match(bad.error, /没有这个按钮/);
  const noAction = await svc.usageAction('acme', 'acme', 'claim');
  assert.equal(noAction.ok, true);
  const svcNo = makeService([{ id: 'plain', actions: false, accounts: [{ key: 'plain' }] }], () => null);
  assert.equal((await svcNo.usageAction('plain', 'plain', 'claim')).ok, false, '没有 auth.action 的 provider 直接拒绝');
  assert.equal((await svc.usageAction('ghost', 'ghost', 'claim')).ok, false);
  svc.dispose(); svcNo.dispose();
}

/* ---------- 4. providerCalls / importProviderAccounts ---------- */
{
  const calls = [];
  const svc = makeService([
    { id: 'acme', calls: true, importable: true, accounts: [{ key: 'acme' }] },
    { id: 'plain', calls: false, importable: false, accounts: [{ key: 'plain' }] },
  ], async (method, params) => {
    calls.push({ method, params });
    if (method === 'calls') return { ok: true, calls: [{ rid: 'r1', t: 1700000000000, model: 'm', in: 1, out: 2, cache_read: 0, cache_write: 0, cost: null, session: '', own: true }] };
    if (method === 'import') return { ok: true, results: [{ status: 'added', user: 'u1', account: 'acme#x' }, { status: 'failed', user: 'u2', error: 'bad' }] };
    return null;
  });
  const got = await svc.providerCalls('acme', 'acme', 123);
  assert.equal(got.ok, true);
  assert.equal(got.calls.length, 1);
  assert.equal(calls[0].params.since, 123);
  assert.equal((await svc.providerCalls('plain', 'plain')).ok, false, '没有 auth.calls 的 provider 拒绝');
  assert.equal((await svc.providerCalls('ghost', 'ghost')).ok, false);
  svc.refresh = async () => { calls.push({ method: 'refresh' }); };
  const imp = await svc.importProviderAccounts('acme', ['file-one', '  ']);
  assert.equal(imp.ok, true);
  assert.equal(imp.added, 1);
  assert.equal(imp.failed, 1);
  assert.deepEqual(calls.find((c) => c.method === 'import').params.texts, ['file-one'], '空文本不传给插件');
  assert.ok(calls.some((c) => c.method === 'refresh'), '有新增账号后刷新');
  assert.equal((await svc.importProviderAccounts('plain', ['x'])).ok, false, '不支持 auth.import 的 provider 拒绝');
  assert.equal((await svc.importProviderAccounts('acme', [])).ok, false, '没有内容直接拒绝');
  svc.dispose();
}

/* ---------- 5. 自动签到：action_required 当天不自动重试，failed 当天会重试 ---------- */
{
  const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  writeCheckinState({ auto: { acme: true }, results: {} });
  const svc = makeService([{ id: 'acme', accounts: [{ key: 'acme' }] }], async (method) => {
    if (method === 'checkin') return { ok: true, outcome: 'action_required', credit: 0, streak: 0, message: 'Pick a billing account at vendor.test', until: '', signIn: '' };
    return null;
  });
  // 自动签到一轮：第一次会问（当天还没有记录）
  const r1 = await svc.runCheckins();
  assert.equal(r1.ran, 1);
  assert.equal(readCheckinState().results.acme.outcome, 'action_required');
  // 同一天再次自动签到：action_required 不再自动重试
  const r2 = await svc.runCheckins();
  assert.equal(r2.ran, 0, 'action_required 当天不自动重试');
  // 用户手动点签到仍可执行，结果会写回状态
  const manual = await svc.checkin('acme', 'acme');
  assert.equal(manual.ok, true);
  assert.equal(manual.outcome, 'action_required');
  // failed 当天会重试
  writeCheckinState({ auto: { acme: true }, results: { acme: { day: today, outcome: 'failed', at: new Date().toISOString() } } });
  const r3 = await svc.runCheckins();
  assert.equal(r3.ran, 1, 'failed 当天自动重试');
  svc.dispose();
}

/* ---------- 6. rebuild：provider/model 高级字段进入 snapshot ---------- */
{
  const svc = new MagpieService({});
  svc.snapshot = { providers: {}, routes: {} };
  svc.host = { request: async () => ({ ok: true, models: { 'acme-m': { id: 'acme-m', name: 'M', api: { id: 'acme-m', npm: '@ai-sdk/openai-compatible', url: '' }, limit: { context: 1000 }, capabilities: { input: { text: true } }, variants: {}, decides: true, searches: true, tag: 'fast', also: ['@ai-sdk/anthropic'] } } }) };
  svc.modelCache = null;
  const p = {
    id: 'acme', name: 'Acme', spec: 'pkg', npm: '@ai-sdk/openai-compatible', api: 'https://api.acme.test/v1',
    website: 'https://acme.test/', decide: true, searches: true, deferredTools: true, passthrough: false,
    usage: true, checkin: false, actions: true, calls: true, importable: true, importFrom: 'Choose file', importFroms: { zh: '选择文件' },
    renews: true, renewLead: 60000,
    options: [{ key: 'free_only', label: 'Free models only', labels: { zh: '仅免费模型' }, confirm: 'Turn on?', confirms: { zh: '确定开启？' }, filtersModels: true, placement: 'top' }],
    configModels: { 'acme-m': { id: 'acme-m', name: 'M', api: { id: 'acme-m', npm: '@ai-sdk/openai-compatible', url: '' }, capabilities: { input: { text: true } }, variants: {}, decides: true, searches: true, tag: 'fast', also: ['@ai-sdk/anthropic'] } },
    methods: [], single: false,
  };
  writeAuth({ acme: { type: 'api', key: 'k' } });
  await svc.rebuild([p]);
  const meta = svc.snapshot.providers.acme;
  assert.equal(meta.website, 'https://acme.test/');
  assert.equal(meta.decide, true);
  assert.equal(meta.searches, true);
  assert.equal(meta.deferredTools, true);
  assert.equal(meta.passthrough, false);
  assert.equal(meta.actions, true);
  assert.equal(meta.calls, true);
  assert.equal(meta.importable, true);
  assert.equal(meta.importFrom, 'Choose file');
  assert.deepEqual(meta.importFroms, { zh: '选择文件' });
  assert.equal(meta.renews, true);
  assert.equal(meta.renewLead, 60000);
  assert.equal(meta.options[0].confirm, 'Turn on?');
  assert.deepEqual(meta.options[0].confirms, { zh: '确定开启？' });
  assert.equal(meta.options[0].filtersModels, true);
  assert.equal(meta.options[0].placement, 'top');
  assert.equal(meta.allModels[0].tag, 'fast');
  assert.equal(meta.allModels[0].decides, true);
  assert.deepEqual(meta.allModels[0].also, ['@ai-sdk/anthropic']);
  svc.dispose();
}

try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
console.log('magpie hooks service tests passed');