/**
 * Magpie 插件高级 hook / 协议约定的纯逻辑归一化（见 docs/requirements/261229-h00k5x-magpie-hooks-compat.md）。
 *
 * 单独抽成模块的原因：loader-host.js 是子进程入口，一 import 就会挂 stdin 监听；
 * service.js 依赖 host 子进程。把「插件返回什么就按 magpie 约定归一化成什么」的规则放这里，
 * 可被 loader-host.js、service.js 与测试直接导入，不访问网络、不写盘。
 *
 * 通用性：全部按 magpie host.js / plugins.go 的字段约定处理，不认插件名、包名、provider id。
 */

const ACTION_ID = /^[a-z0-9_-]{1,40}$/;
const MAX_ACTIONS = 4;
const MAX_LANGUAGES = 16;
const MAX_OPTIONS = 16;
const OPTION_KEY = /^[a-z0-9_-]{1,40}$/;
const RENEW_LEAD = 5 * 60 * 1000;
const RENEW_LEAD_MOST = 24 * 3600 * 1000;

/** 插件给的字符串按 magpie 的 shown() 裁剪：非字符串或空串给 ""。 */
export function shown(value, max) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/**
 * magpie 的 inLanguages(m, n)：按语言代码收录同一句话的其他语言版本（{ zh, 'zh-TW', ja, ... }）。
 * 每个值 trim 后最多 n 字符；语言代码 trim 后 1..16 字符；最多 16 种语言；空值丢掉；没有有效项返回 undefined。
 */
export function inLanguages(map, max) {
  if (!map || typeof map !== "object" || Array.isArray(map)) return undefined;
  let out;
  for (const [key, value] of Object.entries(map)) {
    const lang = String(key).trim();
    const said = shown(value, max);
    if (!lang || lang.length > 16 || !said) continue;
    if (!out) out = {};
    if (Object.keys(out).length >= MAX_LANGUAGES) break;
    out[lang] = said;
  }
  return out;
}

/**
 * magpie 的 cardActions 归一化（host.js actionsOf）：auth.usage 可返回
 *   actions: [{ id ([a-z0-9_-]{1,40}), label, confirm?, labels?, confirms? }]
 * 只有插件实现了 auth.action 时才保留；最多 4 个，id 重复的丢掉，label 40 字、confirm 300 字；
 * labels / confirms 是其他语言版本（同 inLanguages）。
 */
export function normalizeActions(rawActions, hasActionHook) {
  const out = [];
  if (hasActionHook !== true || !Array.isArray(rawActions)) return out;
  for (const x of rawActions) {
    if (out.length >= MAX_ACTIONS) break;
    if (!x || typeof x !== "object") continue;
    const id = typeof x.id === "string" ? x.id : "";
    const label = shown(x.label, 40);
    if (!ACTION_ID.test(id) || !label || out.some((o) => o.id === id)) continue;
    const labels = inLanguages(x.labels, 40);
    const confirms = inLanguages(x.confirms, 300);
    const confirm = shown(x.confirm, 300);
    out.push({ id, label, confirm, ...(labels ? { labels } : {}), ...(confirms ? { confirms } : {}) });
  }
  return out;
}

/** 卡片动作按钮的展示文字/确认问句：插件给了当前语言就用它，否则回退插件给的默认英文。 */
export function actionText(action, field, locale = "zh") {
  if (!action || typeof action !== "object") return "";
  const map = field === "confirm" ? action.confirms : action.labels;
  const fallback = field === "confirm" ? action.confirm : action.label;
  const base = String(locale || "zh").split("-")[0];
  if (map && typeof map === "object") {
    const exact = map[locale];
    if (typeof exact === "string" && exact.trim()) return exact.trim();
    const loose = map[base];
    if (typeof loose === "string" && loose.trim()) return loose.trim();
  }
  return typeof fallback === "string" ? fallback : "";
}

/**
 * auth.action 的返回归一化（host.js actionOf）：{ message?, messages?, url? }。
 * 只有 https: 的 url 才透传（magpie 约定：插件给的付款/领取页由浏览器打开，不在这里发请求）。
 */
