// 服务商详情「账号」页签顶部「所有账号总积分」的纯逻辑、组件/接入/样式/产物静态断言。
// 见 docs/requirements/270102-50n7a5-magpie-credits-total.md。
// 直接导入 src/client/magpieCreditsTotal.ts（Node 原生 TS 类型擦除），不依赖 React / 浏览器。
// 测试使用虚构 provider 与通用窗口形状，不出现任何真实插件名。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const {
  CREDITS_TITLE, CREDITS_UNIT, CREDITS_EMPTY_TEXT, CREDITS_LOADING_TEXT,
  accountCreditsOf, creditsTotalOf, formatCredits, creditsTotalText, normalizeUnit,
  creditsPercentText, creditsProgressVariant, creditsAccountLine,
} = await import('../src/client/magpieCreditsTotal.ts');

const src = read('src/client/MagpieCreditsTotal.tsx');
const logic = read('src/client/magpieCreditsTotal.ts');
const view = read('src/client/MagpieView.tsx');
const detail = read('src/client/magpieDetail.ts');
const css = read('src/client/cuckoo.css');
const bundle = read('client/client.js');

const clone = (v) => JSON.parse(JSON.stringify(v));

// ============ 1. accountCreditsOf：计数型汇总窗口 ============

test('汇总窗口 Total = 分项之和（分项为 aside）只取汇总窗口，不重复累加', () => {
  const usage = { windows: [
    { name: 'Plan credits', limit: 100, amount: 20, aside: true },
    { name: 'Bonus credits', limit: 275, amount: 60.96, aside: true },
    { name: 'Total credits', limit: 375, amount: 80.96 },
  ] };
  const r = accountCreditsOf(usage);
  assert.equal(r.kind, 'counted');
  assert.equal(r.total, 375);
  assert.equal(r.used, 80.96);
  assert.equal(r.remaining, 294.04);
  assert.equal(r.unit, '积分');
  assert.equal(r.source, 'Total credits');
});

test('汇总窗口：reportedSummary 严格口径（非 aside 分项、amount 相等）同样命中且只取一个', () => {
  const usage = { windows: [
    { name: 'Credits', limit: 100, amount: 20 },
    { name: 'Extra credits', limit: 275, amount: 60.96 },
    { name: 'Total credits', limit: 375, amount: 80.96, aside: true },
  ] };
  const r = accountCreditsOf(usage);
  assert.equal(r.kind, 'counted');
  assert.equal(r.total, 375);
  assert.equal(r.used, 80.96);
  assert.equal(r.remaining, 294.04);
  assert.equal(r.source, 'Total credits');
});

test('汇总窗口：相对误差 <= 0.5% 也算汇总；多个候选优先非 aside', () => {
  const near = accountCreditsOf({ windows: [
    { name: 'Part one', limit: 100, amount: 10 },
    { name: 'Part two', limit: 200, amount: 20 },
    { name: 'Whole', limit: 301, amount: 30 },
  ] });
  assert.equal(near.kind, 'counted');
  assert.equal(near.total, 301);
  assert.equal(near.used, 30);
  assert.equal(near.remaining, 271);
  assert.equal(near.source, 'Whole');

  const multi = accountCreditsOf({ windows: [
    { name: 'P1', limit: 100, amount: 10 },
    { name: 'P2', limit: 100, amount: 10 },
    { name: 'Total Aside', limit: 200, amount: 20, aside: true },
    { name: 'Total Main', limit: 200, amount: 20 },
  ] });
  assert.equal(multi.kind, 'counted');
  assert.equal(multi.source, 'Total Main', '并列时优先非 aside 的候选');
  assert.equal(multi.total, 200);
  assert.equal(multi.remaining, 180);
});

test('无汇总窗口时按积分类分项窗口求和（Credits + Extra credits），aside 不排除', () => {
  const r = accountCreditsOf({ windows: [
    { name: 'Credits', limit: 100, amount: 20 },
    { name: 'Extra credits', limit: 275, amount: 50, aside: true },
  ] });
  assert.equal(r.kind, 'counted');
  assert.equal(r.total, 375);
  assert.equal(r.used, 70);
  assert.equal(r.remaining, 305);
  assert.equal(r.unit, '积分');
  assert.equal(r.source, 'Credits,Extra credits');

  const single = accountCreditsOf({ windows: [{ name: 'Credits', limit: 100, amount: 20, aside: true }] });
  assert.equal(single.kind, 'counted');
  assert.equal(single.remaining, 80);
  assert.equal(single.source, 'Credits');
});

