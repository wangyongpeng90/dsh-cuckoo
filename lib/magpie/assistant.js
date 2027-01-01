/**
 * Magpie AI assistant surface for dsh-cuckoo (M1 + M2 + M3).
 *
 * 提供：
 *  - magpie_* 工具（只读、写操作直接执行、登录引导）；工具不常驻，只注册到被 arm 的会话作用域
 *  - /cuckoo 斜杠命令
 *
 * 写操作在参数校验通过后直接调用 MagpieService 对应方法并立即生效（仅在用户明确要求时调用），
 * 不再有预览、确认令牌或二次确认；参数非法/未知 provider/未知模型 id 等在调用前返回 { ok:false, error }。
 * 登录工具直接调用 MagpieService 的 loginNext / loginAuthorize / loginApiKey / loginCallback /
 * loginResult / loginCancel，不经管理页路由；OAuth 授权链接由 AI 以 Markdown 链接发给用户，
 * DSH 默认在右侧栏浏览器打开（linkOpening=sidebar）。密码与 API Key 方式只返回 manual_required，
 * 不在对话里收集凭据。
 * 不自动跳转页面：没有 magpie_open / ui-nav 信号；需要用户去管理页时，AI 或 /cuckoo 只返回操作路径，
 * 由用户自己决定是否打开。见 docs/requirements/270101-vn587t-magpie-ai-guide.md。
 */
import { readGuide, guidePath } from "./guide.js";
import { parseQuotaLimit, DEFAULT_QUOTA_LIMIT } from "./quota-limit.js";
import { getMagpieService } from "./service.js";

const ROUTING_LABELS = {
  quota: "额度优先（quota）",
  drain: "用尽再换（drain）",
  rotate: "轮询（rotate）",
  order: "按账号拆路由（order）",
};

function nowMs() {
  return Date.now();
}

function errorText(error) {
  return String(error && error.message ? error.message : error);
}

function providerLabel(p) {
  return (p && (p.displayName || p.name || p.id)) || "";
}

function findProvider(svc, id) {
  const status = svc.status();
  const providers = status.providers || [];
  const provider = providers.find((p) => p && p.id === id);
  if (provider) return { status, provider };
  return {
    status,
    error: "没有这个 provider：" + id + "。可用的 provider：" + (providers.map((p) => p.id + "（" + providerLabel(p) + "）").join("、") || "无"),
  };
}

