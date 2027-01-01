/**
 * Magpie AI assistant surface for dsh-cuckoo (M1 + M2 + M3).
 *
 * Registers:
 *  - magpie_* tools (read-only, UI navigation, and preview-then-confirm writes)
 *  - the /cuckoo slash command
 *  - a short system prompt section pointing the model at docs/magpie-guide.md
 *  - the host-side UI navigation signal consumed by the management page
 *
 * Write tools never mutate state on the first call: they return a pending
 * preview with a one-time confirmToken bound to the exact action and arguments.
 * The model must relay the preview to the user, obtain explicit consent, and
 * call again with the token. A token is single-use, expires after 5 minutes,
 * and is rejected when the action or arguments differ. This keeps the confirm
 * step deterministic on the host instead of trusting prompt wording alone.
 * 见 docs/requirements/270101-vn587t-magpie-ai-guide.md。
 */
import crypto from "node:crypto";
import { readGuide, guidePath } from "./guide.js";
import { getUiNav, requestUiNav } from "./ui-nav.js";
import { parseQuotaLimit, DEFAULT_QUOTA_LIMIT } from "./quota-limit.js";
import { getMagpieService } from "./service.js";

export const CONFIRM_TTL_MS = 5 * 60 * 1000;
const MAX_PENDING = 64;

const ROUTING_LABELS = {
  quota: "额度优先（quota）",
  drain: "用尽再换（drain）",
  rotate: "轮询（rotate）",
  order: "按账号拆路由（order）",
};
const VIEW_LABELS = { connect: "快速开始", installed: "已安装", market: "订阅市场" };

/** Pending previews keyed by confirmToken. One-time use; pruned on every write. */
const pending = new Map();

/** Test helper: drop all pending confirmations. */
export function resetPendingConfirmations() {
  pending.clear();
}

function nowMs() {
  return Date.now();
}

function prunePending(now = nowMs()) {
  for (const [token, entry] of pending) {
    if (!entry || entry.expiresAt <= now) pending.delete(token);
  }
  while (pending.size > MAX_PENDING) {
    const oldest = pending.keys().next().value;
    if (oldest === undefined) break;
    pending.delete(oldest);
  }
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
      methods: listOf(p.methods).map((m) => ({
        index: m.index,
        type: m.type || "",
        label: m.label || (m.labels && (m.labels.zh || m.labels.en)) || "",
        keyless: m.keyless === true,
        hasPrompts: m.hasPrompts === true,
        hasSecretPrompt: m.hasSecretPrompt === true,
      })),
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
    github: item.github || null,
  };
}

function normalizeUpdate(u) {
  return {
    name: u.name, version: u.version || "", latest: u.latest || "", latestSource: u.latestSource || "npm",
    hasUpdate: u.hasUpdate === true, error: u.error || "", checkedAt: u.checkedAt || 0,
  };
}

/* ---------- preview / confirm machinery ---------- */

function createToken() {
  return crypto.randomBytes(12).toString("hex");
}

function confirmInstruction() {
  return "请把 preview 用简洁中文复述给用户，取得用户明确同意后，用完全相同的参数并带上 confirmToken 再调用一次才会真正执行；用户未同意时不要执行。";
}

/**
 * Shared preview → confirm gate.
 * @param action tool action id
 * @param rawArgs raw tool args (already includes optional confirmToken)
 * @param prepare () => { ok, args?, error?, preview?, details?, noChange? }
 * @param execute (normalizedArgs) => Promise<object>|object
 */