test('token 估算窗口 / 限流窗口不参与积分汇总', () => {
  const token = accountCreditsOf({ windows: [
    { name: 'Credits', limit: 100, amount: 20 },
    { name: 'deepseek-v4.1-flash tokens (est.)', limit: 50000000, amount: 1000000, aside: true },
  ] });
  assert.equal(token.kind, 'counted');
  assert.equal(token.total, 100, 'token 窗口的 limit 不计入');
  assert.equal(token.used, 20);
  assert.equal(token.remaining, 80);

  const tokenCredits = accountCreditsOf({ windows: [{ name: 'Token credits', limit: 1000, amount: 100, credits: true }] });
  assert.equal(tokenCredits.kind, 'none', '名称/单位含 token 的窗口即使 credits:true 也排除');
  assert.equal(tokenCredits.remaining, null);

  const rateOnly = accountCreditsOf({ windows: [
    { name: '5-hour window', used: 80, limit: 100, amount: 80 },
    { name: 'Weekly', used: 20, limit: 1000, amount: 200 },
  ] });
  assert.equal(rateOnly.kind, 'none', '只有限流窗口、无余额 → 无可用读数');
  assert.equal(rateOnly.remaining, null);
  assert.equal(rateOnly.total, null);
  assert.equal(rateOnly.used, null);
});

test('积分类识别：credits:true / 名称或单位命中通用措辞（credit|积分|point，含「点」）', () => {
  const byFlag = accountCreditsOf({ windows: [{ name: 'Mystery', limit: 100, amount: 10, credits: true }] });
  assert.equal(byFlag.kind, 'counted');
  assert.equal(byFlag.remaining, 90);
  assert.equal(byFlag.source, 'Mystery');

  const byZhName = accountCreditsOf({ windows: [{ name: '月度积分', limit: 200, amount: 50 }] });
  assert.equal(byZhName.kind, 'counted');
  assert.equal(byZhName.total, 200);
  assert.equal(byZhName.remaining, 150);

  const byUnit = accountCreditsOf({ windows: [{ name: 'Monthly', unit: 'points', limit: 100, amount: 10 }] });
  assert.equal(byUnit.kind, 'counted');
  assert.equal(byUnit.remaining, 90);
  assert.equal(byUnit.unit, '积分');

  const byDian = accountCreditsOf({ windows: [{ name: '每月', unit: '点', limit: 100, amount: 10 }] });
  assert.equal(byDian.kind, 'counted');
  assert.equal(byDian.remaining, 90);
  assert.equal(byDian.unit, '积分');

  const unknown = accountCreditsOf({ windows: [{ name: 'Mystery', limit: 100, amount: 10 }] });
  assert.equal(unknown.kind, 'none', '未知名称且非积分类/无余额 → 回退 none，不瞎猜');
});

test('amount===0 && used>0 按百分比估算已用；amount > limit 剩余为 0', () => {
  const est = accountCreditsOf({ windows: [{ name: 'Credits', limit: 200, amount: 0, used: 25 }] });
  assert.equal(est.kind, 'counted');
  assert.equal(est.total, 200);
  assert.equal(est.used, 50);
  assert.equal(est.remaining, 150);

  const estMissing = accountCreditsOf({ windows: [{ name: 'Credits', limit: 80, used: 50 }] });
  assert.equal(estMissing.used, 40, 'amount 缺失同样按百分比估算');
  assert.equal(estMissing.remaining, 40);

  const over = accountCreditsOf({ windows: [{ name: 'Credits', limit: 100, amount: 150 }] });
  assert.equal(over.kind, 'counted');
  assert.equal(over.total, 100);
  assert.equal(over.used, 150);
  assert.equal(over.remaining, 0, '剩余不小于 0');
});

// ============ 2. accountCreditsOf：余额型 / 非法值 ============

test('纯余额窗口（limit<=0 的钱包窗口优先），total/used 为 null', () => {
  const wallet = accountCreditsOf({ windows: [{ name: 'Wallet', balance: 12.5, limit: 0, unit: 'credits' }] });
  assert.equal(wallet.kind, 'balance');
  assert.equal(wallet.remaining, 12.5);
  assert.equal(wallet.total, null);
  assert.equal(wallet.used, null);
  assert.equal(wallet.unit, '积分');
  assert.equal(wallet.source, 'Wallet');

  const preferWallet = accountCreditsOf({ windows: [
    { name: 'Plan', balance: 5, limit: 100, amount: 10 },
    { name: 'Wallet', balance: 12.5, limit: 0 },
  ] });
  assert.equal(preferWallet.kind, 'balance');
  assert.equal(preferWallet.remaining, 12.5, '优先 limit<=0 的钱包窗口');
  assert.equal(preferWallet.source, 'Wallet');

  const anyBalance = accountCreditsOf({ windows: [{ name: 'Plan', balance: 5, limit: 100, amount: 10, unit: 'USD' }] });
  assert.equal(anyBalance.kind, 'balance');
  assert.equal(anyBalance.remaining, 5);
  assert.equal(anyBalance.unit, '$');

  const unnamed = accountCreditsOf({ windows: [{ name: '', balance: 3, limit: 0 }] });
  assert.equal(unnamed.kind, 'balance');
  assert.equal(unnamed.source, 'balance');
});

