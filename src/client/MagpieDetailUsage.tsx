import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { Icon } from '@astryxdesign/core/Icon';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import { ClockIcon } from '@heroicons/react/24/outline';
import {
  quotaPercentLabel, ringAriaLabel,
  type AccountStateView, type UsageRingSummary, type TipWindowRowView, type usageResetSchedule,
} from './magpieDetail';

function Ring({ pct, large = false }: { pct: number | null; large?: boolean }) {
  const size = large ? 56 : 20;
  const progress = pct == null ? 0 : Math.min(100, Math.max(0, pct));
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      stroke="currentColor"
      strokeWidth={large ? 2.7 : 3.4}
      aria-hidden="true"
    >
      <circle cx="16" cy="16" r="13.5" opacity={pct == null ? 0.48 : large ? 0.13 : 0.21} />
      {progress > 0 && (
        <circle
          cx="16"
          cy="16"
          r="13.5"
          pathLength="100"
          strokeDasharray={progress + ' 100'}
          strokeLinecap="round"
          transform="rotate(-90 16 16)"
        />
      )}
      {large && pct != null && (
        <text
          x="16"
          y="16.5"
          textAnchor="middle"
          dominantBaseline="middle"
          stroke="none"
          fill="currentColor"
          fontSize="7.6"
          fontWeight="700"
        >
          {quotaPercentLabel(progress)}
        </text>
      )}
      {pct == null && <path d="M12 16h8" strokeWidth="2" strokeLinecap="round" />}
    </svg>
  );
}

type Meter = TipWindowRowView;

// 见 261229-co9vms。小环的颜色只跟随账号状态，弧长与展开的主额度取自同一窗口。
// 文字状态放在可聚焦、可点按的提示里，避免在大量账号中再占一列。
export function DetailUsageRing({ label, state, rows, summary, meta, note }: {
  label: string;
  state: AccountStateView;
  rows: Meter[];
  summary: UsageRingSummary;
  meta: string;
  note: string;
}) {
  const main = rows.find((row) => row.source === summary.main);
  const tip = (
    <VStack gap={1.5} padding={1}>
      <HStack hAlign="between" gap={4}>
        <Text color="inherit" weight="semibold" className="cuckoo-detail-tip-name">{label}</Text>
        <Text color="inherit" type="supporting">{state.label}</Text>
      </HStack>
      {note && <Text color="inherit" type="supporting" className="cuckoo-detail-tip-name">{note}</Text>}
      {main && main.percent != null && (
        <Text color="inherit" weight="semibold">
          {[main.name, summary.text, main.remaining].filter(Boolean).join(' · ')}
        </Text>
      )}
      {rows.map((row) => (
        <HStack key={row.key} hAlign="between" gap={2}>
          <Text color="inherit" type="supporting" className="cuckoo-detail-tip-name">{row.name}</Text>
          <Text className="cuckoo-detail-tip-value" color="inherit" type="supporting" hasTabularNumbers weight={row.high ? 'semibold' : undefined}>
            {row.detail}
          </Text>
        </HStack>
      ))}
      {meta && <Text color="inherit" type="supporting" className="cuckoo-detail-tip-name">{meta}</Text>}
      {!meta && !rows.length && <Text color="inherit" type="supporting">暂无用量数据</Text>}
    </VStack>
  );
  return (
    <Tooltip content={tip} placement="end" focusTrigger="always" touchTrigger="tap" delay={100} hasHoverIndication={false}>
      <HStack tabIndex={0} role="img" aria-label={ringAriaLabel(label, state, summary)}
        vAlign="center" hAlign="center" className={'cuckoo-detail-ring cuckoo-detail-ring-' + state.state}>
        <Ring pct={summary.percent} />
      </HStack>
    </Tooltip>
  );
}

/** 账号行只展示去重的时长。悬停或键盘聚焦时，列出各窗口具体的本地日期和时间。 */
export function DetailResetSchedule({ schedule }: { schedule?: ReturnType<typeof usageResetSchedule> }) {
  const summary = (
    <HStack gap={1} vAlign="center" className="cuckoo-detail-next-reset" tabIndex={schedule ? 0 : undefined}>
      <Icon icon={ClockIcon} size="xsm" />
      <Text type="supporting" color="secondary">重置</Text>
      <Text type="supporting" weight="medium" hasTabularNumbers>{schedule?.label || '—'}</Text>
    </HStack>
  );
  if (!schedule) return summary;
  const tip = (
    <VStack gap={2} padding={1}>
      <Text color="inherit" weight="semibold">额度重置 · 本地时间</Text>
      {schedule.groups.map((group) => (
        <VStack key={group.at} gap={0.5}>
          <Text color="inherit" className="cuckoo-detail-tip-name" type="supporting">{group.names}</Text>
          <Text color="inherit" type="supporting" weight="semibold" hasTabularNumbers>
            {group.duration}后 · {group.stamp}
          </Text>
        </VStack>
      ))}
    </VStack>
  );
  return (
    <Tooltip content={tip} placement="start" focusTrigger="always" touchTrigger="none" delay={120} hasHoverIndication={false}>
      {summary}
    </Tooltip>
  );
}

