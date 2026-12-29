// 账号额度区紧凑化的纯函数回归测试（feat/261229-yns4r6-magpie-usage-compact）。
// 直接导入 src/client/magpieUsage.ts（Node 原生 TS 类型擦除），不依赖 React / 浏览器。
import assert from 'node:assert/strict';
import {
  USAGE_WARN_PCT,
  WINDOW_NAME_ZH,
  accountUsageMeta,
  groupUsageWindows,
  isWideUsageWindow,
  planLabel,
  resetText,
  usageWindowView,
  windowAmountText,
  windowName,
  zhBalance,
} from '../src/client/magpieUsage.ts';

const NOW = Date.parse('2026-12-29T08:00:00.000Z');
const iso = (ms) => new Date(NOW + ms).toISOString();
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

// 1. 窗口名映射与回退
{
  assert.equal(WINDOW_NAME_ZH['Credits'], '积分');
  assert.equal(windowName('Credits'), '积分');
  assert.equal(windowName('Extra credits'), '额外积分');
  assert.equal(windowName('Total credits'), '总积分');
  assert.equal(windowName('deepseek-v4.1-flash tokens (est.)'), 'deepseek-v4.1-flash token（估算）');
  assert.equal(windowName('Some New Window'), 'Some New Window', '未知窗口名原样返回');
  assert.equal(windowName(''), '');
  assert.equal(windowName(undefined), '');
}

// 2. 重置时间文案（注入 now，避免真实时钟漂移）
{
  assert.equal(resetText(''), '');
  assert.equal(resetText('not-a-date', NOW), '');
  assert.equal(resetText(iso(-5 * MIN), NOW), '即将重置');
  assert.equal(resetText(iso(0), NOW), '即将重置');
  assert.equal(resetText(iso(5 * MIN), NOW), '5 分钟后重置');
  assert.equal(resetText(iso(2 * HOUR), NOW), '2 小时后重置');
  assert.equal(resetText(iso(47 * HOUR), NOW), '47 小时后重置');
  assert.equal(resetText(iso(2 * DAY), NOW), '2 天后重置');
  assert.equal(resetText(iso(5 * DAY), NOW), '5 天后重置');
}

// 3. 余额/单位中文化
{
  assert.equal(zhBalance('0 credits left'), '积分已用完');
  assert.equal(zhBalance('12.5 credits left'), '剩余 12.5 积分');
  assert.equal(zhBalance('375.64 credits (monthly 80.63 · long-term 300)'), '375.64 积分 (每月 80.63 · 长期 300)');
  assert.equal(zhBalance('1 credit left'), '剩余 1 积分');
  assert.equal(zhBalance('剩余 3 积分'), '剩余 3 积分', '已含中文保持原样');
  assert.equal(zhBalance(''), '');
  assert.equal(planLabel('Free'), '免费版');
  assert.equal(planLabel('Free plan'), '免费版');
  assert.equal(planLabel('个人免费版'), '个人免费版');
  assert.equal(planLabel(''), '');
}

// 4. 用量文案：优先 display 并去斜杠空格，缺 display 时用 amount/limit/unit 兜底
{
  assert.equal(windowAmountText({ display: '100 / 100' }), '100/100');
  assert.equal(windowAmountText({ display: '53.2M / ~50M' }), '53.2M/~50M');
  assert.equal(windowAmountText({ display: '375.64 credits (monthly 80.63 · long-term 300)' }), '375.64 积分 (每月 80.63 · 长期 300)');
  assert.equal(windowAmountText({ amount: 12.5, limit: 100, unit: 'credits' }), '12.5/100 积分');
  assert.equal(windowAmountText({ amount: 0, limit: 20, unit: 'tokens' }), '0/20 tokens');
  assert.equal(windowAmountText({ display: '', limit: 0 }), '');
  assert.equal(windowAmountText({}), '');
}

