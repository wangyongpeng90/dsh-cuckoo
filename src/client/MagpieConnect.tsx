import { useEffect, useMemo, useState } from 'react';
import { Avatar } from '@astryxdesign/core/Avatar';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { List, ListItem } from '@astryxdesign/core/List';
import { Section } from '@astryxdesign/core/Section';
import { Spinner } from '@astryxdesign/core/Spinner';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { CheckCircleIcon, MagnifyingGlassIcon, PuzzlePieceIcon } from '@heroicons/react/24/outline';
import { PageHeader, ProviderMark } from './ui';
import { AskAiButton } from './AskAi';
import { serviceChoices, type ServiceChoice } from './magpieServices';
import { accessModels, modelRouteNames } from './magpieAccess';
import { detailSelectedModels } from './magpieDetailGuard';

export type AccessTarget = { id: string; spec: string; name: string; enabledId?: string };

interface ConnectProps {
  status: any;
  market: any;
  marketLoading: boolean;
  busy: string;
  error: string;
  target: AccessTarget | null;
  readInfo: (name: string, signal: AbortSignal) => Promise<any>;
  onConnect: (choice: ServiceChoice) => void;
  onEnable: (provider: any, id: string) => void;
  onRefresh: () => void;
  onReloadMarket: () => void;
  onManage: () => void;
  onMarket: () => void;
  onBack: () => void;
  onMore: () => void;
}

const searchIcon = <Icon icon={MagnifyingGlassIcon} size="sm" />;

function Mark({ item }: { item: any }) {
  return item.iconUrl
    ? <Avatar src={item.iconUrl} name={item.name} size={40} shape="rounded" />
    : <ProviderMark tone="plum" icon={PuzzlePieceIcon} size="sm" />;
}

function sourceName(item: any) {
  if (item.source === 'community') return 'Magpie 社区';
  if (item.source === 'github') return 'GitHub';
  return '第三方';
}

