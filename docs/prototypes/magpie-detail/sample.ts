// 虚构账号与目录仅用于离线评审。状态及汇总读数由演示数据明确给出，不能据模型名、错误文案猜测。
export const provider = {
  name: 'WorkBuddy 国际版',
  id: 'workbuddy-ai',
  spec: '@magpie-community/opencode-workbuddy-auth',
  checkin: true,
  usage: true,
  methods: ['浏览器授权', '设备码登录'],
  options: [
    {
      key: 'free',
      filter: (m: Model) => m.free,
      label: '仅免费模型',
      description: '只列出免费模型。拦截其他模型的请求，避免消耗积分。仅夜间免费的模型按付费处理。',
      value: false,
    },
    {
      key: 'hideName',
      label: '隐去 DeepSeek Harness 的名字',
      description: '移除发送内容开头的名称以及介绍源码目录、Web GUI 的几行。保留路径、命令和工具。',
      value: true,
    },
  ],
};
export const routes = [
  { value: 'quota', label: '额度优先', note: '优先使用空闲且额度即将重置的账号，兼顾剩余额度。' },
  { value: 'drain', label: '用尽再换', note: '固定使用一个账号，遇到 429 或 5xx 后按列表顺序切换，不自动切回。' },
  { value: 'rotate', label: '轮询', note: '每条消息换一个账号，同一轮工具调用保持使用同一账号。' },
  { value: 'order', label: '按顺序', note: '每个账号对应一条独立路由，可以在模型菜单中分别选择。' },
];
export const states = { ok: '正常', limited: '限流', error: '数据获取失败', banned: '封禁' };
export type State = keyof typeof states;
export function meter(name: string, amount: number, limit: number, hours: number, unit = '', credits = false, aside = false) {
  const reset = !hours ? '' : hours % 24 ? hours + ' 小时后' : hours / 24 + ' 天后';
  return { name, amount, limit, reset, resetSecs: hours * 3600, credits, aside, unit, used: limit > 0 ? (amount / limit) * 100 : null };
}
export type Meter = ReturnType<typeof meter>;
export type Account = {
  key: string;
  plan: string;
  state: State;
  restSeconds: number;
  inFlight: number;
  note: string;
  sign: string;
  reward: number;
  streak: number;
  windows: Meter[];
  summary?: Meter;
  balance?: string;
  until?: string;
};
export const round = (x: number) => Math.round(x * 100) / 100;
export function account(key: string, index: number): Account {
  const i = index % 13;
  const state: State = (
    ['ok', 'limited', 'error', 'banned', 'ok', 'ok', 'limited', 'ok', 'ok', 'error', 'ok', 'ok', 'ok'] as State[]
  )[i];
  const base = [100, 0, 0, 65, 25, 65, 100, 10, 20, 5, 91, 100, 0][i];
  const extra = [166.98, 265.48, 205.87, 81.25, 300.5, 21.4, 374, 45, 94, 53, 372, 359.5, 0][i];
  const max = i === 1 || i === 2 || i === 3 ? 550 : 375;
  const reset = i % 2 ? 24 : 48;
  // 演示账本定义了可相加的两项积分。界面只消费 summary，不能自行把任意窗口合计。
  const summary = meter('总积分', round(base + extra), 100 + max, reset);
  const windows = [
    summary,
    meter('基础积分', base, 100, reset, '', true),
    meter('额外积分', extra, max, 0, '', true),
    meter(
      'Token 估算',
      [60, 18.4, 62.5, 12.6, 3.7, 20, 49, 15, 1, 41, 32, 50, 0][i],
      50,
      16 + (i % 7),
      'M',
    ),
  ];
  if (i === 4)
    windows.push(meter('每周请求', 45, 100, 72, '次'), meter('免费模型', 6, 20, 6, '次'));
  return {
    key,
    state,
    restSeconds: state === 'limited' ? (i === 1 ? 16 * 60 : 3 * 3600) : 0,
    inFlight: i === 10 ? 1 : 0,
    plan: i === 4 ? '专业版' : '免费版',
    note:
      state === 'limited'
        ? i === 1
          ? '16 分钟后恢复'
          : '3 小时后恢复'
        : state === 'banned'
          ? '账号已封禁，额度仍可查询'
          : state === 'error'
            ? i === 9
              ? '未取得用量，请稍后重试'
              : '读取超时，显示上次记录'
            : '',
    sign: [
      'done',
      'done',
      'done',
      'done',
      'ready',
      'done',
      'captcha',
      'done',
      'failed',
      'ready',
      'done',
      'ready',
      'done',
    ][i],
    streak: [10, 0, 8, 9, 4, 16, 0, 2, 1, 0, 13, 8, 7][i],
    reward: 25,
    windows: i === 9 ? [] : windows,
    summary: i === 9 ? undefined : summary,
    until: i === 4 ? '2027-01-31' : undefined,
  };
}
declare const PREVIEW_STRESS: boolean;
export const rows = PREVIEW_STRESS
  ? Array.from({ length: 100 }, (_, i) => account('demo-' + i, i))
  : [
      'pinefield-07',
      'northwind-21',
      'echo-dawn',
      'lotus-reef',
      'archer-tide',
      'silver-fox',
      'nightowl-32',
      'river-stone',
      'ember-lake',
      'mist-grove',
      'oakbridge-6',
      'bluebird-08',
      'moonlit-sky',
    ].map(account);
