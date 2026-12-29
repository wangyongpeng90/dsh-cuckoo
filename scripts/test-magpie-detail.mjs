// 服务商详情弹窗接入的纯逻辑回归测试（feat/261229-d3t4il-magpie-detail-integrate）。
// 直接导入 src/client/magpieDetail.ts（Node 原生 TS 类型擦除），不依赖 React / 浏览器。
import assert from 'node:assert/strict';
import {
  DETAIL_TABS,
  HIDE_USAGE_KEY,
  accountStateOf,
  accountStatusLine,
  detailTabSummary,
  filterModels,
  mainWindowAmountText,
  usageResetSchedule,
  optionView,
  readHideUsage,
  ringAriaLabel,
  selectOnlyUsable,
  tipWindowRows,
  usageRingSummary,
  usageWindowsOf,
  windowPercent,
  writeHideUsage,
} from '../src/client/magpieDetail.ts';

const NOW = Date.parse('2026-12-29T08:00:00.000Z');

// 1. 页签定义与折叠偏好读写（localStorage 不可用/抛错时兜底）
{
  assert.deepEqual(DETAIL_TABS, ['accounts', 'models', 'advanced']);
  assert.equal(HIDE_USAGE_KEY, 'cuckoo.magpie.hideUsage');
  assert.equal(HIDE_USAGE_KEY.includes('preview'), false);
  const memory = new Map();
  const store = { getItem: (k) => (memory.has(k) ? memory.get(k) : null), setItem: (k, v) => { memory.set(k, String(v)); } };
  assert.equal(readHideUsage(store), true, '默认折叠');
  assert.equal(writeHideUsage(false, store), true);
  assert.equal(memory.get(HIDE_USAGE_KEY), 'false');
  assert.equal(readHideUsage(store), false, '存了 false 就展开');
  assert.equal(writeHideUsage(true, store), true);
  assert.equal(readHideUsage(store), true);
  memory.set(HIDE_USAGE_KEY, 'weird');
  assert.equal(readHideUsage(store), true, '非 false 的值回退到折叠');
  const throwing = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('quota'); } };
  assert.equal(readHideUsage(throwing), true, '读失败不抛错');
  assert.equal(writeHideUsage(false, throwing), false, '写失败返回 false');
  assert.equal(readHideUsage(null), true);
  assert.equal(writeHideUsage(true, null), false);
  assert.equal(readHideUsage(undefined), true, 'Node 无 localStorage 时兜底');
}

// 2. 账号状态：只依据真实字段，不按错误文本猜封禁
{
  const usage = { windows: [{ name: 'Credits', used: 40, limit: 100 }] };
  assert.equal(accountStateOf({ ua: { ok: true, usage }, now: NOW }).state, 'ok');
  assert.equal(accountStateOf({ ua: { ok: true, usage }, now: NOW }).label, '正常');
  // 休息中优先（即使有读数）
  const rest = accountStateOf({ rest: { until: NOW + 3600_000 }, ua: { ok: true, usage }, now: NOW });
  assert.equal(rest.state, 'resting');
  assert.equal(rest.tone, 'warning');
  assert.equal(rest.hasData, true);
  assert.equal(accountStatusLine(rest, { restText: '14:00 恢复' }), '休息中 · 14:00 恢复');
  // 过期的 rest 不算休息
  assert.equal(accountStateOf({ rest: { until: NOW - 1 }, ua: { ok: true, usage }, now: NOW }).state, 'ok');
  // 用量请求失败
  const failed = accountStateOf({ ua: { ok: false, error: '账号已封禁' }, now: NOW });
  assert.equal(failed.state, 'error');
  assert.equal(failed.label, '数据获取失败', '错误文案里出现「封禁」也只显示数据获取失败，不猜封禁');
  assert.equal(failed.tone, 'error');
  assert.equal(failed.hasData, false);
  // usage.error 非空（读到了但插件报错）
  const withErr = accountStateOf({ ua: { ok: true, usage: { error: 'rate limited', windows: [] } }, now: NOW });
  assert.equal(withErr.state, 'error');
  assert.equal(withErr.tone, 'error');
  assert.equal(withErr.hasData, true);
  // 加载中 / 未读到 / 未读取
  assert.equal(accountStateOf({ loading: true, now: NOW }).state, 'pending');
  assert.equal(accountStateOf({ loading: false, now: NOW }).state, 'unknown');
  assert.equal(accountStateOf({ ua: { ok: true, usage: { notRead: true, windows: [] } }, now: NOW }).state, 'unknown');
  assert.equal(accountStateOf({ ua: { ok: true, usage: { notRead: true, windows: [] } }, now: NOW }).label, '未读取用量');
  // 纯余额插件（无 windows 但有 balance）不算「暂无用量」
  assert.equal(accountStateOf({ ua: { ok: true, usage: { balance: '12 credits', windows: [] } }, now: NOW }).state, 'ok');
  // 空 usage 对象算暂无用量数据
  assert.equal(accountStateOf({ ua: { ok: true, usage: {} }, now: NOW }).state, 'unknown');
}

