/**
 * 管理页「不会用？问 AI」入口的客户端桥接（按需、只在新会话里生效）。
 *
 * 不常驻：dsh-cuckoo 不在全局注册任何 magpie_* 工具或系统提示词段，其它对话的模型上下文里
 * 不会出现 Magpie 相关内容。只有用户点击「不会用？问 AI」并确认提问时，才：
 *  1. 新建一个独立的 DSH 对话（sessions.create + uiWorkspace.openSession）；
 *  2. 请求宿主只为这个新会话的作用域注册 magpie_* 工具（POST /cuckoo/magpie/ai-session）；
 *  3. 把提问写进新对话的输入框并聚焦（不自动发送）——用户点一下发送按钮就发出去。
 * 提问文本自带使用说明：先读 magpie_guide / docs/magpie-guide.md，写操作直接调用工具执行（不再确认令牌预览），登录走 magpie_login_start 并把链接发成 Markdown 链接，不索要凭据。
 * 宿主服务不可用（独立预览/旧宿主）时回退到剪贴板并广播事件，绝不复用当前会话。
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

/** 等待新会话的输入 shell 可用，把提问填进输入框并聚焦（不提交）。 */
async function fillDraft(sessionId: string, prompt: string): Promise<boolean> {
  const conversation = readService('conversation');
  for (let i = 0; i < 30; i += 1) {
    try {
      const shell = conversation && conversation.input && typeof conversation.input.shell === 'function'
        ? conversation.input.shell(sessionId) : null;
      if (shell) {
        const phase = shell.snapshot && shell.snapshot.phase;
        if (!phase || phase === 'plain' || phase === 'claimed') {
          if (typeof shell.requestDraftInitialization === 'function') {
            const outcome = shell.requestDraftInitialization({ prompt, whenDraftExists: 'replace' });
            if (outcome === 'blocked') { await delay(100); continue; }
          } else if (shell.actions && typeof shell.actions.setDraft === 'function') {
            shell.actions.setDraft(prompt);
          } else {
            await delay(100);
            continue;
          }
          try { if (typeof shell.focus === 'function') shell.focus(); } catch (_) { /* 聚焦失败不影响草稿 */ }
          return true;
        }
      }
    } catch (_) { /* 会话绑定尚未建立，稍后重试 */ }
    await delay(100);
  }
  return false;
}

/**
 * 打开一个新的对话并填好 Magpie 提问；用户点击发送即可发出。
 * 永远新建会话，不复用当前会话；也不自动提交。
 * @param question 用户问题（或快捷问题）
 */
export async function askAi(question: string): Promise<AskAiResult> {
  const prompt = buildAskAiPrompt(question);
  const sessions = readService('sessions');
  const ws = readService('uiWorkspace');
  if (sessions && typeof sessions.create === 'function' && ws && typeof ws.openSession === 'function') {
    try {
      const where = resolveWorkspace();
      const sessionId = await sessions.create(where.workspaceId ? { workspaceId: where.workspaceId } : where.cwd ? { cwd: where.cwd } : {});
      if (typeof sessionId !== 'string' || !sessionId) throw new Error('新建对话没有返回会话 id');
      const toolsArmed = await armSessionTools(sessionId);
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

async function copyFallback(prompt: string, question: string, reason: string): Promise<AskAiResult> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(prompt);
      return { ok: true, mode: 'clipboard', message: reason + '；已把提问复制到剪贴板，请到新对话粘贴发送。' };
    }
  } catch (_) { /* ignore */ }
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent(ASK_AI_EVENT, { detail: { question: String(question || ''), prompt } }));
    }
  } catch (_) { /* ignore */ }
  return { ok: false, mode: 'unavailable', message: reason + '。请打开 DSH 对话，输入问题并提及 Magpie。' };
}