test('无余额窗口时回退顶层 usage.balance 字符串解析数字与单位', () => {
  const en = accountCreditsOf({ windows: [], balance: '12.5 credits left' });
  assert.equal(en.kind, 'balance');
  assert.equal(en.remaining, 12.5);
  assert.equal(en.unit, '积分');
  assert.equal(en.source, 'balance');
  assert.equal(en.total, null);
  assert.equal(en.used, null);

  const zh = accountCreditsOf({ balance: '4529 积分' });
  assert.equal(zh.kind, 'balance');
  assert.equal(zh.remaining, 4529);
  assert.equal(zh.unit, '积分');

  const comma = accountCreditsOf({ balance: '1,234.5 credits' });
  assert.equal(comma.remaining, 1234.5);

  const usd = accountCreditsOf({ balance: 'Balance: $12.50' });
  assert.equal(usd.remaining, 12.5);
  assert.equal(usd.unit, '$');

  const rmb = accountCreditsOf({ balance: '¥30 元' });
  assert.equal(rmb.remaining, 30);
  assert.equal(rmb.unit, '¥');

  const withWindow = accountCreditsOf({ windows: [{ name: 'Wallet', balance: 7, limit: 0 }], balance: '12.5 credits left' });
  assert.equal(withWindow.remaining, 7, '窗口 balance 优先于顶层字符串');
  assert.equal(withWindow.source, 'Wallet');

  const ratePlusBalance = accountCreditsOf({ windows: [{ name: 'Weekly', used: 20, limit: 1000, amount: 200 }], balance: '9 credits left' });
  assert.equal(ratePlusBalance.kind, 'balance', '限流窗口不参与计数，回退余额字符串');
  assert.equal(ratePlusBalance.remaining, 9);
});

test('缺数据 / 非法值 / usage.error 返回 none，不产生 NaN', () => {
  for (const bad of [null, undefined, 'x', 42, {}]) {
    const r = accountCreditsOf(bad);
    assert.equal(r.kind, 'none');
    assert.equal(r.remaining, null);
    assert.equal(Number.isNaN(r.remaining), false);
  }
  const err = accountCreditsOf({ error: 'boom', windows: [{ name: 'Credits', limit: 100, amount: 20 }] });
  assert.equal(err.kind, 'none', 'usage.error 非空视为无读数');

  const nan = accountCreditsOf({ windows: [{ name: 'Credits', limit: NaN, amount: 'abc' }, { name: 'Wallet', balance: 'oops' }] });
  assert.equal(nan.kind, 'none');
  assert.equal(nan.remaining, null);
  assert.equal(Number.isNaN(nan.total), false);
  assert.equal(Number.isNaN(nan.used), false);

  const dirty = accountCreditsOf({ windows: [null, 5, 'x', { name: 'Credits', limit: 100, amount: 10 }] });
  assert.equal(dirty.kind, 'counted');
  assert.equal(dirty.remaining, 90);

  const zeroLimit = accountCreditsOf({ windows: [{ name: 'Credits', limit: 0, amount: 10 }] });
  assert.equal(zeroLimit.kind, 'none', 'limit<=0 不是计数窗口，也不产生负数余额');
});

test('normalizeUnit：通用单位归一化与未知单位原样 trim', () => {
  for (const s of ['', '  ', null, undefined, 'credit', 'Credits', 'CREDITS', '积分', 'point', 'points', 'Points', '点']) {
    assert.equal(normalizeUnit(s), '积分', 'unit=' + String(s));
  }
  for (const s of ['$', 'USD', 'usd', 'dollar', 'Dollars']) assert.equal(normalizeUnit(s), '$', 'unit=' + s);
  for (const s of ['¥', '￥', 'rmb', 'CNY', '元']) assert.equal(normalizeUnit(s), '¥', 'unit=' + s);
  assert.equal(normalizeUnit(' MB '), 'MB');
  assert.equal(normalizeUnit('tokens'), 'tokens');
  assert.equal(normalizeUnit('requests'), 'requests');
});

// ============ 3. creditsTotalOf：多账号汇总 / 缺数据 / 多单位 / percent ============

