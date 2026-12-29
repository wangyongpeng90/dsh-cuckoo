import 'preview-theme';
import { useState, useRef, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom19/client';
import { Theme } from '@astryxdesign/core/theme';
import { cuckooTheme } from '../../../src/themes/cuckoo/cuckoo.js';
import { Icon } from '@astryxdesign/core/Icon';
import { VStack, HStack } from '@astryxdesign/core/Stack';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { Switch } from '@astryxdesign/core/Switch';
import { Badge } from '@astryxdesign/core/Badge';
import { TabList, Tab } from '@astryxdesign/core/TabList';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { List, ListItem } from '@astryxdesign/core/List';
import {
  EyeIcon,
  EyeSlashIcon,
  XMarkIcon,
  UserGroupIcon,
  CubeIcon,
  AdjustmentsHorizontalIcon,
} from '@heroicons/react/24/outline';
import { CuckooBirdIcon } from '../../../src/client/icons';
import { Accounts } from './Accounts';
import { Models } from './Models';
import { account, rows, models, provider, type Account } from './sample';

function App() {
  const [open, setOpen] = useState(true);
  const [tab, change] = useState('accounts');
  const [accounts, setAccounts] = useState(rows);
  const [catalog, update] = useState(models);
  const [options, setOptions] = useState(provider.options);
  const [auto, setAuto] = useState(true);
  const [route, setRoute] = useState('drain');
  const [compact, collapse] = useState(() => {
    // file: 下部分浏览器禁用存储，只记折叠偏好，任何模拟账号和操作均不落盘。
    try {
      return localStorage.getItem('cuckoo.preview.hideUsage') !== 'false';
    } catch {
      return true;
    }
  });
  // 大列表切换用量视图会改变所有行高。保留当前可见账号，避免用户回到列表前段。
  const anchor = useRef<{ node: Element; offset: number } | null>(null);
  function toggleUsage() {
    const pane = document.getElementById('accounts')!;
    const top = pane.getBoundingClientRect().top;
    const node = Array.from(pane.querySelectorAll('.accountRow')).find(
      (n) => n.getBoundingClientRect().bottom > top,
    );
    if (node) anchor.current = { node, offset: Math.max(0, node.getBoundingClientRect().top - top) };
    collapse(!compact);
    try {
      localStorage.setItem('cuckoo.preview.hideUsage', String(!compact));
    } catch {}
  }
  useLayoutEffect(() => {
    const mark = anchor.current;
    if (!mark) return;
    const pane = document.getElementById('accounts')!;
    pane.scrollTop += mark.node.getBoundingClientRect().top - pane.getBoundingClientRect().top - mark.offset;
    anchor.current = null;
  }, [compact]);
  const [remove, ask] = useState<Account | null>(null);
  const [adding, add] = useState(false);
  const [method, pick] = useState('');
  const visible = catalog.filter((m) => options.every((o) => !o.value || !o.filter || o.filter(m)));
  const count = visible.filter((m) => m.selected).length;
  const close = () => {
    ask(null);
    add(false);
    pick('');
  };
  function finish() {
    const serial = 1 + accounts.reduce((v, a) => Math.max(v, Number(a.key.match(/^demo-(\d+)$/)?.[1]) || 0), 0);
    const next = account('demo-' + serial, 12);
    setAccounts([{ ...next, sign: 'ready', streak: 0 }, ...accounts]);
    close();
    document.getElementById('accounts')?.scrollTo(0, 0);
  }
  return (
    <VStack className={open ? 'screen active' : 'screen'} hAlign="center" vAlign={open ? 'start' : 'center'}>
      {open ? (
        <VStack className={tab === 'advanced' ? 'sheet settingsSheet' : 'sheet'} gap={0}>
          <HStack className="titleBar" gap={3} vAlign="center" hAlign="between">
            <HStack gap={3} vAlign="center" className="brand">
              <HStack className="brandMark" hAlign="center" vAlign="center">
                <Icon icon={CuckooBirdIcon} size="lg" />
              </HStack>
              <VStack gap={0.5}>
                <Heading level={1} type="display-2">
                  {provider.name}
                </Heading>
                <Text maxLines={1} type="supporting" color="secondary">
                  {provider.id} · {provider.spec}
                </Text>
              </VStack>
            </HStack>
            <HStack gap={4} vAlign="center">
              <HStack gap={1.5} className="login" vAlign="center">
                <StatusDot
                  variant={accounts.length ? 'success' : 'neutral'}
                  label={accounts.length ? '已登录' : '未登录'}
                />
                <Text type="supporting" color="secondary">
                  {accounts.length ? '已登录' : '未登录'}
                </Text>
              </HStack>
              <Button
                variant="ghost"
                size="sm"
                isIconOnly
                label="关闭"
                icon={<Icon icon={XMarkIcon} size="md" />}
                onClick={() => setOpen(false)}
              />
            </HStack>
          </HStack>
          <HStack className="tabs" hAlign="between" vAlign="center" wrap="wrap" gap={1}>
            <TabList
              role="tablist"
              value={tab}
              onChange={change}
              overflow="visible"
              size="md"
              aria-label="服务商详情"
            >
              <Tab
                value="accounts"
                panelId="accounts"
                label="账号"
                icon={<Icon icon={UserGroupIcon} size="sm" />}
                endContent={<Badge label={accounts.length} />}
              />
              <Tab
                value="models"
                panelId="models"
                label="模型"
                icon={<Icon icon={CubeIcon} size="sm" />}
                endContent={<Badge label={count + ' / ' + visible.length} />}
              />
              {!!options.length && (
                <Tab
                  value="advanced"
                  panelId="advanced"
                  label="高级设置"
                  icon={<Icon icon={AdjustmentsHorizontalIcon} size="sm" />}
                />
              )}
            </TabList>
            {tab === 'accounts' && provider.usage && (
              <Button
                size="sm"
                variant="ghost"
                label={compact ? '显示用量' : '隐藏用量'}
                icon={<Icon icon={compact ? EyeIcon : EyeSlashIcon} size="sm" />}
                onClick={toggleUsage}
              />
            )}
          </HStack>
          {/* 切换页签只切换可见性。保留每个列表的滚动位置、搜索和在途测试结果。 */}
          <VStack
            role="tabpanel"
            id="accounts"
            aria-label="账号"
            className={'pane' + (tab === 'accounts' ? '' : ' off')}
          >
            <Accounts
              {...{ accounts, setAccounts, compact, route, setRoute, auto, setAuto }}
              add={() => add(true)}
              remove={ask}
            />
          </VStack>
          <VStack
            role="tabpanel"
            id="models"
            aria-label="模型"
            className={'pane' + (tab === 'models' ? '' : ' off')}
          >
            <Models catalog={visible} update={update} />
          </VStack>
          <VStack
            role="tabpanel"
            id="advanced"
            aria-label="高级设置"
            className={'pane' + (tab === 'advanced' ? '' : ' off')}
          >
            <VStack gap={3} paddingBlock={4}>
              <Heading level={2} type="display-3">
                插件选项
              </Heading>
              <List hasDividers edge="flush">
                {options.map((o) => (
                  <ListItem
                    key={o.key}
                    label={
                      <Switch
                        label={o.label}
                        description={o.description}
                        value={o.value}
                        labelPosition="start"
                        labelSpacing="spread"
                        width="100%"
                        onChange={(value) =>
                          setOptions((prev) => prev.map((p) => (p.key === o.key ? { ...p, value } : p)))
                        }
                      />
                    }
                  />
                ))}
              </List>
            </VStack>
          </VStack>
        </VStack>
      ) : (
        <VStack gap={3} hAlign="center">
          <Text weight="semibold">{provider.name}</Text>
          <Button
            label="详情"
            variant="primary"
            onClick={() => {
              change('accounts');
              setOpen(true);
            }}
          />
        </VStack>
      )}
      {(remove || adding) && (
        <Dialog isOpen width={430} purpose="form" onOpenChange={(v) => !v && close()}>
          <DialogHeader title={remove ? '移除账号 ' + remove.key + '？' : '添加账号'} onOpenChange={close} />
          <VStack gap={4}>
            <Text color="secondary">
              {remove
                ? '移除后将释放关联的模型路由。本次仅移除示例账号，刷新页面即可恢复。'
                : method
                  ? '已选择' + method + '。本次只添加一个示例账号，无需输入凭据。'
                  : '选择登录方式。离线预览不会打开真实授权页面。'}
            </Text>
            {adding &&
              !method &&
              provider.methods.map((label) => <Button key={label} label={label} onClick={() => pick(label)} />)}
            <HStack hAlign="end" gap={2}>
              <Button label="取消" variant="ghost" onClick={close} />
              {remove && (
                <Button
                  label="确认移除"
                  variant="destructive"
                  onClick={() => {
                    setAccounts(accounts.filter((a) => a.key !== remove.key));
                    close();
                  }}
                />
              )}
              {method && <Button label="模拟授权完成" variant="primary" onClick={finish} />}
            </HStack>
          </VStack>
        </Dialog>
      )}
    </VStack>
  );
}
createRoot(document.getElementById('preview')!).render(
  <Theme theme={cuckooTheme}>
    <App />
  </Theme>,
);
