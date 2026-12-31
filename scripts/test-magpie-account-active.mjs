// 见 docs/requirements/261229-uo5425-magpie-account-active-count.md。
// 纯逻辑 + 真实 generate.js 在途链路：账号详情「使用中」计数（status.inFlight / activeUse）与最近活跃会话（recentSessions 时间窗口）。
// 不启动真实加载器子进程、不访问网络；用临时 DSH_CUCKOO_DATA 隔离 serving.json。
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckoo-account-active-'));
process.env.DSH_CUCKOO_DATA = tmpData;
after(() => { fs.rmSync(tmpData, { recursive: true, force: true }); });

const { MagpieService, RECENT_SESSION_WINDOW_MS } = await import('../lib/magpie/service.js');
const { magpieGenerate } = await import('../lib/magpie/generate.js');
const { resetStreamRetryChains } = await import('../lib/magpie/stream-retry.js');
const { accountActiveView, accountInFlightCount, accountRecentSessions, normalizeActiveCount } = await import('../src/client/magpieDetail.ts');

beforeEach(() => { resetStreamRetryChains(); });

function makeService() {
  return new MagpieService({});
}

function sse(obj) {
  return Buffer.from('data: ' + JSON.stringify(obj) + '\n\n', 'utf8');
}

function routeFor(providerId, accounts = [providerId], routing = 'quota') {
  const routeId = 'cuckoo-magpie-' + providerId;
  return {
    routeId, providerId, account: accounts[0], accounts, routing,
    name: providerId + ' route', npm: '@ai-sdk/openai-compatible', api: '',
    models: [{ id: providerId + '-model', name: 'Demo', apiId: providerId + '-api', npm: '@ai-sdk/openai-compatible', inputModalities: ['text'] }],
    listError: '',
  };
}

function optionsFor(route, extra = {}) {
  return {
    provider: route.routeId,
    model: route.models[0].id,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } }],
    sessionId: 'sess-' + route.providerId,
    signal: new AbortController().signal,
    ...extra,
  };
}

async function collect(gen) {
  const chunks = [];
  try {
    for await (const chunk of gen) chunks.push(chunk);
    return { chunks, error: null };
  } catch (error) {
    return { chunks, error };
  }
}

function depsFor(state) {
  return {
    getService: () => state.service,
    getRoute: (provider) => state.routes[provider] || null,
    retrySleep: async () => {},
    readyWait: { timeoutMs: 50, pollMs: 5 },
  };
}

function makeServiceWith(route) {
  const svc = new MagpieService({});
  svc.host = { child: {}, stopped: false, fetchStream() { throw new Error('unexpected fetchStream'); } };
  svc.ready = true;
  svc.disposed = false;
  svc.snapshot = { providers: {}, routes: { [route.routeId]: route } };
  return svc;
}

test('在途计数：同一账号 2 个在途 → 2；结束一个 → 1；归零后 status 不再列出且 activeUseByAccount 为空', () => {
  const svc = makeService();
  assert.deepEqual(svc.activeUse(), {});
  assert.deepEqual(svc.activeUseByAccount('acme'), {});
  assert.equal(svc.accountInFlight('acme', 'acme#b'), 0);
  svc.beginAccountUse('acme', 'acme#b');
  svc.beginAccountUse('acme', 'acme#b');
  let st = svc.status();
  assert.deepEqual(st.inFlight, { 'acme|acme#b': 2 });
  assert.deepEqual(st.activeUse, { acme: { 'acme#b': 2 } });
  assert.deepEqual(svc.activeUseByAccount('acme'), { 'acme#b': 2 });
  assert.equal(svc.accountInFlight('acme', 'acme#b'), 2);
  svc.endAccountUse('acme', 'acme#b');
  st = svc.status();
  assert.deepEqual(st.inFlight, { 'acme|acme#b': 1 });
  assert.deepEqual(st.activeUse, { acme: { 'acme#b': 1 } });
  svc.endAccountUse('acme', 'acme#b');
  st = svc.status();
  assert.deepEqual(st.inFlight, {});
  assert.deepEqual(st.activeUse, {});
  assert.deepEqual(svc.activeUseByAccount('acme'), {});
  assert.equal(svc.accountInFlight('acme', 'acme#b'), 0);
});

test('在途计数：不同 provider / 不同账号互不影响；多余的 end 不会把计数减成负数', () => {
  const svc = makeService();
  svc.beginAccountUse('acme', 'acme');
  svc.beginAccountUse('acme', 'acme');
  svc.beginAccountUse('acme', 'acme#b');
  svc.beginAccountUse('other', 'acme');
  const st = svc.status();
  assert.deepEqual(st.activeUse, { acme: { acme: 2, 'acme#b': 1 }, other: { acme: 1 } });
  assert.deepEqual(svc.activeUseByAccount('acme'), { acme: 2, 'acme#b': 1 });
  assert.deepEqual(svc.activeUseByAccount('other'), { acme: 1 });
  assert.deepEqual(svc.activeUseByAccount('missing'), {});
  svc.endAccountUse('acme', 'acme');
  svc.endAccountUse('acme', 'acme');
  svc.endAccountUse('acme', 'acme');
  assert.equal(svc.accountInFlight('acme', 'acme'), 0, '归零后多余的 end 不会变负');
  assert.deepEqual(svc.activeUseByAccount('acme'), { 'acme#b': 1 }, '只影响被 end 的账号');
  assert.deepEqual(svc.activeUseByAccount('other'), { acme: 1 });
});