function findInstalled(svc, name) {
  const installed = svc.status().installed || [];
  const entry = installed.find((p) => p && p.name === name);
  if (entry) return { installed, entry };
  return { installed, error: "没有安装这个插件：" + name + "。已安装：" + (installed.map((p) => p.name).join("、") || "无") };
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

/* ---------- read-only summaries ---------- */

function restingOf(status, providerId, now) {
  const map = status && status.rests && status.rests[providerId] ? status.rests[providerId] : {};
  return Object.entries(map)
    .filter(([, r]) => r && (r.until || 0) > now)
    .map(([account, r]) => ({ account, until: new Date(r.until).toISOString(), status: r.status || 0, error: r.error || "" }));
}

function routeSummary(status, providerId) {
  return listOf(status.routes).filter((r) => r && r.providerId === providerId).map((r) => ({
    routeId: r.routeId, name: r.name, account: r.account, modelCount: r.modelCount, listError: r.listError || "",
  }));
}

/** Compact Magpie overview for the model. */
export function summarizeStatus(svc) {
  const status = svc.status();
  const now = nowMs();
  const providers = listOf(status.providers).map((p) => {
    const resting = restingOf(status, p.id, now);
    return {
      id: p.id,
      name: p.name || p.id,
      displayName: p.displayName || p.name || p.id,
      spec: p.spec || "",
      routing: p.routing || "",
      quotaLimit: p.quotaLimit,
      accounts: listOf(p.accounts).map((a) => ({ key: a.key, label: a.label || a.key, type: a.type || "" })),
      restingAccounts: resting,
      selectedModels: listOf(p.selectedModels),
      allModelCount: listOf(p.allModels).length,
      routes: routeSummary(status, p.id),
    };
  });
  const pluginUpdates = status.pluginUpdates || {};
  return {
    ok: true,
    ready: status.ready === true,
    error: status.error || "",
    installed: listOf(status.installed).map((p) => ({ name: p.name, version: p.version || "", enabled: p.enabled !== false, source: p.source || "" })),
    loadFailures: listOf(status.loadResults).filter((r) => r && r.ok === false).map((r) => ({ spec: r.spec || "", error: r.error || "" })),
    providers,
    pluginUpdates: {
      checkedAt: pluginUpdates.checkedAt || 0,
      updatable: listOf(pluginUpdates.updatable).map((u) => ({ name: u.name, version: u.version || "", latest: u.latest || "" })),
      failed: listOf(pluginUpdates.updates).filter((u) => u && u.error).map((u) => ({ name: u.name, error: u.error })),
    },
    marketSource: status.marketSource || "official",
  };
}

/** Detail for one provider (accounts, models, login methods, options, routes). */
export function describeProvider(svc, id) {
  const found = findProvider(svc, String(id || ""));
  if (found.error) return { ok: false, error: found.error };
  const { status, provider: p } = found;
  const now = nowMs();
  const restMap = status.rests && status.rests[p.id] ? status.rests[p.id] : {};
  return {
    ok: true,
    provider: {
      id: p.id,
      name: p.name || p.id,
      displayName: p.displayName || p.name || p.id,
      spec: p.spec || "",
      routing: p.routing || "",
      quotaLimit: p.quotaLimit,
      accounts: listOf(p.accounts).map((a) => {
        const rest = restMap[a.key];
        const resting = !!(rest && (rest.until || 0) > now);
        return {
          key: a.key,
          label: a.label || a.key,
          type: a.type || "",
          resting,
          ...(resting ? { restUntil: new Date(rest.until).toISOString(), restStatus: rest.status || 0, restError: rest.error || "" } : {}),
        };
      }),
      allModels: listOf(p.allModels).map((m) => ({ id: m.id, name: m.name || m.id, free: m.free === true, contextWindow: m.contextWindow || 0 })),
      selectedModels: listOf(p.selectedModels),
      methods: listOf(p.methods).map(describeMethod),
      options: listOf(p.options).map((o) => ({ key: o.key, label: o.label || (o.labels && (o.labels.zh || o.labels.en)) || o.key, value: (p.optionValues || {})[o.key] })),
      routes: routeSummary(status, p.id),
    },
  };
}

function normalizeUsageAccount(a) {
  if (!a || typeof a !== "object") return a;
  return { account: a.account, label: a.label || a.account, ok: a.ok === true, ...(a.ok ? { usage: a.usage } : { error: a.error || "读取失败" }) };
}

function normalizeMarketItem(item) {
  const pkg = String(item.package || "");
  const github = item.github && typeof item.github === "object" ? item.github : null;
  const npm = item.npm && typeof item.npm === "object" ? item.npm : null;
  return {
    package: item.package,
    name: item.name || item.package,
    summary: item.summary || null,
    providers: item.providers || [],
    providerNames: item.providerNames || [],
    source: item.source || "",
    installSpec: item.installSpec || item.package,
    installed: item.installed === true,
    users: Number(item.users) || 0,
    likes: Number(item.likes) || 0,
    stars: Number(github && github.stars) || 0,
    version: String(item.version || (npm && npm.version) || ""),
    links: {
      npm: pkg ? "https://www.npmjs.com/package/" + pkg : "",
      github: (github && github.url) || "",
      homepage: item.homepage || (npm && npm.homepage) || "",
    },
    github,
  };
}

function normalizeUpdate(u) {
  return {
    name: u.name, version: u.version || "", latest: u.latest || "", latestSource: u.latestSource || "npm",
    hasUpdate: u.hasUpdate === true, error: u.error || "", checkedAt: u.checkedAt || 0,
  };
}

function asTrimmedString(value) {
  return typeof value === "string" ? value.trim() : "";
}

const MARKET_SORTS = new Set(["hot", "liked", "name"]);

function marketNameOf(item) {
  return String((item && (item.name || item.package)) || "");
}

function byMarketName(a, b) {
  return marketNameOf(a).localeCompare(marketNameOf(b));
}

/** 热门排序：用户数降序 → GitHub 星数降序 → 名称升序（与管理页订阅市场一致）。 */
function byMarketHot(a, b) {
  const users = (Number(b && b.users) || 0) - (Number(a && a.users) || 0);
  if (users) return users;
  const stars = (Number(b && b.github && b.github.stars) || 0) - (Number(a && a.github && a.github.stars) || 0);
  if (stars) return stars;
  return byMarketName(a, b);
}

function sortMarketItems(items, sort) {
  const list = [...items];
  if (sort === "name") return list.sort(byMarketName);
  if (sort === "liked") return list.sort((a, b) => (Number(b && b.likes) || 0) - (Number(a && a.likes) || 0) || byMarketHot(a, b));
  return list.sort(byMarketHot);
}

function methodLabelOf(m) {
  return (m && (m.label || (m.labels && (m.labels.zh || m.labels.en)))) || "";
}

/** 登录方式的对外形状：管理页与 AI 工具共用（index/type/label/labels/placeholder/keyless/hasPrompts/hasSecretPrompt）。 */
function describeMethod(m) {
  return {
    index: m.index,
    type: m.type || "",
    label: methodLabelOf(m),
    labels: m.labels || null,
    placeholder: m.placeholder || "",
    keyless: m.keyless === true,
    hasPrompts: m.hasPrompts === true,
    hasSecretPrompt: m.hasSecretPrompt === true,
  };
}

/* ---------- login flow helpers (direct MagpieService calls) ---------- */

const MAX_LOGIN_PROMPT_ROUNDS = 10;

function loginMethodView(m) {
  return {
    index: m.index,
    type: m.type || "",
    label: methodLabelOf(m),
    keyless: m.keyless === true,
    hasPrompts: m.hasPrompts === true,
    hasSecretPrompt: m.hasSecretPrompt === true,
  };
}

/** 只把 prompt 的公开字段转给模型；password 类型的值永远不会被返回或索取。 */
function loginPromptView(prompt, withOptions) {
  const out = {
    type: prompt.type,
    key: prompt.key,
    message: prompt.message || prompt.key,
    placeholder: prompt.placeholder || "",
  };
  if (withOptions && Array.isArray(prompt.options)) out.options = prompt.options;
  return out;
}

/**
 * 循环读取登录提示（select / text）并合并输入。
 * 最多 10 轮防止插件无限追问；遇到 password 或需要用户回答时立即返回，由 AI 转告用户后带 inputs 再调用。
 * 为什么不在对话里收集密码：凭据只交给插件与管理页，模型上下文里不出现密码值。
 */
async function collectLoginPrompts(svc, provider, index, inputs) {
  const merged = { ...(inputs || {}) };
  if (typeof svc.loginNext !== "function") return { ok: true, inputs: merged };
  for (let round = 0; round < MAX_LOGIN_PROMPT_ROUNDS; round += 1) {
    let prompt;
    try { prompt = await svc.loginNext(provider, index, merged); } catch (error) { return { ok: false, error: errorText(error) }; }
    if (!prompt) return { ok: true, inputs: merged };
    const type = prompt.type === "select" ? "select" : prompt.type === "text" ? "text" : "password";
    if (type === "password") {
      return { ok: false, status: "manual_required", reason: "该登录方式需要在管理页输入密码", prompt: loginPromptView({ ...prompt, type: "password" }, false) };
    }
    return { ok: false, status: "need_input", prompt: loginPromptView({ ...prompt, type }, true), inputs: merged };
  }
  return { ok: false, error: "登录提示超过 " + MAX_LOGIN_PROMPT_ROUNDS + " 轮仍未结束，请到管理页完成登录" };
}

async function runLoginStart(svc, args) {
  const provider = asTrimmedString(args.provider);
  if (!provider) return { ok: false, error: "provider 不能为空" };
  const found = findProvider(svc, provider);
  if (found.error) return { ok: false, error: found.error };
  const p = found.provider;
  const methods = listOf(p.methods);
  if (!methods.length) return { ok: false, error: "服务商「" + providerLabel(p) + "」没有可用的登录方式" };
  const hasMethodArg = args.method !== undefined && args.method !== null && args.method !== "";
  let method = null;
  if (!hasMethodArg) {
    if (methods.length === 1) method = methods[0];
    else return { ok: true, status: "need_method", provider, methods: methods.map(loginMethodView) };
  } else {
    const wanted = Number(args.method);
    method = Number.isInteger(wanted) ? methods.find((m) => Number(m.index) === wanted) || null : null;
    if (!method) return { ok: false, error: "没有这个登录方式：" + provider + " / " + String(args.method) + "。可用登录方式：" + methods.map((m) => m.index + "（" + (methodLabelOf(m) || m.type || "未命名") + "）").join("、") };
  }
  const index = Number(method.index);
  const rawInputs = args.inputs && typeof args.inputs === "object" && !Array.isArray(args.inputs) ? args.inputs : {};
  const inputs = { ...rawInputs };
  const type = method.type || "";
  if (type === "oauth") {
    // 不只看 hasPrompts：插件可能用 auth.ask 动态提问（hasPrompts 为 false）；loginNext 在无提示时返回 null，安全。
    const collected = await collectLoginPrompts(svc, provider, index, inputs);
    if (collected.ok !== true) {
      if (collected.status === "manual_required") return { ...collected, ok: false, method: loginMethodView(method) };
      if (collected.status === "need_input") return { ...collected, ok: true };
      return { ok: false, error: collected.error };
    }
    Object.assign(inputs, collected.inputs || {});
    let out;
    try { out = await svc.loginAuthorize(provider, index, inputs); } catch (error) { return { ok: false, error: errorText(error) }; }
    if (!out || out.ok === false) return { ok: false, error: (out && out.error) || "登录授权失败" };
    const session = out.session;
    const url = out.url || "";
    const instructions = out.instructions || "";
    if (out.method === "code") {
      return { ok: true, status: "authorize", flow: "code", session, url, instructions, message: "请打开链接完成授权；完成后在管理页登录弹窗粘贴回调地址或授权码" };
    }
    // auto 流程：先启动后台等待回调（loginCallback 立即返回），之后由 AI 用 magpie_login_status 轮询结果。
    try { svc.loginCallback(session, ""); } catch (error) { return { ok: false, error: errorText(error) }; }
    return { ok: true, status: "authorize", flow: "auto", session, url, instructions, message: "请点击链接完成授权，完成后告诉我，我会确认登录结果。" };
  }
  if (type === "api") {
    if (method.keyless !== true) {
      return { ok: false, status: "manual_required", reason: "该登录方式需要 API Key，请到管理页「已安装 → 服务商 → 添加账号」完成", method: loginMethodView(method) };
    }
    const collected = await collectLoginPrompts(svc, provider, index, inputs);
    if (collected.ok !== true) {
      if (collected.status === "manual_required") return { ...collected, ok: false, method: loginMethodView(method) };
      if (collected.status === "need_input") return { ...collected, ok: true };
      return { ok: false, error: collected.error };
    }
    Object.assign(inputs, collected.inputs || {});
    let out;
    try { out = await svc.loginApiKey(provider, index, inputs, "", ""); } catch (error) { return { ok: false, error: errorText(error) }; }
    if (!out || out.ok === false) return { ok: false, error: (out && out.error) || "登录失败" };
    return { ok: true, status: "done", provider: out.provider || provider, account: out.account };
  }
  return { ok: false, status: "manual_required", reason: "该登录方式需要在管理页完成", method: loginMethodView(method) };
}

function loginDelay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 轮询登录结果：waitSeconds 默认 0（立即返回），最大 30，每 1 秒查一次 loginResult。
 * 用真实 setTimeout 轮询而不是同步循环：登录回调在宿主进程异步完成，阻塞只会让结果更晚到达。
 * 超时仍 pending 时返回 { ok:true, status:"pending" }，让 AI 可以稍后再查而不是当成失败。
 */
async function runLoginStatus(svc, args) {
  const session = asTrimmedString(args.session);
  if (!session) return { ok: false, error: "session 不能为空" };
  const rawWait = Number(args.waitSeconds);
  const waitSeconds = Number.isFinite(rawWait) ? Math.max(0, Math.min(30, Math.floor(rawWait))) : 0;
  const deadline = nowMs() + waitSeconds * 1000;
  for (;;) {
    let result;
    try { result = svc.loginResult(session) || { status: "unknown" }; } catch (error) { return { ok: false, status: "error", error: errorText(error) }; }
    const state = result.status || "unknown";
    if (state === "ok") return { ok: true, status: "ok", provider: result.provider, account: result.account };
    if (state === "error") return { ok: false, status: "error", error: result.error || "登录失败" };
    if (state === "unknown") return { ok: false, status: "unknown", error: "登录会话已失效，请重新开始登录" };
    // pending：带可选的阶段/服务商/账号提示返回；还有等待时间就继续每秒轮询。
    if (nowMs() + 1000 > deadline) {
      // 等待超时仍 pending：返回最简 pending 让 AI 稍后再查；未等待（waitSeconds=0）时顺带当前阶段/服务商/账号。
      if (waitSeconds === 0) {
        const pending = { ok: true, status: "pending" };
        if (result.stage) pending.stage = result.stage;
        if (result.provider) pending.provider = result.provider;
        if (result.account) pending.account = result.account;
        return pending;
      }
      return { ok: true, status: "pending" };
    }
    await loginDelay(1000);
  }
}

/** 把 MagpieService 写方法的结果规整为 { ok:true, ...结果 } 或 { ok:false, error }。 */
function writeResult(result) {
  if (result && typeof result === "object") {
    if (result.ok === false) return { ok: false, error: result.error || "操作失败" };
    return { ...result, ok: true };
  }
  return result === undefined ? { ok: true } : { ok: true, result };
}

/** 调用 MagpieService 写方法：保留服务返回的字段，失败时给出 error，异常转成 { ok:false, error }。 */
async function runWrite(call) {
  try {
    return writeResult(await call());
  } catch (error) {
    return { ok: false, error: errorText(error) };
  }
}

/* ---------- tool definitions ---------- */

function textTool({ name, description, properties, required, execute, timeoutMs }) {
  return {
    name,
    description,
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: properties || {},
      ...(required && required.length ? { required } : {}),
    },
    ...(typeof timeoutMs === "number" ? { timeoutMs } : {}),
    output: {
      schema: { type: "string" },
      render: (_args, value) => [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }],
    },
    async execute(args) {
      try {
        const value = await execute(args && typeof args === "object" ? args : {});
        return typeof value === "string" ? value : JSON.stringify(value, null, 2);
      } catch (error) {
        return JSON.stringify({ status: "error", error: errorText(error) }, null, 2);
      }
    },
  };
}

