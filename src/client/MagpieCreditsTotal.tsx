import { useMemo } from 'react';
import { Card } from '@astryxdesign/core/Card';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import {
  CREDITS_LOADING_TEXT, CREDITS_PROGRESS_LABEL, creditsAccountLine, creditsProgressVariant, creditsTotalOf, creditsTotalText,
  type CreditsAccountInput, type CreditsUsageEntry,
} from './magpieCreditsTotal.ts';

/**
 * 服务商详情「账号」页签顶部的「所有账号总积分」汇总卡片（纯展示，不发请求、不写数据）。
 * 见 docs/requirements/270102-50n7a5-magpie-credits-total.md：数据随 pd.data 更新，不受 onlyResting 筛选影响。
 * 悬停/键盘聚焦标题可看逐账号明细；汇总区域带 role="group" 与含数值的 aria-label。
 */
export default function MagpieCreditsTotal({ accounts, usageByAccount, loading }: {
  accounts: CreditsAccountInput[];
  usageByAccount: Record<string, CreditsUsageEntry>;
  loading?: boolean;
}) {
  const view = useMemo(() => creditsTotalOf(accounts, usageByAccount), [accounts, usageByAccount]);
  const text = useMemo(() => creditsTotalText(view), [view]);
  const showBar = view.ok && view.total > 0 && view.percent != null;
  const tip = (
    <VStack gap={1.5} padding={1}>
      <Text color="inherit" weight="semibold">{text.title}</Text>
      {view.accounts.map((a) => (
        <HStack key={a.key} hAlign="between" gap={2}>
          <Text color="inherit" type="supporting" className="cuckoo-detail-tip-name">{a.label || a.key}</Text>
          <Text color="inherit" type="supporting" className="cuckoo-detail-tip-value" hasTabularNumbers>{creditsAccountLine(a)}</Text>
        </HStack>
      ))}
    </VStack>
  );
  return (
    <Card padding={3} variant="muted" className="cuckoo-detail-credits-total">
      <VStack gap={2} role="group" aria-label={text.ariaLabel}>
        <HStack gap={3} vAlign="center" hAlign="between" wrap="wrap">
          <HStack gap={2} vAlign="center" wrap="wrap">
            <Tooltip content={tip} placement="below" focusTrigger="always" touchTrigger="tap" delay={120} hasHoverIndication={false}>
              <HStack gap={2} vAlign="center" tabIndex={0} className="cuckoo-detail-credits-total-head">
                <Text weight="semibold">{text.title}</Text>
                {view.ok && view.unit ? <Text type="supporting" color="secondary">{view.unit}</Text> : null}
              </HStack>
            </Tooltip>
          </HStack>
          {view.ok ? (
            <Text type="large" weight="semibold" hasTabularNumbers className="cuckoo-detail-credits-total-value">{text.remainingText}</Text>
          ) : null}
        </HStack>
        {showBar ? (
          <ProgressBar label={CREDITS_PROGRESS_LABEL} isLabelHidden value={view.percent as number} variant={creditsProgressVariant(view.percent)} />
        ) : null}
        {view.ok ? (
          <Text type="supporting" color="secondary" className="cuckoo-detail-credits-total-detail">{text.detailText}</Text>
        ) : (
          <Text type="supporting" color="secondary" role="status" className="cuckoo-detail-credits-total-detail">{loading ? CREDITS_LOADING_TEXT : text.emptyText}</Text>
        )}
      </VStack>
    </Card>
  );
}