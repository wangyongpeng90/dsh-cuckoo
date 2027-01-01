import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Section } from '@astryxdesign/core/Section';
import { Button } from '@astryxdesign/core/Button';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Text } from '@astryxdesign/core/Text';
import { VStack, HStack } from '@astryxdesign/core/Stack';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { TabList, Tab } from '@astryxdesign/core/TabList';
import { List, ListItem } from '@astryxdesign/core/List';
import { Banner } from '@astryxdesign/core/Banner';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Selector } from '@astryxdesign/core/Selector';
import { Grid } from '@astryxdesign/core/Grid';
import { Switch } from '@astryxdesign/core/Switch';
import { DetailUsageRing, DetailQuota, DetailResetSchedule } from './MagpieDetailUsage';
import { detailAccountOrder, explicitlyBanned } from './magpieDetailOrder';
import { parseQuotaLimit, quotaLimitOr } from '../../lib/magpie/quota-limit.js';
import { Spinner } from '@astryxdesign/core/Spinner';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { TextArea } from '@astryxdesign/core/TextArea';
import { FileInput } from '@astryxdesign/core/FileInput';
import { Card } from '@astryxdesign/core/Card';
import { Avatar } from '@astryxdesign/core/Avatar';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import { Badge } from '@astryxdesign/core/Badge';
import { Link } from '@astryxdesign/core/Link';
import {
  ArrowDownTrayIcon,
  ArrowPathIcon,
  ArrowRightIcon,
  AdjustmentsHorizontalIcon,
  ArrowUpTrayIcon,
  BeakerIcon,
  CheckCircleIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CubeIcon,
  EyeIcon,
  EyeSlashIcon,
  DocumentArrowDownIcon,
  DocumentArrowUpIcon,
  Cog6ToothIcon,
  ClipboardIcon,
  MagnifyingGlassIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  PuzzlePieceIcon,
  ShoppingBagIcon,
  TrashIcon,
  UserGroupIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { PageHeader, ProviderMark, SectionHead } from './ui';
import { AskAiButton } from './AskAi';
import type { UiNavRequest } from './magpieUiNav';
import MagpieConnect, { type AccessTarget } from './MagpieConnect';
import { accessModels, loginMethods, matchInstallation } from './magpieAccess';
import type { ServiceChoice } from './magpieServices';
import { getPluginUpdateState, reportPluginUpdateState, subscribePluginUpdateState } from './pluginUpdateSignal';
import { accountUsageMeta, planLabel } from './magpieUsage';
import {
  DETAIL_TABS,
  accountActiveView,
  accountStateOf,
  detailTabSummary,
  filterModels,
  formatLastRefresh,
  formatLastRefreshFull,
  usageResetSchedule,
  optionView,
  readHideUsage,
  selectOnlyUsable,
  tipWindowRows,
  usageRingSummary,
  writeHideUsage,
  type DetailTab,
} from './magpieDetail';
import {
  actionConfirm, actionLabel, actionMessage, activeModelFilters, isTopOption,
  optionConfirm, optionDescription, optionLabel, optionValueOf, pickLang,
} from './magpieHooks';
import {
  probeAllProgressText, probeAllSummaryText, restingAccountKeys, runProbeAll,
  type ProbeAllProgress,
} from './magpieProbeAll';
import {
  DETAIL_MODELS_TAB, detailModelCatalog, detailModelMissing, detailModelWarnCopy, detailSelectedModels,
} from './magpieDetailGuard';

/** 账号详情弹窗打开时刷新 status（使用中计数）的间隔；只在弹窗打开且加载器就绪时启用。 */
const DETAIL_ACTIVE_POLL_MS = 2000;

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

function readPluginInfo(name: string, signal?: AbortSignal) {
  return api('/cuckoo/magpie/detail?name=' + encodeURIComponent(name), { signal });
}

function message(error: unknown) {
  return error && (error as Error).message ? (error as Error).message : String(error);
}

/**
 * magpie 订阅插件的登录方式/提示文案多为插件自带的英文（部分插件在 auth.methods[].labels 里给中文，优先用）；
 * 这里按常见句式做一层中文展示：认识的句式翻译，不认识的保留原文，避免乱翻。
 */
function zhText(text: any): string {
  const s = String(text || '').trim();
  if (!s) return '';
  // 已经是中文（含中文标点/汉字）就不动
  if (/[\u4e00-\u9fff]/.test(s)) return s;
  const rules: Array<[RegExp, string]> = [
    [/^Sign in to (.+?) in the browser; this finishes by itself\.$/i, '在浏览器里登录 $1，完成后这里会自动继续'],
    [/^Sign in to (.+?) in the browser and allow the sign-in\. It finishes here by itself\.$/i, '在浏览器里登录 $1 并允许登录，完成后这里会自动继续'],
    [/^Sign in to (.+?) in the browser and authorize this device$/i, '在浏览器里登录 $1 并授权此设备'],
    [/^Uses the account (.+?) desktop is signed in to\.$/i, '使用 $1 桌面版已登录的账号'],
    [/^Create a PAT at (.+?) if you don't have one$/i, '还没有 PAT？到 $1 创建一个'],
    [/^Your (.+?) Personal Access Token \(from (.+?)\)$/i, '你的 $1 个人访问令牌（Personal Access Token，来自 $2）'],
    [/^Your enterprise's VPC instance: its name, or its address \(<instance>\.(.+?)\)$/i, '你所在企业的 VPC 实例：填名称或地址（<实例名>.$1）'],
    [/^Sign in to (.+?) in the browser$/i, '在浏览器里登录 $1'],
  ];
  for (const [re, to] of rules) if (re.test(s)) return s.replace(re, to);
  return s;
}

function methodLabel(method: any) {
  // 插件 auth.methods[].labels（magpie 约定）里若给了中文标签，中文界面优先用它；否则走下方英文句式翻译。
  const zh = method && method.labels && (method.labels.zh || method.labels['zh-CN']);
  if (typeof zh === 'string' && zh.trim()) return zh.trim();
  const raw = method.label || (method.type === 'api' ? 'API Key' : 'OAuth 登录');
  const s = String(raw).trim();
  // 插件自带的英文登录方式标签 → 中文
  const rules: Array<[RegExp, string]> = [
    [/^(.+?) account \(browser\)$/i, '$1 · 浏览器登录'],
    [/^(.+?) desktop's sign-in$/i, '$1 · 桌面版登录'],
    [/^(.+?) API key$/i, '$1 · API Key'],
    [/^Sign in with (.+?) PAT$/i, '使用 $1 个人访问令牌（PAT）登录'],
    [/^Sign in with (.+?) Enterprise \(VPC\)$/i, '使用 $1 企业版（VPC）登录'],
    [/^Sign in with (.+?) Enterprise dedicated domain(?: \(.+\))?$/i, '使用 $1 企业版专属域登录'],
    [/^Sign in with (.+)$/i, '使用 $1 登录'],
  ];
  for (const [re, to] of rules) if (re.test(s)) return s.replace(re, to);
  return raw;
}

function methodKind(method: any) {
  if (method.keyless) return '免密钥';
  return method.type === 'api' ? 'API Key' : 'OAuth 登录';
}

function sourceLabel(source: string) {
  if (source === 'github') return 'GitHub 非官方';
  if (source === 'third') return '第三方';
  return 'magpie 社区';
}

/** provider 的展示名：后端给出的 displayName（= 插件 config 的 name，无 name 时回退 id）优先，旧数据回退插件 name / id。 */
function providerLabel(p: any) {
  return String((p && (p.displayName || p.name || p.id)) || '');
}

/** 插件 auth.importFrom / importFroms 的选文件提示：当前界面语言优先，回退默认文案。 */
function pickImportFrom(p: any): string {
  return pickLang(p && p.importFroms) || String((p && p.importFrom) || '');
}

/** 导出弹窗里所有可勾选账号的 key（按 provider 顺序）。 */
function allExportKeys(providers: any[]): string[] {
  return (providers || []).flatMap((p: any) => (p.accounts || []).map((a: any) => a.key));
}

/** 触发浏览器下载一个文本文件（Blob + a[download]）；失败返回 false，由调用方提供复制文本兜底。 */
function downloadTextFile(fileName: string, text: string): boolean {
  try {
    const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = fileName; a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) { /* ignore */ } }, 1500);
    return true;
  } catch (_) { return false; }
}

/** 读取用户选择的本地文件文本：优先 File.text()，旧环境退回 FileReader。 */
function readFileText(file: File): Promise<string> {
  if (file && typeof (file as any).text === 'function') return (file as any).text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.readAsText(file);
  });
}

function formatCount(n: any) {
  const v = Number(n) || 0;
  if (v >= 1000) return (v / 1000).toFixed(v >= 10000 ? 0 : 1) + 'k';
  return String(v);
}

// 模型的厂商分组：同 magpie modelorder.js 的 MAKERS / byFamily（按模型 id 前缀认，未知归「其他」）
const MODEL_MAKERS: Array<{ key: string; label: string; prefixes: string[] }> = [
  { key: 'anthropic', label: 'Anthropic', prefixes: ['claude'] },
  { key: 'openai', label: 'OpenAI', prefixes: ['gpt', 'o1', 'o3', 'o4', 'codex'] },
  { key: 'google', label: 'Google', prefixes: ['gemini', 'gemma'] },
  { key: 'deepseek', label: 'DeepSeek', prefixes: ['deepseek'] },
  { key: 'xai', label: 'xAI', prefixes: ['grok'] },
  { key: 'qwen', label: 'Qwen', prefixes: ['qwen', 'qwq'] },
  { key: 'moonshot', label: 'Moonshot AI', prefixes: ['kimi', 'moonshot'] },
  { key: 'zhipu', label: 'Zhipu', prefixes: ['glm'] },
  { key: 'minimax', label: 'MiniMax', prefixes: ['minimax'] },
  { key: 'mistral', label: 'Mistral', prefixes: ['mistral', 'codestral', 'devstral', 'magistral'] },
  { key: 'xiaomi', label: 'Xiaomi', prefixes: ['mimo', 'xiaomi'] },
  { key: 'stepfun', label: 'StepFun', prefixes: ['step'] },
];

function modelMaker(id: string) {
  let s = String(id || '').toLowerCase();
  const slash = s.indexOf('/');
  if (slash >= 0) s = s.slice(slash + 1);
  for (const maker of MODEL_MAKERS) for (const prefix of maker.prefixes) if (s.startsWith(prefix)) return maker.key;
  return '';
}

function groupModelsByMaker(models: any[]) {
  const map = new Map<string, any[]>();
  for (const m of models) {
    const k = modelMaker(m.id || m.name || '');
    if (!map.has(k)) map.set(k, []);
    map.get(k)!.push(m);
  }
  const out: Array<{ key: string; label: string; models: any[] }> = [];
  for (const maker of MODEL_MAKERS) {
    const list = map.get(maker.key);
    if (list && list.length) out.push({ key: maker.key, label: maker.label, models: list });
  }
  const other = map.get('');
  if (other && other.length) out.push({ key: 'other', label: '其他', models: other });
  return out;
}

/** 模型 chip 上的小徽标：免费 / 1M / 0.11×（同 magpie 的 listsFree / contextTag / rateTag）。 */
function modelBadges(m: any) {
  const out: string[] = [];
  const free = m.free === true || /(^|[^a-z])free($|[^a-z])/i.test(String(m.id || '')) || /(^|[^a-z])free($|[^a-z])/i.test(String(m.name || ''));
  const ctx = Number(m.contextWindow) || 0;
  if (ctx >= 1e6 && !/\b\d+M\b/.test(String(m.name || ''))) {
    const mm = ctx / 1e6;
    out.push((Number.isInteger(mm) ? mm : mm.toFixed(1)) + 'M');
  }
  const rate = Number(m.rate) || 0;
  const was = Number(m.rateWas) || 0;
  const times = (n: number) => (n < 0.01 ? '<0.01' : String(+(+n).toFixed(2))) + '×';
  if (rate > 0) out.push(was > rate ? times(rate) + '（原 ' + times(was) + '）' : times(rate));
  else if (was > rate) out.push('原 ' + times(was));
  return { free, badges: out };
}

/** 休息里存的 error 往往是「上游 HTTP 429：{json}」，直接显示太吓人；提炼成一句中文，原始信息放悬停 title。 */
function restReason(error: any) {
  const raw = String(error || '');
  if (!raw) return '';
  if (/HTTP 402/.test(raw)) return '额度不足（HTTP 402），休息 30 分钟后会自动再试这个账号。';
  if (/usage exceeds frequency limit|frequency limit|rate[ _-]?limit|too many requests/i.test(raw)) return '上游限流（HTTP 429）：使用频率超限，休息 30 分钟后会自动再试这个账号。';
  if (/HTTP 429/.test(raw)) return '上游限流（HTTP 429），休息 30 分钟后会自动再试这个账号。';
  return raw.length > 120 ? raw.slice(0, 120) + '…' : raw;
}

function restText(until: number) {
  const ms = Number(until) - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return '即将恢复';
  const d = new Date(until);
  const now = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const day = d.toDateString() === now.toDateString() ? '' : (d.getMonth() + 1) + '-' + d.getDate() + ' ';
  const mins = Math.round(ms / 60000);
  const left = mins < 60 ? (mins + ' 分钟') : (Math.round(mins / 60) + ' 小时');
  return day + hh + ':' + mm + ' 恢复 · 还有 ' + left;
}

function checkinSummary(result: any, today: string): { text: string; tone: 'success' | 'warning' | 'error' | 'neutral'; detail?: string } {
  if (!result) return { text: '今天还没有签到记录', tone: 'neutral' };
  if (result.day !== today) return { text: '今天还没有签到记录（上次 ' + result.day + '）', tone: 'neutral' };
  const raw = String(result.message || '');
  // 插件给的失败原因常常是一大段英文：行内只留短句，完整原因放到悬停提示里，别把账号行撑成一大坨
  const readable = raw && (/[\u4e00-\u9fff]/.test(raw) || raw.length <= 30);
  const msg = readable ? '：' + raw : '';
  const detail = raw && !readable ? raw : undefined;
  const streak = result.streak ? ' · 连续 ' + result.streak + ' 天' : '';
  switch (result.outcome) {
    case 'claimed': return { text: '今日已签到' + (result.credit ? ' +' + result.credit : '') + streak, tone: 'success' };
    case 'done': return { text: '今日已签到' + (result.credit ? ' · +' + result.credit : '') + streak, tone: 'success' };
    case 'ineligible': return { text: '不符合签到条件' + msg, tone: 'neutral', detail };
    case 'inactive': return { text: '现在没有签到活动' + msg, tone: 'neutral', detail };
    case 'captcha': return { text: '需要验证码，请到官方 App 签到' + msg, tone: 'warning', detail };
    case 'action_required': return { text: '需要你处理' + msg, tone: 'warning', detail };
    default: return { text: '签到失败' + msg, tone: 'error', detail };
  }
}

function repoUrl(value: string) {
  let v = String(value || '').trim();
  if (!v) return '';
  if (v.startsWith('git+')) v = v.slice(4);
  if (v.startsWith('github:')) v = 'https://github.com/' + v.slice(7);
  if (v.startsWith('git@github.com:')) v = 'https://github.com/' + v.slice(15);
  if (v.endsWith('.git')) v = v.slice(0, -4);
  return v;
}

type LoginState = {
  run: number;
  first: boolean;
  spec: string;
  provider: string;
  providerName: string;
  method: number;
  type: string;
  label: string;
  inputs: Record<string, string>;
  prompt: any;
  stage: 'prompt' | 'key' | 'authorizing' | 'url' | 'waiting' | 'refreshing' | 'error';
  value: string;
  keyValue: string;
  session: string;
  url: string;
  instructions: string;
  flow: string;
  error: string;
  account: string;
  secretPrompt: boolean;
  retry: 'prompt' | 'key' | 'authorize' | '';
};

export type MagpieSub = 'auto' | 'connect' | 'installed' | 'market';

// 见 261229-c72akp。一次快照只设一个定时器。跨过最近的重置点时移除已过期的项，
// 不为每个账号轮询，也不在本地改写余额或发起新的用量请求。
function useAccountWindows(data: any) {
  const snapshotAt = useMemo(() => Date.parse(data?.at) || Date.now(), [data]);
  const [tick, setTick] = useState(0);
  const { byKey, earliest } = useMemo(() => {
    const now = Date.now();
    const byKey = new Map<string, { rows: ReturnType<typeof tipWindowRows>; schedule: ReturnType<typeof usageResetSchedule> }>();
    let earliest = Infinity;
    for (const account of data?.accounts || []) {
      const rows = tipWindowRows(account.usage, now, snapshotAt);
      const schedule = usageResetSchedule(rows, now);
      if (schedule) earliest = Math.min(earliest, schedule.at);
      byKey.set(account.account, { rows, schedule });
    }
    return { byKey, earliest };
  }, [data, snapshotAt, tick]);
  useEffect(() => {
    if (!Number.isFinite(earliest)) return;
    // 每分钟刷新倒计时。距离最近的重置不足一分钟时，直接在该时刻刷新。
    const delay = Math.min(earliest - Date.now(), 60_000);
    const timer = window.setTimeout(() => setTick((n) => n + 1), Math.max(1, delay));
    return () => window.clearTimeout(timer);
  }, [earliest, tick]);
  return { byKey, hasDates: Number.isFinite(earliest) };
}

