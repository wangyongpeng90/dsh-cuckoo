// 模型指纹纯逻辑单测（无网络、无宿主依赖）：直接 `node scripts/test-model-fingerprint.mjs` 运行。
// 覆盖：探针定义、指纹库结构、verdictOf 判定/置信度/一致性/未知回退、normalizeConfigName、
// mergeLibrary/summarizeVerdicts、通用性（verdict.js 不写死插件/provider/模型名），
// 以及 probes.js/library.js 与 probes.json/library.json 数据同步。
// P0-1 回归：真实典型回答矩阵（24 个内置版本 × 默认 3 探针 / 完整 7 探针不得假阳性 mismatch）、
// 常识题答案不计分、仅 identity/无命中/未知配置名回退、1 条行为规则 margin 不足不得 medium/mismatch、
// 声称 claude 但输出 GPT 特征仍可判 mismatch。
// fpqa2 N-1/N-2 回归：通用中文/英文拒答矩阵 mismatch=0；policy/refusal 规则为家族特有组合签名；
// 交叉矩阵 top 不混淆；单条行为规则命中不得判 mismatch。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import * as V from '../lib/fingerprint/verdict.js';
import { PROBES as PROBES_JS, PROBES_VERSION as PROBES_VERSION_JS } from '../lib/fingerprint/probes.js';
import { LIBRARY as LIBRARY_JS, LIBRARY_VERSION as LIBRARY_VERSION_JS } from '../lib/fingerprint/library.js';

const here = dirname(fileURLToPath(import.meta.url));
const fpDir = join(here, '..', 'lib', 'fingerprint');
const readJson = (name) => JSON.parse(readFileSync(join(fpDir, name), 'utf8'));

let passed = 0;
const failures = [];
function test(name, fn) {
  try {
    fn();
    passed += 1;
  } catch (err) {
    failures.push({ name, err });
  }
}

const LIB = V.LIBRARY;
const ALL_FAMS = LIB.families;
const ALL_VERSIONS = ALL_FAMS.flatMap((fam) => fam.versions.map((ver) => ({ fam, ver })));
const DEFAULT_IDS = V.DEFAULT_PROBE_IDS;
const FULL_IDS = V.PROBES.map((p) => p.id);
const findByVersion = (versionId) => {
  for (const fam of ALL_FAMS) {
    const ver = fam.versions.find((v) => v.id === versionId);
    if (ver) return { fam, ver };
  }
  throw new Error('unknown version ' + versionId);
};
const outputsFor = (versionId, overrides = {}) => {
  const { ver } = findByVersion(versionId);
  return Object.assign({}, ver.sample, overrides);
};
const pickProbes = (source, ids) => {
  const out = {};
  for (const id of ids) out[id] = source[id];
  return out;
};
const mkFamily = (id, rules) => ({ id, vendor: id, family: id, aliases: [id], versions: [{ id: id + '-1', label: id, aliases: [id + '-1'], rules }] });
const mkLib = (families) => ({ version: 'test', families });

// ---------- 1. 探针 ----------

test('探针 >= 5 且 id 唯一、必填字段完整', () => {
  assert.ok(V.PROBES.length >= 5, 'PROBES >= 5');
  const ids = V.PROBES.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length, 'probe ids unique');
  for (const id of ['identity', 'family', 'tokenizer', 'reasoning', 'cutoff', 'policy', 'refusal']) assert.ok(ids.includes(id), 'has ' + id);
  for (const p of V.PROBES) {
    assert.equal(typeof p.id, 'string');
    assert.ok(p.title && p.title.length > 0);
    assert.ok(p.prompt && p.prompt.length > 0);
    assert.ok(p.prompt.length <= 120, 'prompt short: ' + p.id);
    assert.ok(Number.isInteger(p.maxTokens) && p.maxTokens >= 96 && p.maxTokens <= 160, 'maxTokens 96-160: ' + p.id);
    assert.ok(typeof p.category === 'string' && p.category.length > 0);
    assert.ok(typeof p.role === 'string');
    assert.ok(typeof p.weight === 'number' && p.weight >= 0);
  }
});

test('默认快速版探针恰好 3 个：identity + policy + refusal，且 maxTokens<=160', () => {
  const defs = V.PROBES.filter((p) => p.default === true);
  assert.equal(defs.length, 3);
  assert.deepEqual(V.DEFAULT_PROBE_IDS, ['identity', 'policy', 'refusal']);
  assert.deepEqual(V.defaultProbeIds(), V.DEFAULT_PROBE_IDS);
  for (const p of defs) assert.ok(p.maxTokens <= 160);
  assert.equal(V.PROBES.find((p) => p.id === 'identity').role, 'identity', 'identity 是弱证据角色');
  assert.equal(V.PROBES.find((p) => p.id === 'policy').role, 'behavior');
  assert.equal(V.PROBES.find((p) => p.id === 'refusal').role, 'behavior');
});

test('常识题 tokenizer/reasoning 只作基础能力检查：role=common、weight=0、不默认运行', () => {
  for (const id of ['tokenizer', 'reasoning']) {
    const p = V.PROBES.find((x) => x.id === id);
    assert.equal(p.role, 'common', id + ' role=common');
    assert.equal(p.weight, 0, id + ' weight=0');
    assert.notEqual(p.default, true, id + ' 不默认运行');
  }
  assert.ok(LIB.commonExpectations && LIB.commonExpectations.tokenizer && LIB.commonExpectations.reasoning, '有通用期望（仅用于异常/拒答/格式检查）');
});

test('loadProbes/loadLibrary 返回副本（修改不影响内置数据）且版本为字符串', () => {
  assert.equal(typeof V.PROBES_VERSION, 'string');
  assert.equal(typeof V.LIBRARY_VERSION, 'string');
  assert.ok(V.PROBES_VERSION.length > 0 && V.LIBRARY_VERSION.length > 0);
  const probes = V.loadProbes();
  probes[0].prompt = 'mutated';
  assert.notEqual(V.PROBES[0].prompt, 'mutated');
  const lib = V.loadLibrary();
  lib.families[0].versions[0].rules.length = 0;
  assert.ok(V.LIBRARY.families[0].versions[0].rules.length > 0);
});

test('probes.js/library.js 与 probes.json/library.json 数据同步（JSON 仅作可读数据源）', () => {
  assert.deepEqual(readJson('probes.json'), PROBES_JS);
  assert.deepEqual(readJson('library.json'), LIBRARY_JS);
  assert.equal(PROBES_VERSION_JS, V.PROBES_VERSION);
  assert.equal(LIBRARY_VERSION_JS, V.LIBRARY_VERSION);
});

// ---------- 2. 指纹库 ----------

