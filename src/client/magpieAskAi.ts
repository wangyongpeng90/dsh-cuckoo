/**
 * 管理页「不会用？问 AI」入口的客户端桥接（按需、只在新会话里生效）。
 *
 * 不常驻：dsh-cuckoo 不在全局注册任何 magpie_* 工具或系统提示词段，其它对话的模型上下文里
 * 不会出现 Magpie 相关内容。只有用户点击「不会用？问 AI」并确认提问时，才：
 *  1. 新建一个独立的 DSH 对话（sessions.create + uiWorkspace.openSession）；
 *  2. 请求宿主只为这个新会话的作用域注册 magpie_* 工具（POST /cuckoo/magpie/ai-session）；
 *  3. 把提问写进新对话的输入框并聚焦（不自动发送）——用户点一下发送按钮就发出去。
 * 提问文本自带使用说明：先读 magpie_guide / docs/magpie-guide.md，写操作直接调用工具执行（不再确认令牌预览），登录走 magpie_login_start 并把链接发成 Markdown 链接，不索要凭据。
 * 宿主服务不可用（独立预览/旧宿主）时回退到剪贴板，并无论剪贴板成败都广播一次 cuckoo:ask-ai 事件，绝不复用当前会话。
 * 见 docs/requirements/270101-vn587t-magpie-ai-guide.md。
 */

export const ASK_AI_EVENT = 'cuckoo:ask-ai';

export const ASK_AI_QUICK_QUESTIONS: string[] = [
  '怎么接入一个新服务？',
  '模型为什么没出现在对话的模型选择器里？',
  '账号为什么在休息中？怎么恢复？',
  '怎么把额度使用上限改成 50%？',
  '怎么更新已安装的 Magpie 插件？',
];

/**
 * 「不会用？问 AI」弹窗的模块级 store（纯状态，无 React 依赖，便于在 Node 测试里直接断言）。
 * AskAi.tsx 的 <AskAiDialog /> 订阅它；CuckooPage 只挂载一次弹窗，Magpie 各视图的页头按钮通过 openAskAi() 打开。
 * 关闭时清空 draft/feedback/feedbackTone/busy，避免上次的反馈残留到下一次打开。
 */
export interface AskAiDialogState {
  open: boolean;
  draft: string;
  busy: boolean;
  /** busy 期间的进度文案（如「正在打开新对话并写入提问…」）；空闲时为空串。 */
  progress: string;
  /** 发送后的反馈文案；空串表示还没发送。 */
  feedback: string;
  feedbackTone: 'success' | 'warning';
}

const INITIAL_ASK_AI_DIALOG_STATE: AskAiDialogState = { open: false, draft: '', busy: false, progress: '', feedback: '', feedbackTone: 'success' };
let askAiDialogState: AskAiDialogState = { ...INITIAL_ASK_AI_DIALOG_STATE };
const askAiDialogListeners = new Set<(next: AskAiDialogState) => void>();

/** 合并更新弹窗状态并通知订阅者（React 组件用 subscribeAskAiDialog 订阅）。 */
export function setAskAiDialogState(patch: Partial<AskAiDialogState>): void {
  askAiDialogState = { ...askAiDialogState, ...patch };
  askAiDialogListeners.forEach((fn) => { try { fn(askAiDialogState); } catch (_) { /* ignore */ } });
}

/** 订阅弹窗状态变化；返回取消订阅函数。 */
export function subscribeAskAiDialog(listener: (next: AskAiDialogState) => void): () => void {
  askAiDialogListeners.add(listener);
  return () => { askAiDialogListeners.delete(listener); };
}

/** 打开「不会用？问 AI」弹窗；可预填一个问题，并清掉上一次的反馈与忙碌态。 */
export function openAskAi(question = ''): void {
  setAskAiDialogState({ open: true, draft: String(question || ''), busy: false, progress: '', feedback: '', feedbackTone: 'success' });
}

/** 关闭弹窗：open/busy/progress/draft/feedback/feedbackTone 全部复位，避免残留到下一次打开。 */
export function closeAskAi(): void {
  setAskAiDialogState({ open: false, busy: false, progress: '', feedback: '', feedbackTone: 'success', draft: '' });
}