/** 写操作工具描述：直接执行，仅在用户明确要求时调用。 */
function writeDescription(base) {
  return base + " 写操作：参数校验通过后直接执行并立即生效，无需二次确认；仅在用户明确要求时才调用。";
}

/** Build all magpie_* tool definitions bound to a service resolver. */
export function createMagpieTools(resolveService) {
  const service = () => {
    const svc = resolveService();
    if (!svc) throw new Error("Magpie 插件服务尚未启动，请稍后再试或让用户刷新管理页。");
    return svc;
  };

  const tools = [];

  tools.push(textTool({
    name: "magpie_guide",
    description: "读取 dsh-cuckoo 的 Magpie 使用指南全文（docs/magpie-guide.md）。遇到 Magpie 订阅插件的概念、接入流程、常见问题、工具用法、写操作直接执行规则或登录引导规则时，先调用本工具阅读指南，再按指南调用其他 magpie_* 工具。",
    properties: {},
    async execute() {
      const guide = readGuide();
      return guide.ok ? { ok: true, path: guide.path, text: guide.text } : { ok: false, path: guide.path, error: guide.error };
    },
  }));

  tools.push(textTool({
    name: "magpie_status",
    description: "只读：查看 Magpie 总览——加载器状态、已安装插件、各服务商（provider）的账号/已选模型/路由策略/额度上限/休息中账号、路由注册、插件更新状态。回答 Magpie 状态类问题前先调用本工具。",
    properties: {},
    async execute() {
      return summarizeStatus(service());
    },
  }));

  tools.push(textTool({
    name: "magpie_provider_detail",
    description: "只读：查看单个 Magpie 服务商（provider）的详情——账号与休息状态、全部模型与已选模型、登录方式、路由策略、额度使用上限、选项、路由注册与 listError。",
    properties: { provider: { type: "string", description: "服务商 provider id（来自 magpie_status 的 providers[].id）" } },
    required: ["provider"],
    async execute(args) {
      return describeProvider(service(), asTrimmedString(args.provider));
    },
  }));

  tools.push(textTool({
    name: "magpie_market_search",
    description: "只读：在 Magpie 订阅市场搜索插件（按包名、显示名、简介、provider 匹配）。支持排序 sort=hot（默认，按用户数→GitHub 星数→名称）/ liked（按点赞数）/ name（按名称）。返回 total/shown/sort/source/stale 与 items：每条含 package、name、summary、providers、providerNames、source、installSpec、installed、users、likes、stars、version、links（npm/github/homepage）与 github。推荐插件时用 links.npm 或 links.github 给用户链接。",
    properties: {
      query: { type: "string", description: "搜索关键词（服务名或插件名）；留空返回全部条目" },
      limit: { type: "integer", description: "最多返回条数，1–30，默认 10" },
      sort: { type: "string", enum: ["hot", "liked", "name"], description: "排序：hot 热门（默认，用户数→GitHub 星数→名称）/ liked 点赞数 / name 名称" },
    },
    async execute(args) {
      const svc = service();
      const market = await svc.market(false);
      const q = asTrimmedString(args.query).toLowerCase();
      const limit = Number.isFinite(Number(args.limit)) ? Math.max(1, Math.min(30, Math.floor(Number(args.limit)))) : 10;
      const sort = MARKET_SORTS.has(args.sort) ? args.sort : "hot";
      const matched = listOf(market.items).filter((item) => {
        if (!q) return true;
        const summary = item.summary || {};
        const hay = [item.package, item.name, summary.zh, summary.en, ...(listOf(item.providerNames)), ...(listOf(item.providers)), item.source]
          .filter(Boolean).join(" ").toLowerCase();
        return hay.includes(q);
      });
      const sorted = sortMarketItems(matched, sort);
      const page = sorted.slice(0, limit);
      return {
        ok: true, source: market.source || "", stale: market.stale === true, sort,
        total: matched.length, shown: page.length, items: page.map(normalizeMarketItem),
      };
    },
  }));

  tools.push(textTool({
    name: "magpie_plugin_detail",
    description: "只读：查看一个 Magpie 插件（已安装包或市场条目）的详情——版本、来源、可安装性、README 摘要。安装或排查加载失败前可先看 README/来源。",
    properties: { name: { type: "string", description: "插件包名，例如 @magpie-community/xxx" } },
    required: ["name"],
    async execute(args) {
      const svc = service();
      const name = asTrimmedString(args.name);
      if (!name) return { ok: false, error: "name 不能为空" };
      const out = await svc.detail(name);
      if (!out || out.ok === false) return { ok: false, error: (out && out.error) || "读取插件详情失败" };
      const readme = String(out.readme || "");
      const github = out.github && typeof out.github === "object" ? out.github : null;
      const pkg = out.name || name;
      const repository = out.repository || (github && github.url) || "";
      const homepage = out.homepage || "";
      return {
        ok: true, installed: out.installed === true, name: pkg, version: out.version || "",
        description: out.description || "", license: out.license || "", repository, homepage,
        links: {
          npm: pkg ? "https://www.npmjs.com/package/" + pkg : "",
          github: (github && github.url) || repository || "",
          homepage,
          repository,
        },
        source: out.source || "", providers: out.providers || [], installSpec: out.installSpec || name,
        installable: out.installable !== false, installNote: out.installNote || "", npmMissing: out.npmMissing === true,
        readme: readme.slice(0, 4000), readmeTruncated: readme.length > 4000,
      };
    },
  }));

  tools.push(textTool({
    name: "magpie_usage",
    description: "只读：读取某个服务商（provider）的用量/额度快照。默认只读本地缓存，不请求上游；refresh=true 才会实时访问服务商（可能耗时数秒并消耗一次上游请求，调用前先告知用户）。",
    properties: {
      provider: { type: "string", description: "服务商 provider id" },
      refresh: { type: "boolean", description: "是否实时刷新用量；默认 false 只读缓存" },
    },
    required: ["provider"],
    async execute(args) {
      const svc = service();
      const id = asTrimmedString(args.provider);
      if (!id) return { ok: false, error: "provider 不能为空" };
      const out = await svc.usage(id, { refresh: args.refresh === true });
      if (!out || out.ok === false) return { ok: false, error: (out && out.error) || "读取用量失败" };
      return {
        ok: true, provider: out.provider || id, at: out.at || "", lastRefreshAt: out.lastRefreshAt || "",
        cached: out.cached === true, refreshed: out.refreshed === true, refreshFailed: out.refreshFailed === true,
        accounts: listOf(out.accounts).map(normalizeUsageAccount),
      };
    },
  }));

  tools.push(textTool({
    name: "magpie_check_plugin_updates",
    description: "只读：检查已安装的 Magpie 插件是否有新版本（会访问 npm/社区源；结果缓存约 10 分钟）。force=true 强制重新检查。",
    properties: { force: { type: "boolean", description: "是否忽略缓存强制重新检查" } },
    async execute(args) {
      const svc = service();
      const out = await svc.checkPluginUpdates(args.force === true);
      if (!out || out.ok === false) return { ok: false, error: (out && out.error) || "检查更新失败" };
      return { ok: true, checkedAt: out.checkedAt || 0, source: out.source || "", updates: listOf(out.updates).map(normalizeUpdate) };
    },
  }));

  /* ---------- write tools: 直接执行（参数校验通过后立即调用 MagpieService，仅在用户明确要求时调用） ---------- */

  tools.push(textTool({
    name: "magpie_install",
    description: writeDescription("安装一个 Magpie 订阅插件（包名或安装源，例如 @magpie-community/xxx）。安装成功后会返回该插件暴露的 providers 及其登录方式，便于紧接着询问用户是否登录。"),
    properties: {
      spec: { type: "string", description: "要安装的插件包名或安装源" },
    },
    required: ["spec"],
    timeoutMs: 300000,
    async execute(args) {
      const svc = service();
      const spec = asTrimmedString(args.spec);
      if (!spec) return { ok: false, error: "spec 不能为空" };
      if (/\s/.test(spec)) return { ok: false, error: "spec 不能包含空白字符" };
      const result = await runWrite(() => svc.install(spec));
      if (result.ok !== true) return result;
      // 安装成功后回查 status，把该插件对应的 provider 与登录方式一并返回：AI 据此直接询问「是否要登录」并选择登录方式。
      const matchedSpec = result.spec || spec;
      let providers = [];
      try {
        const status = svc.status();
        providers = listOf(status && status.providers)
          .filter((p) => p && (p.spec === matchedSpec || p.npm === spec))
          .map((p) => ({
            id: p.id,
            displayName: p.displayName || p.name || p.id,
            accounts: listOf(p.accounts).length,
            methods: listOf(p.methods).map(describeMethod),
          }));
      } catch (_) { providers = []; }
      return { ...result, providers };
    },
  }));

  tools.push(textTool({
    name: "magpie_uninstall",
    description: writeDescription("卸载一个已安装的 Magpie 插件（会移除它的 provider 与模型路由）。"),
    properties: {
      name: { type: "string", description: "已安装插件的包名" },
    },
    required: ["name"],
    timeoutMs: 180000,
    async execute(args) {
      const svc = service();
      const name = asTrimmedString(args.name);
      if (!name) return { ok: false, error: "name 不能为空" };
      const found = findInstalled(svc, name);
      if (found.error) return { ok: false, error: found.error };
      return runWrite(() => svc.uninstall(name));
    },
  }));

  tools.push(textTool({
    name: "magpie_update_plugin",
    description: writeDescription("把某个已安装的 Magpie 插件更新到最新版本（会重新安装并热加载插件）。"),
    properties: {
      name: { type: "string", description: "已安装插件的包名" },
    },
    required: ["name"],
    timeoutMs: 300000,
    async execute(args) {
      const svc = service();
      const name = asTrimmedString(args.name);
      if (!name) return { ok: false, error: "name 不能为空" };
      const found = findInstalled(svc, name);
      if (found.error) return { ok: false, error: found.error };
      return runWrite(() => svc.updatePlugin(name));
    },
  }));

  tools.push(textTool({
    name: "magpie_set_plugin_enabled",
    description: writeDescription("启用或停用一个已安装的 Magpie 插件。停用保留插件与账号数据但不再加载其 provider；启用则重新加载。"),
    properties: {
      name: { type: "string", description: "已安装插件的包名" },
      enabled: { type: "boolean", description: "true 启用，false 停用" },
    },
    required: ["name", "enabled"],
    timeoutMs: 120000,
    async execute(args) {
      const svc = service();
      const name = asTrimmedString(args.name);
      const enabled = args.enabled === true ? true : args.enabled === false ? false : null;
      if (!name) return { ok: false, error: "name 不能为空" };
      if (enabled === null) return { ok: false, error: "enabled 必须是 true 或 false" };
      const found = findInstalled(svc, name);
      if (found.error) return { ok: false, error: found.error };
      const currently = found.entry.enabled !== false;
      if (currently === enabled) return { ok: true, unchanged: true, name, enabled, message: "插件 " + name + " 已经处于" + (enabled ? "启用" : "停用") + "状态，无需修改。" };
      const result = await runWrite(() => svc.setEnabled(name, enabled));
      return result.ok === true ? { ...result, name, enabled } : result;
    },
  }));

  tools.push(textTool({
    name: "magpie_select_models",
    description: writeDescription("设置某个服务商（provider）暴露给 DSH 模型选择器的模型集合（完整替换，不是追加；空数组表示清空选择）。只有选中的模型才会出现在 DSH 模型选择器里。"),
    properties: {
      provider: { type: "string", description: "服务商 provider id" },
      models: { type: "array", items: { type: "string" }, description: "要启用的模型 id 列表（完整集合，替换原选择）；空数组表示清空" },
    },
    required: ["provider", "models"],
    timeoutMs: 120000,
    async execute(args) {
      const svc = service();
      const provider = asTrimmedString(args.provider);
      if (!provider) return { ok: false, error: "provider 不能为空" };
      const found = findProvider(svc, provider);
      if (found.error) return { ok: false, error: found.error };
      if (!Array.isArray(args.models)) return { ok: false, error: "models 必须是模型 id 数组（空数组表示清空选择）" };
      const p = found.provider;
      const catalog = listOf(p.allModels);
      const known = new Map(catalog.map((m) => [m.id, m]));
      const raw = args.models.map((x) => String(x));
      const invalid = raw.filter((id) => !known.has(id));
      if (invalid.length) return { ok: false, error: "这些模型 id 不在服务商 " + provider + " 的模型清单里：" + invalid.join("、") + "。可用模型：" + (catalog.map((m) => m.id).join("、") || "无") };
      const next = Array.from(new Set(raw));
      const before = listOf(p.selectedModels);
      const beforeSet = new Set(before);
      const nextSet = new Set(next);
      const added = next.filter((id) => !beforeSet.has(id));
      const removed = before.filter((id) => !nextSet.has(id));
      if (!added.length && !removed.length) return { ok: true, unchanged: true, provider, selectedModels: before, message: "模型选择没有变化，无需保存。" };
      const result = await runWrite(() => svc.setModelSelection(provider, next));
      return result.ok === true ? { ...result, provider, selectedModels: next, added, removed } : result;
    },
  }));

  tools.push(textTool({
    name: "magpie_set_routing",
    description: writeDescription("设置某个服务商（provider）多账号的路由策略：quota（额度优先，默认）/ drain（用尽再换）/ rotate（每条消息轮换）/ order（按账号拆路由）。"),
    properties: {
      provider: { type: "string", description: "服务商 provider id" },
      routing: { type: "string", enum: ["quota", "drain", "rotate", "order"], description: "路由策略" },
    },
    required: ["provider", "routing"],
    timeoutMs: 120000,
    async execute(args) {
      const svc = service();
      const provider = asTrimmedString(args.provider);
      if (!provider) return { ok: false, error: "provider 不能为空" };
      const found = findProvider(svc, provider);
      if (found.error) return { ok: false, error: found.error };
      const wanted = asTrimmedString(args.routing);
      if (!ROUTING_LABELS[wanted]) return { ok: false, error: "routing 必须是 quota / drain / rotate / order 之一" };
      const p = found.provider;
      const accounts = listOf(p.accounts);
      if (accounts.length <= 1 && wanted !== "order") {
        return { ok: false, error: "服务商「" + providerLabel(p) + "」当前只有 " + accounts.length + " 个账号，只能使用 order（按账号拆路由），设置其他路由策略没有效果。" };
      }
      if (p.routing === wanted) return { ok: true, unchanged: true, provider, routing: wanted, message: "路由策略已经是 " + ROUTING_LABELS[wanted] + "，无需修改。" };
      const result = await runWrite(() => svc.setRouting(provider, wanted));
      return result.ok === true ? { ...result, provider, routing: wanted } : result;
    },
  }));

  tools.push(textTool({
    name: "magpie_set_quota_limit",
    description: writeDescription("设置某个服务商（provider）在 quota（额度优先）路由模式下的「额度使用上限」：整数百分比 1–100，默认 " + DEFAULT_QUOTA_LIMIT + "。只影响 quota 模式。"),
    properties: {
      provider: { type: "string", description: "服务商 provider id" },
      limit: { type: "integer", description: "额度使用上限百分比，1–100 的整数" },
    },
    required: ["provider", "limit"],
    async execute(args) {
      const svc = service();
      const provider = asTrimmedString(args.provider);
      if (!provider) return { ok: false, error: "provider 不能为空" };
      const found = findProvider(svc, provider);
      if (found.error) return { ok: false, error: found.error };
      const value = parseQuotaLimit(args.limit);
      if (value == null) return { ok: false, error: "额度使用上限必须是 1–100 的整数（百分比）" };
      const before = parseQuotaLimit(found.provider.quotaLimit) ?? DEFAULT_QUOTA_LIMIT;
      if (before === value) return { ok: true, unchanged: true, provider, quotaLimit: value, message: "额度使用上限已经是 " + value + "%，无需修改。" };
      const result = await runWrite(() => svc.setQuotaLimit(provider, value));
      return result.ok === true ? { ...result, provider, quotaLimit: value } : result;
    },
  }));

  /* ---------- login tools: 直接调用 MagpieService 登录方法，不经管理页路由 ---------- */

  tools.push(textTool({
    name: "magpie_login_start",
    description: "开始登录某个服务商（provider）：直接调用 MagpieService 登录方法。未指定 method 且该 provider 有多个登录方式时返回 status=need_method 让用户选择；OAuth 会返回授权链接 url 与 session，请把 url 用 Markdown 链接 [打开登录页](url) 发给用户（DSH 默认在右侧栏浏览器打开），完成后用 magpie_login_status 确认；需要补充输入时返回 need_input；密码/API Key 等方式返回 manual_required，不要在对话里索要凭据。",
    properties: {
      provider: { type: "string", description: "服务商 provider id" },
      method: { type: "integer", description: "登录方式 index（来自 magpie_provider_detail 的 provider.methods[].index 或 magpie_install 返回的 providers[].methods[].index）；只有一个登录方式时可省略" },
      inputs: { type: "object", description: "可选。对 need_input 提示的回答，键为 prompt.key（如选项值或文本）", additionalProperties: true },
    },
    required: ["provider"],
    timeoutMs: 180000,
    async execute(args) {
      return runLoginStart(service(), args);
    },
  }));

  tools.push(textTool({
    name: "magpie_login_status",
    description: "查询登录结果：按 session 轮询 MagpieService 的 loginResult。waitSeconds 默认 0（立即返回），最大 30，每 1 秒查询一次；用户完成授权后可用较大的 waitSeconds 等待结果。返回 status=ok（含 provider/account）、pending、error 或 unknown。",
    properties: {
      session: { type: "string", description: "magpie_login_start 返回的登录会话 session" },
      waitSeconds: { type: "integer", description: "最多等待秒数，0–30，默认 0" },
    },
    required: ["session"],
    timeoutMs: 60000,
    async execute(args) {
      return runLoginStatus(service(), args);
    },
  }));

  tools.push(textTool({
    name: "magpie_login_cancel",
    description: "取消一个进行中的登录会话（调用 MagpieService 的 loginCancel）。",
    properties: {
      session: { type: "string", description: "要取消的登录会话 session" },
    },
    required: ["session"],
    timeoutMs: 30000,
    async execute(args) {
      const svc = service();
      const session = asTrimmedString(args.session);
      if (!session) return { ok: false, error: "session 不能为空" };
      try { await svc.loginCancel(session); } catch (_) { /* 取消失败（会话已结束等）不影响结果 */ }
      return { ok: true };
    },
  }));

  return tools;
}