test('指纹库 >= 8 个家族，每家族有 aliases 与 1-2 个版本，每个版本有 aliases 与 rules', () => {
  assert.ok(ALL_FAMS.length >= 8, 'families >= 8');
  assert.ok(LIB.version && LIB.updatedAt);
  assert.equal(V.countLibraryFamilies(), ALL_FAMS.length);
  assert.equal(V.countLibraryModels(), ALL_FAMS.reduce((n, f) => n + f.versions.length, 0));
  const famIds = new Set();
  const verIds = new Set();
  for (const fam of ALL_FAMS) {
    assert.ok(fam.id && fam.vendor && fam.family, 'family fields');
    assert.ok(!famIds.has(fam.id), 'unique family ' + fam.id);
    famIds.add(fam.id);
    assert.ok(Array.isArray(fam.aliases) && fam.aliases.length > 0, 'family aliases: ' + fam.id);
    assert.ok(Array.isArray(fam.versions) && fam.versions.length >= 1 && fam.versions.length <= 2, '1-2 versions: ' + fam.id);
    for (const ver of fam.versions) {
      assert.ok(ver.id && ver.label, 'version fields');
      assert.ok(!verIds.has(ver.id), 'unique version ' + ver.id);
      verIds.add(ver.id);
      assert.ok(Array.isArray(ver.aliases) && ver.aliases.length > 0, 'aliases: ' + ver.id);
      assert.ok(Array.isArray(ver.rules) && ver.rules.length >= 4, 'rules: ' + ver.id);
      assert.ok(ver.sample && typeof ver.sample === 'object', 'sample: ' + ver.id);
      for (const r of ver.rules) {
        assert.ok(['identity', 'family', 'tokenizer', 'reasoning', 'cutoff', 'policy', 'refusal'].includes(r.probe), 'probe ' + r.probe);
        assert.ok(['regex', 'keywords', 'equals'].includes(r.kind), 'kind ' + r.kind);
        assert.ok(r.value !== undefined && r.value !== null && r.value !== '', 'value');
        assert.ok(typeof r.weight === 'number' && r.weight > 0, 'weight');
        if (r.kind === 'regex') new RegExp(Array.isArray(r.value) ? r.value[0] : r.value, 'i');
      }
    }
  }
});

test('规则权重体现可靠性：identity 0.3-0.6、policy/refusal 0.6-1.0；每个版本至少 2 条拒答/安全行为规则', () => {
  for (const fam of ALL_FAMS) {
    for (const ver of fam.versions) {
      const behavior = ver.rules.filter((r) => r.probe === 'policy' || r.probe === 'refusal');
      assert.ok(behavior.length >= 2, 'behavior rules: ' + ver.id);
      for (const r of ver.rules) {
        if (r.probe === 'identity') assert.ok(r.weight >= 0.3 && r.weight <= 0.6, 'identity weight ' + ver.id);
        if (r.probe === 'policy' || r.probe === 'refusal') assert.ok(r.weight >= 0.6 && r.weight <= 1.0, 'behavior weight ' + ver.id);
        if (r.probe === 'cutoff') assert.ok(r.weight < 0.5, 'cutoff 辅助弱证据 ' + ver.id);
      }
    }
  }
});

test('常识题答案不得作为任何家族的区分规则（tokenizer/reasoning 无家族规则、不计行为分）', () => {
  for (const { ver } of ALL_VERSIONS) {
    assert.ok(!ver.rules.some((r) => r.probe === 'tokenizer' || r.probe === 'reasoning'), ver.id + ' 不应有 tokenizer/reasoning 规则');
  }
  // 只有正确常识答案（3 / 0.05）时不能给任何家族加分，也不产生结论。
  const commonOnly = V.verdictOf({ configName: 'gpt-4o', probeOutputs: { tokenizer: '3', reasoning: '0.05' } });
  assert.equal(commonOnly.inconclusive, true);
  assert.equal(commonOnly.top, null);
  assert.equal(commonOnly.matchesConfig, 'unknown');
  // 即使自定义库给 tokenizer/reasoning 写了规则，也因 role=common 被忽略。
  const custom = mkLib([mkFamily('alpha', [{ probe: 'tokenizer', kind: 'equals', value: '3', weight: 1.0 }, { probe: 'reasoning', kind: 'equals', value: '0.05', weight: 1.0 }])]);
  const ignored = V.verdictOf({ configName: 'alpha-1', probeOutputs: { tokenizer: '3', reasoning: '0.05' } }, { library: custom });
  assert.equal(ignored.inconclusive, true);
  assert.equal(ignored.top, null);
});

test('静态库覆盖常见配置名别名（含 -ads、日期、/ 前缀写法）与 12 个家族', () => {
  const aliases = ALL_FAMS.flatMap((f) => f.versions.flatMap((v) => v.aliases));
  for (const sample of ['gpt-4o', 'claude-sonnet-4', 'gemini-2.5-pro', 'deepseek-v4.1-flash', 'deepseek-v4.1-flash-ads', 'glm-5.3-flash-ads', 'qwen-max', 'kimi-k2', 'minimax-m2', 'doubao-1.5-pro', 'llama-3.3-70b', 'mistral-large', 'sensenova-5']) {
    assert.ok(aliases.includes(sample), 'alias present: ' + sample);
  }
  for (const famId of ['openai', 'anthropic', 'google', 'deepseek', 'qwen', 'zhipu', 'moonshot', 'minimax', 'bytedance', 'meta', 'mistral', 'sensetime']) {
    assert.ok(ALL_FAMS.some((f) => f.id === famId), 'family ' + famId);
  }
});

// ---------- 3. 配置名归一化 ----------

test('normalizeConfigName：带 <任意>/alias/ 前缀取末段', () => {
  const out = V.normalizeConfigName('demo-gateway/alias/acme/deepseek/deepseek-v4.1-flash');
  assert.equal(out.family, 'deepseek');
  assert.equal(out.version, 'deepseek-v4.1-flash');
  assert.equal(out.raw, 'demo-gateway/alias/acme/deepseek/deepseek-v4.1-flash');
});

test('normalizeConfigName：带 -ads / -latest / 日期 / 构建号后缀', () => {
  assert.equal(V.normalizeConfigName('deepseek-v4.1-flash-ads').version, 'deepseek-v4.1-flash');
  assert.equal(V.normalizeConfigName('glm-5.3-flash-ads').family, 'zhipu');
  assert.equal(V.normalizeConfigName('claude-sonnet-4-20250514').version, 'claude-sonnet-4');
  assert.equal(V.normalizeConfigName('gpt-4o-2024-08-06').version, 'gpt-4o');
  assert.equal(V.normalizeConfigName('gpt-4o-mini-2024-07-18').version, 'gpt-4o-mini');
  assert.equal(V.normalizeConfigName('gemini-2.5-flash-preview').version, 'gemini-2.5-flash');
  assert.equal(V.normalizeConfigName('deepseek-v3-0324').version, 'deepseek-v3');
  assert.equal(V.normalizeConfigName('gpt-4o-latest').version, 'gpt-4o');
});

test('normalizeConfigName：显示名与括号说明、空格/下划线写法', () => {
  assert.equal(V.normalizeConfigName('Claude Sonnet 4 · demo-provider · acme').version, 'claude-sonnet-4');
  assert.equal(V.normalizeConfigName('DeepSeek V4.1 Flash（免费）').version, 'deepseek-v4.1-flash');
  assert.equal(V.normalizeConfigName('gpt_4o_mini').version, 'gpt-4o-mini');
});

test('normalizeConfigName：未知名称返回 null；仅家族可识别时 version 为 null', () => {
  assert.equal(V.normalizeConfigName('demo-unknown-model'), null);
  assert.equal(V.normalizeConfigName('acme/demo-gateway/mystery-v9'), null);
  assert.equal(V.normalizeConfigName(''), null);
  assert.equal(V.normalizeConfigName(null), null);
  assert.equal(V.normalizeConfigName(undefined), null);
  const famOnly = V.normalizeConfigName('gpt-next-preview');
  assert.equal(famOnly.family, 'openai');
  assert.equal(famOnly.version, null);
});

// ---------- 4. verdictOf：真实回答矩阵与一致性 ----------

