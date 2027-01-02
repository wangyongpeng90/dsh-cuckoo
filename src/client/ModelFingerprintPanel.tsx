/**
 * 模型指纹测试面板：portal 到 document.body 的浮层（宿主 composer 的 fixed 包含块会裁剪，必须 portal）。
 * 见 docs/requirements/270102-mf7x2a-model-fingerprint-test.md（产品决策 §4–§9、方案 §1/§5）。
 *
 * 渲染在宿主 React 树（host-react），只用宿主原生元素 + --dsw-* 变量，不引入 Astryx 组件（Astryx 依赖 .cuckoo-root 主题）。
 * 判定/统计/报告文案全部来自 ./modelFingerprint，组件只负责交互与 DOM。
 *
 * 运行态放在模块级 store（不在组件 state）：关闭面板只卸载面板，轮询定时器继续跑；重新打开时 resumePolling()
 * 会接着取回进度/结果（V1 不跨刷新，跨刷新/重启的「最近一次报告」放 P1）。后端同一时间只允许一个运行批次。
 */
import * as HostReact from 'host-react';
import { createPortal } from 'react-dom19';
import {
  DEFAULT_SELECTION_LIMIT,
  MAX_CANDIDATES,
  POLL_MS,
  PANEL_SUBTITLE,
  DISCLAIMER,
  costSummaryText,
  selectionLimitNote,
  normalizeCatalog,
  normalizeProviders,
  groupCatalog,
  defaultSelection,
  selectedTargets,
  groupSelectionState,
  filterGroups,
  filterResults,
  probeIdsForMode,
  probeCountForMode,
  FAST_PROBE_LIMIT,
  FULL_PROBE_FALLBACK,
  probeTitleOf,
  describeProbeIds,
  estimatedRequests,
  summarizeResults,
  summaryText,
  resultStateOf,
  headlineOf,
  mismatchHintOf,
  candidatesOf,
  candidatesSummary,
  evidenceForProbe,
  probeStatusLabel,
  truncateText,
  failureReasonOf,
  formatDuration,
  formatUsage,
  formatTime,
  totalTokensOf,
  progressOf,
  retryTargetsOf,
  targetKey,
  targetLabel,
  configNameOf,
  providerNameOf,
  extractErrorMessage,
  buildReport,
  formatReportMarkdown,
  buildExportJson,
  reportFileStem,
  probesVersionOf,
  libraryVersionOf,
} from './modelFingerprint';

const h: any = HostReact.createElement;

/* ------------------------------------------------------------------ */
/* 图标（纯 SVG，不用图标库；宿主树不引入 Astryx）                        */
/* ------------------------------------------------------------------ */

export function FlaskIcon() {
  return h('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, 'aria-hidden': 'true' }, [
    h('path', { key: 'p', strokeLinecap: 'round', strokeLinejoin: 'round', d: 'M9.75 3.104v5.714a2.25 2.25 0 0 1-.659 1.591L5 14.5M9.75 3.104c-.251.023-.501.05-.75.082m.75-.082a24.301 24.301 0 0 1 4.5 0m0 0v5.714c0 .597.237 1.17.659 1.591L19.8 15.3M14.25 3.104c.251.023.501.05.75.082M19.8 15.3l-1.57.393A9.065 9.065 0 0 1 12 15a9.065 9.065 0 0 0-6.23-.693L5 14.5m14.8.8 1.402 1.402c1.232 1.232.65 3.318-1.067 3.611A48.309 48.309 0 0 1 12 21c-2.773 0-5.491-.235-8.135-.687-1.718-.293-2.3-2.379-1.067-3.61L5 14.5' }),
  ]);
}

function CloseIcon() {
  return h('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, 'aria-hidden': 'true' }, [
    h('path', { key: 'p', strokeLinecap: 'round', strokeLinejoin: 'round', d: 'M6 18L18 6M6 6l12 12' }),
  ]);
}

