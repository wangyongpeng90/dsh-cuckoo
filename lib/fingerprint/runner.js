/**
 * 模型指纹测试的目录枚举 + 批次执行（runner）。
 * 见 docs/requirements/270102-mf7x2a-model-fingerprint-test.md（方案 §2 枚举、§3 探测执行、§6 只读）。
 *
 * 状态机（单进程内存，最多保留最近 5 个 run，不落盘）：
 *   run: running → done | cancelled
 *   结果项: pending → running → done | error | skipped
 *   取消是同步置位：cancelRun 立刻把未完成项标 skipped 并 abort 在途请求；已完成的 done/error 原样保留。
 *   同一时间只允许一个 running 批次（activeRunId），避免多个批次同时打上游限流或把账号打进休息。
 * 只读保证：本模块不调用任何写接口；不写 jams/settings/usage/账本；magpie 选号只读 rest 快照，
 *   不调用 noteXxx / pickXxx / restXxx / recordUsage 等会写状态的辅助；capy 临时 jam 由 transport 创建并删除。
 */
import { dataDir } from "../store.js";
import { readGateways } from "../settings.js";
import { getMagpieService } from "../magpie/service.js";
import { probeOnce as defaultProbeOnce, sourceOfProvider, pickMagpieAccountReadOnly } from "./transport.js";
import {
  PROBES,
  loadProbes,
  LIBRARY,
  loadLibrary,
  verdictOf,
  normalizeConfigName,
  summarizeVerdicts,
  PROBES_VERSION,
  LIBRARY_VERSION,
} from "./verdict.js";

export const MAX_RUNS = 5;
export const DEFAULT_CONCURRENCY = 2;
export const MAX_CONCURRENCY = 5;
export const DEFAULT_RETRIES = 1;
export const MAX_RETRIES = 2;
export const DEFAULT_TIMEOUT_MS = 25000;
export const DEFAULT_RETRY_DELAY_MS = 1000;
export const MAX_PROBE_TEXT = 2000;
export const MAX_ERROR_TEXT = 500;

const DEFAULT_PROBE_IDS = ["identity", "tokenizer", "reasoning"];

/** runId → run；Map 插入顺序即创建顺序，用于淘汰最旧批次。 */
const runs = new Map();
/** 当前 running 批次的 runId（没有则为 null）。 */
let activeRunId = null;
/** 单测注入的默认传输替身。 */
let testTransport = null;
/** startRun 正在校验目标时的占位（校验含异步 listModels，防止两个请求同时通过“无运行中批次”检查）。 */
let starting = false;
/** 在途的退避定时器，dispose 时清理。 */
const pendingTimers = new Set();

function errText(error, max = MAX_ERROR_TEXT) {
  const text = String(error && error.message ? error.message : error);
  return text.length > max ? text.slice(0, max) : text;
}

function clipText(text, max) {
  const s = String(text === undefined || text === null ? "" : text);
  return s.length > max ? s.slice(0, max) : s;
}

function isoNow() { return new Date().toISOString(); }

// ---- 核心数据访问（带容错：core 导出的形状变化时不至于整个模块崩） -------------

/** 探针文本：兼容 prompt / text 两种字段名（core 的 probes.json 用 prompt）。 */
function promptOf(probe) {
  if (!probe || typeof probe !== "object") return "";
  if (typeof probe.prompt === "string") return probe.prompt;
  if (typeof probe.text === "string") return probe.text;
  return "";
}

/** 统一探针形状：{ id, title, prompt, text, maxTokens, default?, weight?, category? }；prompt 为空或重复 id 的条目丢弃。 */
function safeProbes() {
  try {
    const list = typeof loadProbes === "function" ? loadProbes() : PROBES;
    const arr = Array.isArray(list) ? list : (list && Array.isArray(list.probes) ? list.probes : []);
    const seen = new Set();
    const out = [];
    for (const p of arr) {
      if (!p || typeof p.id !== "string" || p.id.length === 0) continue;
      if (seen.has(p.id)) continue;
      const prompt = promptOf(p);
      if (prompt.trim().length === 0) continue;
      seen.add(p.id);
      const probe = Object.assign({}, p, { prompt, text: prompt });
      out.push(probe);
    }
    return out;
  } catch (_) { return []; }
}

