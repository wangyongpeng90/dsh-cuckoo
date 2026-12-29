// 一键测试所有休息账号的纯逻辑测试（261229-gn84a7）。
// 用假 probe / 假 sleep：不真实等待、不访问网络、不读写 ~/.dsh。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  REST_PROBE_INTERVAL_MS,
  classifyProbeResult,
  probeAllProgressText,
  probeAllSummaryText,
  restingAccountKeys,
  runProbeAll,
} from '../src/client/magpieProbeAll.ts';

const cleared = { ok: true, cleared: true, status: 200, message: '限制已解除，账号恢复可用' };
const unrestricted = { ok: true, cleared: false, status: 200, message: '账号当前未被限制，探测成功' };
const limited = { ok: false, cleared: false, limited: true, status: 429, message: '仍被限流，休息 30 分钟后会自动再试这个账号' };
const serverError = { ok: false, cleared: false, status: 500, error: 'HTTP 500', message: '探测失败' };

test('间隔常量：具名、非 0 且不小于 2 秒，避免连续请求触发上游频率限制', () => {
  assert.equal(typeof REST_PROBE_INTERVAL_MS, 'number');
  assert.ok(REST_PROBE_INTERVAL_MS >= 2000, '间隔至少 2 秒，实际 ' + REST_PROBE_INTERVAL_MS);
  assert.equal(REST_PROBE_INTERVAL_MS, 3000);
});

test('按顺序逐个探测所有账号，两次之间 sleep(间隔)，最后一个测完不再 sleep', async () => {
  const events = [];
  const progress = [];
  const results = [];
  const out = await runProbeAll({
    accounts: ['a', 'b', 'c'],
    probe: async (account) => { events.push('probe:' + account); return account === 'a' ? cleared : account === 'b' ? limited : serverError; },
    sleep: async (ms) => { events.push('sleep:' + ms); },
    onProgress: (p) => progress.push(p.phase + ':' + p.index + ':' + p.account),
    onResult: (r) => results.push(r.account + ':' + r.outcome),
  });
  assert.deepEqual(events, ['probe:a', 'sleep:' + REST_PROBE_INTERVAL_MS, 'probe:b', 'sleep:' + REST_PROBE_INTERVAL_MS, 'probe:c']);
  assert.deepEqual(progress, ['probing:1:a', 'waiting:1:b', 'probing:2:b', 'waiting:2:c', 'probing:3:c']);
  assert.deepEqual(results, ['a:cleared', 'b:limited', 'c:other']);
  assert.deepEqual(out, { total: 3, cleared: 1, unrestricted: 0, limited: 1, other: 1, results: [{ account: 'a', outcome: 'cleared' }, { account: 'b', outcome: 'limited' }, { account: 'c', outcome: 'other' }], cancelled: false });
});

test('单个账号：不调用 sleep，直接完成', async () => {
  const events = [];
  const out = await runProbeAll({
    accounts: ['only'],
    probe: async (account) => { events.push('probe:' + account); return cleared; },
    sleep: async (ms) => { events.push('sleep:' + ms); },
  });
  assert.deepEqual(events, ['probe:only']);
  assert.equal(out.cleared, 1);
  assert.equal(out.cancelled, false);
});

test('空列表：不探测、不 sleep，汇总全 0', async () => {
  const events = [];
  const out = await runProbeAll({ accounts: [], probe: async () => { events.push('probe'); }, sleep: async () => { events.push('sleep'); } });
  assert.deepEqual(events, []);
  assert.deepEqual(out, { total: 0, cleared: 0, unrestricted: 0, limited: 0, other: 0, results: [], cancelled: false });
  assert.equal(probeAllSummaryText(out), '已测试 0 个休息账号：已解除 0 个，已不在休息 0 个，仍限流 0 个，其它 0 个');
});

test('取消标志在两次探测之间置位：不再开始下一个账号，也不再 sleep 剩余间隔', async () => {
  let cancelled = false;
  const probed = [];
  const sleeps = [];
  const out = await runProbeAll({
    accounts: ['a', 'b', 'c'],
    probe: async (account) => { probed.push(account); if (account === 'a') cancelled = true; return cleared; },
    sleep: async (ms) => { sleeps.push(ms); },
    isCancelled: () => cancelled,
  });
  assert.deepEqual(probed, ['a']);
  assert.deepEqual(sleeps, [], '取消后不应再等待间隔');
  assert.equal(out.cancelled, true);
  assert.equal(out.cleared, 1);
  assert.equal(out.results.length, 1);
  assert.equal(probeAllSummaryText(out), '已取消测试：完成 1 / 3 个（已解除 1 个，已不在休息 0 个，仍限流 0 个，其它 0 个）');
});

