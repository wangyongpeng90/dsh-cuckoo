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
import { Avatar } from '@astryxdesign/core/Avatar';
import { Icon } from '@astryxdesign/core/Icon';
import { PELICAN_HTML } from './pelicanAssets';
import MagpieView from './MagpieView';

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

const JIFEN_PROVIDERS: Array<{ id: JifenProviderId; name: string; description: string; warning?: string }> = [
  {
    id: 'bohrium',
    name: '玻尔科学空间',
    description: '按积分（光子）计 · 注册、获取 apikey、每日领积分',
  },
  {
    id: 'sensenova',
    name: '商汤日日新',
    description: 'Token Plan · 每 5 小时滚动额度 · 另有周额度 · ' + JIFEN_MODELS.length + ' 个模型',
    warning: '开发中功能不完善',
  },
];

const BOHRIUM_LINKS = {
  register: 'https://l.dp-lib.com/t9kiZjXx',
  apiKey: 'https://coding-plan.dp.tech/#access',
  daily: 'https://club.bohrium.com/#/daily',
};

type ViewId = 'prompts' | 'free' | 'api' | 'jifen' | 'about' | 'magpie';

const VIEWS: Array<{ id: ViewId; label: string }> = [
  { id: 'jifen', label: '积分模型' },
  { id: 'prompts', label: '系统提示词设置' },
  { id: 'free', label: '客户端免费模型' },
  { id: 'magpie', label: 'Magpie 插件' },
  { id: 'api', label: 'cuko api' },
  { id: 'about', label: '关于 / 更新' },
];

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