function safeLibrary() {
  try {
    const lib = typeof loadLibrary === "function" ? loadLibrary() : LIBRARY;
    return lib && typeof lib === "object" ? lib : {};
  } catch (_) { return {}; }
}

/** 指纹库摘要：版本 + 模型/版本规则条数（按 core 库结构推导，不写死字段）。 */
export function librarySummary() {
  const lib = safeLibrary();
  const version = String(LIBRARY_VERSION || lib.version || "unknown");
  let models = 0;
  if (typeof lib.models === "number" && Number.isFinite(lib.models)) models = lib.models;
  else if (Array.isArray(lib.families)) {
    models = lib.families.reduce((n, family) => {
      if (!family || typeof family !== "object") return n;
      if (Array.isArray(family.versions)) return n + family.versions.length;
      if (Array.isArray(family.models)) return n + family.models.length;
      return n + 1;
    }, 0);
  } else if (Array.isArray(lib.models)) models = lib.models.length;
  const out = { version, models };
  if (Array.isArray(lib.families)) out.families = lib.families.length;
  return out;
}

/** 探针目录摘要（catalog 用）：id/title/chars/default。 */
export function probesSummary() {
  return safeProbes().map((p) => {
    const item = { id: p.id, title: String(p.title || p.id), chars: String(p.prompt || "").length };
    if (p.default === true) item.default = true;
    return item;
  });
}

/**
 * 选探针：显式 probeIds 必须全部存在；否则取 default===true 的探针，再回退 identity/tokenizer/reasoning。
 * @returns {{ probes?: object[], error?: string }}
 */
export function selectProbes(probeIds) {
  const all = safeProbes();
  if (all.length === 0) return { error: "探针定义缺失" };
  if (Array.isArray(probeIds) && probeIds.length > 0) {
    const wanted = Array.from(new Set(probeIds.map(String)));
    const unknown = wanted.filter((id) => !all.some((p) => p.id === id));
    if (unknown.length > 0) return { error: "未知探针：" + unknown.join("、") };
    return { probes: wanted.map((id) => all.find((p) => p.id === id)) };
  }
  let picked = all.filter((p) => p.default === true);
  if (picked.length === 0) picked = DEFAULT_PROBE_IDS.map((id) => all.find((p) => p.id === id)).filter(Boolean);
  if (picked.length === 0) picked = all.slice(0, 3);
  return { probes: picked };
}

// ---- 目录枚举 ----------------------------------------------------------------

function defaultCatalogDeps() {
  return {
    getMagpieService,
    readGateways,
    probes: probesSummary,
    library: librarySummary,
    probeVersion: PROBES_VERSION,
  };
}

/** magpie 路由的可测性：服务在、路由在、模型在、有未休息账号。 */
function magpieTestable(deps, providerId, modelId) {
  let service = null;
  try { service = deps.getMagpieService ? deps.getMagpieService() : null; } catch (_) { service = null; }
  if (!service || !service.snapshot || !service.host) return { testable: false, reason: "Magpie 服务未启动" };
  const route = service.snapshot.routes && service.snapshot.routes[providerId];
  if (!route) return { testable: false, reason: "Magpie 路由未就绪" };
  const model = (route.models || []).find((m) => m && m.id === modelId);
  if (!model) return { testable: false, reason: "模型不在当前路由清单" };
  const account = pickMagpieAccountReadOnly(service, route);
  if (!account) return { testable: false, reason: "账号休息中" };
  return { testable: true };
}

/**
 * 枚举本机全部 provider/model（只读，无网络请求）。
 * 返回 { ok, providers:[{ id, name, source, models:[{ id, name, testable, reason? }] }], probes, library }。
 * llm 服务缺失或 listProviders 抛错时返回 { ok:false, error, providers: [], probes, library }，不抛 500。
 */
