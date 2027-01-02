// 见 docs/requirements/270102-k3m9xw-session-panel-accounts.md：
// 会话面板「环境」区块 Magpie 账号列表的宿主侧逻辑与接口契约。
// 纯逻辑 + MagpieService 实例；临时 DSH_CUCKOO_DATA 隔离；不启动加载器、不访问网络。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckoo-session-accounts-'));
process.env.DSH_CUCKOO_DATA = tmpData;
after(() => { fs.rmSync(tmpData, { recursive: true, force: true }); });

const { MagpieService } = await import('../lib/magpie/service.js');
const {
  SESSION_ACCOUNT_LIMIT,
  currentSessionAccountKey,
  foldSessionAccounts,
  orderSessionAccounts,
} = await import('../lib/magpie/session-accounts.js');

// pickQuotaAccount 内部用 Date.now()，这里取测试启动时刻，保证与排序函数传入的 now 基本一致。
const NOW = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const accounts = (...keys) => keys.map((key) => ({ key, label: key + '@example.test' }));
const keysOf = (list) => list.map((a) => a.key);

/** 与服务端 pickQuotaAccount 对照用的轻量服务实例（只挂纯方法需要的字段）。 */
function quotaService(provider, accountKeys, usages, options = {}) {
  const svc = new MagpieService({});
  svc.quotaLimits = options.quotaLimit === undefined ? {} : { [provider]: options.quotaLimit };
  svc.rest = options.rest || {};
  svc.inFlight = new Map();
  for (const [account, n] of Object.entries(options.inFlight || {})) {
    for (let i = 0; i < n; i += 1) svc.beginAccountUse(provider, account);
  }
  for (const [account, usage] of Object.entries(usages || {})) {
    svc.usageCache.set(provider + '|' + account, { at: NOW, value: usage });
  }
  return svc;
}

function statusOf(svc, provider, accountKeys, options = {}) {
  const rests = {};
  for (const [account, r] of Object.entries((svc.rest && svc.rest[provider]) || {})) rests[account] = r;
  const inFlight = {};
  for (const key of accountKeys) {
    const n = svc.accountInFlight(provider, key);
    if (n > 0) inFlight[provider + '|' + key] = n;
  }
  return { rests: { [provider]: rests }, inFlight, ...(options.status || {}) };
}

function quotaRoute(provider, accountKeys) {
  return { providerId: provider, routeId: 'cuckoo-magpie-' + provider, account: accountKeys[0], accounts: accountKeys.slice(), routing: 'quota' };
}

test('quota：按紧迫度/已用/重置/在途/原顺序排序，首选账号与服务端 pickQuotaAccount 一致', () => {
  // 1) 紧迫度：A 1h 后重置已用 70%，B 10h 后重置已用 10% → A 更紧迫。
  {
    const keys = ['a', 'b', 'c'];
    const usages = {
      a: { windows: [{ name: '5h', used: 70, limit: 100, resetsAt: iso(NOW + 3600e3) }] },
      b: { windows: [{ name: 'daily', used: 10, limit: 100, resetsAt: iso(NOW + 10 * 3600e3) }] },
      c: { windows: [{ name: 'weekly', used: 10, limit: 100, resetsAt: iso(NOW + 7 * 86400e3) }] },
    };
    const svc = quotaService('demo', keys, usages);
    const status = statusOf(svc, 'demo', keys);
    const ordered = orderSessionAccounts(accounts(...keys), 'demo', 'quota', status, usages, NOW, 80, {});
    // 紧迫度：a = 1h × 30% = 0.3h，b = 10h × 90% = 9h，c = 7d × 90% = 151h → a、b、c。
    assert.deepEqual(keysOf(ordered), ['a', 'b', 'c']);
    assert.equal(svc.pickQuotaAccount(quotaRoute('demo', keys)), 'a');
  }
  // 2) 紧迫度不是单纯比重置早：A 1h 后重置仅用 10%，B 2h 后重置已用 70% → B 首选。
  {
    const keys = ['a', 'b', 'c'];
    const usages = {
      a: { windows: [{ name: '5h', used: 10, limit: 100, resetsAt: iso(NOW + 3600e3) }] },
      b: { windows: [{ name: '5h', used: 70, limit: 100, resetsAt: iso(NOW + 2 * 3600e3) }] },
      c: { windows: [{ name: 'weekly', used: 10, limit: 100, resetsAt: iso(NOW + 7 * 86400e3) }] },
    };
    const svc = quotaService('demo', keys, usages);
    const status = statusOf(svc, 'demo', keys);
    assert.equal(keysOf(orderSessionAccounts(accounts(...keys), 'demo', 'quota', status, usages, NOW, 80, {}))[0], 'b');
    assert.equal(svc.pickQuotaAccount(quotaRoute('demo', keys)), 'b');
  }
  // 3) 同紧迫度（同重置时间同已用）：在途数少先于原顺序（与服务端一致）。
  {
    const keys = ['a', 'b', 'c'];
    const same = { windows: [{ name: '5h', used: 50, limit: 100, resetsAt: iso(NOW + 3600e3) }] };
    const usages = { a: same, b: same, c: same };
    const svc = quotaService('demo', keys, usages, { inFlight: { a: 1 } });
    const status = statusOf(svc, 'demo', keys);
    const ordered = keysOf(orderSessionAccounts(accounts(...keys), 'demo', 'quota', status, usages, NOW, 80, {}));
    assert.equal(ordered[0], 'b', 'a 在途 → 同额度信号下先选空闲的 b');
    assert.equal(svc.pickQuotaAccount(quotaRoute('demo', keys)), ordered[0]);
    // 全在途：仍按原顺序 a 第一（busy 相同）。
    const svc2 = quotaService('demo', keys, usages, { inFlight: { a: 1, b: 1, c: 1 } });
    const status2 = statusOf(svc2, 'demo', keys);
    const ordered2 = keysOf(orderSessionAccounts(accounts(...keys), 'demo', 'quota', status2, usages, NOW, 80, {}));
    assert.equal(ordered2[0], 'a');
    assert.equal(svc2.pickQuotaAccount(quotaRoute('demo', keys)), ordered2[0]);
  }
  // 4) 阻塞账号（达到上限 / 余额 <= 0 且有重置时间）排后；已重置的窗口不阻塞。
  {
    const keys = ['a', 'b', 'c', 'd'];
    const usages = {
      a: { windows: [{ name: 'plan', used: 80, limit: 100, resetsAt: iso(NOW + 3600e3) }] },
      b: { windows: [{ name: 'wallet', balance: 0, resetsAt: iso(NOW + 3600e3) }] },
      c: { windows: [{ name: 'plan', used: 20, limit: 100, resetsAt: iso(NOW + 3600e3) }] },
      d: { windows: [{ name: 'plan', used: 100, limit: 100, resetsAt: iso(NOW - 1000) }] },
    };
    const svc = quotaService('demo', keys, usages);
    const status = statusOf(svc, 'demo', keys);
    const ordered = keysOf(orderSessionAccounts(accounts(...keys), 'demo', 'quota', status, usages, NOW, 80, {}));
    assert.equal(ordered[0], 'd', '已重置的窗口紧迫度 0 → 先选 d');
    assert.deepEqual(ordered.slice(1, 2), ['c'], '未阻塞的 c 在阻塞账号之前');
    assert.deepEqual(new Set(ordered.slice(2)), new Set(['a', 'b']), '阻塞账号排在最后');
    assert.equal(svc.pickQuotaAccount(quotaRoute('demo', keys)), ordered[0]);
  }
  // 5) 全部被挡：回退到已用最低（剩余最多），不是列表第一个；空闲优先。
  {
    const keys = ['a', 'b', 'c'];
    const usages = {
      a: { windows: [{ name: '5h', used: 95, limit: 100, resetsAt: iso(NOW + 3600e3) }] },
      b: { windows: [{ name: '5h', used: 60, limit: 100, resetsAt: iso(NOW + 10 * 3600e3) }] },
      c: { windows: [{ name: '5h', used: 80, limit: 100, resetsAt: iso(NOW + 3600e3) }] },
    };
    const svc = quotaService('demo', keys, usages, { quotaLimit: 50 });
    const status = statusOf(svc, 'demo', keys);
    const ordered = keysOf(orderSessionAccounts(accounts(...keys), 'demo', 'quota', status, usages, NOW, 50, {}));
    assert.equal(ordered[0], 'b', '全被挡 → 已用最低的 b');
    assert.equal(svc.pickQuotaAccount(quotaRoute('demo', keys)), 'b');
    // b 在途 → 回退到空闲里已用最低的 c。
    svc.beginAccountUse('demo', 'b');
    const statusBusy = statusOf(svc, 'demo', keys);
    const orderedBusy = keysOf(orderSessionAccounts(accounts(...keys), 'demo', 'quota', statusBusy, usages, NOW, 50, {}));
    assert.equal(orderedBusy[0], 'c');
    assert.equal(svc.pickQuotaAccount(quotaRoute('demo', keys)), 'c');
  }
  // 6) 自定义阈值 50 与 aside/credits 不阻塞、休息账号排最后。
  {
    const keys = ['a', 'b', 'c'];
    const usages = {
      a: { windows: [{ name: 'Total', used: 99, limit: 100, resetsAt: iso(NOW + 3600e3), aside: true }, { name: 'plan', used: 20, limit: 100, resetsAt: iso(NOW + 3600e3) }] },
      b: { windows: [{ name: 'plan', used: 50, limit: 100, resetsAt: iso(NOW + 3600e3) }] },
      c: { windows: [{ name: 'plan', used: 10, limit: 100, resetsAt: iso(NOW + 10 * 3600e3) }] },
    };
    const svc = quotaService('demo', keys, usages, { quotaLimit: 50, rest: { demo: { c: { until: NOW + 60_000, status: 429 } } } });
    const status = statusOf(svc, 'demo', keys);
    const ordered = keysOf(orderSessionAccounts(accounts(...keys), 'demo', 'quota', status, usages, NOW, 50, {}));
    assert.deepEqual(ordered, ['a', 'b', 'c'], 'a 的 aside 不阻塞，b 被阈值挡，c 休息排最后');
    assert.equal(svc.pickQuotaAccount(quotaRoute('demo', keys)), 'a');
  }
});