// 四态 + 运行中图标：颜色之外再给形状，保证不只靠颜色区分。
function StateIcon(props: any) {
  const paths: Record<string, string[]> = {
    match: ['M4.5 12.75l6 6 9-13.5'],
    mismatch: ['M6 18L18 6M6 6l12 12'],
    unknown: ['M9.5 9.3a2.6 2.6 0 1 1 4.1 2.1c-.8.6-1.6 1.2-1.6 2.3', 'M12 16.6h.01'],
    failed: ['M12 9v4', 'M12 16.6h.01', 'M10.3 4.3 2.7 17.4A1.8 1.8 0 0 0 4.3 20h15.4a1.8 1.8 0 0 0 1.6-2.6L13.7 4.3a2 2 0 0 0-3.4 0Z'],
    pending: ['M12 7.5V12l3 1.6', 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z'],
  };
  const d = paths[String(props && props.state)] || paths.pending;
  return h('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, 'aria-hidden': 'true' }, d.map((p, i) => h('path', { key: i, strokeLinecap: 'round', strokeLinejoin: 'round', d: p })));
}

/* ------------------------------------------------------------------ */
/* 模块级运行态 store                                                   */
/* ------------------------------------------------------------------ */

type Snapshot = {
  catalog: any;
  catalogSeq: number;
  catalogLoading: boolean;
  catalogError: string;
  run: any;
  runId: string;
  runError: string;
  notice: string;
  busy: string;
};

const initialSnapshot: Snapshot = {
  catalog: null,
  catalogSeq: 0,
  catalogLoading: false,
  catalogError: '',
  run: null,
  runId: '',
  runError: '',
  notice: '',
  busy: '',
};

let snapshot: Snapshot = initialSnapshot;
const listeners = new Set<() => void>();
let pollTimer: any = null;
let pollToken = 0;
let pollFailures = 0;
let catalogToken = 0;

function emit(patch: Partial<Snapshot>): void {
  snapshot = { ...snapshot, ...patch };
  for (const fn of Array.from(listeners)) {
    try { fn(); } catch (_) { /* 订阅者异常不影响其它订阅者与轮询 */ }
  }
}

function errText(error: any, fallback: string): string {
  const msg = error && error.message ? String(error.message) : String(error || '');
  return msg ? fallback + '：' + msg : fallback;
}

function normalizeRun(data: any, fallbackId: string): any {
  const r = data && typeof data === 'object' ? data : {};
  const results = (Array.isArray(r.results) ? r.results : []).map((x: any) => ({
    ...(x && typeof x === 'object' ? x : {}),
    probes: Array.isArray(x && x.probes) ? x.probes : [],
  }));
  return {
    ...r,
    runId: String(r.runId || fallbackId),
    state: String(r.state || 'running'),
    total: Number(r.total) || results.length,
    results,
  };
}

function stopPolling(): void {
  pollToken += 1;
  if (pollTimer !== null) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

/**
 * 轮询一个批次直到终态（done / cancelled）。每次 tick 用递增 token 校验：stopPolling / 新批次开始后，
 * 旧 tick 的异步响应直接丢弃，避免把上一批的结果写进当前面板。
 * 网络抖动不立刻停：连续失败 2 次才提示「正在重试」，成功一次即清掉错误；批次不存在（ok:false + error）才停。
 */
function startPolling(runId: string): void {
  stopPolling();
  const token = ++pollToken;
  pollFailures = 0;
  const tick = async () => {
    if (token !== pollToken) return;
    let next = false;
    try {
      const res = await fetch('/cuckoo/fingerprint/run?id=' + encodeURIComponent(runId));
      const data = await res.json().catch(() => null);
      if (token !== pollToken) return;
      if (data && data.ok === true) {
        pollFailures = 0;
        const run = normalizeRun(data, runId);
        emit({ run, runId, runError: '', notice: run.state === 'running' ? snapshot.notice : '' });
        next = run.state === 'running';
      } else if (data && data.error) {
        emit({ runError: extractErrorMessage(data, '读取测试进度失败'), runId: '' });
        next = false;
      } else {
        pollFailures += 1;
        if (pollFailures >= 2) emit({ runError: '读取测试进度失败，正在重试…' });
        next = true;
      }
    } catch (error) {
      if (token !== pollToken) return;
      pollFailures += 1;
      if (pollFailures >= 2) emit({ runError: '读取测试进度失败，正在重试…' });
      next = true;
    }
    if (token !== pollToken) return;
    if (next) {
      pollTimer = setTimeout(tick, POLL_MS);
    } else {
      pollTimer = null;
    }
  };
  void tick();
}

async function refreshRun(runId: string): Promise<void> {
  try {
    const res = await fetch('/cuckoo/fingerprint/run?id=' + encodeURIComponent(runId));
    const data = await res.json().catch(() => null);
    if (data && data.ok === true) {
      const run = normalizeRun(data, runId);
      emit({ run, runId, runError: '' });
      // 取消是同步置 cancelled；若后端仍返回 running（例如取消请求尚未生效），恢复轮询直到终态。
      if (run.state === 'running' && pollTimer === null) startPolling(runId);
    } else if (data && data.error) {
      emit({ runError: extractErrorMessage(data, '读取测试进度失败') });
    }
  } catch (_) { /* 轮询定时器会继续重试；这里不打断取消流程 */ }
}

async function loadCatalog(): Promise<void> {
  if (snapshot.catalogLoading) return;
  const token = ++catalogToken;
  emit({ catalogLoading: true, catalogError: '' });
  try {
    const res = await fetch('/cuckoo/fingerprint/catalog');
    const data = await res.json().catch(() => null);
    if (token !== catalogToken) return;
    if (!data || typeof data !== 'object') {
      emit({ catalogLoading: false, catalogError: '读取模型目录失败（HTTP ' + (res && res.status ? res.status : '?') + '）' });
      return;
    }
    const normalized = normalizeCatalog(data);
    // ok:false 也是合法响应（宿主 llm 服务不可用等）：把错误带进目录对象，UI 给重试。
    // 已有可用目录时刷新失败不清空旧目录（保留模型列表、指纹库版本与结果区元信息），只提示错误；首次加载失败才落 catalog 以便显示错误态。
    if (!normalized.ok && snapshot.catalog && snapshot.catalog.ok) {
      emit({ catalogLoading: false, catalogError: normalized.error || '读取模型目录失败' });
      return;
    }
    emit({
      catalog: normalized,
      catalogSeq: snapshot.catalogSeq + 1,
      catalogLoading: false,
      catalogError: normalized.ok ? '' : (normalized.error || '读取模型目录失败'),
    });
  } catch (error) {
    if (token !== catalogToken) return;
    emit({ catalogLoading: false, catalogError: errText(error, '无法连接插件后端') });
  }
}

async function startRun(targets: any[], probeIds: string[]): Promise<void> {
  if (snapshot.busy) return;
  stopPolling();
  emit({ busy: 'starting', runError: '', notice: '', run: null, runId: '' });
  const body: any = { targets: targets.map((t) => ({ provider: t.provider, model: t.model })) };
  if (Array.isArray(probeIds) && probeIds.length > 0) body.probeIds = probeIds;
  try {
    const res = await fetch('/cuckoo/fingerprint/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => null);
    if (data && data.ok === true && data.runId) {
      const runId = String(data.runId);
      // 先用本地占位结果撑起进度条与列表（每项 pending），第一次轮询立刻覆盖成后端状态。
      const placeholder = {
        runId,
        state: 'running',
        total: Number(data.total) || targets.length,
        finished: 0,
        results: targets.map((t) => ({
          provider: t.provider,
          model: t.model,
          modelName: t.modelName,
          providerName: t.providerName,
          status: 'pending',
          probes: [],
        })),
        startedAt: new Date().toISOString(),
      };
      emit({ busy: '', runId, run: placeholder });
      startPolling(runId);
    } else if (data && data.runId) {
      // 已有运行中的批次：直接接管该 runId 并开始轮询（不重复发请求）。
      const runId = String(data.runId);
      emit({ busy: '', runId, run: null, notice: '已有测试进行中，已切换到该批次' });
      startPolling(runId);
    } else {
      emit({ busy: '', runError: extractErrorMessage(data, '启动测试失败，请稍后重试') });
    }
  } catch (error) {
    emit({ busy: '', runError: errText(error, '无法连接插件后端，启动测试失败') });
  }
}

async function cancelRun(): Promise<void> {
  const runId = snapshot.runId;
  if (!runId || snapshot.busy) return;
  emit({ busy: 'cancelling', runError: '' });
  try {
    const res = await fetch('/cuckoo/fingerprint/cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runId }),
    });
    const data = await res.json().catch(() => null);
    if (data && data.ok === true) {
      emit({ busy: '', notice: '已请求取消：已完成的测试结果会保留' });
      await refreshRun(runId);
    } else {
      emit({ busy: '', runError: extractErrorMessage(data, '取消失败') });
    }
  } catch (error) {
    emit({ busy: '', runError: errText(error, '取消失败') });
  }
}

async function retryFailed(): Promise<void> {
  const runId = snapshot.runId;
  const run = snapshot.run;
  if (!runId || !run || snapshot.busy) return;
  const targets = retryTargetsOf(run);
  if (targets.length === 0) return;
  emit({ busy: 'retrying', runError: '', notice: '' });
  try {
    const res = await fetch('/cuckoo/fingerprint/retry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runId, targets }),
    });
    const data = await res.json().catch(() => null);
    if (data && data.ok === true) {
      const nextRunId = String(data.runId || runId);
      emit({ busy: '', runId: nextRunId, notice: '正在重试 ' + targets.length + ' 个失败项…' });
      startPolling(nextRunId);
    } else {
      emit({ busy: '', runError: extractErrorMessage(data, '重试失败') });
    }
  } catch (error) {
    emit({ busy: '', runError: errText(error, '重试失败') });
  }
}

function resumePolling(): void {
  if (!snapshot.runId) return;
  // 已有轮询在跑就不重复启动；已完成/已取消的批次重开面板时刷新一次即可（startPolling 只取一次就停）。
  if (pollTimer !== null) return;
  startPolling(snapshot.runId);
}

function resetRun(): void {
  if (snapshot.busy) return;
  stopPolling();
  emit({ run: null, runId: '', runError: '', notice: '', busy: '' });
}

export const fingerprintStore = {
  getSnapshot: () => snapshot,
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  },
  loadCatalog,
  startRun,
  cancelRun,
  retryFailed,
  resumePolling,
  refreshRun,
  resetRun,
};

/* ------------------------------------------------------------------ */
/* 剪贴板 / 下载辅助                                                    */
/* ------------------------------------------------------------------ */

async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (_) { /* 回退到 execCommand */ }
  try {
    if (typeof document === 'undefined' || !document.body) return false;
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'readonly');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.top = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
    document.body.removeChild(ta);
    return !!ok;
  } catch (_) {
    return false;
  }
}