// 5. 长名称窗口识别：token 估算独占一行，积分窗口进 3 列紧凑格
{
  assert.equal(isWideUsageWindow({ name: 'deepseek-v4.1-flash tokens (est.)' }), true);
  assert.equal(isWideUsageWindow({ name: 'Free model tokens' }), true);
  assert.equal(isWideUsageWindow({ name: 'Credits' }), false);
  assert.equal(isWideUsageWindow({ name: 'Extra credits' }), false);
  assert.equal(isWideUsageWindow({ name: 'Total credits' }), false);
  assert.equal(isWideUsageWindow({ name: 'A very very long window name here' }), true, '过长名称不挤小格子');
}

// 6. 单个窗口视图：百分比、告警态、拒答窗口（used=100 无 limit）、无 used
{
  const full = usageWindowView({ name: 'Credits', used: 100, limit: 100, display: '100 / 100', resetsAt: iso(2 * DAY) }, NOW);
  assert.equal(full.name, '积分');
  assert.equal(full.hasMeter, true);
  assert.equal(full.barValue, 100);
  assert.equal(full.high, true);
  assert.equal(full.tone, 'warning');
  assert.equal(full.percentText, '已用完');
  assert.equal(full.amountText, '100/100');
  assert.equal(full.resetText, '2 天后重置');
  assert.equal(full.detailText, '100/100 · 已用完 · 2 天后重置');
  assert.equal(full.isWide, false);

  const low = usageWindowView({ name: 'Extra credits', used: 28.9, limit: 375, display: '108.33 / 375' }, NOW);
  assert.equal(low.high, false);
  assert.equal(low.tone, 'accent');
  assert.equal(low.percentText, '已用 29%');
  assert.equal(low.resetText, '');
  assert.equal(low.detailText, '108.33/375 · 已用 29%');

  assert.equal(USAGE_WARN_PCT, 90);
  const near = usageWindowView({ name: 'Credits', used: 90, limit: 100 }, NOW);
  assert.equal(near.high, true, '≥90% 进入告警态');
  assert.equal(near.tone, 'warning');
  assert.equal(near.percentText, '已用 90%');
  const below = usageWindowView({ name: 'Credits', used: 89.4, limit: 100 }, NOW);
  assert.equal(below.high, false);
  assert.equal(below.percentText, '已用 89%');

  // 99.6% 四舍五入显示 100% 时，文案也应是「已用完」，不能出现「已用 100%」
  const rounded = usageWindowView({ name: 'Credits', used: 99.6, limit: 100 }, NOW);
  assert.equal(rounded.percentText, '已用完');
  assert.equal(rounded.high, true);
  assert.equal(rounded.barValue, 99.6);

  // 插件只给厂商拒答：used=100、没有 limit、display 为空（WorkBuddy token 窗口用尽时）
  const refused = usageWindowView({ name: 'deepseek-v4.1-flash tokens (est.)', used: 100, display: '', resetsAt: iso(19 * HOUR) }, NOW);
  assert.equal(refused.hasMeter, true, '无 limit 但已 100% 仍画满条');
  assert.equal(refused.barValue, 100);
  assert.equal(refused.tone, 'warning');
  assert.equal(refused.percentText, '已用完');
  assert.equal(refused.amountText, '');
  assert.equal(refused.resetText, '19 小时后重置');
  assert.equal(refused.detailText, '已用完 · 19 小时后重置');
  assert.equal(refused.isWide, true);

  // 无 used：不画条、不显示百分比，保留名称/金额/重置时间
  const unknown = usageWindowView({ name: 'Total credits', display: '208.33 / 475', resetsAt: iso(2 * DAY) }, NOW);
  assert.equal(unknown.hasMeter, false);
  assert.equal(unknown.percentText, '');
  assert.equal(unknown.high, false);
  assert.equal(unknown.tone, 'accent');
  assert.equal(unknown.detailText, '208.33/475 · 2 天后重置');

  // 有 used 但既无 limit 又未到 100：无法换算比例，保持不画条
  const noLimit = usageWindowView({ name: 'Credits', used: 40 }, NOW);
  assert.equal(noLimit.hasMeter, false);
  assert.equal(noLimit.percentText, '');
  assert.equal(noLimit.tone, 'accent');

  // 脏数据不抛错
  const dirty = usageWindowView({ name: '', used: 'abc', limit: 'x' }, NOW);
  assert.equal(dirty.name, '用量窗口');
  assert.equal(dirty.hasMeter, false);
  assert.equal(dirty.barValue, 0);
  assert.equal(dirty.percentText, '');
}

