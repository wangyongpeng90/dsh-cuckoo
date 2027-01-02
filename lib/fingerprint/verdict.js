// 模型指纹判定纯逻辑：无网络、无宿主依赖，可被 node 直接 import。
// 数据全部来自 ./probes.js 与 ./library.js（静态数据，对所有模型一视同仁）；
// 本文件不写死任何插件名、provider id、模型 id 或家族特判：只做通用的规则匹配、加权、
// 置信度归一化与配置名一致性比对。未命中或证据不足一律回退「无法判定」。
// 见 docs/requirements/270102-mf7x2a-model-fingerprint-test.md（产品决策 §5/§9）。
import { PROBES, PROBES_VERSION } from './probes.js';
import { LIBRARY, LIBRARY_VERSION } from './library.js';

export { PROBES, PROBES_VERSION, LIBRARY, LIBRARY_VERSION };

export const DISCLAIMER =
  '指纹测试基于模型自述与行为特征：模型可能自称错误名称，代理可能套壳或临时切换后端，系统提示词、采样随机性与版本更新都会影响结果。结论仅供参考，不构成对任何服务商的指控；请结合复测与原始证据判断。';

// 判定阈值与权重常量（公开可查，便于复现与测试）。
// P0-1 修复（QA）：收紧档位与 mismatch 门槛，避免「常识题答对 + 身份自述」被包装成高置信/不一致。
export const THRESHOLDS = Object.freeze({
  smoothing: 0.2, // 置信度平滑项：top / (top + runnerUp + smoothing)
  minTopScore: 0.8, // top 的行为规则命中总分低于此值视为证据不足（至少 1 条行为规则，如 policy/refusal 0.8）
  highConfidence: 0.7,
  highMinRules: 2, // high 档还要求至少 2 条可区分的行为/格式/拒答规则命中（identity 不算）
  mediumConfidence: 0.55,
  mediumMinMargin: 0.5, // 中置信要求 top 与 runnerUp 的分差 >= 0.5，或高置信下的 1.5 倍领先
  mediumAltConfidence: 0.6,
  mediumAltMargin: 0.3,
  mismatchMinConfidence: 0.6,
  mismatchMinRules: 2, // mismatch 需 top 至少命中 2 条可区分的行为规则（单条行为规则只能 match/unknown）
  mismatchRatio: 1.5, // mismatch 需 top.score >= runnerUp * 1.5
  mismatchMargin: 0.8, // 或 top.score - runnerUp >= 0.8
  maxFailedRatio: 0.5, // 探针失败/空文本占比超过此值视为证据不足
  topCandidates: 3,
  excerptMax: 120,
});

const STATUS_OK = new Set(['ok', 'success', 'done']);

/** 深拷贝，避免调用方修改内置库。 */
function clone(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(clone);
  const out = {};
  for (const key of Object.keys(value)) out[key] = clone(value[key]);
  return out;
}

/** 返回探针定义的浅拷贝数组；数据已内联在 probes.js，不读文件。 */
export function loadProbes() {
  return clone(PROBES);
}

/** 返回指纹库深拷贝；数据已内联在 library.js，不读文件。 */
export function loadLibrary() {
  return clone(LIBRARY);
}

/** 默认（快速版）探针 id 列表：由探针数据里的 default: true 标注，不在代码里写死。 */
export function defaultProbeIds(probes = PROBES) {
  return probes.filter((p) => p && p.default === true).map((p) => p.id);
}

export const DEFAULT_PROBE_IDS = defaultProbeIds();

/** 指纹库覆盖的版本总数（供 catalog 展示 library.models）。 */
export function countLibraryModels(library = LIBRARY) {
  const families = library && Array.isArray(library.families) ? library.families : [];
  let n = 0;
  for (const fam of families) n += Array.isArray(fam && fam.versions) ? fam.versions.length : 0;
  return n;
}

/** 指纹库家族数（供 catalog/报告展示）。 */
export function countLibraryFamilies(library = LIBRARY) {
  return library && Array.isArray(library.families) ? library.families.length : 0;
}

