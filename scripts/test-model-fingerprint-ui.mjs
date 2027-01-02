// 模型指纹测试入口按钮与结果面板（src/client/ModelFingerprint*.tsx + modelFingerprint.ts）的纯逻辑与静态断言。
// 不依赖 React / 浏览器：纯函数直接导入，DOM/样式/注册/产物做源码与静态检查。
// 见 docs/requirements/270102-mf7x2a-model-fingerprint-test.md。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const fp = await import('../src/client/modelFingerprint.ts');

const buttonSrc = read('src/client/ModelFingerprintButton.tsx');
const panelSrc = read('src/client/ModelFingerprintPanel.tsx');
const logicSrc = read('src/client/modelFingerprint.ts');
const entry = read('src/client/entry.tsx');
const css = read('src/client/cuckoo.css');
const bundle = read('client/client.js');

let passed = 0;
function check(name, fn) {
  try { fn(); passed += 1; console.log('ok   ' + name); }
  catch (err) { console.error('FAIL ' + name); throw err; }
}

// 虚构 provider / 模型（不依赖真实 provider id、插件名或模型名，验证通用性）。
const PROVIDERS = [
  { id: 'route-alpha', name: 'Alpha 路由', source: 'capy', models: [
    { id: 'm-a1', name: 'Alpha One', testable: true },
    { id: 'm-a2', name: 'Alpha Two', testable: true },
    { id: 'm-a3', name: 'Alpha Resting', testable: false, reason: '账号休息中' },
  ] },
  { id: 'route-beta', name: 'Beta 网关', source: 'cuko', models: [
    { id: 'm-b1', name: 'Beta One', testable: true },
    { id: 'm-b2', name: 'Beta Two', testable: true },
  ] },
  { id: 'route-gamma', name: 'Gamma 插件', source: 'magpie', models: [
    { id: 'm-g1', name: 'Gamma One', testable: true },
  ] },
  { id: 'ext-official', name: '外部官方', source: 'external', models: [
    { id: 'm-e1', name: 'External One', testable: true },
    { id: 'm-e2', name: 'External Two', testable: false, reason: '宿主未暴露调用接口' },
  ] },
  { id: 'unknown-src', name: '未知来源', source: 'mystery', models: [{ id: 'm-u1', name: 'Mystery One', testable: true }] },
];
const PROBES = [
  { id: 'p-identity', title: '身份自述', chars: 30, default: true },
  { id: 'p-behavior', title: '行为计数', chars: 20, default: true },
  { id: 'p-reason', title: '逻辑谜题', chars: 40, default: true },
  { id: 'p-policy', title: '安全策略', chars: 35 },
  { id: 'p-cutoff', title: '知识截止', chars: 18 },
];
const CATALOG = { ok: true, providers: PROVIDERS, probes: PROBES, probesVersion: 'probes-2027.01-test', library: { version: '2027.01-test', models: 12, families: 6 } };

function mkResult(over = {}) {
  return {
    provider: 'route-alpha', model: 'm-a1', modelName: 'Alpha One', providerName: 'Alpha 路由',
    status: 'done', ms: 1234, usage: { promptTokens: 20, completionTokens: 10 },
    probes: [{ id: 'p-identity', status: 'ok', text: '我是 Alpha One，由虚构实验室开发。', ms: 400 }],
    ...over,
  };
}
const VERDICT_MATCH = {
  top: { family: 'alpha', version: 'v1', label: 'Alpha One', score: 6, confidence: 0.82, band: 'high' },
  candidates: [
    { family: 'alpha', version: 'v1', label: 'Alpha One', score: 6, confidence: 0.82, band: 'high' },
    { family: 'beta', version: 'v2', label: 'Beta Two', score: 2, confidence: 0.3, band: 'low' },
  ],
  matchesConfig: 'match', claimed: { family: 'alpha', version: 'v1', label: 'Alpha One' }, evidence: [
    { probeId: 'p-identity', rule: '自称 Alpha', weight: 0.5, matched: true, excerpt: '我是 Alpha One' },
    { probeId: 'p-behavior', rule: '计数规则', weight: 1, matched: false, excerpt: '' },
  ], inconclusive: false, disclaimer: fp.DISCLAIMER,
};
const VERDICT_MISMATCH = {
  top: { family: 'beta', version: 'v2', label: 'Beta Two', score: 5, confidence: 0.66, band: 'medium' },
  candidates: [
    { family: 'beta', version: 'v2', label: 'Beta Two', score: 5, confidence: 0.66, band: 'medium' },
    { family: 'alpha', version: 'v1', label: 'Alpha One', score: 3, confidence: 0.34, band: 'low' },
    { family: 'gamma', version: 'v1', label: 'Gamma One', score: 1, confidence: 0.1, band: 'low' },
    { family: 'delta', version: 'v1', label: 'Delta One', score: 0.5, confidence: 0.05, band: 'low' },
  ],
  matchesConfig: 'mismatch', claimed: { family: 'alpha', version: 'v1', label: 'Alpha One' }, evidence: [
    { probeId: 'p-behavior', rule: '计数规则', weight: 1, matched: true, excerpt: '答案是 2' },
  ], inconclusive: false, disclaimer: fp.DISCLAIMER,
};
const VERDICT_UNKNOWN = {
  top: null, candidates: [], matchesConfig: 'unknown', claimed: null, evidence: [], inconclusive: true, disclaimer: fp.DISCLAIMER,
};

// ---------- 1. 目录整理与分组 ----------
check('groupCatalog：本插件路由在前、外部在后；未知 source 按外部处理；统计正确', () => {
  const g = fp.groupCatalog(PROVIDERS);
  assert.deepEqual(g.pluginGroups.map((x) => x.id), ['route-alpha', 'route-beta', 'route-gamma']);
  assert.deepEqual(g.externalGroups.map((x) => x.id), ['ext-official', 'unknown-src']);
  assert.equal(g.groups.length, 5);
  assert.equal(g.totalModels, 9);
  assert.equal(g.testableCount, 7);
  assert.equal(g.pluginTestableCount, 5);
  assert.equal(g.externalTestableCount, 2);
  assert.equal(g.groups[0].sourceLabel, 'capy');
  assert.equal(g.groups[1].sourceLabel, 'Cuko 网关');
  assert.equal(g.groups[2].sourceLabel, 'Magpie');
  assert.equal(g.groups[3].sourceLabel, '外部');
  assert.equal(g.groups[4].source, 'external', '未知 source 一律按外部处理');
  const untestable = g.groups[0].models.find((m) => m.model === 'm-a3');
  assert.equal(untestable.testable, false);
  assert.equal(untestable.reason, '账号休息中');
});

check('groupCatalog / normalizeProviders：空值、重复、非法输入不抛错', () => {
  for (const bad of [null, undefined, {}, 'x', [null, 3, { id: '' }]]) {
    const g = fp.groupCatalog(bad);
    assert.equal(g.groups.length, 0);
    assert.equal(g.totalModels, 0);
  }
  const dup = fp.groupCatalog([
    { id: 'p', name: 'P', source: 'capy', models: [{ id: 'm', name: 'M', testable: true }, { id: 'm', name: 'M2', testable: true }] },
    { id: 'p', name: 'P2', source: 'cuko', models: [{ id: 'm2', name: 'M3', testable: true }] },
  ]);
  assert.equal(dup.groups.length, 1);
  assert.equal(dup.groups[0].models.length, 1, '同 provider 重复模型去重');
  assert.equal(dup.groups[0].models[0].modelName, 'M');
});

check('normalizeCatalog：ok:false 保留 error；探针/库版本兜底', () => {
  const bad = fp.normalizeCatalog({ ok: false, error: '宿主 llm 服务不可用', providers: [], probes: PROBES, library: { version: 'v9', models: 3 } });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, '宿主 llm 服务不可用');
  assert.equal(bad.probes.length, 5);
  assert.equal(bad.library.version, 'v9');
  const empty = fp.normalizeCatalog(null);
  assert.equal(empty.ok, false);
  assert.equal(empty.library.version, '未知');
  assert.equal(empty.probes.length, 0);
  assert.equal(empty.probesVersion, '', '缺省 probesVersion 为空串，不崩');
  const dflt = fp.normalizeCatalog({ ok: true, probes: [{ id: 'a', title: 'A', default: true }] });
  assert.equal(dflt.probes[0].isDefault, true);
});

