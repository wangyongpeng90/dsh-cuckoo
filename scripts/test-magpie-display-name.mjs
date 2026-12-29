// 纯逻辑验证：provider 展示名（magpie 官方内置订阅本地化名 + 插件 name 回退）。不启动加载器、不访问网络。
import assert from 'node:assert/strict';
import { OFFICIAL_SUBSCRIPTION_NAMES, normalizeLocale, providerDisplayName, providerDisplayNames } from '../lib/magpie/display-name.js';

// 1. WorkBuddy 国际版：插件 config 给的是 WorkBuddy AI，官方内置订阅表中文名为 WorkBuddy 国际版 (WorkBuddy AI)
assert.equal(providerDisplayName('workbuddy-ai', 'WorkBuddy AI'), 'WorkBuddy 国际版 (WorkBuddy AI)');
assert.equal(providerDisplayName('workbuddy-ai'), 'WorkBuddy 国际版 (WorkBuddy AI)');
// 2. 国内版保留官方 WorkBuddy (CodeBuddy) 名称
assert.equal(providerDisplayName('workbuddy', 'WorkBuddy'), 'WorkBuddy (CodeBuddy)');
// 3. Qoder / Trae / 其他内置订阅同样按官方表
assert.equal(providerDisplayName('qoder', 'Qoder'), 'Qoder 国际版 (qoder.com)');
assert.equal(providerDisplayName('qoder-cn', 'Qoder CN'), 'Qoder 中国版 (qoder.cn)');
assert.equal(providerDisplayName('trae-cn', 'Trae CN'), 'Trae CN');
assert.equal(providerDisplayName('trae-global', 'Trae Global'), 'Trae Global');
// 4. 非内置订阅：沿用插件 config 的 name；无 name 用 id
assert.equal(providerDisplayName('acme', 'Acme AI'), 'Acme AI');
assert.equal(providerDisplayName('acme'), 'acme');
assert.equal(providerDisplayName('', 'X'), 'X');
// 5. 大小写/空白宽容，且空值不抛
assert.equal(providerDisplayName(' WorkBuddy-AI ', ''), 'WorkBuddy 国际版 (WorkBuddy AI)');
assert.equal(providerDisplayName(null, null), '');
// 6. 列表映射（市场卡片 provider 展示名）
assert.deepEqual(providerDisplayNames(['workbuddy', 'workbuddy-ai']), ['WorkBuddy (CodeBuddy)', 'WorkBuddy 国际版 (WorkBuddy AI)']);
assert.deepEqual(providerDisplayNames(null), []);
// 7. 表内条目均有中英文名，避免半成品
for (const [id, v] of Object.entries(OFFICIAL_SUBSCRIPTION_NAMES)) {
  assert.ok(v && v.en && v.zh, id + ' 缺中英文名');
}
// 8. 语言：与 magpie t() 一致——英文界面取官方英文名，中文界面取 i18n 中文译文；缺省按 dsh-cuckoo 中文界面取 zh。
assert.equal(providerDisplayName('workbuddy-ai', 'WorkBuddy AI', 'en'), 'WorkBuddy AI (international)');
assert.equal(providerDisplayName('qoder', 'Qoder', 'en'), 'Qoder (international)');
assert.equal(providerDisplayName('qoder-cn', 'Qoder CN', 'en'), 'Qoder CN');
assert.equal(providerDisplayName('workbuddy', 'WorkBuddy', 'en'), 'WorkBuddy (CodeBuddy)');
assert.equal(providerDisplayName('codex', 'Codex', 'en'), 'ChatGPT');
assert.equal(providerDisplayName('workbuddy-ai', 'WorkBuddy AI', 'zh'), 'WorkBuddy 国际版 (WorkBuddy AI)');
assert.equal(providerDisplayName('workbuddy-ai', 'WorkBuddy AI', 'zh-CN'), 'WorkBuddy 国际版 (WorkBuddy AI)');
assert.deepEqual(providerDisplayNames(['qoder', 'qoder-cn'], 'en'), ['Qoder (international)', 'Qoder CN']);
assert.equal(normalizeLocale(undefined), 'zh');
assert.equal(normalizeLocale('en-US'), 'en');
assert.equal(normalizeLocale('zh-TW'), 'zh');
// 9. 非内置订阅在英文/中文下都不翻译（没有官方条目）
assert.equal(providerDisplayName('acme', 'Acme AI', 'en'), 'Acme AI');
assert.equal(providerDisplayName('acme', 'Acme AI', 'zh'), 'Acme AI');
console.log('display name tests passed');
