import { useCallback, useEffect, useRef, useState } from 'react';
import { AppShell } from '@astryxdesign/core/AppShell';
import { SideNav, SideNavHeading, SideNavItem, SideNavSection } from '@astryxdesign/core/SideNav';
import { Section } from '@astryxdesign/core/Section';
import { List, ListItem } from '@astryxdesign/core/List';
import { Button } from '@astryxdesign/core/Button';
import { TextInput } from '@astryxdesign/core/TextInput';
import { TextArea } from '@astryxdesign/core/TextArea';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { VStack, HStack } from '@astryxdesign/core/Stack';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Badge } from '@astryxdesign/core/Badge';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Grid } from '@astryxdesign/core/Grid';
import { ClickableCard } from '@astryxdesign/core/ClickableCard';
import { Icon } from '@astryxdesign/core/Icon';
import { Blockquote } from '@astryxdesign/core/Blockquote';
import { Banner } from '@astryxdesign/core/Banner';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import {
  AdjustmentsHorizontalIcon,
  ArrowsPointingOutIcon,
  ArrowsRightLeftIcon,
  ArrowDownTrayIcon,
  ArrowPathIcon,
  ArrowRightIcon,
  BeakerIcon,
  BoltIcon,
  ChatBubbleBottomCenterTextIcon,
  CircleStackIcon,
  DocumentTextIcon,
  GiftIcon,
  GlobeAltIcon,
  InformationCircleIcon,
  KeyIcon,
  PlusIcon,
  PuzzlePieceIcon,
  SignalIcon,
  SparklesIcon,
  Squares2X2Icon,
  UserGroupIcon,
  UserPlusIcon,
} from '@heroicons/react/24/outline';
import {
  ArrowsRightLeftIcon as ArrowsRightLeftSolid,
  BoltIcon as BoltSolid,
  DocumentTextIcon as DocumentTextSolid,
  InformationCircleIcon as InformationCircleSolid,
  PuzzlePieceIcon as PuzzlePieceSolid,
  SparklesIcon as SparklesSolid,
} from '@heroicons/react/24/solid';
import { PELICAN_HTML } from './pelicanAssets';
import MagpieView, { type MagpieSub } from './MagpieView';
import AskAiDialog from './AskAi';
import { subscribeUiNav, getUiNavRequest, type UiNavRequest } from './magpieUiNav';
import { BrandMark, PageHeader, ProviderMark, SectionHead, UpdateDot } from './ui';
import type { SvgIcon } from './ui';
import { getPluginUpdateCount, subscribePluginUpdateState } from './pluginUpdateSignal';
import { CuckooBirdIcon } from './icons';
import qqGroupQr from '../../docs/assets/qq-group.jpg';

/** DSH sections this adapter always ships, kept visible even before the host lists them. */
const FIXED_SECTIONS = [
  { name: 'tools:sdk', order: 1, chars: 0, dynamic: false, description: 'run_code 用法与 SDK 声明' },
  { name: 'tools:ptc-only', order: 2, chars: 0, dynamic: false, description: '只能用 run_code 的硬规则' },
  { name: 'agent:loop', order: 3, chars: 0, dynamic: false, description: 'agent 通用指引' },
];

const JIFEN_MODELS: Array<{ id: string; note: string }> = [
  { id: 'sensenova-6.8-flash-lite', note: '商汤轻量档，上下文 262K，适合日常对话与轻量工具调用' },
  { id: 'sensenova-6.8-flash', note: '商汤主力档，速度与质量折中' },
  { id: 'sensenova-6.9-flash', note: '商汤较新一档，多模态理解更强' },
  { id: 'kimi-k3', note: '超长上下文，适合整仓阅读与大段材料' },
  { id: 'deepseek-flash', note: '深度推理档，复杂逻辑与代码分析优先' },
  { id: 'glm-5.3', note: '通用对话档，中文表达自然' },
];

type JifenProviderId = 'sensenova' | 'bohrium';
type MarkTone = 'plum' | 'bohrium' | 'sensenova';

const JIFEN_PROVIDERS: Array<{
  id: JifenProviderId;
  name: string;
  description: string;
  warning?: string;
  tone: MarkTone;
  icon: SvgIcon;
  meta: string;
}> = [
  {
    id: 'bohrium',
    name: '玻尔科学空间',
    description: '按积分（光子）计 · 注册、获取 apikey、每日领积分',
    tone: 'bohrium',
    icon: BeakerIcon,
    meta: '3 个入口 · 新手也能完成',
  },
  {
    id: 'sensenova',
    name: '商汤日日新',
    description: 'Token Plan · 每 5 小时滚动额度 · 另有周额度 · ' + JIFEN_MODELS.length + ' 个模型',
    warning: '开发中功能不完善',
    tone: 'sensenova',
    icon: SparklesIcon,
    meta: JIFEN_MODELS.length + ' 个模型 · 6 张实测样图',
  },
];

const BOHRIUM_LINKS = {
  register: 'https://l.dp-lib.com/t9kiZjXx',
  apiKey: 'https://coding-plan.dp.tech/#access',
  daily: 'https://club.bohrium.com/#/daily',
};

const BOHRIUM_STEPS = [
  '注册玻尔账号：打开注册入口，完成账号创建。',
  '获取 API Key：进入控制台的「访问」页，复制或新建 Key。',
  '每日领积分：光子按天领取，领完后回到 DSH 使用模型。',
];

type ViewId = 'prompts' | 'free' | 'api' | 'jifen' | 'about' | 'magpie';

const VIEWS: Array<{ id: ViewId; label: string; icon: SvgIcon; selectedIcon: SvgIcon }> = [
  { id: 'free', label: 'capy 免费模型', icon: BoltIcon, selectedIcon: BoltSolid },
  { id: 'magpie', label: 'Magpie 插件', icon: PuzzlePieceIcon, selectedIcon: PuzzlePieceSolid },
  { id: 'about', label: '关于 / 更新', icon: InformationCircleIcon, selectedIcon: InformationCircleSolid },
];

