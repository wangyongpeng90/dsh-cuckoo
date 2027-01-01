/**
 * 管理页的「不会用？问 AI」弹窗：快捷问题 + 输入框 + 「在新对话中打开」。
 * 弹窗状态放在模块级 store，CuckooPage 只挂载一次 <AskAiDialog />，Magpie 各视图的页头按钮通过 openAskAi() 打开。
 * 点击后永远新建一个对话，把提问写进新对话输入框并聚焦（不自动发送）；用户点发送即可发出。
 * 不常驻：Magpie 工具只在新会话的作用域里启用，其它对话不受影响。
 * 见 docs/requirements/270101-vn587t-magpie-ai-guide.md。
 */
import { useEffect, useState } from 'react';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Button } from '@astryxdesign/core/Button';
import { TextArea } from '@astryxdesign/core/TextArea';
import { Text } from '@astryxdesign/core/Text';
import { VStack, HStack } from '@astryxdesign/core/Stack';
import { Banner } from '@astryxdesign/core/Banner';
import { Icon } from '@astryxdesign/core/Icon';
import { SparklesIcon } from '@heroicons/react/24/outline';
import { ASK_AI_QUICK_QUESTIONS, askAi, revealConversation } from './magpieAskAi';

export interface AskAiDialogState {
  open: boolean;
  draft: string;
  busy: boolean;
  /** 发送后的反馈文案；空串表示还没发送。 */
  feedback: string;
  feedbackTone: 'success' | 'warning';
}

let state: AskAiDialogState = { open: false, draft: '', busy: false, feedback: '', feedbackTone: 'success' };
const listeners = new Set<(next: AskAiDialogState) => void>();

function setState(patch: Partial<AskAiDialogState>) {
  state = { ...state, ...patch };
  listeners.forEach((fn) => { try { fn(state); } catch (_) { /* ignore */ } });
}

/** 打开「不会用？问 AI」弹窗；可预填一个问题。 */
export function openAskAi(question = ''): void {
  setState({ open: true, draft: String(question || ''), busy: false, feedback: '' });
}

export function closeAskAi(): void {
  setState({ open: false, busy: false });
}

/** 测试用：读取/重置 store。 */
export function getAskAiDialogState(): AskAiDialogState {
  return state;
}

export function resetAskAiDialogForTests(): void {
  state = { open: false, draft: '', busy: false, feedback: '', feedbackTone: 'success' };
  listeners.clear();
}

/** 页头的「不会用？问 AI」主入口按钮（Magpie 各视图共用）：大号实心强调色，比状态/刷新等次级操作更显眼。 */
export function AskAiButton({ label = '不会用？问 AI', onOpen }: { label?: string; onOpen?: () => void }) {
  return (
    <Button
      label={label}
      variant="primary"
      size="lg"
      className="cuckoo-ask-ai"
      icon={<Icon icon={SparklesIcon} size="sm" />}
      onClick={() => { if (onOpen) onOpen(); else openAskAi(); }}
    />
  );
}

export default function AskAiDialog() {
  const [s, setS] = useState<AskAiDialogState>(state);
  useEffect(() => {
    const listener = (next: AskAiDialogState) => setS(next);
    listeners.add(listener);
    setS(state);
    return () => { listeners.delete(listener); };
  }, []);

  const submit = async () => {
    const question = s.draft.trim();
    if (!question || s.busy) return;
    setState({ busy: true, feedback: '' });
    try {
      const result = await askAi(question);
      setState({
        busy: false,
        feedback: result.message,
        feedbackTone: result.ok ? 'success' : 'warning',
      });
      // 已在新对话输入框填好提问：切到对话面板，用户点一下发送即可。
      if (result.ok && result.mode === 'draft') revealConversation();
    } catch (error) {
      setState({ busy: false, feedback: '打开新对话失败：' + (error && (error as Error).message ? (error as Error).message : String(error)), feedbackTone: 'warning' });
    }
  };

  // 关闭时整棵弹窗不渲染：Astryx Dialog 关闭后会留在 DOM 里，始终挂载会让其它弹窗统计多出一个 dialog 节点。
  if (!s.open) return null;
  return (
    <Dialog isOpen onOpenChange={(open: boolean) => { if (!open) closeAskAi(); }} purpose="form" width={580}>
      <DialogHeader title="不会用？问 AI 关于 Magpie" subtitle="会打开一个全新的对话，并把写好的提问放进输入框，你点发送即可。" onOpenChange={() => closeAskAi()} />
      <VStack gap={4}>
        <VStack gap={2}>
          <Text type="supporting" color="secondary">常见问题（点击填入，可再修改）</Text>
          <HStack gap={2} wrap="wrap">
            {ASK_AI_QUICK_QUESTIONS.map((q) => (
              <Button key={q} label={q} variant="secondary" size="sm" isDisabled={s.busy} onClick={() => setState({ draft: q, feedback: '' })} />
            ))}
          </HStack>
        </VStack>
        <TextArea
          label="你的问题"
          value={s.draft}
          rows={3}
          placeholder="例如：怎么接入一个新服务？模型为什么没出现在模型选择器里？"
          onChange={(value: string) => setState({ draft: value, feedback: '' })}
        />
        {s.feedback ? (
          <Banner status={s.feedbackTone} title={s.feedbackTone === 'success' ? '已打开新对话' : '没有打开新对话'} description={s.feedback} />
        ) : (
          <Text type="supporting" color="secondary">
            点击后会新建一个对话并把提问写进输入框；Magpie 助手只在这次新对话里启用，其它对话不受影响。涉及安装、卸载、更新、选模型、改路由策略或额度上限时，AI 会直接调用工具执行；需要登录时会把登录链接发给你，点击后在 DSH 侧栏浏览器打开。
          </Text>
        )}
        <HStack gap={2} hAlign="end" wrap="wrap" className="cuckoo-dialog-actions">
          <Button label={s.feedback ? '关闭' : '取消'} variant="ghost" isDisabled={s.busy} onClick={() => closeAskAi()} />
          <Button
            label="在新对话中打开"
            variant="primary"
            icon={<Icon icon={SparklesIcon} size="sm" />}
            isLoading={s.busy}
            isDisabled={!s.draft.trim()}
            onClick={() => { void submit(); }}
          />
        </HStack>
      </VStack>
    </Dialog>
  );
}
