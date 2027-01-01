/**
 * 管理页「问 AI」入口的客户端桥接。
 *
 * 管理页是 DSH 插件客户端面板（自带 React 19 树），不能直接调用宿主服务；apply(ctx) 时把宿主 ctx
 * 记下来，点击「问 AI」时：
 *  1. 若当前有会话：通过 conversation.input.shell(sessionId) 填入提问并提交（等价于用户按回车）；
 *  2. 否则用 uiWorkspace.startSession 新建/复用空白会话并填入提问，等会话就绪后再提交；
 *  3. 宿主服务都不可用（例如独立预览/旧宿主）：退回复制到剪贴板，并把提问以 CustomEvent 广播。
 * 提问文本自带使用说明：先读 magpie_guide / docs/magpie-guide.md，写操作先预览再确认。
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

/** 把用户问题包装成给 AI 的提问：附带指南、工具与写操作确认规则。 */
export function buildAskAiPrompt(question: string): string {
  const q = String(question || '').trim();
  return [
    '【dsh-cuckoo · Magpie 使用助手】请帮我处理这个 Magpie 问题：' + q,
    '',
    '请先调用 magpie_guide 工具（或阅读 dsh-cuckoo 插件目录下的 docs/magpie-guide.md），再用 magpie_status / magpie_provider_detail 等只读工具确认实际状态后回答或处理。',
    '涉及写操作（安装、卸载、更新、启用/停用插件、选择模型、改路由策略、改额度上限）时，先调用对应工具获取待确认预览，用中文向我复述并取得明确同意后，再带 confirmToken 调用执行；用户没有同意前不要执行。',
    '不要向我索要密码、验证码、API Key 或 Cookie；需要登录或输入凭据时，请用 magpie_open 带我到管理页对应界面操作。',
  ].join('\n');
}

export interface AskAiResult {
  ok: boolean;
  /** sent=已发到当前会话；draft=已填入新会话草稿；clipboard=已复制；unavailable=没有可用对话通道。 */
  mode: 'sent' | 'draft' | 'clipboard' | 'unavailable';
  sessionId?: string;
  message: string;
}

interface AskAiServices {
  conversation?: any;
  uiWorkspace?: any;
  sessions?: any;
}

let hostCtx: any = null;
const services: AskAiServices = {};

/** 在 entry.tsx 的 apply(ctx) 里登记宿主 ctx，并注入对话相关服务。 */
export function setAskAiHost(ctx: any): void {
  hostCtx = ctx || null;
  services.conversation = undefined;
  services.uiWorkspace = undefined;
  services.sessions = undefined;
  if (!hostCtx || typeof hostCtx.inject !== 'function') return;
  const attach = (name: keyof AskAiServices, deps: string[]) => {
    try {
      hostCtx.inject(deps, (scope: any) => {
        const value = scope && (scope[name] || (typeof scope.get === 'function' ? scope.get(deps[0]) : undefined));
        if (value) services[name] = value;
      });
    } catch (_) { /* 宿主没有该服务时退回复制/事件兜底 */ }
  };
  attach('conversation', ['conversation']);
  attach('uiWorkspace', ['uiWorkspace']);
  attach('sessions', ['sessions']);
}

/** 切回对话主面板（layout.selectPanel(null) 显示 Conversation）。发送后调用，让用户看到 AI 回复或草稿。 */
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
}

/** 测试用：注入服务替身（不经过 Cordis）。 */
export function setAskAiServicesForTests(next: AskAiServices): void {
  services.conversation = next.conversation;
  services.uiWorkspace = next.uiWorkspace;
  services.sessions = next.sessions;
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
    const cur = snap && snap.current;
    if (typeof cur === 'string' && cur) return cur;
    if (cur && typeof cur.id === 'string') return cur.id;
  } catch (_) { /* ignore */ }
  return '';
}

/** 通过会话输入 shell 填入草稿并提交；返回是否成功提交。 */
function submitViaShell(sessionId: string, prompt: string): boolean {
  if (!sessionId) return false;
  const conversation = readService('conversation');
  try {
    const shell = conversation && conversation.input && typeof conversation.input.shell === 'function'
      ? conversation.input.shell(sessionId) : null;
    if (!shell) return false;
    const phase = shell.snapshot && shell.snapshot.phase;
    if (phase && phase !== 'plain' && phase !== 'claimed') return false;
    const actions = shell.actions || {};
    if (typeof actions.setDraft !== 'function' || typeof actions.submit !== 'function') return false;
    actions.setDraft(prompt);
    actions.submit();
    return true;
  } catch (_) { return false; }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 让 AI 处理一个 Magpie 问题。
 * @param question 用户问题（或快捷问题）
 */
export async function askAi(question: string): Promise<AskAiResult> {
  const prompt = buildAskAiPrompt(question);
  const existing = currentSessionId();
  if (existing && submitViaShell(existing, prompt)) {
    return { ok: true, mode: 'sent', sessionId: existing, message: '已发送到当前对话，AI 正在处理。' };
  }
  const ws = readService('uiWorkspace');
  if (ws && typeof ws.startSession === 'function') {
    try {
      ws.startSession(undefined, { prompt, whenDraftExists: 'append' });
    } catch (_) { /* fall through to clipboard */ }
    // 新会话/空白会话的绑定是异步建立的：等它就绪后提交。最多等约 5 秒；失败时草稿已填好，用户按回车即可。
    for (let i = 0; i < 25; i += 1) {
      await delay(200);
      const sid = currentSessionId();
      if (!sid) continue;
      const conversation = readService('conversation');
      let shell: any = null;
      try {
        shell = conversation && conversation.input && typeof conversation.input.shell === 'function'
          ? conversation.input.shell(sid) : null;
      } catch (_) { shell = null; }
      const draft = shell && shell.snapshot && typeof shell.snapshot.draft === 'string' ? shell.snapshot.draft : '';
      if (!shell || !draft || !draft.includes('Magpie')) continue;
      if (submitViaShell(sid, prompt)) {
        return { ok: true, mode: 'sent', sessionId: sid, message: '已在新对话中发送给 AI。' };
      }
      if (i >= 3) return { ok: true, mode: 'draft', sessionId: sid, message: '已把问题填入对话输入框，请按回车发送。' };
    }
    return { ok: true, mode: 'draft', message: '已把问题填入对话输入框，请按回车发送。' };
  }
  // 兜底：复制到剪贴板 + 广播事件（独立预览/旧宿主）。
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(prompt);
      return { ok: true, mode: 'clipboard', message: '当前环境无法直接打开对话，已把提问复制到剪贴板，请粘贴到 DSH 对话输入框发送。' };
    }
  } catch (_) { /* ignore */ }
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent(ASK_AI_EVENT, { detail: { question: String(question || ''), prompt } }));
    }
  } catch (_) { /* ignore */ }
  return { ok: false, mode: 'unavailable', message: '当前环境没有可用的对话入口。请打开 DSH 对话，输入问题并提及 Magpie。' };
}