function Reading({ meter: m, main = false }: { meter: Meter; main?: boolean }) {
  return (
    <HStack gap={1} vAlign="center" wrap="wrap" className="cuckoo-quota-reading">
      <Text weight="semibold" size={main ? 'xl' : 'lg'} hasTabularNumbers>
        {m.amount || (m.percent == null ? '—' : quotaPercentLabel(m.percent))}
      </Text>
      {m.limit && <Text type="supporting" color="secondary" hasTabularNumbers>/ {m.limit}</Text>}
    </HStack>
  );
}

function ResetTime({ meter: m, long = false }: { meter: Meter; long?: boolean }) {
  if (!m.reset) return null;
  return (
    <HStack gap={1} vAlign="center" className="cuckoo-quota-reset">
      <Icon icon={ClockIcon} size="xsm" />
      <Text type="supporting" color="inherit" hasTabularNumbers>
        {long ? m.reset : m.reset.replace(/后重置$/, '')}
      </Text>
    </HStack>
  );
}

function UsageItem({ meter: m, main = false }: { meter: Meter; main?: boolean }) {
  const full = m.percent != null && m.percent >= 100;
  const percent = m.percent == null ? '' : full ? '已用完' : quotaPercentLabel(m.percent);
  const info = [m.name, m.detail, m.remaining].filter(Boolean).join(' · ');
  const cls = 'cuckoo-usage-cell' + (m.high ? ' cuckoo-quota-warn' : '');
  return (
    <Tooltip content={info} delay={120} focusTrigger="always" touchTrigger="tap" hasHoverIndication={false}>
      {main ? (
        <HStack className={cls + ' cuckoo-quota-main'} vAlign="center" gap={3} tabIndex={0} role="group" aria-label={info}>
          <Ring pct={m.percent} large />
          <VStack className="cuckoo-quota-primary" gap={0.5}>
            <Text type="supporting" weight="medium" color="secondary" maxLines={1}>
              {m.name}{full ? ' · 已用完' : m.percent != null ? ' · 已用' : ''}
            </Text>
            {(m.amount || m.percent == null) && <Reading meter={m} main />}
            <ResetTime meter={m} long />
          </VStack>
        </HStack>
      ) : (
        <VStack className={cls + ' cuckoo-quota-part'} tabIndex={0} gap={1} role="group" aria-label={info}>
          <HStack gap={1} hAlign="between" vAlign="center" className="cuckoo-quota-label">
            <Text weight="medium" color="secondary" type="supporting" maxLines={1}>{m.name}</Text>
            {percent && (m.amount || full) && <Text type="supporting" color="inherit" hasTabularNumbers weight="semibold">{percent}</Text>}
          </HStack>
          <HStack gap={1} vAlign="center" hAlign="between" wrap="wrap">
            <Reading meter={m} />
            <ResetTime meter={m} />
          </HStack>
          {m.percent != null && (
            <ProgressBar label={m.name + '已用'} value={m.percent} isLabelHidden variant={m.high ? 'warning' : 'accent'} />
          )}
        </VStack>
      )}
    </Tooltip>
  );
}

export function DetailQuota({ rows, summary }: { rows: Meter[]; summary: UsageRingSummary }) {
  const main = rows.find((r) => r.source === summary.main) || rows[0];
  if (!main) return null;
  const parts = rows.filter((r) => r !== main);
  return (
    <VStack paddingBlockEnd={2} className="cuckoo-quota">
      <HStack className="cuckoo-quota-strip" vAlign="center" gap={0}>
        <UsageItem meter={main} main />
        {!!parts.length && (
          <HStack className="cuckoo-quota-parts" gap={0}>
            {parts.map((m) => <UsageItem key={m.key} meter={m} />)}
          </HStack>
        )}
      </HStack>
    </VStack>
  );
}
