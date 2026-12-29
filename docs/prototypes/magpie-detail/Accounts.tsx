import { useState, type Dispatch, type SetStateAction } from 'react';
import { VStack, HStack } from '@astryxdesign/core/Stack';
import { Button } from '@astryxdesign/core/Button';
import { List, ListItem } from '@astryxdesign/core/List';
import { Text } from '@astryxdesign/core/Text';
import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { Selector } from '@astryxdesign/core/Selector';
import { Switch } from '@astryxdesign/core/Switch';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Grid } from '@astryxdesign/core/Grid';
import { ArrowPathIcon, PlusIcon, CheckIcon, ExclamationCircleIcon } from '@heroicons/react/24/outline';
import { routeOrder } from './routeOrder';
import { rows, provider, states, routes, round, type Account, type Meter } from './sample';

function Ring({ meter }: { meter?: Meter }) {
  const pct = meter?.used;
  const size = 20;
  const progress = pct == null ? 0 : Math.min(100, Math.max(0, pct));
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      stroke="currentColor"
      strokeWidth={3.4}
      aria-hidden="true"
    >
      <circle cx="16" cy="16" r="13.5" opacity={pct == null ? 0.48 : 0.21} />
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
      {pct == null && <path d="M12 16h8" strokeWidth="2" strokeLinecap="round" />}
    </svg>
  );
}
function details(m: Meter) {
  return m.amount + m.unit + ' / ' + m.limit + m.unit;
}
function QuotaTip({ a }: { a: Account }) {
  const main = a.summary;
  return (
    <VStack gap={2} padding={1}>
      <HStack gap={4} hAlign="between">
        <Text color="inherit" weight="semibold">
          {a.key}
        </Text>
        <Text color="inherit">{states[a.state]}</Text>
      </HStack>
      {a.note && (
        <Text color="inherit" type="supporting">
          {a.note}
        </Text>
      )}
      {main && (
        <Text color="inherit" weight="semibold">
          {main.name}剩余 {round(Math.max(0, main.limit - main.amount))}
          {main.unit} · 已用 {round(main.used || 0)}%
        </Text>
      )}
      {a.windows.map((m) => (
        <HStack key={m.name} hAlign="between" gap={4}>
          <Text type="supporting" color="inherit">
            {m.name}
          </Text>
          <Text type="supporting" color="inherit" hasTabularNumbers>
            {details(m)}
            {m.reset ? ' · ' + m.reset + '重置' : ''}
          </Text>
        </HStack>
      ))}
      {!a.windows.length && !a.balance && <Text color="inherit">暂无用量数据</Text>}
      {(a.balance || a.until) && (
        <Text color="inherit">
          {a.balance} {a.until && '有效期至 ' + a.until}
        </Text>
      )}
    </VStack>
  );
}
function Summary({ a }: { a: Account }) {
  const used = a.summary?.used;
  return (
    <Tooltip placement="end" focusTrigger="always" touchTrigger="tap" delay={100} content={<QuotaTip a={a} />}>
      <HStack
        tabIndex={0}
        role="img"
        aria-label={
          a.key +
          '，' +
          states[a.state] +
          '，' +
          (used == null ? '暂无用量' : a.summary?.name + '已用 ' + round(used) + '%')
        }
        vAlign="center"
        hAlign="center"
        className={'ring state-' + a.state}
      >
        <Ring meter={a.summary} />
      </HStack>
    </Tooltip>
  );
}
function UsageItem({ meter: m, stale }: { meter: Meter; stale: boolean }) {
  const full = m.used != null && m.used >= 100;
  const warning = m.used != null && m.used >= 90;
  const percent = m.used == null ? '暂无比例' : full ? '已用完' : Math.min(99, Math.round(m.used)) + '%';
  const info = [
    m.name + (stale ? ' · 上次记录' : ''),
    m.used == null ? '暂无比例' : '已用 ' + round(m.used) + '%',
    m.limit > 0 ? '剩余 ' + round(Math.max(0, m.limit - m.amount)) + m.unit : '',
    m.reset && m.reset + '重置',
  ].filter(Boolean).join(' · ');
  return (
    <Tooltip content={info} delay={120} focusTrigger="always" touchTrigger="tap">
      <HStack
        className={warning ? 'meter warn' : 'meter'}
        gap={1.5}
        vAlign="center"
        tabIndex={0}
        role="img"
        aria-label={m.name + '，' + details(m) + '，' + percent + (m.reset ? '，' + m.reset + '重置' : '')}
      >
        <Ring meter={m} />
        <VStack gap={0.5} className="reading">
          <HStack gap={1.5} vAlign="center" wrap="wrap">
            <Text color="secondary" type="supporting">{m.name}</Text>
            <Text color={warning ? 'inherit' : 'secondary'} type="supporting" weight="medium" hasTabularNumbers>
              {percent}
            </Text>
          </HStack>
          <HStack gap={1.5} vAlign="center" wrap="wrap">
            <Text weight="semibold" hasTabularNumbers>
              {details(m).replace(' / ', '/')}
            </Text>
            {m.reset && (
              <Text color="secondary" type="supporting">
                {m.reset.replace(/\s/g, '')}重置
              </Text>
            )}
          </HStack>
        </VStack>
      </HStack>
    </Tooltip>
  );
}
function Usage({ a }: { a: Account }) {
  return (
    <VStack gap={2} paddingBlockEnd={2} className="breakdown">
      {!!a.windows.length && (
        <Grid columns={{ minWidth: 156, max: 4 }} gap={3}>
          {a.windows.map((m, i) => (
            <UsageItem key={i} meter={m} stale={a.state === 'error'} />
          ))}
        </Grid>
      )}
      {(a.note || a.until || a.balance) && (
        <Text color="secondary" type="supporting">
          {[a.note, a.balance, a.until && '有效期至 ' + a.until].filter(Boolean).join(' · ')}
        </Text>
      )}
    </VStack>
  );
}
function Checkin({ a, onSign }: { a: Account; onSign: () => void }) {
  const done = a.sign === 'done';
  const captcha = a.sign === 'captcha';
  return (
    <HStack gap={1} vAlign="center" className="checkin">
      {done ? (
        <>
          <Icon icon={CheckIcon} size="sm" />
          <Text type="supporting">
            已签到 +{a.reward}
            {a.streak ? ' · 连续 ' + a.streak + ' 天' : ''}
          </Text>
        </>
      ) : captcha ? (
        <Tooltip content="需要验证码，请到官方 App 完成签到">
          <HStack vAlign="center" gap={1} tabIndex={0}>
            <Icon icon={ExclamationCircleIcon} size="sm" />
            <Text type="supporting">需到官方 App 签到</Text>
          </HStack>
        </Tooltip>
      ) : (
        <Button
          size="sm"
          variant="ghost"
          label={a.sign === 'failed' ? '签到失败 · 重试' : '签到'}
          onClick={onSign}
        />
      )}
    </HStack>
  );
}
type AccountProps = {
  accounts: Account[];
  setAccounts: Dispatch<SetStateAction<Account[]>>;
  compact: boolean;
  add: () => void;
  remove: (a: Account) => void;
  route: string;
  setRoute: (value: string) => void;
  auto: boolean;
  setAuto: (value: boolean) => void;
};
export function Accounts({
  accounts,
  setAccounts,
  compact,
  add,
  remove,
  route,
  setRoute,
  auto,
  setAuto,
}: AccountProps) {
  const [refreshing, setRefreshing] = useState(false);
  const [updated, setUpdated] = useState(false);
  const selected = routes.find((r) => r.value === route)!;
  // 样例为当前指针和会话上一次回答各保留一个稳定的账号，避免添加或移除后索引指向其他账号。
  const previous = route === 'drain' ? rows[5]?.key : rows[7]?.key;
  const ordered = routeOrder(accounts, route, previous);
  const first = ordered.find((a) => a.state !== 'banned');
  function refresh() {
    setRefreshing(true);
    // 只模拟异步时序，刷新中保留上一份读数；不调用插件，避免改变用户账本。
    window.setTimeout(() => {
      setRefreshing(false);
      setUpdated(true);
    }, 650);
  }
  function sign(key: string) {
    setAccounts((list) => list.map((a) => (a.key !== key ? a : { ...a, sign: 'done', streak: a.streak + 1 })));
  }
  return (
    <VStack gap={0} className="accountPage">
      <VStack gap={2} className="controls" paddingBlock={3}>
        <HStack gap={3} vAlign="center" wrap="wrap" hAlign="between">
          <HStack gap={4} vAlign="center" wrap="wrap">
            {accounts.length > 1 && (
              <HStack vAlign="center" gap={2}>
                <Text weight="medium">账号路由</Text>
                <Selector
                  label="账号路由"
                  isLabelHidden
                  variant="secondary"
                  size="sm"
                  options={routes}
                  value={route}
                  onChange={(value) => {
                    if (value) setRoute(value);
                  }}
                />
              </HStack>
            )}
            {provider.checkin && <Switch label="每日自动签到" size="sm" value={auto} onChange={setAuto} />}
          </HStack>
          <HStack gap={2} vAlign="center">
            {provider.usage && (
              <Button
                variant="secondary"
                size="sm"
                label="刷新用量"
                icon={<Icon icon={ArrowPathIcon} size="sm" />}
                onClick={refresh}
                isLoading={refreshing}
              />
            )}
            <Button
              variant="primary"
              size="sm"
              label="添加账号"
              icon={<Icon icon={PlusIcon} size="sm" />}
              onClick={add}
            />
          </HStack>
        </HStack>
        {accounts.length > 1 && (
          <Text type="supporting" color="secondary">
            {selected.note}
            {route !== 'order' && first ? (route === 'drain' ? ' 当前账号：' : ' 下次优先：') + first.key : ''}
          </Text>
        )}
        {(updated || refreshing) && (
          <Text type="supporting" color="secondary" role="status">
            {refreshing
              ? '读取用量中，暂时保留上次记录…'
              : '已刷新示例用量 · ' + accounts.filter((a) => a.state === 'error').length + ' 个账号读取失败'}
          </Text>
        )}
      </VStack>
      {!accounts.length ? (
        <EmptyState title="还没有账号" description="点击「添加账号」选择登录方式。" isCompact />
      ) : (
        <List density="compact" hasDividers edge="flush">
          {ordered.map((a: Account) => (
            <ListItem
              key={a.key}
              label={
                <VStack gap={2} className="accountRow">
                  <HStack className="accountLine" vAlign="center">
                    <HStack className="identity" gap={2} vAlign="center">
                      <Summary a={a} />
                      <Text weight="semibold" maxLines={1}>
                        {a.key}
                      </Text>
                      <Text className="plan" color="secondary" type="supporting">
                        {a.plan}
                      </Text>
                    </HStack>
                    {provider.checkin && <Checkin a={a} onSign={() => sign(a.key)} />}
                    <HStack className="remove" hAlign="end">
                      <Button size="sm" variant="ghost" label="移除" onClick={() => remove(a)} />
                    </HStack>
                  </HStack>
                  {!compact && provider.usage && <Usage a={a} />}
                </VStack>
              }
            />
          ))}
        </List>
      )}
    </VStack>
  );
}