export async function listCatalog(ctx, options = {}) {
  const deps = Object.assign(defaultCatalogDeps(), options.deps || {});
  const probes = (typeof deps.probes === "function" ? deps.probes() : deps.probes) || [];
  const library = typeof deps.library === "function" ? deps.library() : deps.library;
  const base = { probes, library };
  let llm = null;
  try { llm = ctx && typeof ctx.get === "function" ? ctx.get("llm") : null; } catch (_) { llm = null; }
  if (!llm || typeof llm.listProviders !== "function") {
    return Object.assign({ ok: false, error: "llm 服务不可用" }, base, { providers: [] });
  }
  let rawProviders = [];
  try {
    const listed = await llm.listProviders();
    rawProviders = Array.isArray(listed) ? listed : [];
  } catch (error) {
    return Object.assign({ ok: false, error: "枚举 provider 失败：" + errText(error) }, base, { providers: [] });
  }
  const canPrepare = typeof llm.prepareCall === "function";
  const providers = [];
  for (const raw of rawProviders) {
    if (!raw || typeof raw.id !== "string" || raw.id.length === 0) continue;
    const id = raw.id;
    const name = String(raw.name || id);
    const source = sourceOfProvider(id);
    let rawModels = [];
    let modelsError = "";
    if (typeof llm.listModels === "function") {
      try {
        const listed = await llm.listModels(id);
        rawModels = Array.isArray(listed) ? listed : [];
      } catch (error) {
        modelsError = errText(error, 200);
      }
    }
    const models = [];
    for (const m of rawModels) {
      if (!m || typeof m.id !== "string" || m.id.length === 0) continue;
      const modelName = String(m.name || m.id);
      let testable = true;
      let reason = "";
      if (source === "magpie") {
        const check = magpieTestable(deps, id, m.id);
        testable = check.testable;
        reason = check.reason || "";
      } else if (source === "external") {
        if (!canPrepare) { testable = false; reason = "宿主未暴露统一调用接口，无法只读探测"; }
      }
      const entry = { id: m.id, name: modelName, testable };
      if (!testable && reason) entry.reason = reason;
      models.push(entry);
    }
    const provider = { id, name, source, models };
    if (modelsError) provider.error = modelsError;
    providers.push(provider);
  }
  return Object.assign({ ok: true }, base, { providers });
}

// ---- 批次执行 ----------------------------------------------------------------

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

/** 可取消的退避等待；取消/释放时立即结束，不留下悬挂定时器。 */
function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (!(ms > 0) || (signal && signal.aborted)) { resolve(); return; }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      pendingTimers.delete(timer);
      if (signal) signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    pendingTimers.add(timer);
    if (signal) signal.addEventListener("abort", finish, { once: true });
  });
}

function snapshotOf(run) {
  const results = run.results.map((r) => {
    const out = { provider: r.provider, model: r.model };
    if (r.modelName !== undefined) out.modelName = r.modelName;
    if (r.providerName !== undefined) out.providerName = r.providerName;
    out.status = r.status;
    if (r.ms !== undefined) out.ms = r.ms;
    if (r.usage !== undefined) out.usage = r.usage;
    if (r.verdict !== undefined) out.verdict = r.verdict;
    out.probes = r.probes.map((p) => Object.assign({}, p));
    if (r.error !== undefined) out.error = r.error;
    return out;
  });
  const finished = results.filter((r) => r.status === "done" || r.status === "error" || r.status === "skipped").length;
  const snap = {
    ok: true,
    runId: run.runId,
    state: run.state,
    total: run.results.length,
    finished,
    results,
    startedAt: run.startedAt,
    probeIds: run.probes.map((p) => p.id),
    concurrency: run.concurrency,
    retries: run.retries,
    estimatedRequests: run.results.length * run.probes.length,
  };
  if (run.finishedAt) snap.finishedAt = run.finishedAt;
  return snap;
}

function evictOldRuns() {
  for (const [id, run] of runs) {
    if (runs.size <= MAX_RUNS) break;
    if (id === activeRunId) continue;
    runs.delete(id);
  }
}

function newRunId() {
  for (let i = 0; i < 20; i += 1) {
    const id = "fp_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    if (!runs.has(id)) return id;
  }
  return "fp_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
}