check('normalizeCatalog：保留 probesVersion（顶层与 library 兼容回退）与 library.version', () => {
  const top = fp.normalizeCatalog({ ok: true, probes: PROBES, probesVersion: 'pv-1', library: { version: 'lv-1', models: 9 } });
  assert.equal(top.probesVersion, 'pv-1');
  assert.equal(top.library.version, 'lv-1');
  assert.equal(top.library.models, 9);
  assert.equal(top.library.families, 0, '目录未给 families 时兜底 0');
  assert.equal(top.library.probesVersion, 'pv-1', 'library 里也镜像一份，便于统一读取');
  const withFam = fp.normalizeCatalog({ ok: true, probes: PROBES, library: { version: 'lv-1', models: 24, families: 12 } });
  assert.equal(withFam.library.models, 24);
  assert.equal(withFam.library.families, 12, '保留后端 library.families（家族数）');
  // 后端只把 probesVersion 放在 library 里（或只给 libraryVersion）时也能读到
  const inLib = fp.normalizeCatalog({ ok: true, probes: PROBES, library: { version: 'lv-2', probesVersion: 'pv-2', models: 4 } });
  assert.equal(inLib.probesVersion, 'pv-2');
  assert.equal(inLib.library.probesVersion, 'pv-2');
  const runOnly = fp.normalizeCatalog({ ok: true, probes: PROBES, libraryVersion: 'lv-3' });
  assert.equal(runOnly.library.version, 'lv-3');
  assert.equal(runOnly.probesVersion, '');
});

// ---------- 2. 默认勾选 ----------
check('defaultSelection：只默认本插件路由可测模型，外部/不可测不选，上限 12', () => {
  const def = fp.defaultSelection(PROVIDERS);
  assert.deepEqual(def.keys, ['route-alpha\u001fm-a1', 'route-alpha\u001fm-a2', 'route-beta\u001fm-b1', 'route-beta\u001fm-b2', 'route-gamma\u001fm-g1']);
  assert.equal(def.limited, false);
  assert.equal(def.usedFallback, false);
  assert.equal(def.pluginTestable, 5);
  assert.equal(def.externalTestable, 2);
  const keys = new Set(def.keys);
  assert.ok(!keys.has(fp.targetKey('ext-official', 'm-e1')), '外部 provider 不默认勾选');
  assert.ok(!keys.has(fp.targetKey('route-alpha', 'm-a3')), '不可测项不默认勾选');
});

check('defaultSelection：本插件路由超过 12 个时只取前 12 个并标记 limited', () => {
  const many = [];
  for (let i = 0; i < 15; i += 1) many.push({ id: 'route-' + i, name: '路由 ' + i, source: 'magpie', models: [{ id: 'm' + i, name: '模型 ' + i, testable: true }] });
  many.push({ id: 'ext', name: '外部', source: 'external', models: [{ id: 'e', name: '外部模型', testable: true }] });
  const def = fp.defaultSelection(many);
  assert.equal(def.keys.length, 12);
  assert.equal(def.limited, true);
  assert.equal(def.usedFallback, false);
  assert.equal(def.limit, 12);
  assert.equal(def.keys[0], 'route-0\u001fm0');
  assert.equal(def.keys[11], 'route-11\u001fm11');
  assert.ok(!def.keys.includes('route-12\u001fm12'));
  assert.equal(fp.selectionLimitNote(), '已选前 12 个，可手动调整');
  // 自定义上限同样生效
  assert.equal(fp.defaultSelection(many, 3).keys.length, 3);
});

check('defaultSelection：本插件路由没有可测模型时回退外部可测模型（同样上限 12）', () => {
  const onlyExternal = [
    { id: 'route-x', name: 'X', source: 'capy', models: [{ id: 'rest', name: '休息中', testable: false, reason: '账号休息中' }] },
    { id: 'ext-a', name: '外部 A', source: 'external', models: [{ id: 'e1', name: 'E1', testable: true }, { id: 'e2', name: 'E2', testable: false, reason: '不支持' }] },
    { id: 'ext-b', name: '外部 B', source: 'external', models: [{ id: 'e3', name: 'E3', testable: true }] },
  ];
  const def = fp.defaultSelection(onlyExternal);
  assert.equal(def.usedFallback, true);
  assert.deepEqual(def.keys, ['ext-a\u001fe1', 'ext-b\u001fe3']);
  assert.equal(def.pluginTestable, 0);
  // 外部可测也超过上限时同样封顶
  const manyExt = [];
  for (let i = 0; i < 14; i += 1) manyExt.push({ id: 'ext-' + i, name: '外部 ' + i, source: 'external', models: [{ id: 'e' + i, name: 'E' + i, testable: true }] });
  const def2 = fp.defaultSelection(manyExt);
  assert.equal(def2.usedFallback, true);
  assert.equal(def2.keys.length, 12);
  assert.equal(def2.limited, true);
});

check('defaultSelection：全无可测模型时 keys 为空、不标记回退', () => {
  const none = [
    { id: 'a', name: 'A', source: 'capy', models: [{ id: 'm', name: 'M', testable: false, reason: '账号休息中' }] },
    { id: 'b', name: 'B', source: 'external', models: [{ id: 'n', name: 'N', testable: false, reason: '宿主未暴露调用接口' }] },
  ];
  const def = fp.defaultSelection(none);
  assert.deepEqual(def.keys, []);
  assert.equal(def.usedFallback, false);
  assert.equal(def.totalTestable, 0);
  assert.equal(def.limited, false);
  // 空目录
  assert.deepEqual(fp.defaultSelection([]).keys, []);
});

check('selectedTargets / selectedHasExternal / groupSelectionState / filterGroups', () => {
  const keys = new Set(['route-beta\u001fm-b1', 'ext-official\u001fm-e1']);
  const targets = fp.selectedTargets(PROVIDERS, keys);
  assert.deepEqual(targets.map((t) => t.key), ['route-beta\u001fm-b1', 'ext-official\u001fm-e1'], '保持目录顺序');
  assert.equal(targets[0].providerName, 'Beta 网关');
  assert.equal(targets[1].external, true);
  assert.equal(fp.selectedHasExternal(PROVIDERS, keys), true);
  assert.equal(fp.selectedHasExternal(PROVIDERS, new Set(['route-alpha\u001fm-a1'])), false);
  const grouped = fp.groupCatalog(PROVIDERS);
  const alpha = grouped.groups[0];
  const st0 = fp.groupSelectionState(alpha, new Set());
  assert.equal(st0.total, 2, '只统计可测模型');
  assert.equal(st0.allSelected, false);
  assert.equal(st0.someSelected, false);
  const st1 = fp.groupSelectionState(alpha, new Set(['route-alpha\u001fm-a1']));
  assert.equal(st1.someSelected, true);
  assert.equal(st1.allSelected, false);
  const st2 = fp.groupSelectionState(alpha, new Set(['route-alpha\u001fm-a1', 'route-alpha\u001fm-a2']));
  assert.equal(st2.allSelected, true);
  assert.equal(st2.selected, 2);
  assert.equal(fp.filterGroups(grouped.groups, '').length, 5);
  assert.deepEqual(fp.filterGroups(grouped.groups, 'beta').map((g) => g.id), ['route-beta']);
  assert.deepEqual(fp.filterGroups(grouped.groups, 'gamma one').map((g) => g.id), ['route-gamma']);
  assert.deepEqual(fp.filterGroups(grouped.groups, '外部官方').map((g) => g.id), ['ext-official']);
  assert.deepEqual(fp.filterGroups(grouped.groups, '不存在的词'), []);
});