test('多账号求和：剩余 = 计数型剩余 + 余额型余额；共 = 计数型上限之和；纯余额不计入分母', () => {
  const accounts = [
    { key: 'a', label: '账号甲' },
    { key: 'b', label: '账号乙' },
    { key: 'c', label: '账号丙' },
    { key: 'd', label: '账号丁' },
    { key: 'e', label: '账号戊' },
  ];
  const usageByAccount = {
    a: { ok: true, usage: { windows: [
      { name: 'Plan credits', limit: 100, amount: 20, aside: true },
      { name: 'Bonus credits', limit: 275, amount: 60.96, aside: true },
      { name: 'Total credits', limit: 375, amount: 80.96 },
    ] } },
    b: { ok: true, usage: { windows: [{ name: 'Credits', limit: 100, amount: 20 }] } },
    c: { ok: true, usage: { windows: [{ name: 'Wallet', balance: 12.5, limit: 0 }] } },
    e: { ok: false, error: '读取失败' },
  };
  const beforeAccounts = clone(accounts);
  const beforeUsage = clone(usageByAccount);
  const view = creditsTotalOf(accounts, usageByAccount);
  assert.equal(view.ok, true);
  assert.equal(view.unit, '积分');
  assert.equal(view.remaining, 386.54);
  assert.equal(view.total, 475);
  assert.equal(view.used, 100.96);
  assert.equal(view.balanceRemaining, 12.5);
  assert.equal(view.percent, (100.96 / 475) * 100);
  assert.equal(view.counted, 2);
  assert.equal(view.balanceOnly, 1);
  assert.equal(view.missing, 2);
  assert.equal(view.excluded, 0);
  assert.deepEqual(view.missingLabels, ['账号丁', '账号戊']);
  assert.deepEqual(view.excludedLabels, []);
  assert.deepEqual(view.accounts.map((x) => x.key), ['a', 'b', 'c', 'd', 'e'], '明细保持传入顺序');
  assert.equal(view.accounts[0].kind, 'counted');
  assert.equal(view.accounts[0].remaining, 294.04);
  assert.equal(view.accounts[2].kind, 'balance');
  assert.equal(view.accounts[2].remaining, 12.5);
  assert.equal(view.accounts[3].kind, 'none');
  assert.equal(view.accounts[3].remaining, null);
  assert.deepEqual(accounts, beforeAccounts, '不修改 accounts 入参');
  assert.deepEqual(usageByAccount, beforeUsage, '不修改 usageByAccount 入参');
});

test('缺数据 / 读取失败 / usage 缺失 / usage.error 计入 missing，不当作 0', () => {
  const accounts = [
    { key: 'x', label: '无结果' },
    { key: 'y', label: '读取失败' },
    { key: 'z', label: '无用量' },
    { key: 'w', label: '用量报错' },
    { key: 'v', label: '失败但带旧用量' },
  ];
  const usageByAccount = {
    y: { ok: false, error: 'fail', usage: { windows: [{ name: 'Credits', limit: 100, amount: 10 }] } },
    z: { ok: true },
    w: { ok: true, usage: { error: 'boom', windows: [{ name: 'Credits', limit: 100, amount: 10 }] } },
    v: { ok: false, usage: { windows: [{ name: 'Credits', limit: 100, amount: 10 }] } },
  };
  const view = creditsTotalOf(accounts, usageByAccount);
  assert.equal(view.ok, false);
  assert.equal(view.unit, '积分');
  assert.equal(view.remaining, 0);
  assert.equal(view.total, 0);
  assert.equal(view.used, 0);
  assert.equal(view.balanceRemaining, 0);
  assert.equal(view.percent, null);
  assert.equal(view.counted, 0);
  assert.equal(view.balanceOnly, 0);
  assert.equal(view.missing, 5);
  assert.deepEqual(view.missingLabels, ['无结果', '读取失败', '无用量', '用量报错', '失败但带旧用量']);
  assert.deepEqual(view.accounts.map((x) => x.kind), ['none', 'none', 'none', 'none', 'none']);

  const oneMissing = creditsTotalOf([
    { key: 'ok1', label: '正常号' },
    { key: 'gone', label: '缺数据号' },
  ], { ok1: { ok: true, usage: { windows: [{ name: 'Credits', limit: 100, amount: 20 }] } } });
  assert.equal(oneMissing.missing, 1);
  assert.deepEqual(oneMissing.missingLabels, ['缺数据号']);
  assert.equal(oneMissing.remaining, 80, '缺数据账号不计为 0 也不影响正常账号读数');
  assert.equal(oneMissing.counted, 1);
});

test('休息 / 封禁但有用量读数的账号照常计入；label 为空回退 key', () => {
  const accounts = [
    { key: 'r', label: '休息号', rest: { until: Date.now() + 60000, status: 429 } },
    { key: 'b', label: '封禁号', banned: true },
    { key: 'k' },
  ];
  const usageByAccount = {
    r: { ok: true, usage: { windows: [{ name: 'Credits', limit: 100, amount: 20 }] } },
    b: { ok: true, usage: { banned: true, windows: [{ name: 'Credits', limit: 100, amount: 50 }] } },
    k: { ok: true, usage: { windows: [{ name: 'Credits', limit: 100, amount: 10 }] } },
  };
  const view = creditsTotalOf(accounts, usageByAccount);
  assert.equal(view.ok, true);
  assert.equal(view.counted, 3);
  assert.equal(view.missing, 0);
  assert.equal(view.remaining, 80 + 50 + 90);
  assert.equal(view.total, 300);
  assert.equal(view.used, 80);
  assert.equal(view.accounts[2].label, 'k', 'label 为空回退 key');
});