/** 测试用：读取/重置弹窗 store。 */
export function getAskAiDialogState(): AskAiDialogState {
  return askAiDialogState;
}

export function resetAskAiDialogForTests(): void {
  askAiDialogState = { ...INITIAL_ASK_AI_DIALOG_STATE };
  askAiDialogListeners.clear();
}

/** 把用户问题包装成给 AI 的提问：附带指南、工具与直接执行规则、登录链接引导。 */
export function buildAskAiPrompt(question: string): string {
  const q = String(question || '').trim();
  return [
    '【dsh-cuckoo · Magpie 使用助手】请帮我处理这个 Magpie 问题：' + q,
    '',
    '请先调用 magpie_guide 工具（或阅读 dsh-cuckoo 插件目录下的 docs/magpie-guide.md），再用 magpie_status / magpie_provider_detail 等只读工具确认实际状态后回答或处理。',
    '推荐插件时用 magpie_market_search（默认 sort=hot 按热度排序），把每个插件的 links.npm 或 links.github 用 Markdown 链接发给我，并说明热度/是否已安装。',
    '用户明确要求安装、卸载、更新、启用/停用插件、选择模型、改路由策略或改额度上限时，直接调用对应 magpie_* 工具执行，不需要再向用户要确认；有多个候选或不确定时先说明你的选择。',
    '需要登录时调用 magpie_login_start 获取登录链接，把链接用 Markdown 链接发给我（我点击后会在 DSH 侧栏浏览器打开）；完成后调用 magpie_login_status 确认结果。不要向我索要密码、验证码、API Key 或 Cookie；遇到必须在管理页输入的方式（密码或普通 API Key），直接告诉我到「cuckoo 管理页 → Magpie → 已安装 → 该服务商 → 账号 → 添加账号」操作，不要自动跳转页面。',
  ].join('\n');
}

export interface AskAiResult {
  ok: boolean;
  /** draft=已在新对话输入框填好提问（等待用户点发送）；clipboard=已复制；unavailable=没有可用对话通道。 */
  mode: 'draft' | 'clipboard' | 'unavailable';
  sessionId?: string;
  /** 新会话的 Magpie 工具是否已成功启用（仅该会话生效）。 */
  toolsArmed?: boolean;
  message: string;
}

interface AskAiServices {
  conversation?: any;
  uiWorkspace?: any;
  sessions?: any;
  workspaces?: any;
}

let hostCtx: any = null;
const services: AskAiServices = {};

/** 在 entry.tsx 的 apply(ctx) 里登记宿主 ctx，并注入对话相关服务。 */
export function setAskAiHost(ctx: any): void {
  hostCtx = ctx || null;
  services.conversation = undefined;
  services.uiWorkspace = undefined;
  services.sessions = undefined;
  services.workspaces = undefined;
  if (!hostCtx || typeof hostCtx.inject !== 'function') return;
  const attach = (name: keyof AskAiServices, deps: string[]) => {
    try {
      hostCtx.inject(deps, (scope: any) => {
        const value = scope && (scope[name] || (typeof scope.get === 'function' ? scope.get(deps[0]) : undefined));
        if (value) services[name] = value;
      });
    } catch (_) { /* 宿主没有该服务时退回剪贴板兜底 */ }
  };
  attach('conversation', ['conversation']);
  attach('uiWorkspace', ['uiWorkspace']);
  attach('sessions', ['sessions']);
  attach('workspaces', ['workspaces']);
}

/** 切回对话主面板（layout.selectPanel(null) 显示 Conversation）。 */
export function revealConversation(): void {
  try {
    const layout = hostCtx && hostCtx.layout ? hostCtx.layout : null;
    if (layout && typeof layout.selectPanel === 'function') layout.selectPanel(null);
  } catch (_) { /* 布局服务不可用时保持当前面板 */ }
}

/** 测试用：重置登记的服务。 */
export function resetAskAiHostForTests(): void {
  hostCtx = null;
  services.conversation = undefined;
  services.uiWorkspace = undefined;
  services.sessions = undefined;
  services.workspaces = undefined;
}

/** 测试用：注入服务替身（不经过 Cordis）。 */
export function setAskAiServicesForTests(next: AskAiServices): void {
  services.conversation = next.conversation;
  services.uiWorkspace = next.uiWorkspace;
  services.sessions = next.sessions;
  services.workspaces = next.workspaces;
}