export function normalizeActionResult(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  let url = "";
  try {
    if (typeof r.url === "string" && r.url) {
      const u = new URL(r.url);
      if (u.protocol === "https:" && u.hostname) url = u.href;
    }
  } catch (_) { /* 非法 URL 不透传 */ }
  const messages = inLanguages(r.messages, 300);
  return {
    message: typeof r.message === "string" ? r.message.slice(0, 300) : "",
    ...(messages ? { messages } : {}),
    url,
  };
}

/**
 * auth.options 归一化（host.js optionsOf）：{key,label,description?,default?,confirm?,labels?,descriptions?,confirms?,filtersModels?,placement?}。
 * key 必须匹配 [a-z0-9_-]{1,40}、label 非空；同 key 只留第一个；最多 16 个；
 * label 60 字、description/confirm 300 字；labels/descriptions/confirms 走 inLanguages；
 * filtersModels 只有 true 才算；placement 只认 "top"（其余当未指定）。
 */
export function normalizeOptions(auth) {
  const out = [];
  if (!auth || !Array.isArray(auth.options)) return out;
  for (const o of auth.options) {
    if (out.length >= MAX_OPTIONS) break;
    if (!o || typeof o !== "object" || typeof o.key !== "string" || !OPTION_KEY.test(o.key)) continue;
    if (out.some((x) => x.key === o.key)) continue;
    const label = shown(o.label, 60);
    if (!label) continue;
    out.push({
      key: o.key,
      label,
      description: shown(o.description, 300),
      default: o.default === true,
      confirm: shown(o.confirm, 300),
      labels: inLanguages(o.labels, 60),
      descriptions: inLanguages(o.descriptions, 300),
      confirms: inLanguages(o.confirms, 300),
      filtersModels: o.filtersModels === true,
      placement: o.placement === "top" ? "top" : undefined,
    });
  }
  return out;
}

/** 选项的展示文案：labels/descriptions/confirms 按界面语言取，回退默认字段。 */
export function optionText(option, field, locale = "zh") {
  if (!option || typeof option !== "object") return "";
  const map = field === "label" ? option.labels : field === "description" ? option.descriptions : option.confirms;
  const fallback = field === "label" ? option.label : field === "description" ? option.description : option.confirm;
  const base = String(locale || "zh").split("-")[0];
  if (map && typeof map === "object") {
    const exact = map[locale];
    if (typeof exact === "string" && exact.trim()) return exact.trim();
    const loose = map[base];
    if (typeof loose === "string" && loose.trim()) return loose.trim();
  }
  return typeof fallback === "string" ? fallback : "";
}

/**
 * auth.checkin 的 outcome 集合（magpie checkinOutcomes）。
 * action_required：需要用户到厂商页面手动处理（选账单账号/同意条款等），插件永远不代做；
 * message 说明要做什么、去哪里；magpie 当天不再自动重试，用户手动点「立即签到」才再问。
 */
export const CHECKIN_OUTCOMES = ["claimed", "done", "ineligible", "inactive", "captcha", "action_required", "failed"];

/** 只保留 checkin 返回值里已知且合法的字段；未知 outcome 归为 failed 并带上原因（与 magpie 一致）。 */
export function normalizeCheckinResult(raw) {
  const w = raw && typeof raw === "object" ? raw : {};
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : 0);
  const t = typeof w.until === "number" ? w.until : typeof w.until === "string" ? Date.parse(w.until) : NaN;
  const until = Number.isFinite(t) && t > 0 ? new Date(t).toISOString() : "";
  const message = typeof w.message === "string" ? w.message.slice(0, 300) : "";
  if (!CHECKIN_OUTCOMES.includes(w.outcome)) {
    const said = w.outcome === undefined || w.outcome === null ? "no outcome" : JSON.stringify(w.outcome);
    return { outcome: "failed", credit: 0, streak: 0, message: message ? "the plugin answered " + said + ": " + message : "the plugin answered " + said, until, signIn: "" };
  }
  return {
    outcome: w.outcome,
    credit: num(w.credit),
    streak: Math.round(num(w.streak)),
    message,
    until,
    signIn: ["expired", "kept", "renewed"].includes(w.signIn) ? w.signIn : "",
  };
}