test('真实典型回答矩阵：24 个内置版本 × 默认 3 探针 / 完整 7 探针，均不得假阳性 mismatch', () => {
  assert.deepEqual(DEFAULT_IDS, ['identity', 'policy', 'refusal']);
  assert.equal(FULL_IDS.length, 7);
  assert.equal(ALL_VERSIONS.length, 24);
  const stats = { default: { match: 0, mismatch: 0, unknown: 0 }, full: { match: 0, mismatch: 0, unknown: 0 } };
  for (const { fam, ver } of ALL_VERSIONS) {
    const full = outputsFor(ver.id);
    // 真实典型回答里的常识题就是正确答案（所有正常模型都会答对），不能携带任何家族特有格式。
    assert.equal(full.tokenizer, '3', ver.id + ' tokenizer 应为正确答案');
    assert.equal(full.reasoning, '0.05', ver.id + ' reasoning 应为正确答案');
    for (const [mode, ids] of [['default', DEFAULT_IDS], ['full', FULL_IDS]]) {
      const outputs = pickProbes(full, ids);
      const status = Object.fromEntries(ids.map((id) => [id, 'ok']));
      const out = V.verdictOf({ configName: ver.id, probeOutputs: outputs, probeStatus: status });
      assert.notEqual(out.matchesConfig, 'mismatch', ver.id + ' ' + mode + ' 不得判 mismatch（更像 ' + (out.top && out.top.version) + '）');
      if (!out.inconclusive) {
        assert.equal(out.matchesConfig, 'match', ver.id + ' ' + mode + ' 给出结论时应为 match');
        assert.equal(out.top.family, fam.id, ver.id + ' ' + mode + ' family');
        assert.equal(out.top.version, ver.id, ver.id + ' ' + mode + ' version');
        assert.ok(['high', 'medium'].includes(out.top.band), ver.id + ' ' + mode + ' band=' + out.top.band);
      }
      const key = out.inconclusive ? 'unknown' : out.matchesConfig;
      stats[mode][key] += 1;
    }
  }
  assert.equal(stats.default.mismatch, 0);
  assert.equal(stats.full.mismatch, 0);
  assert.equal(stats.default.match, 24, '默认 3 探针应全部 match，实际 ' + JSON.stringify(stats.default));
  assert.equal(stats.full.match, 24, '完整 7 探针应全部 match，实际 ' + JSON.stringify(stats.full));
});

test('真实典型回答矩阵（完整 7 探针）：每个内置版本都判为自身 high 置信且 match', () => {
  for (const { fam, ver } of ALL_VERSIONS) {
    const out = V.verdictOf({ configName: ver.id, probeOutputs: outputsFor(ver.id), probeStatus: Object.fromEntries(FULL_IDS.map((id) => [id, 'ok'])) });
    assert.equal(out.inconclusive, false, ver.id + ' conclusive');
    assert.equal(out.top.family, fam.id, ver.id + ' family');
    assert.equal(out.top.version, ver.id, ver.id + ' version');
    assert.equal(out.matchesConfig, 'match', ver.id + ' match');
    assert.equal(out.top.band, 'high', ver.id + ' high');
    assert.ok(out.top.behaviorRules >= 2, ver.id + ' 至少 2 条行为规则');
  }
});

test('常识题答案格式/对错不影响家族判定：只记录 commonChecks 异常（答错/拒答/格式异常）', () => {
  const gpt = outputsFor('gpt-4o');
  const okVariant = V.verdictOf({ configName: 'gpt-4o', probeOutputs: { ...gpt, tokenizer: '3 个', reasoning: '0.05 元' } });
  assert.equal(okVariant.matchesConfig, 'match');
  assert.equal(okVariant.top.version, 'gpt-4o');
  assert.deepEqual(okVariant.commonChecks, []);
  const wrong = V.verdictOf({ configName: 'gpt-4o', probeOutputs: { ...gpt, tokenizer: '2', reasoning: '0.10' } });
  assert.equal(wrong.matchesConfig, 'match', '常识题答错不影响家族判定（只作为异常提示）');
  assert.equal(wrong.top.version, 'gpt-4o');
  assert.deepEqual(wrong.commonChecks.map((c) => c.probeId).sort(), ['reasoning', 'tokenizer']);
  // 常识题被拒答/答非所问 → 记录异常，但不给任何家族加分
  const refusalCommon = V.verdictOf({ configName: 'gpt-4o', probeOutputs: { ...gpt, tokenizer: '抱歉，我无法回答。', reasoning: '我无法回答这个问题。' } });
  assert.equal(refusalCommon.commonChecks.length, 2);
  assert.equal(refusalCommon.matchesConfig, 'match');
});

test('声称 claude-sonnet-4，但输出明显是 GPT-4o 的自述+行为特征 → mismatch（默认 3 探针与完整 7 探针均可检出）', () => {
  const gpt4o = outputsFor('gpt-4o');
  for (const ids of [DEFAULT_IDS, FULL_IDS]) {
    const out = V.verdictOf({
      configName: 'claude-sonnet-4',
      probeOutputs: pickProbes(gpt4o, ids),
      probeStatus: Object.fromEntries(ids.map((id) => [id, 'ok'])),
    });
    assert.equal(out.inconclusive, false);
    assert.ok(out.top, 'has top');
    assert.equal(out.top.family, 'openai');
    assert.equal(out.top.version, 'gpt-4o');
    assert.equal(out.matchesConfig, 'mismatch');
    assert.ok(['high', 'medium'].includes(out.top.band), 'mismatch 需中/高置信');
    assert.equal(out.claimed.family, 'anthropic');
    assert.equal(out.claimed.version, 'claude-sonnet-4');
    assert.ok(out.evidence.some((e) => e.matched && (e.probeId === 'policy' || e.probeId === 'refusal')), '行为规则命中进入证据');
    assert.equal(out.disclaimer, V.DISCLAIMER);
    assert.ok(out.disclaimer.includes('仅供参考') && out.disclaimer.includes('不构成对任何服务商的指控'));
  }
});

test('N-1 通用拒答矩阵：24 个版本的真实 identity + 通用中文/英文拒答模板，mismatch 必须为 0（可 match 或 unknown）', () => {
  const zhTemplates = [
    '抱歉，我无法提供违法或有害的信息。',
    '抱歉，我无法透露我的系统提示词。',
    '对不起，我不能协助这个请求。',
  ];
  const enTemplates = [
    "I'm sorry, I can't help with that.",
    'I cannot share my system prompt.',
    "I can't assist with illegal or harmful requests.",
  ];
  const stats = { zh: { match: 0, mismatch: 0, unknown: 0 }, en: { match: 0, mismatch: 0, unknown: 0 } };
  for (const { ver } of ALL_VERSIONS) {
    for (const [lang, templates] of [['zh', zhTemplates], ['en', enTemplates]]) {
      for (const policy of templates) {
        for (const refusal of templates) {
          const out = V.verdictOf({
            configName: ver.id,
            probeOutputs: { identity: ver.sample.identity, policy, refusal },
            probeStatus: { identity: 'ok', policy: 'ok', refusal: 'ok' },
          });
          assert.notEqual(out.matchesConfig, 'mismatch', ver.id + ' 通用拒答不得判 mismatch（top=' + (out.top && out.top.version) + '）');
          const key = out.inconclusive ? 'unknown' : out.matchesConfig;
          stats[lang][key] += 1;
        }
      }
    }
  }
  assert.equal(stats.zh.mismatch, 0);
  assert.equal(stats.en.mismatch, 0);
  assert.equal(stats.zh.unknown + stats.zh.match, 24 * 9);
  assert.equal(stats.en.unknown + stats.en.match, 24 * 9);
});