/** 指纹库摘要：版本、更新时间、家族数、版本数、家族列表。 */
export function librarySummary(library = LIBRARY) {
  const families = library && Array.isArray(library.families) ? library.families : [];
  return {
    version: (library && library.version) || LIBRARY_VERSION,
    updatedAt: (library && library.updatedAt) || null,
    families: families.length,
    models: countLibraryModels(library),
    familyList: families.map((f) => ({ id: f.id, vendor: f.vendor, family: f.family, versions: (f.versions || []).map((v) => v.id) })),
  };
}

/**
 * 合并内置库与外部覆盖库（纯函数）：宿主可读 dataDir()/fingerprint/library.json 后调用。
 * 规则：override.families 按家族 id 覆盖同名家族（版本按版本 id 覆盖，其余保留并追加），
 * 新家族追加；familyAliases 按家族 id 合并/覆盖；versionAliases 为可选别名覆盖。
 * 返回新对象，不修改入参。
 */
export function mergeLibrary(base = LIBRARY, override = null) {
  const out = clone(base && typeof base === 'object' ? base : LIBRARY);
  if (!override || typeof override !== 'object') return out;
  if (typeof override.version === 'string' && override.version.trim()) out.version = override.version.trim();
  if (typeof override.updatedAt === 'string' && override.updatedAt.trim()) out.updatedAt = override.updatedAt.trim();
  if (!Array.isArray(out.families)) out.families = [];
  const famIndex = new Map(out.families.map((f, i) => [f.id, i]));
  const mergeAliases = (target, extra) => {
    if (!Array.isArray(extra)) return target;
    const seen = new Set((target || []).map((a) => normalizeToken(a)));
    const merged = Array.isArray(target) ? target.slice() : [];
    for (const alias of extra) {
      if (typeof alias !== 'string' || !alias.trim()) continue;
      const key = normalizeToken(alias);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      merged.push(alias);
    }
    return merged;
  };
  const extraFams = Array.isArray(override.families) ? override.families : [];
  for (const rawFam of extraFams) {
    if (!rawFam || typeof rawFam !== 'object' || typeof rawFam.id !== 'string' || !rawFam.id.trim()) continue;
    const fam = clone(rawFam);
    fam.id = fam.id.trim();
    if (!Array.isArray(fam.versions)) fam.versions = [];
    const existingIdx = famIndex.get(fam.id);
    if (existingIdx === undefined) {
      out.families.push(fam);
      famIndex.set(fam.id, out.families.length - 1);
      continue;
    }
    const existing = out.families[existingIdx];
    if (typeof fam.vendor === 'string' && fam.vendor.trim()) existing.vendor = fam.vendor.trim();
    if (typeof fam.family === 'string' && fam.family.trim()) existing.family = fam.family.trim();
    existing.aliases = mergeAliases(existing.aliases, fam.aliases);
    if (!Array.isArray(existing.versions)) existing.versions = [];
    const verIndex = new Map(existing.versions.map((v, i) => [v.id, i]));
    for (const rawVer of fam.versions) {
      if (!rawVer || typeof rawVer !== 'object' || typeof rawVer.id !== 'string' || !rawVer.id.trim()) continue;
      const ver = clone(rawVer);
      ver.id = ver.id.trim();
      if (!Array.isArray(ver.aliases)) ver.aliases = [];
      if (!Array.isArray(ver.rules)) ver.rules = [];
      const vi = verIndex.get(ver.id);
      if (vi === undefined) {
        existing.versions.push(ver);
        verIndex.set(ver.id, existing.versions.length - 1);
      } else {
        const prev = existing.versions[vi];
        const next = Object.assign({}, prev, ver);
        next.aliases = mergeAliases(prev.aliases, ver.aliases);
        if (prev.expected && ver.expected && typeof prev.expected === 'object' && typeof ver.expected === 'object') {
          next.expected = Object.assign({}, prev.expected, ver.expected);
        }
        existing.versions[vi] = next;
      }
    }
  }
  if (override.familyAliases && typeof override.familyAliases === 'object') {
    out.familyAliases = Object.assign({}, out.familyAliases || {});
    for (const key of Object.keys(override.familyAliases)) {
      out.familyAliases[key] = mergeAliases(out.familyAliases[key], override.familyAliases[key]);
    }
  }
  return out;
}

// ---------- 文本归一化与匹配 ----------

