/**
 * 管理页侧的 AI 导航接收器。
 *
 * 宿主侧的 magpie_open 工具与 /cuckoo 命令把目标写入 /cuckoo/magpie/ui-nav；这里定时轮询（约 1.2s）
 * 拿到新序列后调用 ctx.layout.selectPanel('cuckoo') 把面板切出来，并把目标写进模块级 store。
 * CuckooPage 订阅 store，切换视图/子页并把服务商详情定位交给 MagpieView。
 * 独立预览环境（没有 ctx.layout / 路由 404）下轮询静默失败，不影响页面。
 * 见 docs/requirements/270101-vn587t-magpie-ai-guide.md。
 */

export interface UiNavTarget {
  view: 'connect' | 'installed' | 'market';
  provider?: string;
  tab?: 'accounts' | 'models' | 'advanced';
}

export interface UiNavRequest {
  /** 本地单调递增 id：同一个 target 重复请求也会得到新 id，触发重新定位。 */
  id: number;
  seq: number;
  target: UiNavTarget;
}

export const UI_NAV_POLL_MS = 1200;

type Listener = (request: UiNavRequest | null) => void;

let lastSeq = 0;
let nextId = 1;
let current: UiNavRequest | null = null;
const listeners = new Set<Listener>();
let hostCtx: any = null;
let timer: ReturnType<typeof setInterval> | null = null;
let inflight = false;
let pollGeneration = 0;

function normalizeTarget(raw: any): UiNavTarget | null {
  if (!raw || typeof raw !== 'object') return null;
  const view = raw.view === 'connect' || raw.view === 'installed' || raw.view === 'market' ? raw.view : null;
  if (!view) return null;
  const target: UiNavTarget = { view };
  if (typeof raw.provider === 'string' && raw.provider.trim()) target.provider = raw.provider.trim();
  if (target.provider && (raw.tab === 'accounts' || raw.tab === 'models' || raw.tab === 'advanced')) target.tab = raw.tab;
  return target;
}

function emit() {
  listeners.forEach((fn) => { try { fn(current); } catch (_) { /* 单个订阅者出错不影响其他订阅者 */ } });
}

export function getUiNavRequest(): UiNavRequest | null {
  return current;
}

export function subscribeUiNav(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** 应用一个导航目标（轮询收到或测试调用）。返回新请求；目标非法返回 null。 */
export function applyUiNavTarget(raw: any, seq = 0): UiNavRequest | null {
  const target = normalizeTarget(raw);
  if (!target) return null;
  current = { id: nextId++, seq: Number(seq) || 0, target };
  emit();
  return current;
}

/** 把主面板切到 cuckoo（宿主布局服务不可用时忽略）。 */
function revealPanel(): void {
  try {
    const layout = hostCtx && hostCtx.layout ? hostCtx.layout : null;
    if (layout && typeof layout.selectPanel === 'function') layout.selectPanel('cuckoo');
  } catch (_) { /* 面板可能尚未注册（刚启动/热重载），忽略 */ }
}

export function setUiNavHost(ctx: any): void {
  hostCtx = ctx || null;
}

/** 立即轮询一次（/cuckoo 命令执行后调用，缩短导航延迟）。 */
export async function pollUiNavNow(): Promise<void> {
  if (inflight) return;
  inflight = true;
  const generation = pollGeneration;
  try {
    const res = await fetch('/cuckoo/magpie/ui-nav?after=' + lastSeq);
    if (!res || !res.ok) return;
    const data = await res.json();
    if (generation !== pollGeneration) return;
    if (!data || data.ok !== true || !data.target) return;
    const seq = Number(data.seq) || 0;
    if (seq <= lastSeq) return;
    lastSeq = seq;
    const applied = applyUiNavTarget(data.target, seq);
    if (applied) revealPanel();
  } catch (_) {
    /* 网络/路由不可用：保持静默，下一轮再试 */
  } finally {
    inflight = false;
  }
}

/** 启动轮询；重复调用会先停掉旧定时器。返回停止函数。 */
export function startUiNavPolling(ctx?: any): () => void {
  if (ctx) hostCtx = ctx;
  stopUiNavPolling();
  pollGeneration += 1;
  timer = setInterval(() => { void pollUiNavNow(); }, UI_NAV_POLL_MS);
  return () => stopUiNavPolling();
}

export function stopUiNavPolling(): void {
  if (timer !== null) { clearInterval(timer); timer = null; }
  pollGeneration += 1;
}

/** 测试用：清空 store 与轮询状态。 */
export function resetUiNavForTests(): void {
  stopUiNavPolling();
  lastSeq = 0;
  nextId = 1;
  current = null;
  hostCtx = null;
  inflight = false;
  listeners.clear();
}