// 7. 分组：WorkBuddy 真实 4 个窗口顺序 → 3 个积分一组 + token 估算独占一组
{
  const windows = [
    { name: 'Credits', used: 100, limit: 100, display: '100 / 100', resetsAt: iso(2 * DAY) },
    { name: 'Extra credits', used: 28.9, limit: 375, display: '108.33 / 375' },
    { name: 'Total credits', used: 43.86, limit: 475, display: '208.33 / 475', resetsAt: iso(2 * DAY), aside: true },
    { name: 'deepseek-v4.1-flash tokens (est.)', used: 100, limit: 5e7, display: '53.2M / ~50M', resetsAt: iso(19 * HOUR), aside: true },
  ];
  const groups = groupUsageWindows(windows, NOW);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].kind, 'compact');
  assert.equal((groups[0]).views.length, 3);
  assert.deepEqual((groups[0]).views.map((v) => v.name), ['积分', '额外积分', '总积分']);
  assert.equal(groups[1].kind, 'wide');
  assert.equal((groups[1]).view.name, 'deepseek-v4.1-flash token（估算）');
  assert.equal((groups[1]).view.percentText, '已用完');
  assert.equal((groups[1]).view.amountText, '53.2M/~50M');
  assert.equal((groups[1]).view.resetText, '19 小时后重置');
}

// 8. 分组保持原始顺序：连续 compact 合并，wide 前后各成一组
{
  const groups = groupUsageWindows([
    { name: 'Credits', used: 10, limit: 100 },
    { name: 'deepseek-v4.1-flash tokens (est.)', used: 10, limit: 100 },
    { name: 'Extra credits', used: 20, limit: 100 },
    { name: 'Total credits', used: 30, limit: 100 },
    { name: 'Free model tokens', used: 40, limit: 100 },
  ], NOW);
  assert.deepEqual(groups.map((g) => g.kind), ['compact', 'wide', 'compact', 'wide']);
  assert.equal((groups[0]).views.length, 1);
  assert.equal((groups[2]).views.length, 2);
}

// 9. 空/脏 windows 不抛错
{
  assert.deepEqual(groupUsageWindows([], NOW), []);
  assert.deepEqual(groupUsageWindows(null, NOW), []);
  assert.deepEqual(groupUsageWindows(undefined, NOW), []);
  assert.deepEqual(groupUsageWindows('x', NOW), []);
  const groups = groupUsageWindows([null, 5, 'x', { name: 'Credits', used: 10, limit: 100 }], NOW);
  assert.equal(groups.length, 1);
  assert.equal((groups[0]).views.length, 1);
}

// 10. 账号头行元信息：有效期 + 余额合并，不再重复套餐；余额短语不重复拼「余额：」
{
  const meta = accountUsageMeta({ plan: 'Free', until: '2027-01-31T00:00:00.000Z', balance: '12.5 credits left' });
  assert.match(meta, /^有效期至 .+ · 剩余 12\.5 积分$/);
  assert.equal(meta.includes('免费版'), false, '套餐仍由账号名后面单独显示，不重复');
  assert.equal(accountUsageMeta({ balance: '0 credits left' }), '积分已用完');
  assert.equal(accountUsageMeta({ balance: '375.64 credits (monthly 80.63 · long-term 300)' }), '余额：375.64 积分 (每月 80.63 · 长期 300)');
  assert.equal(accountUsageMeta({ until: '9999-01-01T00:00:00.000Z', balance: '剩余 3 积分' }), '剩余 3 积分', '无效有效期（9999）跳过');
  assert.equal(accountUsageMeta({ until: 'bad', balance: '' }), '');
  assert.equal(accountUsageMeta(null), '');
  assert.equal(accountUsageMeta(undefined), '');
  assert.equal(accountUsageMeta({}), '');
}

console.log('magpie usage compact: all assertions passed');