/* ---------- per-session tool scope (never resident) ---------- */

/**
 * 工具只在通过「问 AI」打开的新会话里生效：不注册全局工具、不注册全局系统提示词段，
 * 其它任何对话的模型上下文里不会出现 magpie_* 工具或 Magpie 提示词。
 * 状态挂在 globalThis 的 symbol 槽上，跨热重载共享；arm(sessionId) 把工具注册到该会话
 * 自己的 agent 作用域（agent.ctx.tools.register），会话销毁（agent/disposed）或插件卸载时释放。
 * 见 docs/requirements/270101-vn587t-magpie-ai-guide.md。
 */
const AI_SCOPE_KEY = Symbol.for("dsh-cuckoo.magpie.ai-scope");
const emptyScopeState = () => ({ armed: new Map(), pending: new Set(), controller: null });

function scopeState() {
  try {
    const existing = globalThis[AI_SCOPE_KEY];
    if (existing && typeof existing === "object" && existing.armed instanceof Map) return existing;
    const created = emptyScopeState();
    globalThis[AI_SCOPE_KEY] = created;
    return created;
  } catch (_) { return emptyScopeState(); }
}

/**
 * 为指定会话（sessionId = agent id）启用 Magpie 工具；只影响该会话。
 * @returns {{ok:boolean, armed?:boolean, pending?:boolean, tools?:number, error?:string}}
 */