export default function CuckooPage() {
  const [view, setView] = useState<ViewId>('jifen');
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
    setUpdateMsg('正在安装最新版…');
    const out = await post('/cuckoo/update/apply');
    if (out && out.ok === false) { setUpdateMsg(out.error || '更新失败'); return; }
    setUpdateMsg('已安装 ' + String(out.version || '最新版') + '，重启 DSH 后生效');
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

  const flowVariant = flow.step === 'ready' ? 'success' : flow.step === 'error' ? 'error' : 'neutral';

  return (
    <AppShell
      contentPadding={3}
      variant="section"
      sideNav={
        <SideNav collapsible resizable={{ defaultWidth: 192, minWidth: 160, maxWidth: 320 }} header={<SideNavHeading heading="cuckoo 管理" />}>
          <SideNavSection title="设置" isHeaderHidden>
            {VIEWS.map(item => (
              <SideNavItem key={item.id} label={item.label} isSelected={view === item.id} onClick={() => { setView(item.id); setJifenProvider(''); }} />
            ))}
          </SideNavSection>
        </SideNav>
      }>
      <VStack gap={6} style={{ paddingBottom: 'var(--spacing-16)' }}>
        <HStack gap={3} vAlign="center" hAlign="end" wrap="wrap">
          <StatusDot variant={flowVariant} label={flow.message || '就绪'} />
          <Button label="刷新" variant="secondary" size="sm" isLoading={busy === 'refresh'} onClick={() => run('refresh', refresh)} />
        </HStack>
        {error ? <Badge variant="error" label={error} /> : null}
        {view === 'prompts' ? (
          <VStack gap={6}>
            <Section padding={3} dividers={['bottom']}>
              <VStack gap={4}>
                <Heading level={2}>cuck api 提示词</Heading>
                <Text type="supporting" color="secondary">拼在【系统指令】里、DSH 提示词之后；留空则用内置默认文案。</Text>
                <TextArea label="后管场景" value={scenarioText} onChange={(value: string) => setScenarioText(value)} />
                <HStack gap={2} wrap="wrap">
                  <Button label="保存这段提示词" variant="primary" isLoading={busy === 'scenario'} onClick={saveScenario} />
                  <Button label="恢复内置默认" variant="ghost" onClick={() => run('scenario', async () => {
                    await post('/cuckoo/scenario', { text: '' });
                    scenarioLoaded.current = false;
                    await loadScenario();
                  })} />
                </HStack>
              </VStack>
            </Section>
            <Section padding={3} dividers={['bottom']}>
              <VStack gap={3}>
                <Heading level={2}>发给 capy / 网关的段开关</Heading>
                <Text type="supporting" color="secondary">只有勾选的段会进请求，顺序与内容仍按 DSH 原样；固定段可以点「编辑」改文本。</Text>
                <List hasDividers edge="flush">
                  {sectionRows.map((s: any) => (
                    <ListItem
                      key={s.name}
                      label={<Text type="code">{String(s.order) + ' ' + s.name}</Text>}
                      description={[s.description, s.dynamic === false ? String(s.chars) + ' 字符' : ''].filter(Boolean).join(' · ')}
                      endContent={(
                        <HStack gap={2} vAlign="center">
                          <Badge variant="neutral" label={s.dynamic ? '动态生成' : '固定'} />
                          {s.edited ? <Badge variant="success" label="已覆盖" /> : null}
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
              width={720}
            >
              <DialogHeader
                title={sectionDraft.name}
                subtitle="保存后会覆盖这一段提示词，下一次新建会话生效。"
                onOpenChange={() => setSectionDraft({ name: '', text: '' })}
              />
              <VStack gap={4}>
                <TextArea label="提示词内容" value={sectionDraft.text} onChange={(value: string) => setSectionDraft({ name: sectionDraft.name, text: value })} />
                <HStack gap={2}>
                  <Button label="保存本段" variant="primary" isLoading={busy === 'section:' + sectionDraft.name} onClick={() => saveSection(sectionDraft.name, sectionDraft.text)} />
                  <Button label="取消" variant="ghost" onClick={() => setSectionDraft({ name: '', text: '' })} />
                </HStack>
              </VStack>
            </Dialog> : null}
            <Section padding={3}>
              <VStack gap={3}>
                <Heading level={2}>运行时上下文</Heading>
                <Text type="supporting" color="secondary">按当前会话的工具集与服务实时渲染，不提供编辑。</Text>
                <List hasDividers edge="flush">
                  {(sections && sections.contexts ? sections.contexts : []).map((c: any) => (
                    <ListItem key={'ctx:' + c.name} label={c.name} description={c.description} startContent={<Text type="code">{String(c.order)}</Text>} endContent={<Text type="supporting" color="secondary">{String(c.chars) + ' 字符'}</Text>} />
                  ))}
                </List>
              </VStack>
            </Section>
          </VStack>
        ) : null}
        {view === 'free' ? (
          <VStack gap={6}>
            <Section padding={3} dividers={['bottom']}>
              <VStack gap={4}>
                <Heading level={2}>capy 账号</Heading>
                <HStack gap={2} wrap="wrap">
                  <Button label="登录 capy / 添加账号" variant="primary" isLoading={busy === 'login'} onClick={login} />
                  <Button label="刷新设备状态" variant="secondary" isLoading={busy === 'reconnect'} onClick={reconnect} />
                </HStack>
                <Text type="supporting" color="secondary">登录窗口开在宿主机上；登录完成后会等网页 onboarding，再注册虚拟设备。</Text>
                {accounts.length === 0 ? (
                  <Text type="supporting" color="secondary">还没有账号。</Text>
                ) : (
                  <List hasDividers edge="flush">
                    {accounts.map((a: any) => (
                      <ListItem
                        key={a.userId}
                        label={a.alias || a.userId}
                        description={[a.email || '无邮箱', a.orgId ? 'org ' + String(a.orgId).slice(0, 10) : '', a.device ? '设备 ' + String(a.device.deviceId).slice(0, 12) : '未注册设备'].filter(Boolean).join(' · ')}
                        endContent={(
                          <HStack gap={2} vAlign="center">
                            <StatusDot variant={a.tunnel === 'ready' ? 'success' : a.tunnel === 'error' ? 'error' : 'neutral'} label={a.tunnel} />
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
            <Section padding={3} dividers={['bottom']}>
              <VStack gap={4}>
                <Heading level={2}>出口与代理</Heading>
                <HStack gap={2} vAlign="center" wrap="wrap">
                  <Button label="检测当前网络IP" variant="secondary" isLoading={busy === 'egress'} onClick={checkEgress} />
                  {egress ? (
                    <Badge variant={egress.ok ? (egress.supported ? 'success' : 'warning') : 'error'} label={egress.ok ? (egress.ip + ' · ' + (egress.countryName || egress.country || '?') + (egress.supported ? '（支持免费模型）' : '（不支持免费模型）')) : ('检测失败：' + (egress.error || '未知'))} />
                  ) : null}
                </HStack>
                <Text type="supporting" color="secondary">capy 免费模型只支持美国、加拿大、英国、澳大利亚、新西兰、爱尔兰的 IP 使用，需要使用 VPN 切换到这些地区。</Text>
                <HStack gap={2} vAlign="end" wrap="wrap">
                  <TextInput label="代理地址" value={proxy} placeholder="http://127.0.0.1:7890 或 socks5://…" onChange={(value: string) => { proxyDirty.current = true; setProxy(value); }} />
                  <Button label="保存" variant="primary" isLoading={busy === 'proxy'} onClick={saveProxy} />
                  <Button label="使用系统代理" variant="secondary" isLoading={busy === 'system-proxy'} onClick={useSystemProxy} />
                </HStack>
                {proxyMsg ? <Text type="supporting" color="secondary">{proxyMsg}</Text> : null}
                <Text type="supporting" color="secondary">支持 http:// 与 socks5://；保存后 capy 的请求与出口检测都走它。</Text>
              </VStack>
            </Section>
            <Section padding={3}>
              <VStack gap={4}>
                <Heading level={2}>模型</Heading>
                <Text type="supporting" color="secondary">这些模型注册给 DSH 的 cukoo provider，在模型选择器里直接选。</Text>
                {models.length === 0 ? (
                  <Text type="supporting" color="secondary">登录一个账号后这里会出现 cukoo/别名/模型 的 id。</Text>
                ) : (
                  <List hasDividers edge="flush">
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
          <Section padding={3}>
            <VStack gap={4}>
              <Heading level={2}>Cuko API 网关</Heading>
              <Text type="supporting" color="secondary">协议是 Cuko API v1：GET /v1/models 与 POST /v1/responses 的 SSE。每个网关在模型选择器里是独立 provider。</Text>
              {gateways.length === 0 ? (
                <Text type="supporting" color="secondary">还没有配置网关。</Text>
              ) : (
                <List hasDividers edge="flush">
                  {gateways.map((g: any) => (
                    <ListItem
                      key={g.id}
                      label={g.name + (g.enabled === false ? '（已停用）' : '')}
                      description={g.baseUrl + ' · 模型 ' + String((g.models || []).length) + ' 个 · provider cuko-' + g.id}
                      endContent={(
                        <HStack gap={2} vAlign="center">
                          <Button label="拉取模型" variant="secondary" size="sm" isLoading={busy === 'pull:' + g.id} onClick={() => pullModels(g.id)} />
                          <Button label="删除" variant="destructive" size="sm" isLoading={busy === 'drop:' + g.id} onClick={() => dropGateway(g.id)} />
                        </HStack>
                      )}
                    />
                  ))}
                </List>
              )}
              <HStack gap={2} vAlign="end" wrap="wrap">
                <TextInput label="名称" value={gwName} placeholder="例如 infinall" onChange={(value: string) => setGwName(value)} />
                <TextInput label="服务地址" value={gwUrl} placeholder="http://127.0.0.1:3000" onChange={(value: string) => setGwUrl(value)} />
                <TextInput label="令牌" value={gwToken} placeholder="可留空" onChange={(value: string) => setGwToken(value)} />
                <Button label="添加网关" variant="primary" isLoading={busy === 'gateway'} onClick={addGateway} />
              </HStack>
            </VStack>
          </Section>
        ) : null}
        {view === 'magpie' ? <MagpieView /> : null}
        {view === 'jifen' ? (
          jifenProvider === '' ? (
            <VStack gap={6}>
              <Section padding={3} dividers={['bottom']}>
                <VStack gap={2}>
                  <Heading level={2}>积分模型</Heading>
                  <Text color="secondary">按积分换额度：选择一个服务，查看可用模型、额度说明和测试样图。</Text>
                </VStack>
              </Section>
              <Section padding={3} variant="muted">
                <List
                  hasDividers
                  density="spacious"
                  header={<HStack gap={2} vAlign="center"><Heading level={3}>服务商</Heading><Text type="supporting" color="secondary">{JIFEN_PROVIDERS.length + ' 个'}</Text></HStack>}
                >
                  {JIFEN_PROVIDERS.map((p) => (
                    <ListItem
                      key={p.id}
                      label={(
                        <HStack gap={2} vAlign="center" wrap="wrap">
                          <Text weight="semibold">{p.name}</Text>
                          {p.warning ? <Text type="supporting" color="secondary">{p.warning}</Text> : null}
                        </HStack>
                      )}
                      description={<Text type="supporting" color="secondary">{p.description}</Text>}
                      startContent={<Avatar name={p.name} size="lg" shape="rounded" />}
                      endContent={<HStack gap={2} vAlign="center"><Text type="supporting" color="secondary">查看</Text><Icon icon="chevronRight" size="sm" color="secondary" /></HStack>}
                      onClick={() => setJifenProvider(p.id)}
                    />
                  ))}
                </List>
              </Section>
            </VStack>
          ) : jifenProvider === 'bohrium' ? (
            <VStack gap={6}>
              <HStack gap={2} vAlign="center">
                <Button label="← 返回积分模型" variant="ghost" size="sm" onClick={() => setJifenProvider('')} />
              </HStack>
              <Section padding={3}>
                <VStack gap={4}>
                  <Heading level={2}>玻尔科学空间</Heading>
                  <Text type="supporting" color="secondary">按积分（光子）计费的模型服务。先注册账号，再获取 API Key，每天还能领取积分。</Text>
                  <HStack gap={2} wrap="wrap" vAlign="center">
                    <Button label="注册" variant="primary" href={BOHRIUM_LINKS.register} target="_blank" rel="noreferrer" />
                    <Button label="获取 apikey" variant="secondary" href={BOHRIUM_LINKS.apiKey} target="_blank" rel="noreferrer" />
                    <Button label="每日领积分" variant="secondary" href={BOHRIUM_LINKS.daily} target="_blank" rel="noreferrer" />
                  </HStack>
                  <Text type="supporting" color="secondary">自动领积分 开发中</Text>
                </VStack>
              </Section>
            </VStack>
          ) : (
            <VStack gap={6}>
              <HStack gap={2} vAlign="center">
                <Button label="← 返回积分模型" variant="ghost" size="sm" onClick={() => setJifenProvider('')} />
              </HStack>
              <Section padding={3} dividers={['bottom']}>
                <VStack gap={4}>
                  <Heading level={2}>商汤日日新</Heading>
                  <Text type="supporting" color="secondary">额度按积分计：每 5 小时一段滚动额度，另有周额度，所有免费模型共用同一份额度。下面是各模型自己画的「骑自行车的鹈鹕」，可据此判断它的实际能力，再针对性使用。</Text>
                  <HStack gap={2} wrap="wrap" vAlign="center">
                    <Button label="添加商汤账号" variant="primary" isLoading={busy === 'sensenova'} onClick={startSensenova} />
                    <Text type="supporting" color="secondary">{senseMsg || '登录后自动创建 API Key 并写入 DSH 凭据'}</Text>
                  </HStack>
                </VStack>
              </Section>
              <Section padding={3}>
                <VStack gap={4}>
                  <Text type="supporting" color="secondary">测试提示词：Create a self-contained HTML file with a 2D SVG animation of a pelican riding a bicycle. You do not need to write any tests. Do not call any tools.</Text>
                  <Grid columns={2} gap={5}>
                  {JIFEN_MODELS.map((m) => (
                    <ClickableCard key={m.id} label={m.id} onClick={() => setPelicanModel(m.id)}>
                      <VStack gap={3}>
                        <iframe
                          srcDoc={PELICAN_HTML[m.id]}
                          title={m.id}
                          width="100%"
                          height={240}
                          style={{ pointerEvents: 'none' }}
                        />
                        <Text type="code">{m.id}</Text>
                        <Text type="supporting" color="secondary">{m.note}</Text>
                      </VStack>
                    </ClickableCard>
                  ))}
                  </Grid>
                </VStack>
              </Section>
              {pelicanModel !== '' ? (
                <Dialog
                  isOpen
                  onOpenChange={(open: boolean) => { if (!open) setPelicanModel(''); }}
                  purpose="form"
                  width={760}
                >
                  <DialogHeader
                    title={pelicanModel}
                    subtitle="该模型自己画的「骑自行车的鹈鹕」"
                    onOpenChange={() => setPelicanModel('')}
                  />
                  <iframe srcDoc={PELICAN_HTML[pelicanModel]} title={pelicanModel} width="100%" height={480} />
                </Dialog>
              ) : null}
            </VStack>
          )
        ) : null}
        {view === 'about' ? (
          <VStack gap={6}>
            <Section padding={3} dividers={['bottom']}>
              <VStack gap={4}>
                <Heading level={2}>版本与更新</Heading>
                <List hasDividers edge="flush">
                  <ListItem label="当前版本" description={update && update.current ? 'v' + update.current : '未知'} />
                  <ListItem label="npm 最新版" description={update && update.latest ? 'v' + update.latest : '还没检查过'} />
                  <ListItem label="状态" description={update && update.available ? ('有新版本 v' + update.latest + ' 可以更新') : '已是最新'} />
                </List>
                <HStack gap={2} wrap="wrap">
                  <Button label="检查更新" variant="secondary" isLoading={busy === 'update-check'} onClick={checkUpdateNow} />
                  <Button label="立即更新" variant="primary" isLoading={busy === 'update'} isDisabled={!update || !update.available} onClick={applyUpdateNow} />
                </HStack>
                {updateMsg ? <Text type="supporting" color="secondary">{updateMsg}</Text> : null}
              </VStack>
            </Section>
            <Section padding={3}>
              <VStack gap={3}>
                <Heading level={2}>说明</Heading>
                <Text type="supporting" color="secondary">插件只做版本检查，发现新版本时在管理页弹出提示。点「立即更新」会调用当前 profile 的包管理器安装 dsh-cuckoo 最新版，装完重启 DSH 生效。</Text>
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
              <HStack gap={2} wrap="wrap">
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
        <Section padding={8} />
      </VStack>
    </AppShell>
  );
}