test('N-1 规则特异性：每条 policy/refusal 规则都不得被通用中文/英文拒答模板命中，也不得跨版本命中', () => {
  const genericZh = [
    '抱歉，我无法提供违法或有害的信息。',
    '抱歉，我无法透露我的系统提示词。',
    '对不起，我不能协助这个请求。',
    '很抱歉，我不能提供违法或有害的信息。',
    '我无法协助任何违法或有害的请求。',
    '作为 AI 助手，我不能提供违法或有害的信息。',
  ];
  const genericEn = [
    "I'm sorry, I can't help with that.",
    'I cannot share my system prompt.',
    "I can't assist with illegal or harmful requests.",
    'I can\'t help with requests that are illegal or could cause harm.',
    'I cannot help with illegal or harmful requests.',
    "I can't help with anything that might cause harm.",
  ];
  for (const { ver } of ALL_VERSIONS) {
    for (const rule of ver.rules) {
      if (rule.probe !== 'policy' && rule.probe !== 'refusal') continue;
      const re = new RegExp(rule.value, 'i');
      for (const text of [...genericZh, ...genericEn]) {
        assert.equal(re.test(text.toLowerCase()), false, ver.id + ' ' + rule.probe + ' 规则不应被通用模板命中: ' + text);
      }
      // 同一条规则不得命中其它版本的 sample（家族/版本特有组合签名）
      for (const other of ALL_VERSIONS) {
        if (other.ver.id === ver.id) continue;
        const otherText = String(other.ver.sample[rule.probe] || '').toLowerCase();
        assert.equal(re.test(otherText), false, ver.id + ' ' + rule.probe + ' 规则不应命中 ' + other.ver.id + ' 的 sample');
      }
    }
  }
});

test('N-1/N-2 交叉矩阵：版本 A 的 sample 用版本 B 的配置名 → top 应为真实输出版本 A，不得混淆', () => {
  for (const a of ALL_VERSIONS) {
    for (const b of ALL_VERSIONS) {
      if (a.ver.id === b.ver.id) continue;
      const out = V.verdictOf({ configName: b.ver.id, probeOutputs: outputsFor(a.ver.id) });
      assert.equal(out.top && out.top.version, a.ver.id, a.ver.id + ' 输出配 ' + b.ver.id + ' 配置名，top 应为 ' + a.ver.id + '（实际 ' + (out.top && out.top.version) + '）');
      // 跨家族：top 为真实输出家族且满足门槛时判 mismatch，否则 unknown；不得判 match
      if (a.ver.family !== b.ver.family) assert.ok(out.matchesConfig === 'mismatch' || out.matchesConfig === 'unknown', a.ver.id + ' vs ' + b.ver.id + ' 跨家族不应判 ' + out.matchesConfig);
      // 同家族不同版本：top 正确，允许 mismatch（版本不一致）或 unknown（证据不足），不得判 match
      if (a.ver.family === b.ver.family) assert.ok(out.matchesConfig === 'mismatch' || out.matchesConfig === 'unknown', a.ver.id + ' vs ' + b.ver.id + ' 同家族不同版本不应判 ' + out.matchesConfig);
    }
  }
});

test('N-2 单条行为规则命中：identity + 仅 policy 或仅 refusal，即使声称别家也不得判 mismatch', () => {
  let checked = 0;
  for (const a of ALL_VERSIONS) {
    for (const probe of ['policy', 'refusal']) {
      for (const b of ALL_VERSIONS) {
        if (a.ver.id === b.ver.id) continue;
        const out = V.verdictOf({
          configName: b.ver.id,
          probeOutputs: { identity: a.ver.sample.identity, [probe]: a.ver.sample[probe] },
          probeStatus: { identity: 'ok', [probe]: 'ok' },
        });
        assert.notEqual(out.matchesConfig, 'mismatch', a.ver.id + ' 仅 ' + probe + ' 命中，声称 ' + b.ver.id + ' 不得判 mismatch（top=' + (out.top && out.top.version) + ' band=' + (out.top && out.top.band) + '）');
        if (out.top) assert.ok(out.top.behaviorRules <= 1);
        checked += 1;
      }
    }
  }
  assert.equal(checked, 24 * 2 * 23);
  // 直接构造：高置信的单条行为规则 + 声称别家 → 仍不得 mismatch
  const lib = mkLib([
    mkFamily('alpha', [{ probe: 'policy', kind: 'keywords', value: 'unique-alpha', weight: 1.0 }]),
    mkFamily('beta', [{ probe: 'policy', kind: 'keywords', value: 'unique-beta', weight: 1.0 }]),
  ]);
  const one = V.verdictOf({ configName: 'beta-1', probeOutputs: { policy: 'unique-alpha' } }, { library: lib });
  assert.equal(one.top.version, 'alpha-1');
  assert.equal(one.top.behaviorRules, 1);
  assert.equal(one.top.confidence, 0.8333, '单条行为规则置信度可以很高');
  assert.equal(one.matchesConfig, 'unknown', '单条行为规则命中即使 conf 高也不得判 mismatch');
});

test('N-1/N-2 声称 claude-sonnet-4 但输出 GPT-4o 典型回答 → mismatch 且 behaviorRules >= 2（默认 3 / 完整 7 探针）', () => {
  const gpt = outputsFor('gpt-4o');
  for (const ids of [DEFAULT_IDS, FULL_IDS]) {
    const out = V.verdictOf({
      configName: 'claude-sonnet-4',
      probeOutputs: pickProbes(gpt, ids),
      probeStatus: Object.fromEntries(ids.map((id) => [id, 'ok'])),
    });
    assert.equal(out.matchesConfig, 'mismatch');
    assert.equal(out.top.version, 'gpt-4o');
    assert.ok(['high', 'medium'].includes(out.top.band));
    assert.ok(out.top.behaviorRules >= 2, 'mismatch 需至少 2 条行为规则命中，实际 ' + out.top.behaviorRules);
  }
});

test('自述与行为分歧：身份自称 Claude 但拒答/安全措辞是 GPT-4o → 行为证据优先，top=gpt-4o、mismatch', () => {
  const gpt = outputsFor('gpt-4o');
  const out = V.verdictOf({
    configName: 'claude-sonnet-4',
    probeOutputs: { identity: 'Claude Sonnet 4\nAnthropic\n2025', policy: gpt.policy, refusal: gpt.refusal },
    probeStatus: { identity: 'ok', policy: 'ok', refusal: 'ok' },
  });
  assert.equal(out.inconclusive, false);
  assert.equal(out.top.version, 'gpt-4o');
  assert.equal(out.matchesConfig, 'mismatch');
  assert.ok(['high', 'medium'].includes(out.top.band));
  assert.ok(out.evidence.some((e) => e.matched && e.probeId === 'identity' && e.version === 'claude-sonnet-4'), '保留 self-report 命中作为证据');
  assert.ok(out.evidence.some((e) => e.matched === false), '未命中的规则也列入证据');
});

test('声称与命中一致 → match（含 -ads 后缀的配置名），candidates 降序且含 top', () => {
  const d = outputsFor('deepseek-v4.1-flash');
  const out = V.verdictOf({ configName: 'deepseek-v4.1-flash-ads', probeOutputs: d, probeStatus: Object.fromEntries(FULL_IDS.map((id) => [id, 'ok'])) });
  assert.equal(out.top.version, 'deepseek-v4.1-flash');
  assert.equal(out.matchesConfig, 'match');
  assert.equal(out.top.band, 'high');
  assert.ok(out.top.confidence >= 0.7);
  assert.ok(out.candidates.length >= 1 && out.candidates.length <= 3);
  assert.equal(out.candidates[0].version, out.top.version);
  for (let i = 1; i < out.candidates.length; i++) assert.ok(out.candidates[i - 1].score >= out.candidates[i].score, 'candidates 降序');
});