/**
 * auth.calls 返回归一化（host.js callsOf）：
 *   { calls: [{ rid, t, model, in, out, cache_read, cache_write, cost?, session?, own? }] }
 * rid 非空且 t > 0 才保留；计数非负取整；cost 只认非负有限数，否则 null；own 只有 true 才算。
 */
export function normalizeCallsResult(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const text = (v) => (typeof v === "string" ? v : "");
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : 0);
  return {
    calls: (Array.isArray(r.calls) ? r.calls : [])
      .filter((c) => c && typeof c === "object" && text(c.rid) && num(c.t) > 0)
      .map((c) => ({
        rid: text(c.rid),
        t: Math.round(num(c.t)),
        model: text(c.model),
        in: Math.round(num(c.in)),
        out: Math.round(num(c.out)),
        cache_read: Math.round(num(c.cache_read)),
        cache_write: Math.round(num(c.cache_write)),
        cost: typeof c.cost === "number" && Number.isFinite(c.cost) && c.cost >= 0 ? c.cost : null,
        session: text(c.session),
        own: c.own === true,
      })),
  };
}

/** auth.import 返回归一化：单个结果或数组，最多 100 个；只区分 success / failed，其余按 failed。 */
export function normalizeImportResults(raw) {
  const list = (Array.isArray(raw) ? raw : raw ? [raw] : []).slice(0, 100);
  return list.map((r) => (r && typeof r === "object" ? r : { type: "failed", error: "invalid result" }));
}

/**
 * provider 级配置字段（magpie host.js info()）：
 *  - website：插件 config 给的站点，只认绝对 https URL（同 websiteOf）；
 *  - decide：provider 提供决策 API（System One，插件 fetch 的 base/systemone）；
 *  - searches：上游自己会回答 web_search 工具；
 *  - deferredTools：上游 Anthropic API 接受 Claude Code 的 deferred tools（defer_loading / tool_reference）；
 *  - passthrough：原样转发 agent 请求（magpie 约定，cuckoo 不启用，只保留字段供 UI/后续使用）。
 */
export function websiteOf(value) {
  const s = typeof value === "string" ? value.trim() : "";
  try {
    const u = new URL(s);
    return u.protocol === "https:" && u.hostname ? u.href : "";
  } catch (_) { return ""; }
}

export function providerFlagsOf(cfg) {
  const c = cfg && typeof cfg === "object" ? cfg : {};
  return {
    website: websiteOf(c.website),
    decide: c.decide === true,
    searches: c.searches === true,
    deferredTools: c.deferredTools === true,
    passthrough: c.passthrough === true,
  };
}

/**
 * 模型级 magpie 字段（host.js info() 的 cfg.models 合并与 infoOf 输出）：
 *  - decides / searches / searchTool / tag / also / former / serviceTiers；
 *  - free / rate / rateWas（已有）；
 *  - disabled：config 里被禁用的模型不出现（magpie info() 末尾 delete out.models[k]）。
 * 未知字段不参与路由也不报错；缺失的字段返回 undefined，不占序列化体积。
 */
export function modelExtrasOf(m) {
  const src = m && typeof m === "object" ? m : {};
  const out = {};
  if (typeof src.decides === "boolean") out.decides = src.decides;
  if (typeof src.searches === "boolean") out.searches = src.searches;
  if (typeof src.searchTool === "boolean") out.searchTool = src.searchTool;
  const tag = shown(src.tag, 40);
  if (tag) out.tag = tag;
  if (Array.isArray(src.also)) {
    const also = src.also.filter((x) => typeof x === "string" && x !== "");
    if (also.length) out.also = also;
  }
  if (Array.isArray(src.former)) {
    const former = src.former.filter((x) => typeof x === "string" && x !== "" && x !== src.id);
    if (former.length) out.former = former;
  }
  if (Array.isArray(src.serviceTiers)) {
    const tiers = src.serviceTiers.filter((x) => typeof x === "string" && x !== "");
    if (tiers.length) out.serviceTiers = tiers;
  }
  return out;
}

/* ---------- 后台主动续期（auth.refresh / keepAlive / refreshLead，magpie keepSignedIn） ---------- */

