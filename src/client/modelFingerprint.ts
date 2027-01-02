/**
 * 模型指纹测试（对话输入栏入口）的纯逻辑：目录整理、默认勾选、成本估算、四态判定、摘要、报告格式化/导出。
 * 见 docs/requirements/270102-mf7x2a-model-fingerprint-test.md（产品决策 §4–§9、方案 §1/§5）。
 *
 * 不依赖 React / 浏览器：node 可直接导入做单测；组件只调用这里的函数，避免在 TSX 里散落判定规则与文案。
 * 通用性：不按插件名 / provider id / 模型 id / 窗口名写死任何特判；source 只认后端返回的四类约定值
 * （capy / cuko / magpie / external），未知 source 一律按外部 provider 处理（不默认勾选、标注外部计费）。
 */

export const DEFAULT_SELECTION_LIMIT = 12;
export const FAST_PROBE_LIMIT = 3;
export const POLL_MS = 900;
export const MAX_CANDIDATES = 3;

export const SOURCE_LABELS: Record<string, string> = {
  capy: 'capy',
  cuko: 'Cuko 网关',
  magpie: 'Magpie',
  external: '外部',
};

export const PLUGIN_SOURCES = ['capy', 'cuko', 'magpie'];

export const TOOLTIP_TEXT = '模型指纹测试：看看你配置的模型到底是什么（会消耗少量额度）';
export const PANEL_SUBTITLE = '基于模型的自我描述与答题习惯，判断它更像哪家模型。结果仅供参考，不能当作鉴定证书。';
export const DISCLAIMER = '指纹测试基于模型自述与行为特征：模型可能自称错误名称，代理可能套壳或临时切换后端，系统提示词、采样随机性与版本更新都会影响结果。结论仅供参考，不构成对任何服务商的指控；请结合复测与原始证据判断。';
export const UNKNOWN_TEXT = '证据不足，无法判断。可能是模型自称不稳定、被截断或响应异常，建议复测。';
export const MISMATCH_HINT = '可能原因：代理套壳、官方风控路由、版本更新或人设提示。建议复测、换时段再测，或展开证据查看原文。';
export const FAILED_FALLBACK_REASON = '未知原因';
export const SKIPPED_TEXT = '已取消，未完成测试';

/** 四态 + 运行中的临时态（pending 只用于进度/结果占位，不计入四态统计）。 */
export type ResultState = 'match' | 'mismatch' | 'unknown' | 'failed' | 'pending';

export const STATE_LABELS: Record<string, string> = {
  match: '一致',
  mismatch: '不一致',
  unknown: '无法判定',
  failed: '测试失败',
  pending: '等待测试',
};

export function isPluginSource(source: any): boolean {
  return PLUGIN_SOURCES.indexOf(String(source || '')) >= 0;
}

export function sourceLabel(source: any): string {
  const key = String(source || '');
  return SOURCE_LABELS[key] || SOURCE_LABELS.external;
}

export function targetKey(provider: any, model: any): string {
  return String(provider == null ? '' : provider) + '\u001f' + String(model == null ? '' : model);
}

/** 结果/分组条目的展示名：优先 providerName / modelName，缺失时回退 id。 */
export function targetLabel(entry: any): string {
  const e = entry || {};
  const provider = String(e.providerName || e.provider || '').trim();
  const model = String(e.modelName || e.model || '').trim();
  if (provider && model) return provider + ' / ' + model;
  return provider || model || '未知模型';
}

export function configNameOf(result: any): string {
  const r = result || {};
  return String(r.modelName || r.model || '未知模型');
}

export function providerNameOf(result: any): string {
  const r = result || {};
  return String(r.providerName || r.provider || '');
}

/** 把后端 catalog 的 providers 整理成统一结构；非法/缺失字段做兜底，不抛错。 */
export function normalizeProviders(providers: any): any[] {
  const list = Array.isArray(providers) ? providers : [];
  const out: any[] = [];
  const seenGroups = new Set<string>();
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const id = String(raw.id == null ? '' : raw.id);
    if (!id || seenGroups.has(id)) continue;
    seenGroups.add(id);
    const source = isPluginSource(raw.source) ? String(raw.source) : 'external';
    const modelsRaw = Array.isArray(raw.models) ? raw.models : [];
    const models: any[] = [];
    const seenModels = new Set<string>();
    for (const m of modelsRaw) {
      if (!m || typeof m !== 'object') continue;
      const modelId = String(m.id == null ? '' : m.id);
      if (!modelId || seenModels.has(modelId)) continue;
      seenModels.add(modelId);
      const testable = m.testable === true;
      models.push({
        provider: id,
        providerName: String(raw.name || id),
        source,
        sourceLabel: sourceLabel(source),
        external: source === 'external',
        model: modelId,
        modelName: String(m.name || modelId),
        testable,
        reason: testable ? '' : String(m.reason || '当前不可测'),
        key: targetKey(id, modelId),
      });
    }
    out.push({
      id,
      name: String(raw.name || id),
      source,
      sourceLabel: sourceLabel(source),
      external: source === 'external',
      models,
    });
  }
  return out;
}