test('quota：随机构造数据下首选账号与服务端 pickQuotaAccount 一致', () => {
  let seed = 20270102;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  for (let round = 0; round < 120; round += 1) {
    const keys = ['a', 'b', 'c', 'd'];
    const limit = pick([50, 80, 100]);
    const usages = {};
    for (const key of keys) {
      const windows = [];
      const count = 1 + Math.floor(rnd() * 2);
      for (let i = 0; i < count; i += 1) {
        const w = { name: 'w' + i, used: pick([0, 10, 30, 49, 50, 79, 80, 95, 100]) };
        if (rnd() < 0.8) w.resetsAt = iso(NOW + pick([-1000, 600e3, 3600e3, 7200e3, 10 * 3600e3, 7 * 86400e3]));
        if (rnd() < 0.15) w.aside = true;
        if (rnd() < 0.1) w.credits = true;
        if (rnd() < 0.1) w.balance = pick([0, 5]);
        windows.push(w);
      }
      usages[key] = { windows };
    }
    const rest = {};
    if (rnd() < 0.3) rest[pick(keys)] = { until: NOW + 30_000, status: 429 };
    if (rnd() < 0.2) rest[pick(keys)] = { until: NOW + 90_000, status: 429 };
    const inFlight = {};
    if (rnd() < 0.4) inFlight[pick(keys)] = 1 + Math.floor(rnd() * 2);
    const svc = quotaService('demo', keys, usages, { quotaLimit: limit, rest: { demo: rest }, inFlight });
    const status = statusOf(svc, 'demo', keys);
    const ordered = keysOf(orderSessionAccounts(accounts(...keys), 'demo', 'quota', status, usages, NOW, limit, {}));
    const picked = svc.pickQuotaAccount(quotaRoute('demo', keys));
    assert.equal(ordered[0], picked, 'round ' + round + ' 首选账号应与 pickQuotaAccount 一致');
    assert.deepEqual(new Set(ordered), new Set(keys), '不丢账号、不重复');
  }
});

test('drain：本会话 serving 账号在第一位，其余按列表顺序绕回，休息账号按 until 升序排最后', () => {
  const keys = ['a', 'b', 'c', 'd'];
  const list = accounts(...keys);
  const status = {
    rests: { demo: { b: { until: NOW + 50_000, status: 429 }, d: { until: NOW + 20_000, status: 429 } } },
    drains: { demo: { account: 'c', at: NOW } },
  };
  const ordered = orderSessionAccounts(list, 'demo', 'drain', status, {}, NOW, 80, { sessionId: 's1', servingAccount: 'a' });
  assert.deepEqual(keysOf(ordered), ['a', 'c', 'd', 'b'], '本会话 serving a 在首（不被全局 drains 的 c 带偏）→ 绕回 c（b 休息跳过）→ 休息按恢复时间 d、b');
  // serving 为空（本会话还没回答过）→ 回退 drains 指针 c。
  const orderedFallback = orderSessionAccounts(list, 'demo', 'drain', status, {}, NOW, 80, { sessionId: 's1', servingAccount: '' });
  assert.deepEqual(keysOf(orderedFallback), ['c', 'a', 'd', 'b'], '无 serving → drains c 在首，绕回 a，休息 d、b');
  // drains 为空且 serving 为空 → 保持可用池原顺序。
  const orderedNone = orderSessionAccounts(list, 'demo', 'drain', { rests: {}, drains: {} }, {}, NOW, 80, { sessionId: 's1', servingAccount: '' });
  assert.deepEqual(keysOf(orderedNone), ['a', 'b', 'c', 'd']);
  // serving 已不在账号列表（被移除）→ 回退 drains 指针；指针也不在列表 → 保持原列表顺序。
  const orderedGoneServing = orderSessionAccounts(list, 'demo', 'drain', { rests: {}, drains: { demo: { account: 'c', at: NOW } } }, {}, NOW, 80, { sessionId: 's1', servingAccount: 'gone' });
  assert.deepEqual(keysOf(orderedGoneServing), ['c', 'd', 'a', 'b']);
  const orderedUnknown = orderSessionAccounts(list, 'demo', 'drain', { rests: {}, drains: { demo: { account: 'gone', at: NOW } } }, {}, NOW, 80, { sessionId: 's1', servingAccount: '' });
  assert.deepEqual(keysOf(orderedUnknown), ['a', 'b', 'c', 'd']);
});