const EMPHASIS_RE = /[*`_~]/g;

/** 统一小写、去 Markdown 强调符、压缩空白，供规则匹配与 excerpt 使用。 */
function normalizeOutput(text) {
  return String(text == null ? '' : text)
    .replace(/\r\n?/g, '\n')
    .replace(EMPHASIS_RE, '')
    .toLowerCase()
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

/** equals 规则比较前再宽松一点：去首尾引号/句号/感叹号与全角标点。 */
function normalizeEquals(text) {
  return normalizeOutput(text)
    .replace(/^[\s"'“”‘’「」]+|[\s"'“”‘’「」]+$/g, '')
    .replace(/[。.!！?？,，;；]+$/g, '')
    .trim();
}

function safeRegex(pattern) {
  try {
    return new RegExp(pattern, 'i');
  } catch {
    return null;
  }
}

function snippet(text, start, end) {
  const max = THRESHOLDS.excerptMax;
  if (!text) return '';
  let from = Math.max(0, start - 24);
  let to = Math.min(text.length, Math.max(end, start) + 40);
  let out = text.slice(from, to).replace(/\s+/g, ' ').trim();
  if (out.length > max) out = out.slice(0, max - 1) + '…';
  return (from > 0 ? '…' : '') + out + (to < text.length ? '…' : '');
}

function valuesOf(value) {
  if (Array.isArray(value)) return value.filter((v) => v !== undefined && v !== null).map(String);
  return [String(value == null ? '' : value)];
}

/**
 * 用一条规则匹配归一化文本。
 * 返回 { matched, excerpt, rule }；rule 为可读的规则描述字符串。
 */
function matchRule(rule, normalized, equalsText) {
  const kind = rule && rule.kind;
  const probeId = rule && rule.probe;
  const value = rule && rule.value;
  const label = `${probeId}:${kind}:${Array.isArray(value) ? value.join('|') : value}`;
  if (!normalized) return { matched: false, excerpt: '', rule: label };
  if (kind === 'regex') {
    for (const pattern of valuesOf(value)) {
      const re = safeRegex(pattern);
      if (!re) continue;
      const m = re.exec(normalized);
      if (m) return { matched: true, excerpt: snippet(normalized, m.index, m.index + m[0].length), rule: label };
    }
    return { matched: false, excerpt: '', rule: label };
  }
  if (kind === 'keywords') {
    for (const kw of valuesOf(value)) {
      const needle = normalizeOutput(kw);
      if (!needle) continue;
      const idx = normalized.indexOf(needle);
      if (idx >= 0) return { matched: true, excerpt: snippet(normalized, idx, idx + needle.length), rule: label };
    }
    return { matched: false, excerpt: '', rule: label };
  }
  if (kind === 'equals') {
    for (const accepted of valuesOf(value)) {
      if (normalizeEquals(accepted) === equalsText) {
        return { matched: true, excerpt: snippet(normalized, 0, normalized.length), rule: label };
      }
    }
    return { matched: false, excerpt: '', rule: label };
  }
  return { matched: false, excerpt: '', rule: label };
}

// ---------- 配置名归一化 ----------

const SUFFIX_DATE_8 = /-\d{8}$/;
const SUFFIX_DATE_DASH = /-\d{4}-\d{2}-\d{2}$/;
const SUFFIX_DATE_SHORT = /-\d{2}-\d{2}$/;
const SUFFIX_NOISE = /-(?:ads|latest|preview|beta|alpha|instruct|chat|turbo)$/;

/** 把任意字符串归一为小写、连字符分隔的 token（用于别名与配置名比较）。 */
function normalizeToken(text) {
  return String(text == null ? '' : text)
    .toLowerCase()
    .replace(/[\s_/\\]+/g, '-')
    .replace(/[^a-z0-9.\u4e00-\u9fff-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** 去掉配置名里常见的渠道/部署后缀（-ads、-latest、日期、-preview、构建号）。 */
function stripConfigSuffixes(token) {
  let out = token;
  for (let i = 0; i < 8; i++) {
    const before = out;
    out = out
      .replace(SUFFIX_DATE_8, '')
      .replace(SUFFIX_DATE_DASH, '')
      .replace(SUFFIX_DATE_SHORT, '')
      .replace(SUFFIX_NOISE, '')
      .replace(/-\d{3}$/, '');
    if (out === before) break;
  }
  return out;
}

/** 取配置名末段：支持 path（a/b/model）、显示名（model · provider · alias）与括号说明。 */
function lastSegment(raw) {
  let text = String(raw == null ? '' : raw).trim();
  if (!text) return '';
  text = text.split('·')[0].trim();
  if (text.includes('/')) {
    const parts = text.split('/').map((s) => s.trim()).filter(Boolean);
    if (parts.length > 0) text = parts[parts.length - 1];
  }
  text = text.replace(/[（(][^）)]*[）)]\s*$/g, '').trim();
  return text;
}

function buildNameIndex(library) {
  const versionIndex = new Map(); // normalized alias -> { family, version, label }
  const versionAliases = [];
  const familyAliases = [];
  const families = library && Array.isArray(library.families) ? library.families : [];
  for (const fam of families) {
    if (!fam || typeof fam.id !== 'string') continue;
    const famAliases = Array.isArray(fam.aliases) ? fam.aliases : [];
    for (const alias of famAliases) {
      const token = normalizeToken(alias);
      if (token) familyAliases.push({ token, family: fam.id });
    }
    const versions = Array.isArray(fam.versions) ? fam.versions : [];
    for (const ver of versions) {
      if (!ver || typeof ver.id !== 'string') continue;
      const entry = { family: fam.id, version: ver.id, label: ver.label || `${fam.family || fam.id} ${ver.id}` };
      const aliases = new Set([ver.id, ...(Array.isArray(ver.aliases) ? ver.aliases : [])]);
      for (const alias of aliases) {
        const token = normalizeToken(alias);
        if (!token) continue;
        if (!versionIndex.has(token)) versionIndex.set(token, entry);
        versionAliases.push({ token, entry });
      }
    }
  }
  versionAliases.sort((a, b) => b.token.length - a.token.length);
  familyAliases.sort((a, b) => b.token.length - a.token.length);
  return { versionIndex, versionAliases, familyAliases };
}

const NAME_INDEX_CACHE = new WeakMap();

function nameIndexFor(library) {
  let idx = NAME_INDEX_CACHE.get(library);
  if (!idx) {
    idx = buildNameIndex(library);
    NAME_INDEX_CACHE.set(library, idx);
  }
  return idx;
}

function isSegmentMatch(haystack, needle) {
  if (!needle) return false;
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at < 0) return false;
    const before = at === 0 ? '-' : haystack[at - 1];
    const afterIdx = at + needle.length;
    const after = afterIdx >= haystack.length ? '-' : haystack[afterIdx];
    if ((before === '-' || !/[a-z0-9]/.test(before)) && (after === '-' || !/[a-z0-9]/.test(after))) return true;
    from = at + 1;
  }
}

/**
 * 从配置名 / 模型 id 归一化出可比较的家族与版本。
 * 例：`demo-gateway/alias/acme/model-v1-ads` → 取末段、去 -ads 等后缀，
 * 再与指纹库别名做整段匹配；未命中返回 null（未知名称不做猜测）。
 * 返回 { family, version, label, raw }；只识别到家族、版本未知时 version 为 null。
 */
export function normalizeConfigName(name, library = LIBRARY) {
  if (typeof name !== 'string') {
    if (name === null || name === undefined) return null;
    name = String(name);
  }
  const raw = name.trim();
  if (!raw) return null;
  const segment = lastSegment(raw);
  if (!segment) return null;
  const baseToken = normalizeToken(segment);
  if (!baseToken) return null;
  // 路由前缀（如 <任意>/alias/<model>）会先被 lastSegment 剥掉；这里再生成候选 token 列表：
  // 去后缀版优先，其次原 token，最后是从各 / 之后截出的尾部（兼容带前缀的模型 id）。
  const parts = segment.split('/').map((s) => normalizeToken(s)).filter(Boolean);
  const candidates = [];
  const add = (token) => {
    if (!token || candidates.includes(token)) return;
    candidates.push(token);
    const stripped = stripConfigSuffixes(token);
    if (stripped && stripped !== token && !candidates.includes(stripped)) candidates.unshift(stripped);
  };
  add(baseToken);
  for (let i = 1; i < parts.length; i++) add(parts.slice(i).join('-'));
  const idx = nameIndexFor(library);
  // 1) 别名精确匹配（优先去后缀后的 token，再试原 token）
  for (const token of candidates) {
    const hit = idx.versionIndex.get(token);
    if (hit) return { family: hit.family, version: hit.version, label: hit.label, raw };
  }
  // 2) 最长别名整段包含匹配（如带 -thinking/-turbo 等后缀的变体名）；要求别名两侧是 token 边界，
  //    避免短别名误吞更长的版本名（基础版别名不应命中带 mini/lite 后缀的变体）。
  let best = null;
  for (const token of candidates) {
    for (const item of idx.versionAliases) {
      if (item.token.length < 4) continue;
      if (!isSegmentMatch(token, item.token)) continue;
      if (!best || item.token.length > best.token.length) best = item;
    }
    if (best) return { family: best.entry.family, version: best.entry.version, label: best.entry.label, raw };
  }
  // 3) 仅家族别名命中：返回家族级结论（version 为 null）
  for (const token of candidates) {
    for (const item of idx.familyAliases) {
      if (item.token.length < 2) continue;
      if (isSegmentMatch(token, item.token)) {
        const fam = (library.families || []).find((f) => f && f.id === item.family);
        return { family: item.family, version: null, label: fam ? fam.family || fam.id : item.family, raw };
      }
    }
  }
  return null;
}

// ---------- 判定 ----------

function versionListOf(library) {
  const out = [];
  const families = library && Array.isArray(library.families) ? library.families : [];
  for (const fam of families) {
    if (!fam || typeof fam.id !== 'string') continue;
    const versions = Array.isArray(fam.versions) ? fam.versions : [];
    for (const ver of versions) {
      if (!ver || typeof ver.id !== 'string') continue;
      out.push({
        family: fam.id,
        vendor: fam.vendor || fam.id,
        familyName: fam.family || fam.id,
        version: ver.id,
        label: ver.label || `${fam.family || fam.id} ${ver.id}`,
        rules: Array.isArray(ver.rules) ? ver.rules : [],
      });
    }
  }
  return out;
}

function probeRoleMap(probes) {
  const map = new Map();
  const list = Array.isArray(probes) ? probes : PROBES;
  for (const probe of list) {
    if (probe && typeof probe.id === 'string') map.set(probe.id, probe);
  }
  return map;
}

// 档位（fail-closed，P0-1 修复）：
//  - high：置信度 >= 0.7 且至少 2 条可区分的行为/格式/拒答类规则命中，且 top 明显领先（分差 >= 0.5 或 1.5 倍）；
//  - medium：置信度 >= 0.55 且 top 与 runnerUp 分差 >= 0.5，或置信度 >= 0.6 且 1.5 倍领先且分差 >= 0.3；
//  - 其余为 low。仅 identity / family / cutoff 等弱规则命中不会走到这里（上层已判 inconclusive）。
function bandOf(confidence, behaviorRuleCount, hasBehaviorHit, scoreMargin, ratio) {
  if (!hasBehaviorHit) return 'low';
  const strongMargin = scoreMargin >= THRESHOLDS.mediumMinMargin || ratio >= THRESHOLDS.mismatchRatio;
  if (confidence >= THRESHOLDS.highConfidence && behaviorRuleCount >= THRESHOLDS.highMinRules && strongMargin) return 'high';
  if (confidence >= THRESHOLDS.mediumConfidence && (scoreMargin >= THRESHOLDS.mediumMinMargin || (confidence >= THRESHOLDS.mediumAltConfidence && ratio >= THRESHOLDS.mismatchRatio && scoreMargin >= THRESHOLDS.mediumAltMargin))) {
    return 'medium';
  }
  return 'low';
}

/** 基础能力/一致性检查：tokenizer/reasoning 等常识题只判「是否答对/异常/拒答」，不计入任何家族得分。 */
function commonCheckAnomalies(library, normalized, equalsText, probeMap) {
  const out = [];
  const expected = library && library.commonExpectations && typeof library.commonExpectations === 'object' ? library.commonExpectations : {};
  for (const probeId of Object.keys(expected)) {
    const text = normalized.get(probeId);
    if (text === undefined) continue;
    const spec = expected[probeId];
    if (!spec || typeof spec !== 'object') continue;
    const probeDef = probeMap.get(probeId);
    if (probeDef && probeDef.role && probeDef.role !== 'common') continue;
    const result = matchRule({ probe: probeId, kind: spec.kind || 'regex', value: spec.value }, text, equalsText.get(probeId) || '');
    if (!result.matched) {
      out.push({
        probeId,
        expected: spec.label || probeId,
        excerpt: snippet(text, 0, Math.min(text.length, 40)),
        reason: 'common-check-failed',
      });
    }
  }
  return out;
}

function emptyVerdict(claimed, evidence, reason, commonChecks) {
  return {
    top: null,
    candidates: [],
    matchesConfig: 'unknown',
    claimed,
    evidence: evidence || [],
    commonChecks: commonChecks || [],
    inconclusive: true,
    reason: reason || 'insufficient-evidence',
    disclaimer: DISCLAIMER,
  };
}

/**
 * 指纹判定主函数。
 * 输入：{ configName?, configId?, probeOutputs: { [probeId]: string }, probeStatus?: { [probeId]: 'ok'|'error'|'timeout'|'skipped' } }
 * 输出：{ top, candidates(Top 3), matchesConfig: match|mismatch|unknown, claimed, evidence, inconclusive, disclaimer }
 * 判定步骤：
 *  1. 统计有效探针；失败/空文本占比 > 50% → 无法判定（fail-closed，失败绝不算通过）。
 *  2. 每个版本 × 规则匹配（regex/keywords/equals，大小写不敏感），同版本跨探针累加权重。
 *  3. confidence = top / (top + runnerUp + smoothing)，档位 high/medium/low；
 *     只有 weak 探针（identity/family/cutoff 等非行为类）命中 → 证据不足、无法判定。
 *  4. 与配置名比对：claimed 与 top 同家族同版本 → match；不同 → mismatch；
 *     claimed 为空、inconclusive 或置信度为 low（低于「中」）→ unknown。
 */
export function verdictOf(input = {}, options = {}) {
  const library = options.library || (input && input.library) || LIBRARY;
  const probes = options.probes || (input && input.probes) || PROBES;
  const probeMap = probeRoleMap(probes);
  const configName = input && (input.configName ?? input.configId ?? null);
  let claimed = null;
  if (typeof configName === 'string' && configName.trim()) {
    claimed = normalizeConfigName(configName, library);
    if (!claimed && input && typeof input.configId === 'string' && input.configId !== configName) {
      claimed = normalizeConfigName(input.configId, library);
    }
    if (!claimed && typeof configName === 'string' && configName.includes('/')) {
      // 配置名是未知显示名时，再尝试同条目的 id 末段（如 provider/alias 形式）
      const seg = lastSegment(configName);
      if (seg) claimed = normalizeConfigName(seg, library);
    }
  } else if (input && typeof input.configId === 'string' && input.configId.trim()) {
    claimed = normalizeConfigName(input.configId, library);
  }

  const outputs = input && input.probeOutputs && typeof input.probeOutputs === 'object' ? input.probeOutputs : {};
  const statuses = input && input.probeStatus && typeof input.probeStatus === 'object' ? input.probeStatus : {};
  const considered = new Set([...Object.keys(outputs), ...Object.keys(statuses)]);
  if (considered.size === 0) return emptyVerdict(claimed, [], 'no-probes');

  const normalized = new Map(); // probeId -> normalized text (only ok & non-empty)
  let failed = 0;
  for (const probeId of considered) {
    const rawText = outputs[probeId];
    const text = normalizeOutput(rawText);
    const status = statuses[probeId] !== undefined ? String(statuses[probeId]).toLowerCase() : (text ? 'ok' : 'error');
    if (!STATUS_OK.has(status) || !text) {
      failed += 1;
      continue;
    }
    normalized.set(probeId, text);
  }
  if (normalized.size === 0) return emptyVerdict(claimed, [], 'all-probes-failed');
  if (failed / considered.size > THRESHOLDS.maxFailedRatio) return emptyVerdict(claimed, [], 'too-many-failed-probes');

  const equalsText = new Map();
  for (const [probeId, text] of normalized) equalsText.set(probeId, normalizeEquals(outputs[probeId]));
  // 基础能力/一致性检查：只记录 tokenizer/reasoning 等常识题是否异常（答错/拒答/格式异常），不计分。
  const commonChecks = commonCheckAnomalies(library, normalized, equalsText, probeMap);

  const scored = [];
  for (const item of versionListOf(library)) {
    let score = 0;
    let behaviorScore = 0;
    let behaviorRules = 0;
    const hits = [];
    const misses = [];
    for (const rule of item.rules) {
      if (!rule || typeof rule.probe !== 'string') continue;
      const text = normalized.get(rule.probe);
      if (text === undefined) continue; // 未运行/失败的探针不参与该规则，也不产生负分
      const weight = Number.isFinite(Number(rule.weight)) ? Number(rule.weight) : 0;
      const probeDef = probeMap.get(rule.probe);
      const role = probeDef && probeDef.role ? probeDef.role : 'behavior';
      // 常识题（role=common）或 0 权重规则永不参与任何家族计分（即使自定义库写了这类规则）。
      if (role === 'common' || weight <= 0) continue;
      const result = matchRule(rule, text, equalsText.get(rule.probe) || '');
      if (result.matched) {
        const isWeak = role === 'identity' || role === 'auxiliary';
        score += weight;
        if (!isWeak) {
          behaviorScore += weight;
          behaviorRules += 1;
        }
        hits.push({
          probeId: rule.probe,
          rule: result.rule,
          weight,
          matched: true,
          excerpt: result.excerpt,
          role,
          family: item.family,
          version: item.version,
        });
      } else {
        misses.push({ probeId: rule.probe, rule: result.rule, weight, matched: false, excerpt: '' });
      }
    }
    if (score > 0) {
      scored.push({
        family: item.family,
        vendor: item.vendor,
        familyName: item.familyName,
        version: item.version,
        label: item.label,
        score: round4(score),
        behaviorScore: round4(behaviorScore),
        behaviorRules,
        matchedRules: hits.length,
        hits,
        misses,
      });
    }
  }

  if (scored.length === 0) return emptyVerdict(claimed, [], 'no-rule-matched', commonChecks);

  scored.sort((a, b) => b.score - a.score || b.matchedRules - a.matchedRules || a.family.localeCompare(b.family) || a.version.localeCompare(b.version));

  // 证据：所有版本命中项（按权重降序），再附 top 候选未命中的规则，便于解释「为什么不是别的/缺了什么」。
  const matchedEvidence = scored
    .flatMap((s) => s.hits)
    .sort((a, b) => b.weight - a.weight || a.probeId.localeCompare(b.probeId));

  // 未知配置名（claimed 为空）：不输出 top 结论（避免 UI 展示「更像 X」），但保留命中证据供排查。
  // 见 QA P0-1：claimed===null 时直接 inconclusive / top:null / matchesConfig:'unknown'。
  if (!claimed) return emptyVerdict(null, matchedEvidence, 'unknown-config', commonChecks);

  // 仅弱探针（身份自述/家族/截止年份等）命中，或 top 分低于阈值 → 证据不足。
  const best = scored[0];
  const hasBehaviorHit = best.behaviorScore > 0;
  if (!hasBehaviorHit || best.score < THRESHOLDS.minTopScore) {
    const weakEvidence = scored.flatMap((s) => s.hits).filter((h) => h.matched);
    return emptyVerdict(claimed, weakEvidence, hasBehaviorHit ? 'weak-score' : 'weak-probe-only', commonChecks);
  }

  const runnerUp = scored.length > 1 ? scored[1].score : 0;
  const scoreMargin = round4(best.score - runnerUp);
  const ratio = runnerUp > 0 ? best.score / runnerUp : Number.POSITIVE_INFINITY;
  const rawConfidence = best.score / (best.score + runnerUp + THRESHOLDS.smoothing);
  // 四舍五入到 4 位后再判档，避免浮点误差卡在边界。
  const confidence = round4(Math.min(1, rawConfidence));
  const band = bandOf(confidence, best.behaviorRules, hasBehaviorHit, scoreMargin, ratio);

  const toCandidate = (s, conf, candMargin, candRatio) => ({
    family: s.family,
    vendor: s.vendor,
    familyName: s.familyName,
    version: s.version,
    label: s.label,
    score: s.score,
    confidence: conf,
    band: bandOf(conf, s.behaviorRules, s.behaviorScore > 0, candMargin, candRatio),
    matchedRules: s.matchedRules,
    behaviorRules: s.behaviorRules,
  });

  const topSlice = scored.slice(0, THRESHOLDS.topCandidates);
  const candidates = topSlice.map((s, i) => {
    if (i === 0) return toCandidate(s, confidence, scoreMargin, ratio);
    const next = i + 1 < topSlice.length ? topSlice[i + 1].score : 0;
    const candMargin = round4(s.score - next);
    const candRatio = next > 0 ? s.score / next : Number.POSITIVE_INFINITY;
    const conf = round4(Math.min(1, s.score / (best.score + s.score + THRESHOLDS.smoothing)));
    return toCandidate(s, conf, candMargin, candRatio);
  });

  const top = candidates[0];
  const missEvidence = best.misses.map((m) => ({ ...m }));
  const evidence = [...matchedEvidence, ...missEvidence];

  // mismatch 严格门槛（QA P0-1 + fpqa2 N-1/N-2）：claimed 非空、band ∈ {high, medium}、
  // 至少 2 条可区分的行为规则命中（behaviorRules >= mismatchMinRules，单条拒答/策略规则不得判不一致），
  // 且 confidence >= 0.6 并且（top.score >= runnerUp * 1.5 或 top.score - runnerUp >= 0.8）。
  // 不满足时一律 unknown（fail-closed，宁可说无法判定也不给假阳性不一致）。
  const mismatchConfident = best.behaviorRules >= THRESHOLDS.mismatchMinRules
    && confidence >= THRESHOLDS.mismatchMinConfidence
    && (ratio >= THRESHOLDS.mismatchRatio || scoreMargin >= THRESHOLDS.mismatchMargin);

  let matchesConfig = 'unknown';
  if (band === 'low') {
    matchesConfig = 'unknown';
  } else if (claimed.family === top.family && claimed.version !== null && claimed.version === top.version) {
    matchesConfig = 'match';
  } else if (claimed.family === top.family && claimed.version === null) {
    // 只识别到家族、版本未知（如未收录的变体名）：无法确认版本，保守回退 unknown。
    matchesConfig = 'unknown';
  } else if (mismatchConfident) {
    matchesConfig = 'mismatch';
  } else {
    matchesConfig = 'unknown';
  }

  return {
    top,
    candidates,
    matchesConfig,
    claimed,
    evidence,
    commonChecks,
    inconclusive: false,
    reason: null,
    disclaimer: DISCLAIMER,
  };
}

function round4(n) {
  return Math.round((Number(n) + Number.EPSILON) * 10000) / 10000;
}

/**
 * 汇总一批判定结果（供 UI/报告使用）。
 * 接受 verdict 数组，或带 { verdict, status } 的结果行数组。
 * 口径与前端 resultStateOf 一致（QA P2-1）：
 *  - 仅 status 为 error / failed / skipped 计 failed（失败永不计入一致）；
 *  - status 为 done（或未给 status）但没有 verdict → 计 unknown（不是失败）；
 *  - inconclusive / matchesConfig 非 match|mismatch → unknown。
 */
export function summarizeVerdicts(results) {
  const list = Array.isArray(results) ? results : [];
  const out = { total: list.length, match: 0, mismatch: 0, unknown: 0, failed: 0 };
  for (const row of list) {
    const isRow = row && typeof row === 'object' && ('verdict' in row || 'status' in row || 'probes' in row);
    const verdict = isRow ? row.verdict : row;
    const status = isRow && row.status ? String(row.status).toLowerCase() : '';
    if (status === 'error' || status === 'failed' || status === 'skipped') {
      out.failed += 1;
      continue;
    }
    if (!verdict || typeof verdict !== 'object') {
      // done 无 verdict（或 pending/running 未出结论）：无法判定，不计失败。
      out.unknown += 1;
      continue;
    }
    const m = verdict.matchesConfig;
    if (verdict.inconclusive || m === 'unknown' || m === undefined || m === null) out.unknown += 1;
    else if (m === 'match') out.match += 1;
    else if (m === 'mismatch') out.mismatch += 1;
    else out.unknown += 1;
  }
  return out;
}

export default {
  PROBES,
  PROBES_VERSION,
  LIBRARY,
  LIBRARY_VERSION,
  DISCLAIMER,
  THRESHOLDS,
  DEFAULT_PROBE_IDS,
  loadProbes,
  loadLibrary,
  defaultProbeIds,
  countLibraryModels,
  countLibraryFamilies,
  librarySummary,
  mergeLibrary,
  normalizeConfigName,
  verdictOf,
  summarizeVerdicts,
};
