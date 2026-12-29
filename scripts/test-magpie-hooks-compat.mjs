// Magpie 通用高级 hook / 协议兼容回归测试（见 docs/requirements/261229-h00k5x-magpie-hooks-compat.md）：
// - 纯逻辑（hooks.js + usage.js）：auth.action 按钮归一化、options 的 confirms/filtersModels/placement、
//   checkin 的 action_required 与未知 outcome、calls/import 归一化、provider/model 高级字段、
//   auth.refresh 的 keepAlive/refreshLead/renewAt/退避/排程；
// - 加载器端到端（合成插件 + 本地 fixture，不访问网络）：auth.action 只能执行 usage 声明过的 id、
//   https url 才透传、calls/import/keepSignedIn/fresh/checkin 事件、client.auth.lock 与 auth.set。
// 只用虚构插件名与合成数据，不针对任何真实插件。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  normalizeActions, actionText, normalizeActionResult, normalizeOptions, optionText,
  normalizeCheckinResult, normalizeCallsResult, normalizeImportResults, providerFlagsOf, websiteOf,
  modelExtrasOf, refreshLeadOf, keepsAlive, renewAtOf, retryAfter, secretOf, authChanged, dueRenewals,
  inLanguages, shown,
} from '../lib/magpie/hooks.js';
import { normalizeUsage } from '../lib/magpie/usage.js';