test('最近活跃会话：只统计窗口内且记录了 account 的会话，不混入其他 provider 或历史残留', () => {
  const svc = makeService();
  const now = 1_800_000_000_000;
  svc.serving = {
    freshA: { provider: 'acme', account: 'acme', at: now - 60_000 },
    freshB: { provider: 'acme', account: 'acme', at: now - 299_000 },
    edge: { provider: 'acme', account: 'acme#b', at: now - RECENT_SESSION_WINDOW_MS },
    old: { provider: 'acme', account: 'acme#b', at: now - RECENT_SESSION_WINDOW_MS - 1 },
    other: { provider: 'other', account: 'acme', at: now - 1000 },
    providerOnly: { provider: 'acme', at: now - 1000 },
    future: { provider: 'acme', account: 'acme#b', at: now + 5000 },
    bogus: { provider: 'acme', account: 'acme', at: 'not-a-time' },
  };
  const st = svc.recentSessions(undefined, now);
  assert.deepEqual(st, { acme: { acme: 2, 'acme#b': 2 }, other: { acme: 1 } }, '窗口边界含端点；providerOnly / 非法时间不计；其他 provider 单列');
  assert.deepEqual(svc.recentSessionsByAccount('acme', undefined, now), { acme: 2, 'acme#b': 2 });
  assert.deepEqual(svc.recentSessionsByAccount('missing', undefined, now), {});
  // 窗口可调：只取 1 分钟内 → freshA + future（acme#b 的未来时间戳按 >= since 计入）与 other，freshB / edge / old 不计
  assert.deepEqual(svc.recentSessions(60_000, now), { acme: { acme: 1, 'acme#b': 1 }, other: { acme: 1 } });
  // 默认窗口为 5 分钟
  assert.equal(RECENT_SESSION_WINDOW_MS, 5 * 60 * 1000);
  // status() 同时输出 recentSessions 与窗口，供前端展示
  const live = makeService();
  live.serving = { s1: { provider: 'acme', account: 'acme#b', at: Date.now() } };
  const liveStatus = live.status();
  assert.deepEqual(liveStatus.recentSessions, { acme: { 'acme#b': 1 } });
  assert.equal(liveStatus.recentSessionWindowMs, RECENT_SESSION_WINDOW_MS);
  assert.deepEqual(liveStatus.activeUse, {}, '最近活跃会话不等于当前在途');
});

test('前端纯函数：使用中只看 inFlight，recentSessions 仅进悬停说明；缺失/非法值按空闲处理', () => {
  assert.equal(normalizeActiveCount(2), 2);
  assert.equal(normalizeActiveCount(2.9), 2);
  assert.equal(normalizeActiveCount(0), 0);
  assert.equal(normalizeActiveCount(-3), 0);
  assert.equal(normalizeActiveCount('abc'), 0);
  assert.equal(normalizeActiveCount(null), 0);
  assert.equal(normalizeActiveCount(undefined), 0);
  assert.equal(accountInFlightCount(null, 'acme', 'a'), 0);
  assert.equal(accountInFlightCount({ 'acme|a': 2 }, 'acme', 'a'), 2);
  assert.equal(accountInFlightCount({ 'acme|a': 2 }, 'other', 'a'), 0, '不跨 provider 取数');
  assert.equal(accountInFlightCount({ 'acme|a': 2 }, 'acme', 'b'), 0, '不跨账号取数');
  assert.equal(accountRecentSessions({ acme: { a: 3 } }, 'acme', 'a'), 3);
  assert.equal(accountRecentSessions({ acme: { a: 3 } }, 'acme', 'b'), 0);
  assert.equal(accountRecentSessions(null, 'acme', 'a'), 0);

  const busy = accountActiveView({ inFlight: { 'acme|a': 2 }, recentSessions: { acme: { a: 4 } }, providerId: 'acme', accountKey: 'a', windowMs: 300_000 });
  assert.equal(busy.active, true);
  assert.equal(busy.count, 2);
  assert.equal(busy.recent, 4);
  assert.equal(busy.label, '使用中 · 2');
  assert.match(busy.title, /当前有 2 个请求正在使用这个账号/);
  assert.match(busy.title, /含正在进行的对话\/辅助请求/);
  assert.match(busy.title, /最近 5 分钟有 4 个对话由它回答/);
  assert.match(busy.title, /空闲表示当前没有在途请求/);

  const idle = accountActiveView({ inFlight: {}, recentSessions: { acme: { a: 4 } }, providerId: 'acme', accountKey: 'a', windowMs: 300_000 });
  assert.equal(idle.active, false, '最近活跃不算使用中');
  assert.equal(idle.count, 0);
  assert.equal(idle.label, '空闲');
  assert.match(idle.title, /当前没有在途请求（空闲）/);
  assert.match(idle.title, /最近 5 分钟有 4 个对话由它回答（仅供参考，不代表当前在途）/);

  const empty = accountActiveView({ providerId: 'acme', accountKey: 'a' });
  assert.deepEqual([empty.active, empty.count, empty.recent, empty.label], [false, 0, 0, '空闲']);
  assert.equal(empty.title.includes('最近'), false, '没有最近会话时不提参考窗口');
  const custom = accountActiveView({ inFlight: { 'acme|a': 1 }, recentSessions: { acme: { a: 1 } }, providerId: 'acme', accountKey: 'a', windowMs: 120_000 });
  assert.match(custom.title, /最近 2 分钟有 1 个对话/);
});