/**
 * 按来源分组：本插件路由（capy / cuko / magpie）在前，外部 provider 在后；组内保持后端返回顺序。
 * 返回 { pluginGroups, externalGroups, groups, totalModels, testableCount, pluginTestableCount, externalTestableCount }。
 */
export function groupCatalog(providers: any): any {
  const normalized = normalizeProviders(providers);
  const pluginGroups = normalized.filter((g) => !g.external);
  const externalGroups = normalized.filter((g) => g.external);
  const groups = pluginGroups.concat(externalGroups);
  let totalModels = 0;
  let testableCount = 0;
  let pluginTestableCount = 0;
  let externalTestableCount = 0;
  for (const g of groups) {
    for (const m of g.models) {
      totalModels += 1;
      if (m.testable) {
        testableCount += 1;
        if (g.external) externalTestableCount += 1;
        else pluginTestableCount += 1;
      }
    }
  }
  return { pluginGroups, externalGroups, groups, totalModels, testableCount, pluginTestableCount, externalTestableCount };
}

/** 把后端 catalog 响应整理成稳定结构；ok:false 时保留 error，便于 UI 给重试。 */
export function normalizeCatalog(raw: any): any {
  const r = raw && typeof raw === 'object' ? raw : {};
  const probesRaw = Array.isArray(r.probes) ? r.probes : [];
  const probes: any[] = [];
  const seen = new Set<string>();
  for (const p of probesRaw) {
    if (!p || typeof p !== 'object') continue;
    const id = String(p.id == null ? '' : p.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    probes.push({ id, title: String(p.title || id), chars: Number(p.chars) || 0, isDefault: p.default === true });
  }
  const lib = r.library && typeof r.library === 'object' ? r.library : {};
  const probesVersion = String(r.probesVersion || lib.probesVersion || '').trim();
  return {
    ok: r.ok === true,
    error: r.error ? String(r.error) : '',
    providers: normalizeProviders(r.providers),
    probes,
    probesVersion,
    library: {
      version: String(lib.version || r.libraryVersion || '未知'),
      models: Number(lib.models) || 0,
      families: Number(lib.families) || 0,
      probesVersion,
    },
  };
}

/**
 * 默认勾选：本插件路由（capy/cuko/magpie）中 testable 的模型，按目录顺序取前 limit 个；
 * 本插件路由没有可测模型时回退到外部可测模型（同样封顶 limit）；全无可测时 keys 为空。
 * 外部 provider 不默认勾选；不可测项不默认勾选。
 */
export function defaultSelection(providers: any, limit: number = DEFAULT_SELECTION_LIMIT): any {
  const cap = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : DEFAULT_SELECTION_LIMIT;
  const grouped = groupCatalog(providers);
  const pluginTestable: any[] = [];
  const externalTestable: any[] = [];
  for (const g of grouped.groups) {
    for (const m of g.models) {
      if (!m.testable) continue;
      if (g.external) externalTestable.push(m);
      else pluginTestable.push(m);
    }
  }
  let pool = pluginTestable;
  let usedFallback = false;
  if (pool.length === 0 && externalTestable.length > 0) {
    pool = externalTestable;
    usedFallback = true;
  }
  const keys = pool.slice(0, cap).map((m) => m.key);
  return {
    keys,
    limited: pool.length > cap,
    usedFallback,
    limit: cap,
    pluginTestable: pluginTestable.length,
    externalTestable: externalTestable.length,
    totalTestable: pluginTestable.length + externalTestable.length,
  };
}

/** 按已选 key 集合取回 targets（保持目录顺序）；每项含 provider/model 与展示名。 */
export function selectedTargets(providers: any, keys: any): any[] {
  const keySet = keys instanceof Set ? keys : new Set(Array.isArray(keys) ? keys : []);
  const grouped = groupCatalog(providers);
  const out: any[] = [];
  for (const g of grouped.groups) {
    for (const m of g.models) {
      if (keySet.has(m.key)) out.push(m);
    }
  }
  return out;
}

/** 当前勾选里是否含外部 provider（用于成本提示/计费提醒）。 */
export function selectedHasExternal(providers: any, keys: any): boolean {
  return selectedTargets(providers, keys).some((t) => t.external);
}

/** 成本估算：模型数 × 每模型探针数；参数可以是数组或数字，便于组件与测试共用。 */
export function estimatedRequests(selected: any, probes: any): number {
  const modelCount = typeof selected === 'number' ? selected : Array.isArray(selected) ? selected.length : Number(selected && selected.length) || 0;
  const probeCount = typeof probes === 'number' ? probes : Array.isArray(probes) ? probes.length : 0;
  return Math.max(0, Math.floor(modelCount)) * Math.max(0, Math.floor(probeCount));
}

/** 快速版默认探针：优先后端标记 default:true 的（最多 3 个），否则取前 3 个；完整版取全部探针。 */
export function probeIdsForMode(probes: any, mode: any): string[] {
  const list = Array.isArray(probes) ? probes : [];
  const ids = list.map((p) => String(p && p.id != null ? p.id : '')).filter(Boolean);
  if (String(mode || '') === 'full') return ids;
  const defaults = list.filter((p) => p && p.isDefault === true).map((p) => String(p.id));
  const picked = defaults.length > 0 ? defaults : ids;
  return picked.slice(0, FAST_PROBE_LIMIT);
}

/** 完整版探针数兜底：与后端内置 7 个探针（PROBES）同步；仅目录尚未返回探针时用于成本预估。 */
export const FULL_PROBE_FALLBACK = 7;

/** 成本预估用的每模型探针数：目录没给探针时按档位兜底（快速 3 / 完整 7）。 */
export function probeCountForMode(probes: any, mode: any): number {
  const ids = probeIdsForMode(probes, mode);
  if (ids.length > 0) return ids.length;
  return String(mode || '') === 'full' ? FULL_PROBE_FALLBACK : FAST_PROBE_LIMIT;
}

export function probeTitleOf(probes: any, id: any): string {
  const list = Array.isArray(probes) ? probes : [];
  const hit = list.find((p) => p && String(p.id) === String(id));
  return hit ? String(hit.title || hit.id) : String(id == null ? '' : id);
}

export function describeProbeIds(probes: any, ids: any): string {
  const list = Array.isArray(ids) ? ids : [];
  return list.map((id) => probeTitleOf(probes, id)).filter(Boolean).join('、');
}

/** 成本提示条文案（产品决策 §4 固定口吻）。 */
export function costSummaryText(modelCount: number, requestCount: number): string {
  const n = Math.max(0, Math.floor(Number(modelCount) || 0));
  const m = Math.max(0, Math.floor(Number(requestCount) || 0));
  return '将测试 ' + n + ' 个模型，发送约 ' + m + ' 个小请求；每个模型只回答几十个字，消耗很少额度。不会发送你的对话或文件。外部 provider 按其计费规则消耗额度。';
}

export function selectionLimitNote(limit: number = DEFAULT_SELECTION_LIMIT): string {
  return '已选前 ' + limit + ' 个，可手动调整';
}

/** 按搜索词过滤分组（匹配模型名 / 模型 id / provider 名 / provider id，不区分大小写）；空查询原样返回。 */
export function filterGroups(groups: any, query: any): any[] {
  const list = Array.isArray(groups) ? groups : [];
  const q = String(query == null ? '' : query).trim().toLowerCase();
  if (!q) return list;
  const out: any[] = [];
  for (const g of list) {
    const providerHit = String(g.name || '').toLowerCase().includes(q) || String(g.id || '').toLowerCase().includes(q);
    const models = (Array.isArray(g.models) ? g.models : []).filter((m: any) => providerHit
      || String(m.modelName || '').toLowerCase().includes(q)
      || String(m.model || '').toLowerCase().includes(q));
    if (models.length > 0) out.push({ ...g, models });
  }
  return out;
}

/** 某组可测模型在已选集合里的状态：全选 / 部分选 / 未选。 */
export function groupSelectionState(group: any, keys: any): any {
  const keySet = keys instanceof Set ? keys : new Set(Array.isArray(keys) ? keys : []);
  const models = Array.isArray(group && group.models) ? group.models : [];
  const testable = models.filter((m: any) => m.testable);
  const selected = testable.filter((m: any) => keySet.has(m.key));
  return {
    testableKeys: testable.map((m: any) => m.key),
    total: testable.length,
    selected: selected.length,
    allSelected: testable.length > 0 && selected.length === testable.length,
    someSelected: selected.length > 0 && selected.length < testable.length,
  };
}

/** 后端错误信息抽取：优先 error 字段，其次 Error.message，最后回退文案；截断过长错误。 */
export function extractErrorMessage(data: any, fallback: string = '操作失败'): string {
  let text = '';
  if (data && typeof data === 'object') {
    if (typeof data.error === 'string' && data.error.trim()) text = data.error.trim();
    else if (typeof data.message === 'string' && data.message.trim()) text = data.message.trim();
  } else if (typeof data === 'string' && data.trim()) {
    text = data.trim();
  }
  if (!text) text = String(fallback || '操作失败');
  return text.length > 240 ? text.slice(0, 240) + '…' : text;
}

export function confidenceBandLabel(band: any): string {
  const b = String(band || '');
  if (b === 'high') return '高';
  if (b === 'medium') return '中';
  if (b === 'low') return '低';
  return '未知';
}

export function confidenceWord(band: any): string {
  const b = String(band || '');
  if (b === 'high') return '高置信度';
  if (b === 'medium') return '中等置信度';
  if (b === 'low') return '低置信度';
  return '置信度未知';
}

/**
 * 四态判定（fail-closed）：
 *  - status error / skipped / failed → failed（测试失败，绝不计入一致）；
 *  - status pending / running → pending（运行中占位，不计入四态统计）；
 *  - status done 且无 verdict（或 verdict 不完整/低置信度/matchesConfig 非 match/mismatch）→ unknown；
 *  - verdict 缺失 / inconclusive / top 缺失 / 置信度低 / matchesConfig 非 match/mismatch → unknown（无法判定）；
 *  - matchesConfig mismatch → mismatch；match → match。
 * 口径与后端 summarizeVerdicts 对齐：仅 status error / skipped / failed 计 failed，done 且无 verdict 计 unknown。
 */
export function resultStateOf(result: any): any {
  const r = result && typeof result === 'object' ? result : {};
  const status = String(r.status || '').toLowerCase();
  if (status === 'error' || status === 'skipped' || status === 'failed') return { state: 'failed' as ResultState, label: STATE_LABELS.failed };
  if (status === 'pending' || status === 'running') return { state: 'pending' as ResultState, label: status === 'running' ? '测试中' : STATE_LABELS.pending };
  const v = r.verdict;
  if (!v || typeof v !== 'object') return { state: 'unknown' as ResultState, label: STATE_LABELS.unknown };
  if (v.inconclusive === true) return { state: 'unknown' as ResultState, label: STATE_LABELS.unknown };
  const top = v.top || null;
  if (!top) return { state: 'unknown' as ResultState, label: STATE_LABELS.unknown };
  if (String(top.band || '') === 'low') return { state: 'unknown' as ResultState, label: STATE_LABELS.unknown };
  const matches = String(v.matchesConfig || 'unknown');
  if (matches === 'mismatch') return { state: 'mismatch' as ResultState, label: STATE_LABELS.mismatch };
  if (matches === 'match') return { state: 'match' as ResultState, label: STATE_LABELS.match };
  return { state: 'unknown' as ResultState, label: STATE_LABELS.unknown };
}

/** 四态统计：match / mismatch / unknown / failed；pending 单列，不计入四态。total 为结果条数。 */
export function summarizeResults(results: any): any {
  const list = Array.isArray(results) ? results : [];
  const summary = { total: list.length, match: 0, mismatch: 0, unknown: 0, failed: 0, pending: 0 };
  for (const r of list) {
    const st = resultStateOf(r).state;
    if (st === 'match') summary.match += 1;
    else if (st === 'mismatch') summary.mismatch += 1;
    else if (st === 'failed') summary.failed += 1;
    else if (st === 'pending') summary.pending += 1;
    else summary.unknown += 1;
  }
  return summary;
}

/** 摘要条文案：N 个模型中：X 个与配置名一致，Y 个不一致，Z 个无法判定，W 个测试失败。 */
export function summaryText(summary: any): string {
  const s = summary || {};
  const total = Number(s.total) || 0;
  const match = Number(s.match) || 0;
  const mismatch = Number(s.mismatch) || 0;
  const unknown = Number(s.unknown) || 0;
  const failed = Number(s.failed) || 0;
  return total + ' 个模型中：' + match + ' 个与配置名一致，' + mismatch + ' 个不一致，' + unknown + ' 个无法判定，' + failed + ' 个测试失败';
}

/** 失败原因：优先模型级 error，其次第一个失败探针的 error / 超时；截断过长文本。 */
export function failureReasonOf(result: any): string {
  const r = result && typeof result === 'object' ? result : {};
  if (String(r.status || '').toLowerCase() === 'skipped') return '已取消';
  const direct = String(r.error || '').trim();
  if (direct) return direct.length > 120 ? direct.slice(0, 120) + '…' : direct;
  const probes = Array.isArray(r.probes) ? r.probes : [];
  for (const p of probes) {
    if (!p || p.status === 'ok') continue;
    const err = String(p.error || '').trim();
    if (err) return err.length > 120 ? err.slice(0, 120) + '…' : err;
    if (p.status === 'timeout') return '超时';
  }
  return FAILED_FALLBACK_REASON;
}

/** 候选 Top N：保证 top 在首位，其余按分数降序，最多 limit 个；兼容 candidates 缺失/非数组。 */
export function candidatesOf(verdict: any, limit: number = MAX_CANDIDATES): any[] {
  const v = verdict && typeof verdict === 'object' ? verdict : null;
  if (!v) return [];
  const max = Math.max(1, Math.floor(Number(limit) || MAX_CANDIDATES));
  const raw = Array.isArray(v.candidates) ? v.candidates.filter((c: any) => c && typeof c === 'object') : [];
  const top = v.top && typeof v.top === 'object' ? v.top : null;
  const out: any[] = [];
  const seen = new Set<string>();
  const push = (c: any) => {
    if (!c) return;
    const label = String(c.label || c.version || c.family || '').trim();
    const family = String(c.family || '');
    const version = String(c.version || '');
    const dedupeKey = family + '|' + version + '|' + label;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    out.push({
      label: label || '未知',
      family,
      version,
      band: String(c.band || ''),
      bandLabel: confidenceBandLabel(c.band),
      confidence: Number(c.confidence) || 0,
      score: Number(c.score) || 0,
    });
  };
  if (top) push(top);
  const rest = raw.slice().sort((a: any, b: any) => (Number(b.score) || 0) - (Number(a.score) || 0));
  for (const c of rest) {
    if (out.length >= max) break;
    push(c);
  }
  return out.slice(0, max);
}

export function candidateLabel(candidate: any): string {
  const c = candidate || {};
  const label = String(c.label || c.version || c.family || '未知');
  const band = confidenceWord(c.band);
  return label + '（' + band + '）';
}

/** 报告里的一行候选摘要：更像 X（中等置信度）；其次 Y（低置信度）。 */
export function candidatesSummary(verdict: any): string {
  const list = candidatesOf(verdict, MAX_CANDIDATES);
  if (list.length === 0) return '';
  return list.map((c, i) => (i === 0 ? '更像 ' : '其次 ') + candidateLabel(c)).join('；');
}

/** 证据条目（verdict.evidence 中某个探针命中的规则）。 */
export function evidenceForProbe(verdict: any, probeId: any): any[] {
  const v = verdict && typeof verdict === 'object' ? verdict : null;
  const list = v && Array.isArray(v.evidence) ? v.evidence : [];
  const id = String(probeId == null ? '' : probeId);
  return list.filter((e: any) => e && typeof e === 'object' && String(e.probeId == null ? '' : e.probeId) === id);
}

export function probeStatusLabel(status: any): string {
  const s = String(status || '');
  if (s === 'ok') return '成功';
  if (s === 'timeout') return '超时';
  if (s === 'error') return '失败';
  return s || '未知';
}

/** 原文截断：返回 { text, truncated }；max 为最大字符数（含省略号）。 */
export function truncateText(text: any, max: number = 160): any {
  const s = String(text == null ? '' : text);
  const n = Math.max(8, Math.floor(Number(max) || 160));
  if (s.length <= n) return { text: s, truncated: false };
  return { text: s.slice(0, n - 1) + '…', truncated: true };
}

/** 主结论文案：不一致 →「配置名 A，指纹更像 B（中等置信度）」；无法判定/失败用产品固定文案。 */
export function headlineOf(result: any): string {
  const r = result && typeof result === 'object' ? result : {};
  const st = resultStateOf(r);
  const status = String(r.status || '').toLowerCase();
  if (st.state === 'failed') {
    if (status === 'skipped') return SKIPPED_TEXT;
    return '请求失败（' + failureReasonOf(r) + '），未得出结论';
  }
  if (st.state === 'pending') return status === 'running' ? '正在测试…' : '等待测试…';
  if (st.state === 'unknown') return UNKNOWN_TEXT;
  const top = r.verdict && r.verdict.top ? r.verdict.top : null;
  const target = String((top && (top.label || top.version || top.family)) || '未知');
  const word = confidenceWord(top && top.band);
  const cfg = configNameOf(r);
  if (st.state === 'mismatch') return '配置名 ' + cfg + '，指纹更像 ' + target + '（' + word + '）';
  return '配置名 ' + cfg + '，指纹结论：' + target + '（' + word + '），与配置名一致';
}

/** 不一致时的可能原因 + 复测建议（产品决策：异常 ≠ 掉包）。 */
export function mismatchHintOf(result: any): string {
  return resultStateOf(result).state === 'mismatch' ? MISMATCH_HINT : '';
}

/** 运行进度：{ finished, total, percent, currentLabel, currentRunning }。finished 优先用后端 finished，缺失时按终态计数。 */
export function progressOf(run: any): any {
  const r = run && typeof run === 'object' ? run : {};
  const results = Array.isArray(r.results) ? r.results : [];
  const total = Number(r.total) || results.length || 0;
  const terminal = results.filter((x: any) => x && (x.status === 'done' || x.status === 'error' || x.status === 'skipped' || x.status === 'failed')).length;
  const finishedRaw = typeof r.finished === 'number' && Number.isFinite(r.finished) ? r.finished : terminal;
  const finished = Math.max(0, Math.min(total || finishedRaw, finishedRaw));
  const runningItem = results.find((x: any) => x && x.status === 'running') || null;
  const pendingItem = results.find((x: any) => x && x.status === 'pending') || null;
  const current = runningItem || (String(r.state || '') === 'running' ? pendingItem : null);
  return {
    finished,
    total,
    percent: total > 0 ? Math.round((finished / total) * 100) : 0,
    currentLabel: current ? targetLabel(current) : '',
    currentRunning: !!runningItem,
  };
}

/** 重试失败项：后端 retry 只重跑失败/未完成目标，targets 只含 provider/model。 */
export function retryTargetsOf(run: any): any[] {
  const results = run && Array.isArray(run.results) ? run.results : [];
  const out: any[] = [];
  const seen = new Set<string>();
  for (const r of results) {
    if (!r) continue;
    if (r.status !== 'error' && r.status !== 'skipped' && r.status !== 'failed' && r.status !== 'pending') continue;
    const key = targetKey(r.provider, r.model);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ provider: r.provider, model: r.model });
  }
  return out;
}