export function armAiSession(sessionId) {
  const id = typeof sessionId === "string" ? sessionId.trim() : "";
  if (!id) return { ok: false, error: "缺少 session" };
  const controller = scopeState().controller;
  if (!controller || typeof controller.arm !== "function") {
    return { ok: false, error: "Magpie AI 工具作用域尚未就绪（宿主 agents 服务不可用）" };
  }
  try { return controller.arm(id); } catch (error) { return { ok: false, error: errorText(error) }; }
}

/** 释放指定会话的 Magpie 工具（可选；会话销毁时会自动释放）。 */
export function disarmAiSession(sessionId) {
  const controller = scopeState().controller;
  if (!controller || typeof controller.disarm !== "function") return { ok: false };
  try { controller.disarm(String(sessionId || "").trim()); return { ok: true }; } catch (_) { return { ok: false }; }
}

/** 测试/诊断：当前处于 armed 状态的会话 id 列表。 */
export function armedAiSessions() {
  return Array.from(scopeState().armed.keys());
}

/* ---------- /cuckoo slash command ---------- */

function menuText() {
  return [
    "/cuckoo — Magpie 使用助手",
    "",
    "可用子命令（只返回文字提示，不会自动跳转页面）：",
    "  /cuckoo start        查看「快速开始」入口与操作提示",
    "  /cuckoo installed    查看「已安装」入口与操作提示",
    "  /cuckoo market       查看「订阅市场」入口与操作提示",
    "  /cuckoo status       查看 Magpie 状态摘要",
    "  /cuckoo guide        查看 Magpie 指南位置",
    "  /cuckoo open <provider>  查看指定服务商的入口与详情提示",
    "",
    "也可以直接问 AI，例如：「给我说几个最火的插件」「帮我安装 xxx 插件」「怎么接入新服务？」「模型为什么没出现？」「账号为什么在休息？」「额度上限怎么改？」",
  ].join("\n");
}