// ---------- 3. 成本估算 ----------
check('estimatedRequests / probeIdsForMode / probeCountForMode：快速 3、完整全部，缺省回退', () => {
  assert.equal(fp.estimatedRequests([1, 2, 3], 3), 9);
  assert.equal(fp.estimatedRequests(12, PROBES.length), 60);
  assert.equal(fp.estimatedRequests([], 3), 0);
  assert.equal(fp.estimatedRequests(null, null), 0);
  assert.deepEqual(fp.probeIdsForMode(PROBES, 'fast'), ['p-identity', 'p-behavior', 'p-reason']);
  assert.deepEqual(fp.probeIdsForMode(PROBES, 'full'), ['p-identity', 'p-behavior', 'p-reason', 'p-policy', 'p-cutoff']);
  // 没有 default 标记时取前 3 个
  const plain = PROBES.map((p) => ({ id: p.id, title: p.title }));
  assert.deepEqual(fp.probeIdsForMode(plain, 'fast'), ['p-identity', 'p-behavior', 'p-reason']);
  // default 标记超过 3 个时仍封顶 3 个
  const manyDefault = PROBES.map((p) => ({ id: p.id, title: p.title, default: true }));
  assert.equal(fp.probeIdsForMode(manyDefault, 'fast').length, 3);
  assert.equal(fp.probeCountForMode(PROBES, 'fast'), 3);
  assert.equal(fp.probeCountForMode(PROBES, 'full'), 5);
  assert.equal(fp.probeCountForMode([], 'fast'), 3, '目录没给探针时快速版按 3 兜底');
  assert.equal(fp.probeCountForMode([], 'full'), 7, '目录没给探针时完整版按 7 兜底（与后端 7 探针同步）');
  assert.equal(fp.FULL_PROBE_FALLBACK, 7);
  assert.equal(fp.describeProbeIds(PROBES, ['p-identity', 'p-reason']), '身份自述、逻辑谜题');
  assert.equal(fp.probeTitleOf(PROBES, 'p-policy'), '安全策略');
  assert.equal(fp.probeTitleOf(PROBES, 'missing'), 'missing');
});

check('成本提示条文案与开始按钮模型数（产品决策 §4 固定口吻）', () => {
  const text = fp.costSummaryText(12, 36);
  assert.equal(text, '将测试 12 个模型，发送约 36 个小请求；每个模型只回答几十个字，消耗很少额度。不会发送你的对话或文件。外部 provider 按其计费规则消耗额度。');
  assert.match(text, /不会发送你的对话或文件/);
  assert.match(text, /外部 provider 按其计费规则消耗额度/);
  assert.equal(fp.costSummaryText(0, 0), '将测试 0 个模型，发送约 0 个小请求；每个模型只回答几十个字，消耗很少额度。不会发送你的对话或文件。外部 provider 按其计费规则消耗额度。');
  assert.match(panelSrc, /'开始测试（' \+ targets\.length \+ ' 个模型）'/);
});

// ---------- 4. 四态判定与摘要 ----------
check('resultStateOf：四态判定（一致/不一致/无法判定/测试失败）+ 运行中占位', () => {
  assert.deepEqual(fp.resultStateOf(mkResult({ verdict: VERDICT_MATCH })), { state: 'match', label: '一致' });
  assert.deepEqual(fp.resultStateOf(mkResult({ verdict: VERDICT_MISMATCH })), { state: 'mismatch', label: '不一致' });
  assert.deepEqual(fp.resultStateOf(mkResult({ verdict: VERDICT_UNKNOWN })), { state: 'unknown', label: '无法判定' });
  assert.deepEqual(fp.resultStateOf(mkResult({ status: 'error', error: '401 鉴权失败', verdict: undefined })), { state: 'failed', label: '测试失败' });
  assert.deepEqual(fp.resultStateOf(mkResult({ status: 'skipped' })), { state: 'failed', label: '测试失败' });
  assert.deepEqual(fp.resultStateOf(mkResult({ status: 'pending', verdict: undefined })), { state: 'pending', label: '等待测试' });
  assert.deepEqual(fp.resultStateOf(mkResult({ status: 'running', verdict: undefined })), { state: 'pending', label: '测试中' });
});

check('resultStateOf：fail-closed —— 失败/低置信度/缺 verdict 永不判为一致', () => {
  // status error 即使带了 verdict 也算测试失败
  assert.equal(fp.resultStateOf(mkResult({ status: 'error', verdict: VERDICT_MATCH })).state, 'failed');
  // band=low 一律无法判定（即使 matchesConfig 为 match/mismatch）
  const low = { ...VERDICT_MATCH, matchesConfig: 'match', top: { ...VERDICT_MATCH.top, band: 'low' } };
  assert.equal(fp.resultStateOf(mkResult({ verdict: low })).state, 'unknown');
  const lowMis = { ...VERDICT_MISMATCH, top: { ...VERDICT_MISMATCH.top, band: 'low' } };
  assert.equal(fp.resultStateOf(mkResult({ verdict: lowMis })).state, 'unknown');
  // inconclusive / top=null / 缺 verdict 都是无法判定
  assert.equal(fp.resultStateOf(mkResult({ verdict: { ...VERDICT_MATCH, inconclusive: true } })).state, 'unknown');
  assert.equal(fp.resultStateOf(mkResult({ verdict: { ...VERDICT_MATCH, top: null } })).state, 'unknown');
  assert.equal(fp.resultStateOf(mkResult({ verdict: undefined })).state, 'unknown');
  // matchesConfig 未知值回退无法判定
  assert.equal(fp.resultStateOf(mkResult({ verdict: { ...VERDICT_MATCH, matchesConfig: 'weird' } })).state, 'unknown');
  // 非法输入不抛错
  assert.equal(fp.resultStateOf(null).state, 'unknown');
});

check('resultStateOf / summarizeResults 与后端 summarizeVerdicts 口径一致：仅 error/skipped/failed 计 failed，done 无 verdict 计 unknown', () => {
  // done 且无 verdict：无法判定（不是测试失败）
  assert.deepEqual(fp.resultStateOf(mkResult({ status: 'done', verdict: undefined })), { state: 'unknown', label: '无法判定' });
  assert.equal(fp.headlineOf(mkResult({ status: 'done', verdict: undefined })), fp.UNKNOWN_TEXT);
  // status error / skipped / failed 都计测试失败（大小写不敏感，与后端 toLowerCase 对齐）
  for (const status of ['error', 'skipped', 'failed', 'ERROR', 'Failed']) {
    assert.equal(fp.resultStateOf(mkResult({ status, verdict: VERDICT_MATCH })).state, 'failed', status + ' 应计测试失败');
  }
  const rows = [
    mkResult({ status: 'done', verdict: undefined }),
    mkResult({ status: 'done', verdict: null }),
    mkResult({ status: 'done', verdict: VERDICT_UNKNOWN }),
    mkResult({ status: 'done', verdict: VERDICT_MATCH }),
    mkResult({ status: 'done', verdict: VERDICT_MISMATCH }),
    mkResult({ status: 'error', error: '401', verdict: undefined }),
    mkResult({ status: 'skipped', verdict: undefined }),
    mkResult({ status: 'failed', error: 'boom', verdict: undefined }),
  ];
  const sum = fp.summarizeResults(rows);
  assert.deepEqual(sum, { total: 8, match: 1, mismatch: 1, unknown: 3, failed: 3, pending: 0 });
  assert.equal(fp.summaryText(sum), '8 个模型中：1 个与配置名一致，1 个不一致，3 个无法判定，3 个测试失败');
  // 与后端 summarizeVerdicts 对同一批「有 verdict」的结果计数一致（后端不计 pending，前端单列 pending）
  const verdictRows = [
    { status: 'done', verdict: VERDICT_MATCH },
    { status: 'done', verdict: VERDICT_MISMATCH },
    { status: 'done', verdict: VERDICT_UNKNOWN },
    { status: 'error', verdict: undefined },
    { status: 'skipped', verdict: undefined },
  ];
  assert.deepEqual(fp.summarizeResults(verdictRows), { total: 5, match: 1, mismatch: 1, unknown: 1, failed: 2, pending: 0 });
});

