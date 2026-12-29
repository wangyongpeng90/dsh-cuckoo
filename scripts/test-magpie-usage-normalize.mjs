// normalizeUsage 回归测试：覆盖 loader-host.js 的 /cuckoo/magpie/usage 归一化路径。
// 背景：feat/261229-csc6t7 曾写成 typeof u === 'object'（u 在 TDZ），调用必抛 ReferenceError。
import assert from 'node:assert/strict';
import { normalizeUsage } from '../lib/magpie/usage.js';

// 1. 正常返回：不应抛错，字段归一化正确
{
  const raw = {
    plan: 'Free plan',
    until: '2027-01-31T00:00:00.000Z',
    renew: 'auto',
    balance: '1,234',
    user: 'u@example.com',
    signIn: 'kept',
    windows: [
      { name: 'Credits', used: 12.5, limit: 100, amount: 12.5, unit: 'credits', resetsAt: '2027-01-01T00:00:00.000Z', resetSecs: 3600, span: 86400, aside: false, free: true, marker: 50 },
      { name: 'Total', used: 20, limit: 100, aside: true, credits: true, balance: 0, balanceText: '0 left' },
    ],
  };
  const out = normalizeUsage(raw);
  assert.equal(out.plan, 'Free plan');
  assert.equal(out.until, '2027-01-31T00:00:00.000Z');
  assert.equal(out.renew, 'auto');
  assert.equal(out.balance, '1,234');
  assert.equal(out.user, 'u@example.com');
  assert.equal(out.signIn, 'kept');
  assert.equal(out.windows.length, 2);
  const w = out.windows[0];
  assert.equal(w.name, 'Credits');
  assert.equal(w.used, 12.5);
  assert.equal(w.limit, 100);
  assert.equal(w.resetsAt, '2027-01-01T00:00:00.000Z');
  assert.equal(w.resetSecs, 3600);
  assert.equal(w.span, 86400);
  assert.equal(w.free, true);
  assert.equal(w.marker, 50);
  assert.equal(out.windows[1].aside, true);
  assert.equal(out.windows[1].credits, true);
  assert.equal(out.windows[1].balance, 0);
  assert.equal(out.windows[1].balanceText, '0 left');
  assert.equal(out.resets, null, '没有 resets 时返回 null');
}

// 2. 空 / 非对象入参不抛错（修复前这里必抛 ReferenceError）
for (const bad of [undefined, null, 'x', 42, [], true]) {
  const out = normalizeUsage(bad);
  assert.equal(out.plan, '');
  assert.deepEqual(out.windows, []);
  assert.equal(out.resets, null);
}

// 3. resets（限流重置卡）与 notRead 被保留
{
  const out = normalizeUsage({
    notRead: true,
    resets: { count: 2, until: '2027-02-01T00:00:00.000Z', byWindow: true, fiveHour: 1, weekly: 1, team: false,
      each: [{ id: ' r1 ', until: '2027-02-02T00:00:00.000Z', window: 'fiveHour' }, { id: 'x', window: 'other' }] },
  });
  assert.equal(out.notRead, true);
  assert.equal(out.resets.count, 2);
  assert.equal(out.resets.until, '2027-02-01T00:00:00.000Z');
  assert.equal(out.resets.byWindow, true);
  assert.equal(out.resets.fiveHour, 1);
  assert.equal(out.resets.weekly, 1);
  assert.equal(out.resets.team, false);
  assert.equal(out.resets.each.length, 2);
  assert.equal(out.resets.each[0].id, 'r1');
  assert.equal(out.resets.each[0].window, 'fiveHour');
  assert.equal(out.resets.each[1].window, '', '未知 window 归一化为空串');
}

// 4. 数字时间戳（秒/毫秒）与 resetSecs 归一化
{
  const out = normalizeUsage({ until: 1700000000, windows: [{ name: 'w', resetsAt: 1700000000000, resetSecs: 12.6, used: -5 }] });
  assert.equal(out.until, new Date(1700000000 * 1000).toISOString(), '秒级时间戳按秒处理');
  assert.equal(out.windows[0].resetsAt, new Date(1700000000000).toISOString(), '毫秒级时间戳原样');
  assert.equal(out.windows[0].resetSecs, 13, 'resetSecs 四舍五入');
  assert.equal(out.windows[0].used, 0, '负数 used 归零');
}

// 5. 非法 signIn / renew 归一化为空串
{
  const out = normalizeUsage({ signIn: 'weird', renew: 'weird' });
  assert.equal(out.signIn, '');
  assert.equal(out.renew, '');
}

console.log('normalizeUsage tests passed');