test('rotate：本会话 serving 在第一位，serving 为空回退本会话 stick；其他会话 stick/serving 不影响', () => {
  const keys = ['a', 'b', 'c', 'd'];
  const list = accounts(...keys);
  const status = {
    rests: { demo: { d: { until: NOW + 10_000, status: 429 }, a: { until: NOW + 90_000, status: 429 } } },
    sticks: {
      demo: {
        s1: { account: 'c', at: NOW },
        s2: { account: 'b', at: NOW },
      },
    },
  };
  // s1 的 serving 是 b（本会话实际回答的账号）→ b 在首，不被本会话旧 stick c 或其它会话的 stick 影响。
  const ordered = orderSessionAccounts(list, 'demo', 'rotate', status, {}, NOW, 80, { sessionId: 's1', servingAccount: 'b' });
  assert.deepEqual(keysOf(ordered), ['b', 'c', 'd', 'a'], 's1 serving b 在首；c 绕回；休息按恢复时间 d、a');
  // s1 没有 serving（还没回答过）→ 回退本会话 stick c；其他会话 s2 的 stick 不影响 s1。
  const orderedS1 = orderSessionAccounts(list, 'demo', 'rotate', status, {}, NOW, 80, { sessionId: 's1', servingAccount: '' });
  assert.deepEqual(keysOf(orderedS1), ['c', 'b', 'd', 'a']);
  // s3 没有 stick → 回退 servingAccount b。
  const orderedS3 = orderSessionAccounts(list, 'demo', 'rotate', status, {}, NOW, 80, { sessionId: 's3', servingAccount: 'b' });
  assert.deepEqual(keysOf(orderedS3), ['b', 'c', 'd', 'a']);
  // serving 已不在列表 → 回退 stick；stick 也指向已不存在的账号 → 保持可用池原顺序。
  const orderedGoneServing = orderSessionAccounts(list, 'demo', 'rotate', status, {}, NOW, 80, { sessionId: 's1', servingAccount: 'gone' });
  assert.deepEqual(keysOf(orderedGoneServing), ['c', 'b', 'd', 'a']);
  const orderedGone = orderSessionAccounts(list, 'demo', 'rotate', { rests: {}, sticks: { demo: { s1: { account: 'gone', at: NOW } } } }, {}, NOW, 80, { sessionId: 's1', servingAccount: '' });
  assert.deepEqual(keysOf(orderedGone), ['a', 'b', 'c', 'd']);
});

test('order / 单账号：保持原顺序，休息也不重排', () => {
  const keys = ['a', 'b', 'c'];
  const list = accounts(...keys);
  const status = { rests: { demo: { a: { until: NOW + 10_000 } } }, drains: { demo: { account: 'c' } }, sticks: { demo: { s1: { account: 'b' } } } };
  assert.deepEqual(keysOf(orderSessionAccounts(list, 'demo', 'order', status, {}, NOW, 80, { sessionId: 's1', servingAccount: 'c' })), ['a', 'b', 'c']);
  const single = orderSessionAccounts([{ key: 'only', label: 'Only' }], 'demo', 'order', status, {}, NOW, 80, { sessionId: 's1', servingAccount: 'only' });
  assert.deepEqual(keysOf(single), ['only']);
  // 单账号即便 routing 传 quota/drain/rotate 也原样返回。
  assert.deepEqual(keysOf(orderSessionAccounts([{ key: 'only' }], 'demo', 'quota', status, {}, NOW, 80, {})), ['only']);
  assert.deepEqual(keysOf(orderSessionAccounts([{ key: 'only' }], 'demo', 'drain', status, {}, NOW, 80, {})), ['only']);
  assert.deepEqual(keysOf(orderSessionAccounts([{ key: 'only' }], 'demo', 'rotate', status, {}, NOW, 80, {})), ['only']);
  // 不修改传入数组。
  const original = accounts(...keys);
  const snapshot = keysOf(original);
  orderSessionAccounts(original, 'demo', 'quota', status, {}, NOW, 80, {});
  assert.deepEqual(keysOf(original), snapshot);
});

test('foldSessionAccounts：最多 3 条，rest 为其余，total/hiddenCount 正确；<=3 时 hiddenCount=0', () => {
  assert.equal(SESSION_ACCOUNT_LIMIT, 3);
  const list = accounts('a', 'b', 'c', 'd', 'e');
  const folded = foldSessionAccounts(list);
  assert.deepEqual(keysOf(folded.shown), ['a', 'b', 'c']);
  assert.deepEqual(keysOf(folded.rest), ['d', 'e']);
  assert.equal(folded.total, 5);
  assert.equal(folded.hiddenCount, 2);
  const exact = foldSessionAccounts(list.slice(0, 3));
  assert.deepEqual(keysOf(exact.shown), ['a', 'b', 'c']);
  assert.deepEqual(exact.rest, []);
  assert.equal(exact.total, 3);
  assert.equal(exact.hiddenCount, 0);
  const fewer = foldSessionAccounts(list.slice(0, 1));
  assert.equal(fewer.hiddenCount, 0);
  assert.equal(fewer.total, 1);
  assert.deepEqual(fewer.rest, []);
  // 空列表 / 非法输入 / 自定义 limit。
  assert.deepEqual(foldSessionAccounts(null), { shown: [], rest: [], total: 0, hiddenCount: 0 });
  assert.deepEqual(foldSessionAccounts(undefined), { shown: [], rest: [], total: 0, hiddenCount: 0 });
  const two = foldSessionAccounts(list, 2);
  assert.deepEqual(keysOf(two.shown), ['a', 'b']);
  assert.equal(two.hiddenCount, 3);
  const atLeastOne = foldSessionAccounts(list, 0);
  assert.equal(atLeastOne.shown.length, 1);
  assert.equal(atLeastOne.hiddenCount, 4);
});