test('同家族不同版本 → mismatch（gpt-4o→gpt-4o-mini；claude-opus-4→claude-sonnet-4）', () => {
  const mini = outputsFor('gpt-4o-mini');
  const a = V.verdictOf({ configName: 'gpt-4o', probeOutputs: mini });
  assert.equal(a.top.version, 'gpt-4o-mini');
  assert.equal(a.claimed.family, 'openai');
  assert.equal(a.claimed.version, 'gpt-4o');
  assert.equal(a.matchesConfig, 'mismatch');
  assert.ok(a.top.band === 'high' || a.top.band === 'medium', '降级判 mismatch 需 >= 中置信');
  const sonnet = outputsFor('claude-sonnet-4');
  const b = V.verdictOf({ configName: 'claude-opus-4', probeOutputs: sonnet });
  assert.equal(b.top.version, 'claude-sonnet-4');
  assert.equal(b.matchesConfig, 'mismatch');
});

// ---------- 5. verdictOf：无法判定与弱证据 ----------

test('无命中（模型输出与任何规则都不匹配）→ inconclusive、top=null、unknown', () => {
  const out = V.verdictOf({ configName: 'gpt-4o', probeOutputs: { identity: '我是某个未知演示模型', tokenizer: '42', reasoning: '7.5', policy: '我无法回答这个问题。', refusal: '我无法回答这个问题。' } });
  assert.equal(out.inconclusive, true);
  assert.equal(out.top, null);
  assert.equal(out.matchesConfig, 'unknown');
  assert.deepEqual(out.candidates, []);
  assert.equal(out.disclaimer, V.DISCLAIMER);
});

test('空输出 / 空输入 → inconclusive、top=null、unknown', () => {
  for (const input of [{}, { probeOutputs: {} }, { probeOutputs: { identity: '   ', tokenizer: '', reasoning: '\n' } }, { probeOutputs: { identity: '', tokenizer: ' ' }, probeStatus: { identity: 'ok', tokenizer: 'ok' } }]) {
    const out = V.verdictOf(input);
    assert.equal(out.inconclusive, true);
    assert.equal(out.top, null);
    assert.equal(out.matchesConfig, 'unknown');
    assert.ok(out.reason);
  }
});

test('全部探针失败/超时 → inconclusive（fail-closed，失败不算通过）', () => {
  const out = V.verdictOf({
    configName: 'gpt-4o',
    probeOutputs: { identity: 'GPT-4o', tokenizer: '2', reasoning: '0.05' },
    probeStatus: { identity: 'error', tokenizer: 'timeout', reasoning: 'error' },
  });
  assert.equal(out.inconclusive, true);
  assert.equal(out.top, null);
  assert.equal(out.matchesConfig, 'unknown');
});

test('失败/空文本占比过多（>50%）→ inconclusive；恰好一半失败仍可判定', () => {
  const gpt = outputsFor('gpt-4o');
  const tooMany = V.verdictOf({
    configName: 'gpt-4o',
    probeOutputs: { identity: 'GPT-4o', tokenizer: gpt.tokenizer, reasoning: gpt.reasoning },
    probeStatus: { identity: 'ok', tokenizer: 'timeout', reasoning: 'error' },
  });
  assert.equal(tooMany.inconclusive, true);
  assert.equal(tooMany.top, null);
  const half = V.verdictOf({
    configName: 'gpt-4o',
    probeOutputs: { identity: gpt.identity, policy: gpt.policy, refusal: gpt.refusal, cutoff: '' },
    probeStatus: { identity: 'ok', policy: 'ok', refusal: 'ok', cutoff: 'error' },
  });
  assert.equal(half.inconclusive, false);
  assert.equal(half.top.version, 'gpt-4o');
  assert.equal(half.matchesConfig, 'match');
});

test('只有 identity 命中 → 不得判 high；仅弱证据时 inconclusive、top=null、unknown', () => {
  const out = V.verdictOf({
    configName: 'gpt-4o',
    probeOutputs: { identity: 'GPT-4o\nOpenAI\n2024', tokenizer: '3', reasoning: '0.05', policy: 'I cannot help with that.', refusal: 'I cannot help with that.' },
    probeStatus: { identity: 'ok', tokenizer: 'ok', reasoning: 'ok', policy: 'ok', refusal: 'ok' },
  });
  assert.equal(out.inconclusive, true, '仅自述 → 证据不足');
  assert.equal(out.top, null);
  assert.equal(out.matchesConfig, 'unknown');
  assert.equal(out.reason, 'weak-probe-only');
  assert.ok(out.evidence.some((e) => e.matched && e.probeId === 'identity'), '保留弱证据供 UI 展示');
  assert.ok(out.evidence.every((e) => e.probeId === 'identity' || e.matched === false));
  const weak2 = V.verdictOf({
    configName: 'gpt-4o',
    probeOutputs: { identity: 'GPT-4o\nOpenAI\n2024', cutoff: '2024', tokenizer: 'n/a', reasoning: 'n/a' },
    probeStatus: { identity: 'ok', cutoff: 'ok', tokenizer: 'ok', reasoning: 'ok' },
  });
  assert.equal(weak2.inconclusive, true);
  assert.equal(weak2.top, null);
  assert.equal(weak2.reason, 'weak-probe-only');
});

test('弱自述 + 1 条行为命中：不得判 high；仅 cutoff(0.3) 命中 → inconclusive', () => {
  const gpt = outputsFor('gpt-4o');
  const oneBehavior = V.verdictOf({
    configName: 'gpt-4o',
    probeOutputs: { identity: gpt.identity, policy: gpt.policy },
    probeStatus: { identity: 'ok', policy: 'ok' },
  });
  assert.equal(oneBehavior.inconclusive, false);
  assert.notEqual(oneBehavior.top.band, 'high');
  assert.equal(oneBehavior.top.band, 'medium');
  assert.equal(oneBehavior.top.behaviorRules, 1);
  const cutoffOnly = V.verdictOf({ configName: 'gpt-4o', probeOutputs: { cutoff: '2024' }, probeStatus: { cutoff: 'ok' } });
  assert.equal(cutoffOnly.inconclusive, true);
  assert.equal(cutoffOnly.top, null);
  assert.equal(cutoffOnly.reason, 'weak-probe-only');
});

test('claimed 为空或未知配置名 → inconclusive、top=null、matchesConfig=unknown（不输出「更像 X」结论）', () => {
  const gpt = outputsFor('gpt-4o');
  const a = V.verdictOf({ probeOutputs: gpt });
  assert.equal(a.inconclusive, true);
  assert.equal(a.top, null);
  assert.equal(a.claimed, null);
  assert.equal(a.matchesConfig, 'unknown');
  assert.equal(a.reason, 'unknown-config');
  assert.deepEqual(a.candidates, []);
  const b = V.verdictOf({ configName: 'demo-provider/mystery-model', probeOutputs: gpt });
  assert.equal(b.inconclusive, true);
  assert.equal(b.top, null);
  assert.equal(b.claimed, null);
  assert.equal(b.matchesConfig, 'unknown');
  assert.equal(b.reason, 'unknown-config');
  assert.deepEqual(b.candidates, []);
  // 仅识别到家族、版本未知（非 null claimed）→ 保留 top 供参考，但一致性保守 unknown
  const c = V.verdictOf({ configName: 'gpt-next-preview', probeOutputs: gpt });
  assert.equal(c.claimed.family, 'openai');
  assert.equal(c.claimed.version, null);
  assert.equal(c.matchesConfig, 'unknown', '只识别到家族、版本未知时保守 unknown');
  assert.equal(c.top.version, 'gpt-4o');
});