// 3. 窗口比例：无读数（null）与 0% 用量区分
{
  assert.equal(windowPercent({ used: 0, limit: 100 }), 0);
  assert.equal(windowPercent({ used: 43.8, limit: 100 }), 43.8);
  assert.equal(windowPercent({ used: 100 }), 100);
  assert.equal(windowPercent({ used: null, limit: 100 }), null);
  assert.equal(windowPercent({ display: '208.33 / 475' }), null, '只有 display 不编造比例');
  assert.equal(windowPercent({ amount: 25, limit: 100 }), 25, '缺 used 时按 amount/limit 换算');
  assert.equal(windowPercent({ limit: 100 }), null, '缺 used 且缺 amount 是无读数');
  assert.equal(windowPercent({ used: 'abc', limit: 0 }), null);
  assert.equal(windowPercent({ used: -5 }), 0, '负数夹到 0');
  assert.equal(windowPercent({ used: 150 }), 100, '超过 100 夹到 100');
  assert.equal(windowPercent(null), null);
}

// 4. 进度环摘要：优先选已有汇总窗口，回退到 pickMainWindow，不累加不同窗口；无读数 vs 0%
{
  // 0% 用量：有读数，环不画但文字是「已用 0%」，不是「暂无用量」
  const zero = usageRingSummary({ windows: [{ name: 'Credits', used: 0, limit: 100, display: '0 / 100' }] });
  assert.equal(zero.percent, 0);
  assert.equal(zero.progress, 0);
  assert.equal(zero.text, '已用 0%');
  assert.equal(zero.high, false);
  assert.equal(zero.mainName, '积分');
  // 无读数（无 used 且无法换算）：percent 为 null，不显示 0%
  const noRead = usageRingSummary({ windows: [{ name: 'Total credits', display: '208.33 / 475', resetsAt: NOW + 86400_000 }] });
  assert.equal(noRead.percent, null);
  assert.equal(noRead.progress, 0);
  assert.equal(noRead.text, '208.33/475', '无比例时回退到主窗口金额');
  assert.equal(ringAriaLabel('acct', accountStateOf({ ua: { ok: true, usage: { windows: [] } }, now: NOW }), noRead).includes('0%'), false);
  // 展示用汇总与路由的阻塞窗口分开，读已有汇总，不把不同额度相加。
  const usage = {
    windows: [
      { name: 'Credits', used: 100, limit: 100, display: '100 / 100' },
      { name: 'Extra credits', used: 28.9, limit: 375, display: '108.33 / 375' },
      { name: 'Total credits', used: 43.86, limit: 475, display: '208.33 / 475', aside: true },
      { name: 'deepseek-v4.1-flash tokens (est.)', used: 100, limit: 5e7, display: '53.2M / ~50M', aside: true },
    ],
  };
  const ring = usageRingSummary(usage);
  assert.equal(ring.percent, 43.86);
  assert.equal(ring.progress, 43.86);
  assert.equal(ring.text, '已用 44%');
  assert.equal(ring.high, false);
  assert.equal(ring.mainName, '总积分');
  assert.equal(ring.mainAmount, '208.33/475');
  assert.equal(usageRingSummary({ windows: usage.windows.slice(0, 2) }).main, usage.windows[0]);
  assert.equal(usageRingSummary({ windows: [{ name: 'Credits', used: 89, limit: 100 }] }).high, false);
  assert.equal(usageRingSummary({ windows: [{ name: 'Credits', used: 90, limit: 100 }] }).high, true);
  assert.equal(usageRingSummary({ windows: [{ name: 'Credits', used: 90, limit: 100 }] }).text, '已用 90%');
  assert.equal(usageRingSummary({ windows: [{ name: 'Credits', used: 99.6, limit: 100 }] }).text, '已用 99%');
  // 主窗口没有可换算比例（余额型钱包）时，退回已用比例最高的可读窗口，不让环变空
  const wallet = usageRingSummary({ windows: [
    { name: 'Wallet', balance: 12.5, balanceText: '12.5 credits', limit: 0 },
    { name: 'Weekly', used: 20, limit: 100, display: '20 / 100' },
  ] });
  assert.equal(wallet.mainName, '每周');
  assert.equal(wallet.percent, 20);
  // 纯余额/订阅插件（无 windows）：不编造比例
  const balanceOnly = usageRingSummary({ balance: '12.5 credits left' });
  assert.equal(balanceOnly.percent, null);
  assert.equal(balanceOnly.text, '剩余 12.5 积分');
  assert.equal(balanceOnly.main, null);
  // 空/脏数据不抛错
  assert.equal(usageRingSummary(null).percent, null);
  assert.equal(usageRingSummary({}).text, '暂无用量');
  assert.equal(usageRingSummary({ windows: [null, 5, { name: 'Credits', used: 10, limit: 100 }] }).percent, 10);
  // 任意窗口名通用：未知名称原样保留，不写死某插件窗口
  const custom = usageRingSummary({ windows: [{ name: 'Requests this cycle', used: 7, limit: 100 }] });
  assert.equal(custom.mainName, 'Requests this cycle');
  assert.equal(custom.percent, 7);
}

