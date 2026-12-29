// 用量卡按钮 / 插件选项的纯展示逻辑回归测试（见 docs/requirements/261229-h00k5x-magpie-hooks-compat.md）。
// 直接导入 src/client/magpieHooks.ts（Node 原生 TS 类型擦除），不依赖 React / 浏览器。
import assert from 'node:assert/strict';
import {
  pickLang, actionLabel, actionConfirm, actionMessage, optionLabel, optionDescription, optionConfirm,
  isTopOption, optionValueOf, activeModelFilters, joinTexts,
} from '../src/client/magpieHooks.ts';

// pickLang：当前语言 → 语言主码 → 空串
assert.equal(pickLang({ zh: '中文', 'zh-TW': '繁體', en: 'English' }), '中文', '缺省界面语言为中文');
assert.equal(pickLang({ 'zh-TW': '繁體', en: 'English' }, 'zh-TW'), '繁體');
assert.equal(pickLang({ 'zh-CN': '简体', zh: '中文' }, 'zh-CN'), '简体');
assert.equal(pickLang({ zh: '中文' }, 'zh-CN'), '中文', 'zh-CN 回退 zh');
assert.equal(pickLang({ en: 'English' }, 'ja'), '', '没有对应语言返回空串，由调用方回退默认字段');
assert.equal(pickLang(null), '');
assert.equal(pickLang({ zh: '  ' }), '', '空白不算有效文案');

// 卡片按钮文案：本地化优先，回退插件默认字段
const act = { id: 'claim', label: 'Claim credits', confirm: 'Open claim page?', labels: { zh: '领取积分' }, confirms: { zh: '打开领取页？' } };
assert.equal(actionLabel(act), '领取积分');
assert.equal(actionLabel({ label: 'Second' }), 'Second');
assert.equal(actionLabel({ label: 'Second', labels: { ja: '二番目' } }), 'Second', '未提供中文时回退默认 label');
assert.equal(actionConfirm(act), '打开领取页？');
assert.equal(actionConfirm({ label: 'No confirm' }), '');
assert.equal(actionConfirm({ confirm: 'Sure?', confirms: { ja: 'いい？' } }), 'Sure?');
// action 结果文案：messages[语言] 优先，回退 message
assert.equal(actionMessage({ message: 'Done', messages: { zh: '已完成' } }), '已完成');
assert.equal(actionMessage({ message: 'Done' }), 'Done');
assert.equal(actionMessage({}), '');

// 插件选项文案
const opt = { key: 'free_only', label: 'Free models only', labels: { zh: '仅免费模型' }, description: 'Only free', descriptions: { zh: '只看免费' }, confirm: 'Turn on?', confirms: { zh: '确定开启？' }, filtersModels: true, placement: 'top' };
assert.equal(optionLabel(opt), '仅免费模型');
assert.equal(optionLabel({ key: 'k', label: '' }), 'k', '没有 label 回退 key');
assert.equal(optionDescription(opt), '只看免费');
assert.equal(optionDescription({ key: 'k' }), '');
assert.equal(optionConfirm(opt), '确定开启？');
assert.equal(optionConfirm({ key: 'k', confirm: 'Sure?' }), 'Sure?');
assert.equal(isTopOption(opt), true);
assert.equal(isTopOption({ placement: 'side' }), false);
assert.equal(isTopOption(null), false);

// 选项当前值：用户保存值优先，否则 default
const prov = { optionValues: { free_only: false }, options: [{ key: 'free_only', label: 'Free models only', labels: { zh: '仅免费模型' }, filtersModels: true, default: true }, { key: 'top', label: 'Top', filtersModels: false, default: true }] };
assert.equal(optionValueOf(prov, prov.options[0]), false, '用户保存的 false 覆盖 default true');
assert.equal(optionValueOf(prov, prov.options[1]), true, '没保存过用 default');
assert.equal(optionValueOf({}, { key: 'x', default: false }), false);
assert.deepEqual(activeModelFilters(prov), [], 'filtersModels 选项关闭时不提示');
prov.optionValues.free_only = true;
assert.deepEqual(activeModelFilters(prov), ['仅免费模型'], '打开的 filtersModels 选项提示标签用本地化文案');
assert.deepEqual(activeModelFilters({ optionValues: {}, options: [{ key: 'a', label: 'A', filtersModels: true, default: true }] }), ['A'], '未保存时按 default 判断');
assert.deepEqual(activeModelFilters({}), []);

// joinTexts：过滤空文本
assert.deepEqual(joinTexts([' a ', '', '  ', 'b']), [' a ', 'b']);
assert.deepEqual(joinTexts(null), []);

console.log('magpie hooks UI helpers tests passed');