function statusText(svc) {
  const s = summarizeStatus(svc);
  const lines = [];
  lines.push("Magpie 状态：" + (s.ready ? "加载器就绪" : s.error ? "加载器异常（" + s.error + "）" : "加载器启动中"));
  lines.push("已安装插件：" + (s.installed.length ? s.installed.map((p) => p.name + (p.version ? " v" + p.version : "") + (p.enabled ? "" : "（已停用）")).join("、") : "无"));
  if (s.loadFailures.length) lines.push("加载失败：" + s.loadFailures.map((f) => f.spec + "：" + f.error).join("；"));
  if (s.providers.length) {
    lines.push("服务商（" + s.providers.length + " 个）：");
    for (const p of s.providers) {
      const parts = [
        p.accounts.length + " 个账号",
        "已选 " + p.selectedModels.length + "/" + p.allModelCount + " 个模型",
        "路由 " + (ROUTING_LABELS[p.routing] || p.routing || "未知"),
        "额度上限 " + (p.quotaLimit != null ? p.quotaLimit + "%" : "默认"),
      ];
      if (p.restingAccounts.length) parts.push(p.restingAccounts.length + " 个账号休息中");
      const errs = p.routes.filter((r) => r.listError);
      if (errs.length) parts.push("路由错误：" + errs[0].listError);
      lines.push("  - " + p.displayName + "（" + p.id + "）：" + parts.join("，"));
    }
  } else {
    lines.push("服务商：无（尚未安装或加载插件）");
  }
  lines.push("可更新插件：" + (s.pluginUpdates.updatable.length ? s.pluginUpdates.updatable.map((u) => u.name + " → " + u.latest).join("、") : "无（或尚未检查）"));
  return lines.join("\n");
}