/* ================= 1. 纯逻辑 ================= */
{
  // normalizeActions：只有 hasActionHook 才保留；id 规则、去重、最多 4 个、标签裁剪、本地化。
  const raw = [
    { id: 'claim', label: '  Claim credits  ', confirm: 'Open claim page?', labels: { zh: '领取积分', 'zh-TW': '領取積分', '': 'x' }, confirms: { zh: '打开领取页？' } },
    { id: 'BAD ID', label: 'bad id' },
    { id: 'claim', label: 'duplicate id' },
    { id: 'no_label', label: '   ' },
    { id: 'a2', label: 'Second' }, { id: 'a3', label: 'Third' }, { id: 'a4', label: 'Fourth' }, { id: 'a5', label: 'Fifth' },
    { id: 'x'.repeat(41), label: 'too long id' },
  ];
  assert.deepEqual(normalizeActions(raw, false), [], '插件没有 auth.action 时按钮一律不保留');
  const acts = normalizeActions(raw, true);
  assert.deepEqual(acts.map((a) => a.id), ['claim', 'a2', 'a3', 'a4'], '去重、跳过非法 id、最多 4 个');
  assert.equal(acts[0].label, 'Claim credits');
  assert.equal(acts[0].confirm, 'Open claim page?');
  assert.deepEqual(acts[0].labels, { zh: '领取积分', 'zh-TW': '領取積分' }, 'labels 走 inLanguages（空值丢掉）');
  assert.deepEqual(acts[0].confirms, { zh: '打开领取页？' });
  assert.equal(acts[1].confirm, '');
  assert.equal('labels' in acts[1], false, '没有本地化时不带空对象');
  assert.equal(actionText(acts[0], 'label', 'zh'), '领取积分');
  assert.equal(actionText(acts[0], 'label', 'zh-CN'), '领取积分', 'zh-CN 回退到 zh');
  assert.equal(actionText(acts[0], 'label', 'ja'), 'Claim credits', '未提供的语言回退默认字段');
  assert.equal(actionText(acts[0], 'confirm', 'zh'), '打开领取页？');
  assert.equal(actionText(acts[1], 'confirm', 'zh'), '');
  assert.equal(shown('  abc  ', 2), 'ab');
  assert.equal(shown(42, 10), '');
  assert.deepEqual(inLanguages({ zh: ' a ', ja: '  ' }, 5), { zh: 'a' });

  // normalizeActionResult：message/messages 裁剪；只有 https 的 url 透传。
  const ok = normalizeActionResult({ message: 'Claimed', messages: { zh: '已领取' }, url: 'https://acme.test/claim' });
  assert.equal(ok.message, 'Claimed');
  assert.deepEqual(ok.messages, { zh: '已领取' });
  assert.equal(ok.url, 'https://acme.test/claim');
  assert.equal(normalizeActionResult({ url: 'http://insecure.test/x' }).url, '', 'http 不透传');
  assert.equal(normalizeActionResult({ url: 'javascript:alert(1)' }).url, '', '非 https 协议不透传');
  assert.equal(normalizeActionResult({ url: 'not a url' }).url, '');
  assert.deepEqual(normalizeActionResult(null), { message: '', url: '' });

  // normalizeOptions：confirms/filtersModels/placement 透传；key 规则、去重、本地化、cap 16。
  const opts = normalizeOptions({
    options: [
      { key: 'free_only', label: 'Free models only', labels: { zh: '仅免费模型' }, description: 'Only free', descriptions: { zh: '只看免费' }, confirm: 'Turn on?', confirms: { zh: '确定开启？' }, filtersModels: true, default: false },
      { key: 'top_opt', label: 'Top option', placement: 'top', confirm: 'Sure?' },
      { key: 'weird_place', label: 'Weird', placement: 'side' },
      { key: 'Bad Key', label: 'Bad' },
      { key: 'free_only', label: 'Duplicate' },
      { key: 'no_label', label: '  ' },
    ],
  });
  assert.deepEqual(opts.map((o) => o.key), ['free_only', 'top_opt', 'weird_place']);
  assert.equal(opts[0].filtersModels, true);
  assert.equal(opts[0].confirm, 'Turn on?');
  assert.deepEqual(opts[0].confirms, { zh: '确定开启？' });
  assert.deepEqual(opts[0].labels, { zh: '仅免费模型' });
  assert.equal(opts[0].placement, undefined);
  assert.equal(opts[1].placement, 'top');
  assert.equal(opts[2].placement, undefined, '非 top 的 placement 视为未指定');
  assert.equal(opts[1].filtersModels, false);
  assert.equal(optionText(opts[0], 'label', 'zh'), '仅免费模型');
  assert.equal(optionText(opts[0], 'description', 'zh'), '只看免费');
  assert.equal(optionText(opts[0], 'confirm', 'zh'), '确定开启？');
  assert.equal(optionText(opts[1], 'confirm', 'zh'), 'Sure?', '没有本地化时回退 confirm');
  assert.equal(normalizeOptions({ options: Array.from({ length: 20 }, (_, i) => ({ key: 'k' + i, label: 'L' + i })) }).length, 16, '最多 16 个选项');

  // normalizeCheckinResult：action_required 保留；未知 outcome 归为 failed 并带上原因；signIn 保留。
  const ar = normalizeCheckinResult({ outcome: 'action_required', message: 'Pick a billing account at vendor.test', signIn: 'kept', until: '2027-01-01T00:00:00.000Z' });
  assert.equal(ar.outcome, 'action_required');
  assert.equal(ar.message, 'Pick a billing account at vendor.test');
  assert.equal(ar.signIn, 'kept');
  assert.equal(ar.until, '2027-01-01T00:00:00.000Z');
  const weird = normalizeCheckinResult({ outcome: 'wat', message: 'huh' });
  assert.equal(weird.outcome, 'failed');
  assert.match(weird.message, /the plugin answered "wat": huh/, '未知 outcome 带原因，与 magpie 一致');
  assert.equal(normalizeCheckinResult({}).outcome, 'failed');
  assert.equal(normalizeCheckinResult({ outcome: 'claimed', credit: -5, streak: 2.6 }).credit, 0);
  assert.equal(normalizeCheckinResult({ outcome: 'claimed', credit: 10, streak: 2.6 }).streak, 3);
  assert.equal(normalizeCheckinResult({ outcome: 'captcha', signIn: 'weird' }).signIn, '');

  // normalizeCallsResult：无 rid / 无 t 的丢掉，计数非负取整，cost 只认非负有限数，own 只认 true。
  const calls = normalizeCallsResult({ calls: [
    { rid: 'r1', t: 1700000000000, model: 'm', in: 10.4, out: 5, cache_read: 2, cache_write: 1, cost: 0.01, session: 's1', own: true },
    { rid: '', t: 1700000000000 }, { rid: 'r2', t: 0 }, { rid: 'r3', t: 1700000001000, in: -3, out: 'x', cost: -1, own: 'yes' },
  ] });
  assert.equal(calls.calls.length, 2);
  assert.deepEqual(calls.calls[0], { rid: 'r1', t: 1700000000000, model: 'm', in: 10, out: 5, cache_read: 2, cache_write: 1, cost: 0.01, session: 's1', own: true });
  assert.equal(calls.calls[1].in, 0);
  assert.equal(calls.calls[1].out, 0);
  assert.equal(calls.calls[1].cost, null);
  assert.equal(calls.calls[1].own, false);
  assert.equal(calls.calls[1].t, 1700000001000);
  assert.equal(normalizeCallsResult({ calls: [{ rid: 'r4', t: '1700000002000' }] }).calls.length, 0, '非数字的 t 视为没有时间（同 magpie num）');

  // normalizeImportResults：单个结果包成数组，最多 100 个，非对象归 failed。
  assert.equal(normalizeImportResults({ type: 'success', key: 'k' }).length, 1);
  assert.equal(normalizeImportResults(Array.from({ length: 150 }, () => ({ type: 'success' }))).length, 100);
  assert.equal(normalizeImportResults([null])[0].type, 'failed');
  assert.deepEqual(normalizeImportResults(undefined), []);

  // provider 级字段：website 只认 https；decide/searches/deferredTools/passthrough 只认 true。
  assert.equal(websiteOf('https://acme.test/home'), 'https://acme.test/home');
  assert.equal(websiteOf('http://acme.test/home'), '');
  assert.equal(websiteOf('javascript:alert(1)'), '');
  assert.equal(websiteOf(''), '');
  assert.deepEqual(providerFlagsOf({ website: 'https://acme.test', decide: true, searches: 1, deferredTools: true, passthrough: 'yes' }), { website: 'https://acme.test/', decide: true, searches: false, deferredTools: true, passthrough: false }, 'website 经 URL 归一化（同 websiteOf）');

  // 模型级字段：decides/searches/searchTool/tag/also/former/serviceTiers，过滤空值，former 排除自身 id。
  const extras = modelExtrasOf({ id: 'm1', decides: true, searches: true, searchTool: true, tag: ' fast ', also: ['@ai-sdk/anthropic', '', 3], former: ['old', 'm1', ''], serviceTiers: ['priority', ''] });
  assert.deepEqual(extras, { decides: true, searches: true, searchTool: true, tag: 'fast', also: ['@ai-sdk/anthropic'], former: ['old'], serviceTiers: ['priority'] });
  assert.deepEqual(modelExtrasOf({}), {});

  // normalizeUsage：actions 只在 hasAction 时保留，且带 labels/confirms 本地化。
  const usageRaw = { actions: raw };
  assert.equal('actions' in normalizeUsage(usageRaw), false, '默认（未声明 hasAction）不保留 actions');
  assert.equal('actions' in normalizeUsage(usageRaw, { hasAction: false }), false);
  const u = normalizeUsage(usageRaw, { hasAction: true });
  assert.deepEqual(u.actions.map((a) => a.id), ['claim', 'a2', 'a3', 'a4']);
  assert.deepEqual(u.actions[0].labels, { zh: '领取积分', 'zh-TW': '領取積分' });
  assert.deepEqual(u.actions[0].confirms, { zh: '打开领取页？' });
  assert.equal(u.actions[0].confirm, 'Open claim page?');

  // 续期规则：refreshLead / keepsAlive / renewAt / retryAfter / secretOf / authChanged / dueRenewals。
  assert.equal(refreshLeadOf({ refreshLead: 60000 }), 60000);
  assert.equal(refreshLeadOf({}), 5 * 60 * 1000, '未给 refreshLead 用默认 5 分钟');
  assert.equal(refreshLeadOf({ refreshLead: -1 }), 5 * 60 * 1000);
  assert.equal(refreshLeadOf({ refreshLead: 99 * 3600 * 1000 }), 24 * 3600 * 1000, '上限 24h');
  const refreshFn = async () => ({});
  assert.equal(keepsAlive({ refresh: refreshFn }), true);
  assert.equal(keepsAlive({ refresh: refreshFn, keepAlive: false }), false, 'keepAlive:false 不后台续期');
  assert.equal(keepsAlive({}), false);
  const auth = { refresh: refreshFn, refreshLead: 60000 };
  const now = 1_700_000_000_000;
  assert.equal(renewAtOf(auth, { type: 'oauth', expires: now + 120000 }), now + 60000);
  assert.equal(renewAtOf(auth, { type: 'api', key: 'k', expires: now + 120000 }), 0, 'api 账号不续期');
  assert.equal(renewAtOf(auth, { type: 'oauth', expires: 0 }), 0, '没有 expires 不续期');
  assert.equal(renewAtOf({}, { type: 'oauth', expires: now + 120000 }), 0, '没有 auth.refresh 不续期');
  assert.equal(retryAfter(1), 30000);
  assert.equal(retryAfter(2), 60000);
  assert.equal(retryAfter(20), 30 * 60 * 1000, '退避上限 30 分钟');
  assert.equal(secretOf({ type: 'oauth', refresh: 'r', access: 'a' }), 'r');
  assert.equal(secretOf({ type: 'oauth', access: 'a' }), 'a');
  assert.equal(secretOf({ type: 'api', key: 'k' }), 'k');
  assert.equal(authChanged({ type: 'oauth', refresh: 'r2', access: 'a' }, { type: 'oauth', refresh: 'r1', access: 'a' }), true);
  assert.equal(authChanged({ type: 'oauth', refresh: 'r1', access: 'a' }, { type: 'oauth', refresh: 'r1', access: 'a' }), false);
  assert.equal(authChanged(undefined, { type: 'oauth', refresh: 'r1' }), true, '登出算变化');
  const providers = [{ id: 'acme', auth, accounts: [
    { key: 'acme', record: { type: 'oauth', refresh: 'r1', access: 'a1', expires: now + 120000 } }, // 60s 后到期
    { key: 'acme#far', record: { type: 'oauth', refresh: 'r2', access: 'a2', expires: now + 3600e3 } },
    { key: 'acme#api', record: { type: 'api', key: 'k', expires: now } },
  ] }];
  let due = dueRenewals(providers, now, new Map());
  assert.deepEqual(due.due.map((d) => d.key), [], '未到期不续');
  assert.equal(due.nextAt, now + 60000);
  due = dueRenewals(providers, now + 60000, new Map());
  assert.deepEqual(due.due.map((d) => d.key), ['acme']);
  // 失败退避：30s 内不再尝试，nextAt 推到失败时间 + 30s
  const failed = new Map([['acme', { secret: 'r1', at: now + 60000, n: 1, gone: false }]]);
  due = dueRenewals(providers, now + 70000, failed);
  assert.deepEqual(due.due.map((d) => d.key), [], '失败后退避中');
  assert.equal(due.nextAt, now + 90000);
  due = dueRenewals(providers, now + 90000, failed);
  assert.deepEqual(due.due.map((d) => d.key), ['acme'], '退避结束后重试');
  // gone（厂商明确拒绝）不再自动续
  due = dueRenewals(providers, now + 10 * 3600e3, new Map([['acme', { secret: 'r1', at: now, n: 1, gone: true }]]));
  assert.deepEqual(due.due.map((d) => d.key), ['acme#far'], 'gone 的账号不再自动续；另一个未到期账号仍参与 nextAt');
  // 凭据换了（重新登录）：退避记录失效，立即按新凭据判断
  due = dueRenewals([{ id: 'acme', auth, accounts: [{ key: 'acme', record: { type: 'oauth', refresh: 'r-new', access: 'a-new', expires: now - 1 } }] }], now, new Map([['acme', { secret: 'r-old', at: now, n: 5, gone: true }]]));
  assert.deepEqual(due.due.map((d) => d.key), ['acme']);
  // keepAlive:false 的插件不进入后台续期排程
  const off = [{ id: 'acme', auth: { refresh: refreshFn, keepAlive: false, refreshLead: 0 }, accounts: [{ key: 'acme', record: { type: 'oauth', refresh: 'r', access: 'a', expires: now - 1 } }] }];
  assert.deepEqual(dueRenewals(off, now, new Map()), { due: [], nextAt: 0 });
}