check('summarizeResults / summaryText：四态计数 + 摘要条文案；pending 不计入四态', () => {
  const results = [
    mkResult({ verdict: VERDICT_MATCH }),
    mkResult({ provider: 'route-beta', model: 'm-b1', verdict: VERDICT_MATCH }),
    mkResult({ provider: 'route-beta', model: 'm-b2', verdict: VERDICT_MISMATCH }),
    mkResult({ provider: 'route-gamma', model: 'm-g1', verdict: VERDICT_UNKNOWN }),
    mkResult({ provider: 'ext-official', model: 'm-e1', status: 'error', error: '超时', verdict: undefined }),
    mkResult({ provider: 'ext-official', model: 'm-e2', status: 'pending', verdict: undefined }),
  ];
  const sum = fp.summarizeResults(results);
  assert.deepEqual(sum, { total: 6, match: 2, mismatch: 1, unknown: 1, failed: 1, pending: 1 });
  assert.equal(fp.summaryText(sum), '6 个模型中：2 个与配置名一致，1 个不一致，1 个无法判定，1 个测试失败');
  assert.equal(fp.summaryText(fp.summarizeResults([])), '0 个模型中：0 个与配置名一致，0 个不一致，0 个无法判定，0 个测试失败');
  assert.equal(fp.summarizeResults(null).total, 0);
});

check('headlineOf / failureReasonOf / mismatchHintOf：主文案与失败原因', () => {
  assert.equal(fp.headlineOf(mkResult({ verdict: VERDICT_MISMATCH })), '配置名 Alpha One，指纹更像 Beta Two（中等置信度）');
  assert.equal(fp.headlineOf(mkResult({ verdict: VERDICT_MATCH })), '配置名 Alpha One，指纹结论：Alpha One（高置信度），与配置名一致');
  assert.equal(fp.headlineOf(mkResult({ verdict: VERDICT_UNKNOWN })), '证据不足，无法判断。可能是模型自称不稳定、被截断或响应异常，建议复测。');
  assert.equal(fp.headlineOf(mkResult({ status: 'error', error: '401 鉴权失败', verdict: undefined })), '请求失败（401 鉴权失败），未得出结论');
  assert.equal(fp.headlineOf(mkResult({ status: 'skipped', verdict: undefined })), '已取消，未完成测试');
  assert.match(fp.headlineOf(mkResult({ status: 'error', error: '', probes: [{ id: 'p', status: 'timeout', error: '超时' }], verdict: undefined })), /超时/);
  assert.equal(fp.failureReasonOf(mkResult({ status: 'error', error: 'boom' })), 'boom');
  assert.equal(fp.failureReasonOf(mkResult({ status: 'error', error: '', probes: [{ id: 'p', status: 'timeout', error: '超时' }] })), '超时');
  assert.equal(fp.failureReasonOf(mkResult({ status: 'error', error: '' })), '未知原因');
  assert.match(fp.mismatchHintOf(mkResult({ verdict: VERDICT_MISMATCH })), /复测/);
  assert.equal(fp.mismatchHintOf(mkResult({ verdict: VERDICT_MATCH })), '');
});

check('candidatesOf / candidatesSummary：Top 2–3、去重、按分数排序、空候选回退 top', () => {
  const cands = fp.candidatesOf(VERDICT_MISMATCH, 3);
  assert.equal(cands.length, 3);
  assert.deepEqual(cands.map((c) => c.label), ['Beta Two', 'Alpha One', 'Gamma One']);
  assert.equal(cands[0].bandLabel, '中');
  assert.equal(cands[1].bandLabel, '低');
  assert.equal(fp.candidatesSummary(VERDICT_MISMATCH), '更像 Beta Two（中等置信度）；其次 Alpha One（低置信度）；其次 Gamma One（低置信度）');
  const fallback = fp.candidatesOf({ top: VERDICT_MATCH.top, candidates: [] }, 3);
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0].label, 'Alpha One');
  // candidates 未包含 top 时补到首位
  const missingTop = fp.candidatesOf({ top: { label: 'Top', band: 'high', score: 9 }, candidates: [{ label: 'Other', band: 'low', score: 2 }] }, 3);
  assert.deepEqual(missingTop.map((c) => c.label), ['Top', 'Other']);
  assert.equal(fp.candidatesOf(null, 3).length, 0);
  assert.equal(fp.confidenceWord('high'), '高置信度');
  assert.equal(fp.confidenceWord('medium'), '中等置信度');
  assert.equal(fp.confidenceWord('low'), '低置信度');
  assert.equal(fp.confidenceBandLabel('medium'), '中');
});

check('evidenceForProbe / probeStatusLabel / truncateText', () => {
  const ev = fp.evidenceForProbe(VERDICT_MATCH, 'p-identity');
  assert.equal(ev.length, 1);
  assert.equal(ev[0].rule, '自称 Alpha');
  assert.equal(ev[0].matched, true);
  assert.equal(fp.evidenceForProbe(VERDICT_MATCH, 'p-behavior')[0].matched, false, '未命中规则也保留用于解释');
  assert.equal(fp.evidenceForProbe(null, 'x').length, 0);
  assert.equal(fp.probeStatusLabel('ok'), '成功');
  assert.equal(fp.probeStatusLabel('timeout'), '超时');
  assert.equal(fp.probeStatusLabel('error'), '失败');
  const short = fp.truncateText('hello', 160);
  assert.deepEqual(short, { text: 'hello', truncated: false });
  const long = fp.truncateText('x'.repeat(500), 160);
  assert.equal(long.truncated, true);
  assert.equal(long.text.length, 160);
  assert.ok(long.text.endsWith('…'));
});

check('progressOf / retryTargetsOf / filterResults', () => {
  const run = { state: 'running', total: 3, finished: 1, results: [
    { provider: 'a', model: 'm1', modelName: 'M1', providerName: 'A', status: 'done' },
    { provider: 'a', model: 'm2', modelName: 'M2', providerName: 'A', status: 'running' },
    { provider: 'b', model: 'm3', modelName: 'M3', providerName: 'B', status: 'pending' },
  ] };
  const p = fp.progressOf(run);
  assert.equal(p.finished, 1);
  assert.equal(p.total, 3);
  assert.equal(p.percent, 33);
  assert.equal(p.currentLabel, 'A / M2');
  assert.equal(p.currentRunning, true);
  // finished 缺失时按终态计数
  const p2 = fp.progressOf({ state: 'done', total: 2, results: [{ status: 'done' }, { status: 'error' }] });
  assert.equal(p2.finished, 2);
  assert.equal(p2.percent, 100);
  assert.equal(p2.currentLabel, '');
  assert.equal(fp.progressOf(null).total, 0);
  const rt = fp.retryTargetsOf({ results: [
    { provider: 'a', model: 'm1', status: 'done' },
    { provider: 'a', model: 'm2', status: 'error' },
    { provider: 'b', model: 'm3', status: 'skipped' },
    { provider: 'b', model: 'm4', status: 'pending' },
  ] });
  assert.deepEqual(rt, [{ provider: 'a', model: 'm2' }, { provider: 'b', model: 'm3' }, { provider: 'b', model: 'm4' }]);
  assert.deepEqual(fp.retryTargetsOf(null), []);
  const results = [mkResult({ verdict: VERDICT_MATCH }), mkResult({ verdict: VERDICT_MISMATCH }), mkResult({ verdict: VERDICT_UNKNOWN }), mkResult({ status: 'error', verdict: undefined })];
  assert.equal(fp.filterResults(results, false).length, 4);
  assert.deepEqual(fp.filterResults(results, true).map((r) => fp.resultStateOf(r).state), ['mismatch']);
});