/** 客户端免费模型 折叠组里的子视图：capy 免费模型 / 系统提示词设置 / cuko api。 */
const CAPY_VIEWS: Array<{ id: ViewId; label: string }> = [
  { id: 'free', label: 'capy 免费模型' },
  { id: 'prompts', label: '系统提示词设置' },
  { id: 'api', label: 'cuko api' },
];

const VIEW_COPY: Record<ViewId, { title: string; description: string }> = {
  jifen: {
    title: '积分模型',
    description: '按积分换额度：选一个服务，看可用模型、额度说明和实测样图。',
  },
  prompts: {
    title: '系统提示词',
    description: '管理发给 capy / 网关的系统指令与上下文段，改动在新建会话时生效。',
  },
  free: {
    title: 'capy 免费模型',
    description: '用 capy 账号换取免费模型额度，并在这里管理出口与代理。',
  },
  magpie: {
    title: 'Magpie 插件',
    description: '安装社区订阅插件，由插件负责登录、模型清单和请求转发。',
  },
  api: {
    title: 'Cuko API 网关',
    description: '把任何兼容 Cuko API v1 的服务接进 DSH，每个网关都是独立 provider。',
  },
  about: {
    title: '关于与更新',
    description: '查看当前版本、检查更新，并了解更新会怎样生效。',
  },
};

async function api(path: string, init?: RequestInit) {
  const res = await fetch(path, init);
  let data: any = null;
  try { data = await res.json(); } catch (e) { data = null; }
  if (!res.ok) throw new Error((data && data.error) || ('HTTP ' + res.status));
  return data;
}

function post(path: string, body?: unknown) {
  return api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
}

function message(error: unknown) {
  return error && (error as Error).message ? (error as Error).message : String(error);
}

function tunnelVariant(tunnel: string) {
  return tunnel === 'ready' ? 'success' as const : tunnel === 'error' ? 'error' as const : 'neutral' as const;
}

/** capy 设备隧道的内部状态值 → 给人看的中文。 */
function tunnelLabel(tunnel: string) {
  switch (String(tunnel || '').toLowerCase()) {
    case 'ready': return '在线';
    case 'connecting': return '连接中';
    case 'error': return '连接出错';
    case 'offline': return '离线';
    default: return tunnel || '未知';
  }
}

