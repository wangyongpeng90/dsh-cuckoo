import type { ComponentType, ReactNode, SVGProps } from 'react';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { Icon } from '@astryxdesign/core/Icon';
import { Button } from '@astryxdesign/core/Button';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { ArrowLeftIcon, ArrowPathIcon } from '@heroicons/react/24/outline';
import { CuckooBirdIcon } from './icons';

export type StatusTone = 'success' | 'warning' | 'error' | 'accent' | 'neutral';
export type SvgIcon = ComponentType<SVGProps<SVGSVGElement>>;

/** 侧栏头部品牌块：梅子色方块里的小鸟。 */
export function BrandMark() {
  return (
    <HStack className="cuckoo-brand" gap={0} vAlign="center" hAlign="center">
      <Icon icon={CuckooBirdIcon} />
    </HStack>
  );
}

/** 运行状态胶囊：圆点 + 可见文字，颜色不是唯一信号。 */
export function StatusPill({ variant, label }: { variant: StatusTone; label: string }) {
  return (
    <HStack gap={2} vAlign="center" className="cuckoo-live">
      <StatusDot variant={variant} label={label} />
      <Text type="supporting" color="secondary" maxLines={1}>{label}</Text>
    </HStack>
  );
}

/**
 * 可更新提醒红点：纯信号，不单独承载文字。
 * 旁边的可见文案（如「有 N 个插件可更新」）负责说明含义，这里再用 title / aria-label 给悬停与读屏补上同一句话。
 */
export function UpdateDot({ count }: { count: number }) {
  if (!(count > 0)) return null;
  const label = '有 ' + count + ' 个插件可更新';
  return (
    <HStack
      as="span"
      gap={0}
      vAlign="center"
      hAlign="center"
      className="cuckoo-update-dot"
      role="img"
      aria-label={label}
      title={label}
    />
  );
}

/** 每个视图唯一的 h1 + 一句说明 + 全局状态 / 刷新。详情视图可在标题上方加返回按钮。 */
export function PageHeader({
  title,
  description,
  statusVariant = 'neutral',
  statusLabel = '就绪',
  onRefresh,
  isRefreshing = false,
  backLabel,
  onBack,
  actions,
}: {
  title: string;
  description: string;
  statusVariant?: StatusTone;
  statusLabel?: string;
  onRefresh?: () => void;
  isRefreshing?: boolean;
  backLabel?: string;
  onBack?: () => void;
  /** 额外页头动作（如 Magpie 的「不会用？问 AI」主按钮），排在状态与刷新之前。 */
  actions?: ReactNode;
}) {
  return (
    <HStack className="cuckoo-page-head" gap={4} vAlign="end" wrap="wrap">
      <VStack gap={1} className="cuckoo-page-head-text">
        {backLabel && onBack ? (
          <HStack gap={1} vAlign="center" className="cuckoo-back">
            <Button label={backLabel} variant="ghost" size="sm" icon={<Icon icon={ArrowLeftIcon} size="sm" />} onClick={onBack} />
          </HStack>
        ) : null}
        <Heading level={1} type="display-2">{title}</Heading>
        <Text color="secondary">{description}</Text>
      </VStack>
      <HStack gap={2} vAlign="center" wrap="wrap" className="cuckoo-page-head-actions">
        {actions}
        {statusLabel ? <StatusPill variant={statusVariant} label={statusLabel} /> : null}
        {onRefresh ? (
          <Button
            label="刷新"
            variant="secondary"
            size="sm"
            icon={<Icon icon={ArrowPathIcon} size="sm" />}
            isLoading={isRefreshing}
            onClick={onRefresh}
          />
        ) : null}
      </HStack>
    </HStack>
  );
}

/** 区块头：主题色图标块 + h2 + 可选计数与说明。 */
export function SectionHead({
  icon,
  title,
  description,
  meta,
}: {
  icon: SvgIcon;
  title: string;
  description?: ReactNode;
  meta?: string;
}) {
  return (
    <HStack gap={3} vAlign="start" wrap="wrap" className="cuckoo-section-head">
      <HStack gap={0} vAlign="center" hAlign="center" className="cuckoo-section-icon">
        <Icon icon={icon} size="sm" />
      </HStack>
      <VStack gap={1} className="cuckoo-section-head-text">
        <HStack gap={2} vAlign="center" wrap="wrap">
          <Heading level={2}>{title}</Heading>
          {meta ? <Text type="supporting" color="secondary">{meta}</Text> : null}
        </HStack>
        {description ? <Text type="supporting" color="secondary">{description}</Text> : null}
      </VStack>
    </HStack>
  );
}

/** 服务商徽记：Astryx Avatar 语义是人物 / 团队，服务商改用带真实图标的主题色块。 */
export function ProviderMark({ tone, icon, size = 'md' }: { tone: 'plum' | 'bohrium' | 'sensenova'; icon: SvgIcon; size?: 'md' | 'sm' }) {
  return (
    <HStack gap={0} vAlign="center" hAlign="center" className="cuckoo-mark" data-tone={tone} data-size={size}>
      <Icon icon={icon} size={size === 'sm' ? 'sm' : 'lg'} />
    </HStack>
  );
}