/* ================= 2. 加载器端到端 ================= */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOADER = path.join(HERE, '..', 'lib', 'magpie', 'loader-host.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuckoo-hooks-compat-'));
const home = path.join(dir, 'home');
const authPath = path.join(dir, 'cuckoo', 'auth.json');
fs.mkdirSync(home, { recursive: true });
fs.mkdirSync(path.dirname(authPath), { recursive: true });

const plugin = path.join(dir, 'fixture-hooks.mjs');
fs.writeFileSync(plugin, [
  'export function AcmeHooksPlugin(input) {',
  '  return {',
  '    config(c) {',
  '      c.provider ??= {};',
  '      c.provider["acme-hooks"] = {',
  '        name: "Acme Hooks", website: "https://acme.test/home", decide: true, searches: true, deferredTools: true, passthrough: false,',
  '        api: "https://api.acme.test/v1", npm: "@ai-sdk/openai-compatible",',
  '        models: {',
  '          "acme-decider": { name: "Decider", decides: true },',
  '          "acme-search": { name: "Search", searches: true, tag: "fast", also: ["@ai-sdk/anthropic", ""] },',
  '          "acme-off": { name: "Off", disabled: true },',
  '        },',
  '      };',
  '      c.provider["acme-plain"] = { name: "Acme Plain", website: "http://insecure.test", api: "https://api.acme.test/v1", npm: "@ai-sdk/openai-compatible", models: {} };',
  '    },',
  '    auth: {',
  '      provider: "acme-hooks",',
  '      refreshLead: 60000,',
  '      keepAlive: true,',
  '      options: [',
  '        { key: "free_only", label: "Free models only", labels: { zh: "仅免费模型" }, description: "Only free", descriptions: { zh: "只看免费" }, confirm: "Turn on?", confirms: { zh: "确定开启？" }, filtersModels: true, default: false },',
  '        { key: "top_opt", label: "Top option", placement: "top", confirm: "Sure?" },',
  '        { key: "bad key", label: "Bad" },',
  '        { key: "free_only", label: "Dup" },',
  '      ],',
  '      methods: [',
  '        { type: "api", label: "API key", authorize: async (inputs) => ({ type: "success", key: "key-" + inputs.uid, metadata: { uid: inputs.uid } }) },',
  '        { type: "oauth", label: "OAuth", authorize: async () => ({ url: "https://acme.test/auth", method: "code", callback: async (code) => ({ type: "success", refresh: "refresh-" + code, access: "access-" + code, expires: code.startsWith("due") ? Date.now() - 1000 : Date.now() + 3600e3, accountId: "oauth-" + code, failRefresh: code.includes("gone") ? "gone" : (code.includes("temp") ? "temp" : "") }) }) },',
  '      ],',
  '      async refresh(auth) {',
  '        if (auth.failRefresh === "gone") throw Object.assign(new Error("session expired"), { signIn: "expired" });',
  '        if (auth.failRefresh === "temp") throw new Error("network down");',
  '        return { access: "access-renewed", refresh: "refresh-renewed", expires: Date.now() + 3600e3 };',
  '      },',
  '      async usage(getAuth) {',
  '        const auth = await getAuth();',
  '        return { plan: "Pro", user: auth.accountId || auth.key || "u", actions: [',
  '          { id: "claim", label: "Claim credits", confirm: "Open claim page?", labels: { zh: "领取积分" }, confirms: { zh: "打开领取页？" } },',
  '          { id: "BAD ID", label: "nope" },',
  '          { id: "claim", label: "dup" },',
  '          { id: "a2", label: "Second" }, { id: "a3", label: "Third" }, { id: "a4", label: "Fourth" }, { id: "a5", label: "Fifth" },',
  '        ] };',
  '      },',
  '      async action(getAuth, provider, { id }) {',
  '        const auth = await getAuth();',
  '        if (id === "claim") return { message: "Claimed " + (auth.accountId || auth.key), messages: { zh: "已领取" }, url: "https://acme.test/claim" };',
  '        if (id === "a2") return { message: "Insecure", url: "http://insecure.test/x" };',
  '        if (id === "a3") return { message: "Script", url: "javascript:alert(1)" };',
  '        if (id === "a4") {',
  '          const locked = await input.client.auth.lock({ path: { id: provider.id } }, async (stored) => {',
  '            await input.client.auth.set({ path: { id: provider.id }, body: { ...stored, access: "locked-access" } });',
  '            return stored ? (stored.access || stored.key) : "none";',
  '          });',
  '          return { message: "locked:" + locked.data };',
  '        }',
  '        return { message: "Did " + id };',
  '      },',
  '      async calls(getAuth, provider, { since, own }) {',
  '        return { calls: [',
  '          { rid: "r1", t: 1700000000000, model: "acme-decider", in: 10, out: 5, cache_read: 2, cache_write: 1, cost: 0.01, session: "s1", own: own === true },',
  '          { rid: "", t: 1700000000000 }, { rid: "r2", t: 0 },',
  '        ] };',
  '      },',
  '      importFrom: "Choose an Acme export file",',
  '      importFroms: { zh: "选择 Acme 导出文件", "zh-TW": "選擇 Acme 匯出檔" },',
  '      async import(texts) {',
  '        const out = [];',
  '        for (const text of texts) {',
  '          if (text === "bad") out.push({ type: "failed", error: "not an acme export", accountId: "bad-user" });',
  '          else out.push({ type: "success", key: "imported-" + text.trim(), metadata: { uid: "imported-" + text.trim() }, accountId: "imported-" + text.trim() });',
  '        }',
  '        return out;',
  '      },',
  '      async checkin(getAuth) {',
  '        const auth = await getAuth();',
  '        const uid = auth.metadata && auth.metadata.uid;',
  '        if (uid === "need-action") return { outcome: "action_required", message: "Pick a billing account at vendor.test", signIn: "kept" };',
  '        if (uid === "weird") return { outcome: "wat", message: "huh" };',
  '        return { outcome: "claimed", credit: 10, streak: 2 };',
  '      },',
  '    },',
  '    provider: {',
  '      id: "acme-hooks",',
  '      async models(info, { auth }) {',
  '        return {',
  '          "acme-live": { name: "Acme Live", api: { id: "acme-live", url: "https://api.acme.test/v1", npm: "@ai-sdk/openai-compatible" }, decides: true, searches: true, searchTool: true, tag: "beta", also: ["@ai-sdk/anthropic"], former: ["acme-old", "acme-live"] },',
  '        };',
  '      },',
  '    },',
  '  };',
  '}',
  'export function AcmePlainAuthPlugin() {',
  '  return { config(c) { c.provider ??= {}; c.provider["acme-plain"] = { name: "Acme Plain", website: "http://insecure.test", api: "https://api.acme.test/v1", npm: "@ai-sdk/openai-compatible", models: {} }; }, auth: { provider: "acme-plain", methods: [] } };',
  '}',
  'export function AcmeNoKeepAlivePlugin() {',
  '  return {',
  '    config(c) { c.provider ??= {}; c.provider["acme-nokeep"] = { name: "Acme NoKeep", api: "https://api.acme.test/v1", npm: "@ai-sdk/openai-compatible", models: {} }; },',
  '    auth: {',
  '      provider: "acme-nokeep", keepAlive: false, refreshLead: 0,',
  '      methods: [{ type: "oauth", label: "OAuth", authorize: async () => ({ url: "https://acme.test/auth", method: "code", callback: async (code) => ({ type: "success", refresh: "refresh-" + code, access: "access-" + code, expires: Date.now() - 1000, accountId: "nokeep-" + code }) }) }],',
  '      async refresh() { return { access: "should-not-renew", refresh: "should-not-renew", expires: Date.now() + 3600e3 }; },',
  '      async usage() { return { plan: "Free" }; },',
  '    },',
  '  };',
  '}',
].join('\n'));