export default function CuckooPage() {
  const [view, setView] = useState<ViewId>('magpie');
  // 首次进入只在拿到本地安装记录后决定落点，显式导航优先。见 261231-o3uhog。
  const [magpieSub, setMagpieSub] = useState<MagpieSub>('auto');
  // AI 工具 / /cuckoo 命令发来的导航请求（见 magpieUiNav.ts）：切到对应视图，并把服务商详情定位交给 MagpieView。
  const [magpieFocus, setMagpieFocus] = useState<UiNavRequest | null>(() => getUiNavRequest());
  const [magpieOpen, setMagpieOpen] = useState(true);
  const [capyOpen, setCapyOpen] = useState(true);
  const [magpieInstalled, setMagpieInstalled] = useState(0);
  // 有可更新的已安装插件时，侧栏「已安装」和宿主侧栏的 cuckoo 入口都要亮红点；数字来自共享 store（见 pluginUpdateSignal.ts）。
  const [magpieUpdatable, setMagpieUpdatable] = useState(() => getPluginUpdateCount());
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [egress, setEgress] = useState<any>(null);
  const [proxy, setProxy] = useState('');
  const [proxyMsg, setProxyMsg] = useState('');
  const [gwName, setGwName] = useState('');
  const [gwUrl, setGwUrl] = useState('');
  const [gwToken, setGwToken] = useState('');
  const [sections, setSections] = useState<any>(null);
  const [scenarioText, setScenarioText] = useState('');
  const [sectionDraft, setSectionDraft] = useState<{ name: string; text: string }>({ name: '', text: '' });
  const [policy, setPolicy] = useState<Record<string, boolean>>({});
  const [updateClosed, setUpdateClosed] = useState<string>(() => { try { return localStorage.getItem('cuckoo-update-dismissed') || ''; } catch (e) { return ''; } });
  const [updateMsg, setUpdateMsg] = useState('');
  const [pelicanModel, setPelicanModel] = useState('');
  const [senseMsg, setSenseMsg] = useState('');
  const [jifenProvider, setJifenProvider] = useState<JifenProviderId | ''>('');
  const scenarioLoaded = useRef(false);
  const proxyDirty = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const next = await api('/cuckoo/status');
      setData(next);
      if (!proxyDirty.current) setProxy(next.proxy || '');
      setError('');
    } catch (e) {
      setError(message(e));
    }
  }, []);

  const loadSections = useCallback(async () => {
    try { setSections(await api('/cuckoo/prompt-sections')); } catch (e) { setError(message(e)); }
    try {
      const out = await api('/cuckoo/section-policy');
      setPolicy((out && out.policy) || {});
    } catch (e) { /* older host */ }
  }, []);

  const loadScenario = useCallback(async () => {
    try {
      const out = await api('/cuckoo/scenario');
      if (!scenarioLoaded.current) { setScenarioText(out.text || ''); scenarioLoaded.current = true; }
    } catch (e) { /* older host */ }
  }, []);

  useEffect(() => {
    refresh();
    loadSections();
    loadScenario();
    const timer = setInterval(refresh, 4000);
    return () => clearInterval(timer);
  }, [refresh, loadSections, loadScenario]);

  // 订阅可更新插件数：首次订阅会立刻拉一次后端缓存状态并开始 30s 轮询，卸载时退订。
  useEffect(() => subscribePluginUpdateState(() => setMagpieUpdatable(getPluginUpdateCount())), []);

  // AI 导航：收到新的导航请求时切到 Magpie 对应子页，并把请求交给 MagpieView 打开服务商详情。
  useEffect(() => subscribeUiNav((request) => {
    if (!request) return;
    setView('magpie');
    setMagpieSub(request.target.view);
    setMagpieFocus(request);
  }), []);

  const run = async (key: string, action: () => Promise<void>) => {
    setBusy(key);
    setError('');
    try { await action(); } catch (e) { setError(message(e)); } finally { setBusy(''); }
  };

  const accounts: any[] = (data && data.accounts) || [];
  const flow = (data && data.flow) || { step: 'idle', message: '' };
  const models: any[] = (data && data.models) || [];
  const gateways: any[] = (data && data.gateways) || [];
  const update = (data && data.update) || null;
  const pendingUpdate = update && update.pending;
  const updateKey = String((pendingUpdate && pendingUpdate.version) || (update && update.latest) || '');
  const showUpdate = Boolean(update && (update.available || pendingUpdate)) && updateKey !== updateClosed;

  const login = () => run('login', async () => { await post('/cuckoo/login'); await refresh(); });
  const reconnect = () => run('reconnect', async () => { await post('/cuckoo/accounts/reconnect'); await refresh(); });
  const checkEgress = () => run('egress', async () => { setEgress(await api('/cuckoo/egress')); });
  const saveProxy = () => run('proxy', async () => {
    const value = proxy.trim();
    await post('/cuckoo/proxy', { proxy: value });
    proxyDirty.current = false;
    setProxy(value);
    setProxyMsg('已保存');
    await refresh();
  });
  const useSystemProxy = () => run('system-proxy', async () => {
    const result = await api('/cuckoo/proxy/system');
    if (result && result.ok && result.system) {
      proxyDirty.current = true;
      setProxy(String(result.system));
      setProxyMsg('已填入系统代理，点保存生效');
    } else {
      setProxyMsg('没读到系统代理（可能没开，或不是 Windows）');
    }
  });
  const saveScenario = () => run('scenario', async () => { await post('/cuckoo/scenario', { text: scenarioText }); });
  const savePolicy = () => run('policy', async () => { await post('/cuckoo/section-policy', { policy }); await loadSections(); });
  const saveSection = (name: string, text: string) => run('section:' + name, async () => { await post('/cuckoo/prompt-sections', { name, text }); await loadSections(); });

  const addGateway = () => run('gateway', async () => {
    await post('/cuckoo/gateways', { name: gwName, baseUrl: gwUrl, token: gwToken });
    setGwName(''); setGwUrl(''); setGwToken('');
    await refresh();
  });

  const pullModels = (id: string) => run('pull:' + id, async () => {
    const out = await post('/cuckoo/gateways/models', { id });
    if (out && out.ok === false) setError(out.error || '拉取失败');
    await refresh();
  });

  const removeAccount = (userId: string) => run('delete:' + userId, async () => {
    await post('/cuckoo/accounts/delete', { userId });
    await refresh();
  });

  const dropGateway = (id: string) => run('drop:' + id, async () => {
    await post('/cuckoo/gateways/remove', { id });
    await refresh();
  });

  const applyUpdateNow = () => run('update', async () => {
    const viaGit = update && update.source === 'source';
    setUpdateMsg(viaGit ? '正在 git pull 更新源码…' : '正在安装最新版…');
    const out = await post('/cuckoo/update/apply');
    if (out && out.ok === false) { setUpdateMsg(out.error || '更新失败'); return; }
    setUpdateMsg(viaGit
      ? ('已更新到 ' + String(out.version || '最新版') + '，源码目录已热重载')
      : ('已安装 ' + String(out.version || '最新版') + '，重启 DSH 后生效'));
    dismissUpdate();

    await refresh();
  });

  const dropUpdate = () => run('update-discard', async () => {
    await post('/cuckoo/update/discard');
    setUpdateMsg('');
    dismissUpdate();
    await refresh();
  });
  const checkUpdateNow = () => run('update-check', async () => {
    setUpdateMsg('正在检查…');
    const out = await post('/cuckoo/update/check');
    if (out && out.error) setUpdateMsg('检查失败：' + out.error);
    else setUpdateMsg(out && out.available ? ('发现新版本 v' + out.latest) : '已是最新版本');
    await refresh();
  });
  const startSensenova = () => run('sensenova', async () => {
    setSenseMsg('正在打开浏览器…');
    const out = await post('/cuckoo/sensenova/login');
    setSenseMsg(out && out.ok ? '浏览器已打开，请在页面里登录或注册，登录完回到这里点「读取页面」' : ((out && out.error) || '打开失败'));
  });
  const dismissUpdate = () => {
    const key = String((pendingUpdate && pendingUpdate.version) || (update && update.latest) || '');
    try { localStorage.setItem('cuckoo-update-dismissed', key); } catch (e) { /* ignore */ }
    setUpdateClosed(key);
  };

  const toggleSection = (name: string) => {
    const next = { ...policy };
    if (next[name] === true) delete next[name]; else next[name] = true;
    setPolicy(next);
  };

  const reportedSections: any[] = sections && sections.sections ? sections.sections : [];
  const fixedRows: any[] = FIXED_SECTIONS.map((row: any) => reportedSections.find((s: any) => s.name === row.name) || row);
  const sectionRows: any[] = fixedRows
    .concat(reportedSections.filter((s: any) => !FIXED_SECTIONS.some((f: any) => f.name === s.name)))
    .concat((sections && sections.contexts ? sections.contexts : []).map((c: any) => ({ ...c, context: true })));
  const contextRows: any[] = (sections && sections.contexts) || [];

  const flowVariant = flow.step === 'ready' ? 'success' : flow.step === 'error' ? 'error' : 'neutral';
  const flowLabel = flow.message || '就绪';
  const versionLabel = update && update.current ? 'v' + update.current : 'cuckoo';
  const refreshNow = () => run('refresh', refresh);
  const goProvider = (id: JifenProviderId | '') => setJifenProvider(id);
  const capyView = view === 'free' || view === 'prompts' || view === 'api';

  // 页头标题：积分模型详情页用服务名，其余用当前视图名。
  const currentCopy = VIEW_COPY[view];
  const headerTitle = view === 'jifen' && jifenProvider === 'bohrium'
    ? '玻尔科学空间'
    : view === 'jifen' && jifenProvider === 'sensenova'
      ? '商汤日日新'
      : currentCopy.title;
  const headerDescription = view === 'jifen' && jifenProvider === 'bohrium'
    ? '按积分（光子）计费的模型服务。先注册账号、获取 API Key，每天还能领取积分。'
    : view === 'jifen' && jifenProvider === 'sensenova'
      ? '商汤日日新 Token Plan：按积分计费，用同一个账号接入多个模型。'
      : currentCopy.description;

  return (
    <AppShell
      contentPadding={3}
      variant="section"
      sideNav={
        <SideNav
          collapsible
          resizable={{ defaultWidth: 248, minWidth: 208, maxWidth: 320 }}
          header={<SideNavHeading heading="cuckoo" subheading="模型控制台" icon={<BrandMark />} />}
          footer={(
            <VStack gap={1} className="cuckoo-aside">
              <HStack gap={2} vAlign="center">
                <StatusDot variant={flowVariant} label={flowLabel} />
                <Text type="supporting" color="secondary" maxLines={1}>{flowLabel}</Text>
              </HStack>
              <Text type="supporting" color="secondary">{versionLabel}</Text>
            </VStack>
          )}
        >
          <SideNavSection title="设置" isHeaderHidden>
            {VIEWS.filter(item => item.id === 'magpie').map(item => (
              <SideNavItem
                key={item.id}
                label={item.label}
                icon={<Icon icon={item.icon} />}
                selectedIcon={<Icon icon={item.selectedIcon} />}
                isSelected={view === 'magpie' && !magpieOpen}
                collapsible={{ isCollapsed: !magpieOpen, onCollapsedChange: (collapsed: boolean) => setMagpieOpen(!collapsed) }}
              >
                <SideNavItem
                  label="快速开始"
                  isSelected={view === 'magpie' && magpieSub === 'connect'}
                  onClick={() => { setView('magpie'); setMagpieSub('connect'); setMagpieFocus(null); }}
                />
                <SideNavItem
                  label="已安装"
                  isSelected={view === 'magpie' && magpieSub === 'installed'}
                  endContent={magpieUpdatable > 0 || magpieInstalled > 0 ? (
                    <HStack as="span" gap={2} vAlign="center">
                      <UpdateDot count={magpieUpdatable} />
                      {magpieInstalled > 0 ? <Badge variant="neutral" label={String(magpieInstalled)} /> : null}
                    </HStack>
                  ) : undefined}
                  onClick={() => { setView('magpie'); setMagpieSub('installed'); setMagpieFocus(null); }}
                />
                <SideNavItem
                  label="订阅市场"
                  isSelected={view === 'magpie' && magpieSub === 'market'}
                  onClick={() => { setView('magpie'); setMagpieSub('market'); setMagpieFocus(null); }}
                />
              </SideNavItem>
            ))}
            <SideNavItem
              label="客户端免费模型"
              icon={<Icon icon={BoltIcon} />}
              selectedIcon={<Icon icon={BoltSolid} />}
              isSelected={capyView && !capyOpen}
              collapsible={{ isCollapsed: !capyOpen, onCollapsedChange: (collapsed: boolean) => setCapyOpen(!collapsed) }}
            >
              {CAPY_VIEWS.map((sub) => (
                <SideNavItem
                  key={sub.id}
                  label={sub.label}
                  isSelected={view === sub.id}
                  onClick={() => setView(sub.id)}
                />
              ))}
            </SideNavItem>
            {VIEWS.filter(item => item.id !== 'free' && item.id !== 'magpie').map(item => (
              <SideNavItem
                key={item.id}
                label={item.label}
                icon={<Icon icon={item.icon} />}
                selectedIcon={<Icon icon={item.selectedIcon} />}
                isSelected={view === item.id}
                onClick={() => { setView(item.id); setJifenProvider(''); }}
              />
            ))}
          </SideNavSection>
        </SideNav>
      }
      >
      <VStack gap={6} className="cuckoo-column">
        {/* Magpie 自带加载器状态与刷新按钮，用它的 PageHeader；其余视图共用这里的页头。 */}
        {view === 'magpie' ? null : (
          <PageHeader
            title={headerTitle}
            description={headerDescription}
            statusVariant={flowVariant}
            statusLabel={flowLabel}
            onRefresh={refreshNow}
            isRefreshing={busy === 'refresh'}
            backLabel={view === 'jifen' && jifenProvider !== '' ? '返回积分模型' : undefined}
            onBack={view === 'jifen' && jifenProvider !== '' ? () => goProvider('') : undefined}
          />
        )}
        {error ? <Banner status="error" title="操作没有完成" description={error} /> : null}

        {view === 'prompts' ? (
          <VStack gap={5}>
            <Section padding={6}>
              <VStack gap={4}>
                <SectionHead icon={ChatBubbleBottomCenterTextIcon} title="cuk api 提示词" description="拼在【系统指令】里、DSH 提示词之后；留空则用内置默认文案。" />
                <VStack gap={3} className="cuckoo-prompt-area">
                  <TextArea label="后管场景" value={scenarioText} rows={8} onChange={(value: string) => setScenarioText(value)} />
                  <HStack gap={2} wrap="wrap">
                    <Button label="保存这段提示词" variant="primary" isLoading={busy === 'scenario'} onClick={saveScenario} />
                    <Button label="恢复内置默认" variant="ghost" onClick={() => run('scenario', async () => {
                      await post('/cuckoo/scenario', { text: '' });
                      scenarioLoaded.current = false;
                      await loadScenario();
                    })} />
                  </HStack>
                </VStack>
              </VStack>
            </Section>
            <Section padding={6}>
              <VStack gap={4}>
                <SectionHead
                  icon={AdjustmentsHorizontalIcon}
                  title="发给 capy / 网关的段开关"
                  meta={<Badge variant="neutral" label={sectionRows.length + ' 段'} />}
                  description="只有勾选的段会进请求，顺序与内容仍按 DSH 原样；固定段可以点「编辑」改文本。"
                />
                <List hasDividers edge="flush" className="cuckoo-rows">
                  {sectionRows.map((s: any) => (
                    <ListItem
                      key={s.name}
                      label={(
                        <HStack gap={2} vAlign="center" wrap="wrap">
                          <Text type="code" color="secondary">{String(s.order)}</Text>
                          <Text weight="medium">{s.name}</Text>
                        </HStack>
                      )}
                      description={(
                        <Text type="supporting" color="secondary">
                          {[s.description, s.dynamic === false ? String(s.chars) + ' 字符' : ''].filter(Boolean).join(' · ')}
                        </Text>
                      )}
                      endContent={(
                        <HStack gap={2} vAlign="center" wrap="wrap" hAlign="end" className="cuckoo-row-controls">
                          <HStack gap={2} vAlign="center" wrap="wrap">
                            <HStack gap={1} vAlign="center">
                              <StatusDot variant={s.dynamic ? 'accent' : 'neutral'} label={s.dynamic ? '动态生成' : '固定'} />
                              <Text type="supporting" color="secondary">{s.dynamic ? '动态生成' : '固定'}</Text>
                            </HStack>
                            {s.edited ? (
                              <HStack gap={1} vAlign="center">
                                <StatusDot variant="success" label="已覆盖" />
                                <Text type="supporting" color="secondary">已覆盖</Text>
                              </HStack>
                            ) : null}
                          </HStack>
                          <CheckboxInput label={s.name} isLabelHidden value={policy[s.name] === true} onChange={() => toggleSection(s.name)} />
                          {s.dynamic || s.context || typeof s.text !== 'string' ? null : (
                            <Button label="编辑" variant="ghost" size="sm" onClick={() => setSectionDraft({ name: s.name, text: s.text || '' })} />
                          )}
                        </HStack>
                      )}
                    />
                  ))}
                </List>
                <HStack gap={2}>
                  <Button label="保存开关" variant="primary" isLoading={busy === 'policy'} onClick={savePolicy} />
                </HStack>
              </VStack>
            </Section>
            {sectionDraft.name !== '' ? <Dialog
              isOpen
              onOpenChange={(open: boolean) => { if (!open) setSectionDraft({ name: '', text: '' }); }}
              purpose="form"
              width={760}
            >
              <DialogHeader
                title={sectionDraft.name}
                subtitle="保存后会覆盖这一段提示词，下一次新建会话生效。"
                onOpenChange={() => setSectionDraft({ name: '', text: '' })}
              />
              <VStack gap={4}>
                <TextArea label="提示词内容" value={sectionDraft.text} rows={14} onChange={(value: string) => setSectionDraft({ name: sectionDraft.name, text: value })} />
                <HStack gap={2} wrap="wrap" className="cuckoo-dialog-actions">
                  <Button label="保存本段" variant="primary" isLoading={busy === 'section:' + sectionDraft.name} onClick={() => saveSection(sectionDraft.name, sectionDraft.text)} />
                  <Button label="取消" variant="ghost" onClick={() => setSectionDraft({ name: '', text: '' })} />
                </HStack>
              </VStack>
            </Dialog> : null}
            <Section padding={6}>
              <VStack gap={4}>
                <SectionHead
                  icon={CircleStackIcon}
                  title="运行时上下文"
                  meta={<Badge variant="neutral" label={contextRows.length + ' 段'} />}
                  description="按当前会话的工具集与服务实时渲染，不提供编辑。"
                />
                {contextRows.length === 0 ? (
                  <EmptyState isCompact headingLevel={3} title="暂无运行时上下文" description="新建会话并连接工具后，这里会列出实时渲染的上下文段。" />
                ) : (
                  <List hasDividers edge="flush" className="cuckoo-rows">
                    {contextRows.map((c: any) => (
                      <ListItem
                        key={'ctx:' + c.name}
                        label={<Text type="code">{c.name}</Text>}
                        description={<Text type="supporting" color="secondary">{c.description}</Text>}
                        startContent={<Text type="code" color="secondary">{String(c.order)}</Text>}
                        endContent={<Text type="supporting" color="secondary">{String(c.chars) + ' 字符'}</Text>}
                      />
                    ))}
                  </List>
                )}
              </VStack>
            </Section>
          </VStack>
        ) : null}

        {view === 'free' ? (
          <VStack gap={5}>
            <Section padding={6}>
              <VStack gap={4}>
                <SectionHead
                  icon={UserGroupIcon}
                  title="capy 账号"
                  meta={<Badge variant="neutral" label={accounts.length + ' 个'} />}
                  description="登录窗口开在宿主机上；登录完成后会等网页 onboarding，再注册虚拟设备。"
                />
                <HStack gap={2} wrap="wrap" className="cuckoo-actions">
                  <Button label="登录 capy / 添加账号" variant="primary" icon={<Icon icon={UserPlusIcon} size="sm" />} isLoading={busy === 'login'} onClick={login} />
                  <Button label="刷新设备状态" variant="secondary" icon={<Icon icon={ArrowPathIcon} size="sm" />} isLoading={busy === 'reconnect'} onClick={reconnect} />
                </HStack>
                {accounts.length === 0 ? (
                  <EmptyState
                    isCompact
                    headingLevel={3}
                    title="还没有 capy 账号"
                    description="登录一个账号后，它会出现在这里，并注册对应的模型路由。"
                  />
                ) : (
                  <List hasDividers edge="flush" className="cuckoo-rows">
                    {accounts.map((a: any) => (
                      <ListItem
                        key={a.userId}
                        label={a.alias || a.userId}
                        description={[a.email || '无邮箱', a.device ? '设备已注册' : '未注册设备'].filter(Boolean).join(' · ')}
                        startContent={<ProviderMark tone="plum" icon={CuckooBirdIcon} size="sm" />}
                        endContent={(
                          <HStack gap={3} vAlign="center" wrap="wrap" hAlign="end">
                            <HStack gap={1} vAlign="center">
                              <StatusDot variant={tunnelVariant(a.tunnel)} label={tunnelLabel(a.tunnel)} />
                              <Text type="supporting" color="secondary">{tunnelLabel(a.tunnel)}</Text>
                            </HStack>
                            <Button label="删除" variant="destructive" size="sm" isLoading={busy === 'delete:' + a.userId} onClick={() => removeAccount(a.userId)} />
                          </HStack>
                        )}
                      />
                    ))}
                  </List>
                )}
                {flow.detail ? <Text type="supporting" color="secondary">{flow.detail}</Text> : null}
              </VStack>
            </Section>
            <Section padding={6}>
              <VStack gap={4}>
                <SectionHead icon={GlobeAltIcon} title="出口与代理" description="检测当前出口 IP，或指定 capy 请求使用的代理。" />
                <Text type="supporting" color="secondary">capy 免费模型只支持美国、加拿大、英国、澳大利亚、新西兰、爱尔兰的 IP 使用，需要使用 VPN 切换到这些地区。</Text>
                <HStack gap={3} vAlign="center" wrap="wrap">
                  <Button label="检测当前网络 IP" variant="secondary" icon={<Icon icon={SignalIcon} size="sm" />} isLoading={busy === 'egress'} onClick={checkEgress} />
                  {egress ? (
                    <HStack gap={2} vAlign="center" wrap="wrap" className="cuckoo-live">
                      <StatusDot variant={egress.ok ? (egress.supported ? 'success' : 'warning') : 'error'} label={egress.ok ? '出口检测结果' : '检测失败'} />
                      <Text type="supporting" color="secondary">
                        {egress.ok ? (egress.ip + ' · ' + (egress.countryName || egress.country || '?') + (egress.supported ? '（支持免费模型）' : '（不支持免费模型）')) : ('检测失败：' + (egress.error || '未知'))}
                      </Text>
                    </HStack>
                  ) : null}
                </HStack>
                <VStack gap={2}>
                  <HStack gap={2} vAlign="end" wrap="wrap">
                    <TextInput label="代理地址" value={proxy} placeholder="http://127.0.0.1:7890 或 socks5://…" width="var(--cuckoo-field-max)" onChange={(value: string) => { proxyDirty.current = true; setProxy(value); }} />
                    <Button label="保存" variant="primary" isLoading={busy === 'proxy'} onClick={saveProxy} />
                    <Button label="使用系统代理" variant="secondary" isLoading={busy === 'system-proxy'} onClick={useSystemProxy} />
                  </HStack>
                  {proxyMsg ? <Text type="supporting" color="secondary">{proxyMsg}</Text> : null}
                  <Text type="supporting" color="secondary">支持 http:// 与 socks5://；保存后 capy 的请求与出口检测都走它。</Text>
                </VStack>
              </VStack>
            </Section>
            <Section padding={6}>
              <VStack gap={4}>
                <SectionHead
                  icon={CircleStackIcon}
                  title="模型"
                  meta={<Badge variant="neutral" label={models.length + ' 个'} />}
                  description="这些模型注册给 DSH 的 cukoo provider，在模型选择器里直接选。"
                />
                {models.length === 0 ? (
                  <EmptyState isCompact headingLevel={3} title="还没有可用模型" description="登录一个账号后，这里会出现 cukoo/别名/模型 的 id。" />
                ) : (
                  <List hasDividers edge="flush" className="cuckoo-rows">
                    {models.map((m: any) => (
                      <ListItem key={m.id} label={<Text type="code">{m.id}</Text>} description={m.name} />
                    ))}
                  </List>
                )}
              </VStack>
            </Section>
          </VStack>
        ) : null}

        {view === 'api' ? (
          <VStack gap={5}>
            <Section padding={6}>
              <VStack gap={4}>
                <SectionHead
                  icon={ArrowsRightLeftIcon}
                  title="已配置的网关"
                  meta={<Badge variant="neutral" label={gateways.length + ' 个'} />}
                  description="协议是 Cuko API v1：GET /v1/models 与 POST /v1/responses 的 SSE。每个网关在模型选择器里是独立 provider。"
                />
                {gateways.length === 0 ? (
                  <EmptyState isCompact headingLevel={3} title="还没有配置网关" description="在下面填写名称、服务地址和令牌即可添加；每个网关会成为独立的 provider。" />
                ) : (
                  <List hasDividers edge="flush" className="cuckoo-rows">
                    {gateways.map((g: any) => (
                      <ListItem
                        key={g.id}
                        label={(
                          <HStack gap={2} vAlign="center" wrap="wrap">
                            <Text weight="semibold">{g.name}</Text>
                            {g.enabled === false ? <Text type="supporting" color="secondary">已停用</Text> : null}
                          </HStack>
                        )}
                        description={(
                          <VStack gap={1}>
                            <Text type="code" color="secondary">{g.baseUrl}</Text>
                            <Text type="supporting" color="secondary">{'模型 ' + String((g.models || []).length) + ' 个 · provider cuko-' + g.id}</Text>
                          </VStack>
                        )}
                        startContent={<ProviderMark tone="plum" icon={ArrowsRightLeftIcon} size="sm" />}
                        endContent={(
                          <HStack gap={2} vAlign="center" wrap="wrap" hAlign="end">
                            <Button label="拉取模型" variant="secondary" size="sm" isLoading={busy === 'pull:' + g.id} onClick={() => pullModels(g.id)} />
                            <Button label="删除" variant="destructive" size="sm" isLoading={busy === 'drop:' + g.id} onClick={() => dropGateway(g.id)} />
                          </HStack>
                        )}
                      />
                    ))}
                  </List>
                )}
              </VStack>
            </Section>
            <Section padding={6}>
              <VStack gap={4}>
                <SectionHead icon={PlusIcon} title="添加网关" description="添加后立即注册为独立 provider，无需重启 DSH。" />
                <VStack gap={4} className="cuckoo-form-grid">
                  <TextInput label="名称" value={gwName} placeholder="例如 infinall" width="100%" onChange={(value: string) => setGwName(value)} />
                  <TextInput label="服务地址" value={gwUrl} placeholder="http://127.0.0.1:3000" width="100%" onChange={(value: string) => setGwUrl(value)} />
                  <TextInput label="令牌" value={gwToken} placeholder="可留空" width="100%" onChange={(value: string) => setGwToken(value)} />
                  <HStack gap={2}>
                    <Button label="添加网关" variant="primary" icon={<Icon icon={PlusIcon} size="sm" />} isLoading={busy === 'gateway'} onClick={addGateway} />
                  </HStack>
                </VStack>
              </VStack>
            </Section>
          </VStack>
        ) : null}

        {view === 'magpie' ? <MagpieView sub={magpieSub} onNavigate={setMagpieSub} onInstalledCount={setMagpieInstalled} focus={magpieFocus} /> : null}

        {view === 'jifen' ? (
          jifenProvider === '' ? (
            <VStack gap={5}>
              <Section padding={6}>
                <VStack gap={5}>
                  <SectionHead
                    icon={Squares2X2Icon}
                    title="服务商"
                    meta={<Badge variant="neutral" label={JIFEN_PROVIDERS.length + ' 个'} />}
                    description="点开一个服务，查看可用模型、额度说明和上手步骤。"
                  />
                  <Grid columns={{ minWidth: 300, max: 2 }} gap={5}>
                    {JIFEN_PROVIDERS.map((p) => (
                      <ClickableCard key={p.id} label={'查看 ' + p.name} className="cuckoo-provider" padding={6} onClick={() => setJifenProvider(p.id)}>
                        <VStack gap={4}>
                          <HStack gap={4} vAlign="center" wrap="wrap">
                            <ProviderMark tone={p.tone} icon={p.icon} />
                            <VStack gap={1}>
                              <Heading level={3}>{p.name}</Heading>
                              {p.warning ? (
                                <HStack gap={2} vAlign="center">
                                  <StatusDot variant="warning" label={p.warning} />
                                  <Text type="supporting" color="secondary">{p.warning}</Text>
                                </HStack>
                              ) : (
                                <Text type="supporting" color="secondary">{p.id === 'bohrium' ? '按积分（光子）计费' : 'Token Plan · 积分制'}</Text>
                              )}
                            </VStack>
                          </HStack>
                          <Text color="secondary">{p.description}</Text>
                          <HStack className="cuckoo-provider-foot" gap={3} vAlign="center" hAlign="between">
                            <Text type="supporting" color="secondary">{p.meta}</Text>
                            <HStack gap={0} vAlign="center" hAlign="center" className="cuckoo-arrow">
                              <Icon icon={ArrowRightIcon} size="sm" />
                            </HStack>
                          </HStack>
                        </VStack>
                      </ClickableCard>
                    ))}
                  </Grid>
                </VStack>
              </Section>
            </VStack>
          ) : jifenProvider === 'bohrium' ? (
            <VStack gap={5}>
              <Section padding={6}>
                <VStack gap={5}>
                  <HStack className="cuckoo-hero" gap={4} vAlign="start">
                    <ProviderMark tone="bohrium" icon={BeakerIcon} />
                    <VStack className="cuckoo-hero-text" gap={2}>
                      <Text weight="semibold">按积分（光子）计费的模型服务</Text>
                      <Text color="secondary">先注册账号，再获取 API Key；每天还能领取积分。按下面的顺序完成，三步就能开始用模型。</Text>
                    </VStack>
                  </HStack>
                  <HStack gap={2} wrap="wrap" vAlign="center" className="cuckoo-actions">
                    <Button label="注册" variant="primary" icon={<Icon icon={UserPlusIcon} size="sm" />} href={BOHRIUM_LINKS.register} target="_blank" rel="noreferrer" />
                    <Button label="获取 apikey" variant="secondary" icon={<Icon icon={KeyIcon} size="sm" />} href={BOHRIUM_LINKS.apiKey} target="_blank" rel="noreferrer" />
                    <Button label="每日领积分" variant="secondary" icon={<Icon icon={GiftIcon} size="sm" />} href={BOHRIUM_LINKS.daily} target="_blank" rel="noreferrer" />
                  </HStack>
                  <Text type="supporting" color="secondary">自动领积分 开发中</Text>
                </VStack>
              </Section>
              <Section padding={6} variant="muted">
                <VStack gap={4}>
                  <SectionHead icon={DocumentTextIcon} title="第一次使用" description="三个入口分别对应下面三步，按钮都在上面。" />
                  <List hasDividers edge="flush" listStyle="decimal" className="cuckoo-rows">
                    {BOHRIUM_STEPS.map((step, index) => (
                      <ListItem key={step} label={<Text>{step}</Text>} startContent={<Text type="code" color="secondary">{String(index + 1)}</Text>} />
                    ))}
                  </List>
                </VStack>
              </Section>
            </VStack>
          ) : (
            <VStack gap={5}>
              <Section padding={6}>
                <VStack gap={5}>
                  <HStack className="cuckoo-hero" gap={4} vAlign="start">
                    <ProviderMark tone="sensenova" icon={SparklesIcon} />
                    <VStack className="cuckoo-hero-text" gap={2}>
                      <Text weight="semibold">按积分计费 · 每 5 小时一段滚动额度，另有周额度</Text>
                      <Text color="secondary">所有免费模型共用同一份额度。下面是各模型自己画的「骑自行车的鹈鹕」，可据此判断它的实际能力，再针对性使用。</Text>
                    </VStack>
                  </HStack>
                  <HStack gap={2} wrap="wrap" vAlign="center" className="cuckoo-actions">
                    <Button label="添加商汤账号" variant="primary" icon={<Icon icon={UserPlusIcon} size="sm" />} isLoading={busy === 'sensenova'} onClick={startSensenova} />
                    <Text type="supporting" color="secondary">{senseMsg || '登录后自动创建 API Key 并写入 DSH 凭据'}</Text>
                  </HStack>
                </VStack>
              </Section>
              <VStack gap={4}>
                <SectionHead
                  icon={ChatBubbleBottomCenterTextIcon}
                  title="测试提示词"
                  meta={<Badge variant="neutral" label={JIFEN_MODELS.length + ' 张样图'} />}
                  description="每个模型拿到同一句话，自己写一个 HTML 动画。点开卡片可以放大看细节。"
                />
                <Blockquote cite="发给每个模型的原始提示词">
                  Create a self-contained HTML file with a 2D SVG animation of a pelican riding a bicycle. You do not need to write any tests. Do not call any tools.
                </Blockquote>
                <Grid columns={{ minWidth: 300, max: 3 }} gap={5}>
                  {JIFEN_MODELS.map((m) => (
                    <ClickableCard key={m.id} label={m.id + '：放大查看鹈鹕样图'} className="cuckoo-sample" padding={4} onClick={() => setPelicanModel(m.id)}>
                      <VStack gap={3}>
                        <iframe
                          className="cuckoo-preview"
                          srcDoc={PELICAN_HTML[m.id]}
                          title={m.id + ' 的骑自行车鹈鹕样图'}
                        />
                        <VStack gap={1}>
                          <Text type="code">{m.id}</Text>
                          <Text type="supporting" color="secondary">{m.note}</Text>
                        </VStack>
                        <HStack className="cuckoo-provider-foot" gap={2} vAlign="center" hAlign="between">
                          <Text type="supporting" color="secondary">点开看大图</Text>
                          <Icon icon={ArrowsPointingOutIcon} size="sm" color="secondary" />
                        </HStack>
                      </VStack>
                    </ClickableCard>
                  ))}
                </Grid>
              </VStack>
              {pelicanModel !== '' ? (
                <Dialog
                  isOpen
                  onOpenChange={(open: boolean) => { if (!open) setPelicanModel(''); }}
                  purpose="form"
                  width={860}
                >
                  <DialogHeader
                    title={pelicanModel}
                    subtitle="该模型自己画的「骑自行车的鹈鹕」"
                    onOpenChange={() => setPelicanModel('')}
                  />
                  <iframe className="cuckoo-preview-lg" srcDoc={PELICAN_HTML[pelicanModel]} title={pelicanModel} />
                </Dialog>
              ) : null}
            </VStack>
          )
        ) : null}

        {view === 'about' ? (
          <VStack gap={5}>
            <Section padding={6}>
              <VStack gap={5}>
                <SectionHead icon={ArrowDownTrayIcon} title="版本与更新" description="检查 npm 上的最新版本；更新会在下次重启 DSH 后生效。" />
                <Grid columns={{ minWidth: 180, max: 3 }} gap={4}>
                  <VStack gap={1} className="cuckoo-stat">
                    <Text type="supporting" color="secondary">当前版本</Text>
                    <Heading level={3} className="cuckoo-stat-value">{update && update.current ? 'v' + update.current : '未知'}</Heading>
                  </VStack>
                  <VStack gap={1} className="cuckoo-stat">
                    <Text type="supporting" color="secondary">npm 最新版</Text>
                    <Heading level={3} className="cuckoo-stat-value">{update && update.latest ? 'v' + update.latest : '还没检查过'}</Heading>
                  </VStack>
                  <VStack gap={2} className="cuckoo-stat">
                    <Text type="supporting" color="secondary">状态</Text>
                    <HStack gap={2} vAlign="center">
                      <StatusDot variant={update && update.available ? 'accent' : 'success'} label={update && update.available ? '有新版本' : '已是最新'} />
                      <Text weight="semibold">{update && update.available ? ('有新版本 v' + update.latest + ' 可以更新') : '已是最新'}</Text>
                    </HStack>
                  </VStack>
                </Grid>
                <HStack gap={2} wrap="wrap" className="cuckoo-actions">
                  <Button label="检查更新" variant="secondary" icon={<Icon icon={ArrowPathIcon} size="sm" />} isLoading={busy === 'update-check'} onClick={checkUpdateNow} />
                  <Button label="立即更新" variant="primary" icon={<Icon icon={ArrowDownTrayIcon} size="sm" />} isLoading={busy === 'update'} isDisabled={!update || !update.available} onClick={applyUpdateNow} />
                </HStack>
                {updateMsg ? <Text type="supporting" color="secondary">{updateMsg}</Text> : null}
              </VStack>
            </Section>
            <Section padding={6} variant="muted">
              <VStack gap={3}>
                <SectionHead icon={InformationCircleIcon} title="更新说明" />
                <Text color="secondary">插件只做版本检查，发现新版本时在管理页弹出提示。点「立即更新」会调用当前 profile 的包管理器安装 dsh-cuckoo 最新版，装完重启 DSH 生效；源码链接安装则执行 git pull 更新源码并热重载。</Text>
              </VStack>
            </Section>

            <Section padding={6}>
              <VStack gap={4}>
                <SectionHead icon={UserGroupIcon} title="QQ 群" description="扫码进群交流 · 群号 250383183" />
                <HStack gap={5} vAlign="center" wrap="wrap">
                  <img className="cuckoo-qq-qr" src={qqGroupQr} alt="cuckoo QQ 群二维码，群号 250383183" />
                  <VStack gap={2}>
                    <Text weight="semibold">cuckoo QQ 群</Text>
                    <Text type="supporting" color="secondary">群号：250383183</Text>
                    <Text type="supporting" color="secondary">用 QQ 扫一扫，或搜群号加群。</Text>
                  </VStack>
                </HStack>
              </VStack>
            </Section>
          </VStack>
        ) : null}

        {showUpdate ? (
          <Dialog
            isOpen
            onOpenChange={(open: boolean) => { if (!open) dismissUpdate(); }}
            purpose="form"
            width={560}
          >
            <DialogHeader
              title={pendingUpdate ? ('新版本 v' + pendingUpdate.version + ' 已下载') : ('发现新版本 v' + String(update.latest || ''))}
              subtitle={pendingUpdate ? '重启 DSH 后自动生效。' : ('当前 v' + String(update.current || '') + '，更新后重启 DSH 生效。')}
              onOpenChange={() => dismissUpdate()}
            />
            <VStack gap={4}>
              <Text type="supporting" color="secondary">
                {pendingUpdate ? '安装包已下载并通过校验，重启一次就会换成新版本。' : 'dsh-cuckoo 有新版本可用，点一下就能更新。'}
              </Text>
              <HStack gap={2} wrap="wrap" className="cuckoo-dialog-actions">
                {pendingUpdate ? (
                  <Button label="丢弃这次更新" variant="secondary" isLoading={busy === 'update-discard'} onClick={dropUpdate} />
                ) : (
                  <Button label="立即更新" variant="primary" isLoading={busy === 'update'} onClick={applyUpdateNow} />
                )}
                <Button label="稍后" variant="ghost" onClick={dismissUpdate} />
              </HStack>
              {updateMsg ? <Text type="supporting" color="secondary">{updateMsg}</Text> : null}
            </VStack>
          </Dialog>
        ) : null}

        {/* 「问 AI」弹窗：Magpie 各视图页头的「问 AI」按钮共用。 */}
        <AskAiDialog />
      </VStack>
    </AppShell>
  );
}