// 5. 悬停/聚焦明细行：名称 + 用量/百分比/重置时间；无 display 的余额型窗口回退
{
  const rows = tipWindowRows({
    windows: [
      { name: 'Credits', used: 100, limit: 100, display: '100 / 100', resetsAt: new Date(NOW + 2 * 86400_000).toISOString() },
      { name: 'Wallet', balance: 12.5, balanceText: '12.5 credits' },
      { name: 'Blank', limit: 0 },
    ],
  }, NOW);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].name, '积分');
  assert.equal(rows[0].detail, '100/100 · 已用完 · 2 天后重置');
  assert.equal(rows[0].high, true);
  assert.equal(rows[1].name, 'Wallet');
  assert.equal(rows[1].detail, '12.5 积分');
  assert.equal(rows[2].detail, '—');
  assert.deepEqual(tipWindowRows(null), []);
  assert.deepEqual(usageWindowsOf('x'), []);
  assert.equal(mainWindowAmountText({ balance: 3, unit: 'credits' }), '3 积分', '余额单位按现有 zhBalance 规则中文化');
  assert.equal(mainWindowAmountText({ amount: 2, limit: 10, unit: 'credits' }), '2 / 10 积分');
}

// 261229-2hr6wy。日期按查看者本地时区展示，不能用账号休息、套餐过期或已过期的倒计时代替。
{
  const at = new Date(2026, 11, 30, 8, 0).getTime();
  const later = new Date(2027, 0, 1, 7, 5);
  const usage = { windows: [
    { name: 'Month', resetsAt: later.toISOString(), resetSecs: 5 },
    { name: 'Elapsed', resetsAt: new Date(at - 1000).toISOString(), resetSecs: 1 },
    { name: 'Custom', resetSecs: 3600 },
    { name: 'Shared', resetsAt: new Date(at + 3600_000).toISOString(), aside: true },
    { name: 'Other', resetsAt: 'invalid', resetSecs: -1 },
  ] };
  const rows = tipWindowRows(usage, at + 60000, at);
  const first = usageResetSchedule(rows, at + 60000);
  assert.equal(first.at, at + 3600_000);
  assert.equal(first.label, '59 分钟 / 2 天');
  assert.equal(first.groups[0].stamp, '2026-12-30 09:00');
  assert.equal(first.groups[0].names, 'Custom、Shared');
  assert.equal(rows[2].reset, '59 分钟后重置');
  assert.equal(usageResetSchedule(rows, first.at).label, '2 天');
  assert.equal(usageResetSchedule(rows, first.at).groups[0].stamp, '2027-01-01 07:05');
  assert.equal(usageResetSchedule(rows, later.getTime()), null);
  assert.equal(usageResetSchedule(tipWindowRows({ until: later.toISOString(), windows: [{ used: 25 }] }, at), at), null);
  assert.equal(usageResetSchedule([], at), null);
}