/** 时长格式化：<1s 用毫秒，<60s 用秒（1 位小数），否则「X 分 Y 秒」；无效返回空串。 */
export function formatDuration(ms: any): string {
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1000) return Math.round(n) + ' 毫秒';
  if (n < 60000) return (n / 1000).toFixed(1) + ' 秒';
  const totalSec = Math.round(n / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return min + ' 分 ' + String(sec).padStart(2, '0') + ' 秒';
}

/** 用量格式化：兼容 promptTokens/completionTokens、inputTokens/outputTokens、snake_case；缺失返回空串。 */
export function formatUsage(usage: any): string {
  if (!usage || typeof usage !== 'object') return '';
  const pick = (...keys: string[]) => {
    for (const k of keys) {
      const v = Number((usage as any)[k]);
      if (Number.isFinite(v) && v > 0) return v;
    }
    return 0;
  };
  const input = pick('promptTokens', 'inputTokens', 'prompt_tokens', 'input_tokens');
  const output = pick('completionTokens', 'outputTokens', 'completion_tokens', 'output_tokens');
  const total = pick('totalTokens', 'total_tokens') || input + output;
  if (!total && !input && !output) return '';
  const est = usage.estimated === true ? '（估算）' : '';
  const parts: string[] = [];
  if (input) parts.push('输入 ' + input);
  if (output) parts.push('输出 ' + output);
  if (parts.length > 0) return parts.join(' / ') + ' tokens' + est;
  return total + ' tokens' + est;
}

