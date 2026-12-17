import { useCallback, useEffect, useRef, useState } from 'react';
import { Section } from '@astryxdesign/core/Section';
import { List, ListItem } from '@astryxdesign/core/List';
import { Button } from '@astryxdesign/core/Button';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { VStack, HStack } from '@astryxdesign/core/Stack';
import { Badge } from '@astryxdesign/core/Badge';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';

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

type LoginState = {
  provider: string;
  providerName: string;
  method: number;
  type: string;
  label: string;
  inputs: Record<string, string>;
  prompt: any;
  stage: 'prompt' | 'key' | 'authorizing' | 'url' | 'waiting' | 'done' | 'error';
  value: string;
  keyValue: string;
  session: string;
  url: string;
  instructions: string;
  flow: string;
  error: string;
  account: string;
  secretPrompt: boolean;
};

export default function MagpieView() {
  const [status, setStatus] = useState<any>(null);
  const [market, setMarket] = useState<any>(null);
  const [query, setQuery] = useState('');
  const [spec, setSpec] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [login, setLogin] = useState<LoginState | null>(null);
  const pollRef = useRef<any>(null);

  const stopPolling = useCallback(() => {
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
  }, []);

  const refreshStatus = useCallback(async () => {
    try { setStatus(await api('/cuckoo/magpie/status')); } catch (e) { setError(message(e)); }
  }, []);

  const loadMarket = useCallback(async (force?: boolean) => {
    try { setMarket(await api('/cuckoo/magpie/market' + (force ? '?force=1' : ''))); } catch (e) { setError(message(e)); }
  }, []);

  useEffect(() => {
    void refreshStatus();
    void loadMarket();
    return () => stopPolling();
  }, [refreshStatus, loadMarket, stopPolling]);

  const isReady = Boolean(status && status.ready);
  useEffect(() => {
    if (isReady) return undefined;
    const timer = setInterval(() => { void refreshStatus(); }, 2000);
    return () => clearInterval(timer);
  }, [isReady, refreshStatus]);

  const run = async (key: string, action: () => Promise<void>) => {
    setBusy(key); setError(''); setNotice('');
    try { await action(); } catch (e) { setError(message(e)); } finally { setBusy(''); }
  };

  const installSpec = (value: string) => run('install:' + value, async () => {
    const out = await post('/cuckoo/magpie/install', { spec: value });
    if (!out.ok) { setError(out.error || '安装失败'); return; }
    setNotice('已安装 ' + value);
    if (value === spec.trim()) setSpec('');
    await refreshStatus(); await loadMarket();
  });

  const removePlugin = (name: string) => run('remove:' + name, async () => {
    const out = await post('/cuckoo/magpie/remove', { name });
    if (!out.ok) { setError(out.error || '卸载失败'); return; }
    await refreshStatus(); await loadMarket();
  });

  const togglePlugin = (name: string, enabled: boolean) => run('toggle:' + name, async () => {
    const out = await post('/cuckoo/magpie/toggle', { name, enabled });
    if (!out.ok) { setError(out.error || '切换失败'); return; }
    await refreshStatus();
  });

  const removeAccount = (provider: string, account: string) => run('account:' + account, async () => {
    await post('/cuckoo/magpie/account/remove', { provider, account });
    await refreshStatus();
  });

  const refreshAll = () => run('refresh', async () => {
    const out = await post('/cuckoo/magpie/refresh');
    if (out.ok === false) setError(out.error || '刷新失败');
    await refreshStatus(); await loadMarket();
  });

  const pollLogin = (session: string) => {
    stopPolling();
    let count = 0;
    pollRef.current = setInterval(async () => {
      count += 1;
      if (count > 600) { stopPolling(); setLogin((l) => l ? { ...l, stage: 'error', error: '等待登录超时' } : l); return; }
      try {
        const r = await api('/cuckoo/magpie/login/result?session=' + encodeURIComponent(session));
        if (r.status === 'ok') { stopPolling(); setLogin((l) => l ? { ...l, stage: 'done', account: r.account || '' } : l); void refreshStatus(); }
        else if (r.status === 'error') { stopPolling(); setLogin((l) => l ? { ...l, stage: 'error', error: r.error || '登录失败' } : l); }
      } catch (e) { /* keep polling */ }
    }, 1000);
  };

  const beginCallback = async (state: LoginState, session: string, code: string) => {
    setLogin({ ...state, session, stage: 'waiting' });
    await post('/cuckoo/magpie/login/callback', { session, code });
    pollLogin(session);
  };

  const submitApiKey = async (state: LoginState, key: string) => {
    setLogin({ ...state, stage: 'authorizing', keyValue: key });
    try {
      const out = await post('/cuckoo/magpie/login/apikey', { provider: state.provider, method: state.method, inputs: state.inputs, key });
      if (!out.ok) { setLogin({ ...state, stage: 'error', error: out.error || '登录失败' }); return; }
      setLogin({ ...state, stage: 'done', account: out.account || '' });
      void refreshStatus();
    } catch (e) { setLogin({ ...state, stage: 'error', error: message(e) }); }
  };

  const authorizeNow = async (state: LoginState) => {
    setLogin({ ...state, stage: 'authorizing' });
    try {
      const out = await post('/cuckoo/magpie/login/authorize', { provider: state.provider, method: state.method, inputs: state.inputs });
      if (!out.ok) { setLogin({ ...state, stage: 'error', error: out.error || '无法开始登录' }); return; }
      const next: LoginState = { ...state, session: out.session, url: out.url || '', instructions: out.instructions || '', flow: out.method || 'auto' };
      if (out.method === 'code') setLogin({ ...next, stage: 'url' });
      else await beginCallback(next, out.session, '');
    } catch (e) { setLogin({ ...state, stage: 'error', error: message(e) }); }
  };

  const advancePrompt = async (state: LoginState) => {
    setLogin({ ...state, stage: 'authorizing' });
    try {
      const out = await post('/cuckoo/magpie/login/next', { provider: state.provider, method: state.method, inputs: state.inputs });
      const prompt = out && out.prompt ? out.prompt : null;
      if (prompt) { setLogin({ ...state, prompt, stage: 'prompt', value: '' }); return; }
      if (state.type === 'api') {
        if (state.keyValue !== '' || state.secretPrompt) { await submitApiKey(state, state.keyValue); return; }
        setLogin({ ...state, prompt: null, stage: 'key' });
        return;
      }
      await authorizeNow(state);
    } catch (e) { setLogin({ ...state, stage: 'error', error: message(e) }); }
  };

  const startLogin = async (provider: any, method: any) => {
    setError(''); setNotice('');
    const state: LoginState = {
      provider: provider.id, providerName: provider.name || provider.id, method: method.index, type: method.type, label: method.label || '',
      inputs: {}, prompt: null, stage: 'authorizing', value: '', keyValue: '', session: '', url: '', instructions: '', flow: '', error: '', account: '',
      secretPrompt: method.hasSecretPrompt === true,
    };
    setLogin(state);
    if (method.type === 'api' && method.keyless) {
      await submitApiKey(state, '');
      return;
    }
    await advancePrompt(state);
  };

  const closeLogin = () => {
    stopPolling();
    if (login && (login.stage === 'waiting' || login.stage === 'url' || login.stage === 'authorizing')) {
      if (login.session) { post('/cuckoo/magpie/login/cancel', { session: login.session }).catch(() => {}); }
    }
    setLogin(null);
  };

  const answerPrompt = () => {
    if (!login || !login.prompt) return;
    const value = login.value;
    const next: LoginState = { ...login, inputs: { ...login.inputs, [login.prompt.key]: value }, prompt: null, value: '' };
    setLogin(next);
    void advancePrompt(next);
  };

  const installed: any[] = (status && status.installed) || [];
  const installedNames = new Set(installed.map((x: any) => x.name));
  const providers: any[] = (status && status.providers) || [];
  const loadResults: any[] = (status && status.loadResults) || [];
  const failedLoads = loadResults.filter((x: any) => x && x.ok === false);
  const items: any[] = (market && market.items) || [];
  const needle = query.trim().toLowerCase();
  const filtered = items.filter((item: any) => {
    if (!needle) return true;
    return [item.name, item.package, (item.providers || []).join(' '), item.summary && item.summary.zh, item.summary && item.summary.en].join(' ').toLowerCase().includes(needle);
  });

  return (
    <VStack gap={6}>
      <Section padding={3} dividers={['bottom']}>
        <VStack gap={3}>
          <Heading level={2}>Magpie 插件</Heading>
          <Text type="supporting" color="secondary">兼容 magpie 社区「订阅」插件：装好后由插件负责账号登录、模型清单和请求转发，模型直接出现在 DSH 模型选择器里。</Text>
          <HStack gap={2} wrap="wrap" vAlign="center">
            <Badge variant={status && status.ready ? 'success' : 'neutral'} label={status && status.ready ? '加载器就绪' : (status && status.error ? ('加载器异常：' + status.error) : '加载中…')} />
            <Button label="刷新状态" variant="secondary" size="sm" isLoading={busy === 'refresh'} onClick={refreshAll} />
          </HStack>
          {error ? <Badge variant="error" label={error} /> : null}
          {notice ? <Text type="supporting" color="secondary">{notice}</Text> : null}
        </VStack>
      </Section>

      <Section padding={3} dividers={['bottom']}>
        <VStack gap={4}>
          <Heading level={3}>已安装</Heading>
          {installed.length === 0 ? <Text type="supporting" color="secondary">还没有安装插件。可以在上面的市场里选一个，或在下面填 npm 包名。</Text> : (
            <List hasDividers edge="flush">
              {installed.map((p: any) => (
                <ListItem
                  key={p.name}
                  label={p.name}
                  description={p.version + (p.enabled ? '' : ' · 已停用')}
                  endContent={(
                    <HStack gap={2} vAlign="center">
                      <Button label={p.enabled ? '停用' : '启用'} variant="secondary" size="sm" isLoading={busy === 'toggle:' + p.name} onClick={() => togglePlugin(p.name, !p.enabled)} />
                      <Button label="卸载" variant="destructive" size="sm" isLoading={busy === 'remove:' + p.name} onClick={() => removePlugin(p.name)} />
                    </HStack>
                  )}
                />
              ))}
            </List>
          )}
          {failedLoads.length > 0 ? (
            <VStack gap={1}>
              {failedLoads.map((x: any) => (
                <Text key={x.spec} type="supporting" color="secondary">{'加载失败 ' + x.spec + '：' + String(x.error || '').slice(0, 300)}</Text>
              ))}
            </VStack>
          ) : null}
          {providers.length > 0 ? (
            <VStack gap={4}>
              <Heading level={3}>Provider 与账号</Heading>
              {providers.map((p: any) => (
                <VStack key={p.id} gap={2}>
                  <Text weight="semibold">{p.name} <Text type="code" color="secondary">{p.id}</Text></Text>
                  <HStack gap={2} wrap="wrap">
                    {(p.methods || []).map((m: any) => (
                      <Button key={m.index} label={m.label || (m.type === 'api' ? 'API Key' : 'OAuth 登录')} variant="secondary" size="sm" onClick={() => startLogin(p, m)} />
                    ))}
                  </HStack>
                  {(p.accounts || []).length === 0 ? <Text type="supporting" color="secondary">还没有账号，选上面的登录方式添加。</Text> : (
                    <List hasDividers edge="flush">
                      {(p.accounts || []).map((a: any) => (
                        <ListItem
                          key={a.key}
                          label={a.label || a.key}
                          description={a.type + ' · ' + a.routeId + ' · ' + ((a.models || []).length) + ' 个模型'}
                          endContent={<Button label="移除账号" variant="destructive" size="sm" isLoading={busy === 'account:' + a.key} onClick={() => removeAccount(p.id, a.key)} />}
                        />
                      ))}
                    </List>
                  )}
                </VStack>
              ))}
            </VStack>
          ) : null}
        </VStack>
      </Section>

      <Section padding={3} dividers={['bottom']}>
        <VStack gap={3}>
          <Heading level={3}>订阅市场</Heading>
          <Text type="supporting" color="secondary">来自 magpie-community/plugins 的 registry.json，只列带 provider 的「订阅」插件（反代）。共 {items.length} 个。</Text>
          <HStack gap={2} wrap="wrap" vAlign="end">
            <TextInput label="搜索" value={query} placeholder="名字 / provider / 简介" onChange={(value: string) => setQuery(value)} />
            <Button label="刷新市场" variant="secondary" onClick={() => run('market', () => loadMarket(true))} />
          </HStack>
          {market && market.stale ? <Text type="supporting" color="secondary">{'市场列表来自缓存' + (market.error ? ('（' + market.error + '）') : '')}</Text> : null}
          {filtered.length === 0 ? <Text type="supporting" color="secondary">没有匹配的插件。</Text> : (
            <List hasDividers edge="flush">
              {filtered.slice(0, 30).map((item: any) => (
                <ListItem
                  key={item.package}
                  label={item.name}
                  description={(item.summary && (item.summary.zh || item.summary.en) || '') + ' · provider: ' + (item.providers || []).join(', ')}
                  endContent={installedNames.has(item.package)
                    ? <Badge variant="success" label="已安装" />
                    : <Button label="安装" variant="secondary" size="sm" isLoading={busy === 'install:' + item.package} onClick={() => installSpec(item.package)} />}
                />
              ))}
            </List>
          )}
          {filtered.length > 30 ? <Text type="supporting" color="secondary">{'还有 ' + (filtered.length - 30) + ' 个，搜索可缩小范围'}</Text> : null}
        </VStack>
      </Section>

      <Section padding={3}>
        <VStack gap={3}>
          <Heading level={3}>直接安装 npm 包</Heading>
          <Text type="supporting" color="secondary">市场里没有的包可以直接填 npm 包名或 name@version。安装使用 DSH 自带的 pnpm。</Text>
          <HStack gap={2} wrap="wrap" vAlign="end">
            <TextInput label="npm 包名" value={spec} placeholder="@magpie-community/opencode-kiro-auth" onChange={(value: string) => setSpec(value)} />
            <Button label="安装" variant="primary" isDisabled={spec.trim() === ''} isLoading={busy === 'install:' + spec.trim()} onClick={() => installSpec(spec.trim())} />
          </HStack>
        </VStack>
      </Section>

      {login ? (
        <Dialog isOpen onOpenChange={(open: boolean) => { if (!open) closeLogin(); }} purpose="form" width={620}>
          <DialogHeader
            title={'登录 ' + login.providerName + (login.label ? ' · ' + login.label : '')}
            subtitle={login.stage === 'done' ? '登录成功' : '按插件的登录流程完成'}
            onOpenChange={() => closeLogin()}
          />
          <VStack gap={3}>
            {login.stage === 'prompt' && login.prompt ? (
              <VStack gap={3}>
                <Text>{login.prompt.message}</Text>
                {login.prompt.type === 'select' ? (
                  <VStack gap={2}>
                    {(login.prompt.options || []).map((o: any) => (
                      <Button key={o.value} label={o.label + (o.hint ? ' — ' + o.hint : '')} variant="secondary" onClick={() => {
                        const next: LoginState = { ...login, inputs: { ...login.inputs, [login.prompt.key]: o.value }, prompt: null, value: '' };
                        setLogin(next); void advancePrompt(next);
                      }} />
                    ))}
                  </VStack>
                ) : (
                  <HStack gap={2} vAlign="end" wrap="wrap">
                    <TextInput label={login.prompt.key} value={login.value} placeholder={login.prompt.placeholder || ''} onChange={(value: string) => setLogin({ ...login, value })} />
                    <Button label="下一步" variant="primary" isDisabled={login.value === ''} onClick={answerPrompt} />
                  </HStack>
                )}
              </VStack>
            ) : null}
            {login.stage === 'key' ? (
              <VStack gap={3}>
                <Text>请输入 API Key。</Text>
                <HStack gap={2} vAlign="end" wrap="wrap">
                  <TextInput label="API Key" value={login.keyValue} onChange={(value: string) => setLogin({ ...login, keyValue: value })} />
                  <Button label="提交" variant="primary" isDisabled={login.keyValue === ''} onClick={() => void submitApiKey(login, login.keyValue)} />
                </HStack>
              </VStack>
            ) : null}
            {login.stage === 'authorizing' ? <Text type="supporting" color="secondary">正在准备登录…</Text> : null}
            {login.stage === 'url' ? (
              <VStack gap={3}>
                <Text>{login.instructions || '请在浏览器里完成登录。'}</Text>
                {login.url ? <Button label="打开登录页" variant="primary" href={login.url} target="_blank" rel="noreferrer" /> : null}
                <HStack gap={2} vAlign="end" wrap="wrap">
                  <TextInput label="登录后回调地址或授权码" value={login.value} onChange={(value: string) => setLogin({ ...login, value })} />
                  <Button label="提交" variant="primary" isDisabled={login.value === ''} onClick={() => { void beginCallback(login, login.session, login.value); }} />
                </HStack>
              </VStack>
            ) : null}
            {login.stage === 'waiting' ? (
              <VStack gap={3}>
                <Text>{login.instructions || '请在浏览器里完成登录，完成后这里会自动继续。'}</Text>
                {login.url ? <Button label="打开登录页" variant="secondary" href={login.url} target="_blank" rel="noreferrer" /> : null}
                <Text type="supporting" color="secondary">等待登录完成…</Text>
              </VStack>
            ) : null}
            {login.stage === 'done' ? <Text>{'登录成功，账号 ' + (login.account || '') + ' 已保存。'}</Text> : null}
            {login.stage === 'error' ? <Badge variant="error" label={login.error || '登录失败'} /> : null}
            <HStack gap={2}>
              <Button label={login.stage === 'done' ? '完成' : '取消'} variant="ghost" onClick={() => closeLogin()} />
            </HStack>
          </VStack>
        </Dialog>
      ) : null}
    </VStack>
  );
}