test('currentSessionAccountKey：本会话 serving 优先（所有路由），serving 为空/不在列表才回退路由指针', () => {
  const status = {
    drains: { demo: { account: 'd', at: NOW } },
    quotaPicks: { demo: { account: 'q', at: NOW } },
    sticks: { demo: { s1: { account: 'r', at: NOW }, s2: { account: 'r2', at: NOW } } },
  };
  const list = accounts('serving', 'd', 'q', 'r', 'r2');
  // serving 非空且属于账号列表：所有路由（含 order / 单账号）都返回 serving，与状态栏胶囊同口径。
  for (const routing of ['drain', 'quota', 'rotate', 'order']) {
    assert.equal(currentSessionAccountKey(status, 'demo', routing, 'serving', { sessionId: 's1', accounts: list }), 'serving');
    assert.equal(currentSessionAccountKey(status, 'demo', routing, 'serving', { sessionId: 's1', single: true }), 'serving');
  }
  // serving 为空（本会话还没回答过）才回退路由指针。
  assert.equal(currentSessionAccountKey(status, 'demo', 'drain', '', { sessionId: 's1' }), 'd');
  assert.equal(currentSessionAccountKey(status, 'demo', 'quota', '', { sessionId: 's1' }), 'q');
  assert.equal(currentSessionAccountKey(status, 'demo', 'rotate', '', { sessionId: 's1' }), 'r');
  assert.equal(currentSessionAccountKey(status, 'demo', 'rotate', '', { sessionId: 's2' }), 'r2');
  assert.equal(currentSessionAccountKey(status, 'demo', 'rotate', '', { sessionId: 's3' }), '', '其他会话 stick 不串用');
  assert.equal(currentSessionAccountKey(status, 'demo', 'rotate', '', {}), '');
  // order / 单账号没有路由指针：serving 为空时返回空串。
  assert.equal(currentSessionAccountKey(status, 'demo', 'order', '', { sessionId: 's1' }), '');
  assert.equal(currentSessionAccountKey(status, 'demo', 'quota', '', { sessionId: 's1', single: true }), '');
  assert.equal(currentSessionAccountKey(status, 'demo', 'rotate', '', { sessionId: 's1', single: true }), '');
  // serving 已不在账号列表里（被移除）：回退路由指针。
  assert.equal(currentSessionAccountKey(status, 'demo', 'quota', 'gone', { sessionId: 's1', accounts: list }), 'q');
  assert.equal(currentSessionAccountKey(status, 'demo', 'drain', 'gone', { sessionId: 's1', accounts: list }), 'd');
  assert.equal(currentSessionAccountKey(status, 'demo', 'rotate', 'gone', { sessionId: 's1', accounts: list }), 'r');
  assert.equal(currentSessionAccountKey(status, 'demo', 'order', 'gone', { sessionId: 's1', accounts: list }), '');
  // 指针缺失 / 为空 → 空串。
  assert.equal(currentSessionAccountKey({ drains: {} }, 'demo', 'drain', '', { sessionId: 's1' }), '');
  assert.equal(currentSessionAccountKey({ drains: { demo: { account: '' } } }, 'demo', 'drain', '', { sessionId: 's1' }), '');
  assert.equal(currentSessionAccountKey({ quotaPicks: {} }, 'demo', 'quota', '', { sessionId: 's1' }), '');
  // 未知路由：serving 仍是当前账号；没有 serving 且无指针 → 空串。
  assert.equal(currentSessionAccountKey(status, 'demo', 'unknown', 'serving', { sessionId: 's1' }), 'serving');
  assert.equal(currentSessionAccountKey(status, 'demo', 'unknown', '', { sessionId: 's1' }), '');
  // 缺失 status / provider 不存在。
  assert.equal(currentSessionAccountKey(null, 'demo', 'drain', '', { sessionId: 's1' }), '');
  assert.equal(currentSessionAccountKey(status, 'other', 'drain', '', { sessionId: 's1' }), '');
  assert.equal(currentSessionAccountKey(status, 'other', 'drain', 'serving', { sessionId: 's1' }), 'serving');
  // 兼容直接存字符串的指针。
  assert.equal(currentSessionAccountKey({ drains: { demo: 'dstr' } }, 'demo', 'drain', '', {}), 'dstr');
  assert.equal(currentSessionAccountKey({ sticks: { demo: { s1: 'rstr' } } }, 'demo', 'rotate', '', { sessionId: 's1' }), 'rstr');
});

// ---------- MagpieService.sessionAccount 集成 ----------

function providerFixture(overrides = {}) {
  return {
    id: 'acme', name: 'Acme AI', displayName: 'Acme AI', spec: '@fixture/acme-auth', npm: '@ai-sdk/openai-compatible', api: '',
    single: false, usage: true, checkin: false, routing: 'quota', quotaLimit: 80,
    accounts: [
      { key: 'acme', label: 'acme@example.test', type: 'api', routeId: 'cuckoo-magpie-acme', name: 'Acme AI', models: [] },
      { key: 'acme#b', label: 'b@example.test', type: 'oauth', routeId: 'cuckoo-magpie-acme', name: 'Acme AI', models: [] },
      { key: 'acme#c', label: 'c@example.test', type: 'api', routeId: 'cuckoo-magpie-acme', name: 'Acme AI', models: [] },
    ],
    ...overrides,
  };
}

function makeService(providerOverrides = {}, setup = {}) {
  const svc = new MagpieService({});
  const provider = providerFixture(providerOverrides);
  svc.snapshot = { providers: { [provider.id]: provider }, routes: {} };
  svc.host = { child: {}, stopped: false, request: async () => ({ ok: false, error: 'unexpected host request' }) };
  svc.ready = true;
  svc.serving = setup.serving || {};
  if (setup.rest) svc.rest = setup.rest;
  if (setup.drains) svc.drains = setup.drains;
  if (setup.quotaPicks) svc.quotaPicks = setup.quotaPicks;
  if (setup.sticks) svc.sticks = setup.sticks;
  if (setup.quotaLimits) svc.quotaLimits = setup.quotaLimits;
  for (const [account, n] of Object.entries(setup.inFlight || {})) {
    for (let i = 0; i < n; i += 1) svc.beginAccountUse(provider.id, account);
  }
  for (const [account, usage] of Object.entries(setup.usage || {})) {
    svc.usageCache.set(provider.id + '|' + account, { at: Date.now(), value: usage });
  }
  return svc;
}

test('sessionAccount：返回字段齐全、currentAccountKey 正确、orderedAccounts 第一项 current:true、旧字段兼容', async () => {
  const now = Date.now();
  const usageA = { windows: [{ name: '5h', used: 10, limit: 100, resetsAt: iso(now + 3600e3) }] };
  const usageB = { windows: [{ name: '5h', used: 60, limit: 100, resetsAt: iso(now + 3600e3) }] };
  const usageC = { windows: [{ name: '5h', used: 30, limit: 100, resetsAt: iso(now + 10 * 3600e3) }] };
  const svc = makeService({ routing: 'quota', quotaLimit: 80 }, {
    serving: { s1: { provider: 'acme', account: 'acme#b', at: now } },
    rest: { acme: { 'acme#c': { until: now + 30_000, status: 429 } } },
    quotaPicks: { acme: { account: 'acme#b', at: now } },
    inFlight: { 'acme#b': 2 },
    usage: { acme: usageA, 'acme#b': usageB, 'acme#c': usageC },
  });
  let hostCalls = 0;
  svc.host.request = async () => { hostCalls += 1; return { ok: false, error: 'should not fetch' }; };
  const out = await svc.sessionAccount('s1');
  assert.equal(out.ok, true);
  assert.equal(out.found, true);
  assert.equal(out.provider, 'acme');
  assert.equal(out.providerName, 'Acme AI');
  assert.equal(out.routing, 'quota');
  assert.equal(out.quotaLimit, 80);
  assert.equal(out.currentAccountKey, 'acme#b');
  assert.equal(typeof out.at, 'string');
  assert.ok(!Number.isNaN(Date.parse(out.at)));
  // 旧字段兼容。
  assert.deepEqual(out.account, { key: 'acme#b', label: 'b@example.test' });
  assert.deepEqual(out.accounts, [
    { key: 'acme', label: 'acme@example.test', resting: false, until: 0 },
    { key: 'acme#b', label: 'b@example.test', resting: false, until: 0 },
    { key: 'acme#c', label: 'c@example.test', resting: true, until: now + 30_000 },
  ]);
  assert.equal(out.resting, false);
  assert.equal(out.rest, null);
  assert.deepEqual(out.usage, usageB, '顶层 usage 仍是当前账号的读数');
  // orderedAccounts：每项字段齐全，当前账号被移到第一位（quota 排序原本 c 休息排后、b 紧迫度 60% 高于 a 10%？）
  assert.equal(out.orderedAccounts.length, 3);
  assert.equal(out.orderedAccounts[0].key, 'acme#b', '当前账号排第一位');
  assert.equal(out.orderedAccounts[0].current, true);
  for (const item of out.orderedAccounts) {
    assert.equal(typeof item.key, 'string');
    assert.equal(typeof item.label, 'string');
    assert.equal(typeof item.resting, 'boolean');
    assert.equal(typeof item.until, 'number');
    assert.equal(typeof item.inFlight, 'number');
    assert.equal(typeof item.current, 'boolean');
    assert.ok('usage' in item);
    assert.equal(item.current, item.key === out.currentAccountKey);
  }
  const byKey = Object.fromEntries(out.orderedAccounts.map((x) => [x.key, x]));
  assert.deepEqual(byKey.acme.usage, usageA);
  assert.deepEqual(byKey['acme#b'].usage, usageB);
  assert.deepEqual(byKey['acme#c'].usage, usageC);
  assert.equal(byKey['acme#c'].resting, true);
  assert.equal(byKey['acme#c'].until, now + 30_000);
  assert.equal(byKey['acme#b'].inFlight, 2);
  assert.equal(byKey.acme.inFlight, 0);
  assert.equal(hostCalls, 0, '全部命中缓存时不请求 host');
  assert.deepEqual(out.orderedAccounts.map((x) => x.key), ['acme#b', 'acme', 'acme#c'], '其余账号保持排序相对顺序');
});

