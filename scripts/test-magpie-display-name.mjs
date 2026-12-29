// 纯逻辑验证：provider 展示名只取插件 config 的 name，没有 name 回退 id；不存在内置 id → 展示名的硬映射。
// 见 docs/requirements/261229-n4m7wq-remove-display-name.md。不启动加载器、不访问网络。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as displayName from '../lib/magpie/display-name.js';
const { providerDisplayName, providerDisplayNames } = displayName;

// 1. 内置订阅 id（以前命中硬映射的 workbuddy-ai / workbuddy / qoder / qoder-cn 等）也只返回插件 name，不再返回官方中文/英文名
assert.equal(providerDisplayName('workbuddy-ai', 'WorkBuddy AI'), 'WorkBuddy AI');
assert.equal(providerDisplayName('workbuddy', 'WorkBuddy'), 'WorkBuddy');
assert.equal(providerDisplayName('qoder', 'Qoder'), 'Qoder');
assert.equal(providerDisplayName('qoder-cn', 'Qoder CN'), 'Qoder CN');
assert.equal(providerDisplayName('codex', 'Codex'), 'Codex');
assert.equal(providerDisplayName('zcode', 'ZCode'), 'ZCode');
// 2. 插件没有给 name（或 name 为空）时回退 id，绝不查任何内置表
assert.equal(providerDisplayName('workbuddy-ai'), 'workbuddy-ai');
assert.equal(providerDisplayName('workbuddy-ai', ''), 'workbuddy-ai');
assert.equal(providerDisplayName('workbuddy-ai', '   '), 'workbuddy-ai');
assert.equal(providerDisplayName('qoder'), 'qoder');
assert.equal(providerDisplayName('workbuddy', ''), 'workbuddy');
assert.equal(providerDisplayName('codex', ''), 'codex');
// 3. 非内置/未知 provider：沿用插件 name；无 name 用 id
assert.equal(providerDisplayName('acme', 'Acme AI'), 'Acme AI');
assert.equal(providerDisplayName('acme'), 'acme');
assert.equal(providerDisplayName('', 'X'), 'X');
// 4. 大小写/空白宽容：id 原样回退（不归一化成表内 key），name 去首尾空白；空值不抛
assert.equal(providerDisplayName(' WorkBuddy-AI ', ''), 'WorkBuddy-AI');
assert.equal(providerDisplayName('acme', '  Acme AI  '), 'Acme AI');
assert.equal(providerDisplayName(null, null), '');
// 5. 列表映射（市场条目只有 id、没有插件 name，展示名即 id）
assert.deepEqual(providerDisplayNames(['workbuddy', 'workbuddy-ai']), ['workbuddy', 'workbuddy-ai']);
assert.deepEqual(providerDisplayNames(['qoder', 'acme']), ['qoder', 'acme']);
assert.deepEqual(providerDisplayNames(null), []);
// 6. 不再有 locale 参数 / 内置表导出：传任何 locale 都不改变结果
assert.equal(providerDisplayName('workbuddy-ai', 'WorkBuddy AI', 'en'), 'WorkBuddy AI');
assert.equal(providerDisplayName('workbuddy-ai', 'WorkBuddy AI', 'zh'), 'WorkBuddy AI');
assert.equal(providerDisplayName('workbuddy-ai', 'WorkBuddy AI', 'zh-CN'), 'WorkBuddy AI');
assert.equal(providerDisplayName('qoder', 'Qoder', 'en'), 'Qoder');
assert.equal(displayName.OFFICIAL_SUBSCRIPTION_NAMES, undefined, '不得再导出内置订阅名表');
assert.equal(displayName.normalizeLocale, undefined, '不得再导出 locale 归一化');
// 7. 源码守卫：display-name.js 不得再包含任何内置 provider 展示名 / 硬映射表
const source = fs.readFileSync(fileURLToPath(new URL('../lib/magpie/display-name.js', import.meta.url)), 'utf8');
// 注释里允许说明「以前移除过哪些映射」，但可执行代码里绝不能出现任何内置展示名或表/语言函数。
const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
for (const banned of ['WorkBuddy 国际版', 'Qoder 国际版', 'Qoder 中国版', 'WorkBuddy (CodeBuddy)', 'WorkBuddy AI (international)', 'Qoder (international)']) {
  assert.equal(code.includes(banned), false, 'display-name.js 代码仍包含硬映射展示名：' + banned);
}
for (const banned of ['OFFICIAL_SUBSCRIPTION_NAMES', 'normalizeLocale']) {
  assert.equal(source.includes(banned), false, 'display-name.js 仍包含硬映射/本地化实现：' + banned);
}
console.log('display name tests passed');
