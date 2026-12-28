/**
 * 已安装 magpie 插件的「可更新状态」信号源。
 *
 * 侧栏入口（宿主 React 树里的 sidebar.panellist.trailing）和 cuckoo 面板（自带的 React 19 树）不是同一棵 React 树，
 * 不能靠 props / context 传状态；这里用一个与 React 无关的模块级 store 共享同一份快照。
 * 只在这里轮询一次（/cuckoo/magpie/plugin-updates 读的是后端缓存状态，不触发 npm 请求），
 * 两处红点和「已安装」列表订阅同一份快照；面板里查询更新 / 单个更新之后直接 report，红点与列表立刻跟手，不必等下一轮轮询。
 */

export interface PluginUpdateState {
  ok?: boolean;
  checkedAt?: number;
  updates?: any[];
  updatable?: any[];
}

const ENDPOINT = '/cuckoo/magpie/plugin-updates';
const POLL_MS = 30000;

type Listener = (state: PluginUpdateState | null) => void;

let current: PluginUpdateState | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let inflight: Promise<void> | null = null;
const listeners = new Set<Listener>();

/** 只接受成功且带数组字段的快照；报错对象、undefined 一律当作「没有新结果」，保留上一份快照，红点不闪。 */
function normalize(raw: any): PluginUpdateState | null {
  if (!raw || typeof raw !== 'object' || raw.ok === false) return null;
  return {
    ok: true,
    checkedAt: Number(raw.checkedAt) || 0,
    updates: Array.isArray(raw.updates) ? raw.updates : [],
    updatable: Array.isArray(raw.updatable) ? raw.updatable : [],
  };
}

function emit(next: PluginUpdateState | null) {
  if (next === current) return;
  current = next;
  listeners.forEach((fn) => { try { fn(current); } catch (_) { /* 单个订阅者出错不影响其他订阅者 */ } });
}

export function getPluginUpdateState(): PluginUpdateState | null {
  return current;
}

export function getPluginUpdateCount(): number {
  return current && current.updatable ? current.updatable.length : 0;
}

/** 合并并发请求：轮询与面板操作可能同时触发，只发一次。失败时保留上一次快照，红点不闪。 */
export function refreshPluginUpdateState(): Promise<void> {
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const res = await fetch(ENDPOINT);
      if (!res.ok) return;
      const data = await res.json();
      const next = normalize(data);
      if (next) emit(next);
    } catch (_) { /* 后端还没起来时安静地保留旧值 */ }
    finally { inflight = null; }
  })();
  return inflight;
}

/** 面板里拿到更新的快照（查询更新 / 单个更新 / status.pluginUpdates）后写入 store；所有订阅者一起刷新。 */
export function reportPluginUpdateState(raw: any) {
  const next = normalize(raw);
  if (!next) return;
  // 内容相同的快照不重复通知，避免 refreshStatus 每轮触发订阅者重渲染。
  if (current && JSON.stringify(current) === JSON.stringify(next)) return;
  emit(next);
}

/** 订阅可更新状态；首个订阅者启动轮询，最后一个退订时停掉，不留下常驻定时器。 */
export function subscribePluginUpdateState(fn: Listener): () => void {
  listeners.add(fn);
  if (listeners.size === 1) {
    void refreshPluginUpdateState();
    timer = setInterval(() => { void refreshPluginUpdateState(); }, POLL_MS);
  }
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0 && timer) { clearInterval(timer); timer = null; }
  };
}