function normalizeTargets(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return { error: "targets 不能为空" };
  const out = [];
  const seen = new Set();
  for (const t of raw) {
    if (!t || typeof t !== "object") return { error: "targets 格式错误" };
    const provider = String(t.provider || "").trim();
    const model = String(t.model || "").trim();
    if (!provider || !model) return { error: "targets 每项需要 provider 和 model" };
    const key = provider + "\u0000" + model;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ provider, model });
  }
  if (out.length === 0) return { error: "targets 不能为空" };
  return { targets: out };
}

/** 用目录校验目标：必须存在且 testable；返回带显示名的目标列表或错误。 */
async function validateTargets(ctx, rawTargets, deps) {
  const normalized = normalizeTargets(rawTargets);
  if (normalized.error) return normalized;
  const catalog = await listCatalog(ctx, { deps });
  if (!catalog.ok) return { error: catalog.error || "无法枚举模型目录" };
  const byProvider = new Map();
  for (const p of catalog.providers) {
    const models = new Map();
    for (const m of p.models) models.set(m.id, m);
    byProvider.set(p.id, { provider: p, models });
  }
  const targets = [];
  for (const t of normalized.targets) {
    const entry = byProvider.get(t.provider);
    if (!entry) return { error: "未知目标：" + t.provider + " / " + t.model };
    const model = entry.models.get(t.model);
    if (!model) return { error: "未知目标：" + t.provider + " / " + t.model };
    if (model.testable === false) {
      return { error: "不可测试：" + t.provider + " / " + t.model + (model.reason ? "（" + model.reason + "）" : "") };
    }
    targets.push({
      provider: t.provider,
      model: t.model,
      providerName: entry.provider.name,
      modelName: model.name,
      source: entry.provider.source,
    });
  }
  return { targets };
}

function transportOf(options) {
  if (typeof options.transport === "function") return options.transport;
  if (options.transport && typeof options.transport.probeOnce === "function") return options.transport.probeOnce.bind(options.transport);
  if (typeof testTransport === "function") return testTransport;
  return defaultProbeOnce;
}

function probeEntry(id) {
  return { id, status: "pending" };
}

function makeResult(target) {
  return {
    provider: target.provider,
    model: target.model,
    modelName: target.modelName,
    providerName: target.providerName,
    status: "pending",
    probes: [],
    _outputs: {},
    _statuses: {},
    _raw: [],
  };
}

function sumUsage(list) {
  let inputTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  let any = false;
  let estimated = false;
  for (const u of list) {
    if (!u || typeof u !== "object") continue;
    any = true;
    inputTokens += Number(u.inputTokens) || 0;
    outputTokens += Number(u.outputTokens) || 0;
    totalTokens += Number(u.totalTokens) || ((Number(u.inputTokens) || 0) + (Number(u.outputTokens) || 0));
    if (u.estimated === true) estimated = true;
  }
  if (!any) return undefined;
  const out = { inputTokens, outputTokens, totalTokens };
  if (estimated) out.estimated = true;
  return out;
}

function retryableResult(result, retries) {
  if (!result || result.ok) return false;
  if (result.aborted) return false;
  if (result.timeout) return true;
  const status = Number(result.status);
  if (Number.isInteger(status) && status >= 500) return true;
  if (!Number.isInteger(status) || status === 0) {
    // 网络类错误（无 HTTP 状态）重试；明确是配置/服务/账号问题的不重试。
    if (/不存在|未启动|休息中|未暴露|没有返回|格式错误|模型不在/.test(String(result.error || ""))) return false;
    return true;
  }
  return false;
}