function ServicePicker({ status, market, busy, marketLoading, readInfo, onConnect, onManage, onMarket, onReloadMarket, onBack }: ConnectProps) {
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(5);
  const [pending, setPending] = useState<ServiceChoice | null>(null);
  const [info, setInfo] = useState<any>(null);
  useEffect(() => {
    if (!pending) return;
    // 详情才有实时可安装性。补充来源说明时不阻塞离线缓存或镜像安装，换服务后忽略原请求。
    const controller = new AbortController();
    readInfo(pending.item.package, controller.signal).then(data => {
      if (!controller.signal.aborted && data?.ok && (!data.installSpec || data.installSpec === (pending.item.installSpec || pending.item.package))) setInfo(data);
    }).catch(() => { /* 详情不可达时仍可用已确认的市场条目安装。 */ });
    return () => controller.abort();
  }, [pending, readInfo]);
  const choices = useMemo(() => {
    const byUsage = [...(market?.items || [])].sort((a, b) => (Number(b.users) || 0) - (Number(a.users) || 0));
    return serviceChoices(byUsage, status?.providers || [], query);
  }, [market, status?.providers, query]);
  const installed = new Map<string, any>((status?.installed || []).map((p: any) => [p.name, p]));
  const changeQuery = (next: string) => { setQuery(next); setLimit(next.trim() ? 20 : 5); };

  // 确认前只展示来源。即便重新拉取市场，安装的仍是用户亲自确认过的包和服务 ID。
  if (pending && !installed.has(pending.item.package)) {
    const { item } = pending;
    const version = info?.version || item.version;
    const source = sourceName(item) + (version ? ' · v' + version : '');
    const unavailable = info?.installable === false || item.installable === false;
    return (
      <>
        <PageHeader title={'接入 ' + pending.name} description="安装后按服务商的提示登录，再选择模型。" statusLabel="" actions={<AskAiButton />} />
        <Section padding={6}>
          <VStack gap={4}>
            <HStack gap={3} vAlign="center">
              <Mark item={item} />
              <VStack gap={1} className="cuckoo-connect-copy">
                <Text weight="semibold">{item.name || item.package}</Text>
                <Text type="supporting" color="secondary">{source}</Text>
                <Text type="code" color="secondary">{item.installSpec || item.package}</Text>
              </VStack>
            </HStack>
            <Text color="secondary">插件会处理登录凭据和模型请求，请确认你信任这个来源。</Text>
            {unavailable ? <Banner status="error" title="暂时无法安装" description={info?.installNote || item.installNote} />
              : info?.installNote ? <Text type="supporting" color="secondary">{info.installNote}</Text> : null}
            <HStack gap={2} hAlign="end" wrap="wrap">
              <Button label="返回" variant="ghost" isDisabled={!!busy} onClick={() => { setPending(null); onBack(); }} />
              <Button label="安装并登录" variant="primary" isLoading={busy.startsWith('install:')} isDisabled={unavailable || !!busy} onClick={() => onConnect(pending)} />
            </HStack>
          </VStack>
        </Section>
      </>
    );
  }

  return (
    <>
      <PageHeader title="你想用哪个服务？" description="用已有账号接入，在 DSH 对话里选择模型。" statusLabel="" actions={<AskAiButton />} />
      <Section padding={6}>
        <VStack gap={4}>
          <TextInput label="搜索服务名或插件名" isLabelHidden placeholder="搜索服务名或插件名" value={query} onChange={changeQuery} startIcon={searchIcon} hasClear />
          {market?.stale ? <Text type="supporting" color="secondary">当前显示已缓存的服务列表。</Text> : null}
          {marketLoading && !choices.length ? (
            <HStack gap={2} vAlign="center" role="status"><Spinner size="sm" aria-label="正在获取服务" /><Text>正在获取服务…</Text></HStack>
          ) : choices.length ? (
            <List hasDividers edge="flush">
              {choices.slice(0, limit).map((choice) => {
                const { item, providerId, name } = choice;
                const plugin = installed.get(item.package);
                const provider = status?.providers?.find((p: any) => p.spec === item.package && p.id === providerId);
                const manage = plugin && (plugin.enabled === false || !provider);
                const action = !plugin ? '接入' : manage ? '去管理'
                  : provider.accounts?.length ? '选择模型' : '登录';
                // 市场常只返回技术 ID。单服务优先显示插件名，多服务保留 ID 以免把账号类型混为一谈。
                const title = name === providerId && item.providers?.length === 1 && !provider ? item.name || name : name;
                const duplicate = choices.some(other => other.key !== choice.key && other.name === name);
                const subtitle = [item.name !== title ? item.name : '', sourceName(item),
                  duplicate ? item.installSpec || item.package : '', plugin ? '已安装' : ''].filter(Boolean).join(' · ');
                return (
                  <ListItem key={choice.key} startContent={<Mark item={item} />}
                    label={<Text weight="semibold">{title}</Text>} description={subtitle}
                    endContent={<Button label={action} variant="ghost" size="sm" isDisabled={!!busy || !status}
                      onClick={() => {
                        if (!plugin) { setInfo(null); setPending({ ...choice, name: title }); }
                        else if (manage) onManage();
                        else onConnect(choice);
                      }} />} />
                );
              })}
            </List>
          ) : (
            <EmptyState isCompact title={query.trim() ? '没找到这个服务' : '暂时没有服务列表'}
              description={query.trim() ? '试试其他名称，或去订阅市场直接安装。' : '检查网络连接，也可以到订阅市场切换数据源。'}
              actions={query.trim() ? <Button label="清空搜索" variant="secondary" onClick={() => changeQuery('')} />
                : <Button label="重新获取" variant="secondary" onClick={onReloadMarket} />} />
          )}
          <HStack gap={2} hAlign="between" wrap="wrap">
            <Button label="打开订阅市场" variant="ghost" size="sm" onClick={onMarket} />
            {choices.length > limit ? <Button label="查看更多服务" variant="secondary" size="sm" onClick={() => setLimit(limit + 25)} /> : null}
          </HStack>
        </VStack>
      </Section>
    </>
  );
}

