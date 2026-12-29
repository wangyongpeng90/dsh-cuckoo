import { useState, type Dispatch, type SetStateAction } from 'react';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { Icon } from '@astryxdesign/core/Icon';
import { Button } from '@astryxdesign/core/Button';
import { TextInput } from '@astryxdesign/core/TextInput';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Switch } from '@astryxdesign/core/Switch';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Badge } from '@astryxdesign/core/Badge';
import { Grid } from '@astryxdesign/core/Grid';
import { Cog6ToothIcon, BeakerIcon, CheckIcon, ArrowPathIcon } from '@heroicons/react/24/outline';
import { models, type Model } from './sample';

function Editor({ model, close, save }: { model: Model; close: () => void; save: (m: Model) => void }) {
  const [draft, set] = useState<Model>(model);
  const invalid = [draft.output, draft.context].some((x) => x !== '' && !/^[1-9]\d*$/.test(x));
  return (
    <Dialog isOpen onOpenChange={(open) => !open && close()} purpose="form" width={500} maxHeight="92dvh">
      <DialogHeader title="模型设置" subtitle={model.id} onOpenChange={close} />
      <VStack gap={4} isScrollable>
        <TextInput label="显示名" value={draft.name} onChange={(name) => set({ ...draft, name })} />
        <Grid columns={{ minWidth: 160, max: 2 }} gap={3}>
          <TextInput label="上下文窗口" value={draft.context} onChange={(context) => set({ ...draft, context })} />
          <TextInput label="输出上限" value={draft.output} onChange={(output) => set({ ...draft, output })} />
        </Grid>
        {invalid && <Text>请填写正整数或留空</Text>}
        <VStack gap={2}>
          <Text weight="medium">推理档位</Text>
          <HStack gap={4} wrap="wrap">
            {draft.choices.map((e) => (
              <CheckboxInput
                key={e}
                label={e}
                value={draft.efforts.includes(e)}
                onChange={(checked) =>
                  set({
                    ...draft,
                    efforts: checked ? [...draft.efforts, e] : draft.efforts.filter((x) => x !== e),
                  })
                }
              />
            ))}
            {!draft.choices.length && <Text color="secondary">这个模型没有推理档位。</Text>}
          </HStack>
        </VStack>
        <Switch label="支持图片输入" value={draft.image} onChange={(image) => set({ ...draft, image })} />
        <HStack gap={2} hAlign="between" wrap="wrap">
          <Button label="恢复默认" variant="ghost" onClick={() => save(models.find((m) => m.id === model.id)!)} />
          <HStack gap={2}>
            <Button label="取消" onClick={close} />
            <Button
              label="保存"
              variant="primary"
              isDisabled={invalid}
              onClick={() => save({ ...draft, name: draft.name.trim() || model.name })}
            />
          </HStack>
        </HStack>
      </VStack>
    </Dialog>
  );
}
export function Models({ catalog, update }: { catalog: Model[]; update: Dispatch<SetStateAction<Model[]>> }) {
  const [query, search] = useState('');
  const [edit, setEdit] = useState<Model | null>(null);
  const [results, record] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [refreshed, setRefreshed] = useState(false);
  const shown: Model[] = catalog.filter((m) =>
    [m.name, m.id].some((v) => v.toLowerCase().includes(query.trim().toLowerCase())),
  );
  const groups = Array.from(new Set(shown.map((m) => m.maker)));
  const selected = catalog.filter((m) => m.selected);
  const failed = selected.filter((m) => results[m.id] === '失败');
  const testing = Object.values(results).includes('测试中');
  const select = (items: Model[], on: boolean) => {
    const ids = new Set(items.map((m) => m.id));
    update((old) => old.map((m) => (ids.has(m.id) ? { ...m, selected: on } : m)));
  };
  function test(items: Model[]) {
    // 结果按 id 合并，单项与批量测试同时完成不会冲掉之前的记录。
    const patch = (running: boolean) =>
      record((prev) => ({
        ...prev,
        ...Object.fromEntries(
          items.map((m) => [m.id, running ? '测试中' : m.latency ? (m.latency / 1000).toFixed(2) + 's' : '失败']),
        ),
      }));
    patch(true);
    window.setTimeout(() => patch(false), 800);
  }
  return (
    <VStack gap={4}>
      <VStack gap={2} className="modelTools" paddingBlock={2}>
        <HStack hAlign="between" wrap="wrap" gap={2} vAlign="center">
          <HStack gap={2} vAlign="center">
            <Text weight="semibold">模型目录</Text>
            <Badge label={catalog.length} />
            <Button label="全选" variant="ghost" size="sm" onClick={() => select(catalog, true)} />
            <Button label="全不选" variant="ghost" size="sm" onClick={() => select(catalog, false)} />
          </HStack>
          <HStack gap={1} wrap="wrap">
            <Button
              size="sm"
              label="重新获取模型"
              isLoading={loading}
              icon={<Icon icon={ArrowPathIcon} size="sm" />}
              onClick={() => {
                setLoading(true);
                setTimeout(() => {
                  setLoading(false);
                  setRefreshed(true);
                }, 500);
              }}
            />
            <Button
              label="测试模型"
              variant="primary"
              size="sm"
              isDisabled={!selected.length}
              isLoading={testing}
              icon={<Icon icon={BeakerIcon} size="sm" />}
              onClick={() => test(selected)}
            />
          </HStack>
        </HStack>
        <TextInput
          label="筛选模型"
          isLabelHidden
          hasClear
          placeholder="搜索模型名称或 ID"
          value={query}
          onChange={search}
        />
        {query && (
          <Text type="supporting" color="secondary">
            找到 {shown.length} 个模型 · 全选和全不选作用于完整目录
          </Text>
        )}
        {refreshed && (
          <Text type="supporting" color="secondary">
            已重新获取 {catalog.length} 个示例模型
          </Text>
        )}
        {!!failed.length && (
          <HStack vAlign="center" gap={2} wrap="wrap">
            <Text type="supporting">已启用的模型中有 {failed.length} 个测试失败</Text>
            <Button
              size="sm"
              variant="ghost"
              label={'只选可用（取消 ' + failed.length + ' 个）'}
              onClick={() => select(failed, false)}
            />
          </HStack>
        )}
      </VStack>
      {!shown.length && <EmptyState isCompact title="没有匹配的模型" description="尝试其他模型名或清空筛选。" />}
      {groups.map((maker) => {
        const items = shown.filter((m) => m.maker === maker);
        return (
          <VStack key={maker} gap={2}>
            <HStack vAlign="center" gap={2}>
              <Text weight="semibold">{maker}</Text>
              <Text type="supporting" color="secondary">
                {items.length}
              </Text>
            </HStack>
            <Grid columns={{ minWidth: 224, max: 3 }} gap={2}>
              {items.map((m) => (
                <HStack key={m.id} className="modelCell" hAlign="between" vAlign="center" gap={0}>
                  <ToggleButton
                    size="sm"
                    label={m.name}
                    isPressed={m.selected}
                    onPressedChange={(pressed) => select([m], pressed)}
                  >
                    <VStack gap={0.5} hAlign="start">
                      <HStack gap={1} vAlign="center">
                        {m.selected && <Icon icon={CheckIcon} size="sm" />}
                        <Text maxLines={1} type="supporting" weight="semibold" color="inherit">
                          {m.name}
                        </Text>
                      </HStack>
                      <Text
                        type="supporting"
                        color="secondary"
                        title={results[m.id] === '失败' ? '模拟请求超时' : m.id}
                      >
                        {[
                          m.context
                            ? +m.context >= 1000000
                              ? +m.context / 1000000 + 'M'
                              : +m.context >= 1000
                                ? +m.context / 1000 + 'K'
                                : m.context
                            : '',
                          m.free ? '免费' : m.rate ? m.rate + '×' : '',
                          results[m.id],
                        ]
                          .filter(Boolean)
                          .join(' · ') || '默认配置'}
                      </Text>
                    </VStack>
                  </ToggleButton>
                  <HStack gap={0} className="modelActions">
                    <Button
                      label={'测试 ' + m.name}
                      isIconOnly
                      tooltip="测试这个模型"
                      variant="ghost"
                      size="sm"
                      isLoading={results[m.id] === '测试中'}
                      onClick={() => test([m])}
                      icon={<Icon icon={BeakerIcon} size="sm" />}
                    />
                    <Button
                      label={'设置 ' + m.name}
                      isIconOnly
                      tooltip="模型设置"
                      variant="ghost"
                      size="sm"
                      onClick={() => setEdit(m)}
                      icon={<Icon icon={Cog6ToothIcon} size="sm" />}
                    />
                  </HStack>
                </HStack>
              ))}
            </Grid>
          </VStack>
        );
      })}
      {edit && (
        <Editor
          model={edit}
          close={() => setEdit(null)}
          save={(next) => {
            update((old) => old.map((m) => (m.id === next.id ? { ...next, selected: m.selected } : m)));
            setEdit(null);
          }}
        />
      )}
    </VStack>
  );
}