export type Model = {
  id: string;
  name: string;
  maker: string;
  context: string;
  output: string;
  image: boolean;
  efforts: string[];
  choices: string[];
  rate: string;
  free: boolean;
  latency: number;
  selected: boolean;
};
// 模型属性与测试结果来自样例目录。额外条目用于演示多厂商列表，不表示真实模型可用性。
const catalog = [
  [
    'OpenAI',
    'GPT-5.5|GPT-5.4|GPT-5.3-Codex|GPT-6.3-Astra|GPT-6.2-Astra|GPT-6-Astra|GPT-6.2-Sol|GPT-6.1-Sol|GPT-6-Sol|GPT-6.1-Terra|GPT-6-Luna',
  ],
  [
    'Google',
    'Gemini-3.1-Pro|Gemini-3.5-Flash|Gemini 4 Carbon|Gemini 4 Neon|Gemini Helium|Gemini-4-Hydrogen|Gemini-4-Argon',
  ],
  ['DeepSeek', 'DeepSeek-V4.1-Flash (SG)|DeepSeek-V4.1-Flash'],
  ['xAI', 'Grok-4.7'],
  ['Qwen', 'Qwen4-Max'],
  ['Moonshot AI', 'Kimi-K3|Kimi-K2.6|Kimi-K3.2-Flash|Kimi-K3.1-Pro|Kimi-K3-Preview'],
  ['示例模型', 'Atlas Chat|Atlas Pro|Atlas Mini|Nova Vision|Nova Code|Nova Fast|Orion R1|Orion Plus'],
  [
    '其他',
    'Default|Fast|Balanced|Primary|Deep|Hy3|WorkBuddy AI TTS|WorkBuddy AI speech recognition|Fast|Max|Hy4|Hy4.1 flash|Hy4.1 flash (PAID)',
  ],
];
export const models: Model[] = catalog
  .flatMap(([maker, names]) => names.split('|').map((name) => ({ name, maker })))
  .map(({ name, maker }, i) => {
    const choices = i % 4 === 1 ? [] : ['低', '中', '高'];
    const free = [19, 29, 32, 46].includes(i);
    return {
      id:
        name
          .toLowerCase()
          .replace(/[^a-z0-9.]+/g, '-')
          .replace(/-$/, '') +
        '-' +
        (i + 1),
      name,
      maker,
      context: i === 1 || i === 2 ? '128000' : i < 35 ? '1000000' : '',
      output: '32000',
      image: i % 3 !== 1,
      efforts: choices,
      choices,
      rate: free
        ? '免费'
        : [
            '',
            '',
            '',
            '4.34',
            '4.34',
            '6.67',
            '1.09',
            '1.33',
            '1.33',
            '0.54',
            '0.07',
            '',
            '',
            '1.99',
            '1.55',
            '0.69',
            '1.38',
            '2.04',
            '0.11',
            '',
            '1.9',
            '0.53',
            '1.62',
            '',
            '0.1',
            '0.97',
          ][i] || '',
      free,
      latency: i % 8 === 2 ? 0 : 310 + i * 17,
      selected: i === 18 || i === 19,
    };
  });