/** 跑一个目标的全部探针（顺序执行，避免同一模型并发过高）。 */
async function runTarget(run, result, target, transport, options) {
  const signal = run.controller.signal;
  const timeoutMs = options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
  const retryDelayMs = Number.isFinite(options.retryDelayMs) && options.retryDelayMs >= 0 ? options.retryDelayMs : DEFAULT_RETRY_DELAY_MS;
  const t0 = Date.now();
  result.status = "running";
  result.probes = run.probes.map((p) => probeEntry(p.id));
  result.error = undefined;
  let completed = true;
  for (let i = 0; i < run.probes.length; i += 1) {
    if (run.cancelled || signal.aborted) { completed = false; break; }
    const probe = run.probes[i];
    let outcome = null;
    let attempts = 0;
    for (;;) {
      if (run.cancelled || signal.aborted) { completed = false; break; }
      attempts += 1;
      const started = Date.now();
      try {
        outcome = await transport(target.provider, target.model, probe, { signal, timeoutMs, runId: run.runId, ctx: options.ctx });
      } catch (error) {
        outcome = { ok: false, error: errText(error), status: error && error.status };
      }
      if (!outcome || typeof outcome !== "object") outcome = { ok: false, error: "传输层没有返回结果" };
      const ms = Date.now() - started;
      if (run.cancelled || signal.aborted || outcome.aborted) { completed = false; break; }
      if (outcome.ok) {
        result.probes[i] = { id: probe.id, status: "ok", text: clipText(outcome.text, MAX_PROBE_TEXT), ms };
        if (outcome.usage) {
          result.probes[i].usage = outcome.usage;
          result._raw.push({ usage: outcome.usage });
        }
        result._outputs[probe.id] = String(outcome.text || "");
        result._statuses[probe.id] = "ok";
        break;
      }
      if (attempts <= run.retries && retryableResult(outcome, run.retries)) {
        await sleep(retryDelayMs, signal);
        if (run.cancelled || signal.aborted) { completed = false; break; }
        continue;
      }
      const failed = { id: probe.id, status: outcome.timeout ? "timeout" : "error", ms };
      const errorText = clipText(outcome.error || "请求失败", MAX_ERROR_TEXT);
      failed.error = errorText;
      // status 固定为 ok/error/timeout（契约）；HTTP 状态码另放 httpStatus，避免把 401/500 混进状态枚举。
      if (outcome.status !== undefined && Number.isInteger(Number(outcome.status))) failed.httpStatus = Number(outcome.status);
      result.probes[i] = failed;
      result._statuses[probe.id] = failed.status === "timeout" ? "timeout" : "error";
      break;
    }
    if (!completed) break;
  }
  result._raw = result._raw.map((x) => x.usage);
  if (run.cancelled || !completed) {
    result.status = "skipped";
    result.ms = Date.now() - t0;
    result.error = "已取消";
    return;
  }
  const okCount = result.probes.filter((p) => p.status === "ok").length;
  result.ms = Date.now() - t0;
  const usage = sumUsage(result._raw);
  if (usage) result.usage = usage;
  if (okCount > 0) {
    result.status = "done";
    try {
      const verdict = verdictOf({
        configName: target.modelName || target.model,
        configId: target.model,
        probeOutputs: result._outputs,
        probeStatus: result._statuses,
      });
      if (verdict !== undefined) result.verdict = verdict;
    } catch (error) {
      result.error = "判定失败：" + errText(error, 200);
    }
  } else {
    result.status = "error";
    const first = result.probes.find((p) => p.error);
    const errors = result.probes.filter((p) => p.error).map((p) => p.error);
    const uniq = Array.from(new Set(errors));
    result.error = clipText(first ? (uniq.length > 1 ? uniq.join("；") : first.error) : "全部探针失败", MAX_ERROR_TEXT);
  }
}

/** 并发池：按 concurrency 上限从游标取下一个待跑目标。 */
async function executeRun(run, options) {
  const transport = transportOf(options);
  const queue = run.results.filter((r) => r.status === "pending");
  let cursor = 0;
  const worker = async () => {
    for (;;) {
      if (run.cancelled) return;
      const idx = cursor;
      cursor += 1;
      if (idx >= queue.length) return;
      const result = queue[idx];
      if (result.status !== "pending") continue;
      const target = { provider: result.provider, model: result.model, modelName: result.modelName, providerName: result.providerName };
      try {
        await runTarget(run, result, target, transport, options);
      } catch (error) {
        // runTarget 内部已兜底；这里防御性收口，保证单个目标异常不拖垮整批。
        if (!run.cancelled) {
          result.status = "error";
          result.error = errText(error);
        }
      }
    }
  };
  const workers = [];
  for (let i = 0; i < run.concurrency; i += 1) workers.push(worker());
  await Promise.all(workers);
  if (run.cancelled) {
    for (const r of run.results) {
      if (r.status === "pending" || r.status === "running") {
        r.status = "skipped";
        if (!r.error) r.error = "已取消";
      }
    }
    run.state = "cancelled";
  } else {
    run.state = "done";
  }
  if (!run.finishedAt) run.finishedAt = isoNow();
  if (activeRunId === run.runId) activeRunId = null;
  run.resolveDone(snapshotOf(run));
}