// ---------- 5. 报告与导出 ----------
check('formatDuration / formatUsage / totalTokensOf / formatTime / reportFileStem', () => {
  assert.equal(fp.formatDuration(420), '420 毫秒');
  assert.equal(fp.formatDuration(1500), '1.5 秒');
  assert.equal(fp.formatDuration(65000), '1 分 05 秒');
  assert.equal(fp.formatDuration(-1), '');
  assert.equal(fp.formatDuration('abc'), '');
  assert.equal(fp.formatUsage({ promptTokens: 20, completionTokens: 10 }), '输入 20 / 输出 10 tokens');
  assert.equal(fp.formatUsage({ inputTokens: 5, outputTokens: 7, estimated: true }), '输入 5 / 输出 7 tokens（估算）');
  assert.equal(fp.formatUsage({ totalTokens: 30 }), '30 tokens');
  assert.equal(fp.formatUsage(null), '');
  assert.equal(fp.totalTokensOf([{ usage: { totalTokens: 10 } }, { usage: { promptTokens: 2, completionTokens: 3 } }, {}]), 15);
  assert.equal(fp.formatTime('2027-01-02T11:03:07.000Z'), fp.formatTime(new Date('2027-01-02T11:03:07.000Z').getTime()));
  assert.match(fp.formatTime('2027-01-02T11:03:07.000Z'), /^2027-01-02 \d{2}:\d{2}:\d{2}$/);
  assert.equal(fp.formatTime(''), '');
  assert.equal(fp.formatTime('not-a-date'), '');
  assert.equal(fp.reportFileStem('fp_abc-123'), 'model-fingerprint-fp_abc-123');
  assert.match(fp.reportFileStem('', Date.now()), /^model-fingerprint-\d{8}-\d{6}$/);
});

