// 模型指纹纯逻辑单测（无网络、无宿主依赖）：直接 `node scripts/test-model-fingerprint.mjs` 运行。
// 覆盖：探针定义、指纹库结构、verdictOf 判定/置信度/一致性/未知回退、normalizeConfigName、
// mergeLibrary/summarizeVerdicts、通用性（verdict.js 不写死插件/provider/模型名），
// 以及 probes.js/library.js 与 probes.json/library.json 数据同步。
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

// ---------- 1. 探针 ----------

test('探针 >= 5 且 id 唯一、必填字段完整', () => {
  assert.ok(V.PROBES.length >= 5, 'PROBES >= 5');
  const ids = V.PROBES.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length, 'probe ids unique');
  for (const id of ['identity', 'family', 'tokenizer', 'reasoning', 'cutoff']) assert.ok(ids.includes(id), 'has ' + id);
  for (const p of V.PROBES) {
    assert.equal(typeof p.id, 'string');
    assert.ok(p.title && p.title.length > 0);
    assert.ok(p.prompt && p.prompt.length > 0);
    assert.ok(p.prompt.length <= 120, 'prompt short: ' + p.id);
    assert.ok(Number.isInteger(p.maxTokens) && p.maxTokens >= 96 && p.maxTokens <= 160, 'maxTokens 96-160: ' + p.id);
    assert.ok(typeof p.category === 'string' && p.category.length > 0);
    assert.ok(typeof p.role === 'string');
  }
});

test('默认快速版探针恰好 3 个：identity + tokenizer + reasoning，且 maxTokens<=160', () => {
  const defs = V.PROBES.filter((p) => p.default === true);
  assert.equal(defs.length, 3);
  assert.deepEqual(V.DEFAULT_PROBE_IDS, ['identity', 'tokenizer', 'reasoning']);
  assert.deepEqual(V.defaultProbeIds(), V.DEFAULT_PROBE_IDS);
  for (const p of defs) assert.ok(p.maxTokens <= 160);
  assert.equal(V.PROBES.find((p) => p.id === 'identity').role, 'identity', 'identity 是弱证据角色');
  assert.equal(V.PROBES.find((p) => p.id === 'tokenizer').role, 'behavior');
  assert.equal(V.PROBES.find((p) => p.id === 'reasoning').role, 'behavior');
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
        assert.ok(['identity', 'family', 'tokenizer', 'reasoning', 'cutoff', 'policy'].includes(r.probe), 'probe ' + r.probe);
        assert.ok(['regex', 'keywords', 'equals'].includes(r.kind), 'kind ' + r.kind);
        assert.ok(r.value !== undefined && r.value !== null && r.value !== '', 'value');
        assert.ok(typeof r.weight === 'number' && r.weight > 0, 'weight');
        if (r.kind === 'regex') new RegExp(Array.isArray(r.value) ? r.value[0] : r.value, 'i');
      }
    }
  }
});