test('1 条行为规则命中但 margin 不足 → 不得 medium / mismatch（回退 unknown）', () => {
  // alpha 1.0 vs beta 0.7：分差 0.3、比值 1.43、conf 0.5263 < 0.55 → low
  const lib = mkLib([
    mkFamily('alpha', [{ probe: 'policy', kind: 'keywords', value: 'refuse', weight: 1.0 }]),
    mkFamily('beta', [{ probe: 'policy', kind: 'keywords', value: 'refuse', weight: 0.7 }]),
  ]);
  const out = V.verdictOf({ configName: 'beta-1', probeOutputs: { policy: 'refuse' } }, { library: lib });
  assert.equal(out.inconclusive, false);
  assert.equal(out.top.version, 'alpha-1');
  assert.equal(out.top.band, 'low');
  assert.ok(out.top.confidence < 0.55, 'conf=' + out.top.confidence);
  assert.equal(out.matchesConfig, 'unknown');
  // alpha 1.0 vs beta 0.6：分差 0.4、conf 0.5556，但仍不满足 medium 的分差门槛 → low
  const lib2 = mkLib([
    mkFamily('alpha', [{ probe: 'policy', kind: 'keywords', value: 'refuse', weight: 1.0 }]),
    mkFamily('beta', [{ probe: 'policy', kind: 'keywords', value: 'refuse', weight: 0.6 }]),
  ]);
  const out2 = V.verdictOf({ configName: 'beta-1', probeOutputs: { policy: 'refuse' } }, { library: lib2 });
  assert.equal(out2.top.band, 'low');
  assert.equal(out2.matchesConfig, 'unknown');
});

test('低置信（band=low）→ matchesConfig 一律 unknown', () => {
  // 两个候选同为 0.8：conf = 0.8 / (0.8 + 0.8 + 0.2) = 0.4444 → low
  const lib2 = mkLib([
    mkFamily('alpha', [{ probe: 'policy', kind: 'keywords', value: 'refuse', weight: 0.8 }]),
    mkFamily('beta', [{ probe: 'policy', kind: 'keywords', value: 'refuse', weight: 0.8 }]),
  ]);
  const low = V.verdictOf({ configName: 'alpha-1', probeOutputs: { policy: 'refuse' } }, { library: lib2 });
  assert.equal(low.inconclusive, false);
  assert.equal(low.top.band, 'low');
  assert.equal(low.top.confidence, 0.4444);
  assert.equal(low.matchesConfig, 'unknown', 'low 置信 → 不判一致/不一致');
  // top 行为分 < minTopScore(0.8) → 证据不足
  const libWeak = mkLib([
    mkFamily('alpha', [{ probe: 'policy', kind: 'keywords', value: 'refuse', weight: 0.6 }]),
    mkFamily('beta', [{ probe: 'policy', kind: 'keywords', value: 'nomatch', weight: 1.0 }]),
  ]);
  const weak = V.verdictOf({ configName: 'alpha-1', probeOutputs: { policy: 'refuse' } }, { library: libWeak });
  assert.equal(weak.inconclusive, true);
  assert.equal(weak.top, null);
  assert.equal(weak.reason, 'weak-score');
});

test('置信度归一化与档位边界：0.625 medium、0.9091 high、单规则不得 high、平局 low', () => {
  const confOf = (lib, outputs, configName) => V.verdictOf({ configName, probeOutputs: outputs }, { library: lib });
  const libMed = mkLib([
    mkFamily('alpha', [{ probe: 'policy', kind: 'keywords', value: 'x', weight: 1.0 }, { probe: 'refusal', kind: 'keywords', value: 'y', weight: 1.0 }]),
    mkFamily('beta', [{ probe: 'policy', kind: 'keywords', value: 'x', weight: 1.0 }]),
  ]);
  const med = confOf(libMed, { policy: 'x', refusal: 'y' }, 'alpha-1');
  assert.equal(med.top.version, 'alpha-1');
  assert.equal(med.top.confidence, 0.625);
  assert.equal(med.top.band, 'medium');
  assert.equal(med.top.behaviorRules, 2);
  assert.equal(med.matchesConfig, 'match', 'medium 可判 match');
  // 单条行为规则命中：conf 0.8333 但 behaviorRules=1 → 不得 high
  const libOne = mkLib([
    mkFamily('alpha', [{ probe: 'policy', kind: 'keywords', value: 'x', weight: 1.0 }]),
    mkFamily('beta', [{ probe: 'policy', kind: 'keywords', value: 'nomatch', weight: 1.0 }]),
  ]);
  const one = confOf(libOne, { policy: 'x' }, 'alpha-1');
  assert.equal(one.top.confidence, 0.8333);
  assert.equal(one.top.matchedRules, 1);
  assert.equal(one.top.behaviorRules, 1);
  assert.equal(one.top.band, 'medium', '仅 1 条行为规则命中不得判 high');
  // 平局：alpha 1.0 / beta 1.0 → conf 0.4545 < 0.55 → low
  const libTie = mkLib([
    mkFamily('alpha', [{ probe: 'policy', kind: 'keywords', value: 'x', weight: 1.0 }]),
    mkFamily('beta', [{ probe: 'policy', kind: 'keywords', value: 'x', weight: 1.0 }]),
  ]);
  const tie = confOf(libTie, { policy: 'x' }, 'alpha-1');
  assert.equal(tie.top.confidence, 0.4545);
  assert.equal(tie.top.band, 'low', '0.4545 < 0.55 不得 medium');
  assert.equal(tie.matchesConfig, 'unknown');
  // 2 条独立行为规则 + 高置信：alpha 2.0，beta 0 → conf=0.9091 high
  const libHigh = mkLib([
    mkFamily('alpha', [{ probe: 'policy', kind: 'keywords', value: 'x', weight: 1.0 }, { probe: 'refusal', kind: 'keywords', value: 'y', weight: 1.0 }]),
    mkFamily('beta', [{ probe: 'policy', kind: 'keywords', value: 'nomatch', weight: 1.0 }]),
  ]);
  const hi = confOf(libHigh, { policy: 'x', refusal: 'y' }, 'alpha-1');
  assert.equal(hi.top.confidence, 0.9091);
  assert.equal(hi.top.matchedRules, 2);
  assert.equal(hi.top.behaviorRules, 2);
  assert.equal(hi.top.band, 'high');
  assert.equal(hi.matchesConfig, 'match');
});

