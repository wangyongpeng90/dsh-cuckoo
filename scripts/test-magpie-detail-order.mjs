// 见 261229-co9vms。用服务原有的选号函数作对照，所有读数和指针均在内存中，不启动服务、不读账号。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MagpieService } from '../lib/magpie/service.js';
import { detailAccountOrder, explicitlyBanned } from '../src/client/magpieDetailOrder.ts';
import { accountStateOf, tipWindowRows, usageRingSummary } from '../src/client/magpieDetail.ts';

const keys = ['a', 'b', 'c', 'd', 'e'];
const accounts = Object.freeze(keys.map(key => Object.freeze({ key })));
const route = { providerId: 'demo', accounts: keys };
const order = (mode, status, usages) => detailAccountOrder(accounts, 'demo', mode, status, usages).map(a => a.key);

test('四种路由展示顺序与无会话的选号、重试候选一致，不写回源列表', () => {
  const usage = {
    a: { usage: { windows: [{ used: 99, resetSecs: 600 }] } },
    b: { usage: { windows: [{ used: 100, resetSecs: 600 }] } },
    c: { usage: { windows: [{ used: 20, resetSecs: 90 }, { used: 100, aside: true, resetSecs: 10 }] } },
    d: { usage: { windows: [{ balance: 0, resetsAt: new Date(Date.now() + 600000).toISOString() }] } },
    e: { usage: { windows: [{ used: 90, resetSecs: 3, credits: true }] } },
  };
  for (const resting of [[], ['a', 'd'], keys, ['b', 'c', 'd', 'e']]) {
    const rest = Object.fromEntries(resting.map((k,i) => [k,{ until: Date.now() + (10 - i) * 60000 }]));
    for (const pointer of [undefined, 'a', 'd', 'gone']) {
      for (const inFlight of [{}, { 'demo|a': 1, 'demo|e': 2 }, Object.fromEntries(keys.map(k => ['demo|' + k, 1]))]) {
        const status = { rests: { demo: rest }, drains: { demo: { account: pointer } }, inFlight };
        const before = structuredClone(status);
        const service = Object.assign(Object.create(MagpieService.prototype), {
          drains: structuredClone(status.drains), rest: status.rests, inFlight: new Map(Object.entries(inFlight)),
          saveDrains() {}, cachedUsage: (_, k) => usage[k]?.usage,
        });
        const quota = service.quotaCandidates(route, service.pickQuotaAccount(route));
        assert.deepEqual(order('quota', status, usage), [...new Set(quota)]);
        assert.deepEqual(order('drain', status, usage), service.drainCandidates(route, service.pickDrainAccount(route)));
        assert.deepEqual(order('rotate', status, usage), service.rotatingCandidates(route, service.pickRotatingAccount(route, {})));
        assert.deepEqual(order('order', status, usage), keys);
        assert.deepEqual(status, before);
      }
    }
  }
});

test('明示封禁保留读数、排在候选之后，不依据状态文案或零余额判定', () => {
  const ua = { ok: true, usage: { banned: true, windows: [{ used: 31 }] } };
  assert.equal(explicitlyBanned(accounts[0], ua), true);
  assert.equal(explicitlyBanned(accounts[1], { usage: { error: '封禁', balance: 0 } }), false);
  assert.equal(accountStateOf({ banned: true, ua }).state, 'banned');
  assert.equal(accountStateOf({ rest: { until: Date.now() + 30000, status: 429 } }).label, '限流');
  assert.equal(usageRingSummary(ua.usage).progress, 31);
  assert.deepEqual(order('quota', {}, { a: ua }), ['b', 'c', 'd', 'e', 'a']);
});

test('汇总取已有同单位窗口，缺失/余额/超额及未知名称仍可读', () => {
  const usage = { windows: [
    { name: 'Left', amount: 4, limit: 12 },
    { name: 'Right', amount: 6, limit: 8 },
    { name: 'Whole', amount: 10, limit: 20, aside: true },
    { name: 'Other', unit: 'MB', amount: 1, limit: 20, aside: true },
    { name: 'Over', display: '1.21M / ~1M', used: 121, resetSecs: 7200, aside: true },
    { name: 'Missing', limit: 75, used: null, aside: true },
    { name: 'Balance', balance: 23.45 },
    { name: 'Only percent', used: 53, limit: 50, amount: 0, aside: true },
  ] };
  assert.equal(usageRingSummary(usage).main, usage.windows[2]);
  const rows = tipWindowRows(usage);
  assert.equal(rows[2].percent, 50);
  assert.equal(rows[2].remaining, '剩余 10');
  assert.equal(rows[4].limit, '~1M');
  assert.equal(rows[4].detail, '1.21M/~1M · 已用完 · 2 小时后重置');
  assert.equal(rows[5].percent, null);
  assert.equal(rows[5].amount, '');
  assert.equal(rows[6].amount, '23.45');
  assert.equal(rows[7].detail, '已用 53%');
  assert.equal(rows[7].remaining, '');
});