async function writeGate(action, rawArgs, prepare, execute) {
  const token = rawArgs && typeof rawArgs.confirmToken === "string" ? rawArgs.confirmToken.trim() : "";
  const prepared = prepare();
  if (!prepared || prepared.ok !== true) {
    return { status: "error", action, error: (prepared && prepared.error) || "参数无效" };
  }
  if (prepared.noChange) {
    return { status: "no_change", action, message: prepared.noChange, details: prepared.details || {} };
  }
  const normalized = prepared.args || {};
  const canonical = JSON.stringify(normalized);
  if (!token) {
    prunePending();
    const created = nowMs();
    const entry = {
      token: createToken(), action, args: canonical, preview: prepared.preview || "",
      details: prepared.details || {}, createdAt: created, expiresAt: created + CONFIRM_TTL_MS,
    };
    pending.set(entry.token, entry);
    return {
      status: "pending_confirmation",
      action,
      confirmToken: entry.token,
      expiresAt: new Date(entry.expiresAt).toISOString(),
      preview: entry.preview,
      details: entry.details,
      instruction: confirmInstruction(),
    };
  }
  prunePending();
  const entry = pending.get(token);
  if (!entry) {
    return { status: "error", action, error: "确认令牌无效、已使用或已过期。请不带 confirmToken 重新调用本工具获取预览，并向用户确认后再执行。" };
  }
  if (entry.action !== action) {
    pending.delete(token);
    return { status: "error", action, error: "确认令牌与操作不匹配，已作废。请重新预览并向用户确认。" };
  }
  if (entry.args !== canonical) {
    pending.delete(token);
    return { status: "error", action, error: "确认令牌与本次参数不匹配（参数在预览后发生了变化），已作废。请重新预览并向用户确认。" };
  }
  // One-time token: remove before executing so a duplicate concurrent call cannot run twice.
  pending.delete(token);
  try {
    const result = await execute(normalized);
    const ok = !(result && result.ok === false);
    return { status: ok ? "done" : "failed", action, ...(ok ? {} : { error: (result && result.error) || "操作失败" }), result };
  } catch (error) {
    return { status: "failed", action, error: errorText(error) };
  }
}