function launch(run, options) {
  activeRunId = run.runId;
  run.done = new Promise((resolve) => { run.resolveDone = resolve; });
  // 后台异步执行：不 await，也不让异常逃逸到宿主（后台 Promise 的未捕获拒绝会打崩 host 进程）。
  Promise.resolve()
    .then(() => executeRun(run, options))
    .catch((error) => {
      try {
        for (const r of run.results) {
          if (r.status === "pending" || r.status === "running") { r.status = "error"; r.error = errText(error); }
        }
        run.state = "done";
        run.finishedAt = isoNow();
        if (activeRunId === run.runId) activeRunId = null;
        run.resolveDone(snapshotOf(run));
      } catch (_) { /* 收尾失败不再抛 */ }
    });
}

/**
 * 启动一批测试（后台异步执行，立即返回）。
 * options: { targets, probeIds?, concurrency?, retries?, ctx, transport?, deps?, timeoutMs?, retryDelayMs? }
 * @returns {{ ok:true, runId, total, estimatedRequests } | { ok:false, error, runId? }}
 */
export async function startRun(options = {}) {
  if (activeRunId) {
    const current = runs.get(activeRunId);
    if (current && current.state === "running") return { ok: false, error: "已有测试进行中", runId: activeRunId };
    activeRunId = null;
  }
  if (starting) return { ok: false, error: "已有测试进行中" };
  starting = true;
  try {
    const selected = selectProbes(options.probeIds);
    if (selected.error) return { ok: false, error: selected.error };
    const validated = await validateTargets(options.ctx, options.targets, options.deps);
    if (validated.error) return { ok: false, error: validated.error };
    if (activeRunId) {
      const current = runs.get(activeRunId);
      if (current && current.state === "running") return { ok: false, error: "已有测试进行中", runId: activeRunId };
      activeRunId = null;
    }
    const concurrency = clampInt(options.concurrency, 1, MAX_CONCURRENCY, DEFAULT_CONCURRENCY);
    const retries = clampInt(options.retries, 0, MAX_RETRIES, DEFAULT_RETRIES);
    const runId = newRunId();
    const run = {
      runId,
      state: "running",
      startedAt: isoNow(),
      finishedAt: null,
      cancelled: false,
      controller: new AbortController(),
      probes: selected.probes,
      concurrency,
      retries,
      results: validated.targets.map(makeResult),
      done: null,
      resolveDone: null,
      ctx: options.ctx,
      transport: options.transport,
    };
    runs.set(runId, run);
    evictOldRuns();
    launch(run, Object.assign({}, options, { ctx: options.ctx }));
    return { ok: true, runId, total: run.results.length, estimatedRequests: run.results.length * run.probes.length };
  } finally {
    starting = false;
  }
}

/** 同步读取批次快照；未知 runId 返回 null。 */
export function getRun(runId) {
  const run = runs.get(String(runId || ""));
  if (!run) return null;
  return snapshotOf(run);
}

/** 等待批次进入终态（done/cancelled），返回最终快照；未知 runId 返回 null。 */
export async function waitForRun(runId) {
  const run = runs.get(String(runId || ""));
  if (!run) return null;
  if (run.state !== "running" && run.done) return run.done;
  if (run.done) return run.done;
  return snapshotOf(run);
}

/** 取消批次：同步置 cancelled、abort 在途请求、把未完成项标 skipped；已完成的 done/error 保留。 */
export function cancelRun(runId) {
  const run = runs.get(String(runId || ""));
  if (!run) return { ok: false, error: "未找到测试批次" };
  if (run.state === "running") {
    run.cancelled = true;
    run.state = "cancelled";
    for (const r of run.results) {
      if (r.status === "pending" || r.status === "running") {
        r.status = "skipped";
        r.error = "已取消";
      }
    }
    try { run.controller.abort(); } catch (_) { /* ignore */ }
    // 立即给出终态时间，轮询不必等在途 worker 收尾；executeRun 结束时不会再覆盖它。
    if (!run.finishedAt) run.finishedAt = isoNow();
  }
  return { ok: true };
}