test('真实 generate.js 链路：流式进行中在途为 1、结束后归零；失败/取消后也归零', async () => {
  const route = routeFor('acme', ['acme', 'acme#b'], 'quota');
  const svc = makeServiceWith(route);
  const state = { service: svc, routes: { [route.routeId]: route } };
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let started;
  const startedP = new Promise((resolve) => { started = resolve; });
  svc.host = {
    child: {}, stopped: false,
    fetchStream(params) {
      return (async function* () {
        started(params);
        yield { type: 'head', status: 200, headers: {} };
        yield { type: 'chunk', data: sse({ choices: [{ delta: { reasoning_content: 'thinking' } }] }) };
        await gate;
        yield { type: 'chunk', data: sse({ choices: [{ delta: { content: 'hello' }, finish_reason: 'stop' }] }) };
      })();
    },
  };
  const running = collect(magpieGenerate(optionsFor(route), null, depsFor(state)));
  await startedP;
  // 等生成器进入 fetchStream 并把首个 chunk 交给消费者，确保 beginAccountUse 已执行
  for (let i = 0; i < 50 && svc.accountInFlight('acme', 'acme') === 0; i += 1) await new Promise((r) => setTimeout(r, 5));
  assert.equal(svc.accountInFlight('acme', 'acme'), 1, '流式进行中：账号在途数为 1');
  const midStatus = svc.status();
  assert.deepEqual(midStatus.inFlight, { 'acme|acme': 1 });
  assert.deepEqual(midStatus.activeUse, { acme: { acme: 1 } });
  assert.equal(accountActiveView({ inFlight: midStatus.inFlight, providerId: 'acme', accountKey: 'acme' }).label, '使用中 · 1');
  release();
  const done = await running;
  assert.equal(done.error, null);
  assert.equal(done.chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''), 'hello');
  assert.equal(svc.accountInFlight('acme', 'acme'), 0, '流结束后在途归零');
  assert.deepEqual(svc.status().activeUse, {});

  // 失败路径（首包前抛错，重试 6 次后终止）：每次尝试都成对 begin/end，最终归零
  const failSvc = makeServiceWith(routeFor('failp', ['failp'], 'order'));
  const failRoute = routeFor('failp', ['failp'], 'order');
  const failState = { service: failSvc, routes: { [failRoute.routeId]: failRoute } };
  failSvc.host = { child: {}, stopped: false, fetchStream() { return (async function* () { throw new Error('network down'); })(); } };
  const failed = await collect(magpieGenerate(optionsFor(failRoute), null, depsFor(failState)));
  assert.ok(failed.error, '失败路径确实报错');
  assert.equal(failSvc.accountInFlight('failp', 'failp'), 0, '失败重试结束后在途归零');
  assert.deepEqual(failSvc.status().activeUse, {});

  // 取消路径：消费者提前 return（生成器 finally 必须执行 endAccountUse）
  const cancelSvc = makeServiceWith(routeFor('cancelp', ['cancelp'], 'order'));
  const cancelRoute = routeFor('cancelp', ['cancelp'], 'order');
  const cancelState = { service: cancelSvc, routes: { [cancelRoute.routeId]: cancelRoute } };
  cancelSvc.host = {
    child: {}, stopped: false,
    fetchStream() {
      return (async function* () {
        yield { type: 'head', status: 200, headers: {} };
        yield { type: 'chunk', data: sse({ choices: [{ delta: { reasoning_content: 'partial' } }] }) };
        yield { type: 'chunk', data: sse({ choices: [{ delta: { content: 'never' }, finish_reason: 'stop' }] }) };
      })();
    },
  };
  const gen = magpieGenerate(optionsFor(cancelRoute), null, depsFor(cancelState));
  const first = await gen[Symbol.asyncIterator]().next();
  assert.ok(first && first.value, '先拿到一个分片');
  await gen.return(undefined);
  assert.equal(cancelSvc.accountInFlight('cancelp', 'cancelp'), 0, '提前关闭生成器后在途归零');
  assert.deepEqual(cancelSvc.status().activeUse, {});
});

console.log('magpie account active tests passed');