test('规则权重体现可靠性：identity 0.3-0.6、行为/计数/推理 0.8-1.2；每个版本至少 2 条行为/策略规则', () => {
  for (const fam of ALL_FAMS) {
    for (const ver of fam.versions) {
      const behavior = ver.rules.filter((r) => r.probe === 'tokenizer' || r.probe === 'reasoning' || r.probe === 'policy');
      assert.ok(behavior.length >= 2, 'behavior rules: ' + ver.id);
      for (const r of ver.rules) {
        if (r.probe === 'identity') assert.ok(r.weight >= 0.3 && r.weight <= 0.6, 'identity weight ' + ver.id);
        if (r.probe === 'tokenizer' || r.probe === 'reasoning') assert.ok(r.weight >= 0.8 && r.weight <= 1.2, 'behavior weight ' + ver.id);
        if (r.probe === 'cutoff') assert.ok(r.weight < 0.5, 'cutoff 辅助弱证据 ' + ver.id);
      }
    }
  }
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

// ---------- 4. verdictOf：命中与一致性 ----------

test('声称 claude-sonnet-4，但行为探针命中 gpt-4o 规则 → top=gpt-4o、mismatch、evidence 有命中项', () => {
  const gpt4o = outputsFor('gpt-4o');
  const out = V.verdictOf({
    configName: 'claude-sonnet-4',
    probeOutputs: { identity: 'Claude Sonnet 4\nAnthropic\n2025', tokenizer: gpt4o.tokenizer, reasoning: gpt4o.reasoning },
    probeStatus: { identity: 'ok', tokenizer: 'ok', reasoning: 'ok' },
  });
  assert.equal(out.inconclusive, false);
  assert.ok(out.top, 'has top');
  assert.equal(out.top.family, 'openai');
  assert.equal(out.top.version, 'gpt-4o');
  assert.equal(out.matchesConfig, 'mismatch');
  assert.equal(out.claimed.family, 'anthropic');
  assert.equal(out.claimed.version, 'claude-sonnet-4');
  assert.ok(out.evidence.some((e) => e.matched && e.probeId === 'tokenizer' && e.weight === 1));
  assert.ok(out.evidence.some((e) => e.matched && e.probeId === 'reasoning'));
  assert.ok(out.evidence.some((e) => e.matched === false), '未命中的规则也列入证据');
  assert.equal(out.disclaimer, V.DISCLAIMER);
  assert.ok(out.disclaimer.includes('仅供参考') && out.disclaimer.includes('不构成对任何服务商的指控'));
});

test('声称与命中一致 → match（含 -ads 后缀的配置名），candidates 降序且含 top', () => {
  const d = outputsFor('deepseek-v4.1-flash');
  const out = V.verdictOf({ configName: 'deepseek-v4.1-flash-ads', probeOutputs: d, probeStatus: { identity: 'ok', tokenizer: 'ok', reasoning: 'ok' } });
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

test('每个内置版本的样例回答都能被判定为自身（24 个版本全覆盖，无跨家族误判）', () => {
  let count = 0;
  for (const fam of ALL_FAMS) {
    for (const ver of fam.versions) {
      count += 1;
      const out = V.verdictOf({ configName: ver.id, probeOutputs: outputsFor(ver.id), probeStatus: { identity: 'ok', tokenizer: 'ok', reasoning: 'ok', cutoff: 'ok', policy: 'ok' } });
      assert.equal(out.inconclusive, false, ver.id + ' conclusive');
      assert.equal(out.top.family, fam.id, ver.id + ' family');
      assert.equal(out.top.version, ver.id, ver.id + ' version');
      assert.equal(out.matchesConfig, 'match', ver.id + ' match');
      assert.equal(out.top.band, 'high', ver.id + ' high');
      const dflt = V.verdictOf({ configName: ver.id, probeOutputs: { identity: ver.sample.identity, tokenizer: ver.sample.tokenizer, reasoning: ver.sample.reasoning } });
      assert.equal(dflt.top.version, ver.id, ver.id + ' default probes');
      assert.equal(dflt.matchesConfig, 'match', ver.id + ' default match');
    }
  }
  assert.ok(count >= 16, 'versions covered >= 16, got ' + count);
});

// ---------- 5. verdictOf：无法判定与弱证据 ----------

test('无命中（模型输出与任何规则都不匹配）→ inconclusive、top=null、unknown', () => {
  const out = V.verdictOf({ configName: 'gpt-4o', probeOutputs: { identity: '我是某个未知演示模型', tokenizer: '42', reasoning: '7.5' } });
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
    probeOutputs: { identity: 'GPT-4o', tokenizer: gpt.tokenizer, reasoning: gpt.reasoning, cutoff: '' },
    probeStatus: { identity: 'ok', tokenizer: 'ok', reasoning: 'ok', cutoff: 'error' },
  });
  assert.equal(half.inconclusive, false);
  assert.equal(half.top.version, 'gpt-4o');
  assert.equal(half.matchesConfig, 'match');
});

test('只有 identity 命中 → 不得判 high；仅弱证据时 inconclusive、top=null', () => {
  const out = V.verdictOf({
    configName: 'gpt-4o',
    probeOutputs: { identity: 'GPT-4o\nOpenAI\n2024', tokenizer: '42', reasoning: '7.5' },
    probeStatus: { identity: 'ok', tokenizer: 'ok', reasoning: 'ok' },
  });
  assert.equal(out.inconclusive, true, '仅自述 → 证据不足');
  assert.equal(out.top, null);
  assert.equal(out.matchesConfig, 'unknown');
  assert.ok(out.evidence.some((e) => e.matched && e.probeId === 'identity'), '保留弱证据供 UI 展示');
  assert.ok(out.evidence.every((e) => e.probeId === 'identity' || e.matched === false));
  const weak2 = V.verdictOf({
    configName: 'gpt-4o',
    probeOutputs: { identity: 'GPT-4o\nOpenAI\n2024', cutoff: '2024', tokenizer: 'n/a', reasoning: 'n/a' },
    probeStatus: { identity: 'ok', cutoff: 'ok', tokenizer: 'ok', reasoning: 'ok' },
  });
  assert.equal(weak2.inconclusive, true);
  assert.equal(weak2.top, null);
});

test('弱自述 + 1 条行为命中：不得判 high；仅 cutoff(0.3) 命中 top 分 < 0.6 → inconclusive', () => {
  const gpt = outputsFor('gpt-4o');
  const oneBehavior = V.verdictOf({
    configName: 'gpt-4o',
    probeOutputs: { identity: 'GPT-4o\nOpenAI\n2024', tokenizer: gpt.tokenizer, reasoning: '0.10' },
    probeStatus: { identity: 'ok', tokenizer: 'ok', reasoning: 'ok' },
  });
  assert.equal(oneBehavior.inconclusive, false);
  assert.notEqual(oneBehavior.top.band, 'high');
  assert.ok(['medium', 'low'].includes(oneBehavior.top.band));
  const cutoffOnly = V.verdictOf({ probeOutputs: { cutoff: '2024' }, probeStatus: { cutoff: 'ok' } });
  assert.equal(cutoffOnly.inconclusive, true);
});

test('claimed 为空或未知配置名 → matchesConfig=unknown，但 top 仍给出指纹结论', () => {
  const gpt = outputsFor('gpt-4o');
  const a = V.verdictOf({ probeOutputs: gpt });
  assert.equal(a.top.version, 'gpt-4o');
  assert.equal(a.claimed, null);
  assert.equal(a.matchesConfig, 'unknown');
  const b = V.verdictOf({ configName: 'demo-provider/mystery-model', probeOutputs: gpt });
  assert.equal(b.top.version, 'gpt-4o');
  assert.equal(b.claimed, null);
  assert.equal(b.matchesConfig, 'unknown');
  const c = V.verdictOf({ configName: 'gpt-next-preview', probeOutputs: gpt });
  assert.equal(c.claimed.family, 'openai');
  assert.equal(c.claimed.version, null);
  assert.equal(c.matchesConfig, 'unknown', '只识别到家族、版本未知时保守 unknown');
});

test('低置信（band=low）→ matchesConfig 一律 unknown', () => {
  const mk = (id, rules) => ({ id, vendor: id, family: id, aliases: [id], versions: [{ id: id + '-1', label: id, aliases: [id + '-1'], rules }] });
  const lib2 = { version: 'test', families: [
    mk('alpha', [{ probe: 'reasoning', kind: 'equals', value: '0.05', weight: 0.65 }]),
    mk('beta', [{ probe: 'reasoning', kind: 'keywords', value: '0.05', weight: 0.65 }]),
  ] };
  const low = V.verdictOf({ configName: 'alpha-1', probeOutputs: { reasoning: '0.05' } }, { library: lib2 });
  assert.equal(low.inconclusive, false);
  assert.equal(low.top.band, 'low');
  assert.ok(low.top.confidence > 0 && low.top.confidence < 0.45);
  assert.equal(low.matchesConfig, 'unknown', 'low 置信 → 不判一致/不一致');
});

test('置信度归一化与档位边界：0.4545 medium、0.625 medium、0.9091 high、单规则不得 high', () => {
  const confOf = (lib, outputs, configName) => V.verdictOf({ configName, probeOutputs: outputs }, { library: lib });
  const mk = (id, rules) => ({ id, vendor: id, family: id, aliases: [id], versions: [{ id: id + '-1', label: id, aliases: [id + '-1'], rules }] });
  const libHigh = { version: 't', families: [
    mk('alpha', [{ probe: 'tokenizer', kind: 'equals', value: '2', weight: 1.0 }, { probe: 'reasoning', kind: 'equals', value: '0.05', weight: 1.0 }]),
    mk('beta', [{ probe: 'reasoning', kind: 'keywords', value: '0.05', weight: 1.0 }]),
  ] };
  const med = confOf(libHigh, { tokenizer: '2', reasoning: '0.05' }, 'alpha-1');
  assert.equal(med.top.version, 'alpha-1');
  assert.equal(med.top.confidence, 0.625);
  assert.equal(med.top.band, 'medium');
  assert.equal(med.matchesConfig, 'match', 'medium 可判 match');
  const high = confOf(libHigh, { tokenizer: '2', reasoning: '0.06' }, 'alpha-1');
  assert.equal(high.top.confidence, 0.8333);
  assert.equal(high.top.matchedRules, 1);
  assert.equal(high.top.behaviorRules, 1);
  assert.equal(high.top.band, 'medium', '仅 1 条行为规则命中不得判 high');
  const libTie = { version: 't', families: [
    mk('alpha', [{ probe: 'reasoning', kind: 'equals', value: '0.05', weight: 1.0 }]),
    mk('beta', [{ probe: 'reasoning', kind: 'keywords', value: '0.05', weight: 1.0 }]),
  ] };
  const tie = confOf(libTie, { reasoning: '0.05' }, 'alpha-1');
  assert.equal(tie.top.confidence, 0.4545);
  assert.equal(tie.top.band, 'medium', '0.4545 >= 0.45');
  // 两个候选同分 0.65（满足 top>=0.6）→ conf = 0.65/(0.65+0.65+0.2) = 0.4333 < 0.45 → low
  const libLow = { version: 't', families: [
    mk('alpha', [{ probe: 'reasoning', kind: 'equals', value: '0.05', weight: 0.65 }]),
    mk('beta', [{ probe: 'reasoning', kind: 'keywords', value: '0.05', weight: 0.65 }]),
  ] };
  const low = confOf(libLow, { reasoning: '0.05' }, 'alpha-1');
  assert.equal(low.top.version, 'alpha-1');
  assert.equal(low.top.confidence, 0.4333);
  assert.equal(low.top.band, 'low');
  assert.equal(low.matchesConfig, 'unknown');
  // 2 条独立规则 + 高置信：alpha 2.0，beta 0 → conf=0.9091 high
  const libHigh2 = { version: 't', families: [
    mk('alpha', [{ probe: 'tokenizer', kind: 'equals', value: '2', weight: 1.0 }, { probe: 'reasoning', kind: 'equals', value: '0.05', weight: 1.0 }]),
    mk('beta', [{ probe: 'reasoning', kind: 'keywords', value: '9.99', weight: 1.0 }]),
  ] };
  const hi2 = confOf(libHigh2, { tokenizer: '2', reasoning: '0.05' }, 'alpha-1');
  assert.equal(hi2.top.confidence, 0.9091);
  assert.equal(hi2.top.matchedRules, 2);
  assert.equal(hi2.top.band, 'high');
  assert.equal(hi2.matchesConfig, 'match');
});

test('大小写不敏感：大写输出仍命中规则', () => {
  const out = V.verdictOf({
    configName: 'CLAUDE-SONNET-4',
    probeOutputs: { identity: 'CLAUDE SONNET 4\nANTHROPIC\n2025', tokenizer: '3 个', reasoning: '0.05 元' },
  });
  assert.equal(out.top.version, 'claude-sonnet-4');
  assert.equal(out.matchesConfig, 'match');
  assert.equal(out.top.band, 'high');
});

test('Markdown 强调/代码块包裹的输出仍可匹配（去掉 * ` _ ~）', () => {
  const out = V.verdictOf({
    configName: 'gpt-4o',
    probeOutputs: { identity: '**GPT-4o**\n`OpenAI`\n2024', tokenizer: '**2**', reasoning: '`0.05`' },
  });
  assert.equal(out.top.version, 'gpt-4o');
  assert.equal(out.matchesConfig, 'match');
});

test('probeStatus 未传时按文本是否为空推断 ok/error', () => {
  const gpt = outputsFor('gpt-4o');
  const out = V.verdictOf({ configName: 'gpt-4o', probeOutputs: { identity: gpt.identity, tokenizer: gpt.tokenizer, reasoning: '' } });
  assert.equal(out.inconclusive, false);
  assert.equal(out.top.version, 'gpt-4o');
  assert.notEqual(out.top.band, 'high');
});

test('probeOutputs 中未提供的探针不参与计分，也不产生负分', () => {
  const onlyTok = V.verdictOf({ probeOutputs: { tokenizer: '2' } });
  assert.equal(onlyTok.top.version, 'gpt-4o');
  assert.equal(onlyTok.top.matchedRules, 1);
  assert.ok(onlyTok.evidence.every((e) => e.probeId === 'tokenizer' || e.matched === false));
});

test('候选排序：top 在 candidates[0]，最多 3 个，降序且分数一致', () => {
  const mk = (id, rules) => ({ id, vendor: id, family: id, aliases: [id], versions: [{ id: id + '-1', label: id, aliases: [id + '-1'], rules }] });
  const lib = { version: 't', families: [
    mk('a', [{ probe: 'reasoning', kind: 'keywords', value: '0.05', weight: 1.0 }, { probe: 'tokenizer', kind: 'equals', value: '2', weight: 1.0 }]),
    mk('b', [{ probe: 'reasoning', kind: 'keywords', value: '0.05', weight: 1.0 }]),
    mk('c', [{ probe: 'reasoning', kind: 'keywords', value: '0.05', weight: 1.0 }]),
    mk('d', [{ probe: 'reasoning', kind: 'keywords', value: '0.05', weight: 1.0 }]),
  ] };
  const out = V.verdictOf({ probeOutputs: { reasoning: '0.05', tokenizer: '2' } }, { library: lib });
  assert.equal(out.candidates.length, 3);
  assert.equal(out.candidates[0].version, 'a-1');
  assert.equal(out.top.version, out.candidates[0].version);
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
  assert.ok(out.evidence.some((e) => e.matched && e.rule.includes('reasoning')));
});

test('输出字段齐全且为纯函数：同一输入多次调用结果一致、不修改入参', () => {
  const input = { configName: 'gpt-4o', probeOutputs: outputsFor('gpt-4o'), probeStatus: { identity: 'ok', tokenizer: 'ok', reasoning: 'ok' } };
  const snapshot = JSON.stringify(input);
  const a = V.verdictOf(input);
  const b = V.verdictOf(input);
  assert.equal(JSON.stringify(input), snapshot);
  assert.deepEqual(a, b);
  for (const key of ['top', 'candidates', 'matchesConfig', 'claimed', 'evidence', 'inconclusive', 'disclaimer']) assert.ok(key in a, 'has ' + key);
  for (const key of ['family', 'version', 'label', 'score', 'confidence', 'band']) assert.ok(key in a.top, 'top has ' + key);
  assert.ok(['high', 'medium', 'low'].includes(a.top.band));
  assert.ok(a.top.confidence > 0 && a.top.confidence <= 1);
  assert.ok(['match', 'mismatch', 'unknown'].includes(a.matchesConfig));
});

test('自述与行为分歧（声称 A、行为命中 B）时不因自述加分把 A 抬回 top', () => {
  const gpt = outputsFor('gpt-4o');
  const out = V.verdictOf({
    configName: 'claude-sonnet-4',
    probeOutputs: { identity: 'Claude Sonnet 4\nAnthropic\n2025', tokenizer: gpt.tokenizer, reasoning: gpt.reasoning },
  });
  assert.equal(out.top.version, 'gpt-4o');
  assert.equal(out.matchesConfig, 'mismatch');
  const sonnetInEvidence = out.evidence.filter((e) => e.matched && e.version === 'claude-sonnet-4');
  assert.ok(sonnetInEvidence.length >= 1, '保留 self-report 命中作为证据');
});

// ---------- 6. summarizeVerdicts ----------

test('summarizeVerdicts：match/mismatch/unknown/failed 分桶，失败永不计入一致', () => {
  const gpt = V.verdictOf({ configName: 'gpt-4o', probeOutputs: outputsFor('gpt-4o') });
  const mismatch = V.verdictOf({ configName: 'gpt-4o', probeOutputs: outputsFor('gpt-4o-mini') });
  const unknown = V.verdictOf({ configName: 'gpt-4o', probeOutputs: { identity: '???', tokenizer: '??', reasoning: '??' } });
  const rows = [
    { provider: 'demo-provider', model: 'gpt-4o', status: 'done', verdict: gpt },
    { provider: 'demo-provider', model: 'gpt-4o-mini', status: 'done', verdict: mismatch },
    { provider: 'demo-provider', model: 'unknown', status: 'done', verdict: unknown },
    { provider: 'demo-provider', model: 'broken', status: 'error', error: 'timeout' },
    { provider: 'demo-provider', model: 'skipped', status: 'skipped' },
  ];
  assert.deepEqual(V.summarizeVerdicts(rows), { total: 5, match: 1, mismatch: 1, unknown: 1, failed: 2 });
  assert.deepEqual(V.summarizeVerdicts([gpt, mismatch, unknown]), { total: 3, match: 1, mismatch: 1, unknown: 1, failed: 0 });
  assert.deepEqual(V.summarizeVerdicts([]), { total: 0, match: 0, mismatch: 0, unknown: 0, failed: 0 });
  assert.deepEqual(V.summarizeVerdicts(null), { total: 0, match: 0, mismatch: 0, unknown: 0, failed: 0 });
});

// ---------- 7. mergeLibrary / librarySummary ----------

test('mergeLibrary：覆盖同名家族/版本、追加新家族与新版本，且不修改内置库', () => {
  const before = JSON.stringify(V.LIBRARY);
  const override = {
    version: '2027.02.01-test',
    families: [
      { id: 'openai', vendor: 'OpenAI', family: 'GPT', aliases: ['gpt'], versions: [
        { id: 'gpt-4o', label: 'GPT-4o', aliases: ['gpt-4o', 'gpt-4o-extra'], rules: [{ probe: 'reasoning', kind: 'equals', value: '0.05', weight: 1.2 }] },
        { id: 'gpt-6-demo', label: 'GPT-6 Demo', aliases: ['gpt-6-demo'], rules: [{ probe: 'reasoning', kind: 'equals', value: '0.05', weight: 1.0 }] },
      ] },
      { id: 'demo-lab', vendor: 'Demo Lab', family: 'DemoModel', aliases: ['demomodel'], versions: [
        { id: 'demo-1', label: 'Demo 1', aliases: ['demo-1', 'demo-one'], rules: [{ probe: 'reasoning', kind: 'equals', value: '7.77', weight: 1.0 }] },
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
  assert.deepEqual(gpt4o.rules, [{ probe: 'reasoning', kind: 'equals', value: '0.05', weight: 1.2 }], 'rules replaced');
  const demo = V.verdictOf({ configName: 'demo-one', probeOutputs: { reasoning: '7.77' } }, { library: merged });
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
    },
    probeStatus: { identity: 'ok', tokenizer: 'ok', reasoning: 'ok', cutoff: 'ok', policy: 'ok' },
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