function asTrimmedString(value) {
  return typeof value === "string" ? value.trim() : "";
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

const CONFIRM_PROP = { type: "string", description: "可选。第一次调用不要传：会返回 pending_confirmation 预览和 confirmToken；用户明确同意后，用相同参数加上该 confirmToken 再调用一次才会执行。" };

function writeDescription(base) {
  return base + " 写操作：第一次调用（不带 confirmToken）只返回待确认预览，不会改动任何状态；必须先把预览复述给用户并取得明确同意，再用相同参数加 confirmToken 调用执行。";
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
    description: "读取 dsh-cuckoo 的 Magpie 使用指南全文（docs/magpie-guide.md）。遇到 Magpie 订阅插件的概念、接入流程、常见问题、工具用法或写操作确认规则时，先调用本工具阅读指南，再按指南调用其他 magpie_* 工具。",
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
    description: "只读：在 Magpie 订阅市场搜索插件（按包名、显示名、简介、provider 匹配）。返回匹配条目的包名、简介、来源、安装源与是否已安装。",
    properties: {
      query: { type: "string", description: "搜索关键词（服务名或插件名）；留空返回热门条目" },
      limit: { type: "integer", description: "最多返回条数，1–30，默认 10" },
    },
    async execute(args) {
      const svc = service();
      const market = await svc.market(false);
      const q = asTrimmedString(args.query).toLowerCase();
      const limit = Number.isFinite(Number(args.limit)) ? Math.max(1, Math.min(30, Math.floor(Number(args.limit)))) : 10;
      const items = listOf(market.items).filter((item) => {
        if (!q) return true;
        const summary = item.summary || {};
        const hay = [item.package, item.name, summary.zh, summary.en, ...(listOf(item.providerNames)), ...(listOf(item.providers)), item.source]
          .filter(Boolean).join(" ").toLowerCase();
        return hay.includes(q);
      });
      return { ok: true, source: market.source || "", stale: market.stale === true, total: items.length, shown: Math.min(items.length, limit), items: items.slice(0, limit).map(normalizeMarketItem) };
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
      return {
        ok: true, installed: out.installed === true, name: out.name || name, version: out.version || "",
        description: out.description || "", license: out.license || "", repository: out.repository || "", homepage: out.homepage || "",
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

  tools.push(textTool({
    name: "magpie_open",
    description: "让管理页切换视图/定位服务商（无需确认）：view=connect 打开快速开始，installed 打开已安装，market 打开订阅市场；带 provider 时打开该服务商详情弹窗，可配 tab=accounts|models|advanced。",
    properties: {
      view: { type: "string", enum: ["connect", "installed", "market"], description: "目标视图" },
      provider: { type: "string", description: "可选：要打开详情的服务商 provider id（会自动切到已安装视图）" },
      tab: { type: "string", enum: ["accounts", "models", "advanced"], description: "可选：详情弹窗页签，仅与 provider 一起使用" },
    },
    required: ["view"],
    async execute(args) {
      const result = requestUiNav({ view: args.view, provider: args.provider, tab: args.tab });
      if (!result.ok) return { ok: false, error: result.error };
      return { ok: true, seq: result.seq, target: result.target, message: "已请求管理页切换到「" + (VIEW_LABELS[result.target.view] || result.target.view) + "」" + (result.target.provider ? "并打开服务商 " + result.target.provider + " 的详情" : "") + "。" };
    },
  }));

  /* ---------- write tools: preview → confirm → execute ---------- */

  tools.push(textTool({
    name: "magpie_install",
    description: writeDescription("安装一个 Magpie 订阅插件（包名或安装源，例如 @magpie-community/xxx）。"),
    properties: {
      spec: { type: "string", description: "要安装的插件包名或安装源" },
      confirmToken: CONFIRM_PROP,
    },
    required: ["spec"],
    timeoutMs: 300000,
    async execute(args) {
      const svc = service();
      const spec = asTrimmedString(args.spec);
      return writeGate("install", args, () => {
        if (!spec) return { ok: false, error: "spec 不能为空" };
        if (/\s/.test(spec)) return { ok: false, error: "spec 不能包含空白字符" };
        const already = listOf(svc.status().installed).some((p) => p && p.name === spec);
        return {
          ok: true,
          args: { spec },
          preview: "安装 Magpie 订阅插件：" + spec + (already ? "（该插件已安装，安装将重新拉取并覆盖当前版本）" : "") + "。安装过程会下载依赖并热加载插件。",
          details: { action: "install", spec, alreadyInstalled: already },
        };
      }, async (a) => svc.install(a.spec));
    },
  }));

  tools.push(textTool({
    name: "magpie_uninstall",
    description: writeDescription("卸载一个已安装的 Magpie 插件（会移除它的 provider 与模型路由）。"),
    properties: {
      name: { type: "string", description: "已安装插件的包名" },
      confirmToken: CONFIRM_PROP,
    },
    required: ["name"],
    timeoutMs: 180000,
    async execute(args) {
      const svc = service();
      const name = asTrimmedString(args.name);
      return writeGate("uninstall", args, () => {
        if (!name) return { ok: false, error: "name 不能为空" };
        const found = findInstalled(svc, name);
        if (found.error) return { ok: false, error: found.error };
        const providers = listOf(svc.status().providers).filter((p) => p && p.spec === name).map((p) => p.id);
        return {
          ok: true,
          args: { name },
          preview: "卸载已安装的 Magpie 插件：" + name + "（当前版本 " + (found.entry.version || "未知") + "）。卸载后它的服务商路由" + (providers.length ? "（" + providers.join("、") + "）" : "") + "和模型会从 DSH 模型选择器移除。",
          details: { action: "uninstall", name, version: found.entry.version || "", providers },
        };
      }, async (a) => svc.uninstall(a.name));
    },
  }));

  tools.push(textTool({
    name: "magpie_update_plugin",
    description: writeDescription("把某个已安装的 Magpie 插件更新到最新版本（会重新安装并热加载插件）。"),
    properties: {
      name: { type: "string", description: "已安装插件的包名" },
      confirmToken: CONFIRM_PROP,
    },
    required: ["name"],
    timeoutMs: 300000,
    async execute(args) {
      const svc = service();
      const name = asTrimmedString(args.name);
      return writeGate("update_plugin", args, () => {
        if (!name) return { ok: false, error: "name 不能为空" };
        const found = findInstalled(svc, name);
        if (found.error) return { ok: false, error: found.error };
        const cached = (svc.pluginUpdatesState ? svc.pluginUpdatesState() : { updates: [] }).updates || [];
        const up = cached.find((u) => u && u.name === name);
        return {
          ok: true,
          args: { name },
          preview: "更新已安装的 Magpie 插件：" + name + "（当前版本 " + (found.entry.version || "未知") + (up && up.latest ? "，已知最新版本 " + up.latest : "") + "）。会重新安装并热加载插件。",
          details: { action: "update_plugin", name, from: found.entry.version || "", latest: (up && up.latest) || "" },
        };
      }, async (a) => svc.updatePlugin(a.name));
    },
  }));

  tools.push(textTool({
    name: "magpie_set_plugin_enabled",
    description: writeDescription("启用或停用一个已安装的 Magpie 插件。停用保留插件与账号数据但不再加载其 provider；启用则重新加载。"),
    properties: {
      name: { type: "string", description: "已安装插件的包名" },
      enabled: { type: "boolean", description: "true 启用，false 停用" },
      confirmToken: CONFIRM_PROP,
    },
    required: ["name", "enabled"],
    timeoutMs: 120000,
    async execute(args) {
      const svc = service();
      const name = asTrimmedString(args.name);
      const enabled = args.enabled === true ? true : args.enabled === false ? false : null;
      return writeGate("set_plugin_enabled", args, () => {
        if (!name) return { ok: false, error: "name 不能为空" };
        if (enabled === null) return { ok: false, error: "enabled 必须是 true 或 false" };
        const found = findInstalled(svc, name);
        if (found.error) return { ok: false, error: found.error };
        const currently = found.entry.enabled !== false;
        if (currently === enabled) return { ok: true, noChange: "插件 " + name + " 已经处于" + (enabled ? "启用" : "停用") + "状态，无需修改。", details: { name, enabled } };
        return {
          ok: true,
          args: { name, enabled },
          preview: (enabled ? "启用" : "停用") + " Magpie 插件：" + name + "。" + (enabled ? "启用后会重新加载它的服务商和模型路由。" : "停用后它的服务商与模型路由会从 DSH 模型选择器移除，插件和账号数据保留，可随时重新启用。"),
          details: { action: "set_plugin_enabled", name, from: currently, to: enabled },
        };
      }, async (a) => svc.setEnabled(a.name, a.enabled));
    },
  }));

  tools.push(textTool({
    name: "magpie_select_models",
    description: writeDescription("设置某个服务商（provider）暴露给 DSH 模型选择器的模型集合（完整替换，不是追加；空数组表示清空选择）。只有选中的模型才会出现在 DSH 模型选择器里。"),
    properties: {
      provider: { type: "string", description: "服务商 provider id" },
      models: { type: "array", items: { type: "string" }, description: "要启用的模型 id 列表（完整集合，替换原选择）；空数组表示清空" },
      confirmToken: CONFIRM_PROP,
    },
    required: ["provider", "models"],
    timeoutMs: 120000,
    async execute(args) {
      const svc = service();
      const provider = asTrimmedString(args.provider);
      return writeGate("select_models", args, () => {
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
        if (!added.length && !removed.length) return { ok: true, noChange: "模型选择没有变化，无需保存。", details: { provider, selectedModels: before } };
        const labelOf = (id) => { const m = known.get(id); return m && m.name && m.name !== id ? m.name + "（" + id + "）" : id; };
        const parts = [];
        if (added.length) parts.push("新增 " + added.map(labelOf).join("、"));
        if (removed.length) parts.push("移除 " + removed.map(labelOf).join("、"));
        return {
          ok: true,
          args: { provider, models: next },
          preview: "把服务商「" + providerLabel(p) + "」（" + provider + "）暴露给 DSH 的模型从 " + before.length + " 个改为 " + next.length + " 个：" + parts.join("；") + "。保存后会立即更新 DSH 模型选择器中的模型。",
          details: { action: "select_models", provider, providerName: providerLabel(p), before, after: next, added, removed },
        };
      }, async (a) => svc.setModelSelection(a.provider, a.models));
    },
  }));

  tools.push(textTool({
    name: "magpie_set_routing",
    description: writeDescription("设置某个服务商（provider）多账号的路由策略：quota（额度优先，默认）/ drain（用尽再换）/ rotate（每条消息轮换）/ order（按账号拆路由）。"),
    properties: {
      provider: { type: "string", description: "服务商 provider id" },
      routing: { type: "string", enum: ["quota", "drain", "rotate", "order"], description: "路由策略" },
      confirmToken: CONFIRM_PROP,
    },
    required: ["provider", "routing"],
    timeoutMs: 120000,
    async execute(args) {
      const svc = service();
      const provider = asTrimmedString(args.provider);
      return writeGate("set_routing", args, () => {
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
        if (p.routing === wanted) return { ok: true, noChange: "路由策略已经是 " + ROUTING_LABELS[wanted] + "，无需修改。", details: { provider, routing: wanted } };
        return {
          ok: true,
          args: { provider, routing: wanted },
          preview: "把服务商「" + providerLabel(p) + "」（" + provider + "，共 " + accounts.length + " 个账号）的账号路由策略从 " + (ROUTING_LABELS[p.routing] || p.routing || "未知") + " 改为 " + ROUTING_LABELS[wanted] + "。切换后从下一次选号开始生效。",
          details: { action: "set_routing", provider, providerName: providerLabel(p), from: p.routing || "", to: wanted },
        };
      }, async (a) => svc.setRouting(a.provider, a.routing));
    },
  }));

  tools.push(textTool({
    name: "magpie_set_quota_limit",
    description: writeDescription("设置某个服务商（provider）在 quota（额度优先）路由模式下的「额度使用上限」：整数百分比 1–100，默认 " + DEFAULT_QUOTA_LIMIT + "。只影响 quota 模式。"),
    properties: {
      provider: { type: "string", description: "服务商 provider id" },
      limit: { type: "integer", description: "额度使用上限百分比，1–100 的整数" },
      confirmToken: CONFIRM_PROP,
    },
    required: ["provider", "limit"],
    async execute(args) {
      const svc = service();
      const provider = asTrimmedString(args.provider);
      return writeGate("set_quota_limit", args, () => {
        if (!provider) return { ok: false, error: "provider 不能为空" };
        const found = findProvider(svc, provider);
        if (found.error) return { ok: false, error: found.error };
        const value = parseQuotaLimit(args.limit);
        if (value == null) return { ok: false, error: "额度使用上限必须是 1–100 的整数（百分比）" };
        const p = found.provider;
        const before = parseQuotaLimit(p.quotaLimit) ?? DEFAULT_QUOTA_LIMIT;
        if (before === value) return { ok: true, noChange: "额度使用上限已经是 " + value + "%，无需修改。", details: { provider, quotaLimit: value } };
        return {
          ok: true,
          args: { provider, limit: value },
          preview: "把服务商「" + providerLabel(p) + "」（" + provider + "）的额度使用上限从 " + before + "% 调整为 " + value + "%。只影响 quota（额度优先）路由模式，下一次选号起生效。",
          details: { action: "set_quota_limit", provider, providerName: providerLabel(p), from: before, to: value },
        };
      }, async (a) => svc.setQuotaLimit(a.provider, a.limit));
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
    "可用子命令：",
    "  /cuckoo start        打开「快速开始」，接入新服务",
    "  /cuckoo installed    打开「已安装」，管理插件与账号",
    "  /cuckoo market       打开「订阅市场」",
    "  /cuckoo status       查看 Magpie 状态摘要",
    "  /cuckoo guide        查看 Magpie 指南位置",
    "  /cuckoo open <provider>  打开指定服务商详情",
    "",
    "也可以直接问 AI，例如：「怎么接入新服务？」「模型为什么没出现？」「账号为什么在休息？」「额度上限怎么改？」",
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

  const nav = (target, message) => {
    const result = requestUiNav(target);
    if (!result.ok) return { kind: "error", text: result.error };
    return { kind: "success", text: message };
  };

  if (!raw || sub === "help" || sub === "?" || sub === "帮助" || sub === "菜单") return { kind: "success", text: menuText() };
  if (sub === "start" || sub === "connect" || sub === "快速开始" || sub === "开始" || sub === "接入") return nav({ view: "connect" }, "已打开 Magpie「快速开始」。");
  if (sub === "installed" || sub === "已安装" || sub === "管理") return nav({ view: "installed" }, "已打开 Magpie「已安装」。");
  if (sub === "market" || sub === "订阅市场" || sub === "市场") return nav({ view: "market" }, "已打开 Magpie「订阅市场」。");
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
      return nav({ view: "installed", provider: rest }, "已打开服务商「" + providerLabel(found) + "」（" + rest + "）的详情。");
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
          description: "Magpie 使用助手：打开快速开始/已安装/订阅市场，查看状态、指南或服务商详情",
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

export { getUiNav };
