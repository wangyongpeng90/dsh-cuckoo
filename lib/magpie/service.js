/**
 * The magpie plugin service: owns the loader child process, builds the route snapshot
 * (provider -> accounts -> DSH routes), registers adapters, and exposes operations
 * for the management page (market, install, login, accounts).
 */
import fs from "node:fs";
import path from "node:path";
import { log } from "../store.js";
import { adapterInstance } from "../provider.js";
import { MagpieHost } from "./host.js";
import { authPath, accountsOf, magpieDir, pluginTarget, readAuth, readInstalled, readRegistryCache, readCheckinState, writeCheckinState, readPrefs, writePrefs, removeAccount as removeStoredAccount, setPluginEnabled } from "./store.js";
import { setMagpieSnapshot, magpieRouteId } from "./state.js";
import { installPlugin, removePlugin } from "./install.js";
import { getMarket, fetchPackageDetail } from "./market.js";
import { protocolForNpm, encodeRequest } from "./protocol.js";
import { ensureLedgerDay } from "./ledger.js";

let current = null;

export function getMagpieService() {
  return current;
}

export async function startMagpie(ctx) {
  if (current) { try { current.dispose(); } catch (_) { /* old generation */ } }
  const service = new MagpieService(ctx);
  current = service;
  await service.start();
  return service;
}

function accountLabel(auth, key) {
  if (auth && typeof auth === "object") {
    for (const field of ["email", "accountId", "name", "user", "login", "label"]) {
      const value = auth[field];
      if (typeof value === "string" && value.trim()) return value.trim().slice(0, 60);
    }
  }
  return key.includes("#") ? key.split("#")[1] : "";
}

/**
 * Display labels for one provider's accounts: missing labels become 「账号 N」,
 * and duplicates get a " (2)" suffix. Two accounts of the same vendor often
 * carry the same display name (e.g. two WorkBuddy logins both report
 * wangyongpeng90); without the suffix both DSH routes would have the exact same
 * display name in the model picker.
 */
function accountDisplayLabels(auth, accounts) {
  const seen = new Map();
  return accounts.map((key, index) => {
    const base = accountLabel(auth[key], key) || ("账号 " + (index + 1));
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : base + " (" + n + ")";
  });
}

function applyModelSetting(m, s) {
  if (!s || typeof s !== "object") return m;
  const out = { ...m };
  if (typeof s.name === "string" && s.name) out.name = s.name;
  if (Number.isFinite(s.contextWindow) && s.contextWindow > 0) out.contextWindow = s.contextWindow;
  if (Number.isFinite(s.maxOutput) && s.maxOutput > 0) out.maxOutput = s.maxOutput;
  if (Array.isArray(s.efforts)) out.efforts = (m.efforts || []).filter((e) => s.efforts.includes(e.id));
  if (typeof s.image === "boolean") out.inputModalities = s.image ? ["text", "image"] : ["text"];
  return out;
}

function modelCatalogEntry(m) {
  return {
    id: m.id, name: m.name, contextWindow: m.contextWindow || 0, maxOutput: m.maxOutput || 0,
    free: m.free === true, rate: Number(m.rate) || 0, rateWas: Number(m.rateWas) || 0,
    efforts: (m.efforts || []).map((e) => ({ id: e.id, name: e.name || e.id })),
    image: Array.isArray(m.inputModalities) && m.inputModalities.includes("image"),
  };
}