test('多单位：只汇总账号数最多的主单位，其余记 excluded 与 excludedLabels', () => {
  const accounts = [
    { key: 'u1', label: '积分1' },
    { key: 'u2', label: '积分2' },
    { key: 'd1', label: '美元1' },
  ];
  const usageByAccount = {
    u1: { ok: true, usage: { windows: [{ name: 'Credits', limit: 100, amount: 20 }] } },
    u2: { ok: true, usage: { windows: [{ name: 'Credits', limit: 100, amount: 50 }] } },
    d1: { ok: true, usage: { windows: [{ name: 'Wallet', balance: 5, limit: 0, unit: '$' }] } },
  };
  const view = creditsTotalOf(accounts, usageByAccount);
  assert.equal(view.ok, true);
  assert.equal(view.unit, '积分');
  assert.equal(view.remaining, 130);
  assert.equal(view.total, 200);
  assert.equal(view.used, 70);
  assert.equal(view.balanceRemaining, 0);
  assert.equal(view.counted, 2);
  assert.equal(view.balanceOnly, 0);
  assert.equal(view.excluded, 1);
  assert.deepEqual(view.excludedLabels, ['美元1']);
  assert.equal(view.missing, 0);
  assert.equal(view.percent, 35);
});

test('多单位并列：账号数并列取 remaining 更大的一组；再并列取先出现的一组', () => {
  const accounts = [
    { key: 'u1', label: '积分1' }, { key: 'u2', label: '积分2' },
    { key: 'd1', label: '美元1' }, { key: 'd2', label: '美元2' },
  ];
  const credits = (amount) => ({ ok: true, usage: { windows: [{ name: 'Credits', limit: 100, amount }] } });
  const usd = (balance) => ({ ok: true, usage: { windows: [{ name: 'Wallet', balance, limit: 0, unit: '$' }] } });
  const larger = creditsTotalOf(accounts, { u1: credits(20), u2: credits(50), d1: usd(60), d2: usd(69) });
  assert.equal(larger.unit, '积分', '账号数并列 2:2，积分组 remaining 130 > 美元组 129');
  assert.equal(larger.remaining, 130);
  assert.equal(larger.excluded, 2);
  assert.deepEqual(larger.excludedLabels, ['美元1', '美元2']);

  const tie = creditsTotalOf(accounts, { u1: credits(20), u2: credits(50), d1: usd(60), d2: usd(70) });
  assert.equal(tie.unit, '积分', '账号数与 remaining 都并列时取先出现的单位');
  assert.equal(tie.remaining, 130);
  assert.equal(tie.excluded, 2);
  assert.deepEqual(tie.excludedLabels, ['美元1', '美元2']);

  const firstUsd = creditsTotalOf([
    { key: 'd1', label: '美元1' }, { key: 'd2', label: '美元2' },
    { key: 'u1', label: '积分1' }, { key: 'u2', label: '积分2' },
  ], { u1: credits(20), u2: credits(50), d1: usd(60), d2: usd(70) });
  assert.equal(firstUsd.unit, '$', '美元先出现则取美元');
  assert.deepEqual(firstUsd.excludedLabels, ['积分1', '积分2']);
});

test('percent 边界：0、<1%、1 位小数、整数、100% 封顶与 null', () => {
  const one = (usage) => creditsTotalOf([{ key: 'a', label: 'A' }], { a: { ok: true, usage } });
  const counted = (amount, limit = 100) => ({ windows: [{ name: 'Credits', limit, amount }] });

  const zero = one(counted(0));
  assert.equal(zero.percent, 0);
  assert.equal(creditsTotalText(zero).percentText, '0%');
  assert.equal(creditsTotalText(zero).detailText, '已用 0（0%） · 共 1 个账号');

  const tiny = one(counted(0.5));
  assert.equal(tiny.percent, 0.5);
  assert.equal(creditsTotalText(tiny).percentText, '<1%');
  assert.equal(creditsTotalText(tiny).detailText, '已用 0.5（<1%） · 共 1 个账号');

  const decimal = one(counted(2.5));
  assert.equal(creditsTotalText(decimal).percentText, '2.5%');
  assert.equal(creditsTotalText(decimal).detailText, '已用 2.5（2.5%） · 共 1 个账号');

  const integer = one(counted(45.4));
  assert.equal(creditsTotalText(integer).percentText, '45%');
  assert.equal(creditsTotalText(integer).detailText, '已用 45.4（45%） · 共 1 个账号');

  const capped = one(counted(150));
  assert.equal(capped.percent, 100, 'used > total 时 percent 封顶 100');
  assert.equal(capped.remaining, 0);
  assert.equal(creditsTotalText(capped).percentText, '100%');
  assert.equal(creditsTotalText(capped).detailText, '已用 150（100%） · 共 1 个账号');

  const balanceOnly = one({ windows: [{ name: 'Wallet', balance: 12.5, limit: 0 }] });
  assert.equal(balanceOnly.percent, null);
  assert.equal(creditsTotalText(balanceOnly).percentText, '');
  assert.equal(creditsTotalText(balanceOnly).remainingText, '剩余 12.5');
  assert.equal(creditsTotalText(balanceOnly).detailText, '共 1 个账号');

  assert.equal(creditsPercentText(null), '');
  assert.equal(creditsPercentText(100.1), '100%');
  assert.equal(creditsPercentText(9.5), '9.5%');
  assert.equal(creditsPercentText(10), '10%');
  assert.equal(creditsProgressVariant(null), 'accent');
  assert.equal(creditsProgressVariant(0), 'accent');
  assert.equal(creditsProgressVariant(89.9), 'accent');
  assert.equal(creditsProgressVariant(90), 'warning');
  assert.equal(creditsProgressVariant(99.9), 'warning');
  assert.equal(creditsProgressVariant(100), 'error');
});