/** Handle one /cuckoo command invocation. Exported for tests. */
export function handleCuckooCommand(invocation, resolveService) {
  const raw = String(invocation && invocation.rawInput ? invocation.rawInput : "").trim();
  const parts = raw.split(/\s+/).filter(Boolean);
  const sub = (parts[0] || "help").toLowerCase();
  const rest = parts.slice(1).join(" ").trim();
  const svc = () => resolveService();

  // 不自动跳转页面：所有子命令只返回文字提示，由用户自己打开管理页。见 docs/requirements/270101-vn587t-magpie-ai-guide.md。
  const hint = (text) => ({ kind: "success", text: text + "（不会自动跳转页面；请自行打开 DSH 左侧栏的 cuckoo 管理页操作。）" });

  if (!raw || sub === "help" || sub === "?" || sub === "帮助" || sub === "菜单") return { kind: "success", text: menuText() };
  if (sub === "start" || sub === "connect" || sub === "快速开始" || sub === "开始" || sub === "接入") return hint("「快速开始」入口：打开 cuckoo 管理页 → Magpie → 快速开始。");
  if (sub === "installed" || sub === "已安装" || sub === "管理") return hint("「已安装」入口：打开 cuckoo 管理页 → Magpie → 已安装。");
  if (sub === "market" || sub === "订阅市场" || sub === "市场") return hint("「订阅市场」入口：打开 cuckoo 管理页 → Magpie → 订阅市场。");
  if (sub === "status" || sub === "状态") {
    try {
      const s = svc();
      if (!s) return { kind: "error", text: "Magpie 插件服务尚未启动。" };
      return { kind: "success", text: statusText(s) };
    } catch (error) {
      return { kind: "error", text: "读取 Magpie 状态失败：" + errorText(error) };
    }
  }
  if (sub === "guide" || sub === "指南") {
    return { kind: "success", text: "Magpie 指南文件：" + guidePath() + "\nAI 可以直接调用 magpie_guide 工具读取全文；也可以直接问 AI 关于 Magpie 的问题。" };
  }
  if (sub === "open" || sub === "打开") {
    if (!rest) return { kind: "error", text: "用法：/cuckoo open <provider>（provider id 可通过 /cuckoo status 或 magpie_status 查看）" };
    try {
      const s = svc();
      if (!s) return { kind: "error", text: "Magpie 插件服务尚未启动。" };
      const providers = listOf(s.status().providers);
      const found = providers.find((p) => p && p.id === rest);
      if (!found) return { kind: "error", text: "没有这个 provider：" + rest + "。可用：" + (providers.map((p) => p.id + "（" + providerLabel(p) + "）").join("、") || "无") };
      return hint("服务商「" + providerLabel(found) + "」（" + rest + "）的详情入口：打开 cuckoo 管理页 → Magpie → 已安装 → 点服务商「" + providerLabel(found) + "」查看详情（账号 / 模型 / 高级设置页签）。");
    } catch (error) {
      return { kind: "error", text: "打开服务商详情失败：" + errorText(error) };
    }
  }
  return { kind: "error", text: "未知的 /cuckoo 子命令：" + parts[0] + "\n\n" + menuText() };
}