test('sessionAccount：本会话 serving 不在首位时被移到第一位，其余保持 quota 排序相对顺序', async () => {
  const now = Date.now();
  const usageA = { windows: [{ name: '5h', used: 10, limit: 100, resetsAt: iso(now + 3600e3) }] };
  const usageB = { windows: [{ name: '5h', used: 70, limit: 100, resetsAt: iso(now + 7200e3) }] };
  const usageC = { windows: [{ name: '5h', used: 30, limit: 100, resetsAt: iso(now + 10 * 3600e3) }] };
  // 紧迫度：A = 1h × 90% = 0.9h，B = 2h × 30% = 0.6h，C = 10h × 70% = 7h → quota 排序为 B、A、C；
  // 本会话 serving 是 C（quotaPicks 指向 B）验证：current 取 serving，且 C 被移到第一，其余保持 quota 顺序 B、A。
  const svc = makeService({ routing: 'quota', quotaLimit: 80 }, {
    serving: { s1: { provider: 'acme', account: 'acme#c', at: now } },
    quotaPicks: { acme: { account: 'acme#b', at: now } },
    usage: { acme: usageA, 'acme#b': usageB, 'acme#c': usageC },
  });
  svc.host.request = async () => ({ ok: true, usage: null });
  const out = await svc.sessionAccount('s1');
  assert.equal(out.currentAccountKey, 'acme#c');
  assert.equal(out.account.key, out.currentAccountKey, '胶囊显示的 account 与 current 同源');
  assert.deepEqual(out.orderedAccounts.map((x) => x.key), ['acme#c', 'acme#b', 'acme'], '当前账号 C 提到第一，其余保持 quota 顺序 B、A');
  assert.equal(out.orderedAccounts[0].current, true);
  assert.equal(out.orderedAccounts.filter((x) => x.current).length, 1);
});

test('sessionAccount：drain/rotate 当前账号以本会话 serving 为准，serving 缺失才回退 drains/stick；其他会话不影响', async () => {
  const now = Date.now();
  const usage = { windows: [{ name: '5h', used: 10, limit: 100, resetsAt: iso(now + 3600e3) }] };
  const cached = { acme: usage, 'acme#b': usage, 'acme#c': usage };
  // drain：全局 drains 指向 acme#c，但本会话 s1 的 serving 是 acme → 当前必须是 acme（与胶囊一致）。
  {
    const svc = makeService({ routing: 'drain' }, {
      serving: { s1: { provider: 'acme', account: 'acme', at: now } },
      drains: { acme: { account: 'acme#c', at: now } },
      usage: cached,
    });
    svc.host.request = async () => ({ ok: false, error: 'unexpected' });
    const out = await svc.sessionAccount('s1');
    assert.equal(out.routing, 'drain');
    assert.equal(out.currentAccountKey, 'acme');
    assert.equal(out.account.key, out.currentAccountKey);
    assert.deepEqual(out.orderedAccounts.map((x) => x.key), ['acme', 'acme#b', 'acme#c'], 'serving acme 在首，之后按列表顺序绕回');
    assert.equal(out.orderedAccounts[0].current, true);
  }
  // drain：本会话还没有 serving 账号（rec.account 为空）→ 回退 drains 指针 acme#c。
  {
    const svc = makeService({ routing: 'drain' }, {
      serving: { s1: { provider: 'acme', at: now } },
      drains: { acme: { account: 'acme#c', at: now } },
      usage: cached,
    });
    svc.host.request = async () => ({ ok: false, error: 'unexpected' });
    const out = await svc.sessionAccount('s1');
    assert.equal(out.currentAccountKey, 'acme#c');
    assert.deepEqual(out.orderedAccounts.map((x) => x.key), ['acme#c', 'acme', 'acme#b']);
    assert.equal(out.orderedAccounts[0].current, true);
  }
  // drain：serving 已不在账号列表（被移除）→ 回退 drains 指针。
  {
    const svc = makeService({ routing: 'drain' }, {
      serving: { s1: { provider: 'acme', account: 'acme#gone', at: now } },
      drains: { acme: { account: 'acme#c', at: now } },
      usage: cached,
    });
    svc.host.request = async () => ({ ok: false, error: 'unexpected' });
    const out = await svc.sessionAccount('s1');
    assert.equal(out.currentAccountKey, 'acme#c');
    assert.deepEqual(out.orderedAccounts.map((x) => x.key), ['acme#c', 'acme', 'acme#b']);
  }
  // drain：drains 为空且 serving 为空 → 无 current，保持原顺序。
  {
    const svc = makeService({ routing: 'drain' }, {
      serving: { s1: { provider: 'acme', at: now } },
      drains: {},
      usage: cached,
    });
    svc.host.request = async () => ({ ok: false, error: 'unexpected' });
    const out = await svc.sessionAccount('s1');
    assert.equal(out.currentAccountKey, '');
    assert.deepEqual(out.orderedAccounts.map((x) => x.key), ['acme', 'acme#b', 'acme#c']);
    assert.equal(out.orderedAccounts.every((x) => x.current === false), true);
  }
  // rotate：本会话 serving 与旧 stick 不同（s1 serving acme#b、stick acme；s2 serving acme#c、stick acme#b）→ 以 serving 为准。
  {
    const svc = makeService({ routing: 'rotate' }, {
      serving: { s1: { provider: 'acme', account: 'acme#b', at: now }, s2: { provider: 'acme', account: 'acme#c', at: now } },
      sticks: { acme: { s1: { account: 'acme', at: now }, s2: { account: 'acme#b', at: now } } },
      usage: cached,
    });
    svc.host.request = async () => ({ ok: false, error: 'unexpected' });
    const out1 = await svc.sessionAccount('s1');
    assert.equal(out1.currentAccountKey, 'acme#b');
    assert.equal(out1.account.key, out1.currentAccountKey);
    assert.deepEqual(out1.orderedAccounts.map((x) => x.key), ['acme#b', 'acme#c', 'acme']);
    assert.equal(out1.orderedAccounts[0].current, true);
    const out2 = await svc.sessionAccount('s2');
    assert.equal(out2.currentAccountKey, 'acme#c');
    assert.deepEqual(out2.orderedAccounts.map((x) => x.key), ['acme#c', 'acme', 'acme#b']);
    // 没有 serving 的会话 s3：回退本会话 stick；另一会话 s1 的 stick 不串用。
    const svc2 = makeService({ routing: 'rotate' }, {
      serving: { s3: { provider: 'acme', at: now } },
      sticks: { acme: { s1: { account: 'acme#b', at: now } } },
      usage: cached,
    });
    svc2.host.request = async () => ({ ok: false, error: 'unexpected' });
    const out3 = await svc2.sessionAccount('s3');
    assert.equal(out3.currentAccountKey, '');
    assert.deepEqual(out3.orderedAccounts.map((x) => x.key), ['acme', 'acme#b', 'acme#c']);
    const svc3 = makeService({ routing: 'rotate' }, {
      serving: { s3: { provider: 'acme', at: now } },
      sticks: { acme: { s1: { account: 'acme#b', at: now }, s3: { account: 'acme#c', at: now } } },
      usage: cached,
    });
    svc3.host.request = async () => ({ ok: false, error: 'unexpected' });
    const out4 = await svc3.sessionAccount('s3');
    assert.equal(out4.currentAccountKey, 'acme#c');
    assert.deepEqual(out4.orderedAccounts.map((x) => x.key), ['acme#c', 'acme', 'acme#b']);
  }
});