const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: '', HOMEDRIVE: path.parse(home).root.replace(/\\$/, ''), HOMEPATH: home.slice(path.parse(home).root.length - 1) };
const child = spawn(process.execPath, [LOADER], { cwd: HERE, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
let buf = ''; let nextId = 1;
const pending = new Map();
const events = [];
const ready = new Promise((resolve, reject) => {
  child.once('error', reject);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk; let pos;
    while ((pos = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, pos); buf = buf.slice(pos + 1); if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.event === 'ready') { resolve(); continue; }
      if (msg.event) { events.push(msg); continue; }
      if (msg.id && pending.has(msg.id)) { const p = pending.get(msg.id); pending.delete(msg.id); if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result); }
    }
  });
});
const request = (method, params) => new Promise((resolve, reject) => { const id = nextId++; pending.set(id, { resolve, reject }); child.stdin.write(JSON.stringify({ id, method, params }) + '\n'); });
const stop = () => new Promise((resolve) => { if (child.exitCode !== null) return resolve(); child.once('exit', resolve); child.stdin.end(); setTimeout(() => { try { child.kill(); } catch (_) {} resolve(); }, 2500).unref(); });
const readAuthFile = () => JSON.parse(fs.readFileSync(authPath, 'utf8'));

try {
  await ready;
  const loaded = await request('load', { authPath, directory: dir, plugins: [{ spec: 'fixture-hooks', target: plugin, options: {} }] });
  assert.ok(loaded.results.every((r) => r.ok), '合成插件应加载成功: ' + JSON.stringify(loaded.results));
  const providers = await request('providers', {});
  const p = providers.find((x) => x.id === 'acme-hooks');
  assert.ok(p, '应加载 acme-hooks provider');
  // provider 级字段
  assert.equal(p.website, 'https://acme.test/home');
  assert.equal(p.decide, true);
  assert.equal(p.searches, true);
  assert.equal(p.deferredTools, true);
  assert.equal(p.passthrough, false);
  const plain = providers.find((x) => x.id === 'acme-plain');
  assert.equal(plain.website, '', '非 https 的 website 不透传');
  assert.equal(plain.decide, false);
  // config 模型高级字段 + disabled 跳过
  assert.equal(p.configModels['acme-decider'].decides, true);
  assert.equal(p.configModels['acme-search'].searches, true);
  assert.equal(p.configModels['acme-search'].tag, 'fast');
  assert.deepEqual(p.configModels['acme-search'].also, ['@ai-sdk/anthropic']);
  assert.equal('acme-off' in p.configModels, false, 'config 里 disabled 的模型不列出');
  // options：confirms/filtersModels/placement 透传
  assert.deepEqual(p.options.map((o) => o.key), ['free_only', 'top_opt']);
  assert.equal(p.options[0].filtersModels, true);
  assert.equal(p.options[0].confirm, 'Turn on?');
  assert.deepEqual(p.options[0].confirms, { zh: '确定开启？' });
  assert.deepEqual(p.options[0].labels, { zh: '仅免费模型' });
  assert.deepEqual(p.options[0].descriptions, { zh: '只看免费' });
  assert.equal(p.options[1].placement, 'top');
  // 能力标记
  assert.equal(p.actions, true);
  assert.equal(p.calls, true);
  assert.equal(p.importable, true);
  assert.equal(p.importFrom, 'Choose an Acme export file');
  assert.deepEqual(p.importFroms, { zh: '选择 Acme 导出文件', 'zh-TW': '選擇 Acme 匯出檔' });
  assert.equal(p.renews, true);
  assert.equal(p.renewLead, 60000);
  const nk = providers.find((x) => x.id === 'acme-nokeep');
  assert.equal(nk.renews, false, 'keepAlive:false 的插件 renews=false');
  assert.equal(nk.actions, false);
  assert.equal(nk.calls, false);
  assert.notEqual(nk.importable, true, '没有 auth.import 时不标 importable');
  // provider.models 的模型高级字段
  const a1 = await request('apiKey', { provider: 'acme-hooks', method: 0, inputs: { key: 'ignored', uid: 'u1' } });
  assert.equal(a1.ok, true);
  assert.equal(a1.account, 'acme-hooks');
  const listed = await request('models', { provider: 'acme-hooks', account: 'acme-hooks' });
  assert.equal(listed.ok, true);
  assert.equal(listed.models['acme-live'].decides, true);
  assert.equal(listed.models['acme-live'].searches, true);
  assert.equal(listed.models['acme-live'].searchTool, true);
  assert.equal(listed.models['acme-live'].tag, 'beta');
  assert.deepEqual(listed.models['acme-live'].also, ['@ai-sdk/anthropic']);
  assert.deepEqual(listed.models['acme-live'].former, ['acme-old'], 'former 排除自身 id');

  // auth.action：先读 usage 拿按钮清单；只允许声明过的 id；https url 透传；本地化消息。
  const act1 = await request('action', { provider: 'acme-hooks', account: 'acme-hooks', id: 'claim' });
  assert.equal(act1.ok, true, JSON.stringify(act1));
  assert.equal(act1.message, 'Claimed key-u1');
  assert.deepEqual(act1.messages, { zh: '已领取' });
  assert.equal(act1.url, 'https://acme.test/claim');
  const actBad = await request('action', { provider: 'acme-hooks', account: 'acme-hooks', id: 'not-declared' });
  assert.equal(actBad.ok, false, '未在最近一次 usage 里声明的按钮 id 不能执行');
  const actBadId = await request('action', { provider: 'acme-hooks', account: 'acme-hooks', id: 'BAD ID' });
  assert.equal(actBadId.ok, false);
  const act2 = await request('action', { provider: 'acme-hooks', account: 'acme-hooks', id: 'a2' });
  assert.equal(act2.ok, true);
  assert.equal(act2.url, '', 'http url 不透传');
  const act3 = await request('action', { provider: 'acme-hooks', account: 'acme-hooks', id: 'a3' });
  assert.equal(act3.url, '', 'javascript: url 不透传');
  const actLock = await request('action', { provider: 'acme-hooks', account: 'acme-hooks', id: 'a4' });
  assert.equal(actLock.ok, true, JSON.stringify(actLock));
  assert.equal(actLock.message, 'locked:key-u1', 'client.auth.lock 把当前凭据交给 fn，fn 里 auth.set 的结果落盘');
  assert.equal(readAuthFile()['acme-hooks'].access, 'locked-access');
  // 没有 auth.action 的 provider
  const actNone = await request('action', { provider: 'acme-nokeep', account: 'acme-nokeep', id: 'claim' });
  assert.equal(actNone.ok, false);
  // usage 归一化带 actions（含本地化）
  const u1 = await request('usage', { provider: 'acme-hooks', account: 'acme-hooks' });
  assert.equal(u1.ok, true);
  assert.deepEqual(u1.usage.actions.map((a) => a.id), ['claim', 'a2', 'a3', 'a4']);
  assert.deepEqual(u1.usage.actions[0].labels, { zh: '领取积分' });
  assert.deepEqual(u1.usage.actions[0].confirms, { zh: '打开领取页？' });
  assert.equal(u1.usage.actions[0].confirm, 'Open claim page?');

  // auth.calls：own 恒为 true；无 rid / 无 t 的丢掉
  const calls = await request('calls', { provider: 'acme-hooks', account: 'acme-hooks', since: 123 });
  assert.equal(calls.ok, true);
  assert.equal(calls.calls.length, 1);
  assert.equal(calls.calls[0].rid, 'r1');
  assert.equal(calls.calls[0].own, true);
  const callsNone = await request('calls', { provider: 'acme-nokeep', account: 'acme-nokeep' });
  assert.equal(callsNone.ok, false);

  // auth.import：success 保存为账号（重复导入覆盖更新，不新增），failed 带原因；未知 provider 报错
  const imp = await request('import', { provider: 'acme-hooks', texts: ['  one  ', 'bad', 'two'] });
  assert.equal(imp.ok, true, JSON.stringify(imp));
  assert.equal(imp.results.length, 3);
  assert.deepEqual(imp.results.map((x) => x.status), ['added', 'failed', 'added']);
  assert.equal(imp.results[1].user, 'bad-user');
  assert.match(imp.results[1].error, /not an acme export/);
  assert.equal(imp.results[0].user, 'imported-one');
  const afterImp = readAuthFile();
  assert.equal(afterImp[imp.results[0].account].key, 'imported-one');
  assert.equal(afterImp[imp.results[2].account].key, 'imported-two');
  const imp2 = await request('import', { provider: 'acme-hooks', texts: ['one'] });
  assert.equal(imp2.results[0].status, 'updated', '同一账号再次导入是更新而不是新增');
  assert.equal(Object.keys(readAuthFile()).filter((k) => k === 'acme-hooks' || k.startsWith('acme-hooks#')).length, 3, '3 个账号（u1 + one + two）；再次导入 one 是更新不新增');
  const impNone = await request('import', { provider: 'acme-nokeep', texts: ['x'] });
  assert.equal(impNone.ok, false);

  // checkin：action_required 保留；未知 outcome 归为 failed 并带原因；signIn 事件
  const a2 = await request('apiKey', { provider: 'acme-hooks', method: 0, inputs: { key: 'ignored', uid: 'need-action' } });
  assert.equal(a2.ok, true);
  const a3 = await request('apiKey', { provider: 'acme-hooks', method: 0, inputs: { key: 'ignored', uid: 'weird' } });
  assert.equal(a3.ok, true);
  const ck = await request('checkin', { provider: 'acme-hooks', account: a2.account });
  assert.equal(ck.ok, true);
  assert.equal(ck.outcome, 'action_required');
  assert.equal(ck.message, 'Pick a billing account at vendor.test');
  assert.equal(ck.signIn, 'kept');
  assert.ok(events.some((e) => e.event === 'signIn' && e.said === 'kept' && e.account === a2.account), 'checkin 的 signIn 结果发事件');
  const ckWeird = await request('checkin', { provider: 'acme-hooks', account: a3.account });
  assert.equal(ckWeird.outcome, 'failed');
  assert.match(ckWeird.message, /the plugin answered "wat": huh/);
  const ckOk = await request('checkin', { provider: 'acme-hooks', account: 'acme-hooks' });
  assert.equal(ckOk.outcome, 'claimed');
  assert.equal(ckOk.credit, 10);
  assert.equal(ckOk.streak, 2);

  // 后台续期：登录一个已到期（due）的 oauth 账号 → keepSignedIn 续期并写回凭据；发 signIn: renewed 事件
  const au = await request('authorize', { provider: 'acme-hooks', method: 1, inputs: {} });
  assert.equal(au.ok, true, JSON.stringify(au));
  const cb = await request('callback', { session: au.session, code: 'due' });
  assert.equal(cb.ok, true, JSON.stringify(cb));
  const dueKey = cb.account;
  assert.equal(readAuthFile()[dueKey].refresh, 'refresh-due');
  const ks = await request('keepSignedIn', { provider: 'acme-hooks', account: dueKey });
  assert.equal(ks.due, true, JSON.stringify(ks));
  assert.equal(ks.renewed, true, JSON.stringify(ks));
  assert.equal(readAuthFile()[dueKey].refresh, 'refresh-renewed');
  assert.equal(readAuthFile()[dueKey].access, 'access-renewed');
  assert.ok(events.some((e) => e.event === 'signIn' && e.said === 'renewed' && e.account === dueKey));
  const ks2 = await request('keepSignedIn', { provider: 'acme-hooks', account: dueKey });
  assert.equal(ks2.due, false, '续期后不再到期');
  // 未到期账号：due false，不调 refresh
  const au2 = await request('authorize', { provider: 'acme-hooks', method: 1, inputs: {} });
  const cb2 = await request('callback', { session: au2.session, code: 'far' });
  const farKey = cb2.account;
  const ksFar = await request('keepSignedIn', { provider: 'acme-hooks', account: farKey });
  assert.equal(ksFar.due, false);
  assert.equal(readAuthFile()[farKey].refresh, 'refresh-far');
  // 续期失败（临时错误）：返回 due true / renewed false / error，凭据不变；连续失败后因退避 waiting=true
  const au3 = await request('authorize', { provider: 'acme-hooks', method: 1, inputs: {} });
  const cb3 = await request('callback', { session: au3.session, code: 'due-temp' });
  const tempKey = cb3.account;
  const ksTemp = await request('keepSignedIn', { provider: 'acme-hooks', account: tempKey });
  assert.equal(ksTemp.due, true, JSON.stringify(ksTemp));
  assert.equal(ksTemp.renewed, false);
  assert.match(ksTemp.error, /network down/);
  assert.equal(readAuthFile()[tempKey].refresh, 'refresh-due-temp', '失败不改凭据');
  const ksTemp2 = await request('keepSignedIn', { provider: 'acme-hooks', account: tempKey });
  assert.equal(ksTemp2.due, true);
  assert.equal(ksTemp2.renewed, false);
  assert.equal(ksTemp2.waiting, true, '退避期内不再真正续期，waiting=true');
  // 厂商明确拒绝（signIn: expired）：gone=true，不再自动续
  const au4 = await request('authorize', { provider: 'acme-hooks', method: 1, inputs: {} });
  const cb4 = await request('callback', { session: au4.session, code: 'due-gone' });
  const goneKey = cb4.account;
  const ksGone = await request('keepSignedIn', { provider: 'acme-hooks', account: goneKey });
  assert.equal(ksGone.due, true);
  assert.equal(ksGone.renewed, false);
  assert.equal(ksGone.gone, true, JSON.stringify(ksGone));
  assert.ok(events.some((e) => e.event === 'signIn' && e.said === 'expired' && e.account === goneKey));
  const ksGone2 = await request('keepSignedIn', { provider: 'acme-hooks', account: goneKey });
  assert.equal(ksGone2.renewed, false);
  assert.equal(readAuthFile()[goneKey].refresh, 'refresh-due-gone');
  // fresh：到期账号在 usage 前先续期（usage 里 getAuth 读到续期后的凭据）
  const au5 = await request('authorize', { provider: 'acme-hooks', method: 1, inputs: {} });
  const cb5 = await request('callback', { session: au5.session, code: 'due-usage' });
  const freshKey = cb5.account;
  const uFresh = await request('usage', { provider: 'acme-hooks', account: freshKey });
  assert.equal(uFresh.ok, true, JSON.stringify(uFresh));
  assert.equal(uFresh.usage.user, 'oauth-due-usage', 'usage 前已续期，凭据不变（accountId 保留）');
  assert.equal(readAuthFile()[freshKey].refresh, 'refresh-renewed', 'usage 前 fresh 已续期并写回');
  // keepAlive:false：renews=false，keepSignedIn 不续期
  const au6 = await request('authorize', { provider: 'acme-nokeep', method: 0, inputs: {} });
  const cb6 = await request('callback', { session: au6.session, code: 'due' });
  const nkKey = cb6.account;
  const ksNk = await request('keepSignedIn', { provider: 'acme-nokeep', account: nkKey });
  assert.equal(ksNk.due, false, 'keepAlive:false 不后台续期');
  assert.equal(readAuthFile()[nkKey].refresh, 'refresh-due', '凭据未被改动');
} finally {
  await stop();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
}
console.log('magpie hooks compat tests passed');