// ============ 4. formatCredits / creditsTotalText ============

test('formatCredits：千分位、最多 2 位小数、去尾零、整数不带小数点、非法值回退 0', () => {
  assert.equal(formatCredits(1234.5), '1,234.5');
  assert.equal(formatCredits(375), '375');
  assert.equal(formatCredits(14323.04), '14,323.04');
  assert.equal(formatCredits(0), '0');
  assert.equal(formatCredits(294.04000000000002), '294.04');
  assert.equal(formatCredits(0.1 + 0.2), '0.3');
  assert.equal(formatCredits(1234567.891), '1,234,567.89');
  assert.equal(formatCredits(999.999), '1,000');
  assert.equal(formatCredits(0.004), '0');
  assert.equal(formatCredits(-12.5), '-12.5');
  assert.equal(formatCredits(NaN), '0');
  assert.equal(formatCredits('x'), '0');
  assert.equal(formatCredits(undefined), '0');
});

test('creditsTotalText：ok:false 空态文案与空字段', () => {
  const view = creditsTotalOf([{ key: 'a', label: 'A' }], {});
  const text = creditsTotalText(view);
  assert.equal(text.title, '所有账号总积分');
  assert.equal(text.title, CREDITS_TITLE);
  assert.equal(text.remainingText, '');
  assert.equal(text.detailText, '');
  assert.equal(text.percentText, '');
  assert.equal(text.emptyText, '暂无用量数据，点「刷新用量」读取各账号积分');
  assert.equal(text.emptyText, CREDITS_EMPTY_TEXT);
  assert.ok(text.ariaLabel.includes('所有账号总积分'));
  assert.equal(CREDITS_LOADING_TEXT, '正在读取用量…');
});

test('creditsTotalText：剩余/共/含余额、已用百分比、账号数、无数据、其他单位', () => {
  const countedOnly = creditsTotalOf([{ key: 'a', label: 'A' }], { a: { ok: true, usage: { windows: [{ name: 'Credits', limit: 375, amount: 80.96 }] } } });
  const t1 = creditsTotalText(countedOnly);
  assert.equal(t1.title, '所有账号总积分');
  assert.equal(t1.remainingText, '剩余 294.04 / 共 375');
  assert.equal(t1.percentText, '22%');
  assert.equal(t1.detailText, '已用 80.96（22%） · 共 1 个账号');
  assert.equal(t1.emptyText, '');
  assert.ok(t1.ariaLabel.includes('所有账号总积分') && t1.ariaLabel.includes('剩余 294.04 / 共 375') && t1.ariaLabel.includes('积分'));

  const all = creditsTotalOf([
    { key: 'a', label: '积分号' },
    { key: 'b', label: '余额号' },
    { key: 'c', label: '无数据号' },
    { key: 'd', label: '美元号' },
  ], {
    a: { ok: true, usage: { windows: [{ name: 'Credits', limit: 100, amount: 20 }] } },
    b: { ok: true, usage: { windows: [{ name: 'Wallet', balance: 5, limit: 0 }] } },
    d: { ok: true, usage: { windows: [{ name: 'Wallet', balance: 5, limit: 0, unit: '$' }] } },
  });
  const t2 = creditsTotalText(all);
  assert.equal(t2.remainingText, '剩余 85 / 共 100（含余额 5）');
  assert.equal(t2.detailText, '已用 20（20%） · 共 2 个账号 · 1 个无数据 · 1 个其他单位未计入');
  assert.equal(t2.percentText, '20%');
  assert.ok(t2.ariaLabel.includes('剩余 85 / 共 100（含余额 5）'));
  assert.ok(t2.ariaLabel.includes('1 个无数据') && t2.ariaLabel.includes('1 个其他单位未计入'));

  const big = creditsTotalOf([{ key: 'a', label: 'A' }], { a: { ok: true, usage: { windows: [{ name: 'Credits', limit: 20000, amount: 5676.96 }] } } });
  const t3 = creditsTotalText(big);
  assert.equal(t3.remainingText, '剩余 14,323.04 / 共 20,000');
  assert.equal(t3.detailText, '已用 5,676.96（28%） · 共 1 个账号');
});