function downloadJson(filename: string, text: string): boolean {
  try {
    if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return false;
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) { /* ignore */ } }, 1000);
    return true;
  } catch (_) {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* 面板组件                                                             */
/* ------------------------------------------------------------------ */

export default function ModelFingerprintPanel(props: any) {
  const open = props.open !== false;
  const onClose = typeof props.onClose === 'function' ? props.onClose : () => {};
  const triggerRef = props.triggerRef || null;
  const [snap, setSnap] = HostReact.useState(() => fingerprintStore.getSnapshot());
  const [selected, setSelected] = HostReact.useState(null as Set<string> | null);
  const [limitNote, setLimitNote] = HostReact.useState('');
  const [fallbackNote, setFallbackNote] = HostReact.useState('');
  const [mode, setMode] = HostReact.useState('fast');
  const [search, setSearch] = HostReact.useState('');
  const [onlyMismatch, setOnlyMismatch] = HostReact.useState(false);
  const [expanded, setExpanded] = HostReact.useState({} as Record<string, boolean>);
  const [expandedProbes, setExpandedProbes] = HostReact.useState({} as Record<string, boolean>);
  const [feedback, setFeedback] = HostReact.useState('');
  const dialogRef = HostReact.useRef(null as any);
  const feedbackTimer = HostReact.useRef(null as any);
  const uid = String(HostReact.useId()).replace(/[^\w-]/g, '');
  const titleId = 'cuckoo-fp-title-' + uid;
  const subId = 'cuckoo-fp-sub-' + uid;
  const dialogId = props.id ? String(props.id) : 'cuckoo-fp-dialog-' + uid;

  // 订阅模块级 store：关闭面板只卸载组件，store 里的 runId/轮询继续存在。
  HostReact.useEffect(() => {
    const off = fingerprintStore.subscribe(() => setSnap(fingerprintStore.getSnapshot()));
    return () => { off(); };
  }, []);

  // 每次打开面板：刷新目录 + 恢复未完成的批次（同一组件实例/模块内重开面板可接着看进度与结果）。
  HostReact.useEffect(() => {
    if (!open) return;
    void fingerprintStore.loadCatalog();
    fingerprintStore.resumePolling();
  }, [open]);

  HostReact.useEffect(() => () => {
    if (feedbackTimer.current) { clearTimeout(feedbackTimer.current); feedbackTimer.current = null; }
  }, []);

  // 目录就绪后初始化默认勾选（本插件路由可测模型优先、上限 12、外部不默认选）；之后目录刷新只裁剪失效勾选。
  HostReact.useEffect(() => {
    const cat = snap.catalog;
    if (!cat || !cat.ok) return;
    const grouped = groupCatalog(cat.providers);
    if (selected === null) {
      const def = defaultSelection(cat.providers);
      setSelected(new Set<string>(def.keys));
      setLimitNote(def.limited ? selectionLimitNote(def.limit) : '');
      setFallbackNote(def.usedFallback ? '本插件路由没有可测试的模型，已默认选择外部 provider 的可测模型（最多 ' + def.limit + ' 个）；外部 provider 按其计费规则消耗额度。' : '');
      return;
    }
    const valid = new Set<string>();
    for (const g of grouped.groups) {
      for (const m of g.models) { if (m.testable) valid.add(m.key); }
    }
    let changed = false;
    const next = new Set<string>();
    for (const k of selected) {
      if (valid.has(k)) next.add(k);
      else changed = true;
    }
    if (changed) setSelected(next);
  }, [snap.catalogSeq]);

  // 打开时把焦点移进对话框；Escape / 点外部关闭；Tab 在面板内循环（aria-modal=true 的焦点管理）。
  HostReact.useEffect(() => {
    if (!open) return;
    const el = dialogRef.current;
    if (el && typeof el.focus === 'function') {
      try { el.focus({ preventScroll: true }); } catch (_) { try { el.focus(); } catch (_) { /* ignore */ } }
    }
  }, [open]);

  HostReact.useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined;
    const onPointerDown = (e: any) => {
      const t = e && e.target;
      if (dialogRef.current && dialogRef.current.contains(t)) return;
      if (triggerRef && triggerRef.current && typeof triggerRef.current.contains === 'function' && triggerRef.current.contains(t)) return;
      onClose();
    };
    const onKeyDown = (e: any) => {
      if (!e) return;
      if (e.key === 'Escape') {
        // 捕获阶段拦住，避免同一次 Escape 又把宿主别的浮层关掉。
        if (typeof e.stopPropagation === 'function') e.stopPropagation();
        if (typeof e.preventDefault === 'function') e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== 'Tab') return;
      const root = dialogRef.current;
      if (!root) return;
      const nodes = root.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])');
      const list: any[] = [];
      for (let i = 0; i < nodes.length; i += 1) {
        const n = nodes[i];
        if (n && typeof n.getClientRects === 'function' && n.getClientRects().length > 0) list.push(n);
      }
      if (list.length === 0) { if (typeof e.preventDefault === 'function') e.preventDefault(); return; }
      const first = list[0];
      const last = list[list.length - 1];
      const active = document.activeElement;
      if (e.shiftKey) {
        if (active === first || active === root || !root.contains(active)) {
          if (typeof e.preventDefault === 'function') e.preventDefault();
          last.focus();
        }
      } else if (active === last || !root.contains(active)) {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, onClose, triggerRef]);

  function flash(message: string): void {
    setFeedback(message);
    if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
    feedbackTimer.current = setTimeout(() => { setFeedback(''); feedbackTimer.current = null; }, 3200);
  }

  const cat = snap.catalog;
  const run = snap.run;
  const probes = cat && Array.isArray(cat.probes) ? cat.probes : [];
  const selectedSet: Set<string> = selected || new Set<string>();
  const grouped = cat && cat.ok ? groupCatalog(cat.providers) : null;
  const targets = grouped ? selectedTargets(cat.providers, selectedSet) : [];
  const probeIds = probeIdsForMode(probes, mode);
  const probeCount = probeCountForMode(probes, mode);
  const requests = estimatedRequests(targets.length, probeCount);
  const hasExternal = targets.some((t) => t.external);

  const toggleModel = (m: any) => {
    if (!m.testable) return;
    setSelected((prev: any) => {
      const next = new Set<string>(prev || []);
      if (next.has(m.key)) next.delete(m.key);
      else next.add(m.key);
      return next;
    });
  };
  const toggleGroup = (g: any) => {
    const gs = groupSelectionState(g, selectedSet);
    setSelected((prev: any) => {
      const next = new Set<string>(prev || []);
      if (gs.allSelected) { for (const k of gs.testableKeys) next.delete(k); }
      else { for (const k of gs.testableKeys) next.add(k); }
      return next;
    });
  };
  const buildCurrentReport = () => {
    if (!run) return null;
    const ids = Array.isArray(run.probeIds) && run.probeIds.length > 0 ? run.probeIds : probeIdsForMode(probes, mode);
    return buildReport(run, cat, { probeIds: ids, mode });
  };
  const onCopyReport = async () => {
    const report = buildCurrentReport();
    if (!report) return;
    const md = formatReportMarkdown(report);
    const ok = await copyText(md);
    flash(ok ? '已复制报告（Markdown）' : '复制失败：请检查剪贴板权限后重试');
  };
  const onExportJson = async () => {
    const report = buildCurrentReport();
    if (!report) return;
    const json = buildExportJson(report);
    const filename = reportFileStem(report.runId || (run && run.runId), report.generatedAt) + '.json';
    if (downloadJson(filename, json)) {
      flash('已导出 JSON 文件：' + filename);
      return;
    }
    const copied = await copyText(json);
    flash(copied ? '已复制 JSON 到剪贴板' : '导出失败：请检查浏览器下载/剪贴板权限');
  };
  const onRetry = () => { void fingerprintStore.retryFailed(); };
  const onCancel = () => { void fingerprintStore.cancelRun(); };
  const onStart = () => {
    if (targets.length === 0 || snap.busy === 'starting') return;
    void fingerprintStore.startRun(targets, probeIds);
  };
  const onReset = () => {
    if (snap.busy) return;
    fingerprintStore.resetRun();
    setOnlyMismatch(false);
    setExpanded({});
    setExpandedProbes({});
    setFeedback('');
  };

  /* ---------------------------- 头部 ---------------------------- */
  const head = h('div', { key: 'head', className: 'cuckoo-fp-head' }, [
    h('div', { key: 'main', className: 'cuckoo-fp-head-main' }, [
      h('span', { key: 'mark', className: 'cuckoo-fp-mark', 'aria-hidden': 'true' }, h(FlaskIcon)),
      h('div', { key: 'txt', className: 'cuckoo-fp-head-text' }, [
        h('h2', { key: 'title', id: titleId, className: 'cuckoo-fp-title' }, '模型指纹测试'),
        h('p', { key: 'sub', id: subId, className: 'cuckoo-fp-subtitle' }, PANEL_SUBTITLE),
      ]),
    ]),
    h('button', { key: 'close', type: 'button', className: 'cuckoo-fp-close', 'aria-label': '关闭模型指纹测试面板', title: '关闭', onClick: onClose }, h(CloseIcon)),
  ]);

  /* ---------------------------- 配置区 ---------------------------- */
  const configChildren: any[] = [];
  if (!cat) {
    if (snap.catalogLoading) {
      configChildren.push(h('div', { key: 'loading', className: 'cuckoo-fp-loading', role: 'status' }, '正在读取本机模型目录…'));
    } else if (snap.catalogError) {
      configChildren.push(h('div', { key: 'err', className: 'cuckoo-fp-banner', 'data-tone': 'error', role: 'alert' }, [
        h('span', { key: 't', className: 'cuckoo-fp-banner-text' }, '无法读取模型目录：' + snap.catalogError),
        h('button', { key: 'a', type: 'button', className: 'cuckoo-fp-linkbtn', onClick: () => { void fingerprintStore.loadCatalog(); } }, '重试'),
      ]));
    } else {
      configChildren.push(h('div', { key: 'idle', className: 'cuckoo-fp-loading', role: 'status' }, '正在准备模型目录…'));
    }
  } else if (!cat.ok) {
    configChildren.push(h('div', { key: 'err', className: 'cuckoo-fp-banner', 'data-tone': 'error', role: 'alert' }, [
      h('span', { key: 't', className: 'cuckoo-fp-banner-text' }, '无法读取模型目录：' + (cat.error || snap.catalogError || '未知错误') + '。请确认插件后端已就绪后重试。'),
      h('button', { key: 'a', type: 'button', className: 'cuckoo-fp-linkbtn', onClick: () => { void fingerprintStore.loadCatalog(); } }, '重试'),
    ]));
  } else if (grouped) {
    if (snap.catalogError) {
      configChildren.push(h('div', { key: 'refresh-err', className: 'cuckoo-fp-banner', 'data-tone': 'error', role: 'alert' }, [
        h('span', { key: 't', className: 'cuckoo-fp-banner-text' }, '刷新模型目录失败：' + snap.catalogError),
        h('button', { key: 'a', type: 'button', className: 'cuckoo-fp-linkbtn', onClick: () => { void fingerprintStore.loadCatalog(); } }, '重试'),
      ]));
    }
    if (grouped.totalModels === 0) {
      configChildren.push(h('div', { key: 'empty', className: 'cuckoo-fp-empty' }, [
        h('div', { key: 't', className: 'cuckoo-fp-empty-title' }, '没有找到可测试的模型'),
        h('p', { key: 'd', className: 'cuckoo-fp-empty-text' }, '请先在管理页接入模型（capy 账号、Cuko 网关或 Magpie 插件），再回来打开本面板重试。'),
        h('button', { key: 'a', type: 'button', className: 'cuckoo-fp-btn', onClick: () => { void fingerprintStore.loadCatalog(); } }, snap.catalogLoading ? '正在刷新…' : '刷新目录'),
      ]));
    } else {
      if (grouped.testableCount === 0) {
        configChildren.push(h('div', { key: 'none', className: 'cuckoo-fp-banner', 'data-tone': 'warn', role: 'status' }, [
          h('span', { key: 't', className: 'cuckoo-fp-banner-text' }, '当前没有可测试的模型：模型可能都不可测（如账号休息中、宿主未暴露调用接口）。请检查账号状态或到管理页接入模型后刷新。'),
          h('button', { key: 'a', type: 'button', className: 'cuckoo-fp-linkbtn', onClick: () => { void fingerprintStore.loadCatalog(); } }, '刷新'),
        ]));
      }
      if (snap.notice) {
        configChildren.push(h('div', { key: 'notice', className: 'cuckoo-fp-banner', 'data-tone': 'info', role: 'status' }, h('span', { key: 't', className: 'cuckoo-fp-banner-text' }, snap.notice)));
      }
      if (snap.runError) {
        configChildren.push(h('div', { key: 'runerr', className: 'cuckoo-fp-banner', 'data-tone': 'error', role: 'alert' }, h('span', { key: 't', className: 'cuckoo-fp-banner-text' }, snap.runError)));
      }
      if (limitNote) {
        configChildren.push(h('div', { key: 'limit', className: 'cuckoo-fp-banner', 'data-tone': 'info', role: 'status' }, h('span', { key: 't', className: 'cuckoo-fp-banner-text' }, limitNote + '（默认只选本插件路由的可测模型，最多 ' + DEFAULT_SELECTION_LIMIT + ' 个）')));
      }
      if (fallbackNote) {
        configChildren.push(h('div', { key: 'fallback', className: 'cuckoo-fp-banner', 'data-tone': 'info', role: 'status' }, h('span', { key: 't', className: 'cuckoo-fp-banner-text' }, fallbackNote)));
      }
      // 搜索框
      configChildren.push(h('div', { key: 'search', className: 'cuckoo-fp-search-row' }, [
        h('input', {
          key: 'in',
          type: 'search',
          className: 'cuckoo-fp-search',
          value: search,
          placeholder: '搜索 provider 或模型…',
          'aria-label': '搜索模型',
          onChange: (e: any) => setSearch(e && e.target ? String(e.target.value) : ''),
        }),
        search ? h('button', { key: 'clr', type: 'button', className: 'cuckoo-fp-linkbtn', onClick: () => setSearch('') }, '清空搜索') : null,
        snap.catalogLoading ? h('span', { key: 'ref', className: 'cuckoo-fp-meta-line', role: 'status' }, '正在刷新目录…') : null,
      ]));
      const filteredGroups = filterGroups(grouped.groups, search);
      if (filteredGroups.length === 0) {
        configChildren.push(h('div', { key: 'no-match', className: 'cuckoo-fp-empty' }, [
          h('div', { key: 't', className: 'cuckoo-fp-empty-title' }, '没有匹配的模型'),
          h('p', { key: 'd', className: 'cuckoo-fp-empty-text' }, '没有找到与「' + search + '」匹配的 provider 或模型。'),
          h('button', { key: 'a', type: 'button', className: 'cuckoo-fp-btn', onClick: () => setSearch('') }, '清空搜索'),
        ]));
      }
      for (const g of filteredGroups) {
        const gs = groupSelectionState(g, selectedSet);
        const groupHead = h('div', { key: 'h', className: 'cuckoo-fp-group-head' }, [
          h('div', { key: 'id', className: 'cuckoo-fp-group-id' }, [
            h('span', { key: 'name', className: 'cuckoo-fp-group-name' }, g.name),
            h('span', { key: 'src', className: 'cuckoo-fp-source', 'data-source': g.source }, g.sourceLabel),
            g.external ? h('span', { key: 'bill', className: 'cuckoo-fp-tag' }, '按其计费规则消耗额度') : null,
          ]),
          h('div', { key: 'act', className: 'cuckoo-fp-group-actions' }, [
            h('span', { key: 'cnt', className: 'cuckoo-fp-group-count' }, '已选 ' + gs.selected + ' / ' + gs.total),
            h('button', {
              key: 'all',
              type: 'button',
              className: 'cuckoo-fp-linkbtn',
              disabled: gs.total === 0,
              'aria-label': (gs.allSelected ? '取消全选 ' : '全选 ') + g.name + ' 的可测模型',
              onClick: () => toggleGroup(g),
            }, gs.allSelected ? '取消全选' : '全选'),
          ]),
        ]);
        const rows = g.models.map((m: any) => {
          const checked = m.testable && selectedSet.has(m.key);
          return h('label', {
            key: m.key,
            className: 'cuckoo-fp-model',
            'data-disabled': m.testable ? 'false' : 'true',
            'data-checked': checked ? 'true' : 'false',
          }, [
            h('input', {
              key: 'cb',
              type: 'checkbox',
              className: 'cuckoo-fp-check',
              checked,
              disabled: !m.testable,
              'aria-label': m.modelName + (m.testable ? '' : '（不可测：' + m.reason + '）'),
              onChange: () => toggleModel(m),
            }),
            h('span', { key: 'main', className: 'cuckoo-fp-model-main' }, [
              h('span', { key: 'name', className: 'cuckoo-fp-model-name', title: m.modelName }, m.modelName),
              m.model !== m.modelName ? h('span', { key: 'id', className: 'cuckoo-fp-model-id' }, m.model) : null,
              !m.testable ? h('span', { key: 'reason', className: 'cuckoo-fp-model-reason' }, '不可测：' + m.reason) : null,
              m.testable && m.external ? h('span', { key: 'ext', className: 'cuckoo-fp-tag' }, '按外部计费') : null,
            ]),
          ]);
        });
        configChildren.push(h('section', { key: 'g-' + g.id, className: 'cuckoo-fp-group', 'aria-label': g.name + '（' + g.sourceLabel + '）' }, [
          groupHead,
          h('div', { key: 'models', className: 'cuckoo-fp-models', role: 'group', 'aria-label': g.name + ' 的模型' }, rows),
        ]));
      }
      // 探针档位：快速版（默认，每模型 3 个默认探针）/ 完整版（全部探针）。
      const fastCount = probeIdsForMode(probes, 'fast').length || FAST_PROBE_LIMIT;
      const fullCount = probes.length || FULL_PROBE_FALLBACK;
      const probeListText = describeProbeIds(probes, probeIds);
      const tierOption = (value: string, name: string, desc: string) => {
        const checked = mode === value;
        return h('label', { key: value, className: 'cuckoo-fp-tier-option', 'data-checked': checked ? 'true' : 'false' }, [
          h('input', {
            type: 'radio',
            name: 'cuckoo-fp-mode-' + uid,
            value,
            checked,
            onChange: () => setMode(value),
          }),
          h('span', { key: 'txt', className: 'cuckoo-fp-tier-option-text' }, [
            h('span', { key: 'n', className: 'cuckoo-fp-tier-option-name' }, name),
            h('span', { key: 'd', className: 'cuckoo-fp-tier-option-desc' }, desc),
          ]),
        ]);
      };
      configChildren.push(h('div', { key: 'tier', className: 'cuckoo-fp-tier', role: 'group', 'aria-label': '探针档位' }, [
        h('div', { key: 'head', className: 'cuckoo-fp-tier-head' }, [
          h('span', { key: 'title', className: 'cuckoo-fp-tier-title' }, '探针档位'),
          h('span', { key: 'desc', className: 'cuckoo-fp-tier-desc' }, '探针是固定公开的小问题，不含你的对话或文件。'),
        ]),
        h('div', { key: 'opts', className: 'cuckoo-fp-tier-options' }, [
          tierOption('fast', '快速版', '每模型 ' + fastCount + ' 个默认探针（更省额度）'),
          tierOption('full', '完整版', '每模型 ' + fullCount + ' 个探针（更全面）'),
        ]),
        probeListText ? h('div', { key: 'probes', className: 'cuckoo-fp-tier-probes' }, '当前探针：' + probeListText) : null,
      ]));
      if (targets.length > DEFAULT_SELECTION_LIMIT) {
        configChildren.push(h('div', { key: 'over', className: 'cuckoo-fp-banner', 'data-tone': 'warn', role: 'status' }, h('span', { key: 't', className: 'cuckoo-fp-banner-text' }, '已手动选择 ' + targets.length + ' 个模型，超过默认上限 ' + DEFAULT_SELECTION_LIMIT + ' 个，将发送更多请求、消耗更多额度。')));
      }
      // 成本提示条 + 开始按钮
      configChildren.push(h('div', { key: 'cost', className: 'cuckoo-fp-cost' }, [
        h('p', { key: 'txt', className: 'cuckoo-fp-cost-text' }, costSummaryText(targets.length, requests) + (hasExternal ? '' : '')),
        h('div', { key: 'act', className: 'cuckoo-fp-actions' }, [
          h('button', {
            key: 'start',
            type: 'button',
            className: 'cuckoo-fp-btn',
            'data-variant': 'primary',
            disabled: targets.length === 0 || snap.busy === 'starting',
            onClick: onStart,
          }, snap.busy === 'starting' ? '正在启动…' : '开始测试（' + targets.length + ' 个模型）'),
        ]),
      ]));
    }
  }

  /* ---------------------------- 运行/结果区 ---------------------------- */
  const resultChildren: any[] = [];
  if (run) {
    const results = Array.isArray(run.results) ? run.results : [];
    const summary = summarizeResults(results);
    const filtered = filterResults(results, onlyMismatch);
    const prog = progressOf(run);
    const retryTargets = retryTargetsOf(run);
    const running = run.state === 'running';
    const cancelled = run.state === 'cancelled';
    const retrying = snap.busy === 'retrying';
    const library = cat && cat.library ? cat.library : { version: '未知', models: 0, families: 0 };
    const libraryVersion = libraryVersionOf(cat, run);
    const probesVersion = probesVersionOf(cat, run);
    const elapsed = run.startedAt && run.finishedAt ? new Date(String(run.finishedAt)).getTime() - new Date(String(run.startedAt)).getTime() : NaN;
    const tokens = totalTokensOf(results);
    const metaParts: string[] = [];
    const libModels = Number(library.models) || 0;
    const libFamilies = Number(library.families) || 0;
    metaParts.push('指纹库 ' + (libraryVersion ? 'v' + libraryVersion : '版本未知') + (libModels ? '（' + libModels + ' 个模型版本' + (libFamilies ? '，' + libFamilies + ' 个家族' : '') + '）' : ''));
    metaParts.push((probesVersion ? '探针套件 v' + probesVersion + '（' : '探针 ') + (Array.isArray(run.probeIds) && run.probeIds.length > 0 ? run.probeIds.length : probeIds.length) + ' 个' + (probesVersion ? '）' : ''));
    if (Number.isFinite(elapsed) && elapsed >= 0) metaParts.push('用时 ' + formatDuration(elapsed));
    if (tokens > 0) metaParts.push('共约 ' + tokens + ' tokens');
    if (run.startedAt) metaParts.push('开始 ' + (formatTime(run.startedAt) || String(run.startedAt)));

    // 结果区顶部同样展示目录刷新错误（配置区进入结果区后不再渲染，避免用户看不到重试入口）。
    if (snap.catalogError) {
      resultChildren.push(h('div', { key: 'catalog-err', className: 'cuckoo-fp-banner', 'data-tone': 'error', role: 'alert' }, [
        h('span', { key: 't', className: 'cuckoo-fp-banner-text' }, '刷新模型目录失败：' + snap.catalogError + '（指纹库/探针版本可能不是最新）'),
        h('button', { key: 'a', type: 'button', className: 'cuckoo-fp-linkbtn', onClick: () => { void fingerprintStore.loadCatalog(); } }, snap.catalogLoading ? '正在刷新…' : '重试'),
      ]));
    }

    // 进度条
    resultChildren.push(h('div', { key: 'progress', className: 'cuckoo-fp-progress' }, [
      h('div', { key: 'head', className: 'cuckoo-fp-progress-head' }, [
        h('div', { key: 'txt', className: 'cuckoo-fp-progress-text' }, [
          h('span', { key: 'main', className: 'cuckoo-fp-progress-main' }, '已完成 ' + prog.finished + ' / ' + prog.total),
          running && prog.currentLabel ? h('span', { key: 'cur', className: 'cuckoo-fp-progress-current' }, '正在测：' + prog.currentLabel) : null,
          !running && cancelled ? h('span', { key: 'cur', className: 'cuckoo-fp-progress-current' }, '已取消，已保留完成的结果') : null,
          !running && !cancelled ? h('span', { key: 'cur', className: 'cuckoo-fp-progress-current' }, '测试完成') : null,
        ]),
        running ? h('button', {
          key: 'cancel',
          type: 'button',
          className: 'cuckoo-fp-btn',
          'data-variant': 'ghost',
          disabled: snap.busy === 'cancelling',
          onClick: onCancel,
        }, snap.busy === 'cancelling' ? '正在取消…' : '取消') : null,
      ]),
      h('div', {
        key: 'bar',
        className: 'cuckoo-fp-bar',
        role: 'progressbar',
        'aria-label': '测试进度',
        'aria-valuemin': 0,
        'aria-valuemax': prog.total || 1,
        'aria-valuenow': prog.finished,
        'aria-valuetext': '已完成 ' + prog.finished + ' / ' + prog.total,
      }, h('span', { key: 'fill', className: 'cuckoo-fp-bar-fill', style: { width: (prog.total > 0 ? Math.min(100, Math.round((prog.finished / prog.total) * 100)) : 0) + '%' } })),
    ]));

    if (snap.notice) {
      resultChildren.push(h('div', { key: 'notice', className: 'cuckoo-fp-banner', 'data-tone': 'info', role: 'status' }, h('span', { key: 't', className: 'cuckoo-fp-banner-text' }, snap.notice)));
    }
    if (snap.runError) {
      resultChildren.push(h('div', { key: 'runerr', className: 'cuckoo-fp-banner', 'data-tone': 'error', role: 'alert' }, [
        h('span', { key: 't', className: 'cuckoo-fp-banner-text' }, snap.runError),
        snap.runId ? h('button', { key: 'a', type: 'button', className: 'cuckoo-fp-linkbtn', onClick: () => { void fingerprintStore.refreshRun(snap.runId); } }, '重试读取') : null,
      ]));
    }

    // 摘要条 + 只看不一致
    resultChildren.push(h('div', { key: 'summary', className: 'cuckoo-fp-summary' }, [
      h('p', { key: 'txt', className: 'cuckoo-fp-summary-text', 'aria-live': 'polite' }, summaryText(summary)),
      h('button', {
        key: 'filter',
        type: 'button',
        className: 'cuckoo-fp-filter',
        'aria-pressed': onlyMismatch,
        disabled: summary.mismatch === 0 && !onlyMismatch,
        onClick: () => setOnlyMismatch((v: boolean) => !v),
      }, onlyMismatch ? '只看不一致：开' : '只看不一致（' + summary.mismatch + '）'),
    ]));
    resultChildren.push(h('div', { key: 'meta', className: 'cuckoo-fp-meta-line' }, metaParts.join(' · ')));

    if (results.length === 0) {
      resultChildren.push(h('div', { key: 'loading-results', className: 'cuckoo-fp-loading', role: 'status' }, '正在读取测试结果…'));
    } else if (filtered.length === 0) {
      resultChildren.push(h('div', { key: 'no-mismatch', className: 'cuckoo-fp-empty' }, [
        h('div', { key: 't', className: 'cuckoo-fp-empty-title' }, '没有不一致的模型'),
        h('p', { key: 'd', className: 'cuckoo-fp-empty-text' }, '当前结果里没有判定为「不一致」的模型。'),
        h('button', { key: 'a', type: 'button', className: 'cuckoo-fp-btn', onClick: () => setOnlyMismatch(false) }, '显示全部结果'),
      ]));
    }

    const cards = filtered.map((r: any) => {
      const key = targetKey(r.provider, r.model);
      const st = resultStateOf(r);
      const verdict = r.verdict || null;
      const probeList = Array.isArray(r.probes) ? r.probes : [];
      const evOpen = !!expanded[key];
      const evId = 'cuckoo-fp-ev-' + uid + '-' + key.replace(/[^\w-]/g, '_');
      const headline = headlineOf(r);
      const hint = mismatchHintOf(r);
      const cands = candidatesOf(verdict, MAX_CANDIDATES);
      const candLine = cands.length > 0 && (st.state === 'match' || st.state === 'mismatch' || st.state === 'unknown')
        ? (st.state === 'unknown' ? '候选（仅供参考）：' : '候选：') + candidatesSummary(verdict)
        : '';
      const metaBits: string[] = [];
      if (r.ms != null && Number.isFinite(Number(r.ms))) metaBits.push('耗时 ' + formatDuration(r.ms));
      const usageText = formatUsage(r.usage);
      if (usageText) metaBits.push('用量 ' + usageText);
      if (probeList.length > 0) metaBits.push(probeList.length + ' 个探针');
      const children: any[] = [];
      children.push(h('div', { key: 'head', className: 'cuckoo-fp-result-head' }, [
        h('div', { key: 'target', className: 'cuckoo-fp-result-target' }, [
          providerNameOf(r) ? h('span', { key: 'prov', className: 'cuckoo-fp-result-provider' }, providerNameOf(r)) : null,
          h('span', { key: 'model', className: 'cuckoo-fp-result-model', title: configNameOf(r) }, configNameOf(r)),
        ]),
        h('span', { key: 'badge', className: 'cuckoo-fp-badge', 'data-state': st.state }, [h(StateIcon, { key: 'i', state: st.state }), h('span', { key: 't' }, st.label)]),
      ]));
      children.push(h('div', { key: 'headline', className: 'cuckoo-fp-headline' }, headline));
      if (hint) children.push(h('div', { key: 'hint', className: 'cuckoo-fp-hint' }, hint));
      if (candLine) children.push(h('div', { key: 'cands', className: 'cuckoo-fp-candidates' }, candLine));
      if (metaBits.length > 0) {
        children.push(h('div', { key: 'meta', className: 'cuckoo-fp-result-meta' }, metaBits.map((t, i) => h('span', { key: i, className: 'cuckoo-fp-chip' }, t))));
      }
      if (probeList.length > 0) {
        children.push(h('button', {
          key: 'ev-toggle',
          type: 'button',
          className: 'cuckoo-fp-evidence-toggle',
          'aria-expanded': evOpen,
          'aria-controls': evOpen ? evId : undefined,
          onClick: () => setExpanded((prev: any) => ({ ...(prev || {}), [key]: !prev[key] })),
        }, (evOpen ? '收起证据' : '展开证据') + '（' + probeList.length + ' 个探针）'));
      }
      if (evOpen && probeList.length > 0) {
        const probeEls = probeList.map((p: any, idx: number) => {
          const pkey = key + '|' + String(p && p.id != null ? p.id : idx);
          const title = probeTitleOf(probes, p && p.id);
          const rules = evidenceForProbe(verdict, p && p.id);
          const fullOpen = !!expandedProbes[pkey];
          const rawText = String(p && p.text != null ? p.text : '');
          const trunc = truncateText(rawText, 160);
          const shownText = fullOpen ? rawText : trunc.text;
          const pChildren: any[] = [];
          pChildren.push(h('div', { key: 'head', className: 'cuckoo-fp-probe-head' }, [
            h('span', { key: 'title', className: 'cuckoo-fp-probe-title' }, title),
            h('span', { key: 'status', className: 'cuckoo-fp-probe-status', 'data-status': String(p && p.status || '') }, probeStatusLabel(p && p.status)),
            p && p.ms != null && Number.isFinite(Number(p.ms)) ? h('span', { key: 'ms', className: 'cuckoo-fp-probe-ms' }, formatDuration(p.ms)) : null,
          ]));
          if (rules.length > 0) {
            rules.forEach((e: any, i: number) => {
              pChildren.push(h('div', { key: 'rule-' + i, className: 'cuckoo-fp-probe-rule' }, [
                h('span', { key: 'n', className: 'cuckoo-fp-probe-rule-name' }, String(e.rule || '规则')),
                h('span', { key: 'm', className: 'cuckoo-fp-probe-rule-meta' }, '权重 ' + (e.weight != null ? e.weight : '—') + ' · ' + (e.matched ? '命中' : '未命中')),
              ]));
              if (e.excerpt) pChildren.push(h('div', { key: 'ex-' + i, className: 'cuckoo-fp-probe-excerpt' }, '命中片段：' + String(e.excerpt)));
            });
          } else {
            pChildren.push(h('div', { key: 'norule', className: 'cuckoo-fp-probe-rule-none' }, '未命中规则'));
          }
          if (rawText) pChildren.push(h('div', { key: 'text', className: 'cuckoo-fp-probe-text' }, shownText || '（空响应）'));
          if (rawText && trunc.truncated) {
            pChildren.push(h('button', {
              key: 'more',
              type: 'button',
              className: 'cuckoo-fp-linkbtn',
              'aria-expanded': fullOpen,
              onClick: () => setExpandedProbes((prev: any) => ({ ...(prev || {}), [pkey]: !prev[pkey] })),
            }, fullOpen ? '收起全文' : '展开全文'));
          }
          if (p && p.error) pChildren.push(h('div', { key: 'err', className: 'cuckoo-fp-probe-error' }, '错误：' + String(p.error)));
          return h('div', { key: pkey, className: 'cuckoo-fp-probe' }, pChildren);
        });
        children.push(h('div', { key: 'evidence', id: evId, className: 'cuckoo-fp-evidence' }, probeEls));
      }
      return h('li', { key, className: 'cuckoo-fp-result', 'data-state': st.state, 'aria-label': targetLabel(r) + '：' + st.label }, children);
    });
    if (cards.length > 0) {
      resultChildren.push(h('ul', { key: 'results', className: 'cuckoo-fp-results', 'aria-label': '测试结果' }, cards));
    }

    // 底部操作：重试失败项 / 复制报告 / 导出 JSON / 再测一次
    const actions: any[] = [];
    if (retryTargets.length > 0 && !running) {
      actions.push(h('button', { key: 'retry', type: 'button', className: 'cuckoo-fp-btn', 'data-variant': 'primary', disabled: retrying || !!snap.busy, onClick: onRetry }, retrying ? '正在重试…' : '重试失败项（' + retryTargets.length + ' 个）'));
    }
    actions.push(h('button', { key: 'copy', type: 'button', className: 'cuckoo-fp-btn', onClick: () => { void onCopyReport(); } }, '复制报告'));
    actions.push(h('button', { key: 'export', type: 'button', className: 'cuckoo-fp-btn', onClick: () => { void onExportJson(); } }, '导出 JSON'));
    if (!running) {
      actions.push(h('button', { key: 'again', type: 'button', className: 'cuckoo-fp-btn', 'data-variant': 'ghost', title: '返回配置，按当前勾选重新测试', disabled: !!snap.busy, onClick: onReset }, '再测一次'));
    }
    if (feedback) actions.push(h('span', { key: 'fb', className: 'cuckoo-fp-feedback', role: 'status' }, feedback));
    resultChildren.push(h('div', { key: 'actions', className: 'cuckoo-fp-footer-actions' }, actions));
  }

  const body = h('div', { key: 'body', className: 'cuckoo-fp-body' }, run ? resultChildren : configChildren);
  // 底部版本行：优先 catalog 的版本，catalog 缺失/刷新失败时回退 run 上带的版本；都没有则不渲染（不显示空版本号）。
  const footLibraryVersion = libraryVersionOf(cat, run);
  const footProbesVersion = probesVersionOf(cat, run);
  const catVersions = [
    footLibraryVersion ? '指纹库 v' + footLibraryVersion : '',
    footProbesVersion ? '探针套件 v' + footProbesVersion : '',
  ].filter(Boolean).join(' · ');
  const foot = h('div', { key: 'foot', className: 'cuckoo-fp-foot' }, [
    catVersions ? h('div', { key: 'ver', className: 'cuckoo-fp-meta-line' }, catVersions) : null,
    h('p', { key: 'disc', className: 'cuckoo-fp-disclaimer' }, DISCLAIMER),
  ]);
  const dialog = h('div', {
    ref: dialogRef,
    id: dialogId,
    key: 'dialog',
    className: 'cuckoo-fp-dialog',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-labelledby': titleId,
    'aria-describedby': subId,
    tabIndex: -1,
  }, [head, body, foot]);
  const overlay = h('div', { key: 'overlay', className: 'cuckoo-fp-overlay' }, dialog);
  if (typeof document === 'undefined' || !document.body) return null;
  return createPortal(overlay, document.body);
}