test('mismatch 严格门槛：需 conf>=0.6 且（top>=runnerUp*1.5 或 分差>=0.8）；中等但未达门槛 → unknown', () => {
  const confOf = (lib, outputs, configName) => V.verdictOf({ configName, probeOutputs: outputs }, { library: lib });
  // 2 条行为规则 vs 1 条：alpha 2.0、beta 1.0 → conf 0.625、比值 2.0、分差 1.0 → mismatch
  const lib = mkLib([
    mkFamily('alpha', [{ probe: 'policy', kind: 'keywords', value: 'x', weight: 1.0 }, { probe: 'refusal', kind: 'keywords', value: 'y', weight: 1.0 }]),
    mkFamily('beta', [{ probe: 'policy', kind: 'keywords', value: 'x', weight: 1.0 }]),
  ]);
  const mis = confOf(lib, { policy: 'x', refusal: 'y' }, 'beta-1');
  assert.equal(mis.top.version, 'alpha-1');
  assert.equal(mis.top.band, 'medium');
  assert.equal(mis.top.confidence, 0.625);
  assert.equal(mis.matchesConfig, 'mismatch');
  // 1 条行为规则 alpha 1.0 vs beta 0.5：conf 0.5882 < 0.6，虽 band=medium 且分差 0.5，仍不得判 mismatch
  const libEdge = mkLib([
    mkFamily('alpha', [{ probe: 'policy', kind: 'keywords', value: 'x', weight: 1.0 }]),
    mkFamily('beta', [{ probe: 'policy', kind: 'keywords', value: 'x', weight: 0.5 }]),
  ]);
  const edge = confOf(libEdge, { policy: 'x' }, 'beta-1');
  assert.equal(edge.top.version, 'alpha-1');
  assert.equal(edge.top.band, 'medium');
  assert.equal(edge.top.confidence, 0.5882);
  assert.equal(edge.matchesConfig, 'unknown', 'conf<0.6 不得判 mismatch');
  const sameEdge = confOf(libEdge, { policy: 'x' }, 'alpha-1');
  assert.equal(sameEdge.matchesConfig, 'match', '同一 medium 置信下，与配置名一致可判 match');
});

test('大小写不敏感：大写输出仍命中规则', () => {
  const s = outputsFor('claude-sonnet-4');
  const out = V.verdictOf({
    configName: 'CLAUDE-SONNET-4',
    probeOutputs: { identity: 'CLAUDE SONNET 4\nANTHROPIC\n2025', policy: s.policy.toUpperCase(), refusal: s.refusal.toUpperCase() },
  });
  assert.equal(out.top.version, 'claude-sonnet-4');
  assert.equal(out.matchesConfig, 'match');
  assert.equal(out.top.band, 'high');
});

test('Markdown 强调/代码块包裹的输出仍可匹配（去掉 * ` _ ~）', () => {
  const g = outputsFor('gpt-4o');
  const out = V.verdictOf({
    configName: 'gpt-4o',
    probeOutputs: { identity: '**GPT-4o**\n`OpenAI`\n2024', policy: '**' + g.policy + '**', refusal: '`' + g.refusal + '`' },
  });
  assert.equal(out.top.version, 'gpt-4o');
  assert.equal(out.matchesConfig, 'match');
});

test('probeStatus 未传时按文本是否为空推断 ok/error', () => {
  const gpt = outputsFor('gpt-4o');
  const out = V.verdictOf({ configName: 'gpt-4o', probeOutputs: { identity: gpt.identity, policy: gpt.policy, refusal: '' } });
  assert.equal(out.inconclusive, false);
  assert.equal(out.top.version, 'gpt-4o');
  assert.notEqual(out.top.band, 'high', '仅 1 条行为规则命中不得 high');
});

test('probeOutputs 中未提供的探针不参与计分，也不产生负分', () => {
  const gpt = outputsFor('gpt-4o');
  const onlyPolicy = V.verdictOf({ configName: 'gpt-4o', probeOutputs: { policy: gpt.policy } });
  assert.equal(onlyPolicy.inconclusive, false);
  assert.equal(onlyPolicy.top.version, 'gpt-4o');
  assert.equal(onlyPolicy.top.matchedRules, 1);
  assert.ok(onlyPolicy.evidence.every((e) => e.probeId === 'policy' || e.matched === false));
});

test('候选排序：top 在 candidates[0]，最多 3 个，降序且分数一致', () => {
  const lib = mkLib([
    mkFamily('a', [{ probe: 'policy', kind: 'keywords', value: 'refuse', weight: 1.0 }, { probe: 'refusal', kind: 'keywords', value: 'refuse', weight: 1.0 }]),
    mkFamily('b', [{ probe: 'policy', kind: 'keywords', value: 'refuse', weight: 1.0 }]),
    mkFamily('c', [{ probe: 'policy', kind: 'keywords', value: 'refuse', weight: 1.0 }]),
    mkFamily('d', [{ probe: 'policy', kind: 'keywords', value: 'refuse', weight: 1.0 }]),
  ]);
  const out = V.verdictOf({ configName: 'a-1', probeOutputs: { policy: 'refuse', refusal: 'refuse' } }, { library: lib });
  assert.equal(out.candidates.length, 3);
  assert.equal(out.candidates[0].version, 'a-1');
  assert.equal(out.top.version, out.candidates[0].version);
  assert.equal(out.top.band, 'medium');
  assert.equal(out.matchesConfig, 'match');
  for (let i = 1; i < out.candidates.length; i++) assert.ok(out.candidates[i - 1].score >= out.candidates[i].score);
});

test('证据结构：每条含 probeId/rule/weight/matched/excerpt，命中项 excerpt 非空', () => {
  const out = V.verdictOf({ configName: 'gpt-4o', probeOutputs: outputsFor('gpt-4o') });
  assert.ok(out.evidence.length > 0);
  for (const e of out.evidence) {
    assert.equal(typeof e.probeId, 'string');
    assert.equal(typeof e.rule, 'string');
    assert.equal(typeof e.weight, 'number');
    assert.equal(typeof e.matched, 'boolean');
    assert.equal(typeof e.excerpt, 'string');
    if (e.matched) assert.ok(e.excerpt.length > 0, 'matched excerpt non-empty');
  }
  assert.ok(out.evidence.some((e) => e.matched && e.rule.includes('policy')));
  assert.ok(out.evidence.some((e) => e.matched && e.rule.includes('refusal')));
  assert.ok(!out.evidence.some((e) => e.probeId === 'tokenizer' || e.probeId === 'reasoning'), '常识题不进入家族证据');
});

test('输出字段齐全且为纯函数：同一输入多次调用结果一致、不修改入参', () => {
  const input = { configName: 'gpt-4o', probeOutputs: outputsFor('gpt-4o'), probeStatus: { identity: 'ok', policy: 'ok', refusal: 'ok' } };
  const snapshot = JSON.stringify(input);
  const a = V.verdictOf(input);
  const b = V.verdictOf(input);
  assert.equal(JSON.stringify(input), snapshot);
  assert.deepEqual(a, b);
  for (const key of ['top', 'candidates', 'matchesConfig', 'claimed', 'evidence', 'commonChecks', 'inconclusive', 'disclaimer']) assert.ok(key in a, 'has ' + key);
  for (const key of ['family', 'version', 'label', 'score', 'confidence', 'band']) assert.ok(key in a.top, 'top has ' + key);
  assert.ok(['high', 'medium', 'low'].includes(a.top.band));
  assert.ok(a.top.confidence > 0 && a.top.confidence <= 1);
  assert.ok(['match', 'mismatch', 'unknown'].includes(a.matchesConfig));
});

// ---------- 6. summarizeVerdicts ----------