function readService(name: keyof AskAiServices): any {
  if (services[name]) return services[name];
  if (!hostCtx) return null;
  try {
    const value = typeof hostCtx.get === 'function' ? hostCtx.get(name) : hostCtx[name];
    if (value) services[name] = value;
    return value || null;
  } catch (_) { return null; }
}

/**
 * 从 SessionListState.byId（对象或 Map）里挑最近更新的会话 id。
 * 真实 DSH 的 SessionListState 只有 { ids, byId, phase, projectionsBySession }，没有 current 字段；
 * byId 每行是 SessionSummary，带 id 与 updatedAt（毫秒时间戳）。读不到时间戳时退回第一行，保证有值可用。
 */
function latestSessionIdFromList(snap: any): string {
  if (!snap || typeof snap !== 'object') return '';
  const byId = snap.byId;
  if (!byId || typeof byId !== 'object') return '';
  let entries: Array<[string, any]>;
  try {
    entries = typeof byId.entries === 'function' ? Array.from(byId.entries()) : Object.entries(byId);
  } catch (_) { return ''; }
  let bestId = '';
  let bestAt = -Infinity;
  for (const [key, row] of entries) {
    const rowId = row && typeof row.id === 'string' && row.id
      ? row.id
      : row && typeof row.sessionId === 'string' && row.sessionId
        ? row.sessionId
        : typeof key === 'string' ? key : '';
    if (!rowId) continue;
    const candidates = row && typeof row === 'object'
      ? [row.updatedAt, row.lastActivityAt, row.lastUsedAt, row.createdAt]
      : [];
    let at = -Infinity;
    for (const value of candidates) {
      if (typeof value === 'number' && Number.isFinite(value)) at = Math.max(at, value);
      else if (typeof value === 'string' && value) {
        const parsed = Date.parse(value);
        if (Number.isFinite(parsed)) at = Math.max(at, parsed);
      }
    }
    if (!bestId || at > bestAt) { bestId = rowId; bestAt = at; }
  }
  return bestId;
}

function currentSessionId(): string {
  const ws = readService('uiWorkspace');
  try {
    const id = ws && ws.selection && typeof ws.selection.getSnapshot === 'function'
      ? ws.selection.getSnapshot()?.sessionId : '';
    if (typeof id === 'string' && id) return id;
  } catch (_) { /* fall through */ }
  const sessions = readService('sessions');
  try {
    const snap = sessions && sessions.list && typeof sessions.list.getSnapshot === 'function' ? sessions.list.getSnapshot() : null;
    // 真实 DSH：SessionListState 没有 current，按 byId 里最近更新（updatedAt）的会话取。
    const latest = latestSessionIdFromList(snap);
    if (latest) return latest;
    // 兼容旧宿主/测试替身里的 current 字段（字符串或 { id }）。
    const cur = snap && snap.current;
    if (typeof cur === 'string' && cur) return cur;
    if (cur && typeof cur.id === 'string') return cur.id;
  } catch (_) { /* ignore */ }
  return '';
}

/** 当前会话所在的工作区；找不到时退回第一个工作区。 */
function resolveWorkspace(): { workspaceId?: string; cwd?: string } {
  const workspaces = readService('workspaces');
  try {
    const snap = workspaces && workspaces.list && typeof workspaces.list.getSnapshot === 'function' ? workspaces.list.getSnapshot() : null;
    const items = Array.isArray(snap && snap.items) ? snap.items : [];
    if (!items.length) return {};
    const current = currentSessionId();
    const currentItem = current ? items.find((item: any) => item && Array.isArray(item.sessionIds) && item.sessionIds.includes(current)) : null;
    const chosen = currentItem || items[0];
    if (!chosen) return {};
    if (typeof chosen.workspaceId === 'string' && chosen.workspaceId) return { workspaceId: chosen.workspaceId };
    if (typeof chosen.path === 'string' && chosen.path) return { cwd: chosen.path };
  } catch (_) { /* fall through */ }
  return {};
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 请宿主只为该会话的作用域启用 magpie_* 工具；返回是否成功。 */
async function armSessionTools(sessionId: string): Promise<boolean> {
  try {
    const res = await fetch('/cuckoo/magpie/ai-session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId }),
    });
    if (!res || !res.ok) return false;
    const data = await res.json();
    return !!(data && data.ok === true && data.armed === true);
  } catch (_) { return false; }
}