function ModelPicker({ status, target, busy, onEnable, onRefresh, onManage, onMore }: ConnectProps & { target: AccessTarget }) {
  const [all, setAll] = useState(false);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(20);
  const p = status?.providers?.find((p: any) => p.id === target.id && p.spec === target.spec);
  const catalog = accessModels(p);
  const selected = new Set(detailSelectedModels(p));
  const enabled = catalog.find(m => m.id === target.enabledId && selected.has(m.id));
  const free = catalog.filter(m => m.free === true);
  const short = !all && free.length > 0;
  const needle = query.trim().toLowerCase();
  const matches = short ? free.slice(0, 3) : catalog.filter(m => [m.name, m.id].join(' ').toLowerCase().includes(needle));
  const routes = enabled ? modelRouteNames(status, p, enabled.id) : [];
  const error = status?.routes?.find((r: any) => r.providerId === target.id && r.listError)?.listError;
  const toggleAll = () => { setQuery(''); setLimit(20); setAll(!all); };

  if (enabled) return (
    <>
      <PageHeader title={routes.length ? '模型已启用' : '选择已保存，等待同步'}
        description={routes.length ? '回到 DSH 对话，在输入框附近的模型菜单中选择它。' : '暂未读到对应的模型入口，重新同步后再确认。'} statusLabel="" actions={<AskAiButton />} />
      <Section padding={6}>
        <VStack gap={4}>
          <HStack gap={3} vAlign="center">
            <ProviderMark tone="plum" icon={CheckCircleIcon} />
            <VStack gap={1} className="cuckoo-connect-copy">
              <Text color="secondary">{routes.length ? routes.join('、') : target.name}</Text>
              <Text weight="semibold">{enabled.name || enabled.id}</Text>
            </VStack>
          </HStack>
          <HStack gap={2} hAlign="end" wrap="wrap">
            {routes.length ? <Button label="再选一个" variant="ghost" onClick={onMore} />
              : <Button label="重新同步" variant="secondary" isLoading={busy === 'sync'} onClick={onRefresh} />}
            <Button label="完成" variant="primary" isDisabled={!!busy} onClick={onManage} />
          </HStack>
        </VStack>
      </Section>
    </>
  );

  return (
    <>
      <PageHeader title={selected.size ? '选择更多模型' : '选一个模型开始'} description={target.name + (short ? ' · 以下模型由服务商标为免费。' : ' · 启用时不发起测试，实际费用以服务商为准。')} statusLabel="" actions={<AskAiButton />} />
      <Section padding={6}>
        <VStack gap={4}>
          {!p?.accounts?.length || !catalog.length ? (
            <EmptyState isCompact title={!p?.accounts?.length ? '账号尚未同步到页面' : '暂未获取到模型'}
              description={error || '请重新同步账号和模型目录，无需重新登录。'}
              actions={<Button label="重新同步" variant="secondary" isLoading={busy === 'sync'} onClick={onRefresh} />} />
          ) : (
            <>
              {!short ? <TextInput label="搜索模型" isLabelHidden placeholder="搜索模型名称或 ID" value={query} hasClear startIcon={searchIcon}
                onChange={(v: string) => { setQuery(v); setLimit(20); }} /> : null}
              {matches.length ? (
                <List hasDividers edge="flush">
                  {matches.slice(0, limit).map(m => (
                    <ListItem key={m.id} label={
                      <HStack gap={2} vAlign="center" wrap="wrap">
                        <Text weight="medium">{m.name || m.id}</Text>
                        {m.free === true ? <Text type="supporting" weight="semibold" color="inherit" className="cuckoo-detail-free">免费</Text> : null}
                      </HStack>}
                      description={m.name && m.name !== m.id ? m.id : undefined}
                      endContent={selected.has(m.id) ? <Text type="supporting" color="secondary">已启用</Text>
                        : <Button label="启用" variant="ghost" size="sm" isLoading={busy === 'enable:' + m.id} isDisabled={!!busy} onClick={() => onEnable(p, m.id)} />} />
                  ))}
                </List>
              ) : <EmptyState isCompact title="没有匹配的模型" description="试试其他名称，或清空搜索。" />}
              {matches.length > limit ? <Button label="查看更多模型" variant="ghost" size="sm" onClick={() => setLimit(limit + 20)} /> : null}
            </>
          )}
          <HStack hAlign="end" gap={2} wrap="wrap">
            <Button label={selected.size ? '完成' : '稍后再选'} variant="ghost" isDisabled={!!busy} onClick={onManage} />
            {free.length > 0 && catalog.length > Math.min(3, free.length) ? (
              <Button label={short ? '查看全部 ' + catalog.length + ' 个模型' : '返回免费精选'} variant="secondary" isDisabled={!!busy} onClick={toggleAll} />
            ) : null}
          </HStack>
        </VStack>
      </Section>
    </>
  );
}

export default function MagpieConnect(props: ConnectProps) {
  return (
    <VStack gap={4} className="cuckoo-connect">
      {props.error ? <Banner status="error" title="操作没有完成" description={props.error} /> : null}
      {props.target ? <ModelPicker key={props.target.id} {...props} target={props.target} /> : <ServicePicker {...props} />}
    </VStack>
  );
}