test('creditsAccountLine：逐账号明细文案（计数型 / 余额型 / 无数据）', () => {
  assert.equal(creditsAccountLine({ kind: 'counted', remaining: 294.04, total: 375 }), '剩余 294.04 / 共 375');
  assert.equal(creditsAccountLine({ kind: 'balance', remaining: 12.5, total: null }), '余额 12.5');
  assert.equal(creditsAccountLine({ kind: 'none', remaining: null, total: null }), '无数据');
  assert.equal(creditsAccountLine(null), '无数据');
});

test('空 accounts / 非法入参不抛错', () => {
  const empty = creditsTotalOf([], {});
  assert.equal(empty.ok, false);
  assert.equal(empty.missing, 0);
  assert.deepEqual(empty.accounts, []);
  assert.equal(creditsTotalOf(null, null).ok, false);
  assert.equal(creditsTotalOf([null, 5, 'x', { key: 'a' }], { a: { ok: true, usage: { windows: [{ name: 'Credits', limit: 10, amount: 1 }] } } }).ok, true);
});

// ============ 5. 通用性约束 ============

test('通用性：新模块不按插件名/provider id/模型 id 写死，复用 magpieDetail 的 reportedSummary', () => {
  assert.match(logic, /import \{ reportedSummary, usageWindowsOf \} from '\.\/magpieDetail\.ts'/);
  assert.match(logic, /reportedSummary\(wins\)/);
  assert.match(detail, /export function reportedSummary\(wins: any\[\]\)/);
  assert.match(detail, /return candidates\.length === 1 \? candidates\[0\] : null;/);
  const realNames = /workbuddy|qoder|trae|kiro|raccoon|opencode|deepseek|claude|codex|gemini/i;
  assert.doesNotMatch(logic, realNames);
  assert.doesNotMatch(src, realNames);
  assert.doesNotMatch(logic, /from 'react|@astryxdesign/);
});

// ============ 6. 组件 / 接入 / 样式 / 产物静态断言 ============

test('MagpieCreditsTotal.tsx：只用 Astryx 组件，无原生 div/span、无硬编码 hex/px、不 import CSS', () => {
  for (const name of ['Card', 'Stack', 'Text', 'ProgressBar', 'Tooltip']) {
    assert.match(src, new RegExp("from '@astryxdesign/core/" + name + "'"));
  }
  assert.match(src, /import \{ useMemo \} from 'react';/);
  assert.match(src, /creditsTotalOf\(accounts, usageByAccount\)/);
  assert.match(src, /creditsTotalText\(view\)/);
  assert.doesNotMatch(src, /<div[\s>]/);
  assert.doesNotMatch(src, /<span[\s>]/);
  assert.doesNotMatch(src, /<p[\s>]/);
  assert.doesNotMatch(src, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(src, /\d+(?:\.\d+)?px\b/);
  assert.doesNotMatch(src, /import[^\n]*\.css/);
  assert.doesNotMatch(src, /@apply/);
  assert.doesNotMatch(src, /createElement/);
  assert.doesNotMatch(src, /fetch\(|post\(|localStorage/);
});

test('MagpieCreditsTotal.tsx：props、进度条 variant、空/加载文案、读屏与明细', () => {
  assert.match(src, /accounts: CreditsAccountInput\[\]/);
  assert.match(src, /usageByAccount: Record<string, CreditsUsageEntry>/);
  assert.match(src, /loading\?: boolean/);
  assert.match(src, /padding=\{3\}/);
  assert.match(src, /className="cuckoo-detail-credits-total"/);
  assert.match(src, /role="group" aria-label=\{text\.ariaLabel\}/);
  assert.match(src, /<ProgressBar label=\{CREDITS_PROGRESS_LABEL\} isLabelHidden value=\{view\.percent as number\} variant=\{creditsProgressVariant\(view\.percent\)\} \/>/);
  assert.match(src, /const showBar = view\.ok && view\.total > 0 && view\.percent != null;/);
  assert.match(src, /loading \? CREDITS_LOADING_TEXT : text\.emptyText/);
  assert.match(src, /<Tooltip content=\{tip\}/);
  assert.match(src, /creditsAccountLine\(a\)/);
  assert.match(src, /text\.title/);
  assert.match(src, /text\.remainingText/);
  assert.match(src, /text\.detailText/);
  assert.match(src, /view\.unit/);
  assert.match(src, /hasTabularNumbers/);
});

test('MagpieView.tsx：在账号页签顶部、cuckoo-detail-controls 之前渲染，仅 prov.usage && pdAccounts.length > 0', () => {
  assert.match(view, /import MagpieCreditsTotal from '\.\/MagpieCreditsTotal';/);
  assert.equal((view.match(/<MagpieCreditsTotal/g) || []).length, 1, '只渲染一处');
  const panelAt = view.indexOf('id="cuckoo-detail-panel-accounts"');
  const renderAt = view.indexOf('<MagpieCreditsTotal');
  const controlsAt = view.indexOf('className="cuckoo-detail-controls"');
  const listAt = view.indexOf('className="cuckoo-detail-accounts"');
  const onlyRestingAt = view.indexOf('onlyResting ? orderedAccounts.filter');
  assert.ok(panelAt > 0 && renderAt > panelAt, '渲染在 #cuckoo-detail-panel-accounts 内');
  assert.ok(controlsAt > renderAt, '渲染在 cuckoo-detail-controls 之前');
  assert.ok(listAt > renderAt, '渲染在账号列表之前');
  const slice = view.slice(panelAt, controlsAt);
  assert.match(slice, /\{prov\.usage && pdAccounts\.length > 0 \? \(/);
  assert.match(slice, /<MagpieCreditsTotal accounts=\{pdAccounts\} usageByAccount=\{usageByAccount\} loading=\{pd\.loading\} \/>/);
  assert.match(slice, /\{prov\.usage && pdAccounts\.length > 0 \? \([\s\S]*?\) : null\}/);
  assert.ok(onlyRestingAt > 0 && renderAt > onlyRestingAt, '渲染不受 onlyResting 筛选影响（基于全部 pdAccounts，而非 visibleAccounts）');
  assert.match(view, /for \(const u of \(pd\.data && pd\.data\.accounts\) \|\| \[\]\) usageByAccount\[u\.account\] = u;/);
  assert.doesNotMatch(slice, /accounts=\{visibleAccounts\}/);
  assert.doesNotMatch(view, /MagpieCreditsTotal[^\n]*onlyResting/);
});

test('cuckoo.css：新增规则限定在 .cuckoo-root 下，只用主题 token，不写死 hex/px', () => {
  const marker = '/* 见 270102-50n7a5';
  const start = css.indexOf(marker);
  assert.ok(start > 0, '应找到新增样式段');
  // 新增段插在「会话面板环境区块」样式段之前（那个段由 session-accounts 的测试检查），这里只取到下一段注释之前。
  const nextMarker = css.indexOf('/* 会话面板「环境」区块里的 Magpie 账号列表', start);
  const block = nextMarker > start ? css.slice(start, nextMarker) : css.slice(start);
  const rules = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(rules, /\.cuckoo-detail-credits-total/);
  assert.doesNotMatch(rules, /#[0-9a-fA-F]{3,8}\b/, '不写死 hex');
  assert.doesNotMatch(rules, /\d+(?:\.\d+)?px\b/, '不写死 px');
  assert.match(rules, /var\(--spacing-3\)/);
  const selectors = [];
  const re = /(^|\})\s*([^{}@]+)\{/g;
  let m;
  while ((m = re.exec(rules))) {
    for (const part of m[2].split(',')) {
      const sel = part.trim();
      if (sel) selectors.push(sel);
    }
  }
  assert.ok(selectors.length >= 3, '应解析出新增选择器');
  for (const sel of selectors) assert.match(sel, /^\.cuckoo-root \.cuckoo-detail-credits-total/, '选择器必须限定在 .cuckoo-root 下: ' + sel);
});

test('client/client.js：产物已重建，含组件类名/中文文案（含 \\uXXXX 转义形式），语法可解析', () => {
  const esc = (s) => [...s].map((ch) => '\\u' + ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')).join('');
  const hasText = (s) => bundle.includes(s) || bundle.includes(esc(s));
  for (const s of ['cuckoo-detail-credits-total', 'cuckoo-detail-credits-total-value', 'cuckoo-detail-credits-total-detail']) {
    assert.ok(bundle.includes(s), '产物缺少: ' + s);
  }
  for (const s of ['所有账号总积分', '剩余', '共', '（含余额', '已用', '个账号', '个无数据', '个其他单位未计入', '正在读取用量…', '暂无用量数据，点「刷新用量」读取各账号积分']) {
    assert.ok(hasText(s), '产物缺少文案: ' + s);
  }
  // 进度条 label 是 CREDITS_TITLE + '已用' 的运行时拼接，产物里是常量定义而非整串：断言常量存在且由标题与「已用」拼成。
  assert.ok(bundle.includes('CREDITS_PROGRESS_LABEL'), '产物缺少进度条 label 常量');
  assert.match(bundle, /var CREDITS_PROGRESS_LABEL = CREDITS_TITLE \+ "(?:已用|\\u5DF2\\u7528)"/);
  assert.match(bundle, /window\.__ModuleLoader__\.load\(\{ id: 'dsh-cuckoo'/);
  assert.match(bundle, /return module\.exports; \} \}\);\s*$/);
  assert.doesNotThrow(() => new vm.Script(bundle, { filename: 'client/client.js' }), '产物语法必须可解析');
});