/* ---------- registration ---------- */

function disposeQuietly(dispose) {
  try { if (typeof dispose === "function") dispose(); } catch (_) { /* ignore */ }
}

function fiberDispose(fiber) {
  try {
    if (fiber && typeof fiber.dispose === "function") return fiber.dispose();
    if (typeof fiber === "function") return fiber();
  } catch (_) { /* ignore */ }
  return undefined;
}

/**
 * Register the /cuckoo command and the per-session Magpie tool scope on the DSH host context.
 * 不注册全局工具、不注册系统提示词段：magpie_* 工具只在 armAiSession(sessionId) 指定的会话里可见。
 * @returns dispose function releasing every registration.
 */
export async function registerMagpieAssistant(ctx, service) {
  const disposers = [];
  const fibers = [];
  const resolveService = () => {
    if (service && typeof service.status === "function") return service;
    try { return getMagpieService(); } catch (_) { return null; }
  };
  const warn = (label, error) => {
    try { console.warn("[cuckoo] " + label + "注册失败: " + errorText(error)); } catch (_) { /* ignore */ }
  };

  // 0. Per-session tool scope: 只在被 arm 的会话（管理页「问 AI」新建的会话）里注册 magpie_* 工具。
  const scope = scopeState();
  const scopeListeners = [];
  const releaseArmed = (id) => {
    const entry = scope.armed.get(id);
    if (!entry) return;
    scope.armed.delete(id);
    for (const dispose of entry.disposers.splice(0)) disposeQuietly(dispose);
  };
  try {
    const fiber = ctx.inject(["agents"], (host) => {
      const agents = (host && (host.agents || (typeof host.get === "function" && host.get("agents")))) || null;
      if (!agents || typeof agents.get !== "function") return;
      const arm = (id) => {
        const existing = scope.armed.get(id);
        if (existing) return { ok: true, armed: true, tools: existing.count };
        const agent = agents.get(id);
        if (!agent) {
          scope.pending.add(id);
          return { ok: true, armed: false, pending: true, tools: 0 };
        }
        if (!agent.ctx || !agent.ctx.tools || typeof agent.ctx.tools.register !== "function") {
          return { ok: false, error: "该会话不支持作用域工具注册" };
        }
        const disposers = [];
        let count = 0;
        for (const definition of createMagpieTools(resolveService)) {
          try {
            const dispose = agent.ctx.tools.register(definition);
            if (typeof dispose === "function") disposers.push(dispose);
            count += 1;
          } catch (error) {
            warn("工具 " + definition.name, error);
          }
        }
        scope.armed.set(id, { disposers, count, agent });
        return { ok: true, armed: true, tools: count };
      };
      const disarm = (id) => { scope.pending.delete(id); releaseArmed(id); };
      scope.controller = { arm, disarm, release: releaseArmed };
      const onCreated = (payload) => {
        const agent = payload && payload.agent;
        if (!agent || !agent.id) return;
        if (!scope.pending.has(agent.id)) return;
        scope.pending.delete(agent.id);
        try { arm(agent.id); } catch (error) { warn("会话工具作用域", error); }
      };
      const onDisposed = (payload) => {
        const agent = payload && payload.agent;
        if (!agent || !agent.id) return;
        disarm(agent.id);
      };
      if (typeof host.on === "function") {
        scopeListeners.push(host.on("agent/created", onCreated));
        scopeListeners.push(host.on("agent/disposed", onDisposed));
      }
    });
    if (fiber) fibers.push(fiber);
    if (fiber && typeof fiber.then === "function") await fiber;
  } catch (error) {
    warn("Magpie 会话工具作用域", error);
  }

  // 1. Slash command
  try {
    const fiber = ctx.inject(["commands"], (host) => {
      const commands = (host && (host.commands || (typeof host.get === "function" && host.get("commands")))) || null;
      if (!commands || typeof commands.register !== "function") return;
      try {
        const dispose = commands.register({
          name: "cuckoo",
          description: "Magpie 使用助手：查看状态、指南或快速开始/已安装/订阅市场/服务商详情的入口提示（不会自动跳转页面）",
          input: { hint: "start | installed | market | status | guide | open <provider>" },
          handler: (invocation) => handleCuckooCommand(invocation, resolveService),
        });
        if (typeof dispose === "function") disposers.push(dispose);
      } catch (error) {
        warn("/cuckoo 命令", error);
      }
    });
    if (fiber) fibers.push(fiber);
    if (fiber && typeof fiber.then === "function") await fiber;
  } catch (error) {
    warn("/cuckoo 命令", error);
  }

  return () => {
    // 先释放所有 armed 会话的作用域工具，再撤命令与 agents 注入。
    for (const id of Array.from(scope.armed.keys())) releaseArmed(id);
    scope.pending.clear();
    for (const off of scopeListeners.splice(0)) disposeQuietly(off);
    if (scope.controller && scope.controller.release === releaseArmed) scope.controller = null;
    for (const dispose of disposers.splice(0)) disposeQuietly(dispose);
    for (const fiber of fibers.splice(0)) {
      try {
        const result = fiberDispose(fiber);
        if (result && typeof result.then === "function") void result.catch(() => {});
      } catch (_) { /* ignore */ }
    }
  };
}