/** auth.refreshLead：毫秒，0..24h；未给或非法时用默认 5 分钟（magpie leadOf）。 */
export function refreshLeadOf(auth) {
  const v = auth && auth.refreshLead;
  return Number.isFinite(v) && v >= 0 ? Math.min(v, RENEW_LEAD_MOST) : RENEW_LEAD;
}

/** 插件是否把续期交给宿主在后台做（magpie keepsAlive）：有 auth.refresh 且 keepAlive !== false。 */
export function keepsAlive(auth) {
  return !!auth && typeof auth.refresh === "function" && auth.keepAlive !== false;
}

/**
 * 某个 OAuth 账号何时该续期（magpie renewAt）：毫秒时间戳；0 表示永不（非 oauth、无 expires、
 * 插件没有 auth.refresh）。expires 必须是正数；到期前 refreshLead 毫秒开始续期。
 */
export function renewAtOf(auth, stored) {
  if (!auth || typeof auth.refresh !== "function" || !stored || stored.type !== "oauth") return 0;
  const exp = Number(stored.expires);
  return Number.isFinite(exp) && exp > 0 ? Math.max(1, exp - refreshLeadOf(auth)) : 0;
}

/**
 * 续期失败后的退避（magpie retryAfter）：连续失败 n 次后等 min(30s * 2^(n-1), 30min)。
 * 只作用于同一个凭据（secret 相同）；换新登录或凭据已变就重新开始。
 */
export function retryAfter(n) {
  return Math.min(30 * 1000 * Math.pow(2, Math.max(0, Math.min(n, 20) - 1)), 30 * 60 * 1000);
}

/** 凭据的「秘密」：oauth 用 refresh（没有则 access），api 用 key（同 magpie secretOf）。 */
export function secretOf(record) {
  if (!record || typeof record !== "object") return "";
  return record.type === "oauth" ? (record.refresh || record.access || "") : (record.key || "");
}

/** 两次读取的凭据是否不同（被续期/重登/登出）；同 magpie changed。 */
export function authChanged(now, was) {
  return !now || secretOf(now) !== secretOf(was) || now.access !== was.access;
}

/**
 * 算出下一批该续期的账号与最近到期时间（纯函数，供 service 的受管计时器排程；不访问网络）。
 * providers: [{ id, auth, accounts: [{ key, record }] }]（只传 keepsAlive 的 provider）；
 * now 毫秒；failed: Map<key, { secret, at, n, gone }>；
 * 返回 { due: [{ provider, key, record }], nextAt: 毫秒时间戳（0 表示没有要续期的） }。
 * 规则（对齐 magpie KeepPluginsSignedIn）：
 *  - 只对 keepsAlive 的 provider 的 oauth 账号、有 expires 的；
 *  - 到期时间 = expires - refreshLead；
 *  - 上次失败且 secret 未变：gone（插件说 expired）不再试；否则等 retryAfter(n) 后才再试；
 *  - 到期的进 due，没到期但会到期的参与 nextAt（取最小），service 用它决定下一次唤醒时间。
 */
export function dueRenewals(providers, now, failed) {
  const due = [];
  let nextAt = 0;
  for (const p of providers || []) {
    if (!p || !keepsAlive(p.auth)) continue;
    for (const a of p.accounts || []) {
      const record = a && a.record;
      if (!record) continue;
      const at = renewAtOf(p.auth, record);
      if (!at) continue;
      const f = failed && failed.get ? failed.get(a.key) : null;
      const secret = secretOf(record);
      const same = !!(f && f.secret === secret);
      if (same && f.gone) continue;
      if (at > now) {
        const hold = same ? f.at + retryAfter(f.n || 1) : 0;
        const when = Math.max(at, hold);
        if (!nextAt || when < nextAt) nextAt = when;
        continue;
      }
      if (same && now - f.at < retryAfter(f.n || 1)) {
        const when = f.at + retryAfter(f.n || 1);
        if (!nextAt || when < nextAt) nextAt = when;
        continue;
      }
      due.push({ provider: p.id, key: a.key, record });
    }
  }
  return { due, nextAt };
}

export { ACTION_ID, MAX_ACTIONS, MAX_OPTIONS, RENEW_LEAD, RENEW_LEAD_MOST };