test('sessionAccount：order / 单账号也以本会话 serving 为当前账号并排第一；serving 缺失则保持原顺序无 current', async () => {
  const now = Date.now();
  const usage = { windows: [{ name: '5h', used: 10, limit: 100, resetsAt: iso(now + 3600e3) }] };
  const cached = { acme: usage, 'acme#b': usage, 'acme#c': usage };
  const svc = makeService({ routing: 'order' }, {
    serving: { s1: { provider: 'acme', account: 'acme#b', at: now } },
    sticks: { acme: { s1: { account: 'acme#c', at: now } } },
    usage: cached,
  });
  svc.host.request = async () => ({ ok: false, error: 'unexpected' });
  const out = await svc.sessionAccount('s1');
  assert.equal(out.routing, 'order');
  assert.equal(out.currentAccountKey, 'acme#b');
  assert.equal(out.account.key, out.currentAccountKey, '胶囊与面板当前账号一致');
  assert.deepEqual(out.orderedAccounts.map((x) => x.key), ['acme#b', 'acme', 'acme#c'], 'order 保持原相对顺序，仅把当前账号提到第一');
  assert.equal(out.orderedAccounts[0].current, true);
  assert.equal(out.orderedAccounts.filter((x) => x.current).length, 1);
  // order 且本会话还没有 serving 账号 → 保持原顺序、无 current。
  const noServing = makeService({ routing: 'order' }, {
    serving: { s1: { provider: 'acme', at: now } },
    sticks: { acme: { s1: { account: 'acme#c', at: now } } },
    usage: cached,
  });
  noServing.host.request = async () => ({ ok: false, error: 'unexpected' });
  const outNone = await noServing.sessionAccount('s1');
  assert.equal(outNone.currentAccountKey, '');
  assert.deepEqual(outNone.orderedAccounts.map((x) => x.key), ['acme', 'acme#b', 'acme#c']);
  assert.equal(outNone.orderedAccounts.every((x) => x.current === false), true);
  // 单账号 provider：routing 为 order，serving 即唯一账号 → current 指向它，旧字段照常。
  const single = makeService({ routing: 'order', accounts: [{ key: 'acme', label: 'acme@example.test', type: 'api' }] }, {
    serving: { s1: { provider: 'acme', account: 'acme', at: now } },
    usage: { acme: usage },
  });
  single.host.request = async () => ({ ok: false, error: 'unexpected' });
  const outSingle = await single.sessionAccount('s1');
  assert.equal(outSingle.currentAccountKey, 'acme');
  assert.deepEqual(outSingle.orderedAccounts.map((x) => x.key), ['acme']);
  assert.equal(outSingle.orderedAccounts[0].current, true);
  assert.deepEqual(outSingle.account, { key: 'acme', label: 'acme@example.test' });
});

test('sessionAccount：quotaLimit 与 status() 同口径（this.quotaLimits 覆盖 provider.quotaLimit，缺省 80）', async () => {
  const now = Date.now();
  const usage = { windows: [{ name: '5h', used: 10, limit: 100, resetsAt: iso(now + 3600e3) }] };
  const cached = { acme: usage, 'acme#b': usage, 'acme#c': usage };
  // provider.quotaLimit = 60，this.quotaLimits 无该 provider → 60。
  {
    const svc = makeService({ routing: 'quota', quotaLimit: 60 }, {
      serving: { s1: { provider: 'acme', account: 'acme', at: now } },
      usage: cached,
    });
    svc.host.request = async () => ({ ok: false, error: 'unexpected' });
    const st = svc.status();
    const prov = st.providers.find((p) => p.id === 'acme');
    const out = await svc.sessionAccount('s1');
    assert.equal(out.quotaLimit, 60);
    assert.equal(out.quotaLimit, prov.quotaLimit);
  }
  // this.quotaLimits[acme] = 45 覆盖 provider.quotaLimit = 60。
  {
    const svc = makeService({ routing: 'quota', quotaLimit: 60 }, {
      serving: { s1: { provider: 'acme', account: 'acme', at: now } },
      quotaLimits: { acme: 45 },
      usage: cached,
    });
    svc.host.request = async () => ({ ok: false, error: 'unexpected' });
    const st = svc.status();
    const prov = st.providers.find((p) => p.id === 'acme');
    const out = await svc.sessionAccount('s1');
    assert.equal(out.quotaLimit, 45);
    assert.equal(out.quotaLimit, prov.quotaLimit);
  }
  // 都没有 → 80。
  {
    const svc = makeService({ routing: 'quota', quotaLimit: undefined }, {
      serving: { s1: { provider: 'acme', account: 'acme', at: now } },
      usage: cached,
    });
    svc.host.request = async () => ({ ok: false, error: 'unexpected' });
    const out = await svc.sessionAccount('s1');
    assert.equal(out.quotaLimit, 80);
  }
  // 排序使用同一 quotaLimit：阈值 45 时 b（已用 50）被挡。
  {
    const usageA = { windows: [{ name: '5h', used: 10, limit: 100, resetsAt: iso(now + 3600e3) }] };
    const usageB = { windows: [{ name: '5h', used: 50, limit: 100, resetsAt: iso(now + 3600e3) }] };
    const svc = makeService({ routing: 'quota', quotaLimit: 45 }, {
      serving: { s1: { provider: 'acme', account: 'acme', at: now } },
      quotaLimits: { acme: 45 },
      usage: { acme: usageA, 'acme#b': usageB, 'acme#c': usageA },
    });
    svc.host.request = async () => ({ ok: false, error: 'unexpected' });
    const out = await svc.sessionAccount('s1');
    assert.equal(out.quotaLimit, 45);
    assert.equal(out.orderedAccounts[out.orderedAccounts.length - 1].key, 'acme#b', '达到 45% 阈值的账号排最后');
  }
});