function beijingDay(now = Date.now()) {
  return new Date(now + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function normalizeModels(raw, provider) {
  const entries = Array.isArray(raw)
    ? raw.filter(Boolean).map((m) => [m.id || m.name || "", m])
    : Object.entries(raw && typeof raw === "object" ? raw : {});
  const out = [];
  for (const [id, m] of entries) {
    if (!m || typeof m !== "object" || !id) continue;
    if (m.status === "deprecated") continue;
    const caps = m.capabilities && typeof m.capabilities === "object" ? m.capabilities : {};
    const input = caps.input && typeof caps.input === "object" ? caps.input : {};
    const variants = m.variants && typeof m.variants === "object" ? Object.keys(m.variants) : [];
    const contextWindow = Number(m.limit && m.limit.context) || 0;
    const maxOutput = Number(m.limit && m.limit.output) || 0;
    out.push({
      id,
      name: m.name || id,
      apiId: (m.api && m.api.id) || id,
      npm: (m.api && m.api.npm) || provider.npm || "@ai-sdk/openai-compatible",
      url: (m.api && m.api.url) || provider.api || "",
      contextWindow: contextWindow > 0 ? contextWindow : undefined,
      maxOutput: maxOutput > 0 ? maxOutput : undefined,
      efforts: variants.map((v) => ({ id: v, name: v })),
      inputModalities: input.image === true ? ["text", "image"] : ["text"],
      free: m.free === true,
      rate: typeof m.rate === "number" && Number.isFinite(m.rate) ? m.rate : 0,
      rateWas: typeof m.rateWas === "number" && Number.isFinite(m.rateWas) ? m.rateWas : 0,
    });
  }
  return out;
}

function notifyModels(ctx, providerId) {
  // 一次只发一个事件：以前 ctx.root 和 ctx 各发一遍、每个 route 又各发一遍，
  // 一次选中会触发 4 次 DSH 的 model catalog 重载（每次 ~75ms 长任务，页面像卡住）。
  let target = null;
  try { if (ctx && ctx.root && typeof ctx.root.emit === "function") target = ctx.root; } catch (_) { /* no root */ }
  if (!target && ctx && typeof ctx.emit === "function") target = ctx;
  if (!target) return;
  try { target.emit("llm/models-updated", providerId); } catch (_) { /* bus missing */ }
}

export class MagpieService {
  constructor(ctx) {
    this.ctx = ctx;
    this.host = new MagpieHost({ cwd: magpieDir(), onLog: (message) => log("magpie", message) });
    this.handle = null;
    this.snapshot = { providers: {}, routes: {} };
    this.loadResults = [];
    this.ready = false;
    this.error = "";
    this.logins = new Map();
    this._chain = Promise.resolve();
    this.disposed = false;
    this.checkinTimer = null;
    this.checkinRunning = false;
    this.ledgerTimer = null;
    this.rotation = {}; // 轮询状态：providerId → { key: turn 键, account: 当前账号 }
    this.rest = {}; // 账号休息：providerId → { accountKey: untilMs }
  }

  async start() {
    fs.mkdirSync(magpieDir(), { recursive: true });
    try {
      await this.host.start();
    } catch (error) {
      this.error = String(error && error.message ? error.message : error);
      log("magpie", "加载器启动失败：" + this.error);
      return;
    }
    this.scheduleCheckins();
    // 每天北京时间 0 点把我们的 usage 账本重置成 0（一分钟检查一次换日）
    ensureLedgerDay();
    if (!this.ledgerTimer) {
      this.ledgerTimer = setInterval(() => { ensureLedgerDay(); }, 60 * 1000);
      this.ledgerTimer.unref?.();
    }
    this.refresh().catch((error) => {
      this.error = String(error && error.message ? error.message : error);
      log("magpie", "初始化失败：" + this.error);
    });
  }

  /** Reload all enabled plugins in the child and rebuild routes. Serialized. */
  refresh() {
    const run = async () => {
      if (this.disposed) return;
      if (!this.host.child) await this.host.start();
      const installed = readInstalled().filter((p) => p.enabled);
      const plugins = installed.map((p) => ({ spec: p.name, target: pluginTarget(p.name), options: {} }));
      const prefs = readPrefs();
      const loaded = await this.host.request("load", { authPath: authPath(), directory: magpieDir(), plugins, optionValues: prefs.options }, 60000);
      this.loadResults = loaded && Array.isArray(loaded.results) ? loaded.results : [];
      for (const result of this.loadResults) { if (result && result.ok === false) log("magpie", "加载失败 " + result.spec + "：" + String(result.error || "").slice(0, 500)); }
      const providers = await this.host.request("providers", {}, 30000);
      this.providers = Array.isArray(providers) ? providers : [];
      this.modelCache = null; // 重新获取模型；之后的模型勾选变更复用这份列表，不再打网络
      await this.rebuild(this.providers);
      this.ready = true;
      this.error = "";
      void this.runCheckins().catch(() => {});
    };
    const next = this._chain.then(run, run);
    this._chain = next.catch(() => {});
    return next;
  }

  async rebuild(providers) {
    const auth = readAuth();
    const prefs = readPrefs();
    const snapshot = { providers: {}, routes: {} };
    for (const p of providers) {
      if (!p || typeof p.id !== "string") continue;
      const accounts = accountsOf(auth, p.id);
      // 默认一个都不选：没保存过选择的 provider 不暴露任何模型（用户要求：默认全部不选中）
      const selected = Array.isArray(prefs.modelSelection[p.id]) ? prefs.modelSelection[p.id] : [];
      const meta = {
        id: p.id, name: p.name || p.id, spec: p.spec || "", npm: p.npm || "", api: p.api || "",
        single: p.single === true, icon: p.icon || "",
        usage: p.usage === true, checkin: p.checkin === true,
        options: Array.isArray(p.options) ? p.options : [],
        optionValues: (prefs.options && prefs.options[p.id]) || {},
        selectedModels: selected,
        allModels: [],
        methods: Array.isArray(p.methods) ? p.methods : [], accounts: [],
        defaultModels: normalizeModels(p.configModels || {}, p).map((m) => ({ id: m.id, name: m.name, contextWindow: m.contextWindow || 0 })),
      };
      const labels = accountDisplayLabels(auth, accounts);
      const catalog = new Map();
      const perAccount = [];
      for (let ai = 0; ai < accounts.length; ai += 1) {
        const account = accounts[ai];
        let cached = this.modelCache && this.modelCache[account];
        if (!cached) {
          let result;
          try { result = await this.host.request("models", { provider: p.id, account }, 60000); }
          catch (error) { result = { ok: false, error: String(error && error.message ? error.message : error), models: p.configModels || {} }; }
          cached = {
            models: normalizeModels(result && result.models ? result.models : (p.configModels || {}), p),
            listError: result && result.ok === false ? String(result.error || "") : "",
          };
          if (!this.modelCache) this.modelCache = {};
          this.modelCache[account] = cached;
        }
        const modelSettings = (prefs.modelSettings && prefs.modelSettings[p.id]) || {};
        const models = cached.models.map((m) => (modelSettings[m.id] ? applyModelSetting(m, modelSettings[m.id]) : m));
        for (const m of models) if (!catalog.has(m.id)) catalog.set(m.id, modelCatalogEntry(m));
        perAccount.push({ account, models, listError: cached.listError || "" });
      }
      // 账号路由：order（默认）= 每个账号一条 DSH 路由；rotate = 合并成一条轮询路由，每条消息换下一个账号。
      const routing = accounts.length > 1 && prefs.routing && prefs.routing[p.id] === "rotate" ? "rotate" : "order";
      meta.routing = routing;
      if (routing === "rotate") {
        const routeId = magpieRouteId(p.id, accounts[0]);
        const visible = [...catalog.values()].filter((m) => selected.includes(m.id));
        snapshot.routes[routeId] = {
          routeId, providerId: p.id, account: accounts[0], accounts: accounts.slice(), routing: "rotate",
          name: meta.name + " · 账号轮询",
          npm: p.npm || "", api: p.api || "", models: visible,
          listError: perAccount.map((x) => x.listError).find(Boolean) || "",
        };
        for (let ai = 0; ai < accounts.length; ai += 1) {
          meta.accounts.push({
            key: accounts[ai],
            label: labels[ai],
            type: (auth[accounts[ai]] && auth[accounts[ai]].type) || "",
            routeId,
            name: snapshot.routes[routeId].name,
            models: visible.map((m) => ({ id: m.id, name: m.name, contextWindow: m.contextWindow || 0 })),
          });
        }
      } else {
        for (let ai = 0; ai < accounts.length; ai += 1) {
          const { account, models, listError } = perAccount[ai];
          const visible = selected ? models.filter((m) => selected.includes(m.id)) : models;
          const routeId = magpieRouteId(p.id, account);
          snapshot.routes[routeId] = {
            routeId, providerId: p.id, account,
            name: accounts.length <= 1 ? meta.name : meta.name + " · " + labels[ai],
            npm: p.npm || "", api: p.api || "", models: visible,
            listError: listError || "",
          };
          meta.accounts.push({
            key: account,
            label: labels[ai],
            type: (auth[account] && auth[account].type) || "",
            routeId,
            name: snapshot.routes[routeId].name,
            models: visible.map((m) => ({ id: m.id, name: m.name, contextWindow: m.contextWindow || 0 })),
          });
        }
      }
      meta.allModels = [...catalog.values()];
      snapshot.providers[p.id] = meta;
    }
    this.snapshot = snapshot;
    setMagpieSnapshot(snapshot);
    const ids = Object.keys(snapshot.routes);
    const llm = this.ctx && typeof this.ctx.get === "function" ? this.ctx.get("llm") : null;
    if (llm) {
      try {
        if (this.handle) this.handle.replace(ids);
        else if (ids.length > 0) this.handle = llm.registerAdapter(ids, adapterInstance(this.ctx));
      } catch (error) {
        log("magpie", "路由注册失败：" + String(error && error.message ? error.message : error));
      }
    }
    if (ids.length > 0) notifyModels(this.ctx, ids[0]);
  }

  status() {
    return {
      ok: true,
      ready: this.ready,
      error: this.error,
      installed: readInstalled(),
      loadResults: this.loadResults,
      providers: Object.values(this.snapshot.providers),
      routes: Object.values(this.snapshot.routes).map((r) => ({ routeId: r.routeId, providerId: r.providerId, account: r.account, name: r.name, modelCount: r.models.length, listError: r.listError || "" })),
      checkins: readCheckinState(),
    };
  }

  async market(force) {
    const market = await getMarket({ force: force === true });
    const installed = new Set(readInstalled().map((p) => p.name));
    return { ...market, items: market.items.map((item) => ({ ...item, installed: installed.has(item.package) })) };
  }

  /** Package metadata and README for the plugin detail dialog (installed package, else market item via npm/GitHub). */
  async detail(name) {
    const pkg = String(name || "");
    const installed = readInstalled().find((item) => item.name === pkg);
    const cache = readRegistryCache();
    const item = cache && Array.isArray(cache.items) ? cache.items.find((x) => x.package === pkg) : null;
    if (installed) {
      let meta = null;
      let readme = "";
      try { meta = JSON.parse(fs.readFileSync(path.join(pluginTarget(pkg), "package.json"), "utf8")); } catch (_) { meta = null; }
      try { readme = fs.readFileSync(path.join(pluginTarget(pkg), "README.md"), "utf8"); } catch (_) { readme = ""; }
      const repo = typeof (meta && meta.repository) === "string" ? meta.repository : (meta && meta.repository && meta.repository.url) || "";
      return {
        ok: true,
        installed: true,
        name: pkg,
        source: item ? item.source : "",
        version: (meta && meta.version) || installed.version || "",
        description: (meta && meta.description) || "",
        license: typeof (meta && meta.license) === "string" ? meta.license : (meta && meta.license && meta.license.type) || "",
        repository: repo,
        homepage: (meta && meta.homepage) || "",
        readme: readme.slice(0, 20000),
        providers: Object.values(this.snapshot.providers).filter((x) => x.spec === pkg).map((x) => ({ id: x.id, name: x.name, accounts: x.accounts.length })),
        users: item ? item.users || 0 : 0,
        likes: item ? item.likes || 0 : 0,
        github: item ? item.github || null : null,
      };
    }
    if (!item) return { ok: false, error: "没有找到这个插件：" + pkg };
    let npm = null;
    try { npm = await fetchPackageDetail(pkg, item); } catch (_) { npm = null; }
    return {
      ok: true,
      installed: false,
      name: pkg,
      source: item.source || "",
      version: (npm && npm.version) || item.version || "",
      description: (npm && npm.description) || (item.summary && (item.summary.zh || item.summary.en)) || "",
      license: (npm && npm.license) || "",
      repository: (npm && npm.repository) || (item.github && item.github.url) || "",
      homepage: (npm && npm.homepage) || "",
      readme: (npm && npm.readme) || "",
      updated: (npm && npm.updated) || "",
      weekly: npm ? npm.weekly || 0 : 0,
      providers: (item.providers || []).map((id) => ({ id, name: id, accounts: null })),
      users: item.users || 0,
      likes: item.likes || 0,
      github: item.github || null,
      installSpec: item.installSpec || pkg,
      summary: item.summary || null,
    };
  }

  /** auth.usage for every account of a provider (the provider detail dialog). */
  async usage(provider) {
    ensureLedgerDay();
    const p = this.snapshot.providers[provider];
    if (!p) return { ok: false, error: "没有这个 provider：" + provider };
    const accounts = p.accounts || [];
    const results = await Promise.all(accounts.map(async (a) => {
      try {
        const r = await this.host.request("usage", { provider, account: a.key }, 120000);
        if (r && r.ok) return { account: a.key, label: a.label, ok: true, usage: r.usage };
        return { account: a.key, label: a.label, ok: false, error: (r && r.error) || "读取失败" };
      } catch (error) {
        return { account: a.key, label: a.label, ok: false, error: String(error && error.message ? error.message : error) };
      }
    }));
    return { ok: true, provider, accounts: results, at: new Date().toISOString() };
  }

  async checkin(provider, account) {
    let r;
    try { r = await this.host.request("checkin", { provider, account }, 120000); }
    catch (error) { r = { ok: true, outcome: "failed", credit: 0, streak: 0, message: String(error && error.message ? error.message : error), until: "" }; }
    if (!r || r.ok === false) return { ok: false, error: (r && r.error) || "签到失败" };
    const result = {
      day: beijingDay(), at: new Date().toISOString(),
      outcome: r.outcome || "failed", credit: r.credit || 0, streak: r.streak || 0,
      message: r.message || "", until: r.until || "",
    };
    const state = readCheckinState();
    state.results[account] = result;
    writeCheckinState(state);
    return { ok: true, account, ...result };
  }

  checkinAuto(provider, on) {
    const state = readCheckinState();
    state.auto[provider] = on === true;
    writeCheckinState(state);
    if (on === true) setTimeout(() => { void this.runCheckins().catch(() => {}); }, 800).unref?.();
    return { ok: true, provider, on: on === true };
  }

  /** 每天每个账号一次：自动签到开着的 provider 里，今天还没成功过的账号才去签到。 */
  async runCheckins() {
    if (this.checkinRunning || this.disposed) return { ok: true, ran: 0 };
    this.checkinRunning = true;
    const today = beijingDay();
    let ran = 0;
    try {
      const state = readCheckinState();
      for (const id of Object.keys(state.auto)) {
        if (state.auto[id] !== true) continue;
        const p = this.snapshot.providers[id];
        if (!p) continue;
        for (const a of p.accounts || []) {
          const prev = state.results[a.key];
          const due = !prev || prev.day !== today || prev.outcome === "failed" || prev.outcome === "action_required";
          if (!due) continue;
          try { await this.checkin(id, a.key); ran += 1; } catch (error) { log("magpie", "自动签到失败：" + String(error && error.message ? error.message : error)); }
        }
      }
    } finally { this.checkinRunning = false; }
    return { ok: true, ran };
  }

  scheduleCheckins() {
    if (this.checkinTimer || this.disposed) return;
    this.checkinTimer = setInterval(() => { void this.runCheckins().catch(() => {}); }, 30 * 60 * 1000);
    this.checkinTimer.unref?.();
    const first = setTimeout(() => { void this.runCheckins().catch(() => {}); }, 5000);
    first.unref?.();
  }

  /** 模型勾选：只把选中的模型注册进 DSH 路由；ids 传 null 表示恢复全部。 */
  async setModelSelection(provider, ids) {
    const p = this.snapshot.providers[provider];
    if (!p) return { ok: false, error: "没有这个 provider：" + provider };
    const all = new Set((p.allModels || []).map((m) => m.id));
    const prefs = readPrefs();
    if (ids === null) delete prefs.modelSelection[provider];
    else {
      const clean = Array.from(new Set((Array.isArray(ids) ? ids : []).map(String).filter((id) => all.has(id))));
      prefs.modelSelection[provider] = clean;
    }
    writePrefs(prefs);
    if (this.providers) await this.rebuild(this.providers);
    const now = this.snapshot.providers[provider];
    return { ok: true, provider, selectedModels: now ? now.selectedModels : null };
  }

  /** 账号路由：order（默认，按账号拆路由）| rotate（轮询：每条消息换下一个账号，同一轮的工具调用留在同一账号）。 */
  async setRouting(provider, routing) {
    const p = this.snapshot.providers[provider];
    if (!p) return { ok: false, error: "没有这个 provider：" + provider };
    const value = routing === "rotate" ? "rotate" : "order";
    const prefs = readPrefs();
    if (!prefs.routing || typeof prefs.routing !== "object") prefs.routing = {};
    if (value === "order") delete prefs.routing[provider]; else prefs.routing[provider] = value;
    writePrefs(prefs);
    if (this.providers) await this.rebuild(this.providers);
    const now = this.snapshot.providers[provider];
    return { ok: true, provider, routing: now ? now.routing : value };
  }

  /**
   * 轮询取账号（In turn）：按「sessionId + user 消息条数」当 turn 键，换 turn 就换下一个账号；
   * 同一轮里的工具调用（messages 里 user 条数不变）留在同一个账号。
   * DSH 的 GenerateOptions 没有 turnId，只能这样推；purpose 的辅助请求不占轮次（generate 里固定走主账号）。
   */
  pickRotatingAccount(route, options) {
    const accounts = Array.isArray(route.accounts) && route.accounts.length ? route.accounts : [route.account];
    if (accounts.length <= 1) return route.account;
    const now = Date.now();
    const rests = (this.rest && this.rest[route.providerId]) || {};
    const pool = accounts.filter((a) => !(rests[a] && rests[a] > now));
    const pickFrom = pool.length ? pool : accounts;
    const msgs = options && Array.isArray(options.messages) ? options.messages : [];
    let userCount = 0;
    for (const m of msgs) if (m && m.role === "user") userCount += 1;
    const sid = options && options.sessionId !== undefined && options.sessionId !== null ? String(options.sessionId) : "";
    const key = sid + "|" + userCount;
    if (!this.rotation) this.rotation = {};
    const prev = this.rotation[route.providerId];
    if (prev && prev.key === key && pickFrom.includes(prev.account)) return prev.account;
    const i = prev ? pickFrom.indexOf(prev.account) : -1;
    const account = i >= 0 ? pickFrom[(i + 1) % pickFrom.length] : pickFrom[0];
    this.rotation[route.providerId] = { key, account };
    return account;
  }

  /** 轮询里失败换到下一个账号且成功了：下一轮从这个成功账号的下一个开始。 */
  noteRotatingAccount(route, account) {
    if (this.rotation && this.rotation[route.providerId]) {
      this.rotation[route.providerId] = { ...this.rotation[route.providerId], account };
    }
  }

  /** 当前轮询到的账号（purpose 的辅助请求用它，不占轮次）。 */
  currentRotatingAccount(route) {
    const p = this.rotation && this.rotation[route.providerId];
    return p ? p.account : "";
  }

  /** 账号休息（429 / 5xx 之后）：在 until 之前轮询不再选它，避免每条消息都先撞一次 429。 */
  restRotatingAccount(route, account, until) {
    if (!this.rest) this.rest = {};
    const m = this.rest[route.providerId] || (this.rest[route.providerId] = {});
    m[account] = Math.max(m[account] || 0, until);
  }

  /** 插件 auth.options 的开关（任意带 options 的插件通用）：存下后重新加载插件，模型列表可能随选项变。 */
  async setOption(provider, key, value) {
    const p = this.snapshot.providers[provider];
    if (!p) return { ok: false, error: "没有这个 provider：" + provider };
    if (!(p.options || []).some((o) => o.key === key)) return { ok: false, error: "这个 provider 没有选项 " + key };
    const prefs = readPrefs();
    prefs.options[provider] = { ...(prefs.options[provider] || {}), [key]: value === true };
    writePrefs(prefs);
    await this.refresh();
    return { ok: true, provider, key, value: value === true };
  }

  /** 模型设置（显示名 / 上下文窗口 / 输出上限 / 推理档位 / 图片输入）→ prefs.modelSettings，重建路由。 */
  async setModelSetting(provider, id, settings) {
    const p = this.snapshot.providers[provider];
    if (!p) return { ok: false, error: "没有这个 provider：" + provider };
    if (!(p.allModels || []).some((m) => m.id === id)) return { ok: false, error: "没有这个模型：" + id };
    const prefs = readPrefs();
    if (!prefs.modelSettings || typeof prefs.modelSettings !== "object") prefs.modelSettings = {};
    if (settings === null) {
      if (prefs.modelSettings[provider]) delete prefs.modelSettings[provider][id];
    } else {
      const s = settings && typeof settings === "object" ? settings : {};
      const clean = {};
      if (typeof s.name === "string" && s.name.trim()) clean.name = s.name.trim().slice(0, 120);
      if (s.contextWindow !== undefined && s.contextWindow !== null && String(s.contextWindow).trim() !== "") {
        const n = Number(s.contextWindow); if (Number.isFinite(n) && n > 0) clean.contextWindow = Math.floor(n);
      }
      if (s.maxOutput !== undefined && s.maxOutput !== null && String(s.maxOutput).trim() !== "") {
        const n = Number(s.maxOutput); if (Number.isFinite(n) && n > 0) clean.maxOutput = Math.floor(n);
      }
      if (Array.isArray(s.efforts)) clean.efforts = Array.from(new Set(s.efforts.filter((x) => typeof x === "string")));
      if (typeof s.image === "boolean") clean.image = s.image;
      prefs.modelSettings[provider] = prefs.modelSettings[provider] || {};
      prefs.modelSettings[provider][id] = clean;
    }
    writePrefs(prefs);
    if (this.providers) await this.rebuild(this.providers);
    return { ok: true };
  }

  /** 测试模型：对每个模型发一个极小的请求（max tokens 16，内容 "ping"），走真实对话同一套链路。 */
  async testModels(provider, ids) {
    const p = this.snapshot.providers[provider];
    if (!p) return { ok: false, error: "没有这个 provider：" + provider };
    const wanted = Array.from(new Set((Array.isArray(ids) ? ids : []).map(String)));
    const accounts = p.accounts || [];
    const runOne = async (id) => {
      let hit = null;
      for (const a of accounts) {
        const m = (this.modelCache && this.modelCache[a.key] ? this.modelCache[a.key].models : []).find((x) => x.id === id);
        if (m) { hit = { account: a.key, model: m }; break; }
      }
      if (!hit) return { id, ok: false, ms: 0, error: "没有账号提供这个模型" };
      const t0 = Date.now();
      try { const r = await this.testModelOnce(provider, hit.account, hit.model); return { id, ms: Date.now() - t0, ...r }; }
      catch (error) { return { id, ok: false, ms: Date.now() - t0, error: String(error && error.message ? error.message : error) }; }
    };
    const results = new Array(wanted.length);
    let next = 0;
    const worker = async () => { for (;;) { const i = next++; if (i >= wanted.length) return; results[i] = await runOne(wanted[i]); } };
    await Promise.all(Array.from({ length: Math.min(3, wanted.length) }, worker));
    return { ok: true, results };
  }

  async testModelOnce(provider, account, model) {
    const npm = model.npm || "";
    const protocol = protocolForNpm(npm);
    const body = encodeRequest(protocol, {
      messages: [{ role: "user", content: [{ type: "text", text: "ping" }] }],
      maxTokens: 16,
    }, model, new Map());
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 60000);
    try {
      const stream = this.host.fetchStream({
        provider, account, model: model.apiId || model.id, npm, protocol, url: "", method: "POST", headers: {},
        body: Buffer.from(JSON.stringify(body), "utf8").toString("base64"), session: "", effort: "",
      }, ctl.signal);
      const it = stream[Symbol.asyncIterator]();
      const first = await it.next();
      if (first.done) return { ok: false, error: "没有响应" };
      const head = first.value;
      if (!head || head.type !== "head") return { ok: false, error: "响应格式错误" };
      if (head.status < 200 || head.status >= 300) {
        const pieces = [];
        for (;;) { const nx = await it.next(); if (nx.done) break; if (nx.value && nx.value.type === "chunk") pieces.push(nx.value.data); }
        const text = Buffer.concat(pieces).toString("utf8").slice(0, 1200);
        let detail = text;
        try { const parsed = JSON.parse(text); detail = (parsed && parsed.error && (parsed.error.message || parsed.error.type)) || parsed.message || text; } catch (_) { /* plain text */ }
        return { ok: false, status: head.status, error: "HTTP " + head.status + (detail ? "：" + String(detail).slice(0, 500) : "") };
      }
      try { await it.return(); } catch (_) { /* abort the rest */ }
      return { ok: true, status: head.status };
    } catch (error) {
      return { ok: false, error: String(error && error.message ? error.message : error) };
    } finally { clearTimeout(timer); }
  }

  async install(spec) {
    const result = await installPlugin(spec);
    if (!result.ok) return result;
    try { await this.refresh(); } catch (error) { log("magpie", "安装后刷新失败：" + String(error && error.message ? error.message : error)); }
    return { ok: true, spec: result.spec };
  }

  async uninstall(name) {
    const result = await removePlugin(name);
    if (!result.ok) return result;
    try { await this.refresh(); } catch (error) { log("magpie", "卸载后刷新失败：" + String(error && error.message ? error.message : error)); }
    return { ok: true };
  }

  async setEnabled(name, enabled) {
    setPluginEnabled(name, enabled);
    try { await this.refresh(); } catch (error) { log("magpie", "切换后刷新失败：" + String(error && error.message ? error.message : error)); }
    return { ok: true };
  }

  async loginNext(provider, method, inputs) {
    return this.host.request("nextPrompt", { provider, method, inputs: inputs || {} }, 30000);
  }

  async loginAuthorize(provider, method, inputs) {
    return this.host.request("authorize", { provider, method, inputs: inputs || {} }, 120000);
  }

  async loginApiKey(provider, method, inputs, key, account) {
    const result = await this.host.request("apiKey", { provider, method, inputs: inputs || {}, key: key || "", account: account || "" }, 120000);
    if (result && result.ok) { try { await this.refresh(); } catch (error) { log("magpie", "登录后刷新失败：" + String(error && error.message ? error.message : error)); } }
    return result;
  }

  /** Start awaiting a sign-in's callback in the background; the page polls loginResult. */
  loginCallback(session, code) {
    const held = this.logins.get(session);
    if (held && held.status === "pending") return { pending: true };
    this.logins.set(session, { status: "pending" });
    this.host.request("callback", { session, code: code || "" }, 0).then(async (result) => {
      if (result && result.ok) {
        this.logins.set(session, { status: "ok", provider: result.provider, account: result.account });
        try { await this.refresh(); } catch (error) { log("magpie", "登录后刷新失败：" + String(error && error.message ? error.message : error)); }
      } else {
        this.logins.set(session, { status: "error", error: (result && result.error) || "登录失败" });
      }
    }).catch((error) => {
      this.logins.set(session, { status: "error", error: String(error && error.message ? error.message : error) });
    });
    return { pending: true };
  }

  loginResult(session) {
    return this.logins.get(session) || { status: "unknown" };
  }

  async loginCancel(session) {
    try { await this.host.request("cancel", { session }, 5000); } catch (_) { /* 已经结束 */ }
    const held = this.logins.get(session);
    if (held && held.status === "pending") this.logins.set(session, { status: "error", error: "已取消" });
    return { ok: true };
  }

  async removeAccount(provider, account) {
    const removed = removeStoredAccount(provider, account);
    if (removed) { try { await this.refresh(); } catch (error) { log("magpie", "删除账号后刷新失败：" + String(error && error.message ? error.message : error)); } }
    return { ok: true, removed };
  }

  dispose() {
    this.disposed = true;
    if (this.checkinTimer) { clearInterval(this.checkinTimer); this.checkinTimer = null; }
    if (this.ledgerTimer) { clearInterval(this.ledgerTimer); this.ledgerTimer = null; }
    try { this.host.stop(); } catch (_) { /* gone */ }
    try { if (this.handle) this.handle(); } catch (_) { /* already gone */ }
    this.handle = null;
    setMagpieSnapshot({ providers: {}, routes: {} });
    if (current === this) current = null;
  }
}