/**
 * fillDraft 的等待策略（见 docs/requirements/270101-vn587t-magpie-ai-guide.md）：
 * - 新会话刚 openSession 时，真实 DSH 的 conversation.input.shell(id) 会抛
 *   `session "<id>" resolved no binding`，直到会话 binding 建立；每次 100ms 重试，
 *   总上限 20 次（约 2 秒），避免用户点完按钮干等 3 秒以上才看到失败提示。
 * - shell.snapshot.phase 的真实枚举是 'plain' | 'adjudicating' | 'claimed' | 'submitting' | 'sending'
 *   （SessionInputShell 的 InputState）。plain / claimed / 空 才可写入；adjudicating / submitting / sending
 *   或未知新 phase 时输入框只读，等待其回落到可写状态，但不额外延长总上限。
 * - requestDraftInitialization 的真实返回枚举是 'applied' | 'preserved' | 'blocked'
 *   （DraftInitializationResult；旧宿主/测试替身可能返回 'replaced' / 'ok' / undefined）。
 *   只有 blocked 与 preserved 需要重试：blocked 最多连续重试 3 次（每次 100ms），
 *   仍 blocked 就快速失败（输入框没有就绪），不再傻等；preserved 表示草稿被保留（replace 下不应出现），
 *   按失败重试，受同一个总上限约束。
 * - 没有 requestDraftInitialization 的旧 shell 走 shell.actions.setDraft(prompt) 回退（写入前同样要求 phase 可写）。
 */
const FILL_MAX_ATTEMPTS = 20;
const FILL_RETRY_DELAY_MS = 100;
/** blocked / preserved 的连续重试上限：超过就快速失败（约 3×100ms），不拖满 2 秒总上限。 */
const FILL_REJECT_MAX_RETRIES = 3;

type FillOutcome = 'ok' | 'retry' | 'blocked' | 'preserved';

function isWritablePhase(phase: unknown): boolean {
  return !phase || phase === 'plain' || phase === 'claimed';
}

function applyDraftOnce(shell: any, prompt: string): FillOutcome {
  // snapshot 只读一次：真实 DSH 的 get snapshot() 返回发布态快照，读两次可能拿到不同相位。
  const snap = shell.snapshot;
  const phase = snap && snap.phase;
  // 真实 DSH 的 InputState.phase：adjudicating / submitting / sending（或未来新增的只读态）期间编辑器只读，等它回落。
  if (!isWritablePhase(phase)) return 'retry';
  if (typeof shell.requestDraftInitialization === 'function') {
    const outcome = shell.requestDraftInitialization({ prompt, whenDraftExists: 'replace' });
    // 真实枚举 DraftInitializationResult = 'applied' | 'preserved' | 'blocked'：
    // blocked = 已销毁或正在提交；preserved = 草稿被保留（whenDraftExists:'replace' 下不应出现，按失败重试）。
    if (outcome === 'blocked') return 'blocked';
    if (outcome === 'preserved') return 'preserved';
    // 'applied'（真实 DSH）以及旧实现/无返回值的 'replaced' / 'ok' / undefined 都视为成功。
    return 'ok';
  }
  if (shell.actions && typeof shell.actions.setDraft === 'function') {
    shell.actions.setDraft(prompt);
    return 'ok';
  }
  return 'retry';
}