test('取消发生在等待间隔期间：sleep 结束后不再探测剩余账号', async () => {
  let cancelled = false;
  const probed = [];
  const sleeps = [];
  const out = await runProbeAll({
    accounts: ['a', 'b', 'c'],
    probe: async (account) => { probed.push(account); return limited; },
    sleep: async (ms) => { sleeps.push(ms); cancelled = true; },
    isCancelled: () => cancelled,
  });
  assert.deepEqual(probed, ['a']);
  assert.deepEqual(sleeps, [REST_PROBE_INTERVAL_MS]);
  assert.equal(out.cancelled, true);
  assert.equal(out.limited, 1);
});

test('开始前已取消：一个账号都不探测', async () => {
  const probed = [];
  const out = await runProbeAll({ accounts: ['a', 'b'], probe: async (a) => { probed.push(a); return cleared; }, isCancelled: () => true });
  assert.deepEqual(probed, []);
  assert.equal(out.cancelled, true);
  assert.equal(out.results.length, 0);
});

test('分类统计：全部解除 / 部分限流 / 已不在休息 / 单次异常都正确归类且不中断后续账号', async () => {
  const allCleared = await runProbeAll({ accounts: ['a', 'b'], probe: async () => cleared, sleep: async () => {} });
  assert.equal(allCleared.cleared, 2);
  assert.equal(allCleared.limited, 0);
  assert.equal(allCleared.other, 0);
  assert.equal(allCleared.unrestricted, 0);
  assert.equal(probeAllSummaryText(allCleared), '已测试 2 个休息账号：已解除 2 个，已不在休息 0 个，仍限流 0 个，其它 0 个');

  const mixed = await runProbeAll({
    accounts: ['a', 'b', 'c', 'd', 'e'],
    probe: async (account) => {
      if (account === 'a') return cleared;
      if (account === 'b') return limited;
      if (account === 'c') return unrestricted;
      if (account === 'd') return serverError;
      throw new Error('网络断了');
    },
    sleep: async () => {},
  });
  assert.deepEqual({ total: mixed.total, cleared: mixed.cleared, unrestricted: mixed.unrestricted, limited: mixed.limited, other: mixed.other, cancelled: mixed.cancelled }, { total: 5, cleared: 1, unrestricted: 1, limited: 1, other: 2, cancelled: false });
  assert.deepEqual(mixed.results.map((r) => r.account + ':' + r.outcome), ['a:cleared', 'b:limited', 'c:unrestricted', 'd:other', 'e:other']);
  assert.equal(probeAllSummaryText(mixed), '已测试 5 个休息账号：已解除 1 个，已不在休息 1 个，仍限流 1 个，其它 2 个');
});

test('classifyProbeResult：ok:true 区分 cleared/unrestricted，429 归 limited，其余归 other', () => {
  assert.equal(classifyProbeResult(cleared), 'cleared');
  assert.equal(classifyProbeResult(unrestricted), 'unrestricted');
  assert.equal(classifyProbeResult(limited), 'limited');
  assert.equal(classifyProbeResult({ ok: false, cleared: false, status: 429, error: 'x' }), 'limited', '没有 limited 字段但 status 429 也归限流');
  assert.equal(classifyProbeResult(serverError), 'other');
  assert.equal(classifyProbeResult({ ok: false, cleared: false, status: 402, error: 'x' }), 'other');
  assert.equal(classifyProbeResult(null), 'other');
  assert.equal(classifyProbeResult(undefined), 'other');
});

test('进度与汇总文案', () => {
  const labels = { a: 'alice@example.test', b: 'bob@example.test' };
  assert.equal(probeAllProgressText({ phase: 'probing', index: 2, total: 5, account: 'b' }, (k) => labels[k] || k), '正在测试 2/5：bob@example.test…');
  assert.equal(probeAllProgressText({ phase: 'waiting', index: 1, total: 3, account: 'b', waitMs: 3000 }, (k) => labels[k] || k), '已完成 1/3，等待 3 秒后测试下一个：bob@example.test…');
  assert.equal(probeAllProgressText({ phase: 'probing', index: 1, total: 1, account: 'ghost' }, () => ''), '正在测试 1/1：ghost…', '没有 label 时回退账号 key');
});

test('restingAccountKeys：只取未过期的休息账号，保持账号列表顺序，忽略无效/过期条目', () => {
  const now = 1_000_000;
  const accounts = [{ key: 'a' }, { key: 'b' }, { key: 'c' }, { key: 'd' }, { key: 'e' }];
  const restMap = {
    a: { until: now - 1, status: 429 },
    b: { until: now + 60_000, status: 429 },
    c: undefined,
    d: { until: now + 1, status: 429 },
  };
  assert.deepEqual(restingAccountKeys(accounts, restMap, now), ['b', 'd']);
  assert.deepEqual(restingAccountKeys(accounts, null, now), []);
  assert.deepEqual(restingAccountKeys(accounts, { a: now + 5 }, now), ['a'], '兼容数字 until');
});