/**
 * 重试失败/未完成目标（合并回原 run，返回同一个 runId）。
 * targets 省略时重跑该 run 中所有 status 为 error/skipped 的项；显式 targets 时只接受其中失败/未完成项。
 * 已成功（done）的目标保留原结果，不重跑。
 */
export async function retryRun(runId, targets, options = {}) {
  const run = runs.get(String(runId || ""));
  if (!run) return { ok: false, error: "未找到测试批次" };
  if (run.state === "running") return { ok: false, error: "测试进行中，无法重试" };
  if (activeRunId) {
    const current = runs.get(activeRunId);
    if (current && current.state === "running") return { ok: false, error: "已有测试进行中", runId: activeRunId };
    activeRunId = null;
  }
  const wanted = Array.isArray(targets) && targets.length > 0 ? targets : null;
  const retryable = [];
  for (const r of run.results) {
    if (r.status !== "error" && r.status !== "skipped") continue;
    if (wanted) {
      const hit = wanted.some((t) => t && String(t.provider || "") === r.provider && String(t.model || "") === r.model);
      if (!hit) continue;
    }
    retryable.push(r);
  }
  if (retryable.length === 0) return { ok: false, error: "没有可重试的目标" };
  for (const r of retryable) {
    r.status = "pending";
    r.error = undefined;
    r.verdict = undefined;
    r.usage = undefined;
    r.ms = undefined;
    r.probes = [];
    r._outputs = {};
    r._statuses = {};
    r._raw = [];
  }
  run.cancelled = false;
  run.state = "running";
  run.finishedAt = null;
  run.controller = new AbortController();
  launch(run, Object.assign({}, options, { ctx: options.ctx || run.ctx, transport: options.transport || run.transport }));
  return { ok: true, runId: run.runId, retried: retryable.length };
}

/**
 * 跑完一整批并返回最终快照（单测/脚本用；HTTP 路由走 startRun 立即返回）。
 * @returns 最终快照（含 ok:true, runId, state, results…）；启动失败返回 { ok:false, error }。
 */
export async function runFingerprintBatch(options = {}) {
  const started = await startRun(options);
  if (!started.ok) return started;
  const snap = await waitForRun(started.runId);
  return snap || { ok: false, error: "未找到测试批次" };
}

/** 单测注入/清除默认传输替身（生产不调用）。 */
export function setTransportForTests(fn) {
  testTransport = typeof fn === "function" ? fn : null;
}

/** 当前是否有运行中的批次，返回其 runId；没有返回 null。 */
export function activeRun() {
  if (!activeRunId) return null;
  const run = runs.get(activeRunId);
  return run && run.state === "running" ? run.runId : null;
}

/** 插件 dispose / 热重载：abort 在途批次、清理定时器、清空内存里的批次。 */
export function disposeFingerprintRuns() {
  for (const run of runs.values()) {
    if (run.state === "running") {
      run.cancelled = true;
      run.state = "cancelled";
      for (const r of run.results) {
        if (r.status === "pending" || r.status === "running") { r.status = "skipped"; r.error = "已取消"; }
      }
      try { run.controller.abort(); } catch (_) { /* ignore */ }
      run.finishedAt = run.finishedAt || isoNow();
      if (run.resolveDone) { try { run.resolveDone(snapshotOf(run)); } catch (_) { /* ignore */ } }
    }
  }
  for (const timer of pendingTimers) { try { clearTimeout(timer); } catch (_) { /* ignore */ } }
  pendingTimers.clear();
  runs.clear();
  activeRunId = null;
}

/** 仅供单测：清空批次与注入的传输替身（不影响生产）。 */
export function resetFingerprintRunsForTests() {
  disposeFingerprintRuns();
  testTransport = null;
}

// 供 routes 复用的小工具（避免 routes 重复实现）。
export { normalizeConfigName, summarizeVerdicts };
