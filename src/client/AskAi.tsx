/**
 * 管理页的「问 AI」弹窗：快捷问题 + 输入框 + 发送。
 * 弹窗状态放在模块级 store，CuckooPage 只挂载一次 <AskAiDialog />，Magpie 各视图的页头按钮通过 openAskAi() 打开。
 * 发送走 askAi.ts（当前会话输入框 / 新会话草稿 / 剪贴板兜底）；发送成功后切回对话面板让用户看到 AI 回复。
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
import { ChatBubbleLeftRightIcon, SparklesIcon } from '@heroicons/react/24/outline';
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

/** 打开「问 AI」弹窗；可预填一个问题。 */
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

/** 页头的「问 AI」按钮（Magpie 各视图共用）。 */
export function AskAiButton({ label = '问 AI', onOpen }: { label?: string; onOpen?: () => void }) {
  return (
    <Button
      label={label}
      variant="secondary"
      size="sm"
      icon={<Icon icon={ChatBubbleLeftRightIcon} size="sm" />}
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
      // 发送/填入草稿后切回对话面板，让用户直接看到 AI 的回复或待发送草稿。
      if (result.ok && (result.mode === 'sent' || result.mode === 'draft')) revealConversation();
    } catch (error) {
      setState({ busy: false, feedback: '发送失败：' + (error && (error as Error).message ? (error as Error).message : String(error)), feedbackTone: 'warning' });
    }
  };

  // 关闭时整棵弹窗不渲染：Astryx Dialog 关闭后会留在 DOM 里，始终挂载会让其它弹窗统计多出一个 dialog 节点。
  if (!s.open) return null;
  return (
    <Dialog isOpen onOpenChange={(open: boolean) => { if (!open) closeAskAi(); }} purpose="form" width={580}>
      <DialogHeader title="问 AI 关于 Magpie" subtitle="AI 会先读 Magpie 指南、查看当前状态，再给出建议或操作预览。" onOpenChange={() => closeAskAi()} />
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
          <Banner status={s.feedbackTone} title={s.feedbackTone === 'success' ? '已交给 AI' : '没有发送'} description={s.feedback} />
        ) : (
          <Text type="supporting" color="secondary">
            涉及安装、卸载、更新、选模型、改路由策略或额度上限时，AI 会先给出预览并征求你的同意，再执行。
          </Text>
        )}
        <HStack gap={2} hAlign="end" wrap="wrap" className="cuckoo-dialog-actions">
          <Button label={s.feedback ? '关闭' : '取消'} variant="ghost" isDisabled={s.busy} onClick={() => closeAskAi()} />
          <Button
            label="发送给 AI"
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