// 261229-c72akp。相对标签相同时不重复挤占账号行，提示仍逐一说明重置时间与对应窗口。
{
  const scheduleFor = (...seconds) => usageResetSchedule(tipWindowRows({
    windows: seconds.map((resetSecs, i) => ({ name: 'Pool ' + i, resetSecs })),
  }, NOW), NOW);
  const mixed = scheduleFor(48 * 3600, 12 * 3600, 48 * 3600, 50 * 3600);
  assert.equal(mixed.label, '12 小时 / 2 天');
  assert.equal(mixed.groups.length, 3);
  assert.equal(mixed.groups[1].names, 'Pool 0、Pool 2');
  assert.equal(mixed.groups[2].names, 'Pool 3');
  assert.notEqual(mixed.groups[1].stamp, mixed.groups[2].stamp);
  assert.equal(scheduleFor(1, 3600, 86400).label, '1 分钟 / 1 小时 / 1 天');
  assert.equal(scheduleFor(86400, 86400).label, '1 天');
  assert.equal(scheduleFor(3599, 86399).label, '1 小时 / 1 天');
  assert.equal(scheduleFor(60, 3600, 7200, 86400, 172800).label, '1 分钟 / 1 小时 +3');
}

// 6. 模型筛选、只选可用与页签计数
{
  const catalog = [
    { id: 'gpt-x', name: 'GPT X' },
    { id: 'claude-y', name: 'Claude Y' },
    { id: 'deepseek-z', name: 'DeepSeek Z' },
  ];
  const tests = { 'gpt-x': { state: 'error', error: 'timeout' }, 'claude-y': { state: 'ok', ms: 1200 }, 'deepseek-z': { state: 'testing' } };
  const f = filterModels(catalog, '  deep ', new Set(['gpt-x', 'claude-y']), tests);
  assert.deepEqual(f.shown.map((m) => m.id), ['deepseek-z']);
  assert.equal(f.selectedCount, 2, '已启用计数针对完整目录，不受筛选影响');
  assert.equal(f.total, 3);
  assert.deepEqual(f.failedSelected, ['gpt-x']);
  assert.deepEqual(f.failedAny, ['gpt-x']);
  assert.equal(f.testingAny, true);
  const all = filterModels(catalog, '', ['gpt-x', 'claude-y'], {});
  assert.equal(all.shown.length, 3);
  assert.equal(all.testingAny, false);
  assert.deepEqual(filterModels(null, 'x', [], {}).shown, []);
  assert.deepEqual(selectOnlyUsable(['a', 'b', 'c'], ['b']), ['a', 'c']);
  assert.deepEqual(selectOnlyUsable(new Set(['a', 'b']), ['a', 'b']), []);
  assert.deepEqual(selectOnlyUsable(['a'], []), ['a']);
  // 页签计数
  const prov = { accounts: [{ key: 'a' }, { key: 'b' }], options: [{ key: 'free' }] };
  assert.deepEqual(detailTabSummary(prov, catalog, ['gpt-x']), { accounts: 2, modelsEnabled: 1, modelsTotal: 3, hasAdvanced: true });
  assert.deepEqual(detailTabSummary({ accounts: [], options: [] }, [], []), { accounts: 0, modelsEnabled: 0, modelsTotal: 0, hasAdvanced: false });
  assert.equal(detailTabSummary(null, null, null).accounts, 0);
}

// 7. 插件选项：labels.zh / labels['zh-CN'] 回退与已保存值
{
  const prov = { optionValues: { hideName: false } };
  const zh = optionView(prov, { key: 'hideName', label: 'Hide name', description: 'desc', default: true, labels: { zh: '隐去名称' }, descriptions: { 'zh-CN': '中文说明' } });
  assert.deepEqual(zh, { key: 'hideName', label: '隐去名称', description: '中文说明', value: false });
  const fallback = optionView({}, { key: 'free', label: 'Free only', description: 'Only free', default: true });
  assert.deepEqual(fallback, { key: 'free', label: 'Free only', description: 'Only free', value: true });
  const empty = optionView(null, { key: 'x' });
  assert.deepEqual(empty, { key: 'x', label: 'x', description: '', value: false });
}

console.log('magpie detail: all assertions passed');