export default function MagpieView({ sub, onNavigate, onInstalledCount, focus }: {
  sub: MagpieSub;
  onNavigate: (sub: MagpieSub) => void;
  onInstalledCount?: (count: number) => void;
  /** AI 工具 / /cuckoo 命令请求的导航：带 provider 时打开该服务商详情并切到指定页签。 */
  focus?: UiNavRequest | null;
}) {
  const [status, setStatus] = useState<any>(null);
  // 更新状态放共享 store（pluginUpdateSignal.ts）：侧栏入口与「已安装」红点、以及这里的三处更新 UI 读同一份快照。
  const [pluginUpdates, setPluginUpdates] = useState<any>(() => getPluginUpdateState());
  const [market, setMarket] = useState<any>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'installed'>('all');
  const [source, setSource] = useState<'all' | 'community' | 'third' | 'github'>('all');
  const [sort, setSort] = useState<'hot' | 'liked' | 'name'>('hot');
  const [marketLoading, setMarketLoading] = useState(false);
  const [limit, setLimit] = useState(30);
  const [spec, setSpec] = useState('');
  const [directOpen, setDirectOpen] = useState(false);
  const [directSpec, setDirectSpec] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [login, setLogin] = useState<LoginState | null>(null);
  const [chooser, setChooser] = useState<any | null>(null);
  const [onboarding, setOnboarding] = useState<{ plugin: string; providers: any[] } | null>(null);
  const [target, setTarget] = useState<AccessTarget | null>(null);
  const [migrationOpen, setMigrationOpen] = useState(false);
  const [onlyResting, setOnlyResting] = useState(false);
  const accessRun = useRef(0);
  const [detail, setDetail] = useState<{ name: string; loading: boolean; data?: any; error?: string } | null>(null);
  const detailRequest = useRef(0);
  const [providerDetail, setProviderDetail] = useState<{ id: string; loading: boolean; data?: any; error?: string } | null>(null);
  // AI 导航：已消费的 focus 请求 id、以及打开详情后要切换到的页签（由 providerDetail.id 变化 effect 消费）。
  const appliedFocusRef = useRef(0);
  const pendingFocusTabRef = useRef<DetailTab | null>(null);
  const accountWindows = useAccountWindows(providerDetail?.data);
  const [checkinBusy, setCheckinBusy] = useState('');
  const [checkinNote, setCheckinNote] = useState<{ account: string; text: string } | null>(null);
  const [autoBusy, setAutoBusy] = useState('');
  // 用量卡按钮（auth.action）：执行中的按钮（provider|account|id）、每个账号最近一次按钮结果（文案/链接/失败）。
  // 见 docs/requirements/261229-h00k5x-magpie-hooks-compat.md。
  const [actionBusy, setActionBusy] = useState('');
  const [actionNote, setActionNote] = useState<Record<string, { text: string; tone: 'success' | 'error'; url?: string }>>({});
  // 休息账号的手动探测（「测试是否解除限制」）：进行中的账号 key、每个账号最近一次探测结果。
  // 只在用户点击时发请求，不自动轮询。见 docs/requirements/261229-22g7lg-magpie-rest-probe-bigger-detail.md。
  const [probeBusy, setProbeBusy] = useState('');
  const [probeNote, setProbeNote] = useState<Record<string, { text: string; tone: 'success' | 'error' }>>({});
  // 一键测试所有休息中账号（见 docs/requirements/261229-gn84a7-magpie-rest-probe-all.md）：
  // probeAll 是当前批次的进度（null 表示没有批次在跑），probeAllSummary 是最近一次完成/取消后的汇总。
  // 取消用递增的 run id：关闭详情弹窗、切换 provider、重开详情或点「刷新用量」都会让旧批次失效；
  // 未开始的账号不再探测，已发出的请求晚到后也不再写提示/进度（doProbeRest 用 token 判断是否仍是当前探测）。
  const [probeAll, setProbeAll] = useState<ProbeAllProgress | null>(null);
  const [probeAllSummary, setProbeAllSummary] = useState('');
  const probeAllRunRef = useRef(0);
  const probeAllActiveRef = useRef(false);
  const probeRunRef = useRef(0);
  const cancelProbeAll = useCallback(() => {
    probeAllRunRef.current += 1;
    probeAllActiveRef.current = false;
    probeRunRef.current += 1; // 让在途的单次/批量探测结果失效，不再写状态
    setProbeAll(null);
    setProbeBusy('');
  }, []);
  // 额度优先（quota）的「额度使用上限」输入：草稿值、错误/提示、保存中标记。
  // 只在用户提交时写 prefs；输入非法（非 1–100 整数）不提交并提示。
  // 见 docs/requirements/261229-o6npsf-magpie-quota-usage-limit.md。
  const [quotaLimitDraft, setQuotaLimitDraft] = useState('');
  // 记住草稿属于哪个 provider：换 provider 后旧草稿不能串到新 provider 的输入框。
  const [quotaLimitDraftFor, setQuotaLimitDraftFor] = useState('');
  // 用户是否改过输入框：没改过时显示/提交都用当前生效值（避免聚焦后失焦把空草稿当非法输入）。
  const [quotaLimitDirty, setQuotaLimitDirty] = useState(false);
  const [quotaLimitNote, setQuotaLimitNote] = useState<{ provider: string; tone: 'error' | 'success'; text: string } | null>(null);
  const [quotaLimitBusy, setQuotaLimitBusy] = useState('');
  // 输入框自身的错误态（给 TextInput status 用，只标红不显示消息）；消息统一由下方一行 Text 显示，
  // 避免 Astryx detached FieldStatus 的离场动画让旧提示在 DOM 中残留。
  const [quotaLimitInvalid, setQuotaLimitInvalid] = useState(false);
  // blur 与「保存」点击可能先后触发：用 ref 同步拦截重复提交（state 更新是异步的）。
  const quotaLimitSavingRef = useRef('');
  // 选项的确认弹窗（auth.options[].confirm / confirms）：{ provider, key, label, question }。
  const [optionConfirmAsk, setOptionConfirmAsk] = useState<{ provider: string; key: string; label: string; question: string } | null>(null);
  // 插件 auth.import（从文件导入账号）弹窗：{ provider, label, importFrom, text, busy, error, results }。
  const [pluginImport, setPluginImport] = useState<any | null>(null);
  const [modelQuery, setModelQuery] = useState('');
  const [optionBusy, setOptionBusy] = useState('');
  const [testsByProvider, setTestsByProvider] = useState<Map<string, Record<string, any>>>(() => new Map());
  const [modelEdit, setModelEdit] = useState<any | null>(null);
  const [modelSettingBusy, setModelSettingBusy] = useState(false);
  const [confirm, setConfirm] = useState<any | null>(null);
  // 详情弹窗关闭前的「未选择模型」提醒弹窗是否打开（弹窗叠在详情之上，详情保持打开）。
  // 渲染时按当前 providerDetail 从 status.providers 取最新数据并走纯逻辑 detailModelWarnCopy。
  // 见 docs/requirements/261231-m3zt8l-magpie-detail-model-warn-popup.md。
  const [detailModelWarn, setDetailModelWarn] = useState(false);
  const [accountTransfer, setAccountTransfer] = useState<any | null>(null);
  const [transferFile, setTransferFile] = useState<File | null>(null);
  const [transferNote, setTransferNote] = useState('');
  const [copied, setCopied] = useState(false);
  const pollRef = useRef<any>(null);
  const loginRun = useRef(0);
  const statusRequest = useRef(0);
  // 服务商详情弹窗：当前页签、用量折叠偏好（默认折叠，localStorage 不可用时回退）、
  // 各页签的滚动位置与「切换折叠时保持首个可见账号」的锚点。
  // 见 docs/requirements/261229-d3t4il-magpie-detail-integrate.md。
  const [detailTab, setDetailTab] = useState<DetailTab>('accounts');
  const [hideUsage, setHideUsage] = useState<boolean>(() => readHideUsage());
  // 见 261229-41op4k。只存与批量偏好相反的账号 key，重排和刷新不会把展开状态移给别的账号。
  const [usageExceptions, setUsageExceptions] = useState<Set<string>>(() => new Set());
  const revealAccountRef = useRef<Element | null>(null);
  const detailPaneRefs = useRef<Record<string, HTMLElement | null>>({ accounts: null, models: null, advanced: null });
  const detailScrollRef = useRef<Record<string, number>>({});
  const usageAnchorRef = useRef<{ node: Element; offset: number } | null>(null);

  // 关闭或切换服务商时回到账号页并清空滚动记忆；同一 provider 刷新用量不重置当前页签。
  useEffect(() => {
    // AI 导航可能要求打开详情后直接落在「模型」或「高级设置」页签；只消费一次。
    const focusTab = pendingFocusTabRef.current;
    pendingFocusTabRef.current = null;
    setDetailTab(focusTab || 'accounts');
    // 详情关闭或切换 provider 时收起未选模型提醒弹窗，避免残留到下一个 provider。
    setDetailModelWarn(false);
    detailScrollRef.current = {};
    setUsageExceptions((prev) => prev.size ? new Set<string>() : prev);
    revealAccountRef.current = null;
    usageAnchorRef.current = null;
    // 关闭弹窗或切换 provider：中止尚未跑完的一键测试批次，并清掉上一批的进度/汇总。
    cancelProbeAll();
    setProbeAllSummary('');
  }, [providerDetail?.id, cancelProbeAll]);

  // 组件卸载时只让旧批次/在途探测失效，不写状态。
  useEffect(() => () => {
    probeAllRunRef.current += 1;
    probeAllActiveRef.current = false;
    probeRunRef.current += 1;
  }, []);

  const switchDetailTab = useCallback((next: DetailTab, from: DetailTab) => {
    const pane = detailPaneRefs.current[from];
    if (pane) detailScrollRef.current[from] = pane.scrollTop;
    setDetailTab(next);
  }, []);

  /**
   * 关闭服务商详情弹窗的统一入口（底部「关闭」、DialogHeader 的 X、Escape）。
   * 当前 provider 一个模型都没选时不立即关闭详情，而是弹出提醒弹窗（「去选择模型」/「暂不设置」）；
   * 已选模型则直接关闭。provider 被移除（渲染返回 null）时 detailModelMissing 为 false，照常关闭。
   * 切换 provider、以及「添加账号」不触发该提醒；其它弹窗（模型设置、确认、登录、导出/导入等）不走这里。
   * 见 docs/requirements/261231-m3zt8l-magpie-detail-model-warn-popup.md。
   */
  const requestCloseProviderDetail = () => {
    if (!providerDetail) return;
    const current = ((status && status.providers) || []).find((p: any) => p && p.id === providerDetail.id);
    if (detailModelMissing(current)) { setDetailModelWarn(true); return; }
    setDetailModelWarn(false);
    setProviderDetail(null);
  };

  /** 提醒弹窗的「去选择模型」：关闭提醒弹窗、详情保持打开，并切到「模型」页签从顶部展示（不重新请求详情）。 */
  const goToDetailModelsTab = () => {
    const from = detailTab;
    const pane = detailPaneRefs.current[from];
    if (pane) detailScrollRef.current[from] = pane.scrollTop;
    // 从提醒进入模型页时总是从顶部开始展示，不恢复上次滚到一半的位置。
    detailScrollRef.current.models = 0;
    setDetailModelWarn(false);
    setDetailTab(DETAIL_MODELS_TAB);
    const modelsPane = detailPaneRefs.current.models;
    if (modelsPane) modelsPane.scrollTop = 0;
  };

  /** 提醒弹窗的「暂不设置」：关闭提醒弹窗并真正关闭详情；不显示页面顶部 Banner，不留其它提醒。 */
  const closeProviderDetailWithoutModels = () => {
    setDetailModelWarn(false);
    setProviderDetail(null);
  };

  // 见 261231-m3zt8l：提醒弹窗只针对仍在 status 里且仍未选模型的当前 provider；provider 被移除或已选到模型后自动收起。
  useEffect(() => {
    if (!detailModelWarn) return;
    const prov = providerDetail ? ((status && status.providers) || []).find((p: any) => p && p.id === providerDetail.id) : null;
    if (!prov || !detailModelWarnCopy(prov)) setDetailModelWarn(false);
  }, [detailModelWarn, providerDetail, status]);

  // 切页签时恢复该页签上次的滚动位置（首次进入为顶部）；只切可见性，不卸载内容，保留筛选/测试等状态。
  useLayoutEffect(() => {
    const pane = detailPaneRefs.current[detailTab];
    if (pane) pane.scrollTop = detailScrollRef.current[detailTab] || 0;
  }, [detailTab]);

  const toggleAccountUsage = (key: string, expanded: boolean, trigger: Element) => {
    if (!expanded) revealAccountRef.current = trigger.closest('.cuckoo-detail-account-item');
    setUsageExceptions((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleHideUsage = useCallback((next: boolean) => {
    const pane: HTMLElement | null = detailPaneRefs.current.accounts;
    if (pane) {
      const top = pane.getBoundingClientRect().top;
      const node = Array.from(pane.querySelectorAll('.cuckoo-detail-account-item')).find((n) => n.getBoundingClientRect().bottom > top);
      if (node) usageAnchorRef.current = { node, offset: node.getBoundingClientRect().top - top };
    }
    setUsageExceptions(new Set());
    setHideUsage(next);
    writeHideUsage(next);
  }, []);

  // 折叠/展开会改变所有账号行的高度：用布局阶段把切换前首个可见账号拉回原来的位置，避免列表跳回前段。
  useLayoutEffect(() => {
    const pane = detailPaneRefs.current.accounts;
    const reveal = revealAccountRef.current;
    revealAccountRef.current = null;
    if (pane && reveal?.isConnected) {
      // 单行展开只在下方放不下时滚动，超高用量面板也要让账号名留在视口内。
      const viewport = pane.getBoundingClientRect();
      const row = reveal.getBoundingClientRect();
      pane.scrollTop += Math.max(0, Math.ceil(Math.min(row.bottom - viewport.bottom, row.top - viewport.top)));
    }
    const mark = usageAnchorRef.current;
    if (!mark) return;
    if (pane && mark.node.isConnected) {
      // 见 261229-co9vms。保留已滚过的行内距离。若收起后该行会整个越界，回到行首。
      // CSS 布局有小数像素而 scrollTop 可能取整，向上取整避免前一行残留在视口顶部。
      const rect = mark.node.getBoundingClientRect();
      const offset = mark.offset <= -rect.height ? 0 : mark.offset;
      pane.scrollTop = Math.ceil(pane.scrollTop + rect.top - pane.getBoundingClientRect().top - offset);
    }
    usageAnchorRef.current = null;
  }, [hideUsage, usageExceptions]);

  const stopPolling = useCallback(() => {
    if (pollRef.current) { clearTimeout(pollRef.current); pollRef.current = null; }
  }, []);

  const refreshStatus = useCallback(async () => {
    const request = ++statusRequest.current;
    try {
      const next = await api('/cuckoo/magpie/status');
      // 见 261231-o3uhog。轮询的旧快照晚于登录或选模返回时不能把新账号/模型覆盖回去。
      if (request !== statusRequest.current) return next;
      setStatus(next);
      if (next && next.pluginUpdates) reportPluginUpdateState(next.pluginUpdates);
      return next;
    } catch (e) {
      if (request === statusRequest.current) setError(message(e));
      return null;
    }
  }, []);

  const loadMarket = useCallback(async (force?: boolean) => {
    setMarketLoading(true);
    try { setMarket(await api('/cuckoo/magpie/market' + (force ? '?force=1' : ''))); } catch (e) { setError(message(e)); }
    finally { setMarketLoading(false); }
  }, []);

  useEffect(() => {
    void refreshStatus();
    void loadMarket();
    return () => { loginRun.current++; stopPolling(); };
  }, [refreshStatus, loadMarket, stopPolling]);

  // 仅初次进入自动分流，安装记录尚未返回时不抢用户手动选择的入口。
  useEffect(() => {
    if (sub === 'auto' && Array.isArray(status?.installed)) {
      onNavigate(status.installed.length ? 'installed' : 'connect');
    }
  }, [sub, status, onNavigate]);

  useLayoutEffect(() => {
    if (sub !== 'connect') setTarget(null);
    // 用户中途离开，正在安装的插件仍会完成，但不在其他页面突然发起授权。
    return () => { accessRun.current++; };
  }, [sub]);

  const isReady = Boolean(status && status.ready);
  useEffect(() => {
    if (isReady) return undefined;
    const timer = setInterval(() => { void refreshStatus(); }, 2000);
    return () => clearInterval(timer);
  }, [isReady, refreshStatus]);

  // 账号详情弹窗打开期间轮询 status：让账号行的「使用中 · N」跟随实时在途请求数更新。
  // 仅在弹窗打开且加载器已就绪时启动（未就绪时上面的 2 秒轮询已在刷新 status，避免双份请求）；
  // 关闭弹窗/组件卸载时清理定时器。见 docs/requirements/261229-uo5425-magpie-account-active-count.md。
  const detailOpen = Boolean(providerDetail);
  useEffect(() => {
    if (!detailOpen || !isReady) return undefined;
    const timer = setInterval(() => { void refreshStatus(); }, DETAIL_ACTIVE_POLL_MS);
    return () => clearInterval(timer);
  }, [detailOpen, isReady, refreshStatus]);

  useEffect(() => {
    if (status) onInstalledCount?.(Array.isArray(status.installed) ? status.installed.length : 0);
  }, [status, onInstalledCount]);

  // 订阅共享 store：面板挂载时 store 可能已有后台轮询 / 其他实例写入的快照；之后的查询更新、单个更新、status 刷新都经 store 同步到两处红点。
  useEffect(() => subscribePluginUpdateState(setPluginUpdates), []);

  // 换了搜索词 / 筛选 / 排序，就从第一页重新开始
  useEffect(() => { setLimit(30); }, [query, filter, source, sort]);

  const run = async (key: string, action: () => Promise<void>) => {
    setBusy(key); setError(''); setNotice('');
    try { await action(); } catch (e) { setError(message(e)); } finally { setBusy(''); }
  };

  const selectModels = (provider: any) => {
    setNotice(''); setError('');
    setTarget({ id: provider.id, name: providerLabel(provider), spec: provider.spec });
    onNavigate('connect');
  };

  const connectProvider = (p: any) => {
    setOnboarding(null);
    if (p.accounts?.length) {
      if (sub === 'connect' || detailModelMissing(p)) selectModels(p);
      else void openProviderDetail(p.id);
      return;
    }
    const methods = loginMethods(p);
    if (methods.length === 1 && !p.importable) void startLogin(p, methods[0]);
    else if (!methods.length && p.importable) openPluginImport(p);
    else setChooser(p);
  };

  // 见 261231-o3uhog。市场元数据可能比已加载的插件旧，不能把失配的预选账号交给另一个服务登录。
  const beginOnboarding = (st: any, plugin: string, preferred = '') => {
    const providers = (st?.providers || []).filter((p: any) => plugin && p.spec === plugin);
    if (!providers.length) {
      onNavigate('installed');
      setError('已安装插件，暂未读到可接入的服务。请检查插件是否已启用，或刷新后继续。');
      return;
    }
    const provider = preferred ? providers.find((p: any) => p.id === preferred)
      : providers.length === 1 ? providers[0] : null;
    if (provider) connectProvider(provider);
    else setOnboarding({ plugin, providers });
  };

  const installSpec = async (value: string, expectedPackage = '', preferred = '') => {
    const current = ++accessRun.current;
    setBusy('install:' + value); setError(''); setNotice('');
    try {
      const before = new Set<string>((status?.installed || []).map((x: any) => x.name));
      const out = await post('/cuckoo/magpie/install', { spec: value });
      if (!out.ok) { setError(out.error || '安装失败'); return { ok: false }; }
      if (value === spec.trim()) setSpec('');
      // 登录只依赖本地状态。市场数据已在本页，避免慢速远端请求阻塞授权。
      const st = await refreshStatus();
      if (current === accessRun.current) {
        if (sub !== 'connect') {
          setNotice((out.installSource === 'dist' ? '已从社区 dist 分支安装 ' : '已安装 ') + value + (out.version ? ' v' + out.version : ''));
          onNavigate('installed');
        }
        beginOnboarding(st, matchInstallation(st, before, out.spec || value, expectedPackage), preferred);
      }
      return { ok: true };
    } catch (e) { setError(message(e)); return { ok: false }; }
    finally { setBusy(''); }
  };

  const connectService = ({ item, providerId }: ServiceChoice) => {
    setError(''); setNotice('');
    if (status?.installed?.some((p: any) => p.name === item.package)) {
      beginOnboarding(status, item.package, providerId);
    } else {
      void installSpec(item.installSpec || item.package, item.package, providerId);
    }
  };

  const syncModels = () => run('sync', async () => {
    const out = await post('/cuckoo/magpie/refresh');
    if (out?.ok === false) throw new Error(out.error || '同步模型失败');
    await refreshStatus();
  });

  const enableModel = (provider: any, id: string) => run('enable:' + id, async () => {
    const current = accessRun.current;
    // 选择接口整体替换列表。提交前更新快照，保留其他窗口已经启用的模型。
    const find = (st: any) => st?.providers?.find((p: any) => p.id === provider.id && p.spec === provider.spec);
    const fresh = find(await refreshStatus());
    if (current !== accessRun.current) return;
    if (!fresh?.accounts?.length || !accessModels(fresh).some(m => m.id === id)) {
      throw new Error('账号或模型目录已变动，请重新同步后选择。');
    }
    const ids = detailSelectedModels(fresh);
    if (!ids.includes(id)) {
      const out = await post('/cuckoo/magpie/models', { provider: provider.id, ids: [...ids, id] });
      if (!out?.ok) throw new Error(out?.error || '启用失败，请重试。');
      const saved = find(await refreshStatus());
      if (current !== accessRun.current) return;
      if (!detailSelectedModels(saved).includes(id)) throw new Error('暂时无法确认已启用，请重新同步后查看。');
    }
    setTarget(prev => prev?.id === provider.id ? { ...prev, enabledId: id } : prev);
  });

  const togglePlugin = (name: string, enabled: boolean) => run('toggle:' + name, async () => {
    const out = await post('/cuckoo/magpie/toggle', { name, enabled });
    if (!out.ok) { setError(out.error || '切换失败'); return; }
    await refreshStatus();
  });

  const doRemovePlugin = async (name: string) => {
    setConfirm(null);
    await run('remove:' + name, async () => {
      const out = await post('/cuckoo/magpie/remove', { name });
      if (!out.ok) { setError(out.error || '卸载失败'); return; }
      setNotice('已卸载 ' + name);
      await refreshStatus(); await loadMarket();
    });
  };

  const doRemoveAccount = async (provider: string, account: string) => {
    setConfirm(null);
    await run('account:' + account, async () => {
      const out = await post('/cuckoo/magpie/account/remove', { provider, account });
      if (out && out.ok === false) { setError(out.error || '移除失败'); return; }
      await refreshStatus();
    });
  };

  const refreshAll = () => run('refresh', async () => {
    const out = await post('/cuckoo/magpie/refresh');
    if (out && out.ok === false) setError(out.error || '刷新失败');
    await refreshStatus(); await loadMarket();
  });

  const refreshMarket = () => run('market', async () => {
    await loadMarket(true);
  });

  const checkPluginUpdates = () => run('plugin-updates:check', async () => {
    const out = await post('/cuckoo/magpie/plugin-updates/check');
    if (out && out.ok === false) { setError(out.error || '查询更新失败'); return; }
    reportPluginUpdateState({ ok: true, checkedAt: out.checkedAt || Date.now(), updates: out.updates || [], updatable: (out.updates || []).filter((u: any) => u.hasUpdate) });
    const failed = (out.updates || []).filter((u: any) => u.error).length;
    if (failed) setError(failed + ' 个插件检查失败，请稍后重试。');
  });

  const updateOnePlugin = (name: string, display: string) => run('update:' + name, async () => {
    const out = await post('/cuckoo/magpie/plugin-updates/update', { name });
    if (out && out.ok === false) { setError(out.error || ('更新 ' + display + ' 失败')); return; }
    setNotice(out.stillBehind ? ('已安装 ' + display + ' v' + out.to + '，但 npm 最新为 v' + out.latest + '，可再点一次更新') : ('已更新 ' + display + '：v' + out.from + ' → v' + out.to));
    await refreshStatus();
    try { const st = await api('/cuckoo/magpie/plugin-updates'); if (st) reportPluginUpdateState(st); } catch (_) { /* ignore */ }
  });

  /** 从独立 Magpie 客户端预览可导入的账号；不写任何文件，确认后才提交。 */
  const previewMagpieAccounts = () => run('accounts:preview', async () => {
    const out = await post('/cuckoo/magpie/accounts/import', { preview: true });
    if (out && out.ok === false) { setError(out.error || '无法读取 Magpie 账号'); return; }
    if (!out.imported) {
      const notes = [];
      if (out.existing) notes.push('已存在 ' + out.existing + ' 个');
      if (out.ignored) notes.push('非已安装插件 ' + out.ignored + ' 个');
      if (out.skipped) notes.push('格式不支持 ' + out.skipped + ' 个');
      setNotice('没有需要导入的新账号' + (notes.length ? '（' + notes.join('，') + '）' : ''));
      return;
    }
    setConfirm({ kind: 'import-accounts', preview: out });
  });

  const doImportMagpieAccounts = async () => {
    setConfirm(null);
    await run('accounts:import', async () => {
      const out = await post('/cuckoo/magpie/accounts/import', { preview: false });
      if (out && out.ok === false) { setError(out.error || '导入账号失败'); return; }
      const parts = ['新增 ' + (out.imported || 0) + ' 个'];
      if (out.existing) parts.push('已存在 ' + out.existing + ' 个');
      setNotice('账号已导入 dsh-cuckoo：' + parts.join('，') + '。Magpie 中的账号保持不变。');
      await refreshStatus();
    });
  };

  /** 打开「导出账号」弹窗：拉取可导出清单（只含元数据，不含凭据），默认全选。 */
  const openAccountExport = async () => {
    setError(''); setNotice('');
    setTransferFile(null); setTransferNote('');
    setAccountTransfer({ kind: 'export', loading: true, providers: [], selected: [], exporting: false, content: '', fileName: '', copied: false, showText: false, error: '' });
    try {
      const out = await api('/cuckoo/magpie/accounts/exportable');
      if (!out || out.ok === false) { setAccountTransfer((prev: any) => ({ ...prev, loading: false, error: (out && out.error) || '读取账号列表失败' })); return; }
      const list = Array.isArray(out.providers) ? out.providers : [];
      setAccountTransfer((prev: any) => ({ ...prev, loading: false, providers: list, selected: allExportKeys(list) }));
    } catch (e) {
      setAccountTransfer((prev: any) => ({ ...prev, loading: false, error: message(e) }));
    }
  };

  const toggleExportKey = (key: string, checked: boolean) => {
    setAccountTransfer((prev: any) => {
      if (!prev || prev.kind !== 'export') return prev;
      const set = new Set(prev.selected);
      if (checked) set.add(key); else set.delete(key);
      return { ...prev, selected: Array.from(set), error: '' };
    });
  };

  const toggleExportProvider = (provider: any, checked: boolean) => {
    setAccountTransfer((prev: any) => {
      if (!prev || prev.kind !== 'export') return prev;
      const set = new Set(prev.selected);
      for (const a of provider.accounts || []) { if (checked) set.add(a.key); else set.delete(a.key); }
      return { ...prev, selected: Array.from(set), error: '' };
    });
  };

  /** 导出选中账号：请求导出内容后触发下载；下载失败或环境受限时保留内容供复制。 */
  const doExportAccounts = async () => {
    if (!accountTransfer || accountTransfer.kind !== 'export') return;
    const keys: string[] = accountTransfer.selected || [];
    if (keys.length === 0) { setAccountTransfer((prev: any) => ({ ...prev, error: '请至少选择一个要导出的账号。' })); return; }
    setAccountTransfer((prev: any) => ({ ...prev, exporting: true, error: '' }));
    try {
      const out = await post('/cuckoo/magpie/accounts/export', { keys });
      if (!out || out.ok === false) { setAccountTransfer((prev: any) => ({ ...prev, exporting: false, error: (out && out.error) || '导出账号失败' })); return; }
      const downloaded = downloadTextFile(out.fileName || 'cuckoo-magpie-accounts.json', out.content || '');
      setAccountTransfer((prev: any) => ({ ...prev, exporting: false, content: out.content || '', fileName: out.fileName || 'cuckoo-magpie-accounts.json', copied: false, showText: !downloaded }));
      setNotice(downloaded ? ('已导出 ' + (out.count || keys.length) + ' 个账号：' + (out.fileName || 'cuckoo-magpie-accounts.json') + '（文件含登录凭据，请妥善保管）') : ('已生成导出内容（' + (out.count || keys.length) + ' 个账号），浏览器未自动下载，请点「复制内容」保存为 .json 文件。'));
    } catch (e) {
      setAccountTransfer((prev: any) => ({ ...prev, exporting: false, error: message(e) }));
    }
  };

  const copyExportContent = async () => {
    if (!accountTransfer || accountTransfer.kind !== 'export' || !accountTransfer.content) return;
    try {
      await navigator.clipboard.writeText(accountTransfer.content);
      setAccountTransfer((prev: any) => ({ ...prev, copied: true, showText: false, error: '' }));
      setTransferNote('已复制导出内容，可粘贴到文本编辑器保存为 ' + (accountTransfer.fileName || 'cuckoo-magpie-accounts.json') + '。');
      setTimeout(() => setTransferNote(''), 4000);
    } catch (_) {
      setAccountTransfer((prev: any) => ({ ...prev, copied: false, showText: true, error: '复制失败，请手动选择下方内容复制。' }));
    }
  };

  /** 打开「从文件导入账号」弹窗。 */
  const openAccountImport = () => {
    setError(''); setNotice(''); setTransferFile(null); setTransferNote('');
    setAccountTransfer({ kind: 'import', text: '', fileName: '', preview: null, loading: false, importing: false, result: null, error: '' });
  };

  const onImportFileChange = async (files: File | File[] | null) => {
    const file = Array.isArray(files) ? (files[0] || null) : files;
    setTransferFile(file);
    if (!file) { setAccountTransfer((prev: any) => (prev && prev.kind === 'import' ? { ...prev, fileName: '', preview: null, result: null, error: '' } : prev)); return; }
    try {
      const content = await readFileText(file);
      setAccountTransfer((prev: any) => (prev && prev.kind === 'import' ? { ...prev, text: content, fileName: file.name, preview: null, result: null, error: '' } : prev));
    } catch (e) {
      setAccountTransfer((prev: any) => (prev && prev.kind === 'import' ? { ...prev, preview: null, result: null, error: '读取文件失败：' + message(e) } : prev));
    }
  };

  /** 预览导入：只校验并返回每个账号的状态（新增/已存在），不写盘。 */
  const previewImportFile = async () => {
    if (!accountTransfer || accountTransfer.kind !== 'import') return;
    const content = String(accountTransfer.text || '');
    if (!content.trim()) { setAccountTransfer((prev: any) => ({ ...prev, error: '请先选择导出文件，或把文件内容粘贴到文本框。' })); return; }
    setAccountTransfer((prev: any) => ({ ...prev, loading: true, preview: null, result: null, error: '' }));
    try {
      const out = await post('/cuckoo/magpie/accounts/import-file', { text: content, preview: true });
      if (!out || out.ok === false) { setAccountTransfer((prev: any) => ({ ...prev, loading: false, error: (out && out.error) || '读取导出文件失败' })); return; }
      setAccountTransfer((prev: any) => ({ ...prev, loading: false, preview: out }));
    } catch (e) {
      setAccountTransfer((prev: any) => ({ ...prev, loading: false, error: message(e) }));
    }
  };

  /** 确认导入：由 loader 子进程落盘；只追加缺失账号，不覆盖已有令牌；成功后刷新账号列表。 */
  const confirmImportFile = async () => {
    if (!accountTransfer || accountTransfer.kind !== 'import' || !accountTransfer.preview) return;
    setAccountTransfer((prev: any) => ({ ...prev, importing: true, error: '' }));
    try {
      const out = await post('/cuckoo/magpie/accounts/import-file', { text: accountTransfer.text, preview: false });
      if (!out || out.ok === false) { setAccountTransfer((prev: any) => ({ ...prev, importing: false, error: (out && out.error) || '导入账号失败' })); return; }
      const parts = ['新增 ' + (out.imported || 0) + ' 个账号'];
      if (out.existing) parts.push('已存在 ' + out.existing + ' 个（保留原有令牌，未覆盖）');
      if (out.missingProviders && out.missingProviders.length) parts.push('未安装/未启用的插件 provider：' + out.missingProviders.join('、') + '（安装并启用后可见）');
      setAccountTransfer((prev: any) => ({ ...prev, importing: false, preview: null, result: out }));
      setNotice('账号已导入 dsh-cuckoo：' + parts.join('，') + '。' + (out.imported ? '写入前已备份原账号文件。' : ''));
      await refreshStatus();
    } catch (e) {
      setAccountTransfer((prev: any) => ({ ...prev, importing: false, error: message(e) }));
    }
  };

  const closeAccountTransfer = () => { setAccountTransfer(null); setTransferFile(null); setTransferNote(''); };
  /** 手动切换市场数据源：保存后立即用新源强制重拉市场。 */
  const setMarketSource = (value: string) => run('market-source', async () => {
    const next = value === 'mirror' ? 'mirror' : 'official';
    const out = await post('/cuckoo/magpie/market-source', { source: next });
    if (!out || out.ok === false) { setError((out && out.error) || '切换数据源失败'); return; }
    await refreshStatus();
    await loadMarket(true);
  });

  const openDetail = async (name: string) => {
    setDetail({ name, loading: true });
    try {
      const out = await readPluginInfo(name);
      if (out && out.ok === false) setDetail({ name, loading: false, error: out.error || '读取失败' });
      else setDetail({ name, loading: false, data: out });
    } catch (e) { setDetail({ name, loading: false, error: message(e) }); }
  };

  /**
   * 打开服务商详情 / 刷新用量。默认只读后端保存的用量快照（不请求上游、不自动刷新积分）；
   * 只有用户点「刷新用量」时传 refresh:true 才实时读取并更新「上次刷新」时间。
   * 见 docs/requirements/261229-n5g5q2-magpie-manual-usage-refresh.md。
   */
  const openProviderDetail = async (id: string, options?: { refresh?: boolean; resting?: boolean }) => {
    const refresh = options?.refresh === true;
    if (!refresh) setOnlyResting(options?.resting === true);
    // 见 261231-m3zt8l：打开详情时收起可能残留的未选模型提醒弹窗。
    // 不在这里改 detailTab：同一 provider 的「刷新用量」也走这里，不能把模型/高级设置页签重置回账号页；
    // 关闭/切换 provider 时的页签复位由下方 providerDetail?.id 变化 effect 负责。
    setDetailModelWarn(false);
    setCheckinNote(null);
    setProbeNote({}); // 换 provider / 重开弹窗时清掉上次的探测提示，避免串到别的账号
    setProbeBusy('');
    // 重开详情 / 点「刷新用量」也中止尚未跑完的一键测试批次，并清掉上一批的进度与汇总。
    cancelProbeAll();
    setProbeAllSummary('');
    // 打开/切换 provider 时清掉上一个 provider 的额度上限草稿与提示；真正的初始值在详情渲染里按 prov.quotaLimit 填。
    setQuotaLimitDraft('');
    setQuotaLimitDraftFor('');
    setQuotaLimitDirty(false);
    setQuotaLimitNote(null);
    setQuotaLimitInvalid(false);
    setQuotaLimitBusy('');
    // 用量读取可能要好几秒：先保留上次读到的数据（同一 provider 再次打开/刷新时），账号列表则立刻用 status 渲染，不闪空
    setProviderDetail((prev: any) => (prev && prev.id === id && prev.data ? { ...prev, loading: true } : { id, loading: true }));
    void refreshStatus(); // 刷新 status.rests，让 429 限流标记是最新的
    // 见 261229-co9vms。读用量期间可能已关闭或重新打开弹窗。仅允许当前这次请求回填，
    // 不让上一次的慢响应重开已关闭的弹窗，也不覆盖同 provider 后续刷新的结果。
    const request = ++detailRequest.current;
    const finish = (data?: any, error?: string) => {
      setProviderDetail((prev) => prev?.id === id && request === detailRequest.current
        ? { id, loading: false, data, error } : prev);
    };
    try {
      const out = await post('/cuckoo/magpie/usage', { provider: id, refresh });
      if (out && out.ok === false) finish(undefined, out.error || '读取用量失败');
      else finish(out);
    } catch (e) { finish(undefined, message(e)); }
  };

  // AI 导航：打开指定服务商详情（可带页签）。等 status 加载到该 provider 后再打开；同一个 focus 只消费一次。
  useEffect(() => {
    const req = focus;
    const targetId = req && req.target ? req.target.provider : '';
    if (!req || !targetId || appliedFocusRef.current === req.id) return;
    const list = (status && status.providers) || [];
    if (!list.some((p: any) => p && p.id === targetId)) return;
    appliedFocusRef.current = req.id;
    const wantedTab = req.target.tab || 'accounts';
    if (providerDetail && providerDetail.id === targetId) {
      // 详情已经打开：不重新请求用量，只切换页签。
      pendingFocusTabRef.current = null;
      setDetailTab(wantedTab);
      return;
    }
    pendingFocusTabRef.current = wantedTab;
    void openProviderDetail(targetId);
  }, [focus, status, providerDetail]);

  const doCheckin = async (providerId: string, account: string) => {
    setCheckinBusy(account); setCheckinNote(null);
    try {
      const out = await post('/cuckoo/magpie/checkin', { provider: providerId, account });
      if (out && out.ok === false) setCheckinNote({ account, text: '签到失败：' + (out.error || '') });
      else {
        const cs = checkinSummary(out, new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10));
        setCheckinNote({ account, text: cs.text });
      }
      await refreshStatus();
    } catch (e) { setCheckinNote({ account, text: '签到失败：' + message(e) }); }
    finally { setCheckinBusy(''); }
  };

  /**
   * 用量卡按钮（auth.action）：只由用户点击触发；有 confirm 时先弹确认框（插件自己的问句，本地化优先），
   * 执行后展示插件返回的 message/messages，https 链接在新窗口打开，并重读该账号用量让卡片反映变化。
   * 见 docs/requirements/261229-h00k5x-magpie-hooks-compat.md。
   */
  const doUsageAction = async (providerId: string, account: string, action: any) => {
    const key = providerId + '|' + account;
    setActionBusy(key + '|' + action.id);
    setActionNote((prev) => { const next = { ...prev }; delete next[account]; return next; });
    try {
      const out = await post('/cuckoo/magpie/usage/action', { provider: providerId, account, id: action.id });
      if (!out || out.ok === false) {
        setActionNote((prev) => ({ ...prev, [account]: { text: '执行失败：' + ((out && out.error) || '未知错误'), tone: 'error' } }));
        return;
      }
      const msg = actionMessage(out) || '已完成';
      setActionNote((prev) => ({ ...prev, [account]: { text: msg, tone: 'success', url: out.url || '' } }));
      if (out.url) { try { window.open(out.url, '_blank', 'noopener,noreferrer'); } catch (_) { /* 弹窗被拦截时下方仍显示链接 */ } }
      // 重读用量，让卡片反映按钮带来的变化（不整页刷新，保留按钮结果提示）
      try {
        // usageAction 后端已把重读结果写入快照，这里只读快照（不重复请求上游）。
        const fresh = await post('/cuckoo/magpie/usage', { provider: providerId, refresh: false });
        if (fresh && fresh.ok !== false) setProviderDetail((prev: any) => (prev && prev.id === providerId ? { ...prev, data: fresh } : prev));
      } catch (_) { /* 重读失败不影响按钮结果 */ }
    } catch (e) {
      setActionNote((prev) => ({ ...prev, [account]: { text: '执行失败：' + message(e), tone: 'error' } }));
    } finally { setActionBusy(''); }
  };

  const requestUsageAction = (providerId: string, account: string, action: any) => {
    const ask = actionConfirm(action);
    if (ask) setConfirm({ kind: 'usage-action', provider: providerId, account, action, question: ask });
    else void doUsageAction(providerId, account, action);
  };

  /**
   * 休息账号的手动探测：只由用户点击触发，走真实对话同一链路发一个极小请求（后端 probeRest）。
   *  - ok:true 且 cleared:true → 后端已解除休息，refreshStatus() 让休息标记与按钮消失，并提示「限制已解除」；
   *  - 仍限流 / 其它错误 → 后端保持休息，页面显示后端返回的提示（或错误原文），休息标记保留。
   * 见 docs/requirements/261229-22g7lg-magpie-rest-probe-bigger-detail.md。
   * 用 probeRunRef 令牌判断回包是否仍属当前探测：关闭弹窗/重开详情/切换 provider 后，晚到的回包不再写提示或 loading。
   */
  const doProbeRest = async (providerId: string, account: string) => {
    // 批量运行期间不并发单账号探测（行内按钮此时也会禁用）。
    if (probeAllActiveRef.current) return;
    const token = ++probeRunRef.current;
    setProbeBusy(account);
    setProbeNote((prev) => { const next = { ...prev }; delete next[account]; return next; });
    try {
      const out = await post('/cuckoo/magpie/account/probe-rest', { provider: providerId, account });
      if (token !== probeRunRef.current) return;
      if (out && out.ok === true) {
        setProbeNote((prev) => ({ ...prev, [account]: { text: (out && out.message) || '限制已解除，账号恢复可用', tone: 'success' } }));
        await refreshStatus();
      } else {
        const text = (out && (out.message || out.error)) || '仍被限制';
        setProbeNote((prev) => ({ ...prev, [account]: { text: String(text), tone: 'error' } }));
        await refreshStatus(); // 429 可能刷新了休息截止时间；保持休息时状态不变
      }
    } catch (e) {
      if (token !== probeRunRef.current) return;
      setProbeNote((prev) => ({ ...prev, [account]: { text: '探测失败：' + message(e), tone: 'error' } }));
    } finally { if (token === probeRunRef.current) setProbeBusy(''); }
  };

  /**
   * 一键测试当前所有休息中的账号：按传入顺序逐个复用 POST /cuckoo/magpie/account/probe-rest，
   * 两次探测之间等待 REST_PROBE_INTERVAL_MS（见 magpieProbeAll.ts），最后一个不等；取消语义见 magpieProbeAll.ts。
   * 见 docs/requirements/261229-gn84a7-magpie-rest-probe-all.md。
   */
  const doProbeRestAll = async (providerId: string, accounts: string[]) => {
    if (probeAllActiveRef.current || probeBusy !== '' || !accounts.length) return;
    const run = ++probeAllRunRef.current;
    probeAllActiveRef.current = true;
    setProbeAllSummary('');
    setProbeNote({});
    // 批次是否仍是当前批次：取消（关闭弹窗/切换 provider/刷新用量/重开详情）会递增 probeAllRunRef。
    const current = () => probeAllRunRef.current === run;
    let summary: Awaited<ReturnType<typeof runProbeAll>> | null = null;
    try {
      summary = await runProbeAll({
        accounts,
        probe: (account: string) => post('/cuckoo/magpie/account/probe-rest', { provider: providerId, account }),
        isCancelled: () => !current(),
        onProgress: (progress) => {
          if (!current()) return;
          setProbeAll(progress);
          setProbeBusy(progress.phase === 'probing' ? progress.account : '');
        },
        onResult: ({ account, out }) => {
          if (!current()) return;
          setProbeBusy('');
          // 与单账号探测同一套提示：成功（含「已不在休息」）用后端 message，失败用 message || error。
          const ok = out && out.ok === true;
          const text = (out && (out.message || out.error)) || (ok ? '限制已解除，账号恢复可用' : '仍被限制');
          setProbeNote((prev) => ({ ...prev, [account]: { text: String(text), tone: ok ? 'success' : 'error' } }));
          // 每完成一个就刷新 status，让已解除账号的休息标记及时消失；不 await，避免拖慢下一个账号的间隔。
          void refreshStatus();
        },
      });
    } finally {
      if (current()) {
        probeAllActiveRef.current = false;
        setProbeAll(null);
        setProbeBusy('');
        if (summary) setProbeAllSummary(probeAllSummaryText(summary));
      }
    }
  };

  /** 切换插件选项：插件给了 confirm/confirms 时先弹确认（开启时才问，与 magpie 一致），确认后提交。 */
  const requestOptionToggle = (providerId: string, option: any, checked: boolean) => {
    const ask = optionConfirm(option);
    if (checked && ask) setOptionConfirmAsk({ provider: providerId, key: option.key, label: optionLabel(option), question: ask });
    else void toggleOption(providerId, option.key, checked);
  };

  /** auth.import：打开「从文件导入账号」弹窗（入口文案用插件给的 importFrom / importFroms）。 */
  const openPluginImport = (prov: any) => {
    setPluginImport({ provider: prov.id, label: providerLabel(prov), importFrom: pickImportFrom(prov), text: '', busy: false, error: '', results: null });
  };

  const submitPluginImport = async () => {
    if (!pluginImport) return;
    const text = String(pluginImport.text || '');
    if (!text.trim()) { setPluginImport((prev: any) => ({ ...prev, error: '请先选择文件或把文件内容粘贴到文本框。' })); return; }
    setPluginImport((prev: any) => ({ ...prev, busy: true, error: '', results: null }));
    try {
      const out = await post('/cuckoo/magpie/accounts/import-plugin', { provider: pluginImport.provider, texts: [text] });
      if (!out || out.ok === false) {
        setPluginImport((prev: any) => ({ ...prev, busy: false, error: (out && out.error) || '导入账号失败', results: Array.isArray(out && out.results) ? out.results : null }));
        return;
      }
      if (out.added || out.updated) {
        const st = await refreshStatus();
        const p = st?.providers?.find((p: any) => p.id === pluginImport.provider);
        if (sub === 'connect' && p?.accounts?.length) selectModels(p);
      }
      setPluginImport((prev: any) => prev && ({ ...prev, busy: false, results: out }));
    } catch (e) {
      setPluginImport((prev: any) => ({ ...prev, busy: false, error: message(e) }));
    }
  };

  const setModels = async (providerId: string, ids: string[]) => {
    // 乐观更新：先把本地选中态（和派生的 accounts[].models）改掉，不等网络；
    // 之前每次点击都要等 POST + 整份 status 回来再重渲染，页面像卡住刷新了一下。
    setStatus((prev: any) => {
      if (!prev) return prev;
      return { ...prev, providers: prev.providers.map((p: any) => {
        if (p.id !== providerId) return p;
        const pick = new Set(ids);
        const models = (p.allModels || []).filter((m: any) => pick.has(m.id)).map((m: any) => ({ id: m.id, name: m.name, contextWindow: m.contextWindow || 0 }));
        return { ...p, selectedModels: ids, accounts: (p.accounts || []).map((a: any) => ({ ...a, models })) };
      }) };
    });
    try {
      const out = await post('/cuckoo/magpie/models', { provider: providerId, ids });
      if (out && out.ok === false) { setError(out.error || '保存模型选择失败'); await refreshStatus(); return; }
      if (out && Array.isArray(out.selectedModels) && out.selectedModels.length !== ids.length) {
        await refreshStatus();
      }
    } catch (e) { setError(message(e)); await refreshStatus(); }
  };

  const runModelTest = async (providerId: string, ids: string[]) => {
    if (!ids.length) return;
    // 不同服务可能使用相同模型 ID。按服务和请求分开记，失败或部分返回时也要结束等待。
    const batch = Symbol();
    const apply = (results?: Map<string, any>, error?: string) => setTestsByProvider(prev => {
      const next = Object.assign(Object.create(null), prev.get(providerId));
      for (const id of ids) {
        if (!results) { next[id] = { state: 'testing', batch }; continue; }
        if (next[id]?.batch !== batch) continue;
        const r = results.get(id);
        next[id] = r?.ok ? { state: 'ok', ms: r.ms } : { state: 'error', error: r?.error || error || '未收到测试结果', ms: r?.ms };
      }
      return new Map(prev).set(providerId, next);
    });
    apply();
    try {
      const out = await post('/cuckoo/magpie/test', { provider: providerId, ids });
      apply(new Map((out?.results || []).map((r: any) => [r.id, r])), out?.error);
    } catch (e) { apply(new Map(), message(e)); }
  };

  const openModelEdit = (m: any) => {
    setModelEdit({
      id: m.id, name: m.name || '',
      contextWindow: m.contextWindow ? String(m.contextWindow) : '',
      maxOutput: m.maxOutput ? String(m.maxOutput) : '',
      efforts: (m.efforts || []).map((e: any) => e.id),
      allEfforts: m.efforts || [],
      image: m.image === true,
    });
  };

  const saveModelSetting = async () => {
    if (!modelEdit || !providerDetail) return;
    setModelSettingBusy(true);
    try {
      const settings: any = { efforts: modelEdit.efforts, image: modelEdit.image === true };
      if (modelEdit.name.trim()) settings.name = modelEdit.name.trim();
      if (modelEdit.contextWindow.trim() !== '') settings.contextWindow = modelEdit.contextWindow.trim();
      if (modelEdit.maxOutput.trim() !== '') settings.maxOutput = modelEdit.maxOutput.trim();
      const out = await post('/cuckoo/magpie/model-setting', { provider: providerDetail.id, id: modelEdit.id, settings });
      if (out && out.ok === false) setError(out.error || '保存模型设置失败');
      await refreshStatus();
      setModelEdit(null);
    } catch (e) { setError(message(e)); }
    finally { setModelSettingBusy(false); }
  };

  const resetModelSetting = async () => {
    if (!modelEdit || !providerDetail) return;
    setModelSettingBusy(true);
    try {
      const out = await post('/cuckoo/magpie/model-setting', { provider: providerDetail.id, id: modelEdit.id, settings: null });
      if (out && out.ok === false) setError(out.error || '恢复默认失败');
      await refreshStatus();
      setModelEdit(null);
    } catch (e) { setError(message(e)); }
    finally { setModelSettingBusy(false); }
  };

  const toggleOption = async (providerId: string, key: string, value: boolean) => {
    setOptionBusy(key);
    try {
      const out = await post('/cuckoo/magpie/option', { provider: providerId, key, value });
      if (out && out.ok === false) setError(out.error || '保存选项失败');
      await refreshStatus();
    } catch (e) { setError(message(e)); }
    finally { setOptionBusy(''); }
  };

  const toggleAutoCheckin = async (providerId: string, on: boolean) => {
    setAutoBusy(providerId);
    try { await post('/cuckoo/magpie/checkin-auto', { provider: providerId, on }); await refreshStatus(); }
    catch (e) { setError(message(e)); }
    finally { setAutoBusy(''); }
  };

  const setRouting = async (providerId: string, routing: string) => {
    setBusy('routing:' + providerId); setError('');
    try {
      const out = await post('/cuckoo/magpie/routing', { provider: providerId, routing });
      if (out && out.ok === false) setError(out.error || '保存账号路由失败');
      await refreshStatus();
    } catch (e) { setError(message(e)); }
    finally { setBusy(''); }
  };

  /**
   * 保存「额度使用上限」：只接受 1–100 的整数（百分比）。前端先校验，非法不提交并给出提示；
   * 提交成功后 refreshStatus() 让 status.providers[].quotaLimit 与账号列表顺序（detailAccountOrder）随之更新。
   * 见 docs/requirements/261229-o6npsf-magpie-quota-usage-limit.md。
   */
  const saveQuotaLimit = async (providerId: string, current: number) => {
    if (quotaLimitSavingRef.current === providerId) return;
    setQuotaLimitDraftFor(providerId);
    const raw = quotaLimitDirty && quotaLimitDraftFor === providerId ? quotaLimitDraft : String(current);
    const value = parseQuotaLimit(raw);
    if (value == null) {
      // 输入非法：不提交，保留草稿并提示；用户改完后再提交。
      setQuotaLimitInvalid(true);
      setQuotaLimitNote({ provider: providerId, tone: 'error', text: '请输入 1–100 的整数百分比（例如 80）。' });
      return;
    }
    if (value === current) {
      setQuotaLimitDraft('');
      setQuotaLimitDirty(false);
      setQuotaLimitInvalid(false);
      setQuotaLimitNote(null);
      return;
    }
    quotaLimitSavingRef.current = providerId;
    setQuotaLimitBusy(providerId); setQuotaLimitInvalid(false); setQuotaLimitNote(null);
    try {
      const out = await post('/cuckoo/magpie/quota-limit', { provider: providerId, limit: value });
      if (!out || out.ok === false) {
        setQuotaLimitNote({ provider: providerId, tone: 'error', text: (out && out.error) || '保存额度使用上限失败' });
        return;
      }
      await refreshStatus();
      setQuotaLimitDraft(String(value));
      setQuotaLimitDirty(false);
      setQuotaLimitInvalid(false);
      setQuotaLimitNote({ provider: providerId, tone: 'success', text: '已保存：任一额度窗口已用达到 ' + value + '% 的账号不再优先使用。' });
    } catch (e) {
      setQuotaLimitNote({ provider: providerId, tone: 'error', text: message(e) });
    } finally { quotaLimitSavingRef.current = ''; setQuotaLimitBusy(''); }
  };

  // 见 261231-o3uhog。API Key 和浏览器授权共用一次完成路径；取消或重新登录后，旧响应不能再打开弹窗。
  const finishLogin = async (state: LoginState, account: string) => {
    if (state.run !== loginRun.current) return;
    stopPolling();
    setLogin({ ...state, stage: 'refreshing', account, retry: '' });
    const st = await refreshStatus();
    if (state.run !== loginRun.current) return;
    const p = st?.providers?.find((item: any) => item.id === state.provider && item.spec === state.spec);
    setLogin(null);
    if (state.first && (!p?.accounts?.length || detailModelMissing(p) || sub === 'connect')) {
      selectModels(p || { id: state.provider, spec: state.spec, name: state.providerName });
    } else {
      void openProviderDetail(state.provider);
    }
  };

  const loginFailure = (state: LoginState, error: unknown, retry: LoginState['retry']) => {
    if (state.run === loginRun.current) setLogin({ ...state, stage: 'error', error: message(error), retry });
  };

  const pollLogin = (state: LoginState) => {
    stopPolling();
    const deadline = Date.now() + 600_000;
    // 上次请求结束再排下一次，避免慢网络下多份成功响应反复切页。
    const check = async () => {
      if (state.run !== loginRun.current) return;
      if (Date.now() > deadline) { loginFailure(state, '等待登录超时', 'authorize'); return; }
      try {
        const r = await api('/cuckoo/magpie/login/result?session=' + encodeURIComponent(state.session));
        if (state.run !== loginRun.current) return;
        if (r.status === 'ok') return finishLogin(state, r.account || '');
        if (r.status === 'unknown') { loginFailure(state, '登录会话已失效，请重新授权。', 'authorize'); return; }
        if (r.status === 'error') { loginFailure(state, r.error || '登录失败', 'authorize'); return; }
        if (r.status === 'pending' && r.stage === 'refreshing') {
          setLogin(l => l && l.stage !== 'refreshing' ? { ...l, stage: 'refreshing', account: r.account || '' } : l);
        }
      } catch { /* 网络瞬断时继续查询原会话，不重新提交登录。 */ }
      if (state.run === loginRun.current) pollRef.current = window.setTimeout(check, 1000);
    };
    pollRef.current = window.setTimeout(check, 1000);
  };

  const beginCallback = async (state: LoginState, session: string, code: string) => {
    const pending: LoginState = { ...state, session, stage: 'waiting', retry: '' };
    setLogin(pending);
    try {
      const result = await post('/cuckoo/magpie/login/callback', { session, code });
      if (result?.ok === false) throw new Error(result.error || '无法提交授权');
      if (state.run === loginRun.current) pollLogin(pending);
    } catch (e) { loginFailure(pending, e, 'authorize'); }
  };

  const submitApiKey = async (state: LoginState, key: string) => {
    setLogin({ ...state, stage: 'authorizing', keyValue: key, retry: '' });
    try {
      const out = await post('/cuckoo/magpie/login/apikey', { provider: state.provider, method: state.method, inputs: state.inputs, key });
      if (!out?.ok) throw new Error(out?.error || '登录失败');
      await finishLogin(state, out.account || '');
    } catch (e) { loginFailure({ ...state, keyValue: key }, e, 'key'); }
  };

  const authorizeNow = async (state: LoginState) => {
    setLogin({ ...state, stage: 'authorizing', retry: '' });
    try {
      const out = await post('/cuckoo/magpie/login/authorize', { provider: state.provider, method: state.method, inputs: state.inputs });
      if (!out?.ok) throw new Error(out?.error || '无法开始登录');
      if (state.run !== loginRun.current) {
        if (out.session) void post('/cuckoo/magpie/login/cancel', { session: out.session }).catch(() => {});
        return;
      }
      const next: LoginState = { ...state, session: out.session, url: out.url || '', instructions: out.instructions || '', flow: out.method || 'auto' };
      if (out.method === 'code') setLogin({ ...next, stage: 'url', value: '' });
      else await beginCallback(next, out.session, '');
    } catch (e) { loginFailure(state, e, 'authorize'); }
  };

  const advancePrompt = async (state: LoginState) => {
    setLogin({ ...state, stage: 'authorizing', retry: '' });
    try {
      const out = await post('/cuckoo/magpie/login/next', { provider: state.provider, method: state.method, inputs: state.inputs });
      if (state.run !== loginRun.current) return;
      if (out?.ok === false) throw new Error(out.error || '读取登录步骤失败');
      if (out?.prompt) { setLogin({ ...state, prompt: out.prompt, stage: 'prompt', value: '', retry: '' }); return; }
      if (state.type === 'api') {
        if (state.keyValue !== '' || state.secretPrompt) { await submitApiKey(state, state.keyValue); return; }
        setLogin({ ...state, prompt: null, stage: 'key', retry: '' });
        return;
      }
      await authorizeNow(state);
    } catch (e) { loginFailure(state, e, 'prompt'); }
  };

  const startLogin = async (provider: any, method: any) => {
    setError(''); setNotice(''); setCopied(false);
    const state: LoginState = {
      run: ++loginRun.current, first: !provider.accounts?.length, spec: provider.spec,
      provider: provider.id, providerName: providerLabel(provider), method: method.index, type: method.type, label: method.label || '',
      inputs: {}, prompt: null, stage: 'authorizing', value: '', keyValue: '', session: '', url: '', instructions: '', flow: '', error: '', account: '',
      secretPrompt: method.hasSecretPrompt === true, retry: '',
    };
    if (method.type === 'api' && method.keyless) { await submitApiKey(state, ''); return; }
    await advancePrompt(state);
  };

  const closeLogin = () => {
    loginRun.current++;
    stopPolling();
    if (login?.session && login.stage !== 'refreshing') void post('/cuckoo/magpie/login/cancel', { session: login.session }).catch(() => {});
    setLogin(null);
  };

  const answerPrompt = () => {
    if (!login || !login.prompt) return;
    const value = login.value;
    const next: LoginState = { ...login, inputs: { ...login.inputs, [login.prompt.key]: value }, prompt: null, value: '' };
    setLogin(next);
    void advancePrompt(next);
  };

  const retryLogin = () => {
    if (!login) return;
    const next = { ...login, run: ++loginRun.current, error: '' };
    if (login.retry === 'prompt') void advancePrompt(next);
    else if (login.retry === 'key') {
      if (login.keyValue) setLogin({ ...next, stage: 'key', retry: '' });
      else void submitApiKey(next, '');
    } else void authorizeNow(next);
  };

  const copyLoginUrl = async () => {
    if (!login || !login.url) return;
    try { await navigator.clipboard.writeText(login.url); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch (e) { setError('复制失败，请手动复制链接'); }
  };

  const installed: any[] = (status && status.installed) || [];
  const installedNames = new Set(installed.map((x: any) => x.name));
  const providers: any[] = (status && status.providers) || [];
  const loadResults: any[] = (status && status.loadResults) || [];
  const failedLoads = loadResults.filter((x: any) => x && x.ok === false);
  const items: any[] = (market && market.items) || [];
  const needle = query.trim().toLowerCase();
  const filtered = items.filter((item: any) => {
    if (filter === 'installed' && !installedNames.has(item.package)) return false;
    if (source !== 'all' && item.source !== source) return false;
    if (!needle) return true;
    return [item.name, item.package, (item.providers || []).join(' '), (item.providerNames || []).join(' '), item.summary && item.summary.zh, item.summary && item.summary.en].join(' ').toLowerCase().includes(needle);
  });
  const byName = (a: any, b: any) => String(a.name || '').localeCompare(String(b.name || ''));
  const byHot = (a: any, b: any) => (Number(b.users) || 0) - (Number(a.users) || 0)
    || ((b.github && b.github.stars) || 0) - ((a.github && a.github.stars) || 0)
    || byName(a, b);
  const sorted = [...filtered].sort(sort === 'name' ? byName
    : sort === 'liked' ? ((a: any, b: any) => (Number(b.likes) || 0) - (Number(a.likes) || 0) || byHot(a, b))
      : byHot);
  const shownItems = sorted.slice(0, limit);
  const accountCount = providers.reduce((sum: number, p: any) => sum + ((p.accounts || []).length), 0);
  const modelCount = new Set(providers.flatMap((p: any) => (p.accounts || []).flatMap((a: any) => (a.models || []).map((m: any) => m.id)))).size;
  const statusVariant = status && status.ready ? 'success' as const : status && status.error ? 'error' as const : 'neutral' as const;
  const statusLabel = status && status.ready ? '加载器就绪' : (status && status.error ? ('加载器异常：' + status.error) : '加载中…');
  const displayNameOf = (pkg: string) => {
    const item = items.find((x: any) => x.package === pkg);
    if (item && item.name) return item.name;
    const prov = providers.find((x: any) => x.spec === pkg);
    return prov ? providerLabel(prov) : pkg;
  };
  const iconOf = (pkg: string) => {
    const item = items.find((x: any) => x.package === pkg);
    return item && item.iconUrl ? String(item.iconUrl) : '';
  };
  const summaryOf = (pkg: string) => {
    const item = items.find((x: any) => x.package === pkg);
    return item && item.summary ? String(item.summary.zh || item.summary.en || '') : '';
  };
  const sourceOf = (pkg: string) => {
    const item = items.find((x: any) => x.package === pkg);
    return item && item.source ? String(item.source) : '';
  };

  return (
    <VStack gap={5}>
      {sub === 'auto' ? (
        <PageHeader title="快速开始" description="正在读取已安装的插件…" statusLabel={statusLabel} onRefresh={() => void refreshStatus()} actions={<AskAiButton />} />
      ) : sub === 'connect' ? (
        <MagpieConnect status={status} market={market} marketLoading={marketLoading} error={error} busy={busy} readInfo={readPluginInfo}
          target={target} onConnect={connectService} onEnable={enableModel}
          onRefresh={syncModels} onReloadMarket={refreshMarket}
          onManage={() => { setError(''); setNotice(''); onNavigate('installed'); }}
          onMarket={() => { setError(''); onNavigate('market'); }}
          onBack={() => setError('')}
          onMore={() => { setError(''); setTarget(prev => prev ? { ...prev, enabledId: undefined } : null); }} />
      ) : sub === 'installed' ? (
        <PageHeader
          title="已安装插件"
          description="管理服务账号、选择模型，或更新和停用插件。"
          statusVariant={statusVariant}
          statusLabel={statusLabel}
          onRefresh={refreshAll}
          isRefreshing={busy === 'refresh'}
          actions={<AskAiButton />}
        />
      ) : (
        <PageHeader
          title="订阅市场"
          description="订阅 provider 插件：来自 magpie 社区、第三方作者和 GitHub（topic: magpie-plugin）。装好后由插件负责登录、模型清单和请求转发。"
          statusVariant={statusVariant}
          statusLabel={statusLabel}
          onRefresh={refreshAll}
          isRefreshing={busy === 'refresh'}
          actions={<AskAiButton />}
        />
      )}
      {sub === 'market' ? <Banner
        status="info"
        title="本插件只是方便 DSH 用户快速使用 magpie 插件"
        description={<>完整功能请下载 magpie 客户端：<Link href="https://github.com/yetone/magpie" isExternalLink>https://github.com/yetone/magpie</Link></>}
      /> : null}
      {error && sub !== 'connect' ? <Banner status="error" title="操作没有完成" description={error} /> : null}
      {notice && sub !== 'connect' ? (
        <Banner
          status="success"
          title={notice}
          endContent={sub === 'market' ? <Button label="已安装" variant="ghost" size="sm" onClick={() => onNavigate('installed')} /> : undefined}
        />
      ) : null}

      {sub === 'installed' ? (
        <Section padding={6}>
          <VStack gap={4}>
            <SectionHead
              icon={PuzzlePieceIcon}
              title="插件列表"
              meta={installed.length + ' 个插件 · ' + providers.length + ' 个服务商 · ' + accountCount + ' 个账号'}
            />
            {installed.length > 0 ? (() => {
              const updatable = pluginUpdates?.updatable || [];
              const failed = (pluginUpdates?.updates || []).filter((u: any) => u.error).length;
              const checkedAt = pluginUpdates?.checkedAt ? new Date(pluginUpdates.checkedAt) : null;
              const summary = failed || updatable.length
                ? [updatable.length && (updatable.length + ' 个可更新'), failed && (failed + ' 个检查失败')].filter(Boolean).join(' · ')
                : '全部已是最新';
              return (
                <VStack gap={2}>
                  <HStack gap={2} wrap="wrap" vAlign="center">
                    <Button label="查询更新" variant="secondary" size="sm" icon={<Icon icon={ArrowPathIcon} size="sm" />}
                      isLoading={busy === 'plugin-updates:check'} onClick={() => void checkPluginUpdates()} />
                    <Button label="账号迁移" variant="secondary" size="sm" icon={<Icon icon={migrationOpen ? ChevronDownIcon : ChevronRightIcon} size="sm" />}
                      aria-expanded={migrationOpen} onClick={() => setMigrationOpen(open => !open)} />
                    {checkedAt ? <Text type="supporting" color="secondary">
                      {summary + '（检查于 ' + checkedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + '）'}
                    </Text> : null}
                  </HStack>
                  {migrationOpen ? (
                    <HStack gap={2} wrap="wrap" vAlign="center">
                      <Button label="从本机 Magpie 复制" variant="secondary" size="sm" icon={<Icon icon={ArrowDownTrayIcon} size="sm" />}
                        isLoading={busy === 'accounts:preview' || busy === 'accounts:import'} isDisabled={!!busy || !providers.length}
                        onClick={() => void previewMagpieAccounts()} />
                      <Button label="恢复 Cuckoo 备份" variant="secondary" size="sm" icon={<Icon icon={DocumentArrowUpIcon} size="sm" />}
                        isDisabled={!!busy} onClick={openAccountImport} />
                      <Button label="导出账号" variant="secondary" size="sm" icon={<Icon icon={DocumentArrowDownIcon} size="sm" />}
                        isDisabled={!!busy || !accountCount} onClick={() => void openAccountExport()} />
                    </HStack>
                  ) : null}
                </VStack>
              );
            })() : null}
            {installed.length === 0 ? (
              <EmptyState
                isCompact
                headingLevel={3}
                title="还没有安装插件"
                description="选择你已有账号的服务，登录后就能启用模型。"
                actions={<Button label="接入模型" variant="primary" size="sm" icon={<Icon icon={ArrowRightIcon} size="sm" />} onClick={() => onNavigate('connect')} />}
              />
            ) : (
              <VStack gap={4}>
                {installed.map((pl: any) => {
                  const provs = providers.filter((p: any) => p.spec === pl.name);
                  const loadFailure = failedLoads.find((x: any) => x.spec === pl.name);
                  const display = displayNameOf(pl.name);
                  const summary = summaryOf(pl.name);
                  const source = sourceOf(pl.name);
                  const up = ((pluginUpdates && pluginUpdates.updates) || []).find((u: any) => u.name === pl.name);
                  const hasUpdate = !!(up && up.hasUpdate);
                  return (
                    <VStack key={pl.name} gap={3} className="cuckoo-provider-block">
                      <HStack gap={3} vAlign="start" wrap="wrap">
                        {iconOf(pl.name)
                          ? <Avatar src={iconOf(pl.name)} name={display} alt={display + ' logo'} size={36} shape="rounded" />
                          : <ProviderMark tone={pl.enabled ? 'plum' : 'bohrium'} icon={PuzzlePieceIcon} size="sm" />}
                        <VStack gap={1} className="cuckoo-plugin-title">
                          <HStack gap={2} vAlign="center" wrap="wrap">
                            <Text weight="semibold">{display}</Text>
                            <Text type="supporting" color="secondary">{'v' + pl.version}</Text>
                            {source ? <Text type="supporting" color="secondary">{sourceLabel(source)}</Text> : null}
                            {hasUpdate ? <Text type="supporting" color="secondary">{'→ 可更新 v' + up.latest}</Text> : null}
                            <HStack gap={1} vAlign="center">
                              <StatusDot variant={pl.enabled ? 'success' : 'neutral'} label={pl.enabled ? '已启用' : '已停用'} />
                              <Text type="supporting" color="secondary">{pl.enabled ? '已启用' : '已停用'}</Text>
                            </HStack>
                          </HStack>
                          <Text type="code" color="secondary">{pl.name}</Text>
                          {summary ? <Text type="supporting" color="secondary" maxLines={2}>{summary}</Text> : null}
                        </VStack>
                        <HStack gap={2} wrap="wrap" vAlign="center" className="cuckoo-plugin-actions">
                          {hasUpdate ? (
                            <Button
                              label="更新"
                              variant="primary"
                              size="sm"
                              icon={<Icon icon={ArrowUpTrayIcon} size="sm" />}
                              isLoading={busy === 'update:' + pl.name}
                              onClick={() => void updateOnePlugin(pl.name, display)}
                            />
                          ) : null}
                          <Button
                            isIconOnly
                            label={pl.enabled ? '停用' : '启用'}
                            tooltip={pl.enabled ? '停用插件' : '启用插件'}
                            variant="secondary"
                            size="sm"
                            icon={<Icon icon={pl.enabled ? PauseIcon : PlayIcon} size="sm" />}
                            isLoading={busy === 'toggle:' + pl.name}
                            onClick={() => void togglePlugin(pl.name, !pl.enabled)}
                          />
                          <Button
                            isIconOnly
                            label="卸载"
                            tooltip="卸载插件"
                            variant="destructive"
                            size="sm"
                            icon={<Icon icon={TrashIcon} size="sm" />}
                            onClick={() => setConfirm({ kind: 'uninstall', name: pl.name, title: display })}
                          />
                        </HStack>
                      </HStack>
                      {loadFailure ? (
                        <Banner
                          status="error"
                          title="插件加载失败"
                          description={String(loadFailure.error || '').slice(0, 500)}
                          endContent={<Button label="重试" variant="ghost" size="sm" onClick={refreshAll} />}
                        />
                      ) : null}
                      {provs.length === 0 && !loadFailure ? (
                        <Text type="supporting" color="secondary">{pl.enabled ? '这个插件暂未提供可接入的服务。' : '启用插件后即可查看账号和模型。'}</Text>
                      ) : null}
                      {provs.map((p: any) => {
                        const accounts = p.accounts || [];
                        const pModels = new Set(accounts.flatMap((a: any) => (a.models || []).map((m: any) => m.id))).size;
                        // 可用模型 = 插件给这个 provider 的全部模型；已启用 = 用户在详情里勾选的。只算已启用会把「有模型但还没勾选」显示成「0 个模型」，容易误解。
                        const availableCount = Array.isArray(p.allModels) ? p.allModels.length : pModels;
                        const modelText = availableCount > 0
                          ? (pModels > 0 ? ('已启用 ' + pModels + ' / ' + availableCount + ' 个模型') : ('可用 ' + availableCount + ' 个模型 · 未启用'))
                          : '0 个模型';
                        const loggedIn = accounts.length > 0;
                        const restMap = (status && status.rests && status.rests[p.id]) || {};
                        const restingCount = restingAccountKeys(accounts, restMap, Date.now()).length;
                        return (
                          <VStack key={p.id} gap={2} className="cuckoo-magpie-provider">
                            <HStack gap={2} vAlign="center" wrap="wrap">
                              <VStack gap={0} className="cuckoo-plugin-title">
                                <HStack gap={2} vAlign="center" wrap="wrap">
                                  <Text weight="medium">{providerLabel(p)}</Text>
                                  <Text type="code" color="secondary">{p.id}</Text>
                                </HStack>
                                <HStack gap={1} vAlign="center" wrap="wrap">
                                  <StatusDot variant={loggedIn ? 'success' : 'neutral'} label={loggedIn ? '已登录' : '未登录'} />
                                  <Text type="supporting" color="secondary">
                                    {loggedIn ? ('已登录 · ' + accounts.length + ' 个账号 · ' + modelText) : '未登录'}
                                  </Text>
                                  {restingCount > 0 ? (
                                    <Button label={restingCount + ' 个休息中'} size="sm" variant="ghost" onClick={() => void openProviderDetail(p.id, { resting: true })} />
                                  ) : null}
                                </HStack>
                              </VStack>
                              <HStack gap={2} wrap="wrap" vAlign="center" className="cuckoo-plugin-actions">
                                <Button label="详情" variant="ghost" size="sm" onClick={() => void openProviderDetail(p.id)} />
                                {loggedIn && !pModels ? (
                                  <Button label="选择模型" variant="primary" size="sm" onClick={() => selectModels(p)} />
                                ) : null}
                                <Button label="添加账号" variant="secondary" size="sm" icon={<Icon icon={PlusIcon} size="sm" />} onClick={() => loggedIn ? setChooser(p) : connectProvider(p)} />
                              </HStack>
                            </HStack>
                          </VStack>
                        );
                      })}
                    </VStack>
                  );
                })}
              </VStack>
            )}
            {failedLoads.filter((x: any) => !installed.some((p: any) => p.name === x.spec)).map((x: any) => (
              <Banner key={x.spec} status="error" title={'加载失败 ' + x.spec} description={String(x.error || '').slice(0, 500)} />
            ))}
          </VStack>
        </Section>
      ) : null}

      {sub === 'market' ? (
        <Section padding={6}>
          <VStack gap={4}>
            <SectionHead
              icon={ShoppingBagIcon}
              title="全部插件"
              meta={'共 ' + items.length + ' 个 · 显示 ' + shownItems.length + ' 个'}
              description="来源：magpie 社区 registry.json 的订阅插件，以及 magpie 官方 tagged 目录中 GitHub 上打了 topic:magpie-plugin 的 provider 插件（与 magpie 发现页同源）。默认按使用人数（最热）排序。"
            />
            <HStack gap={2} wrap="wrap" vAlign="end">
              <TextInput
                type="search"
                label="搜索插件"
                value={query}
                width="var(--cuckoo-field-max)"
                placeholder="名字 / provider / 简介"
                startIcon={<Icon icon={MagnifyingGlassIcon} size="sm" />}
                hasClear
                onChange={(value: string) => setQuery(value)}
              />
              <SegmentedControl value={filter} onChange={(value: string) => setFilter(value === 'installed' ? 'installed' : 'all')} label="筛选插件" size="sm">
                <SegmentedControlItem value="all" label="全部" />
                <SegmentedControlItem value="installed" label="已安装" />
              </SegmentedControl>
              <Selector
                label="来源"
                isLabelHidden
                size="sm"
                variant="secondary"
                value={source}
                onChange={(value: string) => setSource(value === 'community' || value === 'third' || value === 'github' ? value : 'all')}
                options={[
                  { value: 'all', label: '全部来源' },
                  { value: 'community', label: 'magpie 社区' },
                  { value: 'third', label: '第三方' },
                  { value: 'github', label: 'GitHub 非官方' },
                ]}
              />
              <Selector
                label="排序"
                isLabelHidden
                size="sm"
                variant="secondary"
                value={sort}
                onChange={(value: string) => setSort(value === 'liked' || value === 'name' ? value : 'hot')}
                options={[
                  { value: 'hot', label: '最热' },
                  { value: 'liked', label: '最受好评' },
                  { value: 'name', label: '名称' },
                ]}
              />
              <Selector
                label="数据源"
                isLabelHidden
                size="sm"
                variant="secondary"
                value={market && market.source === 'mirror' ? 'mirror' : 'official'}
                onChange={(value: string) => void setMarketSource(value)}
                options={[
                  { value: 'official', label: '数据源：官方源（默认）' },
                  { value: 'mirror', label: '数据源：国内镜像' },
                ]}
              />
              <Button label="刷新市场" variant="secondary" size="sm" icon={<Icon icon={ArrowPathIcon} size="sm" />} isLoading={busy === 'market'} onClick={refreshMarket} />
              <Button label="直接安装 npm 包…" variant="secondary" size="sm" icon={<Icon icon={PlusIcon} size="sm" />} onClick={() => setDirectOpen(true)} />
            </HStack>
            {market && market.source === 'mirror' ? (
              <Text type="supporting" color="secondary">{market.officialFallback ? '当前数据源：国内镜像（镜像访问不了，已回退官方源）' : '当前数据源：国内镜像'}</Text>
            ) : market && market.mirrored ? (
              <Text type="supporting" color="secondary">官方源访问不了，已自动切换到国内镜像</Text>
            ) : null}
            {market && market.stale ? (
              <Text type="supporting" color="secondary">{'市场列表来自缓存' + (market.error ? ('（' + market.error + '）') : '')}</Text>
            ) : null}
            {market && market.stale && market.source !== 'mirror' ? (
              <Text type="supporting" color="secondary">官方源访问不了时可以切到「国内镜像」试试（数据源下拉框）。</Text>
            ) : null}
            {market && market.at ? <Text type="supporting" color="secondary">{'市场数据：' + new Date(market.at).toLocaleString()}</Text> : null}
            {marketLoading && !market ? (
              <Text type="supporting" color="secondary">正在加载市场数据…</Text>
            ) : filtered.length === 0 ? (
              <EmptyState
                isCompact
                headingLevel={3}
                title={needle ? '没有匹配的插件' : (filter === 'installed' ? '还没有已安装的插件' : '市场暂时是空的')}
                description={needle ? '换个关键词试试，或清空搜索看全部插件。' : (filter === 'installed' ? '切到「全部」挑一个装，或直接填 npm 包名安装。' : '点「刷新」重新拉取列表；也可以直接安装 npm 包。')}
                actions={needle ? <Button label="清空搜索" variant="secondary" size="sm" icon={<Icon icon={XMarkIcon} size="sm" />} onClick={() => setQuery('')} /> : undefined}
              />
            ) : (
              <Grid columns={{ minWidth: 300, max: 3 }} gap={4} align="stretch">
                {shownItems.map((item: any) => {
                  const isInstalled = installedNames.has(item.package);
                  const isLogged = providers.some((p: any) => p.spec === item.package && (p.accounts || []).length > 0);
                  return (
                    <Card key={item.package} padding={4} className="cuckoo-market-card" onClick={() => void openDetail(item.package)}>
                      <VStack gap={3} className="cuckoo-market-card-body">
                        <HStack gap={3} vAlign="start">
                          {item.iconUrl
                            ? <Avatar src={item.iconUrl} name={item.name} alt={item.name + ' logo'} size={40} shape="rounded" />
                            : <ProviderMark tone={isInstalled ? 'plum' : 'bohrium'} icon={PuzzlePieceIcon} size="sm" />}
                          <VStack gap={0} className="cuckoo-market-card-title">
                            <HStack gap={2} vAlign="center" wrap="wrap">
                              <Text weight="semibold">{item.name}</Text>
                              {isInstalled ? <Icon icon={CheckCircleIcon} size="sm" color="success" /> : null}
                            </HStack>
                            <Text type="supporting" color="secondary">
                              {sourceLabel(item.source) + (isInstalled ? (isLogged ? ' · 已登录' : ' · 已安装未登录') : '')}
                            </Text>
                          </VStack>
                        </HStack>
                        <Text type="supporting" color="secondary" maxLines={3} className="cuckoo-market-card-summary">
                          {(item.summary && (item.summary.zh || item.summary.en)) || '暂无简介'}
                        </Text>
                        <VStack gap={1} className="cuckoo-market-card-meta">
                          {(item.providers || []).length > 0
                            ? <Text type="supporting" color="secondary" maxLines={2}>{'provider: ' + ((Array.isArray(item.providerNames) && item.providerNames.length === item.providers.length ? item.providerNames : item.providers).join(' · '))}</Text>
                            : null}
                          <HStack gap={2} wrap="wrap" vAlign="center">
                            {(Number(item.users) || 0) > 0 ? <Text type="supporting" color="secondary">{formatCount(item.users) + ' 人在用'}</Text> : null}
                            {(Number(item.likes) || 0) > 0 ? <Text type="supporting" color="secondary">{formatCount(item.likes) + ' 赞'}</Text> : null}
                            {item.source === 'github' && item.github ? <Text type="supporting" color="secondary">{'★ ' + formatCount(item.github.stars)}</Text> : null}
                            {item.version ? <Text type="supporting" color="secondary">{'v' + item.version}</Text> : null}
                          </HStack>
                        </VStack>
                        <HStack gap={2} vAlign="center" className="cuckoo-market-card-footer">
                          <Button label="详情" variant="ghost" size="sm" onClick={(ev: any) => { ev.stopPropagation(); void openDetail(item.package); }} />
                          {isInstalled
                            ? <Button label="已安装" variant="secondary" size="sm" onClick={(ev: any) => { ev.stopPropagation(); onNavigate('installed'); }} />
                            : <Button label="安装" variant="secondary" size="sm" icon={<Icon icon={PlusIcon} size="sm" />} isLoading={busy === 'install:' + (item.installSpec || item.package)} onClick={(ev: any) => { ev.stopPropagation(); void installSpec(item.installSpec || item.package, item.package); }} />}
                        </HStack>
                      </VStack>
                    </Card>
                  );
                })}
              </Grid>
            )}
            {filtered.length > limit ? (
              <HStack hAlign="center">
                <Button
                  label={'加载更多（还有 ' + (filtered.length - limit) + ' 个）'}
                  variant="secondary"
                  size="sm"
                  onClick={() => setLimit(limit + 30)}
                />
              </HStack>
            ) : null}
          </VStack>
        </Section>
      ) : null}

      {onboarding ? (
        <Dialog isOpen onOpenChange={(open: boolean) => { if (!open) setOnboarding(null); }} purpose="form" width={620}>
          <DialogHeader title="选择要接入的服务" subtitle={displayNameOf(onboarding.plugin)} onOpenChange={() => setOnboarding(null)} />
          <VStack gap={3}>
            <VStack gap={2} className="cuckoo-choice-list">
              {onboarding.providers.map(p => (
                <Button key={p.id} label={providerLabel(p) + (providerLabel(p) !== p.id ? '（' + p.id + '）' : '')}
                  variant="secondary" onClick={() => connectProvider(p)} />
              ))}
            </VStack>
            <HStack gap={2} className="cuckoo-dialog-actions">
              <Button label="稍后再说" variant="ghost" onClick={() => setOnboarding(null)} />
            </HStack>
          </VStack>
        </Dialog>
      ) : null}

      {chooser ? (
        <Dialog isOpen onOpenChange={(open: boolean) => { if (!open) setChooser(null); }} purpose="form" width={620}>
          <DialogHeader
            title={'用哪种方式登录 ' + providerLabel(chooser) + '？'}
            subtitle="选择你常用的登录方式。"
            onOpenChange={() => setChooser(null)}
          />
          <VStack gap={3}>
            <VStack gap={2} className="cuckoo-choice-list">
              {loginMethods(chooser).map((m: any) => (
                <Button
                  key={m.index}
                  label={methodLabel(m) + '（' + methodKind(m) + '）'}
                  variant="secondary"
                  onClick={() => { setChooser(null); void startLogin(chooser, m); }}
                />
              ))}
              {chooser.importable ? <Button label="用服务商文件导入账号" variant="secondary"
                onClick={() => { setChooser(null); openPluginImport(chooser); }} /> : null}
              {!chooser.importable && !loginMethods(chooser).length ? (
                <Text color="secondary">该服务未提供可用的登录方式。请在已安装页面导入已有账号，或查看插件说明。</Text>
              ) : null}
            </VStack>
            <HStack gap={2} className="cuckoo-dialog-actions">
              <Button label="取消" variant="ghost" onClick={() => setChooser(null)} />
            </HStack>
          </VStack>
        </Dialog>
      ) : null}

      {directOpen ? (
        <Dialog isOpen onOpenChange={(open: boolean) => { if (!open) setDirectOpen(false); }} purpose="form" width={560}>
          <DialogHeader title="直接安装 npm 包" subtitle="市场里没有的包可以直接填 npm 包名或 name@version" onOpenChange={() => setDirectOpen(false)} />
          <VStack gap={3}>
            <TextInput label="npm 包名" value={directSpec} placeholder="@magpie-community/opencode-kiro-auth" onChange={(value: string) => setDirectSpec(value)} />
            <Text type="supporting" color="secondary">使用 DSH 自带的 pnpm 安装到 ~/.dsh/cuckoo/magpie/plugins。</Text>
            <HStack gap={2} className="cuckoo-dialog-actions">
              <Button
                label="安装"
                variant="primary"
                isDisabled={directSpec.trim() === ''}
                isLoading={busy === 'install:' + directSpec.trim()}
                onClick={async () => { const res = await installSpec(directSpec.trim()); if (res.ok) { setDirectOpen(false); setDirectSpec(''); } }}
              />
              <Button label="取消" variant="ghost" onClick={() => setDirectOpen(false)} />
            </HStack>
          </VStack>
        </Dialog>
      ) : null}

      {providerDetail ? (() => {
        const pd = providerDetail;
        const prov = providers.find((x: any) => x.id === pd.id);
        if (!prov) return null;
        const pdAccounts = prov.accounts || [];
        // 「用尽再换」当前正在用的账号（status.drains[pd.id].account → 账号 label）
        const drainKey = status && status.drains && status.drains[pd.id] ? status.drains[pd.id].account : '';
        const drainAcct = drainKey ? pdAccounts.find((a: any) => a.key === drainKey) : null;
        // 「额度优先」最近一次回答的账号（status.quotaPicks[pd.id].account）
        const quotaKey = status && status.quotaPicks && status.quotaPicks[pd.id] ? status.quotaPicks[pd.id].account : '';
        const quotaAcct = quotaKey ? pdAccounts.find((a: any) => a.key === quotaKey) : null;
        // 额度优先的「额度使用上限」：当前生效值来自 status.providers[].quotaLimit（缺省 80）；
        // 输入框显示草稿，未编辑时跟随生效值。见 docs/requirements/261229-o6npsf-magpie-quota-usage-limit.md。
        const quotaLimit = quotaLimitOr(prov.quotaLimit);
        const quotaLimitShown = quotaLimitDirty && quotaLimitDraftFor === pd.id ? quotaLimitDraft : String(quotaLimit);
        const quotaLimitNoteShown = quotaLimitNote && quotaLimitNote.provider === pd.id ? quotaLimitNote : null;
        const quotaLimitStatus = quotaLimitInvalid && quotaLimitNoteShown && quotaLimitNoteShown.tone === 'error'
          ? { type: 'error' as const }
          : undefined;
        // 输入与生效值不同才可保存（非法值也允许点保存，以触发校验提示）。
        const quotaLimitCanSave = quotaLimitShown !== String(quotaLimit);
        // 模型目录走纯逻辑 detailModelCatalog（优先 allModels，空时退回账号 models）；
        // 已选模型沿用原来的归一化（只用于页签计数与勾选态），关闭守卫的判定见 magpieDetailGuard.ts。
        const catalog: any[] = detailModelCatalog(prov);
        const selectedModels: string[] = Array.isArray(prov.selectedModels) ? prov.selectedModels : [];
        const selectedSet = new Set(selectedModels);
        // 搜索后批量勾选只改屏幕上的结果，保留其他已选模型。测试仍按完整的启用清单执行。
        const modelTests = testsByProvider.get(pd.id) || {};
        const fm = filterModels(catalog, modelQuery, selectedSet, modelTests);
        const shownModels = fm.shown;
        const filtering = !!modelQuery.trim();
        const visibleIds = new Set<string>(shownModels.map((m: any) => m.id));
        const enabledIds = catalog.filter((m: any) => selectedSet.has(m.id)).map((m: any) => m.id);
        const failedTested = fm.failedSelected.filter(id => visibleIds.has(id));
        const testingAny = fm.testingAny;
        const summary = detailTabSummary(prov, catalog, selectedSet);
        const tabs = DETAIL_TABS.filter((t) => t !== 'advanced' || summary.hasAdvanced);
        const activeTab: DetailTab = tabs.includes(detailTab) ? detailTab : 'accounts';
        const autoOn = Boolean(status && status.checkins && status.checkins.auto && status.checkins.auto[pd.id]);
        const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
        const usageByAccount: Record<string, any> = Object.create(null);
        for (const u of (pd.data && pd.data.accounts) || []) usageByAccount[u.account] = u;
        // 「上次刷新」时间来自后端快照；从未刷新过（两者皆空）显示「尚未刷新」。
        const lastRefreshRaw = pd.data ? (pd.data.lastRefreshAt || pd.data.at || '') : '';
        const lastRefresh = formatLastRefresh(lastRefreshRaw);
        const lastRefreshTitle = formatLastRefreshFull(lastRefreshRaw);
        // 只为展示排序，模型目录、登录、移除和路由变更始终使用原始账号及 key。
        const now = Date.now();
        // 展示排序使用该 provider 当前生效的额度使用上限，与服务端选号阈值保持一致。
        const orderedAccounts = detailAccountOrder(pdAccounts, pd.id, prov.routing, status, usageByAccount, now, quotaLimit);
        // 当前仍在休息的账号（按页面展示顺序）；一键测试只探测这些账号，入口也只在有休息账号时出现。
        const restingKeys = restingAccountKeys(orderedAccounts, status && status.rests && status.rests[pd.id], now);
        // 筛选只取当前路由顺序的子集，不改变策略或后台选号。轮询解除休息后仍给用户返回全部的入口。
        const restingSet = new Set(restingKeys);
        const visibleAccounts = onlyResting ? orderedAccounts.filter(a => restingSet.has(a.key)) : orderedAccounts;
        const accountLabelOf = (key: string) => {
          const a = pdAccounts.find((x: any) => x.key === key);
          return (a && (a.label || a.key)) || key;
        };
        const probeAllRunning = probeAll !== null;
        // 用量折叠只对声明了 usage 能力的 provider 生效（没有用量能力的插件不因偏好丢明细）。
        const isExpanded = (a: { key: string }) => !prov.usage || usageExceptions.has(a.key) === hideUsage;
        // 混合状态保持原来的批量操作方向。逐个点到全开或全关时按钮随之反转，单账号也不例外。
        const hideAll = pdAccounts.length
          ? (hideUsage ? pdAccounts.every(isExpanded) : pdAccounts.some(isExpanded))
          : !hideUsage;
        const paneRef = (key: string) => (el: HTMLElement | null) => { detailPaneRefs.current[key] = el; };
        return (
          <Dialog isOpen onOpenChange={(open: boolean) => { if (!open) requestCloseProviderDetail(); }} purpose="form" width={1040} maxHeight="90dvh">
            <DialogHeader title={providerLabel(prov)} subtitle={prov.id + (prov.spec ? ' · ' + prov.spec : '')} onOpenChange={() => requestCloseProviderDetail()} />
            {/* 页签条与底部关闭固定在弹窗内，只有当前页签的 pane 滚动：长列表时入口始终可见。 */}
            <HStack gap={2} vAlign="center" hAlign="between" wrap="wrap" className="cuckoo-detail-tabbar">
              <TabList
                role="tablist"
                value={activeTab}
                onChange={(value: string) => switchDetailTab(value as DetailTab, activeTab)}
                size="md"
                overflow="auto"
                aria-label="服务商详情"
              >
                <Tab
                  id="cuckoo-detail-tab-accounts"
                  value="accounts"
                  panelId="cuckoo-detail-panel-accounts"
                  label="账号"
                  icon={<Icon icon={UserGroupIcon} size="sm" />}
                  endContent={<Badge label={summary.accounts} />}
                />
                <Tab
                  id="cuckoo-detail-tab-models"
                  value="models"
                  panelId="cuckoo-detail-panel-models"
                  label="模型"
                  icon={<Icon icon={CubeIcon} size="sm" />}
                  endContent={<Badge label={summary.modelsEnabled + ' / ' + summary.modelsTotal} />}
                />
                {summary.hasAdvanced ? (
                  <Tab
                    id="cuckoo-detail-tab-advanced"
                    value="advanced"
                    panelId="cuckoo-detail-panel-advanced"
                    label="高级设置"
                    icon={<Icon icon={AdjustmentsHorizontalIcon} size="sm" />}
                  />
                ) : null}
              </TabList>
              {activeTab === 'accounts' && prov.usage ? (
                <Button
                  variant="ghost"
                  size="sm"
                  label={hideAll ? '隐藏用量' : '显示用量'}
                  icon={<Icon icon={hideAll ? EyeSlashIcon : EyeIcon} size="sm" />}
                  onClick={() => toggleHideUsage(hideAll)}
                />
              ) : null}
            </HStack>
            {/* 三个页签都保持挂载，只切换 hidden：筛选词、在途测试结果和滚动位置在切页后保留。 */}
            <VStack gap={0} className="cuckoo-detail-panes">
              <VStack
                gap={0}
                role="tabpanel"
                id="cuckoo-detail-panel-accounts"
                aria-labelledby="cuckoo-detail-tab-accounts"
                hidden={activeTab !== 'accounts'}
                className="cuckoo-detail-pane"
                paddingBlock={3}
                paddingInlineEnd={2}
                ref={paneRef('accounts')}
              >
                <VStack gap={2} className="cuckoo-detail-controls" paddingBlockEnd={3}>
                  <HStack gap={3} vAlign="center" wrap="wrap" hAlign="between">
                    <HStack gap={4} vAlign="center" wrap="wrap">
                      {pdAccounts.length > 1 && (
                        <HStack gap={2} vAlign="center">
                          <Text weight="medium">账号路由</Text>
                          <Selector
                            label="账号路由"
                            isLabelHidden
                            size="sm"
                            variant="secondary"
                            value={['rotate', 'order', 'drain'].includes(prov.routing) ? prov.routing : 'quota'}
                            onChange={(value: string) => { if (value) void setRouting(pd.id, value); }}
                            options={[
                              { value: 'quota', label: '额度优先' },
                              { value: 'drain', label: '用尽再换' },
                              { value: 'rotate', label: '轮询' },
                              { value: 'order', label: '按顺序' },
                            ]}
                          />
                        </HStack>
                      )}
                      {pdAccounts.length > 1 && prov.routing === 'quota' && (
                        <HStack gap={2} vAlign="center" className="cuckoo-quota-limit">
                          <TextInput
                            label="额度使用上限（%）"
                            isLabelHidden
                            size="sm"
                            value={quotaLimitShown}
                            width="var(--cuckoo-quota-limit-max)"
                            inputMode="numeric"
                            placeholder="80"
                            status={quotaLimitStatus}
                            onChange={(value: string) => {
                              setQuotaLimitDraft(value);
                              setQuotaLimitDraftFor(pd.id);
                              setQuotaLimitDirty(true);
                              setQuotaLimitInvalid(false);
                              if (quotaLimitNote) setQuotaLimitNote(null);
                            }}
                            onBlur={() => { void saveQuotaLimit(pd.id, quotaLimit); }}
                            onEnter={() => { void saveQuotaLimit(pd.id, quotaLimit); }}
                          />
                          <Button
                            label="保存"
                            variant="secondary"
                            size="sm"
                            isDisabled={!quotaLimitCanSave}
                            isLoading={quotaLimitBusy === pd.id}
                            onClick={() => void saveQuotaLimit(pd.id, quotaLimit)}
                          />
                        </HStack>
                      )}
                      {pdAccounts.length > 1 && prov.routing === 'quota' && quotaLimitNoteShown ? (
                        <HStack gap={1} vAlign="center" role="status" className="cuckoo-quota-limit-note">
                          {quotaLimitNoteShown.tone === 'error' ? <StatusDot variant="error" label="保存失败" /> : null}
                          <Text type="supporting" color="secondary">{quotaLimitNoteShown.text}</Text>
                        </HStack>
                      ) : null}
                      {prov.checkin && (
                        <Switch
                          size="sm"
                          label="每日自动签到"
                          value={autoOn}
                          isLoading={autoBusy === pd.id}
                          onChange={(checked: boolean) => void toggleAutoCheckin(pd.id, checked)}
                        />
                      )}
                      {pdAccounts.length <= 1 && (
                        <HStack gap={1} vAlign="center">
                          <StatusDot variant={pdAccounts.length ? 'success' : 'neutral'} label={pdAccounts.length ? '已登录' : '未登录'} />
                          <Text type="supporting" color="secondary">{pdAccounts.length ? '已登录' : '未登录'}</Text>
                        </HStack>
                      )}
                      {restingKeys.length > 0 && (
                        <Button
                          label="一键测试休息账号"
                          variant="secondary"
                          size="sm"
                          icon={<Icon icon={BeakerIcon} size="sm" />}
                          isLoading={probeAllRunning}
                          isDisabled={probeBusy !== '' && !probeAllRunning}
                          onClick={() => void doProbeRestAll(pd.id, restingKeys)}
                        />
                      )}
                    </HStack>
                    <HStack gap={2} wrap="wrap" vAlign="center">
                      {prov.usage && (
                        <>
                          <Button
                            label="刷新用量"
                            variant="secondary"
                            size="sm"
                            icon={<Icon icon={ArrowPathIcon} size="sm" />}
                            isLoading={pd.loading}
                            onClick={() => void openProviderDetail(pd.id, { refresh: true })}
                          />
                          <Text type="supporting" color="secondary" hasTabularNumbers title={lastRefreshTitle || undefined} className="cuckoo-detail-last-refresh">
                            {'上次刷新：' + (lastRefresh || '尚未刷新')}
                          </Text>
                        </>
                      )}
                      {prov.importable && (
                        <Button
                          label="用服务商文件导入账号"
                          variant="secondary"
                          size="sm"
                          icon={<Icon icon={DocumentArrowUpIcon} size="sm" />}
                          onClick={() => openPluginImport(prov)}
                        />
                      )}
                      <Button
                        label="添加账号"
                        variant="primary"
                        size="sm"
                        icon={<Icon icon={PlusIcon} size="sm" />}
                        onClick={() => {
                          // 见 261231-m3zt8l：「添加账号」保持允许未选模型时直接进入登录方式选择（不弹未选模型提醒）：
                          // 用户未特别要求这个入口提醒，直接关详情开选择框更符合「添加账号」的意图；
                          // 选择框打开后详情已关闭，不再保留任何未选模型提醒。
                          setDetailModelWarn(false);
                          setProviderDetail(null);
                          setChooser(prov);
                        }}
                      />
                    </HStack>
                  </HStack>
                  {pdAccounts.length > 1 && (
                    <Text type="supporting" color="secondary">
                      {prov.routing === 'rotate'
                        ? '每条消息换一个账号，同一轮工具调用保持使用同一账号。列表按初始可用顺序排列。'
                        : prov.routing === 'drain'
                          ? '固定使用一个账号，遇到 429 或 5xx 后按列表顺序切换，不自动切回。' + (drainAcct ? ' 当前账号：' + (drainAcct.label || drainAcct.key) : '')
                            : prov.routing === 'order'
                              ? '每个账号对应一条独立路由，可以在模型菜单中分别选择。'
                              : '优先使用空闲且额度即将重置的账号，兼顾剩余额度；任一额度窗口已用达到 ' + quotaLimit + '% 的账号不再优先使用（全部达到时回退到已用最少的账号）。' + (quotaAcct ? ' 上次使用：' + (quotaAcct.label || quotaAcct.key) : '')}
                    </Text>
                  )}
                  {/* placement: 'top' 的插件选项是关于整个插件的（magpie 约定），保留在账号控制区；其余放在高级设置页。 */}
                  {(prov.options || []).filter((o: any) => isTopOption(o)).length > 0 ? (
                    <VStack gap={2}>
                      <Text weight="semibold">插件选项</Text>
                      <Text type="supporting" color="secondary">来自插件自己的 auth.options（对整个插件生效）；任何带选项的插件都会在这里显示成开关。</Text>
                      <List hasDividers edge="flush">
                        {(prov.options || []).filter((o: any) => isTopOption(o)).map((o: any) => {
                          const ov = optionView(prov, o);
                          return (
                            <ListItem
                              key={ov.key}
                              label={(
                                <Switch
                                  label={optionLabel(o)}
                                  description={optionDescription(o) || ov.description}
                                  value={optionValueOf(prov, o)}
                                  labelPosition="start"
                                  labelSpacing="spread"
                                  width="100%"
                                  isLoading={optionBusy === ov.key}
                                  onChange={(checked: boolean) => requestOptionToggle(pd.id, o, checked)}
                                />
                              )}
                            />
                          );
                        })}
                      </List>
                    </VStack>
                  ) : null}
                  {pd.loading && prov.usage && <Text type="supporting" role="status" color="secondary">{pd.data ? '正在刷新用量，暂时显示上次记录…' : '正在读取用量…'}</Text>}
                  {probeAll && (
                    <HStack gap={2} vAlign="center" wrap="wrap" className="cuckoo-detail-probe-all" role="status" aria-live="polite">
                      <Spinner size="sm" aria-label="正在一键测试休息账号" />
                      <Text type="supporting" color="secondary">{probeAllProgressText(probeAll, accountLabelOf)}</Text>
                    </HStack>
                  )}
                  {!probeAll && probeAllSummary ? (
                    <HStack gap={2} vAlign="center" wrap="wrap" className="cuckoo-detail-probe-all" role="status">
                      <Text type="supporting" color="secondary">{probeAllSummary}</Text>
                    </HStack>
                  ) : null}
                  {pd.error ? <Banner status="error" title="读取用量失败" description={pd.error} /> : null}
                </VStack>
                {pdAccounts.length === 0 && !pd.loading ? (
                  <EmptyState isCompact title="还没有账号" description="点击「添加账号」选择登录方式。" />
                ) : null}
                {pdAccounts.length > 0 && (onlyResting || restingKeys.length > 0) ? (
                  <HStack gap={2} vAlign="center" wrap="wrap">
                    <SegmentedControl label="显示账号" size="sm" value={onlyResting ? 'rest' : 'all'} onChange={(value: string) => setOnlyResting(value === 'rest')}>
                      <SegmentedControlItem value="all" label={'全部 ' + pdAccounts.length} />
                      <SegmentedControlItem value="rest" label={'休息中 ' + restingKeys.length} />
                    </SegmentedControl>
                    {onlyResting && !restingKeys.length ? <Text color="secondary">当前没有休息中的账号。</Text> : null}
                  </HStack>
                ) : null}
                {visibleAccounts.length > 0 ? (
                  <List density="compact" hasDividers edge="flush" className="cuckoo-detail-accounts">
                    {visibleAccounts.map((a: any, index: number) => {
                      const expanded = isExpanded(a);
                      const panelId = 'cuckoo-detail-usage-' + index;
                      const ua = usageByAccount[a.key] || null;
                      const cs = checkinSummary(status && status.checkins && status.checkins.results ? status.checkins.results[a.key] : null, today);
                      const usage = ua?.usage || null;
                      const restEntry = status?.rests?.[pd.id]?.[a.key];
                      const until = Number(restEntry?.until ?? restEntry);
                      const rest = until > now ? { until, status: restEntry.status, error: restEntry.error } : null;
                      const banned = explicitlyBanned(a, ua);
                      const state = accountStateOf({
                        rest, banned, now, loading: pd.loading, usage,
                        ua: ua || (pd.error ? { ok: false } : null),
                      });
                      const usageMeta = usage ? accountUsageMeta(usage) : '';
                      const windows = accountWindows.byKey.get(a.key);
                      const rows = windows?.rows || [];
                      const summaryRing = usageRingSummary(usage);
                      const errorText = String(ua?.error || usage?.error || pd.error || '');
                      const restLine = rest ? [restText(until), restReason(rest.error)].filter(Boolean).join(' · ') : '';
                      const note = [restLine, errorText].filter(Boolean).join(' · ');
                      // 休息提示始终可见（账号行内），旁边就是手动探测按钮；见 docs/requirements/261229-22g7lg-magpie-rest-probe-bigger-detail.md。
                      const restNotice = rest ? [restReason(rest.error), restText(until)].filter(Boolean).join(' · ') : '';
                      const probe = probeNote[a.key];
                      const name = a.label || a.key;
                      // 「使用中」：status.inFlight（实时在途请求数）为主信号，recentSessions 只写进悬停说明作参考。
                      // 见 docs/requirements/261229-uo5425-magpie-account-active-count.md。
                      const active = accountActiveView({
                        inFlight: status && status.inFlight,
                        recentSessions: status && status.recentSessions,
                        providerId: pd.id,
                        accountKey: a.key,
                        windowMs: status && status.recentSessionWindowMs,
                      });
                      return (
                        <ListItem
                          key={a.key}
                          className="cuckoo-detail-account-item"
                          label={(
                            <VStack gap={2} className="cuckoo-detail-account-row">
                              <HStack
                                gap={2}
                                vAlign="center"
                                className={'cuckoo-detail-account-line' + (prov.usage ? ' cuckoo-detail-expandable' : '')}
                                onClick={prov.usage ? (event) => {
                                  // 账号行扩大点击范围，保留小环点按提示和各业务按钮自己的操作。
                                  if ((event.target as Element).closest('button, a, [role="button"], .cuckoo-detail-ring')) return;
                                  toggleAccountUsage(a.key, expanded, event.currentTarget);
                                } : undefined}
                              >
                                <HStack gap={2} vAlign="center" className="cuckoo-detail-identity">
                                  {(prov.usage || rest || banned) && (
                                    <DetailUsageRing label={name} state={state} rows={rows} summary={summaryRing} meta={usageMeta} note={note} />
                                  )}
                                  <Text weight="semibold" maxLines={1} title={name} className="cuckoo-detail-name">{name}</Text>
                                  <HStack gap={1} vAlign="center" className="cuckoo-detail-active" title={active.title}>
                                    <StatusDot variant={active.active ? 'accent' : 'neutral'} label={active.label} isPulsing={active.active} />
                                    <Text type="supporting" color={active.active ? 'primary' : 'secondary'} weight={active.active ? 'medium' : undefined} maxLines={1} hasTabularNumbers>{active.label}</Text>
                                  </HStack>
                                  {usage?.plan && <Text type="supporting" className="cuckoo-detail-plan" color="secondary" maxLines={1} title={planLabel(usage.plan)}>{planLabel(usage.plan)}</Text>}
                                  {prov.usage && (
                                    <Button
                                      isIconOnly
                                      size="sm"
                                      variant="ghost"
                                      label={(expanded ? '收起' : '展开') + name + '的用量'}
                                      aria-expanded={expanded}
                                      aria-controls={expanded ? panelId : undefined}
                                      icon={<Icon icon={expanded ? ChevronDownIcon : ChevronRightIcon} size="sm" />}
                                      onClick={(event) => toggleAccountUsage(a.key, expanded, event.currentTarget)}
                                    />
                                  )}
                                </HStack>
                                {prov.checkin && (
                                  <HStack gap={1} vAlign="center" className="cuckoo-detail-checkin">
                                    {cs.tone === 'success'
                                      ? <Icon icon={CheckIcon} size="sm" />
                                      : <StatusDot variant={cs.tone} label={cs.text} />}
                                    <Text type="supporting" color="secondary" title={cs.detail || cs.text}>{cs.text}</Text>
                                    {cs.tone !== 'success' && (
                                      <Button
                                        label={cs.tone === 'warning' ? '重新签到' : '签到'}
                                        variant="secondary"
                                        size="sm"
                                        isLoading={checkinBusy === a.key}
                                        onClick={() => void doCheckin(pd.id, a.key)}
                                      />
                                    )}
                                  </HStack>
                                )}
                                {accountWindows.hasDates && <DetailResetSchedule schedule={windows?.schedule} />}
                                <HStack gap={1} vAlign="center" hAlign="end" wrap="wrap" className="cuckoo-detail-row-actions">
                                  {Array.isArray(usage?.actions) && usage.actions.map((act: any) => (
                                    <Button
                                      key={act.id}
                                      label={actionLabel(act)}
                                      variant="secondary"
                                      size="sm"
                                      isLoading={actionBusy === pd.id + '|' + a.key + '|' + act.id}
                                      onClick={() => requestUsageAction(pd.id, a.key, act)}
                                    />
                                  ))}
                                  <Button
                                    label="移除"
                                    variant="ghost"
                                    size="sm"
                                    isLoading={busy === 'account:' + a.key}
                                    onClick={() => setConfirm({ kind: 'account', provider: pd.id, account: a.key, label: name })}
                                  />
                                </HStack>
                              </HStack>
                              {rest ? (
                                <HStack gap={2} vAlign="center" wrap="wrap" className="cuckoo-detail-rest">
                                  <Text type="supporting" color="secondary" className="cuckoo-detail-meta" title={rest.error}>{restNotice}</Text>
                                  <Button
                                    label="测试是否解除限制"
                                    variant="secondary"
                                    size="sm"
                                    icon={<Icon icon={ArrowPathIcon} size="sm" />}
                                    isLoading={probeBusy === a.key}
                                    isDisabled={probeAllRunning || (probeBusy !== '' && probeBusy !== a.key)}
                                    onClick={() => void doProbeRest(pd.id, a.key)}
                                  />
                                </HStack>
                              ) : null}
                              {probe ? (
                                <HStack gap={2} vAlign="center" wrap="wrap" className="cuckoo-detail-probe-note" role="status">
                                  <Text type="supporting" color={probe.tone === 'error' ? 'secondary' : 'primary'} weight={probe.tone === 'success' ? 'medium' : undefined}>{probe.text}</Text>
                                </HStack>
                              ) : null}
                              {checkinNote && checkinNote.account === a.key ? <Text type="supporting" color="secondary">{checkinNote.text}</Text> : null}
                              {actionNote[a.key] ? (
                                <HStack gap={2} vAlign="center" wrap="wrap">
                                  {actionNote[a.key].tone === 'error' ? <StatusDot variant="error" label="操作失败" /> : null}
                                  <Text type="supporting" color="secondary">{actionNote[a.key].text}</Text>
                                  {actionNote[a.key].url ? <Link href={actionNote[a.key].url} isExternalLink>{actionNote[a.key].url}</Link> : null}
                                </HStack>
                              ) : null}
                              {ua?.ok === false && <Banner status="error" title="用量读取失败" description={errorText} />}
                              {usage?.error && ua?.ok !== false && <Banner status="warning" title="用量没有读到" description={usage.error} />}
                              {expanded && (prov.usage || rows.length > 0 || restLine || usageMeta || banned) && (
                                <VStack id={panelId} gap={2}>
                                  <DetailQuota rows={rows} summary={summaryRing} />
                                  {(usageMeta || banned) && (
                                    <Text type="supporting" color="secondary" className="cuckoo-detail-meta">
                                      {[banned ? state.label : '', usageMeta].filter(Boolean).join(' · ')}
                                    </Text>
                                  )}
                                  {prov.usage && !usageMeta && !rows.length && (
                                    <Text type="supporting" color="secondary">
                                      {pd.loading ? '正在读取用量…' : (!lastRefreshRaw && state.state === 'unknown') ? '尚未刷新用量，点击「刷新用量」读取。' : state.state === 'unknown' ? state.label : '暂无用量数据'}
                                    </Text>
                                  )}
                                </VStack>
                              )}
                            </VStack>
                          )}
                        />
                      );
                    })}
                  </List>
                ) : null}
              </VStack>

              <VStack
                gap={3}
                role="tabpanel"
                id="cuckoo-detail-panel-models"
                aria-labelledby="cuckoo-detail-tab-models"
                hidden={activeTab !== 'models'}
                className="cuckoo-detail-pane"
                paddingBlock={3}
                paddingInlineEnd={2}
                ref={paneRef('models')}
              >
                <VStack
                  gap={2}
                  className="cuckoo-detail-models-toolbar"
                  paddingBlock={2}
                >
                  <HStack gap={2} vAlign="center" wrap="wrap" hAlign="between">
                    <HStack gap={2} vAlign="center" wrap="wrap">
                      <Text weight="semibold">模型目录</Text>
                      <Badge label={catalog.length} />
                      <Text type="supporting" color="secondary">{'已启用 ' + summary.modelsEnabled + ' 个'}</Text>
                      <Button label={filtering ? '选中结果 ' + visibleIds.size + ' 项' : '全选'} variant="ghost" size="sm" isDisabled={!visibleIds.size}
                        onClick={() => void setModels(pd.id, [...new Set([...selectedSet, ...visibleIds])])} />
                      <Button label={filtering ? '取消结果 ' + visibleIds.size + ' 项' : '全不选'} variant="ghost" size="sm" isDisabled={!visibleIds.size}
                        onClick={() => void setModels(pd.id, filtering ? selectedModels.filter(id => !visibleIds.has(id)) : [])} />
                      {failedTested.length > 0 ? (
                        <Button
                          label={'取消勾选测试失败的 ' + failedTested.length + ' 个'}
                          variant="ghost"
                          size="sm"
                          onClick={() => void setModels(pd.id, selectOnlyUsable(selectedSet, failedTested))}
                        />
                      ) : null}
                    </HStack>
                    <HStack gap={1} vAlign="center" wrap="wrap">
                      <Button
                        label="重新获取模型"
                        variant="secondary"
                        size="sm"
                        icon={<Icon icon={ArrowPathIcon} size="sm" />}
                        isLoading={busy === 'refresh'}
                        onClick={refreshAll}
                      />
                      <Button
                        label={'测试已启用的 ' + enabledIds.length + ' 个'}
                        isDisabled={!enabledIds.length}
                        variant="secondary"
                        size="sm"
                        icon={<Icon icon={BeakerIcon} size="sm" />}
                        isLoading={testingAny}
                        onClick={() => void runModelTest(pd.id, enabledIds)}
                      />
                    </HStack>
                  </HStack>
                  <TextInput
                    label="筛选模型"
                    isLabelHidden
                    value={modelQuery}
                    placeholder="模型名 / id"
                    hasClear
                    startIcon={<Icon icon={MagnifyingGlassIcon} size="sm" />}
                    onChange={(value: string) => setModelQuery(value)}
                  />
                  <Text type="supporting" color="secondary">
                    {(filtering ? '结果外已启用 ' + enabledIds.filter(id => !visibleIds.has(id)).length + ' 个，批量测试也会包含它们。' : '') + '测试会发送真实请求，可能消耗额度。'}
                  </Text>
                  {/* filtersModels 选项打开时，插件的模型列表可能只列出部分模型（magpie 约定），提示用户 */}
                  {activeModelFilters(prov).length > 0 ? (
                    <Text type="supporting" color="secondary">{'只列出部分模型：插件选项「' + activeModelFilters(prov).join('」「') + '」已打开，关闭它会列出全部模型。'}</Text>
                  ) : null}
                </VStack>
                {catalog.length === 0 ? (
                  <EmptyState isCompact title="没有可用模型" description="这个 provider 目前没有返回模型目录。" />
                ) : shownModels.length === 0 ? (
                  <EmptyState isCompact title="没有匹配的模型" description="尝试其他模型名或清空筛选。" />
                ) : (
                  groupModelsByMaker(shownModels).map((group: any) => (
                    <VStack key={group.key} gap={2}>
                      <HStack vAlign="center" gap={2}>
                        <Text weight="semibold">{group.label}</Text>
                        <Text type="supporting" color="secondary">{group.models.length}</Text>
                      </HStack>
                      <Grid columns={{ minWidth: 224, max: 3 }} gap={2}>
                        {group.models.map((m: any) => {
                          const t = modelTests[m.id];
                          const on = selectedSet.has(m.id);
                          const { free, badges } = modelBadges(m);
                          const testText = t && t.state === 'ok'
                            ? '✓ ' + (t.ms ? (t.ms / 1000).toFixed(1) + 's' : '通过')
                            : t && t.state === 'error'
                              ? '✗ 失败'
                              : t && t.state === 'testing'
                                ? '测试中'
                                : '';
                          const metaText = [...badges, testText].filter(Boolean).join(' · ') || (free ? '' : '默认配置');
                          const metaTitle = t && t.state === 'error' ? String(t.error || '失败') : (m.id || m.name || '');
                          return (
                            <HStack
                              key={m.id}
                              className="cuckoo-detail-model-cell"
                              hAlign="between"
                              vAlign="center"
                              gap={0}
                            >
                              <ToggleButton
                                size="sm"
                                className="cuckoo-detail-model-toggle"
                                label={m.name || m.id}
                                isPressed={on}
                                onPressedChange={(pressed: boolean) => {
                                  const next = new Set(selectedSet);
                                  if (pressed) next.add(m.id); else next.delete(m.id);
                                  void setModels(pd.id, Array.from(next));
                                }}
                              >
                                <VStack gap={0.5} hAlign="start" className="cuckoo-detail-model-text">
                                  <HStack gap={1} vAlign="center">
                                    {on ? <Icon icon={CheckIcon} size="sm" /> : null}
                                    <Text type="supporting" weight="semibold" color="inherit" maxLines={1} title={m.name || m.id}>{m.name || m.id}</Text>
                                  </HStack>
                                  <HStack gap={1.5} vAlign="center">
                                    {free && <Text type="supporting" color="inherit" weight="semibold" className="cuckoo-detail-free">免费</Text>}
                                    {metaText && <Text type="supporting" color="secondary" maxLines={1} title={metaTitle}>{metaText}</Text>}
                                  </HStack>
                                </VStack>
                              </ToggleButton>
                              <HStack gap={0} vAlign="center" className="cuckoo-detail-model-actions">
                                <Button
                                  isIconOnly
                                  label={'测试 ' + (m.name || m.id)}
                                  tooltip="测试这个模型"
                                  variant="ghost"
                                  size="sm"
                                  icon={<Icon icon={BeakerIcon} size="sm" />}
                                  isLoading={!!t && t.state === 'testing'}
                                  onClick={() => void runModelTest(pd.id, [m.id])}
                                />
                                <Button
                                  isIconOnly
                                  label={'设置 ' + (m.name || m.id)}
                                  tooltip="模型设置"
                                  variant="ghost"
                                  size="sm"
                                  icon={<Icon icon={Cog6ToothIcon} size="sm" />}
                                  onClick={() => openModelEdit(m)}
                                />
                              </HStack>
                            </HStack>
                          );
                        })}
                      </Grid>
                    </VStack>
                  ))
                )}
              </VStack>

              {summary.hasAdvanced ? (
                <VStack
                  gap={3}
                  role="tabpanel"
                  id="cuckoo-detail-panel-advanced"
                  aria-labelledby="cuckoo-detail-tab-advanced"
                  hidden={activeTab !== 'advanced'}
                  className="cuckoo-detail-pane"
                  paddingBlock={3}
                  paddingInlineEnd={2}
                  ref={paneRef('advanced')}
                >
                  {(() => {
                    // placement: 'top' 的选项是关于整个插件的（magpie 约定），保留在账号控制区；其余放在模型下面。
                    const opts = prov.options || [];
                    const topOpts = opts.filter((o: any) => isTopOption(o));
                    const restOpts = opts.filter((o: any) => !isTopOption(o));
                    const renderOpt = (o: any) => {
                      const ov = optionView(prov, o);
                      return (
                        <ListItem
                          key={ov.key}
                          label={(
                            <Switch
                              label={optionLabel(o)}
                              description={optionDescription(o) || ov.description}
                              value={optionValueOf(prov, o)}
                              labelPosition="start"
                              labelSpacing="spread"
                              width="100%"
                              isLoading={optionBusy === ov.key}
                              onChange={(checked: boolean) => requestOptionToggle(pd.id, o, checked)}
                            />
                          )}
                        />
                      );
                    };
                    return (
                      <>
                        {topOpts.length > 0 ? (
                          <VStack gap={2}>
                            <VStack gap={1}>
                              <Text weight="semibold">插件选项</Text>
                              <Text type="supporting" color="secondary">来自插件自己的 auth.options（对整个插件生效）；任何带选项的插件都会在这里显示成开关。</Text>
                            </VStack>
                            <List hasDividers edge="flush">{topOpts.map(renderOpt)}</List>
                          </VStack>
                        ) : null}
                        {restOpts.length > 0 ? (
                          <VStack gap={2}>
                            <VStack gap={1}>
                              <Text weight="semibold">{topOpts.length > 0 ? '模型相关选项' : '插件选项'}</Text>
                              {topOpts.length === 0 ? <Text type="supporting" color="secondary">来自插件自己的 auth.options；任何带选项的插件都会在这里显示成开关。</Text> : null}
                            </VStack>
                            <List hasDividers edge="flush">{restOpts.map(renderOpt)}</List>
                          </VStack>
                        ) : null}
                      </>
                    );
                  })()}
                </VStack>
              ) : null}
            </VStack>
            <HStack gap={2} className="cuckoo-dialog-actions cuckoo-detail-footer">
              <Button label="关闭" variant="ghost" onClick={() => requestCloseProviderDetail()} />
            </HStack>
          </Dialog>
        );
      })() : null}

      {detailModelWarn && providerDetail ? (() => {
        // 见 261231-m3zt8l：关闭详情前若当前 provider 未选模型，弹出提醒弹窗（叠在详情之上、作为兄弟节点渲染）。
        // 为什么不用 AlertDialog：它把「取消」按钮与 Escape/遮罩都映射成同一个 onOpenChange(false)，
        // 无法区分「暂不设置」（应关闭详情）与「Escape/遮罩」（应留在详情）；这里用 Astryx Dialog 显式渲染两个按钮，
        // 外层 role="alertdialog" 保持警告语义；purpose="info" 让 Escape 与点击遮罩都只关闭提醒弹窗本身（视为取消、留在详情），
        // 不会穿透关闭下面的详情（详情是 purpose="form"，遮罩点击本就不关闭）。
        const warnProv = providers.find((p: any) => p && p.id === providerDetail.id) || null;
        const warnCopy = detailModelWarnCopy(warnProv);
        if (!warnCopy) return null;
        return (
          <Dialog
            isOpen
            role="alertdialog"
            data-cuckoo-detail-model-warn="1"
            onOpenChange={(open: boolean) => { if (!open) setDetailModelWarn(false); }}
            purpose="info"
            width={520}
          >
            {/* 不传 onOpenChange：提醒弹窗只有「去选择模型」「暂不设置」两个按钮，不额外给标题栏 X；Escape/遮罩/关闭它本身都视为取消、留在详情。 */}
            <DialogHeader title={warnCopy.title} />
            <VStack gap={3}>
              <Text>{warnCopy.description}</Text>
              <HStack gap={2} className="cuckoo-dialog-actions">
                <Button label={warnCopy.actionLabel} variant="primary" onClick={goToDetailModelsTab} />
                <Button label={warnCopy.cancelLabel} variant="ghost" onClick={closeProviderDetailWithoutModels} />
              </HStack>
            </VStack>
          </Dialog>
        );
      })() : null}

      {modelEdit ? (
        <Dialog isOpen onOpenChange={(open: boolean) => { if (!open) setModelEdit(null); }} purpose="form" width={560}>
          <DialogHeader title={'模型设置 · ' + (modelEdit.name || modelEdit.id)} subtitle={modelEdit.id} onOpenChange={() => setModelEdit(null)} />
          <VStack gap={3}>
            <TextInput label="显示名" value={modelEdit.name} onChange={(value: string) => setModelEdit({ ...modelEdit, name: value })} />
            <TextInput label="上下文窗口" value={modelEdit.contextWindow} placeholder="例如 1000000" onChange={(value: string) => setModelEdit({ ...modelEdit, contextWindow: value })} />
            <TextInput label="输出上限" value={modelEdit.maxOutput} placeholder="例如 32000" onChange={(value: string) => setModelEdit({ ...modelEdit, maxOutput: value })} />
            {modelEdit.allEfforts && modelEdit.allEfforts.length > 0 ? (
              <VStack gap={1}>
                <Text weight="semibold">推理档位</Text>
                {modelEdit.allEfforts.map((e: any) => (
                  <CheckboxInput
                    key={e.id}
                    size="sm"
                    label={e.name || e.id}
                    value={modelEdit.efforts.includes(e.id)}
                    onChange={(checked: boolean) => {
                      const set = new Set(modelEdit.efforts);
                      if (checked) set.add(e.id); else set.delete(e.id);
                      setModelEdit({ ...modelEdit, efforts: Array.from(set) });
                    }}
                  />
                ))}
              </VStack>
            ) : <Text type="supporting" color="secondary">这个模型没有推理档位。</Text>}
            <Switch label="支持图片输入" value={modelEdit.image === true} onChange={(checked: boolean) => setModelEdit({ ...modelEdit, image: checked })} />
            <HStack gap={2}>
              <Button label="保存" variant="primary" isLoading={modelSettingBusy} onClick={() => void saveModelSetting()} />
              <Button label="恢复默认" variant="ghost" onClick={() => void resetModelSetting()} />
              <Button label="取消" variant="ghost" onClick={() => setModelEdit(null)} />
            </HStack>
          </VStack>
        </Dialog>
      ) : null}

      {detail ? (
        <Dialog isOpen onOpenChange={(open: boolean) => { if (!open) setDetail(null); }} purpose="form" width={720}>
          <DialogHeader title={displayNameOf(detail.name)} subtitle={detail.name} onOpenChange={() => setDetail(null)} />
          <VStack gap={3}>
            {detail.loading ? <Text type="supporting" color="secondary">读取中…</Text> : detail.error ? (
              <Banner status="error" title="读取插件信息失败" description={detail.error} />
            ) : (
              <>
                {detail.data.source ? (
                  <Text type="supporting" color="secondary">{'来源：' + sourceLabel(detail.data.source) + (detail.data.installed ? ' · 已安装' : '')}</Text>
                ) : null}
                {detail.data.description ? <Text>{detail.data.description}</Text> : null}
                {detail.data.installNote ? (
                  <Banner
                    status={detail.data.installable === false ? 'error' : 'info'}
                    title={detail.data.installable === false ? '这个插件当前不可安装' : '安装说明'}
                    description={detail.data.installNote}
                  />
                ) : null}
                <VStack gap={1}>
                  <HStack gap={2} vAlign="center"><Text type="supporting" color="secondary">版本</Text><Text>{detail.data.version || '—'}</Text></HStack>
                  {detail.data.installSource === 'dist' ? <HStack gap={2} vAlign="center"><Text type="supporting" color="secondary">安装来源</Text><Text>社区 dist 分支（npm 上尚未发布）</Text></HStack> : null}
                  <HStack gap={2} vAlign="center"><Text type="supporting" color="secondary">许可证</Text><Text>{detail.data.license || '—'}</Text></HStack>
                  {detail.data.updated ? <HStack gap={2} vAlign="center"><Text type="supporting" color="secondary">更新于</Text><Text>{new Date(detail.data.updated).toLocaleDateString()}</Text></HStack> : null}
                  {detail.data.weekly ? <HStack gap={2} vAlign="center"><Text type="supporting" color="secondary">周下载</Text><Text>{formatCount(detail.data.weekly)}</Text></HStack> : null}
                  {Number(detail.data.users) > 0 || Number(detail.data.likes) > 0 || (detail.data.github && detail.data.github.stars > 0) ? (
                    <HStack gap={2} vAlign="center" wrap="wrap">
                      <Text type="supporting" color="secondary">热度</Text>
                      {Number(detail.data.users) > 0 ? <Text type="supporting" color="secondary">{formatCount(detail.data.users) + ' 人在用'}</Text> : null}
                      {Number(detail.data.likes) > 0 ? <Text type="supporting" color="secondary">{formatCount(detail.data.likes) + ' 赞'}</Text> : null}
                      {detail.data.github && detail.data.github.stars > 0 ? <Text type="supporting" color="secondary">{'★ ' + formatCount(detail.data.github.stars)}</Text> : null}
                    </HStack>
                  ) : null}
                  <HStack gap={2} vAlign="center" wrap="wrap">
                    <Text type="supporting" color="secondary">链接</Text>
                    <Button label="npm" variant="secondary" size="sm" href={'https://www.npmjs.com/package/' + detail.name} target="_blank" rel="noreferrer" />
                    {detail.data.repository ? <Button label="源码" variant="secondary" size="sm" href={repoUrl(detail.data.repository)} target="_blank" rel="noreferrer" /> : null}
                    {detail.data.homepage ? <Button label="主页" variant="secondary" size="sm" href={detail.data.homepage} target="_blank" rel="noreferrer" /> : null}
                  </HStack>
                </VStack>
                {(detail.data.providers || []).length > 0 ? (
                  <VStack gap={1}>
                    <Text weight="semibold">提供的 provider</Text>
                    {detail.data.providers.map((p: any) => (
                      <Text key={p.id} type="supporting" color="secondary">
                        {(providerLabel(p) !== p.id ? providerLabel(p) + ' (' + p.id + ')' : p.id) + (typeof p.accounts === 'number' ? ' · ' + p.accounts + ' 个账号' : '')}
                      </Text>
                    ))}
                  </VStack>
                ) : null}
                {detail.data.readme ? (
                  <VStack gap={1}>
                    <Text weight="semibold">README</Text>
                    <Text type="supporting" color="secondary" className="cuckoo-readme">{detail.data.readme}</Text>
                  </VStack>
                ) : null}
              </>
            )}
            <HStack gap={2} className="cuckoo-dialog-actions">
              <Button label="关闭" variant="ghost" onClick={() => setDetail(null)} />
            </HStack>
          </VStack>
        </Dialog>
      ) : null}

      {accountTransfer && accountTransfer.kind === 'export' ? (
        <Dialog isOpen onOpenChange={(open: boolean) => { if (!open) closeAccountTransfer(); }} purpose="form" width={660} maxHeight="85dvh">
          <DialogHeader title="导出账号" subtitle="勾选要导出的 Magpie 账号，导出成一个 .json 文件" onOpenChange={() => closeAccountTransfer()} />
          {/* 外层必须是受 Dialog 高度约束的 flex 列（见 docs/requirements/261229-x7k2pd-export-dialog-scroll.md）：
              只有外层能收缩，内层 cuckoo-dialog-scroll 的 flex:1 1 auto + overflow-y:auto 才会生效，
              DialogHeader 与底部按钮区才能固定不动。 */}
          <VStack gap={4} className="cuckoo-dialog-body">
            <VStack gap={4} className="cuckoo-dialog-scroll">
              {accountTransfer.loading ? (
                <HStack gap={2} vAlign="center">
                  <Spinner size="sm" aria-label="正在读取账号列表" />
                  <Text type="supporting" color="secondary">正在读取 dsh-cuckoo 里的 Magpie 账号…</Text>
                </HStack>
              ) : null}
              {accountTransfer.error ? <Banner status="error" title="导出没有完成" description={accountTransfer.error} /> : null}
              {!accountTransfer.loading && !accountTransfer.error && (accountTransfer.providers || []).length === 0 ? (
                <EmptyState isCompact headingLevel={3} title="还没有可导出的账号" description="先在「已安装插件」里登录 Magpie 账号，再回来导出。" />
              ) : null}
              {!accountTransfer.loading ? (accountTransfer.providers || []).map((p: any) => {
                const pKeys: string[] = (p.accounts || []).map((a: any) => a.key);
                const picked = pKeys.filter((k: string) => (accountTransfer.selected || []).includes(k)).length;
                return (
                  <VStack key={p.id} gap={2} className="cuckoo-provider-block">
                    <CheckboxInput
                      label={providerLabel(p)}
                      description={p.id + ' · 已选 ' + picked + '/' + pKeys.length}
                      value={pKeys.length > 0 && picked === pKeys.length}
                      onChange={(checked: boolean) => toggleExportProvider(p, checked)}
                    />
                    <VStack gap={1}>
                      {(p.accounts || []).map((a: any) => (
                        <CheckboxInput
                          key={a.key}
                          size="sm"
                          label={a.label || a.key}
                          description={a.key + (a.type === 'api' ? ' · API Key' : a.type === 'oauth' ? ' · OAuth' : '')}
                          value={(accountTransfer.selected || []).includes(a.key)}
                          onChange={(checked: boolean) => toggleExportKey(a.key, checked)}
                        />
                      ))}
                    </VStack>
                  </VStack>
                );
              }) : null}
              {!accountTransfer.loading && !accountTransfer.error && (accountTransfer.providers || []).length > 0 ? (
                <>
                  <Text type="supporting" color="secondary">{'已选 ' + (accountTransfer.selected || []).length + ' / ' + (accountTransfer.providers || []).reduce((sum: number, p: any) => sum + (p.accounts || []).length, 0) + ' 个账号；只会导出勾选的账号，未勾选的不会写入文件。'}</Text>
                  <Banner
                    status="warning"
                    title="导出文件含登录令牌，请妥善保管"
                    description="文件包含 OAuth 令牌或 API Key，请勿分享、上传或提交到代码仓库。导入到另一台电脑后，旧令牌可能因刷新轮换而失效，需要时重新登录即可。"
                  />
                </>
              ) : null}
              {accountTransfer.content ? (
                <VStack gap={2}>
                  <Banner status="success" title={'已生成导出内容：' + (accountTransfer.fileName || 'cuckoo-magpie-accounts.json')} description="若浏览器没有自动下载，可点下方「再次下载」或「复制内容」保存为 .json 文件。" />
                  {accountTransfer.showText ? (
                    <TextArea label="导出文件内容（含登录令牌，请勿分享）" value={accountTransfer.content} rows={6} isReadOnly hasSpellCheck={false} />
                  ) : null}
                </VStack>
              ) : null}
            </VStack>
            <HStack gap={2} className="cuckoo-dialog-actions">
              <Button
                label="导出并下载"
                variant="primary"
                icon={<Icon icon={DocumentArrowDownIcon} size="sm" />}
                isDisabled={accountTransfer.loading || accountTransfer.exporting || (accountTransfer.selected || []).length === 0}
                isLoading={accountTransfer.exporting}
                onClick={() => void doExportAccounts()}
              />
              <Button label="全选" variant="ghost" size="sm" isDisabled={accountTransfer.loading || accountTransfer.exporting} onClick={() => setAccountTransfer((prev: any) => ({ ...prev, selected: allExportKeys(prev.providers || []), error: '' }))} />
              <Button label="全不选" variant="ghost" size="sm" isDisabled={accountTransfer.loading || accountTransfer.exporting} onClick={() => setAccountTransfer((prev: any) => ({ ...prev, selected: [], error: '' }))} />
              {accountTransfer.content ? <Button label="再次下载" variant="secondary" size="sm" icon={<Icon icon={DocumentArrowDownIcon} size="sm" />} onClick={() => { const ok = downloadTextFile(accountTransfer.fileName || 'cuckoo-magpie-accounts.json', accountTransfer.content || ''); if (!ok) setAccountTransfer((prev: any) => ({ ...prev, showText: true, error: '浏览器未允许下载，请复制下方内容保存为 .json 文件。' })); }} /> : null}
              {accountTransfer.content ? <Button label={accountTransfer.copied ? '已复制' : '复制内容'} variant="secondary" size="sm" icon={<Icon icon={ClipboardIcon} size="sm" />} onClick={() => void copyExportContent()} /> : null}
              <Button label="关闭" variant="ghost" onClick={() => closeAccountTransfer()} />
            </HStack>
            {transferNote ? <Text type="supporting" color="secondary">{transferNote}</Text> : null}
          </VStack>
        </Dialog>
      ) : null}

      {accountTransfer && accountTransfer.kind === 'import' ? (
        <Dialog isOpen onOpenChange={(open: boolean) => { if (!open) closeAccountTransfer(); }} purpose="form" width={660} maxHeight="85dvh">
          <DialogHeader title="从文件导入账号" subtitle="导入 dsh-cuckoo 导出的 Magpie 账号文件" onOpenChange={() => closeAccountTransfer()} />
          <VStack gap={4} className="cuckoo-dialog-body">
            <VStack gap={4} className="cuckoo-dialog-scroll">
              <Banner
                status="info"
                title="只追加缺失账号，不覆盖已有令牌"
                description="支持多 provider、OAuth 与 API Key 账号。已存在的同身份账号会跳过并保留 dsh-cuckoo 现有令牌；写入前会备份原账号文件。导入只写账号，不复制插件设置、模型勾选或签到状态；目标电脑需要安装并启用对应 Magpie 插件，账号才会出现。"
              />
              <FileInput
                label="选择导出文件"
                value={transferFile}
                accept=".json,application/json"
                maxSize={2 * 1024 * 1024}
                placeholder="选择 cuckoo-magpie-accounts-*.json"
                description="通常不超过 2 MB；也可以在下方直接粘贴文件内容"
                isDisabled={accountTransfer.importing || accountTransfer.loading}
                onChange={(files: File | File[] | null) => void onImportFileChange(files)}
              />
              <TextArea
                label="导出文件内容"
                value={accountTransfer.text || ''}
                rows={5}
                placeholder="或把 cuckoo-magpie-accounts-*.json 的内容粘贴到这里"
                description="文件含登录令牌，导入完成后请妥善保管或删除本地导出文件。"
                hasSpellCheck={false}
                isReadOnly={accountTransfer.importing || accountTransfer.loading}
                onChange={(value: string) => setAccountTransfer((prev: any) => (prev && prev.kind === 'import' ? { ...prev, text: value, preview: null, result: null, error: '' } : prev))}
              />
              {accountTransfer.error ? <Banner status="error" title="导入没有完成" description={accountTransfer.error} /> : null}
              {accountTransfer.preview ? (
                <VStack gap={3}>
                  <Banner
                    status={accountTransfer.preview.imported > 0 ? 'info' : 'success'}
                    title={'文件校验通过：共 ' + accountTransfer.preview.total + ' 个账号，可新增 ' + accountTransfer.preview.imported + ' 个，已存在 ' + accountTransfer.preview.existing + ' 个'}
                    description={(accountTransfer.preview.exportedAt ? ('导出时间 ' + accountTransfer.preview.exportedAt + (accountTransfer.preview.appVersion ? ' · dsh-cuckoo v' + accountTransfer.preview.appVersion : '') + '。') : '') + '已存在的账号会保留 dsh-cuckoo 现有令牌，不覆盖；确认后只写入新增账号。'}
                  />
                  {accountTransfer.preview.missingProviders && accountTransfer.preview.missingProviders.length ? (
                    <Banner
                      status="warning"
                      title="部分 provider 的插件还没安装或启用"
                      description={'文件包含 ' + accountTransfer.preview.missingProviders.join('、') + '。账号可以先导入保存，装好并启用对应 Magpie 插件后会自动出现在账号列表里。'}
                    />
                  ) : null}
                  <VStack gap={1}>
                    {(accountTransfer.preview.accounts || []).map((a: any) => (
                      <HStack key={a.key} gap={2} vAlign="center" wrap="wrap">
                        <Text weight="semibold">{a.label || a.key}</Text>
                        <Text type="supporting" color="secondary">{a.providerName + ' · ' + a.key}</Text>
                        <Text type="supporting" color={a.status === 'new' ? 'accent' : 'secondary'}>{a.status === 'new' ? '新增' : '已存在，跳过'}</Text>
                      </HStack>
                    ))}
                  </VStack>
                </VStack>
              ) : null}
              {accountTransfer.result ? (
                <Banner
                  status="success"
                  title={'导入完成：新增 ' + (accountTransfer.result.imported || 0) + ' 个账号' + (accountTransfer.result.existing ? '，已存在跳过 ' + accountTransfer.result.existing + ' 个' : '')}
                  description={(accountTransfer.result.missingProviders && accountTransfer.result.missingProviders.length ? '未安装/未启用的插件 provider：' + accountTransfer.result.missingProviders.join('、') + '，装好并启用后可见。' : '') + (accountTransfer.result.imported ? '写入前已备份原账号文件；账号列表已刷新。' : '没有新增账号，未写盘。')}
                />
              ) : null}
            </VStack>
            <HStack gap={2} className="cuckoo-dialog-actions">
              {accountTransfer.preview && !accountTransfer.result ? (
                <>
                  <Button
                    label={'确认导入' + (accountTransfer.preview.imported ? '（新增 ' + accountTransfer.preview.imported + ' 个）' : '')}
                    variant="primary"
                    isLoading={accountTransfer.importing}
                    isDisabled={accountTransfer.loading || accountTransfer.importing || !accountTransfer.preview.imported}
                    onClick={() => void confirmImportFile()}
                  />
                  <Button label="返回修改" variant="ghost" isDisabled={accountTransfer.importing} onClick={() => setAccountTransfer((prev: any) => ({ ...prev, preview: null, error: '' }))} />
                </>
              ) : (
                <Button
                  label={accountTransfer.result ? '重新校验' : '校验并预览'}
                  variant="primary"
                  isLoading={accountTransfer.loading}
                  isDisabled={accountTransfer.importing || !String(accountTransfer.text || '').trim()}
                  onClick={() => void previewImportFile()}
                />
              )}
              <Button label="关闭" variant="ghost" onClick={() => closeAccountTransfer()} />
            </HStack>
          </VStack>
        </Dialog>
      ) : null}
      {optionConfirmAsk ? (
        <Dialog isOpen onOpenChange={(open: boolean) => { if (!open) setOptionConfirmAsk(null); }} purpose="form" width={520}>
          <DialogHeader title={optionConfirmAsk.label} subtitle="插件选项确认" onOpenChange={() => setOptionConfirmAsk(null)} />
          <VStack gap={3}>
            {/* 问句来自插件 auth.options[].confirm / confirms（本地化优先） */}
            <Text>{optionConfirmAsk.question}</Text>
            <HStack gap={2} className="cuckoo-dialog-actions">
              <Button
                label="开启"
                variant="primary"
                isLoading={optionBusy === optionConfirmAsk.key}
                onClick={() => { const ask = optionConfirmAsk; setOptionConfirmAsk(null); void toggleOption(ask.provider, ask.key, true); }}
              />
              <Button label="取消" variant="ghost" onClick={() => setOptionConfirmAsk(null)} />
            </HStack>
          </VStack>
        </Dialog>
      ) : null}

      {pluginImport ? (
        <Dialog isOpen onOpenChange={(open: boolean) => { if (!open && !pluginImport.busy) setPluginImport(null); }} purpose="form" width={660}>
          <DialogHeader title={'用服务商文件导入账号 · ' + pluginImport.label} subtitle="由服务商插件校验并保存，重复账号的登录凭据可能会被更新。" onOpenChange={() => { if (!pluginImport.busy) setPluginImport(null); }} />
          <VStack gap={3}>
            {/* 选文件提示来自插件 auth.importFrom / importFroms */}
            {pluginImport.importFrom ? <Text type="supporting" color="secondary">{pluginImport.importFrom}</Text> : null}
            <FileInput
              label="选择文件"
              value={pluginImport.file || null}
              isDisabled={pluginImport.busy}
              accept=".json,.txt,.info,application/json,text/plain"
              onChange={async (files: File | File[] | null) => {
                const file = Array.isArray(files) ? files[0] : files;
                // 清除或换文件时立即清空旧凭据。读完前切换文件、粘贴或关闭后，旧读取结果不得回填。
                setPluginImport((prev: any) => prev && { ...prev, file, text: '', error: '', results: null });
                if (!file) return;
                try { const text = await file.text(); setPluginImport((prev: any) => prev?.file === file ? { ...prev, text } : prev); }
                catch (e) { setPluginImport((prev: any) => prev?.file === file ? { ...prev, error: '读取文件失败：' + message(e) } : prev); }
              }}
            />
            <TextArea label="或粘贴文件内容" value={pluginImport.text} isDisabled={pluginImport.busy} placeholder="把插件要求的导出内容粘贴到这里" rows={6} onChange={(value: string) => setPluginImport((prev: any) => (prev ? { ...prev, file: null, text: value, error: '', results: null } : prev))} />
            {pluginImport.error ? <Banner status="error" title="导入没有完成" description={pluginImport.error} /> : null}
            {pluginImport.results ? (
              <VStack gap={1}>
                <Banner
                  status={pluginImport.results.failed ? 'warning' : 'success'}
                  title={'导入完成：新增 ' + (pluginImport.results.added || 0) + ' 个，更新 ' + (pluginImport.results.updated || 0) + ' 个' + (pluginImport.results.failed ? '，失败 ' + pluginImport.results.failed + ' 个' : '')}
                  description="插件校验通过的结果会按登录凭据保存；同一账号会更新而不是重复添加。"
                />
                {(pluginImport.results.results || []).map((x: any, i: number) => (
                  <HStack key={i} gap={2} vAlign="center" wrap="wrap">
                    <Text weight="semibold">{x.user || x.account || ('第 ' + (i + 1) + ' 条')}</Text>
                    {x.status === 'failed' ? <StatusDot variant="error" label="导入失败" /> : null}
                    <Text type="supporting" color="secondary">{x.status === 'added' ? '新增' : x.status === 'updated' ? '更新' : ('失败：' + (x.error || '未知原因'))}</Text>
                  </HStack>
                ))}
              </VStack>
            ) : null}
            <HStack gap={2} className="cuckoo-dialog-actions">
              <Button label="导入" variant="primary" isLoading={pluginImport.busy} isDisabled={!String(pluginImport.text || '').trim()} onClick={() => void submitPluginImport()} />
              <Button label="关闭" variant="ghost" isDisabled={pluginImport.busy} onClick={() => setPluginImport(null)} />
            </HStack>
          </VStack>
        </Dialog>
      ) : null}

      {confirm ? (
        <Dialog isOpen onOpenChange={(open: boolean) => { if (!open) setConfirm(null); }} purpose="form" width={520}>
          <DialogHeader
            title={confirm.kind === 'uninstall' ? ('卸载 ' + confirm.title + '？') : confirm.kind === 'import-accounts' ? '从 Magpie 导入账号信息？' : confirm.kind === 'usage-action' ? actionLabel(confirm.action) : ('移除账号 ' + confirm.label + '？')}
            subtitle={confirm.kind === 'uninstall' ? '卸载插件' : confirm.kind === 'import-accounts' ? '导入新增账号' : confirm.kind === 'usage-action' ? '插件按钮确认' : '移除账号'}
            onOpenChange={() => setConfirm(null)}
          />
          <VStack gap={3}>
            {confirm.kind === 'import-accounts' ? (
              <>
                <Text>{'将导入 ' + confirm.preview.imported + ' 个新增账号：' + ((confirm.preview.providers || []).map((p: any) => providerLabel(p) + ' ' + (confirm.preview.byProvider[p.id] || 0) + ' 个').join('、') || '未列出的 provider') + '。'}</Text>
                <Text>{'已存在于 dsh-cuckoo 的 ' + (confirm.preview.existing || 0) + ' 个账号会保留原样，不覆盖已有令牌。' + ((confirm.preview.ignored || confirm.preview.skipped) ? ' 其他未安装插件或不支持的 ' + ((confirm.preview.ignored || 0) + (confirm.preview.skipped || 0)) + ' 条不导入。' : '')}</Text>
                <Text type="supporting" color="secondary">只会把新增账号写入 dsh-cuckoo，Magpie 里的账号保持不变：不删除、不移出、不修改。写入前会备份 dsh-cuckoo 原有的账号文件；只复制凭据，不复制插件设置、模型勾选或签到状态。</Text>
              </>
            ) : confirm.kind === 'usage-action' ? (
              <>
                {/* 确认问句来自插件（confirm / confirms，按界面语言取），不代插件改写 */}
                <Text>{confirm.question}</Text>
                <Text type="supporting" color="secondary">这个按钮由插件执行，只在你点击后运行一次；执行后会重新读取该账号的用量。</Text>
              </>
            ) : (
              <Text>{confirm.kind === 'uninstall'
              ? '卸载后，该插件的所有服务和模型入口都会消失。卸载不会清除本地登录凭据，如需清除请先移除账号。'
              : '这个账号的登录凭据会被删除，对应的模型路由也会释放。'}</Text>
            )}
            <HStack gap={2} className="cuckoo-dialog-actions">
              {confirm.kind === 'usage-action' ? (
                <>
                  <Button
                    label={actionLabel(confirm.action)}
                    variant="primary"
                    isLoading={actionBusy === confirm.provider + '|' + confirm.account + '|' + confirm.action.id}
                    onClick={() => { const c = confirm; setConfirm(null); void doUsageAction(c.provider, c.account, c.action); }}
                  />
                  <Button label="取消" variant="ghost" onClick={() => setConfirm(null)} />
                </>
              ) : (
                <>
                  <Button
                    label={confirm.kind === 'uninstall' ? '卸载' : confirm.kind === 'import-accounts' ? '确认导入' : '移除'}
                    variant={confirm.kind === 'import-accounts' ? 'primary' : 'destructive'}
                    isLoading={busy === (confirm.kind === 'uninstall' ? 'remove:' + confirm.name : confirm.kind === 'import-accounts' ? 'accounts:import' : 'account:' + confirm.account)}
                    onClick={() => { if (confirm.kind === 'uninstall') void doRemovePlugin(confirm.name); else if (confirm.kind === 'import-accounts') void doImportMagpieAccounts(); else void doRemoveAccount(confirm.provider, confirm.account); }}
                  />
                  <Button label="取消" variant="ghost" onClick={() => setConfirm(null)} />
                </>
              )}
            </HStack>
          </VStack>
        </Dialog>
      ) : null}

      {login ? (
        <Dialog isOpen onOpenChange={(open: boolean) => { if (!open) closeLogin(); }} purpose="form" width={620}>
          <DialogHeader
            title={'登录 ' + login.providerName + (login.label ? ' · ' + methodLabel({ label: login.label, type: login.type }) : '')}
            subtitle={login.stage === 'refreshing' ? '登录成功 · 正在同步账号' : '按插件的登录流程完成'}
            onOpenChange={() => closeLogin()}
          />
          <VStack gap={4}>
            {login.stage === 'prompt' && login.prompt ? (
              <VStack gap={3}>
                {login.prompt.type === 'select' ? (
                  <>
                    <Text>{zhText(login.prompt.message)}</Text>
                    <VStack gap={2} className="cuckoo-choice-list">
                      {(login.prompt.options || []).map((o: any) => (
                        <Button key={o.value} label={o.label + (o.hint ? ' — ' + o.hint : '')} variant="secondary" onClick={() => {
                          const next: LoginState = { ...login, inputs: { ...login.inputs, [login.prompt.key]: o.value }, prompt: null, value: '' };
                          setLogin(next); void advancePrompt(next);
                        }} />
                      ))}
                    </VStack>
                  </>
                ) : (
                  <HStack gap={2} vAlign="end" wrap="wrap">
                    <TextInput type={login.prompt.type === 'password' ? 'password' : 'text'} label={zhText(login.prompt.message) || login.prompt.key} value={login.value} placeholder={login.prompt.placeholder || ''} onChange={(value: string) => setLogin({ ...login, value })} />
                    <Button label="下一步" variant="primary" isDisabled={login.value === ''} onClick={answerPrompt} />
                  </HStack>
                )}
              </VStack>
            ) : null}
            {login.stage === 'key' ? (
              <VStack gap={3}>
                <Text>请输入 API Key。</Text>
                <HStack gap={2} vAlign="end" wrap="wrap">
                  <TextInput type="password" label="API Key" value={login.keyValue} onChange={(value: string) => setLogin({ ...login, keyValue: value })} />
                  <Button label="提交" variant="primary" isDisabled={login.keyValue === ''} onClick={() => void submitApiKey(login, login.keyValue)} />
                </HStack>
              </VStack>
            ) : null}
            {login.stage === 'authorizing' ? <Text type="supporting" color="secondary">正在准备登录…</Text> : null}
            {login.stage === 'url' ? (
              <VStack gap={3}>
                <Text>{zhText(login.instructions) || '请在浏览器里完成登录。'}</Text>
                {login.url ? (
                  <HStack gap={2} wrap="wrap">
                    <Button label="打开登录页" variant="primary" href={login.url} target="_blank" rel="noreferrer" />
                    <Button label={copied ? '已复制' : '复制链接'} variant="secondary" size="sm" icon={<Icon icon={ClipboardIcon} size="sm" />} onClick={() => void copyLoginUrl()} />
                  </HStack>
                ) : null}
                <HStack gap={2} vAlign="end" wrap="wrap">
                  <TextInput label="登录后回调地址或授权码" value={login.value} onChange={(value: string) => setLogin({ ...login, value })} />
                  <Button label="提交" variant="primary" isDisabled={login.value === ''} onClick={() => { void beginCallback(login, login.session, login.value); }} />
                </HStack>
              </VStack>
            ) : null}
            {login.stage === 'waiting' ? (
              <VStack gap={3}>
                <Text>{zhText(login.instructions) || '请在浏览器里完成登录，完成后这里会自动继续。'}</Text>
                {login.url ? (
                  <HStack gap={2} wrap="wrap">
                    <Button label="打开登录页" variant="secondary" href={login.url} target="_blank" rel="noreferrer" />
                    <Button label={copied ? '已复制' : '复制链接'} variant="secondary" size="sm" icon={<Icon icon={ClipboardIcon} size="sm" />} onClick={() => void copyLoginUrl()} />
                  </HStack>
                ) : null}
                <Text type="supporting" color="secondary">等待登录完成…</Text>
              </VStack>
            ) : null}
            {login.stage === 'refreshing' ? (
              <VStack gap={3}>
                <HStack gap={1} vAlign="center">
                  <StatusDot variant="success" label="登录成功" />
                  <Text>{'登录成功，账号 ' + (login.account || '') + ' 已保存。'}</Text>
                </HStack>
                <HStack gap={3} vAlign="center" className="cuckoo-sync-hint" role="status" aria-live="polite">
                  <Spinner size="xl" aria-label="正在同步账号" />
                  <VStack gap={1}>
                    <Text type="body" size="lg" weight="semibold">{'正在同步账号「' + (login.account || '') + '」到页面…'}</Text>
                    <Text type="body" color="secondary">正在刷新账号列表和可用模型，请稍等几秒，马上就好。</Text>
                  </VStack>
                </HStack>
              </VStack>
            ) : null}
            {login.stage === 'error' ? (
              <VStack gap={2}>
                <Banner status="error" title="登录没有完成" description={login.error || '登录失败'} />
                {login.retry ? <Button label={login.retry === 'key' && login.keyValue ? '修改密钥' : '重试'} variant="secondary" size="sm" onClick={retryLogin} /> : null}
              </VStack>
            ) : null}
            <HStack gap={2} className="cuckoo-dialog-actions">
              <Button label={login.stage === 'refreshing' ? '关闭' : login.stage === 'waiting' ? '停止等待' : '取消'} variant="ghost" onClick={closeLogin} />
            </HStack>
          </VStack>
        </Dialog>
      ) : null}
    </VStack>
  );
}