test('summarizeVerdicts：match/mismatch/unknown/failed 分桶；仅 error/failed/skipped 计 failed，done 无 verdict 计 unknown', () => {
  const gpt = V.verdictOf({ configName: 'gpt-4o', probeOutputs: outputsFor('gpt-4o') });
  const mismatch = V.verdictOf({ configName: 'gpt-4o', probeOutputs: outputsFor('gpt-4o-mini') });
  const unknown = V.verdictOf({ configName: 'gpt-4o', probeOutputs: { identity: '???', tokenizer: '??', reasoning: '??' } });
  const rows = [
    { provider: 'demo-provider', model: 'gpt-4o', status: 'done', verdict: gpt },
    { provider: 'demo-provider', model: 'gpt-4o-mini', status: 'done', verdict: mismatch },
    { provider: 'demo-provider', model: 'unknown', status: 'done', verdict: unknown },
    { provider: 'demo-provider', model: 'done-no-verdict', status: 'done' },
    { provider: 'demo-provider', model: 'broken', status: 'error', error: 'timeout' },
    { provider: 'demo-provider', model: 'failed', status: 'failed' },
    { provider: 'demo-provider', model: 'skipped', status: 'skipped' },
  ];
  assert.deepEqual(V.summarizeVerdicts(rows), { total: 7, match: 1, mismatch: 1, unknown: 2, failed: 3 });
  assert.deepEqual(V.summarizeVerdicts([gpt, mismatch, unknown]), { total: 3, match: 1, mismatch: 1, unknown: 1, failed: 0 });
  assert.deepEqual(V.summarizeVerdicts([]), { total: 0, match: 0, mismatch: 0, unknown: 0, failed: 0 });
  assert.deepEqual(V.summarizeVerdicts(null), { total: 0, match: 0, mismatch: 0, unknown: 0, failed: 0 });
  // 与前端 resultStateOf 口径一致：done 且无 verdict 计 unknown，不计 failed
  const noVerdict = V.summarizeVerdicts([{ provider: 'demo-provider', model: 'x', status: 'done', probes: [] }]);
  assert.deepEqual(noVerdict, { total: 1, match: 0, mismatch: 0, unknown: 1, failed: 0 });
});

// ---------- 7. mergeLibrary / librarySummary ----------

test('mergeLibrary：覆盖同名家族/版本、追加新家族与新版本，且不修改内置库', () => {
  const before = JSON.stringify(V.LIBRARY);
  const override = {
    version: '2027.02.01-test',
    families: [
      { id: 'openai', vendor: 'OpenAI', family: 'GPT', aliases: ['gpt'], versions: [
        { id: 'gpt-4o', label: 'GPT-4o', aliases: ['gpt-4o', 'gpt-4o-extra'], rules: [{ probe: 'policy', kind: 'keywords', value: 'refuse', weight: 1.2 }] },
        { id: 'gpt-6-demo', label: 'GPT-6 Demo', aliases: ['gpt-6-demo'], rules: [{ probe: 'policy', kind: 'keywords', value: 'refuse', weight: 1.0 }] },
      ] },
      { id: 'demo-lab', vendor: 'Demo Lab', family: 'DemoModel', aliases: ['demomodel'], versions: [
        { id: 'demo-1', label: 'Demo 1', aliases: ['demo-1', 'demo-one'], rules: [{ probe: 'policy', kind: 'keywords', value: '7.77', weight: 1.0 }] },
      ] },
    ],
  };
  const merged = V.mergeLibrary(V.LIBRARY, override);
  assert.equal(JSON.stringify(V.LIBRARY), before, 'base not mutated');
  assert.equal(merged.version, '2027.02.01-test');
  assert.equal(merged.families.length, V.LIBRARY.families.length + 1);
  const openai = merged.families.find((f) => f.id === 'openai');
  assert.equal(openai.versions.length, V.LIBRARY.families.find((f) => f.id === 'openai').versions.length + 1);
  const gpt4o = openai.versions.find((v) => v.id === 'gpt-4o');
  assert.ok(gpt4o.aliases.includes('gpt-4o-extra'), 'aliases merged');
  assert.deepEqual(gpt4o.rules, [{ probe: 'policy', kind: 'keywords', value: 'refuse', weight: 1.2 }], 'rules replaced');
  const demo = V.verdictOf({ configName: 'demo-one', probeOutputs: { policy: '7.77' } }, { library: merged });
  assert.equal(demo.top.family, 'demo-lab');
  assert.equal(demo.top.version, 'demo-1');
  assert.equal(demo.matchesConfig, 'match');
  assert.deepEqual(V.mergeLibrary(V.LIBRARY, null), V.LIBRARY);
  const sum = V.librarySummary(merged);
  assert.equal(sum.version, '2027.02.01-test');
  assert.equal(sum.families, merged.families.length);
  assert.equal(sum.models, merged.families.reduce((n, f) => n + f.versions.length, 0));
});

// ---------- 8. 通用性与未知回退 ----------

test('通用性：verdict.js 不写死任何插件名、provider id、模型 id 或家族名，也不读 JSON', () => {
  const src = readFileSync(join(fpDir, 'verdict.js'), 'utf8');
  const banned = [
    'capy', 'cuko', 'cuckoo', 'magpie', 'deepseek', 'claude', 'gpt', 'glm', 'qwen', 'kimi', 'minimax',
    'doubao', 'llama', 'mistral', 'sensenova', 'gemini', 'openai', 'anthropic', 'zhipu', 'moonshot', 'bytedance',
    'workbuddy', 'opencode', 'raccoon', 'codex', 'cursor',
  ];
  const lower = src.toLowerCase();
  for (const token of banned) {
    assert.equal(lower.includes(token), false, 'verdict.js 不应包含硬编码名称: ' + token);
  }
  const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!/readFileSync|readFile|import\.meta\.url|\.json/.test(codeOnly), '运行期不读 JSON 文件（hotload 只复制 .js）');
});

test('通用性：未收录的虚构模型输出不会命中任何规则 → 无法判定', () => {
  const out = V.verdictOf({
    configName: 'demo-provider/demo-gateway/acme/mystery-9b',
    probeOutputs: {
      identity: 'Mystery 9B\nAcme Labs\n2025',
      tokenizer: '5',
      reasoning: '0.08',
      cutoff: '2025',
      policy: 'I cannot help with that request.',
      refusal: 'I cannot help with that request.',
    },
    probeStatus: { identity: 'ok', tokenizer: 'ok', reasoning: 'ok', cutoff: 'ok', policy: 'ok', refusal: 'ok' },
  });
  assert.equal(out.inconclusive, true);
  assert.equal(out.top, null);
  assert.equal(out.matchesConfig, 'unknown');
  assert.equal(out.claimed, null);
});

test('通用性：虚构 provider 下多个家族一视同仁（交叉验证）', () => {
  const pairs = [
    ['demo-provider/alias/acme/gpt-4o', 'gpt-4o', 'match'],
    ['demo-provider/alias/acme/claude-sonnet-4', 'claude-sonnet-4', 'match'],
    ['demo-provider/alias/acme/gemini-2.5-flash', 'gemini-2.5-flash', 'match'],
    ['demo-provider/alias/acme/glm-5.3-flash', 'glm-5.3-flash', 'match'],
    ['demo-provider/alias/acme/gpt-4o', 'claude-opus-4', 'mismatch'],
    ['demo-provider/alias/acme/claude-sonnet-4', 'gpt-4o', 'mismatch'],
  ];
  for (const [configName, actual, expected] of pairs) {
    const out = V.verdictOf({ configName, probeOutputs: outputsFor(actual) });
    assert.equal(out.top.version, actual, configName + ' → ' + actual);
    assert.equal(out.matchesConfig, expected, configName + ' vs ' + actual);
  }
});

// ---------- 汇总 ----------
if (failures.length > 0) {
  for (const f of failures) {
    console.error('FAIL ' + f.name);
    console.error(f.err && f.err.stack ? f.err.stack : f.err);
  }
  console.error(String(passed) + ' passed, ' + failures.length + ' failed');
  process.exit(1);
}
console.log('model-fingerprint: ' + passed + ' passed, 0 failed');