test('sessionAccount：usage 优先缓存，缺失时只对 usage=true 的 provider 并发读取，失败/抛错只记 usageError', async () => {
  const now = Date.now();
  const cachedUsage = { windows: [{ name: '5h', used: 20, limit: 100, resetsAt: iso(now + 3600e3) }] };
  const fetchedUsage = { windows: [{ name: '5h', used: 35, limit: 100, resetsAt: iso(now + 3600e3) }] };
  const svc = makeService({ routing: 'quota', usage: true }, {
    serving: { s1: { provider: 'acme', account: 'acme', at: now } },
    usage: { acme: cachedUsage },
  });
  const calls = [];
  let active = 0;
  let maxActive = 0;
  svc.host.request = async (method, params) => {
    calls.push(params.account);
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    if (params.account === 'acme#b') return { ok: true, usage: fetchedUsage };
    if (params.account === 'acme#c') return { ok: false, error: '上游超时' };
    return { ok: true, usage: { windows: [] } };
  };
  const out = await svc.sessionAccount('s1');
  assert.deepEqual(calls.sort(), ['acme#b', 'acme#c'], '只读取缓存缺失的账号，当前账号命中缓存不重复读');
  assert.equal(maxActive, 2, '缺失账号并发读取（不串行）');
  assert.equal(out.ok, true);
  assert.equal(out.found, true);
  const byKey = Object.fromEntries(out.orderedAccounts.map((x) => [x.key, x]));
  assert.deepEqual(byKey.acme.usage, cachedUsage);
  assert.equal(byKey.acme.usageError, undefined);
  assert.deepEqual(byKey['acme#b'].usage, fetchedUsage);
  assert.equal(byKey['acme#b'].usageError, undefined);
  assert.equal(byKey['acme#c'].usage, null, '读取失败 → usage:null');
  assert.equal(byKey['acme#c'].usageError, '上游超时', '读取失败带 usageError');
  // 顶层 usage 是当前账号的读数，仍是缓存值。
  assert.deepEqual(out.usage, cachedUsage);
  // accountUsage 60s 缓存生效：第二次调用不重复请求 host。
  const before = calls.length;
  const out2 = await svc.sessionAccount('s1');
  assert.equal(calls.length, before, '第二次读取命中 60s 缓存');
  assert.equal(out2.ok, true);
  assert.deepEqual(out2.orderedAccounts.find((x) => x.key === 'acme#b').usage, fetchedUsage);
});

test('sessionAccount：host 抛错只记 usageError，不影响接口；顶层 usage 为错误对象时保持旧行为', async () => {
  const now = Date.now();
  const svc = makeService({ routing: 'quota', usage: true }, {
    serving: { s1: { provider: 'acme', account: 'acme', at: now } },
  });
  svc.host.request = async (_method, params) => {
    if (params.account === 'acme') throw new Error('连接被拒绝');
    return { ok: true, usage: { windows: [{ name: '5h', used: 10, limit: 100, resetsAt: iso(now + 3600e3) }] } };
  };
  const out = await svc.sessionAccount('s1');
  assert.equal(out.ok, true);
  assert.equal(out.found, true);
  assert.deepEqual(out.usage, { error: '连接被拒绝' }, '顶层 usage 保持 accountUsage 原有形状');
  const acct = out.orderedAccounts.find((x) => x.key === 'acme');
  assert.equal(acct.usage, null, '失败账号的 usage 为 null');
  assert.equal(acct.usageError, '连接被拒绝');
  const ok = out.orderedAccounts.find((x) => x.key === 'acme#b');
  assert.equal(ok.usageError, undefined);
  assert.equal(ok.usage.windows[0].used, 10);
});

test('sessionAccount：p.usage !== true 且无缓存时不调用 host，usage 为 null', async () => {
  const now = Date.now();
  const svc = makeService({ routing: 'quota', usage: false }, {
    serving: { s1: { provider: 'acme', account: 'acme', at: now } },
  });
  let calls = 0;
  svc.host.request = async () => { calls += 1; return { ok: true, usage: { windows: [] } }; };
  const out = await svc.sessionAccount('s1');
  assert.equal(calls, 0, '没有 usage hook 的插件不发起 usage 请求');
  assert.equal(out.ok, true);
  assert.equal(out.found, true);
  assert.equal(out.usage, null);
  for (const item of out.orderedAccounts) {
    assert.equal(item.usage, null);
    assert.equal(item.usageError, undefined);
  }
  // usage=true 但 host 返回无 usage 字段（null）也不报错。
  const svc2 = makeService({ routing: 'quota', usage: true }, {
    serving: { s1: { provider: 'acme', account: 'acme', at: now } },
  });
  svc2.host.request = async () => ({ ok: true, usage: null });
  const out2 = await svc2.sessionAccount('s1');
  assert.equal(out2.ok, true);
  assert.equal(out2.usage, null);
  assert.equal(out2.orderedAccounts.every((x) => x.usage === null && x.usageError === undefined), true);
});

test('sessionAccount：找不到会话 / provider 时返回 {ok:true, found:false}', async () => {
  const now = Date.now();
  const svc = makeService({ routing: 'quota' }, { serving: { s1: { provider: 'acme', account: 'acme', at: now } } });
  assert.deepEqual(await svc.sessionAccount('missing'), { ok: true, found: false });
  assert.deepEqual(await svc.sessionAccount(''), { ok: true, found: false });
  // serving 指向已不存在的 provider。
  svc.serving.gone = { provider: 'gone', account: 'x', at: now };
  assert.deepEqual(await svc.sessionAccount('gone'), { ok: true, found: false });
  // 空 serving / 未初始化时也不抛错。
  const empty = makeService({}, {});
  empty.serving = {};
  assert.deepEqual(await empty.sessionAccount('s1'), { ok: true, found: false });
});