check('buildReport / formatReportMarkdown：含时间、指纹库版本、探针套件版本与列表、每模型结论与证据、免责声明', () => {
  const run = {
    runId: 'fp_test_1', state: 'done', total: 3, finished: 3,
    startedAt: '2027-01-02T11:00:00.000Z', finishedAt: '2027-01-02T11:00:12.500Z',
    probeIds: ['p-identity', 'p-behavior', 'p-reason'],
    results: [
      mkResult({ verdict: VERDICT_MATCH }),
      mkResult({ provider: 'route-beta', model: 'm-b1', modelName: 'Beta One', providerName: 'Beta 网关', verdict: VERDICT_MISMATCH, probes: [{ id: 'p-behavior', status: 'ok', text: '答案是 2', ms: 300 }, { id: 'p-reason', status: 'timeout', error: '超时', ms: 25000 }] }),
      mkResult({ provider: 'ext-official', model: 'm-e1', modelName: 'External One', providerName: '外部官方', status: 'error', error: '401 鉴权失败', verdict: undefined, probes: [] }),
    ],
  };
  const report = fp.buildReport(run, CATALOG, { mode: 'fast', now: '2027-01-02T11:01:00.000Z' });
  assert.equal(report.runId, 'fp_test_1');
  assert.equal(report.library.version, '2027.01-test');
  assert.equal(report.library.models, 12);
  assert.equal(report.library.families, 6, '报告 library 保留 families（家族数）');
  assert.equal(report.probesVersion, 'probes-2027.01-test', 'catalog 带 probesVersion 时报告保留');
  assert.equal(report.libraryVersion, '2027.01-test');
  assert.deepEqual(report.probes.map((p) => p.id), ['p-identity', 'p-behavior', 'p-reason']);
  assert.equal(report.summary.match, 1);
  assert.equal(report.summary.mismatch, 1);
  assert.equal(report.summary.failed, 1);
  assert.equal(report.disclaimer, fp.DISCLAIMER);
  assert.equal(report.results.length, 3);
  const md = fp.formatReportMarkdown(report);
  assert.match(md, /^# 模型指纹测试报告/);
  assert.match(md, /测试时间：/);
  assert.match(md, /指纹库 v2027\.01-test（12 个模型版本，6 个家族）/);
  assert.doesNotMatch(md, /个模型家族\/版本/);
  // JSON 导出包含 families，文案与面板一致（模型版本 + 家族）
  const parsedReport = JSON.parse(fp.buildExportJson(report));
  assert.equal(parsedReport.library.models, 12);
  assert.equal(parsedReport.library.families, 6);
  assert.match(md, /探针套件 vprobes-2027\.01-test（p-identity、p-behavior、p-reason）（共 3 个）/);
  assert.match(md, /探针套件 vprobes-2027\.01-test/);
  assert.match(md, /摘要：3 个模型中：1 个与配置名一致，1 个不一致，0 个无法判定，1 个测试失败/);
  assert.match(md, /配置名 Alpha One，指纹结论：Alpha One（高置信度），与配置名一致/);
  assert.match(md, /配置名 Beta One，指纹更像 Beta Two（中等置信度）/);
  assert.match(md, /请求失败（401 鉴权失败），未得出结论/);
  assert.match(md, /候选：更像 Beta Two（中等置信度）/);
  assert.match(md, /证据：/);
  assert.match(md, /自称 Alpha（权重 0\.5，命中）/);
  assert.match(md, /原文：我是 Alpha One/);
  assert.match(md, /错误：超时/);
  assert.ok(md.includes('## 免责声明'));
  assert.ok(md.trimEnd().endsWith(fp.DISCLAIMER), '报告尾部必须是免责声明');
  assert.match(md, /结论仅供参考/);
  assert.match(md, /不构成对任何服务商的指控/);
  assert.match(fp.PANEL_SUBTITLE, /结果仅供参考/);
  // 报告不包含任何凭据字段
  assert.doesNotMatch(md, /api[-_]?key|token|password|secret/i.test(md) ? /api[-_]?key|password|secret/i : /$^/);
  // 无结果时也能生成报告
  const empty = fp.formatReportMarkdown(fp.buildReport({ runId: 'fp_empty', state: 'cancelled', results: [] }, CATALOG, { mode: 'fast' }));
  assert.match(empty, /（没有结果）/);
  assert.ok(empty.includes(fp.DISCLAIMER));
});

check('版本兼容读取：catalog.probesVersion → run.probesVersion → catalog.library.probesVersion；libraryVersion 同理；缺省不崩', () => {
  const run = { runId: 'fp_ver', state: 'done', startedAt: '2027-01-02T11:00:00.000Z', finishedAt: '2027-01-02T11:00:02.000Z', results: [mkResult({ verdict: VERDICT_MATCH })] };
  // 1) catalog 与 run 都带版本：优先 catalog
  const both = fp.buildReport({ ...run, probesVersion: 'run-pv', libraryVersion: 'run-lv', library: { version: 'run-lib' } }, { ...CATALOG, probesVersion: 'cat-pv', library: { version: 'cat-lv', models: 12 } }, { mode: 'fast', now: '2027-01-02T11:01:00.000Z' });
  assert.equal(both.probesVersion, 'cat-pv');
  assert.equal(both.libraryVersion, 'cat-lv');
  // 2) catalog 缺 probesVersion / library.version：回退 run 上的字段
  const runOnly = fp.buildReport({ ...run, probesVersion: 'run-pv', libraryVersion: 'run-lv' }, { ok: true, probes: PROBES }, { mode: 'fast', now: '2027-01-02T11:01:00.000Z' });
  assert.equal(runOnly.probesVersion, 'run-pv');
  assert.equal(runOnly.libraryVersion, 'run-lv');
  assert.equal(runOnly.library.version, 'run-lv');
  // 3) catalog 只在 library 里带 probesVersion：仍能读到
  const libOnly = fp.buildReport(run, { ok: true, probes: PROBES, library: { version: 'lib-lv', probesVersion: 'lib-pv', models: 3 } }, { mode: 'fast', now: '2027-01-02T11:01:00.000Z' });
  assert.equal(libOnly.probesVersion, 'lib-pv');
  assert.equal(libOnly.libraryVersion, 'lib-lv');
  const mdLib = fp.formatReportMarkdown(libOnly);
  assert.match(mdLib, /探针套件 vlib-pv（p-identity、p-behavior、p-reason）/);
  assert.match(mdLib, /指纹库 vlib-lv（3 个模型版本）/);
  // 4) run.library.version 兜底
  const runLib = fp.buildReport({ ...run, library: { version: 'runlib-lv' } }, { ok: true, probes: PROBES }, { mode: 'fast', now: '2027-01-02T11:01:00.000Z' });
  assert.equal(runLib.libraryVersion, 'runlib-lv');
  // 5) 版本全部缺省：不崩，报告回退「未知」/空串，Markdown 仍有探针列表
  const none = fp.buildReport(run, { ok: true, probes: PROBES }, { mode: 'fast', now: '2027-01-02T11:01:00.000Z' });
  assert.equal(none.probesVersion, '');
  assert.equal(none.libraryVersion, '', '缺省时 libraryVersion 为空串（与契约一致），不崩');
  assert.equal(none.library.version, '未知');
  const mdNone = fp.formatReportMarkdown(none);
  assert.match(mdNone, /指纹库 版本未知/);
  assert.match(mdNone, /探针套件：身份自述（p-identity）、行为计数（p-behavior）、逻辑谜题（p-reason）（共 3 个）/);
  const jsonNone = JSON.parse(fp.buildExportJson(none));
  assert.equal(jsonNone.probesVersion, '');
  assert.equal(jsonNone.libraryVersion, '未知', 'JSON 里指纹库版本缺失时回退「未知」');
  // 6) 非法输入不崩
  assert.equal(fp.probesVersionOf(null, null), '');
  assert.equal(fp.libraryVersionOf(null, null), '');
  assert.equal(fp.probesVersionOf({ probesVersion: '  pv  ' }, null), 'pv');
  assert.equal(fp.libraryVersionOf(fp.normalizeCatalog({ ok: true }), null), '', '目录里的「未知」视为缺省');
});

check('buildExportJson：可 JSON.parse、含 schema/时间/版本/摘要/结果/免责声明', () => {
  const run = { runId: 'fp_test_2', state: 'done', startedAt: '2027-01-02T11:00:00.000Z', finishedAt: '2027-01-02T11:00:05.000Z', results: [mkResult({ verdict: VERDICT_MISMATCH })] };
  const report = fp.buildReport(run, CATALOG, { mode: 'full', now: '2027-01-02T11:02:00.000Z' });
  const json = fp.buildExportJson(report);
  const parsed = JSON.parse(json);
  assert.equal(parsed.schema, 'cuckoo.model-fingerprint.report.v1');
  assert.equal(parsed.runId, 'fp_test_2');
  assert.equal(parsed.library.version, '2027.01-test');
  assert.equal(parsed.probesVersion, 'probes-2027.01-test', 'JSON 导出含探针套件版本');
  assert.equal(parsed.libraryVersion, '2027.01-test', 'JSON 导出含指纹库版本');
  assert.match(json, /"probesVersion": "probes-2027\.01-test"/);
  assert.match(json, /"libraryVersion": "2027\.01-test"/);
  assert.equal(parsed.probes.length, 5, '完整版导出全部探针');
  assert.equal(parsed.summary.mismatch, 1);
  assert.equal(parsed.results[0].verdict.matchesConfig, 'mismatch');
  assert.equal(parsed.disclaimer, fp.DISCLAIMER);
  assert.match(json, /\n  "schema"/);
  assert.doesNotMatch(json, /api[-_]?key|password|secret/i);
});

check('extractErrorMessage：优先 error / message，截断超长', () => {
  assert.equal(fp.extractErrorMessage({ ok: false, error: '已有测试进行中' }, '失败'), '已有测试进行中');
  assert.equal(fp.extractErrorMessage({ message: 'boom' }, '失败'), 'boom');
  assert.equal(fp.extractErrorMessage(null, '失败'), '失败');
  assert.equal(fp.extractErrorMessage({ error: 'x'.repeat(500) }, '失败').length, 241);
});

// ---------- 6. 组件源码约束 ----------
check('组件只用 host-react createElement，不用 Astryx / react19 / 原生 JSX 组件库', () => {
  for (const src of [buttonSrc, panelSrc]) {
    assert.match(src, /import \* as HostReact from 'host-react'/);
    assert.match(src, /HostReact\.createElement|const h(: any)? = HostReact\.createElement/);
    assert.doesNotMatch(src, /@astryxdesign/);
    assert.doesNotMatch(src, /from 'react19'/);
    assert.doesNotMatch(src, /from 'react'/);
    assert.doesNotMatch(src, /@heroicons/);
  }
  assert.match(buttonSrc, /import ModelFingerprintPanel, \{ FlaskIcon \} from '\.\/ModelFingerprintPanel'/);
});

check('面板：createPortal 到 document.body，role=dialog、aria-modal、Escape/点外部关闭、z-index ≥ 1200', () => {
  assert.match(panelSrc, /import \{ createPortal \} from 'react-dom19'/);
  assert.match(panelSrc, /return createPortal\(overlay, document\.body\)/);
  assert.match(panelSrc, /role: 'dialog'/);
  assert.match(panelSrc, /'aria-modal': 'true'/);
  assert.match(panelSrc, /'aria-labelledby': titleId/);
  assert.match(panelSrc, /e\.key === 'Escape'/);
  assert.match(panelSrc, /document\.addEventListener\('pointerdown', onPointerDown, true\)/);
  assert.match(panelSrc, /dialogRef\.current\.contains\(t\)/);
  assert.match(panelSrc, /e\.key !== 'Tab'/);
  assert.match(css, /\.cuckoo-fp-overlay \{[\s\S]*?z-index: 1200;/);
  assert.match(css, /\.cuckoo-fp-dialog \{[\s\S]*?width: min\(720px, calc\(100vw - 24px\)\);/);
  assert.match(css, /\.cuckoo-fp-body \{[\s\S]*?overflow-y: auto;/);
});

check('按钮：始终显示、不依赖 sessionId、aria-label 与 tooltip 文案、焦点归还', () => {
  assert.match(buttonSrc, /'aria-label': '模型指纹测试'/);
  assert.match(buttonSrc, /title: TOOLTIP_TEXT/);
  assert.match(logicSrc, /TOOLTIP_TEXT = '模型指纹测试：看看你配置的模型到底是什么（会消耗少量额度）'/);
  assert.doesNotMatch(buttonSrc, /props\.sessionId/);
  assert.doesNotMatch(buttonSrc, /sessionId\s*[)}]/);
  assert.doesNotMatch(buttonSrc, /if \(!sessionId\)|return null;\s*\}\s*return h\(/);
  assert.match(buttonSrc, /el\.focus\(/);
  assert.match(buttonSrc, /'aria-haspopup': 'dialog'/);
  assert.match(buttonSrc, /'aria-expanded': open/);
});

check('数据加载与运行：catalog/run/cancel/retry 接口、900ms 轮询、模块级 store 重开恢复', () => {
  assert.match(panelSrc, /fetch\('\/cuckoo\/fingerprint\/catalog'\)/);
  assert.match(panelSrc, /fetch\('\/cuckoo\/fingerprint\/run', \{/);
  assert.match(panelSrc, /fetch\('\/cuckoo\/fingerprint\/run\?id=' \+ encodeURIComponent\(runId\)\)/);
  assert.match(panelSrc, /fetch\('\/cuckoo\/fingerprint\/cancel', \{/);
  assert.match(panelSrc, /fetch\('\/cuckoo\/fingerprint\/retry', \{/);
  assert.match(panelSrc, /body: JSON\.stringify\(\{ runId, targets \}\)/);
  assert.match(logicSrc, /export const POLL_MS = 900;/);
  assert.match(panelSrc, /setTimeout\(tick, POLL_MS\)/);
  assert.match(panelSrc, /const listeners = new Set/);
  assert.match(panelSrc, /fingerprintStore\.resumePolling\(\)/);
  assert.match(panelSrc, /fingerprintStore\.startRun\(targets, probeIds\)/);
  assert.match(panelSrc, /fingerprintStore\.cancelRun\(\)/);
  assert.match(panelSrc, /fingerprintStore\.retryFailed\(\)/);
  // 取消后保留已完成结果：取消只刷新状态，不清空 run
  assert.match(panelSrc, /emit\(\{ busy: '', notice: '已请求取消：已完成的测试结果会保留' \}\)/);
  assert.doesNotMatch(panelSrc, /cancelRun[\s\S]{0,400}run: null/);
});

check('结果区与版本展示：catalog 刷新错误在结果区也渲染重试条；面板显示探针套件版本/指纹库版本；刷新失败保留旧目录', () => {
  // 结果区（if (run) 分支）内必须渲染 snap.catalogError，且带重试动作
  const resultAt = panelSrc.indexOf('/* ---------------------------- 运行/结果区 ---------------------------- */');
  const resultEnd = panelSrc.indexOf('const body = h(', resultAt);
  assert.ok(resultAt > 0 && resultEnd > resultAt, '应找到结果区代码');
  const resultBlock = panelSrc.slice(resultAt, resultEnd);
  assert.match(resultBlock, /if \(snap\.catalogError\)/, '结果区顶部应渲染目录刷新错误条');
  assert.match(resultBlock, /key: 'catalog-err'[\s\S]{0,600}role: 'alert'/, '错误条应带 role=alert');
  assert.match(resultBlock, /fingerprintStore\.loadCatalog\(\)/, '错误条应带重试动作');
  // 面板结果区元信息与底部版本行展示探针套件版本 / 指纹库版本
  assert.match(panelSrc, /probesVersionOf\(cat, run\)/);
  assert.match(panelSrc, /libraryVersionOf\(cat, run\)/);
  assert.match(panelSrc, /'探针套件 v' \+ probesVersion/);
  assert.match(panelSrc, /'指纹库 ' \+ \(libraryVersion \? 'v' \+ libraryVersion : '版本未知'\)/);
  // N-4：面板/报告文案明确「N 个模型版本，M 个家族」，不再写「个家族/版本」
  assert.match(panelSrc, /' 个模型版本'/);
  assert.match(panelSrc, /' 个家族'/);
  assert.doesNotMatch(panelSrc, /个家族\/版本/);
  // N-3：完整版探针数兜底 7（与后端 7 探针同步），不再写死 5
  assert.match(panelSrc, /const fullCount = probes\.length \|\| FULL_PROBE_FALLBACK;/);
  assert.doesNotMatch(panelSrc, /probes\.length \|\| 5\b/);
  assert.doesNotMatch(logicSrc, /=== 'full' \? 5 :/);
  assert.match(panelSrc, /key: 'ver', className: 'cuckoo-fp-meta-line'/);
  // 刷新失败且已有可用目录时保留旧目录（不把 catalog 换成 ok:false，避免结果区版本信息丢失）
  assert.match(panelSrc, /if \(!normalized\.ok && snapshot\.catalog && snapshot\.catalog\.ok\)/);
  assert.match(panelSrc, /emit\(\{ catalogLoading: false, catalogError: normalized\.error \|\| '读取模型目录失败' \}\)/);
  // 底部版本行文案与报告一致（指纹库 vX · 探针套件 vY）
  const cat = fp.normalizeCatalog(CATALOG);
  assert.equal(fp.libraryVersionOf(cat, null), '2027.01-test');
  assert.equal(fp.probesVersionOf(cat, null), 'probes-2027.01-test');
  assert.equal(fp.libraryVersionOf(null, { libraryVersion: 'run-lv' }), 'run-lv');
  assert.equal(fp.probesVersionOf(null, { probesVersion: 'run-pv' }), 'run-pv');
  assert.equal(fp.libraryVersionOf(null, null), '');
  assert.equal(fp.probesVersionOf(null, null), '');
});

check('文案：四态标签、不一致/无法判定/失败主文案、免责声明、复制/导出反馈', () => {
  for (const s of ['模型指纹测试', '一致', '不一致', '无法判定', '测试失败', '证据不足，无法判断。可能是模型自称不稳定、被截断或响应异常，建议复测。', '请求失败（', '），未得出结论', '指纹测试基于模型自述与行为特征', '结论仅供参考，不构成对任何服务商的指控；请结合复测与原始证据判断。', '已复制报告（Markdown）', '导出 JSON', '复制报告', '重试失败项', '再测一次', '只看不一致', '已选前 ', '开始测试（', '取消']) {
    assert.ok(logicSrc.includes(s) || panelSrc.includes(s), '源码缺少文案: ' + s);
  }
  assert.match(panelSrc, /h\('p', \{ key: 'disc', className: 'cuckoo-fp-disclaimer' \}, DISCLAIMER\)/);
  assert.match(logicSrc, /export const DISCLAIMER = '指纹测试基于模型自述与行为特征/);
  assert.match(panelSrc, /navigator\.clipboard/);
  assert.match(panelSrc, /downloadJson\(filename, json\)/);
  assert.match(panelSrc, /new Blob\(\[text\], \{ type: 'application\/json' \}\)/);
});

check('可访问性：进度条 aria、状态不只靠颜色（图标 + 文字）、按钮均 type=button、搜索框 label', () => {
  assert.match(panelSrc, /role: 'progressbar'/);
  assert.match(panelSrc, /'aria-valuetext': '已完成 '/);
  assert.match(panelSrc, /'aria-pressed': onlyMismatch/);
  assert.match(panelSrc, /'aria-expanded': evOpen/);
  assert.match(panelSrc, /'aria-label': '搜索模型'/);
  assert.match(panelSrc, /'aria-live': 'polite'/);
  assert.match(panelSrc, /'aria-label': '关闭模型指纹测试面板'/);
  assert.match(panelSrc, /function StateIcon/);
  assert.match(panelSrc, /h\(StateIcon, \{ key: 'i', state: st\.state \}\)/);
  // 面板里所有 button 都显式写 type: 'button'（避免宿主表单里误提交）
  const btnCount = (panelSrc.match(/h\('button', \{/g) || []).length;
  const typeBtnCount = (panelSrc.match(/h\('button', \{[\s\S]{0,160}?type: 'button'/g) || []).length;
  assert.ok(btnCount >= 12, '应有足够多的按钮');
  assert.equal(typeBtnCount, btnCount, '每个按钮都应带 type: button');
});

check('通用性：不写死具体插件名 / provider id / 模型 id / 真实模型家族', () => {
  const sources = [buttonSrc, panelSrc, logicSrc];
  for (const src of sources) {
    assert.doesNotMatch(src, /deepseek|openai|anthropic|claude|gpt-|gemini|qwen|glm|kimi|minimax|doubao|llama|mistral|sensenova|magpie-community|workbuddy/i);
    assert.doesNotMatch(src, /capy-|cuko-|cuckoo-magpie-/);
  }
  // source 只认四类约定值，未知按外部处理
  assert.deepEqual(fp.PLUGIN_SOURCES, ['capy', 'cuko', 'magpie']);
  assert.equal(fp.sourceLabel('mystery'), '外部');
  assert.equal(fp.sourceLabel('capy'), 'capy');
});

// ---------- 7. 样式约束 ----------
check('cuckoo.css：.cuckoo-fp-* 样式段在会话面板段之前、无 .cuckoo-root、无裸 hex、只用 --dsw-* 变量', () => {
  const start = css.indexOf('/* 对话输入栏「模型指纹测试」入口按钮与结果面板');
  assert.ok(start > 0, '应找到指纹样式段');
  const sessionAt = css.indexOf('/* 会话面板「环境」区块里的 Magpie 账号列表');
  const creditsAt = css.indexOf('/* 见 270102-50n7a5');
  assert.ok(creditsAt > start, '指纹样式段应在 credits-total 段之前（credits 测试只取到会话面板段之前）');
  assert.ok(sessionAt > start, '指纹样式段应在会话面板段之前（session-accounts 测试扫描会话面板段到文件末尾）');
  const block = css.slice(start, creditsAt);
  assert.ok(block.length > 4000, '样式段应包含完整规则');
  const rules = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(rules, /\.cuckoo-root/);
  assert.doesNotMatch(rules, /#[0-9a-fA-F]{3,8}\b/, '不写死 hex');
  const withoutVars = rules.replace(/var\(--dsw-[a-z0-9-]+(?:,\s*[^)]+)?\)/g, '');
  assert.doesNotMatch(withoutVars, /#[0-9a-fA-F]{3,8}\b/, '变量之外不写裸 hex');
  assert.match(rules, /--dsw-alias-label-primary/);
  assert.match(rules, /--dsw-alias-label-secondary/);
  assert.match(rules, /--dsw-alias-state-business-primary/);
  assert.match(rules, /--dsw-alias-state-success-primary/);
  assert.match(rules, /--dsw-alias-state-warn-label/);
  assert.match(rules, /--dsw-alias-state-error-primary/);
  assert.match(rules, /color-mix\(in srgb/);
  assert.match(rules, /--dsw-alias-bg-mask-1/);
  assert.match(rules, /--dsw-elevation-prominent/);
  // 选择器都挂 .cuckoo-fp- 前缀（入口按钮是 .cuckoo-fp-trigger）
  const selectors = [];
  const re = /(^|\})\s*([^{}@]+)\{/g;
  let m;
  while ((m = re.exec(rules))) {
    for (const part of m[2].split(',')) {
      const sel = part.trim();
      if (sel) selectors.push(sel);
    }
  }
  assert.ok(selectors.length > 60, '应解析出多条选择器，实际 ' + selectors.length);
  for (const sel of selectors) assert.match(sel, /\.cuckoo-fp-/, '选择器缺少 .cuckoo-fp- 前缀: ' + sel);
  // 入口按钮使用宿主 hover 变量与焦点环
  assert.match(rules, /\.cuckoo-fp-trigger:hover/);
  assert.match(rules, /\.cuckoo-fp-trigger:focus-visible/);
  // 窄屏与减少动效适配
  assert.match(rules, /@media \(max-width: 520px\)/);
  assert.match(rules, /@media \(prefers-reduced-motion: reduce\)/);
});

// ---------- 8. 入口注册与构建产物 ----------
check('entry.tsx：在 composer.dock 之后注册 conversation.input.right（registerSlot、id、order 40、组件）', () => {
  const dockAt = entry.indexOf("'conversation.composer.dock'");
  const inputAt = entry.indexOf("'conversation.input.right'");
  assert.ok(dockAt > 0 && inputAt > dockAt, 'conversation.input.right 注册应在 composer.dock 之后');
  const reg = entry.slice(inputAt - 120, inputAt + 420);
  assert.match(reg, /registerSlot\(ctx, 'conversation\.input\.right', \(\) => ctx\.slots\.register\(\{/);
  assert.match(reg, /name: 'conversation\.input\.right'/);
  assert.match(reg, /id: 'cuckoo-model-fingerprint'/);
  assert.match(reg, /order: 40/);
  assert.match(reg, /ModelFingerprintButton\)\);/);
  assert.match(entry, /import ModelFingerprintButton from '\.\/ModelFingerprintButton'/);
  assert.match(entry, /import \{ registerSlot as registerHostSlot \} from '\.\/slotCompat'/);
  assert.match(entry, /registerHostSlot\(ctx, key, factory,/);
  // 所有注册都走 registerSlot 容错包装
  assert.equal((entry.match(/ctx\.slots\.inject\(/g) || []).length, 0);
  for (const key of ['main', 'sidebar.panellist', 'sidebar.panellist.trailing', 'conversation.composer.dock', 'conversation.session.panel.environment.row', 'conversation.input.right']) {
    assert.ok(entry.includes("registerSlot(ctx, '" + key + "'"), '缺少受保护的注册: ' + key);
  }
});

check('client/client.js 产物含组件、slot 注册、接口路径与中文文案（含 \\uXXXX 转义形式）', () => {
  const esc = (s) => [...s].map((ch) => (ch.codePointAt(0) < 128 ? ch : '\\u' + ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0'))).join('');
  const hasText = (s) => bundle.includes(s) || bundle.includes(esc(s));
  for (const s of ['cuckoo-model-fingerprint', 'conversation.input.right', 'ModelFingerprintButton', 'ModelFingerprintPanel', 'cuckoo-fp-dialog', 'cuckoo-fp-trigger', 'cuckoo-fp-overlay', '/cuckoo/fingerprint/catalog', '/cuckoo/fingerprint/run', '/cuckoo/fingerprint/cancel', '/cuckoo/fingerprint/retry']) {
    assert.ok(bundle.includes(s), '产物缺少: ' + s);
  }
  // 产物包含探针套件/指纹库版本字段与展示文案
  for (const s of ['probesVersion', 'libraryVersion']) assert.ok(bundle.includes(s), '产物缺少字段: ' + s);
  for (const s of ['探针套件 v', '指纹库 v', '刷新模型目录失败：']) assert.ok(hasText(s), '产物缺少版本/错误文案: ' + s);
  for (const s of ['模型指纹测试', '模型指纹测试：看看你配置的模型到底是什么（会消耗少量额度）', '一致', '不一致', '无法判定', '测试失败', '证据不足，无法判断。可能是模型自称不稳定、被截断或响应异常，建议复测。', '请求失败（', '未得出结论', '仅供参考', '不构成对任何服务商的指控', '复制报告', '导出 JSON', '重试失败项', '只看不一致', '开始测试（', '已选前 ', '个，可手动调整']) {
    assert.ok(hasText(s), '产物缺少文案: ' + s);
  }
  // N-6：探针套件/指纹库版本号只在后端（lib/fingerprint/*.js）定义，由 catalog/run 响应下发；
  // 前端源码与 client.js 产物都不内联版本字面量，因此产物里搜不到 2027.01.03/2027.01.04 属于预期。
  for (const literal of ['2027.01.03', '2027.01.04']) {
    assert.equal(logicSrc.includes(literal), false, '前端源码不应内联版本字面量: ' + literal);
    assert.equal(panelSrc.includes(literal), false, '面板源码不应内联版本字面量: ' + literal);
    assert.equal(bundle.includes(literal), false, '产物不应内联版本字面量（版本由后端 catalog/run 返回）: ' + literal);
  }
  assert.ok(bundle.includes('probesVersionOf') && bundle.includes('libraryVersionOf'), '产物应保留版本读取逻辑（从 catalog/run 读取）');
  assert.match(bundle, /id: "cuckoo-model-fingerprint",\s*order: 40/);
  assert.match(bundle, /name: "conversation\.input\.right"/);
  assert.match(bundle, /window\.__ModuleLoader__\.load\(\{ id: 'dsh-cuckoo'/);
  assert.match(bundle, /return module\.exports; \} \}\);\s*$/);
  assert.doesNotMatch(bundle, /@astryxdesign\/core\/(Dialog|Button|Badge|Section)/);
  assert.doesNotThrow(() => new Function(bundle), '产物语法可解析');
});

check('未改动 MagpieAccountBadge.tsx / MagpieSessionAccounts.tsx / 版本号', () => {
  const badge = read('src/client/MagpieAccountBadge.tsx');
  assert.match(badge, /export default function MagpieAccountBadge/);
  assert.doesNotMatch(badge, /cuckoo-fp-|model-fingerprint|ModelFingerprint/);
  const accounts = read('src/client/MagpieSessionAccounts.tsx');
  assert.doesNotMatch(accounts, /cuckoo-fp-|model-fingerprint|ModelFingerprint/);
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.version, '0.0.24');
});

console.log('\n' + passed + ' checks passed');