/** 等待新会话的输入 shell 可用，把提问填进输入框并聚焦（不提交）。 */
async function fillDraft(sessionId: string, prompt: string): Promise<boolean> {
  const conversation = readService('conversation');
  let blockedCount = 0;
  let preservedCount = 0;
  for (let attempt = 0; attempt < FILL_MAX_ATTEMPTS; attempt += 1) {
    let outcome: FillOutcome = 'retry';
    try {
      const shell = conversation && conversation.input && typeof conversation.input.shell === 'function'
        ? conversation.input.shell(sessionId) : null;
      if (shell) outcome = applyDraftOnce(shell, prompt);
      if (outcome === 'ok' && shell) {
        try { if (typeof shell.focus === 'function') shell.focus(); } catch (_) { /* 聚焦失败不影响草稿 */ }
        return true;
      }
    } catch (_) { /* 会话绑定尚未建立（resolved no binding），稍后重试 */ outcome = 'retry'; }
    if (outcome === 'blocked') {
      blockedCount += 1;
      if (blockedCount > FILL_REJECT_MAX_RETRIES) return false;
    } else if (outcome === 'preserved') {
      preservedCount += 1;
      if (preservedCount > FILL_REJECT_MAX_RETRIES) return false;
    }
    if (attempt < FILL_MAX_ATTEMPTS - 1) await delay(FILL_RETRY_DELAY_MS);
  }
  return false;
}

/** askAi 的可选进度回调：弹窗在 busy 期间展示当前阶段（正在新建对话 / 启用工具 / 打开新对话并写入提问）。 */
export interface AskAiProgressOptions {
  onProgress?: (text: string) => void;
}

/**
 * 打开一个新的对话并填好 Magpie 提问；用户点击发送即可发出。
 * 永远新建会话，不复用当前会话；也不自动提交。
 * @param question 用户问题（或快捷问题）
 */
export async function askAi(question: string, options: AskAiProgressOptions = {}): Promise<AskAiResult> {
  const prompt = buildAskAiPrompt(question);
  const report = (text: string) => {
    try { if (options && typeof options.onProgress === 'function') options.onProgress(text); } catch (_) { /* 进度回调异常不影响主流程 */ }
  };
  const sessions = readService('sessions');
  const ws = readService('uiWorkspace');
  if (sessions && typeof sessions.create === 'function' && ws && typeof ws.openSession === 'function') {
    try {
      const where = resolveWorkspace();
      report('正在新建对话…');
      const sessionId = await sessions.create(where.workspaceId ? { workspaceId: where.workspaceId } : where.cwd ? { cwd: where.cwd } : {});
      if (typeof sessionId !== 'string' || !sessionId) throw new Error('新建对话没有返回会话 id');
      report('正在为新对话启用 Magpie 工具…');
      const toolsArmed = await armSessionTools(sessionId);
      report('正在打开新对话并写入提问…');
      ws.openSession(sessionId);
      const filled = await fillDraft(sessionId, prompt);
      if (filled) {
        return {
          ok: true,
          mode: 'draft',
          sessionId,
          toolsArmed,
          message: toolsArmed
            ? '已在新对话中填好提问，点击发送即可。'
            : '已在新对话中填好提问，点击发送即可（Magpie 工具未能启用，AI 可能只能阅读指南文件）。',
        };
      }
      return { ok: false, mode: 'unavailable', sessionId, toolsArmed, message: '新对话已打开，但输入框没有就绪；请在新对话里粘贴问题发送。' };
    } catch (error) {
      const text = error && (error as Error).message ? (error as Error).message : String(error);
      // 新建失败时不悄悄复用当前会话：回退到剪贴板，由用户决定贴到哪里。
      return copyFallback(prompt, question, '新建对话失败：' + text);
    }
  }
  return copyFallback(prompt, question, '当前环境没有可用的对话入口');
}

/** 广播 cuckoo:ask-ai 自定义事件（宿主/其它插件可监听）；广播失败不能影响返回值。 */
function broadcastAskAi(question: string, prompt: string): void {
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent(ASK_AI_EVENT, { detail: { question: String(question || ''), prompt } }));
    }
  } catch (_) { /* ignore */ }
}

async function copyFallback(prompt: string, question: string, reason: string): Promise<AskAiResult> {
  let copied = false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(prompt);
      copied = true;
    }
  } catch (_) { /* 剪贴板不可用时继续走事件广播兜底 */ }
  // 需求：无论剪贴板成功还是失败都广播一次 cuckoo:ask-ai；广播异常已由 broadcastAskAi 吞掉。
  broadcastAskAi(question, prompt);
  if (copied) return { ok: true, mode: 'clipboard', message: reason + '；已把提问复制到剪贴板，请到新对话粘贴发送。' };
  return { ok: false, mode: 'unavailable', message: reason + '。请打开 DSH 对话，输入问题并提及 Magpie。' };
}