test('sessionAccount：resting/rest 旧字段仍描述当前账号的休息状态', async () => {
  const now = Date.now();
  const usage = { windows: [{ name: '5h', used: 10, limit: 100, resetsAt: iso(now + 3600e3) }] };
  const until = now + 60_000;
  const svc = makeService({ routing: 'quota' }, {
    serving: { s1: { provider: 'acme', account: 'acme#b', at: now } },
    rest: { acme: { 'acme#b': { until, status: 429, error: 'HTTP 429', at: now } } },
    usage: { acme: usage, 'acme#b': usage, 'acme#c': usage },
  });
  svc.host.request = async () => ({ ok: false, error: 'unexpected' });
  const out = await svc.sessionAccount('s1');
  assert.equal(out.resting, true);
  assert.deepEqual(out.rest, { until, status: 429 });
  assert.equal(out.accounts.find((a) => a.key === 'acme#b').resting, true);
  assert.equal(out.accounts.find((a) => a.key === 'acme#b').until, until);
  assert.equal(out.accounts.find((a) => a.key === 'acme').resting, false);
  assert.equal(out.orderedAccounts.find((a) => a.key === 'acme#b').resting, true);
  assert.equal(out.orderedAccounts.find((a) => a.key === 'acme#b').until, until);
  // 休息中的当前账号仍在第一位（current）。
  assert.equal(out.orderedAccounts[0].key, 'acme#b');
  assert.equal(out.orderedAccounts[0].current, true);
});
test('回归：多会话共用同一 quota provider，面板「当前」必须跟本会话 serving（胶囊）一致，不被全局 quotaPicks 带偏', async () => {
  const now = Date.now();
  // 紧迫度：acme#b = 1h×40% = 0.4h（最紧）、acme#c = 1h×70% = 0.7h、acme = 10h×90% = 9h；
  // 会话 A（s1）上次由 acme 回答，会话 B（s2）上次由 acme#b 回答；全局 quotaPicks 只记最后一次（B 的 acme#b）。
  const usageA = { windows: [{ name: '5h', used: 10, limit: 100, resetsAt: iso(now + 10 * 3600e3) }] };
  const usageB = { windows: [{ name: '5h', used: 60, limit: 100, resetsAt: iso(now + 3600e3) }] };
  const usageC = { windows: [{ name: '5h', used: 30, limit: 100, resetsAt: iso(now + 3600e3) }] };
  const svc = makeService({ routing: 'quota', quotaLimit: 80 }, {
    serving: {
      s1: { provider: 'acme', account: 'acme', at: now },
      s2: { provider: 'acme', account: 'acme#b', at: now },
    },
    quotaPicks: { acme: { account: 'acme#b', at: now } },
    usage: { acme: usageA, 'acme#b': usageB, 'acme#c': usageC },
  });
  svc.host.request = async () => ({ ok: false, error: 'unexpected' });
  const a = await svc.sessionAccount('s1');
  // 会话 A：胶囊显示 data.account = acme；面板 currentAccountKey 与第一条 current 也必须是 acme，不能被 quotaPicks 的 acme#b 带偏。
  assert.deepEqual(a.account, { key: 'acme', label: 'acme@example.test' }, '胶囊 account 仍是本会话实际回答的账号');
  assert.equal(a.currentAccountKey, 'acme');
  assert.equal(a.currentAccountKey, a.account.key, '面板当前账号 === 胶囊账号');
  assert.equal(a.orderedAccounts[0].key, 'acme', '当前账号在第一位');
  assert.equal(a.orderedAccounts[0].current, true);
  assert.equal(a.orderedAccounts.filter((x) => x.current).length, 1);
  // 其余账号仍按 quota 紧迫度排序：B(0.4h) → C(0.7h)。
  assert.deepEqual(a.orderedAccounts.map((x) => x.key), ['acme', 'acme#b', 'acme#c'], '其余保持 quota 紧迫度顺序');
  // 同一时刻会话 B：current 是 B 的 serving acme#b。
  const b = await svc.sessionAccount('s2');
  assert.equal(b.account.key, 'acme#b');
  assert.equal(b.currentAccountKey, 'acme#b');
  assert.equal(b.orderedAccounts[0].key, 'acme#b');
  assert.equal(b.orderedAccounts[0].current, true);
  assert.equal(b.orderedAccounts.filter((x) => x.current).length, 1);
});

test('回归：drain 路由下多会话共用全局 drains 指针，面板「当前」仍跟本会话 serving 一致', async () => {
  const now = Date.now();
  const usage = { windows: [{ name: '5h', used: 10, limit: 100, resetsAt: iso(now + 3600e3) }] };
  const cached = { acme: usage, 'acme#b': usage, 'acme#c': usage };
  const svc = makeService({ routing: 'drain' }, {
    serving: {
      s1: { provider: 'acme', account: 'acme', at: now },
      s2: { provider: 'acme', account: 'acme#c', at: now },
    },
    drains: { acme: { account: 'acme#c', at: now } },
    usage: cached,
  });
  svc.host.request = async () => ({ ok: false, error: 'unexpected' });
  const a = await svc.sessionAccount('s1');
  assert.equal(a.account.key, 'acme');
  assert.equal(a.currentAccountKey, 'acme', 'drain 指针是全局的（acme#c），但会话 A 的当前必须是 serving acme');
  assert.equal(a.orderedAccounts[0].key, 'acme');
  assert.equal(a.orderedAccounts[0].current, true);
  // 排序仍按 drain 机制从当前账号绕回：acme → acme#b → acme#c。
  assert.deepEqual(a.orderedAccounts.map((x) => x.key), ['acme', 'acme#b', 'acme#c']);
  const b = await svc.sessionAccount('s2');
  assert.equal(b.currentAccountKey, 'acme#c');
  assert.equal(b.orderedAccounts[0].key, 'acme#c');
  assert.equal(b.orderedAccounts[0].current, true);
});

test('回归：rotate 路由用本会话 stick/serving，不受其它会话影响；serving 为空回退本会话 stick', async () => {
  const now = Date.now();
  const usage = { windows: [{ name: '5h', used: 10, limit: 100, resetsAt: iso(now + 3600e3) }] };
  const cached = { acme: usage, 'acme#b': usage, 'acme#c': usage };
  const svc = makeService({ routing: 'rotate' }, {
    serving: {
      s1: { provider: 'acme', account: 'acme#b', at: now },
      s2: { provider: 'acme', account: 'acme#c', at: now },
      s3: { provider: 'acme', at: now },
    },
    sticks: {
      acme: {
        s1: { account: 'acme', at: now },
        s2: { account: 'acme#b', at: now },
        s3: { account: 'acme#c', at: now },
      },
    },
    usage: cached,
  });
  svc.host.request = async () => ({ ok: false, error: 'unexpected' });
  const a = await svc.sessionAccount('s1');
  assert.equal(a.currentAccountKey, 'acme#b');
  assert.deepEqual(a.orderedAccounts.map((x) => x.key), ['acme#b', 'acme#c', 'acme'], '从本会话 serving 绕回，不串用其它会话的 stick');
  assert.equal(a.orderedAccounts[0].current, true);
  const b = await svc.sessionAccount('s2');
  assert.equal(b.currentAccountKey, 'acme#c');
  assert.deepEqual(b.orderedAccounts.map((x) => x.key), ['acme#c', 'acme', 'acme#b']);
  // s3 还没有 serving 记录 → 回退本会话 stick acme#c。
  const c = await svc.sessionAccount('s3');
  assert.equal(c.currentAccountKey, 'acme#c');
  assert.deepEqual(c.orderedAccounts.map((x) => x.key), ['acme#c', 'acme', 'acme#b']);
  assert.equal(c.orderedAccounts[0].current, true);
});

test('回归：order 路由下胶囊显示 serving，面板也把同一账号标为当前并排第一', async () => {
  const now = Date.now();
  const usage = { windows: [{ name: '5h', used: 10, limit: 100, resetsAt: iso(now + 3600e3) }] };
  const cached = { acme: usage, 'acme#b': usage, 'acme#c': usage };
  const svc = makeService({ routing: 'order' }, {
    serving: { s1: { provider: 'acme', account: 'acme#c', at: now } },
    usage: cached,
  });
  svc.host.request = async () => ({ ok: false, error: 'unexpected' });
  const out = await svc.sessionAccount('s1');
  assert.equal(out.account.key, 'acme#c');
  assert.equal(out.currentAccountKey, 'acme#c');
  assert.equal(out.orderedAccounts[0].key, 'acme#c');
  assert.equal(out.orderedAccounts[0].current, true);
  assert.deepEqual(out.orderedAccounts.map((x) => x.key), ['acme#c', 'acme', 'acme#b'], '其余保持原顺序');
});