/** 汇总多个结果的 tokens（用于报告元信息）；缺失返回 0。 */
export function totalTokensOf(results: any): number {
  const list = Array.isArray(results) ? results : [];
  let sum = 0;
  for (const r of list) {
    const u = r && r.usage;
    if (!u || typeof u !== 'object') continue;
    const total = Number(u.totalTokens || u.total_tokens);
    const input = Number(u.promptTokens || u.inputTokens || u.prompt_tokens || u.input_tokens) || 0;
    const output = Number(u.completionTokens || u.outputTokens || u.completion_tokens || u.output_tokens) || 0;
    sum += Number.isFinite(total) && total > 0 ? total : input + output;
  }
  return sum;
}

/** 本地时间 YYYY-MM-DD HH:mm:ss；接受 ISO 字符串或毫秒数；无效返回空串。 */
export function formatTime(value: any): string {
  if (value == null || value === '') return '';
  const d = typeof value === 'number' ? new Date(value) : new Date(String(value));
  if (!Number.isFinite(d.getTime()) || d.getFullYear() >= 9000) return '';
  const p = (x: number) => String(x).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

/** 报告文件名：model-fingerprint-<runId 或 时间>.json（去掉不安全字符）。 */
export function reportFileStem(runId: any, now: any): string {
  const id = String(runId || '').replace(/[^A-Za-z0-9_-]/g, '');
  if (id) return 'model-fingerprint-' + id;
  const d = now ? new Date(now) : new Date();
  const p = (x: number) => String(x).padStart(2, '0');
  return 'model-fingerprint-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

/** 从 catalog 或 run 兼容读取探针套件版本：catalog.probesVersion → run.probesVersion → catalog.library.probesVersion；缺省空串。 */
export function probesVersionOf(catalog: any, run: any): string {
  const cat = catalog && typeof catalog === 'object' ? catalog : {};
  const r = run && typeof run === 'object' ? run : {};
  const lib = cat.library && typeof cat.library === 'object' ? cat.library : {};
  return String(cat.probesVersion || r.probesVersion || lib.probesVersion || '').trim();
}

/** 从 catalog 或 run 兼容读取指纹库版本：catalog.library.version → run.libraryVersion → run.library.version；缺省或「未知」返回空串。 */
export function libraryVersionOf(catalog: any, run: any): string {
  const cat = catalog && typeof catalog === 'object' ? catalog : {};
  const r = run && typeof run === 'object' ? run : {};
  const lib = cat.library && typeof cat.library === 'object' ? cat.library : {};
  const runLib = r.library && typeof r.library === 'object' ? r.library : {};
  const raw = String(lib.version || r.libraryVersion || runLib.version || '').trim();
  return raw && raw !== '未知' ? raw : '';
}

/**
 * 由运行结果与目录组装报告对象（纯数据）：时间、指纹库版本、探针套件版本与探针列表、每模型结论/证据、摘要、免责声明。
 * 不包含任何 API Key / Token / 账号标识；results 原样保留（只有模型名、结论、探针回答原文）。
 */
export function buildReport(run: any, catalog: any, options: any = {}): any {
  const r = run && typeof run === 'object' ? run : {};
  const cat = catalog && typeof catalog === 'object' ? catalog : {};
  const results = Array.isArray(r.results) ? r.results : [];
  const probes = Array.isArray(cat.probes) ? cat.probes : [];
  const lib = cat.library && typeof cat.library === 'object' ? cat.library : {};
  const probeIds = Array.isArray(options.probeIds) && options.probeIds.length > 0
    ? options.probeIds.slice()
    : Array.isArray(r.probeIds) && r.probeIds.length > 0
      ? r.probeIds.slice()
      : probeIdsForMode(probes, options.mode || 'fast');
  const probeList = probeIds.length > 0
    ? probeIds.map((id: any) => ({ id: String(id), title: probeTitleOf(probes, id) }))
    : probes.map((p: any) => ({ id: String(p.id), title: String(p.title || p.id) }));
  const now = options.now != null ? new Date(options.now) : new Date();
  return {
    schema: 'cuckoo.model-fingerprint.report.v1',
    title: '模型指纹测试报告',
    runId: String(r.runId || options.runId || ''),
    state: String(r.state || 'done'),
    startedAt: r.startedAt ? String(r.startedAt) : '',
    finishedAt: r.finishedAt ? String(r.finishedAt) : '',
    generatedAt: now.toISOString(),
    probesVersion: probesVersionOf(cat, r),
    libraryVersion: libraryVersionOf(cat, r),
    library: { version: libraryVersionOf(cat, r) || '未知', models: Number(lib.models) || 0, families: Number(lib.families) || 0 },
    probes: probeList,
    results,
    summary: summarizeResults(results),
    disclaimer: DISCLAIMER,
  };
}

/** 报告里每个模型的一行结论 + 证据摘要。 */
export function reportResultLines(result: any, probes: any): string[] {
  const r = result && typeof result === 'object' ? result : {};
  const st = resultStateOf(r);
  const lines: string[] = [];
  lines.push(headlineOf(r));
  const hint = mismatchHintOf(r);
  if (hint) lines.push('可能原因：' + hint.replace(/^可能原因：/, ''));
  const cand = candidatesSummary(r.verdict);
  if (cand) lines.push('候选：' + cand);
  const meta: string[] = [];
  if (r.ms != null && Number.isFinite(Number(r.ms))) meta.push('耗时 ' + formatDuration(r.ms));
  const usage = formatUsage(r.usage);
  if (usage) meta.push('用量 ' + usage);
  if (meta.length > 0) lines.push(meta.join('；'));
  const probeList = Array.isArray(r.probes) ? r.probes : [];
  if (probeList.length > 0) {
    lines.push('证据：');
    for (const p of probeList) {
      if (!p) continue;
      const title = probeTitleOf(probes, p.id);
      const head = '  - ' + title + '（' + probeStatusLabel(p.status) + (p.ms != null ? '，' + formatDuration(p.ms) : '') + '）';
      const rules = evidenceForProbe(r.verdict, p.id);
      const ruleText = rules.map((e: any) => (e.rule || '规则') + '（权重 ' + (e.weight != null ? e.weight : '—') + '，' + (e.matched ? '命中' : '未命中') + '）').join('、');
      const excerpt = rules.map((e: any) => String(e.excerpt || '').trim()).filter(Boolean).join(' / ');
      // 原文可能多行：折成单行再放进 Markdown 列表项，避免续行破坏列表结构。
      const flat = String(p.text == null ? '' : p.text).replace(/\s+/g, ' ').trim();
      const text = truncateText(flat, 240).text;
      const bits: string[] = [];
      if (ruleText) bits.push('规则：' + ruleText);
      if (excerpt) bits.push('片段：' + excerpt);
      if (text) bits.push('原文：' + text);
      if (p.error) bits.push('错误：' + String(p.error));
      if (bits.length === 0) bits.push(p.status === 'ok' ? '空响应' : '无有效证据');
      lines.push(head + ' ' + bits.join('；'));
    }
  } else if (r.status === 'error' || r.status === 'skipped') {
    lines.push('证据：无（' + failureReasonOf(r) + '）');
  }
  if (st.state === 'pending') lines.push('尚未完成测试。');
  return lines;
}

/**
 * 复制报告用的 Markdown：含测试时间、指纹库版本、探针套件版本与列表、每模型一行结论 + 证据摘要 + 免责声明。
 * 不包含 API Key / Token / 账号标识。
 */
export function formatReportMarkdown(report: any): string {
  const rep = report && typeof report === 'object' ? report : {};
  const results = Array.isArray(rep.results) ? rep.results : [];
  const probes = Array.isArray(rep.probes) ? rep.probes : [];
  const lib = rep.library && typeof rep.library === 'object' ? rep.library : {};
  const probesVersion = String(rep.probesVersion || lib.probesVersion || '').trim();
  const libraryVersionRaw = String(rep.libraryVersion || lib.version || '').trim();
  const libraryVersion = libraryVersionRaw && libraryVersionRaw !== '未知' ? libraryVersionRaw : '';
  const lines: string[] = [];
  lines.push('# ' + (rep.title || '模型指纹测试报告'));
  lines.push('');
  const started = formatTime(rep.startedAt);
  const finished = formatTime(rep.finishedAt);
  let timeLine = '- 测试时间：' + (started || '未知');
  if (finished && started && finished !== started) timeLine += ' ～ ' + finished;
  if (rep.startedAt && rep.finishedAt) {
    const elapsed = new Date(String(rep.finishedAt)).getTime() - new Date(String(rep.startedAt)).getTime();
    if (Number.isFinite(elapsed) && elapsed >= 0) timeLine += '（耗时 ' + formatDuration(elapsed) + '）';
  }
  lines.push(timeLine);
  if (rep.generatedAt) lines.push('- 报告生成时间：' + (formatTime(rep.generatedAt) || String(rep.generatedAt)));
  const libModels = Number(lib.models) || 0;
  const libFamilies = Number(lib.families) || 0;
  const libCountText = libModels > 0 ? '（' + libModels + ' 个模型版本' + (libFamilies > 0 ? '，' + libFamilies + ' 个家族' : '') + '）' : '';
  lines.push('- 指纹库 ' + (libraryVersion ? 'v' + libraryVersion : '版本未知') + libCountText);
  const probeText = probes.map((p: any) => String(p.title || p.id) + '（' + String(p.id) + '）').join('、');
  const probeIds = probes.map((p: any) => String(p.id)).filter(Boolean);
  lines.push('- 探针套件' + (probesVersion ? ' v' + probesVersion + '（' + (probeIds.join('、') || '未记录') + '）' : '：' + (probeText || '未记录')) + '（共 ' + probes.length + ' 个）');
  if (rep.runId) lines.push('- 批次：' + String(rep.runId));
  lines.push('- 摘要：' + summaryText(rep.summary || summarizeResults(results)));
  const tokens = totalTokensOf(results);
  if (tokens > 0) lines.push('- 总用量：约 ' + tokens + ' tokens');
  lines.push('');
  lines.push('## 结论');
  lines.push('');
  if (results.length === 0) {
    lines.push('（没有结果）');
  } else {
    results.forEach((r: any, i: number) => {
      const st = resultStateOf(r);
      const label = targetLabel(r);
      lines.push('### ' + (i + 1) + '. ' + label + ' — ' + st.label);
      for (const line of reportResultLines(r, probes)) lines.push('- ' + line);
      lines.push('');
    });
  }
  lines.push('## 免责声明');
  lines.push('');
  lines.push(String(rep.disclaimer || DISCLAIMER));
  lines.push('');
  return lines.join('\n');
}

/** 导出 JSON 字符串（带 schema 版本，pretty 2 空格，可直接 JSON.parse）。 */
export function buildExportJson(report: any): string {
  const rep = report && typeof report === 'object' ? report : {};
  const payload = {
    schema: rep.schema || 'cuckoo.model-fingerprint.report.v1',
    title: rep.title || '模型指纹测试报告',
    runId: rep.runId || '',
    state: rep.state || 'done',
    startedAt: rep.startedAt || '',
    finishedAt: rep.finishedAt || '',
    exportedAt: rep.generatedAt || new Date().toISOString(),
    probesVersion: String(rep.probesVersion || (rep.library && rep.library.probesVersion) || ''),
    libraryVersion: String(rep.libraryVersion || (rep.library && rep.library.version) || '未知'),
    library: rep.library || { version: '未知', models: 0, families: 0 },
    probes: Array.isArray(rep.probes) ? rep.probes : [],
    summary: rep.summary || summarizeResults(rep.results || []),
    results: Array.isArray(rep.results) ? rep.results : [],
    disclaimer: rep.disclaimer || DISCLAIMER,
  };
  return JSON.stringify(payload, null, 2);
}

/** 结果按「只看不一致」筛选；空条件返回原数组。 */
export function filterResults(results: any, onlyMismatch: boolean): any[] {
  const list = Array.isArray(results) ? results : [];
  if (!onlyMismatch) return list;
  return list.filter((r: any) => resultStateOf(r).state === 'mismatch');
}

/** 面板副标题/免责声明的统一导出（组件与测试共用）。 */
export const FP_COPY = {
  tooltip: TOOLTIP_TEXT,
  subtitle: PANEL_SUBTITLE,
  disclaimer: DISCLAIMER,
  unknown: UNKNOWN_TEXT,
  mismatchHint: MISMATCH_HINT,
  skipped: SKIPPED_TEXT,
};

export default {
  DEFAULT_SELECTION_LIMIT,
  FAST_PROBE_LIMIT,
  FULL_PROBE_FALLBACK,
  POLL_MS,
  MAX_CANDIDATES,
  SOURCE_LABELS,
  PLUGIN_SOURCES,
  TOOLTIP_TEXT,
  PANEL_SUBTITLE,
  DISCLAIMER,
  UNKNOWN_TEXT,
  MISMATCH_HINT,
  SKIPPED_TEXT,
  STATE_LABELS,
  isPluginSource,
  sourceLabel,
  targetKey,
  targetLabel,
  configNameOf,
  providerNameOf,
  normalizeProviders,
  groupCatalog,
  normalizeCatalog,
  defaultSelection,
  selectedTargets,
  selectedHasExternal,
  estimatedRequests,
  probeIdsForMode,
  probeCountForMode,
  probeTitleOf,
  describeProbeIds,
  costSummaryText,
  selectionLimitNote,
  filterGroups,
  groupSelectionState,
  extractErrorMessage,
  confidenceBandLabel,
  confidenceWord,
  resultStateOf,
  summarizeResults,
  summaryText,
  failureReasonOf,
  candidatesOf,
  candidateLabel,
  candidatesSummary,
  evidenceForProbe,
  probeStatusLabel,
  truncateText,
  headlineOf,
  mismatchHintOf,
  progressOf,
  retryTargetsOf,
  formatDuration,
  formatUsage,
  totalTokensOf,
  formatTime,
  reportFileStem,
  probesVersionOf,
  libraryVersionOf,
  buildReport,
  reportResultLines,
  formatReportMarkdown,
  buildExportJson,
  filterResults,
  FP_COPY,
};
