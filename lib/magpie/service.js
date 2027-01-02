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
import { authPath, accountsOf, magpieDir, pluginTarget, readAuth, readInstalled, readRegistryCache, readCheckinState, writeCheckinState, readPrefs, writePrefs, readRests, writeRests, removeAccount as removeStoredAccount, setPluginEnabled, readMarketSource, writeMarketSource, readUsageSnapshot, writeUsageSnapshot } from "./store.js";
import { setMagpieSnapshot, magpieRouteId } from "./state.js";
import { installPlugin, removePlugin } from "./install.js";
import { getMarket, fetchPackageDetail, fetchPluginLatest, normalizeMarketSource, NPMMIRROR } from "./market.js";
import { providerDisplayName, providerDisplayNames } from "./display-name.js";
import { compareVersions } from "../update.js";
import { protocolForNpm, encodeRequest } from "./protocol.js";
import { ensureLedgerDay } from "./ledger.js";
import { exportAccounts } from "./account-export.js";
import { localVersion } from "../update.js";
import { dueRenewals, secretOf, authChanged, retryAfter, refreshLeadOf } from "./hooks.js";
import { REST_MS } from "./rests.js";
import { parseQuotaLimit, quotaLimitOr } from "./quota-limit.js";
import { currentSessionAccountKey, orderSessionAccounts } from "./session-accounts.js";


let current = null;

/** 账号详情「最近活跃会话」的时间窗口：只统计 serving.json 中 at 落在最近 5 分钟内的会话。 */
export const RECENT_SESSION_WINDOW_MS = 5 * 60 * 1000;

// 跨热重载代际的刷新交接：lib/hotload.js 每次重建都会生成新的模块图，模块内的 current 在旧一代和
// 新一代之间不共享。旧一代上仍在途的安装/更新/登录等回调完成后会调用旧一代的 refresh()；旧一代已被
// dispose 时不能静默丢弃，否则新装插件只写进 package.json、当前一代的 providers 仍是安装前的清单。
// 用 globalThis 上的共享状态而不是模块内变量：新旧两代模块图读写的必须是同一份。
// 见 docs/requirements/261229-r4cc0n-raccoon-provider.md。
const GENERATION_KEY = Symbol.for("dsh-cuckoo.magpie.generation");

function generationState() {
  let state = globalThis[GENERATION_KEY];
  if (!state || typeof state !== "object") {
    state = { current: null, pendingRefresh: false };
    try { globalThis[GENERATION_KEY] = state; } catch (_) { /* 全局槽写不进时退化为原有行为 */ }
  }
  return state;
}

function publishCurrent(service) {
  try { generationState().current = service; } catch (_) { /* 全局槽写不进时退化为原有行为 */ }
}

function publishedCurrent() {
  try {
    const service = generationState().current;
    return service && typeof service.refresh === "function" ? service : null;
  } catch (_) { return null; }
}

/** 没有可接手的存活一代（新旧交替的空窗）：先记下待刷新，等下一代 start() 后补跑一轮。 */
function markPendingRefresh() {
  try { generationState().pendingRefresh = true; } catch (_) { /* 记不下就只能靠页面刷新 */ }
}

function takePendingRefresh() {
  try {
    const state = generationState();
    const pending = state.pendingRefresh === true;
    state.pendingRefresh = false;
    return pending;
  } catch (_) { return false; }
}

export function getMagpieService() {
  return current;
}

export async function startMagpie(ctx) {
  if (current) { try { current.dispose(); } catch (_) { /* old generation */ } }
  const service = new MagpieService(ctx);
  current = service;
  publishCurrent(service);
  await service.start();
  return service;
}

function errText(error) {
  return String(error && error.message ? error.message : error);
}

/*
 * 崩溃防护（见 docs/requirements/261229-magpie-stability-usage-image.md）：
 * MagpieService 跑在 DSH host 主进程里，app-boot 的 installFailLoud 会把任何未捕获异常 / 未处理的 rejection
 * 当作致命错误直接退出整个 host。所以后台计时器、事件回调里不允许有异常冒泡：同步 throw 与返回 Promise 的
 * rejection 都在这里收口成一行日志；句柄统一放进 this._timers，dispose() 一次性清空，旧一代不会再触发。
 * 不选 process.on('uncaughtException') 兜底：那会吞掉别的插件和 DSH 自己的错误，掩盖真正的问题。
 */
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
    ...(m.tag ? { tag: m.tag } : {}),
    ...(m.decides === true ? { decides: true } : {}),
    ...(m.searches === true ? { searches: true } : {}),
    ...(Array.isArray(m.also) && m.also.length ? { also: m.also } : {}),
  };
}

/**
 * 从 DSH 的 messages 推「这是用户第几次说话（turn）」和「是否在一轮中间（within）」。
 * 和 magpie 的 turnOf 一个思路：真用户消息（source.kind === 'user'）才开启新一轮；
 * 注入的 system-reminder（kind 是 agent-instructions / runtime-context / time-context …）不算；
 * assistant 回答过之后还没出现新的真用户消息 → within（工具结果回来 / 注入内容续轮）。
 * DSH 的 GenerateOptions 没有 turnId，只能从 messages 推。
 */
function turnInfoOf(options) {
  const msgs = options && Array.isArray(options.messages) ? options.messages : [];
  let turn = 0;
  let within = false;
  let answered = false;
  for (const m of msgs) {
    if (!m) continue;
    if (m.role === "assistant") { answered = true; continue; }
    if (m.role === "tool") { within = true; continue; }
    if (m.role !== "user") continue;
    const kind = m.source && typeof m.source === "object" ? m.source.kind : "";
    const said = !kind || kind === "user";
    if (said) { turn += 1; within = false; }
    else if (answered) { within = turn > 0; }
    answered = false;
  }
  return { turn, within };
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
      // 模型级 magpie 字段（decides/searches/searchTool/tag/also/former/serviceTiers），loader 已归一化，原样带过
      ...(m.decides === true ? { decides: true } : {}),
      ...(m.searches === true ? { searches: true } : {}),
      ...(m.searchTool === true ? { searchTool: true } : {}),
      ...(typeof m.tag === "string" && m.tag ? { tag: m.tag } : {}),
      ...(Array.isArray(m.also) && m.also.length ? { also: m.also } : {}),
      ...(Array.isArray(m.former) && m.former.length ? { former: m.former } : {}),
      ...(Array.isArray(m.serviceTiers) && m.serviceTiers.length ? { serviceTiers: m.serviceTiers } : {}),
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
    // 仅单测注入：替换 pnpm 安装/卸载（见 scripts/test-magpie-plugin-update-reload.mjs）；生产走 install.js 的默认实现。
    this._installPlugin = installPlugin;
    this._removePlugin = removePlugin;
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
    this.sticks = {}; // 轮询的会话粘性：providerId → sessionId → { account, at }（上一轮谁答的）
    this.rest = readRests(); // 账号休息：providerId → { accountKey: { until, status, error, at } }（落盘，热重载后还在）
    // 「用尽再换」轮询（routing === "drain"）：providerId → { account, at }，当前正在用的账号（落盘，热重载/重启后还在）
    this.drains = {};
    try { this.drains = JSON.parse(fs.readFileSync(path.join(magpieDir(), "drains.json"), "utf8")) || {}; } catch (_) { /* 没有就空 */ }
    // 每个 DSH 会话最近一次用的 magpie provider / 实际回答的账号（左侧账号卡片用；落盘，热重载/重启后还在）
    this.serving = {};
    try { this.serving = JSON.parse(fs.readFileSync(path.join(magpieDir(), "serving.json"), "utf8")) || {}; } catch (_) { /* 没有就空 */ }
    this.usageCache = new Map(); // provider|account → { at, value }：账号额度读数的短缓存（60s）
    // 服务商详情「上次刷新」的用量快照：providerId → { accounts, at, lastRefreshAt }（落盘到 usage-snapshot.json）。
    // 打开详情只读它，不请求上游；只有手动刷新（usage(refresh:true)）与用量卡按钮（usageAction）重读成功时更新。
    // 后台额度轮询（refreshQuotaUsage）和状态栏胶囊的 accountUsage 不更新这里，避免用户没点刷新时间却在变。
    // 见 docs/requirements/261229-n5g5q2-magpie-manual-usage-refresh.md。
    this.usageSnapshots = readUsageSnapshot();
    // 额度轮询（routing === "quota"）的在途计数：providerId|account → 进行中的请求数（纯内存，不落盘）。
    // 选号时优先挑在途数为 0 的账号，让同一账号尽量不并发；热重载/重启后归零。
    // 见 docs/requirements/261229-csc6t7-magpie-account-rotation.md。
    this.inFlight = new Map();
    this.quotaRefreshAt = 0; // 上次后台刷新 usage 的时间（节流用）
    // 额度优先（quota）的「额度使用上限」：providerId → 1–100 的整数百分比（默认 80），落盘在 prefs.json。
    // 构造时就读一次，保证热重载接力 / 未 rebuild 时也按用户配置（缺省 80）选号；rebuild 与 setQuotaLimit 同步更新。
    // 见 docs/requirements/261229-o6npsf-magpie-quota-usage-limit.md。
    this.quotaLimits = readPrefs().quotaLimit;
    // 已安装 magpie 插件的更新检查：name → { name, version, latest, hasUpdate, error, checkedAt }。
    // 落盘到 plugin-updates.json，热重载 / 重启后还在；不自动安装，只在用户点「更新」时安装。
    this.pluginUpdates = {};
    try { this.pluginUpdates = JSON.parse(fs.readFileSync(this.pluginUpdatesPath(), "utf8")) || {}; } catch (_) { this.pluginUpdates = {}; }
    this.pluginUpdateAt = 0;
    this.pluginUpdateChecking = null;
    this.pluginUpdateTimer = null;
    // 所有后台计时器句柄（见 safeTimer）；dispose() 统一清理，热重载后旧一代不会再被触发。
    this._timers = new Set();
    // 后台主动续期（插件 auth.refresh / keepAlive / refreshLead，magpie keepSignedIn）：
    // 账号 key → { secret, at, n, gone }，用于失败退避；只存在内存里，重启后重新按到期时间判断。
    // 见 docs/requirements/261229-h00k5x-magpie-hooks-compat.md。
    this.renewFailed = new Map();
    this.renewTimer = null;
    this.renewRunning = false;
    this.renewAt = 0; // 下一次检查续期的时间（毫秒；0 = 未排程）
  }

  /**
   * 受管计时器：回调同步 throw 或返回 rejected Promise 都只记日志，绝不让异常逃到 host 进程。
   * kind 是 'timeout' 或 'interval'；disposed 之后到期的回调直接丢弃。
   */
  safeTimer(kind, ms, label, fn) {
    const handle = (kind === "interval" ? setInterval : setTimeout)(() => {
      if (this.disposed) return;
      try {
        const out = fn();
        if (out && typeof out.then === "function") out.then(undefined, (error) => log("magpie", label + "失败：" + errText(error)));
      } catch (error) {
        log("magpie", label + "失败：" + errText(error));
      }
    }, ms);
    handle.unref?.();
    this._timers.add(handle);
    return handle;
  }

  clearTimer(handle) {
    if (!handle) return;
    try { clearTimeout(handle); clearInterval(handle); } catch (_) { /* already gone */ }
    this._timers.delete(handle);
  }

  pluginUpdatesPath() {
    return path.join(magpieDir(), "plugin-updates.json");
  }

  savePluginUpdates() {
    try { fs.mkdirSync(magpieDir(), { recursive: true }); fs.writeFileSync(this.pluginUpdatesPath(), JSON.stringify(this.pluginUpdates, null, 2), "utf8"); } catch (_) { /* 写盘失败不影响内存结果 */ }
  }

  /**
   * 热重载的「接力」：swap() 会先 dispose 旧一代（adapter 被注销、snapshot 清空），
   * 新一代要重新 spawn 加载器 → load 插件 → 拉 7 个账号的模型列表 → rebuild，实测 ~14s。
   * 这段时间任何请求都会 NO_ADAPTER。这里先把上一代最后一份 snapshot 恢复并立刻注册 adapter，
   * 让请求继续按旧路由走（会由新 service 处理），等 refresh 的 rebuild 用新 snapshot 替换。
   */
  restoreCarryOver() {
    const carry = globalThis.__dshCuckooMagpieCarry;
    if (!carry || !carry.snapshot || !carry.snapshot.routes) return;
    const ids = Object.keys(carry.snapshot.routes);
    if (ids.length === 0) return;
    this.snapshot = carry.snapshot;
    setMagpieSnapshot(this.snapshot);
    const llm = this.ctx && typeof this.ctx.get === "function" ? this.ctx.get("llm") : null;
    if (!llm) return;
    try {
      this.handle = llm.registerAdapter(ids, adapterInstance(this.ctx));
      log("magpie", "热重载：先用上一代 snapshot 注册 " + ids.length + " 条路由（refresh 完成后替换）");
    } catch (error) {
      log("magpie", "热重载：恢复旧路由失败：" + String(error && error.message ? error.message : error));
    }
  }

  async start() {
    fs.mkdirSync(magpieDir(), { recursive: true });
    publishCurrent(this);
    this.restoreCarryOver();
    try {
      await this.host.start();
    } catch (error) {
      this.error = String(error && error.message ? error.message : error);
      log("magpie", "加载器启动失败：" + this.error);
      return;
    }
    this.scheduleCheckins();
    // 每天北京时间 0 点把我们的 usage 账本重置成 0（一分钟检查一次换日）
    try { ensureLedgerDay(); } catch (error) { log("magpie", "账本换日失败：" + errText(error)); }
    if (!this.ledgerTimer) {
      this.ledgerTimer = this.safeTimer("interval", 60 * 1000, "账本换日", () => ensureLedgerDay());
    }
    this.refresh().catch((error) => {
      this.error = errText(error);
      log("magpie", "初始化失败：" + this.error);
    });
    // 新旧交替空窗里收到过旧一代转来的刷新请求：等首轮 refresh 排进 _chain 后再补排一轮（串行执行，
    // 不会并发 load）；首轮 refresh 本身已读到新清单时，这一轮是幂等的重载。
    if (takePendingRefresh()) {
      log("magpie", "热重载交接：补跑新旧交替期间挂起的刷新");
      this.refresh().catch((error) => log("magpie", "热重载交接刷新失败：" + errText(error)));
    }
    // 后台更新检查：启动约 20 秒后查一次（等 refresh 完成），之后每 6 小时一次；只更新「可更新」状态，不自动安装。
    // 方法存在性检查：热重载曾在源文件半成品时抓到「有计时器、没有 checkPluginUpdates」的构建，
    // 旧写法 20 秒后直接 TypeError 打崩整个 DSH host。现在由 safeTimer 兜底，且缺方法时不排程。
    if (!this.pluginUpdateTimer && typeof this.checkPluginUpdates === "function") {
      this.pluginUpdateFirst = this.safeTimer("timeout", 20000, "后台检查插件更新", () => this.checkPluginUpdates(false));
      this.pluginUpdateTimer = this.safeTimer("interval", 6 * 60 * 60 * 1000, "后台检查插件更新", () => this.checkPluginUpdates(false));
    }
    // 额度轮询的后台额度刷新：refresh 完成约 5 秒后刷一次，之后每 60 秒一次（refreshQuotaUsage 自身也节流）。
    // 只对 routing === "quota" 且插件有 usage hook 的 provider 读；失败只记日志。
    if (!this.quotaTimer && typeof this.refreshQuotaUsage === "function") {
      this.quotaFirstTimer = this.safeTimer("timeout", 5000, "后台刷新额度", () => this.refreshQuotaUsage(true));
      this.quotaTimer = this.safeTimer("interval", 60 * 1000, "后台刷新额度", () => this.refreshQuotaUsage(true));
    }
    // 后台主动续期：refresh 完成后按各账号到期时间排程（见 docs/requirements/261229-h00k5x-magpie-hooks-compat.md）。
    this.scheduleKeepAlive(8000);
  }

  /**
   * Reload all enabled plugins in the child and rebuild routes. Serialized.
   *
   * 热重载交接（见 docs/requirements/261229-r4cc0n-raccoon-provider.md）：
   * swap() 会先 dispose 旧一代再启动新一代；如果此时旧一代上还有在途的安装/更新/登录等请求，
   * 它们完成后调用的 this.refresh() 落在已 disposed 的旧一代上。旧一代的 host 已停止，不能自己再加载，
   * 但也不能静默丢弃——否则新装的插件只写进了 package.json，当前一代的 providers 仍是安装前的清单
   * （管理页因此显示「这个插件没有提供可用的 provider」）。这里把刷新转交给全局注册的当前一代。
   * 不选「新一代启动后无条件再 refresh 一次」：那会每次热重载都多跑一轮加载与模型拉取（实测约十几秒），
   * 而交接只在真的发生过期 refresh 时才触发。
   */
  refresh() {
    if (this.disposed) {
      const next = publishedCurrent();
      if (next && next !== this && next.disposed !== true) {
        log("magpie", "热重载交接：旧一代的刷新请求已转交当前一代");
        return next.refresh();
      }
      // 旧一代已 dispose、新一代还没发布（swap 的 build/import 空窗）：不能丢，挂起到下一代启动。
      markPendingRefresh();
      log("magpie", "热重载交接：当前没有存活的一代，刷新请求已挂起，等新一代启动后补跑");
      return Promise.resolve();
    }
    const run = async () => {
      if (this.disposed) return;
      if (!this.host.child) await this.host.start();
      if (this.disposed) return;
      const installed = readInstalled().filter((p) => p.enabled);
      const plugins = installed.map((p) => ({ spec: p.name, target: pluginTarget(p.name), options: {} }));
      const prefs = readPrefs();
      // 与 pnpm 安装/更新/卸载互斥：见 withPluginFsLock。load 期间 node_modules 不会被改写。
      const loaded = await this.withPluginFsLock(() => this.host.request("load", { authPath: authPath(), directory: magpieDir(), plugins, optionValues: prefs.options }, 60000));
      if (this.disposed) return;
      this.loadResults = loaded && Array.isArray(loaded.results) ? loaded.results : [];
      for (const result of this.loadResults) { if (result && result.ok === false) log("magpie", "加载失败 " + result.spec + "：" + String(result.error || "").slice(0, 500)); }
      if (this.disposed) return;
      const providers = await this.host.request("providers", {}, 30000);
      if (this.disposed) return;
      this.providers = Array.isArray(providers) ? providers : [];
      this.modelCache = null; // 重新获取模型；之后的模型勾选变更复用这份列表，不再打网络
      await this.rebuild(this.providers);
      if (this.disposed) return;
      this.ready = true;
      this.error = "";
      // 插件清单/账号变化后重新排程后台续期（新登录的账号也要按到期时间续）
      this.scheduleKeepAlive(1000);
      void this.runCheckins().catch(() => {});
    };
    const next = this._chain.then(run, run);
    this._chain = next.catch(() => {});
    return next;
  }

  /**
   * 互斥执行「改写插件目录的操作」（pnpm 安装/更新/卸载）与 loader 的 load 请求
   * （见 docs/requirements/261231-gd8f3i-magpie-plugin-update-reload.md）。
   *
   * pnpm 更新时会替换 node_modules/<pkg> 链接并可能清理旧版本的 .pnpm 目录；如果此时 refresh 正在 load，
   * 可能读到半更新的入口或旧目录被删的瞬间（ENOENT）。用一条 Promise 链把两类操作串行化：
   * load 要么在 pnpm 开始前完成，要么等 pnpm 完成后再读新链接。锁放在 globalThis 上，跨热重载代际共享：
   * 旧一代在途的安装仍在改写同一个插件目录，新一代的首轮 refresh 也必须等它落盘完成。
   * 不用「更新后重启 loader 子进程」：stop() 会 failAll 打断正在进行的对话流与登录会话；
   * 入口按 realpath 重新解析已能让常驻 loader 加载到新版本，无需杀掉进程。
   */
  withPluginFsLock(fn) {
    const key = Symbol.for("dsh-cuckoo.magpie.pluginFsLock");
    let state;
    try { state = globalThis[key]; } catch (_) { state = null; }
    if (!state || typeof state !== "object") {
      state = { chain: Promise.resolve() };
      try { globalThis[key] = state; } catch (_) { /* 写不进全局槽时退化为本代内的锁 */ }
    }
    const run = state.chain.then(fn, fn);
    state.chain = run.then(() => {}, () => {});
    return run;
  }

  async rebuild(providers) {
    const auth = readAuth();
    const prefs = readPrefs();
    // 把 prefs 里的阈值同步进内存缓存（含旧 prefs 缺字段时的默认 80），选号直接读 this.quotaLimits，不读盘。
    this.quotaLimits = { ...(prefs.quotaLimit || {}) };
    const snapshot = { providers: {}, routes: {} };
    for (const p of providers) {
      if (!p || typeof p.id !== "string") continue;
      const accounts = accountsOf(auth, p.id);
      // 默认一个都不选：没保存过选择的 provider 不暴露任何模型（用户要求：默认全部不选中）
      const selected = Array.isArray(prefs.modelSelection[p.id]) ? prefs.modelSelection[p.id] : [];
      const meta = {
        id: p.id, name: p.name || p.id, spec: p.spec || "", npm: p.npm || "", api: p.api || "",
        displayName: p.displayName || providerDisplayName(p.id, p.name),
        single: p.single === true, icon: p.icon || "",
        usage: p.usage === true, checkin: p.checkin === true,
        // 通用 hook 能力标记（由 loader 按插件实际提供的 hook 得出，不认插件名）：
        // actions（auth.action 用量卡按钮）、calls（auth.calls 外部调用记录）、
        // importable/importFrom/importFroms（auth.import 从文件导入账号）、
        // renews/renewLead（auth.refresh 后台续期，magpie keepSignedIn）、
        // website/decide/searches/deferredTools/passthrough（provider 级 magpie 字段）。
        // 见 docs/requirements/261229-h00k5x-magpie-hooks-compat.md。
        actions: p.actions === true, calls: p.calls === true,
        importable: p.importable === true, importFrom: p.importFrom || "", importFroms: p.importFroms || null,
        renews: p.renews === true, renewLead: Number(p.renewLead) || 0,
        website: p.website || "",
        decide: p.decide === true, searches: p.searches === true, deferredTools: p.deferredTools === true, passthrough: p.passthrough === true,
        options: Array.isArray(p.options) ? p.options : [],
        optionValues: (prefs.options && prefs.options[p.id]) || {},
        selectedModels: selected,
        allModels: [],
        methods: Array.isArray(p.methods) ? p.methods : [], accounts: [],
        defaultModels: normalizeModels(p.configModels || {}, p).map((m) => ({ id: m.id, name: m.name, contextWindow: m.contextWindow || 0 })),
      };
      const labels = accountDisplayLabels(auth, accounts);
      const catalog = new Map();
      // 轮询路由（drain / rotate）把多个账号的模型合并成一条 DSH 路由；合并时按完整模型对象取第一份，
      // 不能拿 modelCatalogEntry() 的结果当路由模型——那是给管理页展示用的精简条目，没有 inputModalities。
      // 丢了 inputModalities，DSH 会把模型当纯文本：用户发的图片被替换成 omitted 占位，read_image / CUA 截图也报 MODEL_DOES_NOT_SUPPORT_IMAGES。
      const mergedModels = new Map();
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
        if (this.disposed) return;
        const modelSettings = (prefs.modelSettings && prefs.modelSettings[p.id]) || {};
        const models = cached.models.map((m) => (modelSettings[m.id] ? applyModelSetting(m, modelSettings[m.id]) : m));
        for (const m of models) {
          if (!catalog.has(m.id)) catalog.set(m.id, modelCatalogEntry(m));
          if (!mergedModels.has(m.id)) mergedModels.set(m.id, m);
        }
        perAccount.push({ account, models, listError: cached.listError || "" });
      }
      // 账号路由：默认 quota（额度优先）= 合并成一条路由，优先用额度窗口重置更早的账号，尽量不并发；
      // drain（用尽再换）= 一个账号用到 429 再换下一个；rotate = 每条消息换下一个账号；order = 每个账号一条 DSH 路由。
      // 只有用户显式选过（setRouting 把所选模式写进 prefs.routing，包括 order）才按所选取；没存过 → quota。
      // 见 docs/requirements/261229-csc6t7-magpie-account-rotation.md。
      const saved = prefs.routing && typeof prefs.routing[p.id] === "string" ? prefs.routing[p.id] : "";
      const wanted = saved === "rotate" || saved === "order" || saved === "drain" || saved === "quota" ? saved : "quota";
      const routing = accounts.length > 1 ? wanted : "order";
      meta.routing = routing;
      // 额度优先（quota）的「额度使用上限」：每个 provider 当前生效值（缺省 80），供 UI 显示与展示排序使用。
      // 见 docs/requirements/261229-o6npsf-magpie-quota-usage-limit.md。
      meta.quotaLimit = quotaLimitOr(this.quotaLimits[p.id]);
      if (routing === "rotate" || routing === "drain" || routing === "quota") {
        const routeId = magpieRouteId(p.id, accounts[0]);
        const visible = [...mergedModels.values()].filter((m) => selected.includes(m.id));
        snapshot.routes[routeId] = {
          routeId, providerId: p.id, account: accounts[0], accounts: accounts.slice(), routing,
          name: meta.displayName + (routing === "drain" ? " · 账号轮询（用尽再换）" : routing === "quota" ? " · 账号轮询（额度优先）" : " · 账号轮询"),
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
            name: accounts.length <= 1 ? meta.displayName : meta.displayName + " · " + labels[ai],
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
    if (this.disposed) return;
    this.snapshot = snapshot;
    setMagpieSnapshot(snapshot);
    try { globalThis.__dshCuckooMagpieCarry = { snapshot, at: Date.now() }; } catch (_) { /* 热重载接力用，写不进也不影响 */ }
    const ids = Object.keys(snapshot.routes);
    const llm = this.ctx && typeof this.ctx.get === "function" ? this.ctx.get("llm") : null;
    if (!llm) {
      // 热重载后 llm 服务可能还没挂好：稍等重试，别让路由留在快照里却没有 adapter（会报 NO_ADAPTER）
      this._llmRetries = (this._llmRetries || 0) + 1;
      // 重试计时器也要受管：以前每次 rebuild 都可能留下一个匿名 setTimeout，dispose 后仍会触发。
      if (this._llmRetries <= 5) {
        if (this._llmRetryTimer) this.clearTimer(this._llmRetryTimer);
        this._llmRetryTimer = this.safeTimer("timeout", 1000, "重建路由", () => { this._llmRetryTimer = null; return this.rebuild(this.providers); });
      }
      return;
    }
    this._llmRetries = 0;
    if (llm) {
      try {
        if (this.handle) this.handle.replace(ids);
        else if (ids.length > 0) this.handle = llm.registerAdapter(ids, adapterInstance(this.ctx));
      } catch (error) {
        const msg = String(error && error.message ? error.message : error);
        // 热重载竞态：已 dispose 的旧一代在 rebuild 的 await 之后才回来注册了 adapter → 留下孤儿注册，
        // 新一代 registerAdapter 会报 already registered。把我们的路由从注册表里清掉再注册一次。
        if (ids.length > 0 && /already registered/i.test(msg) && llm.adapters && typeof llm.adapters.delete === "function") {
          try {
            for (const id of ids) llm.adapters.delete(id);
            this.handle = llm.registerAdapter(ids, adapterInstance(this.ctx));
          } catch (error2) {
            log("magpie", "路由注册失败：" + String(error2 && error2.message ? error2.message : error2));
          }
        } else {
          log("magpie", "路由注册失败：" + msg);
        }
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
      // 每个 provider 都带当前生效的额度使用上限（缺省 80），即使 snapshot 来自热重载接力或旧一代。
      providers: Object.values(this.snapshot.providers).map((p) => ({
        ...p,
        quotaLimit: quotaLimitOr(this.quotaLimits && this.quotaLimits[p.id], quotaLimitOr(p.quotaLimit)),
      })),
      routes: Object.values(this.snapshot.routes).map((r) => ({ routeId: r.routeId, providerId: r.providerId, account: r.account, name: r.name, modelCount: r.models.length, listError: r.listError || "" })),
      checkins: readCheckinState(),
      rests: Object.fromEntries(Object.entries(this.rest || {}).map(([pid, m]) => [pid, Object.fromEntries(Object.entries(m || {}).filter(([, r]) => r && (r.until || r) > Date.now()))]).filter(([, m]) => Object.keys(m).length > 0)),
      drains: Object.fromEntries(Object.entries(this.drains || {}).map(([pid, d]) => [pid, { account: d.account || "", at: d.at || 0 }])),
      // 额度轮询的当前账号与在途数（纯内存；管理页展示用）。inFlight 用「provider|account」键。
      quotaPicks: Object.fromEntries(Object.entries(this.quotaPicks || {}).map(([pid, d]) => [pid, { account: d.account || "", at: d.at || 0 }])),
      inFlight: Object.fromEntries(Array.from(this.inFlight || []).filter(([, n]) => n > 0)),
      // 账号详情「使用中」：当前在途请求数按 provider/account 归组（主信号；含对话与辅助请求）。
      // 见 docs/requirements/261229-uo5425-magpie-account-active-count.md。
      activeUse: this.activeUse(),
      // 最近活跃会话数（参考）：serving 中记录了 account 且 at 在最近窗口内的会话数；历史残留不计入。
      recentSessions: this.recentSessions(),
      recentSessionWindowMs: RECENT_SESSION_WINDOW_MS,
      marketSource: readMarketSource(),
      pluginUpdates: this.pluginUpdatesState(),
    };
  }

  /* ---------- 已安装 magpie 插件更新检查 / 更新 ---------- */

  /**
   * Check npm for newer versions of installed magpie plugins.
   * Cached per plugin for 10 minutes unless force; npm requests are limited to 4 at a time.
   * Result is stored in plugin-updates.json so it survives hot reload / restart.
   */
  async checkPluginUpdates(force = false) {
    if (this.pluginUpdateChecking && !force) return this.pluginUpdateChecking;
    const run = (async () => {
      const installed = readInstalled();
      const now = Date.now();
      const source = readMarketSource();
      const names = new Set(installed.map((p) => p.name));
      // drop entries for plugins no longer installed
      for (const key of Object.keys(this.pluginUpdates || {})) if (!names.has(key)) delete this.pluginUpdates[key];
      const queue = [];
      for (const p of installed) {
        const prev = this.pluginUpdates[p.name];
        const fresh = prev && prev.version === p.version && prev.checkedAt && now - Number(prev.checkedAt) < 10 * 60 * 1000;
        if (!force && fresh) continue;
        queue.push(p);
      }
      const worker = async () => {
        for (;;) {
          const p = queue.shift();
          if (!p) return;
          let latest = "";
          let error = "";
          let latestSource = "npm";
          try {
            const r = await fetchPluginLatest(p.name, { source });
            if (r.ok) { latest = r.version; latestSource = r.source || "npm"; } else error = r.error || "查询失败";
          } catch (e) { error = String(e && e.message ? e.message : e); }
          const hasUpdate = !!latest && compareVersions(latest, p.version) > 0;
          this.pluginUpdates[p.name] = { name: p.name, version: p.version, latest, latestSource, hasUpdate, error, checkedAt: Date.now() };
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
      // refresh version info for cached entries whose installed version changed
      for (const p of installed) {
        const cur = this.pluginUpdates[p.name];
        if (cur && cur.version !== p.version) { cur.version = p.version; cur.hasUpdate = !!cur.latest && compareVersions(cur.latest, p.version) > 0; }
      }
      this.pluginUpdateAt = Date.now();
      this.savePluginUpdates();
      return { ok: true, checkedAt: this.pluginUpdateAt, source, updates: installed.map((p) => this.pluginUpdates[p.name]).filter(Boolean) };
    })();
    this.pluginUpdateChecking = run;
    try { return await run; } finally { if (this.pluginUpdateChecking === run) this.pluginUpdateChecking = null; }
  }

  /** Cached update state without network: { checkedAt, updates, updatable } */
  pluginUpdatesState() {
    const installed = readInstalled();
    const updates = installed.map((p) => this.pluginUpdates[p.name]).filter(Boolean);
    return { ok: true, checkedAt: this.pluginUpdateAt || (updates.length ? Math.max(...updates.map((u) => Number(u.checkedAt) || 0)) : 0), updates, updatable: updates.filter((u) => u.hasUpdate) };
  }

  /** Install the latest version of one installed magpie plugin and hot-reload it. */
  async updatePlugin(name) {
    const pkg = String(name || "").trim();
    const installed = readInstalled();
    const cur = installed.find((p) => p.name === pkg);
    if (!cur) return { ok: false, error: "没有安装这个插件：" + pkg };
    const source = readMarketSource();
    // 先向 npm 问到明确的 latest 版本号再按精确版本安装：pnpm 的 @latest 解析可能命中本地过期的元数据缓存，
    // 导致「更新完成」却仍停在旧版本（实测 trae-auth 被装成 0.2.97 而 npm latest 已是 0.2.102）。
    let target = "";
    let latestSource = "npm";
    try { const r = await fetchPluginLatest(pkg, { source }); if (r.ok) { target = r.version; latestSource = r.source || "npm"; } } catch (_) { target = ""; }
    const spec = target ? (pkg + "@" + target) : (pkg + "@latest");
    // pnpm 改写 node_modules 期间与 loader 的 load 互斥（见 withPluginFsLock）；安装完成后 load 会重新解析
    // node_modules/<pkg> 链接指向的新版本（loader-host 的 entries 使用 realpath，避开 Node ESM 的旧路径缓存）。
    const result = await this.withPluginFsLock(() => this._installPlugin(spec, source === "mirror" ? { registry: NPMMIRROR, source } : { fallbackRegistry: NPMMIRROR, source }));
    if (!result.ok) return { ok: false, error: result.error || "更新失败", output: result.output || "" };
    let afterVersion = "";
    try { const after = readInstalled().find((p) => p.name === pkg); afterVersion = (after && after.version) || ""; } catch (_) { afterVersion = ""; }
    const effectiveLatest = target || afterVersion || cur.version;
    const stillBehind = !!afterVersion && !!effectiveLatest && compareVersions(effectiveLatest, afterVersion) > 0;
    const latestLabel = latestSource === "dist" ? "社区 dist 分支最新" : "npm 最新";
    this.pluginUpdates[pkg] = { name: pkg, version: afterVersion || cur.version, latest: effectiveLatest, latestSource, hasUpdate: stillBehind, error: stillBehind ? ("已安装 " + afterVersion + "，" + latestLabel + "为 " + effectiveLatest) : "", checkedAt: Date.now() };
    this.savePluginUpdates();
    try { await this.refresh(); } catch (error) { log("magpie", "更新插件后刷新失败：" + String(error && error.message ? error.message : error)); }
    return { ok: true, name: pkg, from: cur.version, to: afterVersion || effectiveLatest, latest: effectiveLatest, stillBehind, installSource: result.installSource || "npm" };
  }

  /** Update every installed plugin that has a newer version; returns per-plugin results. */
  async updateAllPlugins() {
    const checked = await this.checkPluginUpdates(true);
    const todo = (checked.updates || []).filter((u) => u.hasUpdate).map((u) => u.name);
    const results = [];
    for (const name of todo) {
      try { results.push(await this.updatePlugin(name)); } catch (error) { results.push({ ok: false, name, error: String(error && error.message ? error.message : error) }); }
    }
    return { ok: results.every((r) => r.ok), updated: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
  }

  /**
   * 从独立 Magpie 客户端导入已安装插件的账号（见 docs/requirements/261229-af8500-magpie-account-import.md）。
   * preview 只读统计。确认后把新增账号复制到 dsh-cuckoo；Magpie 的账号文件保持只读，不删除、不移出、不改写。
   * 已有账号及令牌保持原样，不做网络请求；写入交给 loader 子进程，避免 auth.json 被旧快照覆盖。
   */
  async importMagpieAccounts(options = {}) {
    const preview = options.preview === true;
    if (this.importing) return { ok: false, error: "账号导入正在进行，请稍候。" };
    this.importing = true;
    try {
      if (this.disposed) return { ok: false, error: "Magpie 插件服务已停止。" };
      const installed = readInstalled().filter((p) => p.enabled);
      if (installed.length === 0) return { ok: false, error: "还没有已安装的 Magpie 插件，请先在订阅市场安装并启用插件。" };
      // 已停用的插件不参与导入；只处理当前 loader 中实际注册的 provider。
      const activeProviders = this.providers || [];
      const providers = [...new Set((activeProviders || []).filter((p) => installed.some((pl) => pl.name === p.spec)).map((p) => p.id))];
      if (providers.length === 0) return { ok: false, error: this.ready ? "已安装的插件没有提供可导入账号的 provider。" : "Magpie 插件还没加载完成，请稍后再试。" };
      if (!this.host.child) await this.host.start();
      const out = await this.host.request(preview ? "accountsPreview" : "importAccounts", { providers }, 60000);
      if (!out || out.ok !== true) return { ok: false, error: (out && out.error) || "导入账号失败。" };
      if (preview) {
        return { ok: true, ...out, preview: true, providers: Object.keys(out.byProvider || {}).map((id) => {
          const meta = activeProviders.find((p) => p.id === id) || {};
          return { id, name: meta.name || id, displayName: meta.displayName || providerDisplayName(id, meta.name) };
        }) };
      }
      if (out.imported > 0) {
        try { await this.refresh(); } catch (error) {
          log("magpie", "导入账号后刷新失败：" + errText(error));
          return { ok: false, error: "账号已导入 dsh-cuckoo，但刷新账号列表失败，请稍后点刷新重试。" };
        }
      }
      return out;
    } catch (error) {
      return { ok: false, error: "导入账号失败：" + errText(error) };
    } finally {
      this.importing = false;
    }
  }

  /* ---------- 账号导出 / 从导出文件导入（见 docs/requirements/261229-acc3xp-magpie-account-export.md） ---------- */

  /**
   * 管理页「导出账号」弹窗的账号清单：只含元数据（key/provider/label/type），绝不带凭据；
   * 范围限定为已加载 provider 名下、dsh-cuckoo 自己 auth.json 里的账号。
   */
  exportableAccounts() {
    const auth = readAuth();
    const providers = this.providers || [];
    const seen = new Set();
    const out = [];
    for (const p of providers) {
      if (!p || typeof p.id !== "string" || !p.id || seen.has(p.id)) continue;
      seen.add(p.id);
      const keys = accountsOf(auth, p.id);
      if (keys.length === 0) continue;
      const labels = accountDisplayLabels(auth, keys);
      out.push({
        id: p.id,
        name: p.name || p.id,
        displayName: p.displayName || providerDisplayName(p.id, p.name),
        accounts: keys.map((key, i) => ({ key, label: labels[i], type: (auth[key] && auth[key].type) || "" })),
      });
    }
    return { ok: true, providers: out, total: out.reduce((sum, p) => sum + p.accounts.length, 0) };
  }

  /**
   * 导出选中账号：只读取 dsh-cuckoo 自己的 auth.json，按 keys 精确导出，不扩大范围。
   * 返回 { ok, fileName, content, count, providers }；content 是导出文件文本（含凭据，仅回传给当前管理页用于下载/复制）。
   */
  exportMagpieAccounts(keys) {
    try {
      if (this.disposed) return { ok: false, error: "Magpie 插件服务已停止。" };
      const auth = readAuth();
      const providers = this.providers || [];
      const labels = {};
      for (const p of providers) {
        if (!p || typeof p.id !== "string" || !p.id) continue;
        const accountKeys = accountsOf(auth, p.id);
        const displayLabels = accountDisplayLabels(auth, accountKeys);
        accountKeys.forEach((key, i) => { labels[key] = displayLabels[i]; });
      }
      const out = exportAccounts({ accounts: auth, providers, keys, labels, appVersion: localVersion() || "" });
      if (!out.ok) return out;
      return { ok: true, fileName: out.fileName, content: out.text, count: out.count, exportedAt: out.exportedAt, providers: out.providers.map((p) => ({ id: p.id, name: p.name, displayName: p.displayName })) };
    } catch (error) {
      return { ok: false, error: "导出账号失败：" + errText(error) };
    }
  }

  /** 当前已启用且已加载插件对应的 provider id 列表（与从 Magpie 导入同一口径）。 */
  activeProviderIds() {
    const installed = readInstalled().filter((p) => p.enabled);
    const activeProviders = this.providers || [];
    return [...new Set(activeProviders.filter((p) => p && installed.some((pl) => pl.name === p.spec)).map((p) => p.id))];
  }

  /**
   * 从导出文件导入账号（见 docs/requirements/261229-acc3xp-magpie-account-export.md）。
   * preview=true 只解析/校验并返回每个账号的状态（new/existing），不写盘；确认后由 loader 子进程落盘（与 auth.set 同一写入者）。
   * 只追加缺失账号、不覆盖已有令牌、幂等；导入不要求 provider 已安装，未加载的 provider 会在 missingProviders 里提示。
   * 响应绝不包含凭据内容；写入成功后 refresh() 重建路由与账号列表。
   */
  async importMagpieAccountsFile(options = {}) {
    const preview = options.preview === true;
    const text = typeof options.text === "string" ? options.text : "";
    const keys = Array.isArray(options.keys) ? options.keys.map((key) => String(key || "")).filter(Boolean) : undefined;
    if (this.importing) return { ok: false, error: "账号导入正在进行，请稍候。" };
    this.importing = true;
    try {
      if (this.disposed) return { ok: false, error: "Magpie 插件服务已停止。" };
      if (typeof text !== "string" || !text.trim()) return { ok: false, error: "请先选择或粘贴 dsh-cuckoo 导出的账号文件内容。" };
      if (keys && keys.length === 0) return { ok: false, error: "请至少选择一个要导入的账号。" };
      const loadedProviders = (this.providers || []).map((p) => p && p.id).filter(Boolean);
      if (!this.host.child) await this.host.start();
      // 文件导入默认不按已安装插件过滤：新电脑可能还没装对应插件，账号先落盘，装好/启用后自动出现。
      const out = await this.host.request("importAccountsFile", { text, keys, loadedProviders, dryRun: preview }, 60000);
      if (!out || out.ok !== true) return { ok: false, error: (out && out.error) || "导入账号失败。" };
      if (preview) return { ok: true, ...out, preview: true };
      if (out.imported > 0) {
        try { await this.refresh(); } catch (error) {
          log("magpie", "从文件导入账号后刷新失败：" + errText(error));
          return { ok: false, error: "账号已导入 dsh-cuckoo，但刷新账号列表失败，请稍后点刷新重试。" };
        }
      }
      return out;
    } catch (error) {
      return { ok: false, error: "从文件导入账号失败：" + errText(error) };
    } finally {
      this.importing = false;
    }
  }
  async market(force) {
    const marketSource = readMarketSource();
    const market = await getMarket({ force: force === true, source: marketSource });
    const installed = new Set(readInstalled().map((p) => p.name));
    return { ...market, source: market.source || marketSource, items: market.items.map((item) => ({
      ...item,
      // 旧缓存没有 providerNames：按 provider id 即时补齐（市场条目只有 id，展示名即 id）。
      providerNames: Array.isArray(item.providerNames) ? item.providerNames : providerDisplayNames(item.providers || []),
      installed: installed.has(item.package),
    })) };
  }

  /** 手动切换市场数据源：'official'（官方，默认）| 'mirror'（国内镜像）。持久化到 prefs.json。 */
  async setMarketSource(source) {
    const value = writeMarketSource(normalizeMarketSource(source));
    return { ok: true, source: value };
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
        providers: Object.values(this.snapshot.providers).filter((x) => x.spec === pkg).map((x) => ({ id: x.id, name: x.name, displayName: x.displayName || providerDisplayName(x.id, x.name), accounts: x.accounts.length })),
        users: item ? item.users || 0 : 0,
        likes: item ? item.likes || 0 : 0,
        github: item ? item.github || null : null,
      };
    }
    if (!item) return { ok: false, error: "没有找到这个插件：" + pkg };
    let npm = null;
    try { npm = await fetchPackageDetail(pkg, item, { source: readMarketSource() }); } catch (_) { npm = null; }
    // npm 上没有、但社区 dist 分支有时：详情要如实说明来源与可安装性，
    // 不能让用户以为是网络问题（见 docs/requirements/261229-bpunyo-magpie-install-404.md）。
    const distOnly = !!(npm && npm.distAvailable && npm.installSource === "dist");
    const unavailable = !!(npm && npm.npmMissing && !npm.distAvailable);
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
      providers: (item.providers || []).map((id) => ({ id, name: id, displayName: providerDisplayName(id, id), accounts: null })),
      users: item.users || 0,
      likes: item.likes || 0,
      github: item.github || null,
      installSpec: item.installSpec || pkg,
      summary: item.summary || null,
      installSource: distOnly ? "dist" : "npm",
      npmMissing: !!(npm && npm.npmMissing),
      installable: !unavailable,
      installNote: distOnly
        ? "npm 上还没有这个包（社区包首个版本需维护者发布）；安装时会自动从社区仓库 dist 分支下载并校验 sha512 后安装。"
        : unavailable
          ? "npm 上找不到这个包，社区仓库 dist 分支也没有它；当前无法安装，请确认包名或等待插件发布。"
          : "",
    };
  }

  /** 写入用量快照（原子替换，失败只记日志，不影响本次读数返回）。 */
  saveUsageSnapshots() {
    try { writeUsageSnapshot(this.usageSnapshots || {}); }
    catch (error) { log("magpie", "写入用量快照失败：" + errText(error)); }
  }

  /**
   * auth.usage for every account of a provider (the provider detail dialog).
   * 默认只返回上次保存的快照，不请求上游（打开详情不再自动刷新积分）；只有 options.refresh === true 才实时读。
   * 返回的 at 是快照数据时间（相对重置秒数的换算基准），lastRefreshAt 是上次成功刷新时间。
   * 见 docs/requirements/261229-n5g5q2-magpie-manual-usage-refresh.md。
   */
  async usage(provider, options) {
    ensureLedgerDay();
    const p = this.snapshot.providers[provider];
    if (!p) return { ok: false, error: "没有这个 provider：" + provider };
    const refresh = !!(options && options.refresh === true);
    const prev = this.usageSnapshots && this.usageSnapshots[provider] ? this.usageSnapshots[provider] : null;
    if (!refresh) {
      // 从未刷新过：at / lastRefreshAt 都是空串；刷新过但没有账号：时间非空、accounts 为空。前端据此区分。
      if (!prev) return { ok: true, provider, accounts: [], at: "", lastRefreshAt: "", cached: false, refreshed: false };
      return { ok: true, provider, accounts: prev.accounts, at: prev.at, lastRefreshAt: prev.lastRefreshAt, cached: true, refreshed: false };
    }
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
    const at = new Date().toISOString();
    // 全部账号都失败时不覆盖上次成功的快照（保留上次读数与时间）；空账号列表算一次成功的刷新（记录时间）。
    const succeeded = results.length === 0 || results.some((r) => r.ok === true);
    if (!succeeded) {
      return {
        ok: true, provider, accounts: results,
        at: prev ? prev.at : "", lastRefreshAt: prev ? prev.lastRefreshAt : "",
        cached: false, refreshed: true, refreshFailed: true,
      };
    }
    this.usageSnapshots = this.usageSnapshots && typeof this.usageSnapshots === "object" ? this.usageSnapshots : {};
    this.usageSnapshots[provider] = { accounts: results, at, lastRefreshAt: at };
    this.saveUsageSnapshots();
    return { ok: true, provider, accounts: results, at, lastRefreshAt: at, cached: false, refreshed: true };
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

  /**
   * 用量卡按钮（auth.action）：只允许执行该账号最近一次 usage 读数里声明的按钮 id（loader 会校验）。
   * 执行后按 magpie 约定返回 { ok, message?, messages?, url? }（url 只可能是 https），并刷新该账号的用量缓存，
   * 让管理页重读时看到变化。见 docs/requirements/261229-h00k5x-magpie-hooks-compat.md。
   */
  async usageAction(provider, account, actionId) {
    const p = this.snapshot.providers[provider];
    if (!p) return { ok: false, error: "没有这个 provider：" + provider };
    if (p.actions !== true) return { ok: false, error: "这个 provider 的插件没有用量卡按钮（auth.action）" };
    let r;
    try { r = await this.host.request("action", { provider, account, id: String(actionId || "") }, 120000); }
    catch (error) { r = { ok: false, error: String(error && error.message ? error.message : error) }; }
    if (!r || r.ok === false) return { ok: false, error: (r && r.error) || "按钮动作执行失败" };
    // 与 magpie RunPluginAction 一致：无论结果如何都重读一次该账号用量，让卡片反映变化（失败不覆盖原结果）。
    try {
      const u = await this.host.request("usage", { provider, account }, 60000);
      const value = u && u.ok ? u.usage : { error: (u && u.error) || "读取失败" };
      this.usageCache.set(provider + "|" + account, { at: Date.now(), value });
      // 重读成功时把该账号写入详情快照并更新「上次刷新」时间；失败保留上次成功的快照。
      // 见 docs/requirements/261229-n5g5q2-magpie-manual-usage-refresh.md。
      if (u && u.ok) {
        const at = new Date().toISOString();
        const prev = this.usageSnapshots && this.usageSnapshots[provider] ? this.usageSnapshots[provider] : null;
        const list = Array.isArray(prev && prev.accounts) ? prev.accounts.slice() : [];
        const meta = (p.accounts || []).find((a) => a.key === account);
        const entry = { account, label: (meta && meta.label) || account, ok: true, usage: u.usage };
        const index = list.findIndex((x) => x && x.account === account);
        if (index >= 0) list[index] = entry; else list.push(entry);
        this.usageSnapshots = this.usageSnapshots && typeof this.usageSnapshots === "object" ? this.usageSnapshots : {};
        this.usageSnapshots[provider] = { accounts: list, at, lastRefreshAt: at };
        this.saveUsageSnapshots();
      }
    } catch (_) { /* 重读失败不影响按钮结果 */ }
    return { ok: true, message: r.message || "", ...(r.messages && typeof r.messages === "object" ? { messages: r.messages } : {}), url: r.url || "" };
  }

  /** 账号在别处产生的调用记录（auth.calls）：只转发与归一化，不写账本。 */
  async providerCalls(provider, account, since = 0) {
    const p = this.snapshot.providers[provider];
    if (!p) return { ok: false, error: "没有这个 provider：" + provider };
    if (p.calls !== true) return { ok: false, error: "这个 provider 的插件没有 auth.calls hook", calls: [] };
    let r;
    try { r = await this.host.request("calls", { provider, account, since: Number(since) || 0 }, 120000); }
    catch (error) { r = { ok: false, error: String(error && error.message ? error.message : error), calls: [] }; }
    if (!r || r.ok === false) return { ok: false, error: (r && r.error) || "读取调用记录失败", calls: [] };
    return { ok: true, provider, account, calls: Array.isArray(r.calls) ? r.calls : [] };
  }

  /**
   * 从文件导入账号（auth.import）：插件把文件文本转成登录结果，由 loader 子进程（唯一写入者）保存。
   * texts 为文件文本数组；返回逐条结果 { status: added|updated|failed, user, account?, error? }。
   * 见 docs/requirements/261229-h00k5x-magpie-hooks-compat.md。
   */
  async importProviderAccounts(provider, texts) {
    const p = this.snapshot.providers[provider];
    if (!p) return { ok: false, error: "没有这个 provider：" + provider };
    if (p.importable !== true) return { ok: false, error: "这个 provider 的插件不支持从文件导入账号", results: [] };
    const list = (Array.isArray(texts) ? texts : []).filter((t) => typeof t === "string" && t.trim());
    if (!list.length) return { ok: false, error: "没有可导入的文件内容", results: [] };
    let r;
    try { r = await this.host.request("import", { provider, texts: list }, 120000); }
    catch (error) { r = { ok: false, error: String(error && error.message ? error.message : error), results: [] }; }
    if (!r || r.ok === false) return { ok: false, error: (r && r.error) || "导入账号失败", results: Array.isArray(r && r.results) ? r.results : [] };
    const results = Array.isArray(r.results) ? r.results : [];
    if (results.some((x) => x && (x.status === "added" || x.status === "updated"))) {
      try { await this.refresh(); } catch (error) { log("magpie", "导入账号后刷新失败：" + String(error && error.message ? error.message : error)); }
    }
    return {
      ok: true, provider, results,
      added: results.filter((x) => x && x.status === "added").length,
      updated: results.filter((x) => x && x.status === "updated").length,
      failed: results.filter((x) => x && x.status === "failed").length,
    };
  }

  /* ---------- 后台主动续期（auth.refresh / keepAlive / refreshLead，magpie keepSignedIn） ---------- */

  /**
   * 重排下一次续期检查（受 safeTimer 管理，dispose 后不再触发）：
   * 只对插件声明 auth.refresh 且 keepAlive !== false 的 provider 的 oauth 账号、且凭据有 expires 的排程；
   * 没有这样的账号就不排（不空转）。到期时间取 dueRenewals 的 nextAt；单次检查最多等 5 分钟（对齐 magpie 的
   * KeepPluginsSignedIn 睡眠上限），账号变化/重新登录后由 refresh() 再次调用提前重排。
   * 见 docs/requirements/261229-h00k5x-magpie-hooks-compat.md。
   */
  scheduleKeepAlive(delayMs = 0) {
    if (this.disposed) return;
    if (this.renewTimer) { this.clearTimer(this.renewTimer); this.renewTimer = null; }
    const now = Date.now();
    const { nextAt } = dueRenewals(this.renewInputs(), now, this.renewFailed);
    this.renewAt = nextAt;
    if (!nextAt) return; // 没有需要后台续期的账号：不排程
    const wait = Math.max(0, Math.min(nextAt - now, 5 * 60 * 1000), delayMs);
    this.renewTimer = this.safeTimer("timeout", wait, "后台续期", () => { this.renewTimer = null; return this.runKeepAlive(); });
  }

  /** 当前 provider/账号的续期输入：只读磁盘上的 auth 与 snapshot 的 provider 列表（不触发网络）。 */
  renewInputs() {
    const auth = readAuth();
    const out = [];
    for (const p of Object.values(this.snapshot.providers || {})) {
      if (!p || p.renews !== true) continue;
      const accounts = accountsOf(auth, p.id).map((key) => ({ key, record: auth[key] }));
      // dueRenewals 用 renewAtOf 判断是否需要 auth.refresh；这里只给排程用的占位函数，真正的续期在 loader 里。
      out.push({ id: p.id, auth: { refresh: () => {}, keepAlive: true, refreshLead: Number(p.renewLead) || 0 }, accounts });
    }
    return out;
  }

  /** 后台续期一轮：对到期的账号逐个调 loader 的 keepSignedIn；失败按 retryAfter 退避，绝不抛到 host。 */
  async runKeepAlive() {
    if (this.disposed || this.renewRunning) return { ok: true, renewed: 0, failed: 0 };
    this.renewRunning = true;
    let renewed = 0, failed = 0;
    try {
      const now = Date.now();
      const { due } = dueRenewals(this.renewInputs(), now, this.renewFailed);
      for (const item of due) {
        if (this.disposed) break;
        const secret = secretOf(item.record);
        try {
          const r = await this.host.request("keepSignedIn", { provider: item.provider, account: item.key }, 120000);
          if (this.disposed) break;
          if (r && r.renewed) { this.renewFailed.delete(item.key); renewed += 1; continue; }
          if (r && r.due && !r.renewed) {
            failed += 1;
            const prev = this.renewFailed.get(item.key);
            const n = prev && prev.secret === secret ? (prev.n || 1) + 1 : 1;
            this.renewFailed.set(item.key, { secret, at: Date.now(), n, gone: r.gone === true });
            if (r.gone) log("magpie", "后台续期被厂商拒绝，账号 " + item.key + " 需要重新登录");
            else log("magpie", "后台续期暂未成功（" + (r.error || "稍后重试") + "），账号 " + item.key + " 将按退避重试");
          }
        } catch (error) {
          failed += 1;
          const prev = this.renewFailed.get(item.key);
          const n = prev && prev.secret === secret ? (prev.n || 1) + 1 : 1;
          this.renewFailed.set(item.key, { secret, at: Date.now(), n, gone: false });
          log("magpie", "后台续期失败：" + String(error && error.message ? error.message : error));
        }
      }
    } catch (error) {
      log("magpie", "后台续期失败：" + String(error && error.message ? error.message : error));
    } finally {
      this.renewRunning = false;
      if (!this.disposed) this.scheduleKeepAlive(1000);
    }
    return { ok: true, renewed, failed };
  }

  checkinAuto(provider, on) {
    const state = readCheckinState();
    state.auto[provider] = on === true;
    writeCheckinState(state);
    if (on === true && !this.disposed) {
      if (this._checkinSoonTimer) this.clearTimer(this._checkinSoonTimer);
      this._checkinSoonTimer = this.safeTimer("timeout", 800, "自动签到", () => { this._checkinSoonTimer = null; return this.runCheckins(); });
    }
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
          // 对齐 magpie：action_required 与 captcha 一样当天不再自动重试（需要用户到厂商页面手动处理后再手动点「签到」），
          // 只有 failed 才在当天后续的自动签到里重试。见 docs/requirements/261229-h00k5x-magpie-hooks-compat.md。
          const due = !prev || prev.day !== today || prev.outcome === "failed";
          if (!due) continue;
          try { await this.checkin(id, a.key); ran += 1; } catch (error) { log("magpie", "自动签到失败：" + String(error && error.message ? error.message : error)); }
        }
      }
    } finally { this.checkinRunning = false; }
    return { ok: true, ran };
  }

  scheduleCheckins() {
    if (this.checkinTimer || this.disposed) return;
    this.checkinTimer = this.safeTimer("interval", 30 * 60 * 1000, "自动签到", () => this.runCheckins());
    // 首次 5 秒后的签到也要保存句柄，dispose 时清掉（以前是局部变量，热重载后仍会触发）。
    this._checkinFirstTimer = this.safeTimer("timeout", 5000, "自动签到", () => { this._checkinFirstTimer = null; return this.runCheckins(); });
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

  /** 账号路由：quota（默认，额度优先：优先用额度窗口重置更早的账号，尽量不并发）| drain（用尽再换）| rotate（每条消息换下一个账号）| order（按账号拆路由）。 */
  async setRouting(provider, routing) {
    const p = this.snapshot.providers[provider];
    if (!p) return { ok: false, error: "没有这个 provider：" + provider };
    const value = routing === "rotate" || routing === "order" || routing === "drain" || routing === "quota" ? routing : "quota";
    const prefs = readPrefs();
    if (!prefs.routing || typeof prefs.routing !== "object") prefs.routing = {};
    // 显式保存所选模式（包括 order）：不能像以前那样「order 就删 key」，否则没存过 key 会被默认的 quota 覆盖。
    prefs.routing[provider] = value;
    writePrefs(prefs);
    // 切换路由模式时重置「用尽再换」的当前账号：从列表里第一个未休息的账号重新开始。
    if (this.drains) { delete this.drains[provider]; this.saveDrains(); }
    if (this.providers) await this.rebuild(this.providers);
    const now = this.snapshot.providers[provider];
    return { ok: true, provider, routing: now ? now.routing : value };
  }

  /**
   * 额度优先（quota）的「额度使用上限」：百分比整数 1–100，默认 80，每个 provider 单独配置。
   * provider 不存在或 limit 不是 1–100 的整数 → { ok:false, error }，不写盘；合法则写 prefs.quotaLimit，
   * 同步 this.quotaLimits 与 snapshot meta.quotaLimit。选号直接读 this.quotaLimits，因此不需要 rebuild 路由；
   * 下一次选号与管理页刷新即生效。见 docs/requirements/261229-o6npsf-magpie-quota-usage-limit.md。
   */
  async setQuotaLimit(provider, limit) {
    const id = String(provider || "");
    const p = this.snapshot && this.snapshot.providers ? this.snapshot.providers[id] : null;
    if (!p) return { ok: false, error: "没有这个 provider：" + id };
    const value = parseQuotaLimit(limit);
    if (value == null) return { ok: false, error: "额度使用上限必须是 1–100 的整数（百分比）" };
    const prefs = readPrefs();
    if (!prefs.quotaLimit || typeof prefs.quotaLimit !== "object") prefs.quotaLimit = {};
    prefs.quotaLimit[id] = value;
    writePrefs(prefs);
    if (!this.quotaLimits || typeof this.quotaLimits !== "object") this.quotaLimits = {};
    this.quotaLimits[id] = value;
    p.quotaLimit = value;
    return { ok: true, provider: id, quotaLimit: value };
  }

  /**
   * 轮询取账号（magpie 的 In turn，是「跟着对话走」的，不是全局计数）：
   *  - 同一轮里（工具结果回来的中间）留在上一个回答的账号；
   *  - 新一轮：用「上一个回答的账号后面的下一个」（绕回，跳过休息中的）；
   *  - 新会话（还没人答过）：选当前占着会话最少的账号（magpie 的 leastHeld）。
   * magpie 用 turnOf(messages) 算 turn/within，这里同样从 messages 推。
   */
  saveDrains() {
    try { fs.writeFileSync(path.join(magpieDir(), "drains.json"), JSON.stringify(this.drains || {}), "utf8"); } catch (_) { /* 写盘失败不影响请求 */ }
  }

  /**
   * 「用尽再换」取账号（routing === "drain"）：固定用一个账号，直到它 429 才换下一个。
   * 和 rotate（每条消息换号）不同：不跟会话走、不按轮次换——所有请求都压在当前账号上，
   * 当前账号休息（429）后才按列表顺序找下一个没休息的账号；之前的账号恢复了也不回头，
   * 继续用新的这个，直到它也 429（和 magpie 的 Drain「Until used up」一个思路）。
   * 指针落盘到 drains.json，热重载/重启后还在。
   */
  pickDrainAccount(route, options) {
    const accounts = Array.isArray(route.accounts) && route.accounts.length ? route.accounts : [route.account];
    if (accounts.length <= 1) return route.account;
    if (!this.drains) this.drains = {};
    const cur = this.drains[route.providerId];
    const now = Date.now();
    const rests = (this.rest && this.rest[route.providerId]) || {};
    const resting = (a) => !!(rests[a] && (rests[a].until || rests[a]) > now);
    if (cur && cur.account && accounts.includes(cur.account) && !resting(cur.account)) return cur.account;
    // 当前账号不在列表里（被移除）或已经 429 休息：从它的下一个开始找未休息的账号（绕回）
    const pool = this.rotatingPool(route);
    const start = cur && cur.account ? (accounts.indexOf(cur.account) + 1) % accounts.length : 0;
    let pick = "";
    for (let k = 0; k < accounts.length; k += 1) {
      const cand = accounts[(start + k) % accounts.length];
      if (pool.includes(cand)) { pick = cand; break; }
    }
    if (!pick) pick = pool[0] || accounts[0];
    this.drains[route.providerId] = { account: pick, at: now };
    this.saveDrains();
    return pick;
  }

  /** 记住「用尽再换」当前在用的账号（成功回答 / 换号成功后调用）。 */
  noteDrainAccount(route, account) {
    if (!this.drains) this.drains = {};
    this.drains[route.providerId] = { account, at: Date.now() };
    this.saveDrains();
  }

  /** 「用尽再换」失败换号的候选顺序：当前账号第一，接着按列表顺序从它往后（绕回）的未休息账号，最后是休息中的（恢复早的在前）。 */
  drainCandidates(route, picked) {
    const accounts = Array.isArray(route.accounts) && route.accounts.length ? route.accounts : [route.account];
    const pool = this.rotatingPool(route);
    const i = Math.max(0, accounts.indexOf(picked));
    const order = accounts.slice(i).concat(accounts.slice(0, i));
    const ready = order.filter((a) => pool.includes(a));
    const rest = accounts.filter((a) => !pool.includes(a));
    rest.sort((a, b) => this.restUntil(route, a) - this.restUntil(route, b));
    return [...ready, ...rest];
  }

  /** 轮询可用池：不在休息（429/5xx）里的账号；全都在休息就退回全部（总得试）。 */
  rotatingPool(route) {
    const accounts = Array.isArray(route.accounts) && route.accounts.length ? route.accounts : [route.account];
    const now = Date.now();
    const rests = (this.rest && this.rest[route.providerId]) || {};
    const ready = accounts.filter((a) => !(rests[a] && (rests[a].until || rests[a]) > now));
    return ready.length ? ready : accounts;
  }

  /** 该账号休息到什么时候（毫秒）；没在休息返回 0。 */
  restUntil(route, account) {
    const r = this.rest && this.rest[route.providerId] && this.rest[route.providerId][account];
    return r ? Number(r.until || r) || 0 : 0;
  }

  /**
   * 轮询失败换号的候选顺序：picked 第一，接着是可用池里的其它账号（保持原顺序），
   * 最后是还在休息的账号（按恢复时间早的在前）。
   * 前面的账号都 429 时，休息中的账号也要再试一次：否则「全部 429」时明明还有账号没试过就直接报错。
   */
  rotatingCandidates(route, picked) {
    const accounts = Array.isArray(route.accounts) && route.accounts.length ? route.accounts : [route.account];
    const pool = this.rotatingPool(route);
    const ready = pool.filter((a) => a !== picked);
    const rest = accounts.filter((a) => !pool.includes(a));
    rest.sort((a, b) => this.restUntil(route, a) - this.restUntil(route, b));
    return [picked, ...ready, ...rest];
  }

  pickRotatingAccount(route, options) {
    const accounts = Array.isArray(route.accounts) && route.accounts.length ? route.accounts : [route.account];
    if (accounts.length <= 1) return route.account;
    const pool = this.rotatingPool(route);
    const sid = options && options.sessionId !== undefined && options.sessionId !== null ? String(options.sessionId) : "";
    const info = turnInfoOf(options);
    if (!this.sticks) this.sticks = {};
    const bySession = this.sticks[route.providerId] || (this.sticks[route.providerId] = {});
    const st = sid ? bySession[sid] : null;
    if (st && st.account) {
      if (info.within && accounts.includes(st.account) && pool.includes(st.account)) return st.account;
      const i = accounts.indexOf(st.account);
      if (i >= 0) {
        for (let d = 1; d < accounts.length; d += 1) {
          const cand = accounts[(i + d) % accounts.length];
          if (pool.includes(cand)) return cand;
        }
      }
    }
    const held = {};
    for (const c of Object.values(bySession)) if (c && c.account) held[c.account] = (held[c.account] || 0) + 1;
    let best = pool[0];
    for (const a of pool) if ((held[a] || 0) < (held[best] || 0)) best = a;
    return best;
  }

  /** 请求成功：记住这个会话上次是哪个账号答的（下一轮从它后面接着轮）。 */
  noteRotatingAccount(route, account, options) {
    const sid = options && options.sessionId !== undefined && options.sessionId !== null ? String(options.sessionId) : "";
    if (!sid) return;
    if (!this.sticks) this.sticks = {};
    const bySession = this.sticks[route.providerId] || (this.sticks[route.providerId] = {});
    bySession[sid] = { account, at: Date.now() };
  }

  saveServing() {
    try { fs.writeFileSync(path.join(magpieDir(), "serving.json"), JSON.stringify(this.serving || {}), "utf8"); } catch (_) { /* 写盘失败不影响请求 */ }
  }

  /** 这个 DSH 会话走过 magpie 路由（任意请求，成功与否）→ 记下 provider，左侧账号卡片据此判断是否显示。 */
  noteSessionUse(route, options) {
    const sid = options && options.sessionId !== undefined && options.sessionId !== null ? String(options.sessionId) : "";
    if (!sid) return;
    if (!this.serving) this.serving = {};
    const prev = this.serving[sid] || {};
    this.serving[sid] = { ...prev, provider: route.providerId, at: Date.now() };
    this.saveServing();
  }

  /** 这个会话的主请求实际由哪个账号回答的（左侧账号卡片显示「当前账号」）。 */
  noteServingAccount(route, account, options) {
    const sid = options && options.sessionId !== undefined && options.sessionId !== null ? String(options.sessionId) : "";
    if (!sid) return;
    if (!this.serving) this.serving = {};
    const prev = this.serving[sid] || {};
    this.serving[sid] = { ...prev, provider: route.providerId, account, at: Date.now() };
    this.saveServing();
  }

  /** 单账号额度读数（60s 缓存；失败也缓存，避免每条消息都打上游）。 */
  async accountUsage(provider, account) {
    const key = provider + "|" + account;
    const now = Date.now();
    if (!this.usageCache) this.usageCache = new Map();
    const hit = this.usageCache.get(key);
    if (hit && now - hit.at < 60 * 1000) return hit.value;
    let value;
    try {
      const r = await this.host.request("usage", { provider, account }, 60000);
      value = r && r.ok ? r.usage : { error: (r && r.error) || "读取失败" };
    } catch (error) {
      value = { error: String(error && error.message ? error.message : error) };
    }
    this.usageCache.set(key, { at: now, value });
    return value;
  }

  /** 缓存里的额度读数（不触发网络；没有返回 null）。选号走这个，避免在请求热路径上等 usage。 */
  cachedUsage(provider, account) {
    const hit = this.usageCache && this.usageCache.get(provider + "|" + account);
    return hit ? hit.value : null;
  }

  /**
   * 后台刷新所有额度轮询（routing === "quota"）provider 的账号额度，供选号读缓存用。
   * 不在请求热路径同步读 usage：插件读额度可能慢到几十秒，会把对话卡住。
   * 60s 节流 + 与 accountUsage 的 60s 缓存一致；失败只记日志不抛。见 docs/requirements/261229-csc6t7-magpie-account-rotation.md。
   */
  async refreshQuotaUsage(force = false) {
    if (this.disposed) return { ok: true, refreshed: 0 };
    const now = Date.now();
    if (!force && now - (this.quotaRefreshAt || 0) < 60 * 1000) return { ok: true, refreshed: 0 };
    this.quotaRefreshAt = now;
    let refreshed = 0;
    for (const p of Object.values(this.snapshot.providers || {})) {
      if (!p || p.routing !== "quota" || p.usage !== true) continue;
      for (const a of p.accounts || []) {
        if (this.disposed) return { ok: true, refreshed };
        // 直接用 host 读，绕开 60s 缓存，让后台刷新真的拿到新值
        try {
          const r = await this.host.request("usage", { provider: p.id, account: a.key }, 60000);
          const value = r && r.ok ? r.usage : { error: (r && r.error) || "读取失败" };
          this.usageCache.set(p.id + "|" + a.key, { at: Date.now(), value });
          refreshed += 1;
        } catch (error) {
          this.usageCache.set(p.id + "|" + a.key, { at: Date.now(), value: { error: String(error && error.message ? error.message : error) } });
        }
      }
    }
    return { ok: true, refreshed };
  }

  /* ---------- 额度轮询（routing === "quota"）：额度窗口重置更早的优先 + 账号尽量不并发 ---------- */

  /** 在途计数 key：providerId|account（与 usageCache 同形，但按请求维度）。 */
  inFlightKey(providerId, account) {
    return String(providerId || "") + "|" + String(account || "");
  }

  /** 请求开始：给这个账号的在途计数 +1。generate.js 在 fetchStream 前调用。 */
  beginAccountUse(providerId, account) {
    if (!this.inFlight) this.inFlight = new Map();
    const k = this.inFlightKey(providerId, account);
    this.inFlight.set(k, (this.inFlight.get(k) || 0) + 1);
  }

  /** 请求结束（成功/失败/取消/流中断）：在途计数 -1，归零时删 key。generate.js 在 finally 里调用。 */
  endAccountUse(providerId, account) {
    if (!this.inFlight) return;
    const k = this.inFlightKey(providerId, account);
    const next = (this.inFlight.get(k) || 0) - 1;
    if (next > 0) this.inFlight.set(k, next); else this.inFlight.delete(k);
  }

  /** 某账号当前在途请求数（0 表示空闲）。 */
  accountInFlight(providerId, account) {
    return this.inFlight ? (this.inFlight.get(this.inFlightKey(providerId, account)) || 0) : 0;
  }

  /** 某 provider 下每个账号的当前在途请求数（只返回 > 0 的账号；没有在途时返回空对象）。 */
  activeUseByAccount(providerId) {
    const out = {};
    const prefix = String(providerId || "") + "|";
    for (const [k, n] of this.inFlight || []) {
      if (!(n > 0) || !k.startsWith(prefix)) continue;
      out[k.slice(prefix.length)] = n;
    }
    return out;
  }

  /**
   * 所有 provider 的当前在途请求数：providerId → accountKey → 请求数（只列 > 0）。
   * 纯内存实时计数；generate.js 在每次真实请求尝试前 +1、finally 里 -1，覆盖成功/失败/429/取消/流中断。
   * 注意：这是「在途请求数」而不是 DSH 会话数——同一会话同一时刻通常 1 个主请求，可能另有标题/压缩等辅助请求。
   */
  activeUse() {
    const out = {};
    for (const [k, n] of this.inFlight || []) {
      if (!(n > 0)) continue;
      const i = k.indexOf("|");
      if (i <= 0) continue;
      const pid = k.slice(0, i), account = k.slice(i + 1);
      if (!out[pid]) out[pid] = {};
      out[pid][account] = n;
    }
    return out;
  }

  /**
   * 最近 windowMs 内由各账号回答过的 DSH 会话数：providerId → accountKey → 会话数。
   * 只统计 serving 里记录了 account 且 at >= now - windowMs 的会话（noteSessionUse 只记 provider 不记 account 的不算）。
   * 为什么只做参考而不是「使用中」主信号：serving.json 是落盘的历史记录（热重载/重启后还在，含很旧的会话），
   * 且只记每个会话「最近一次主请求」回答的账号，不能证明此刻有请求在途；在途以 inFlight 为准。
   */
  recentSessions(windowMs = RECENT_SESSION_WINDOW_MS, now = Date.now()) {
    const out = {};
    const span = Math.max(0, Number(windowMs) || 0);
    const since = now - span;
    for (const rec of Object.values(this.serving || {})) {
      if (!rec || typeof rec !== "object") continue;
      const pid = String(rec.provider || ""), account = String(rec.account || "");
      const at = Number(rec.at) || 0;
      if (!pid || !account || !(at > 0) || at < since) continue;
      if (!out[pid]) out[pid] = {};
      out[pid][account] = (out[pid][account] || 0) + 1;
    }
    return out;
  }

  /** 某 provider 下每个账号最近窗口内的活跃会话数（只列 > 0；没有返回空对象）。 */
  recentSessionsByAccount(providerId, windowMs = RECENT_SESSION_WINDOW_MS, now = Date.now()) {
    const all = this.recentSessions(windowMs, now);
    return all[String(providerId || "")] || {};
  }

  /**
   * 从缓存里的 usage 读出一个账号的额度信号：
   *  - blocked：阻塞窗口（非 aside / 非 credits）已用达到「额度使用上限」阈值（默认 80%，可按 provider 配置 1–100）、
   *    已用尽，或余额为 0，且未到重置 → 本轮不优先使用（等价于跳过）；阈值按 used >= limit 判定，
   *    达到即挡掉；窗口已重置（resetsAt 已过）不再阻塞；见 docs/requirements/261229-o6npsf-magpie-quota-usage-limit.md；
   *  - urgency：剩余额度「即将过期」的紧迫度（越小越优先）。对每个阻塞窗口：
   *      urgency = max(0, resetsAt - now) / 1000 * (1 - used/100)
   *    即「重置越近、已用越多（剩余越少）」的窗口越紧迫——把马上要作废的剩余额度先用掉；
   *    达到阈值或已用尽但 resetsAt 已过（窗口已重置）视为紧迫度 0（立刻可用）；
   *    没有阻塞窗口时退而看全部窗口（含 aside）里最早的重置；没有任何时间字段则为 Infinity（排最后）；
   *  - resetAt：最早的重置时间（展示/排序次级用）；
   *  - usedPct：阻塞窗口里最大的已用百分比（同紧迫度时剩余多的优先）。
   * 插件不返回 resetsAt 时可用 resetSecs 换算；都没有则 Infinity，回退到列表顺序。
   * 阈值来源：limit 参数（测试/显式覆盖）→ this.quotaLimits[providerId]（构造/rebuild/setQuotaLimit 维护）→ 默认 80；
   * 不读盘，避免每次选号都碰 prefs.json。
   */
  quotaSignal(providerId, account, now = Date.now(), limit) {
    const u = this.cachedUsage(providerId, account);
    const wins = u && Array.isArray(u.windows) ? u.windows : [];
    const limitPct = limit !== undefined && limit !== null
      ? quotaLimitOr(limit)
      : quotaLimitOr(this.quotaLimits && this.quotaLimits[providerId]);
    const resetOf = (w) => {
      if (!w) return 0;
      if (w.resetsAt) { const t = Date.parse(w.resetsAt); if (Number.isFinite(t) && t > now) return t; }
      if (Number.isFinite(Number(w.resetSecs)) && Number(w.resetSecs) > 0) return now + Number(w.resetSecs) * 1000;
      return 0;
    };
    let blocked = false;
    let usedPct = 0;
    let resetAt = Infinity;
    let fallbackReset = Infinity;
    let urgency = Infinity;
    let hasTime = false;
    for (const w of wins) {
      if (!w || typeof w !== "object") continue;
      const reset = resetOf(w);
      if (reset > 0 && reset < fallbackReset) fallbackReset = reset;
      const hard = w.aside !== true && w.credits !== true;
      if (!hard) continue;
      const used = Number(w.used);
      const bal = w.balance === null || w.balance === undefined ? null : Number(w.balance);
      if (Number.isFinite(used) && used > usedPct) usedPct = used;
      if ((Number.isFinite(used) && used >= limitPct) || (bal !== null && Number.isFinite(bal) && bal <= 0)) {
        // 阻塞窗口已用达到上限阈值 / 已用尽 / 余额为 0：有未来重置时间 → 在重置前不优先使用（blocked）；
        // 没有未来重置时间（resetsAt 已过）→ 说明窗口已重置，视为紧迫度 0（立刻可用），不再直接排最前。
        if (reset > 0) blocked = true;
        else if (!blocked) urgency = Math.min(urgency, 0);
      }
      if (reset > 0 && reset < resetAt) resetAt = reset;
      if (reset > 0) {
        hasTime = true;
        // 紧迫度：距重置的秒数 × 剩余比例（1 - used/100）。剩余越少、重置越近 → 值越小 → 越优先。
        const remaining = Number.isFinite(used) ? Math.max(0, 1 - used / 100) : 1;
        const urg = Math.max(0, (reset - now) / 1000) * remaining;
        if (urg < urgency) urgency = urg;
      }
    }
    if (urgency === Infinity) urgency = fallbackReset === Infinity ? Infinity : Math.max(0, (fallbackReset - now) / 1000);
    if (resetAt === Infinity) resetAt = fallbackReset;
    return { blocked, resetAt, usedPct, urgency, hasTime, hasUsage: !!u && !u.error };
  }

  /**
   * 额度轮询选号（routing === "quota"）：
   *  1. 排除休息中的账号；再排除「阻塞窗口已用达到额度使用上限（默认 80%）/ 已用尽 / 余额为 0 且未到重置」的账号；
   *     全被阈值挡掉时回退到未休息里「已用比例最低（剩余最多）」的账号——保证有号可用，而不是退回列表第一个；
   *     未休息账号全在休息时仍退回全部账号（与既有「总得试」一致）；
   *  2. 排序键：紧迫度（重置越近、剩余越少越优先）→ 已用百分比低 → 重置时间早 → 在途数少 → 账号列表原顺序；
   *  3. 「账号尽量不并发」：先在空闲（在途数 0）候选里按排序键取第一个；全部在忙时退化到在途数最少者，不排队不卡死。
   * 不写 drains 指针：重置后紧迫度自然变化，轮转是排序的结果。
   */
  pickQuotaAccount(route, options) {
    const accounts = Array.isArray(route.accounts) && route.accounts.length ? route.accounts : [route.account];
    if (accounts.length <= 1) return route.account;
    const now = Date.now();
    const rests = (this.rest && this.rest[route.providerId]) || {};
    const resting = (a) => !!(rests[a] && (rests[a].until || rests[a]) > now);
    const ready = accounts.filter((a) => !resting(a));
    const pool = ready.length ? ready : accounts;
    const sigs = new Map(pool.map((a) => [a, this.quotaSignal(route.providerId, a, now)]));
    const usable = pool.filter((a) => !sigs.get(a).blocked);
    const order = new Map(accounts.map((a, i) => [a, i]));
    // 全被阈值/余额挡掉时的回退：先看已用比例最低（剩余最多），其次紧迫度低、重置早、在途少、列表顺序；
    // 再在空闲候选里取第一个。不直接退回 pool 原顺序：列表第一个可能正是已用 95% 的账号。
    const fallbackCmp = (a, b) => {
      const sa = sigs.get(a), sb = sigs.get(b);
      if (sa.usedPct !== sb.usedPct) return sa.usedPct - sb.usedPct;
      if (sa.urgency !== sb.urgency) return sa.urgency - sb.urgency;
      if (sa.resetAt !== sb.resetAt) return sa.resetAt - sb.resetAt;
      const fa = this.accountInFlight(route.providerId, a), fb = this.accountInFlight(route.providerId, b);
      if (fa !== fb) return fa - fb;
      return (order.get(a) || 0) - (order.get(b) || 0);
    };
    if (!usable.length) {
      const fallbackIdle = pool.filter((a) => this.accountInFlight(route.providerId, a) === 0);
      const fallback = (fallbackIdle.length ? fallbackIdle : pool).slice().sort(fallbackCmp);
      return fallback[0] || accounts[0];
    }
    const cands = usable;
    const cmp = (a, b) => {
      const sa = sigs.get(a), sb = sigs.get(b);
      if (sa.urgency !== sb.urgency) return sa.urgency - sb.urgency;
      if (sa.usedPct !== sb.usedPct) return sa.usedPct - sb.usedPct;
      if (sa.resetAt !== sb.resetAt) return sa.resetAt - sb.resetAt;
      const fa = this.accountInFlight(route.providerId, a), fb = this.accountInFlight(route.providerId, b);
      if (fa !== fb) return fa - fb;
      return (order.get(a) || 0) - (order.get(b) || 0);
    };
    const idle = cands.filter((a) => this.accountInFlight(route.providerId, a) === 0);
    const sorted = (idle.length ? idle : cands).slice().sort(cmp);
    return sorted[0] || accounts[0];
  }

  /** 额度轮询：记住最近一次实际回答的账号（管理页展示「当前：xxx」；纯内存，不落盘）。 */
  noteQuotaAccount(route, account) {
    if (!this.quotaPicks) this.quotaPicks = {};
    this.quotaPicks[route.providerId] = { account, at: Date.now() };
  }

  /** 额度轮询失败换号的候选顺序：picked 第一，其余未休息的按同一排序键，最后休息中的（恢复早的在前）。 */
  quotaCandidates(route, picked) {
    const accounts = Array.isArray(route.accounts) && route.accounts.length ? route.accounts : [route.account];
    const now = Date.now();
    const rests = (this.rest && this.rest[route.providerId]) || {};
    const resting = (a) => !!(rests[a] && (rests[a].until || rests[a]) > now);
    const sigs = new Map(accounts.map((a) => [a, this.quotaSignal(route.providerId, a, now)]));
    const order = new Map(accounts.map((a, i) => [a, i]));
    const cmp = (a, b) => {
      const sa = sigs.get(a), sb = sigs.get(b);
      if (sa.blocked !== sb.blocked) return sa.blocked ? 1 : -1;
      if (sa.urgency !== sb.urgency) return sa.urgency - sb.urgency;
      if (sa.usedPct !== sb.usedPct) return sa.usedPct - sb.usedPct;
      if (sa.resetAt !== sb.resetAt) return sa.resetAt - sb.resetAt;
      return (order.get(a) || 0) - (order.get(b) || 0);
    };
    const rest = accounts.filter(resting).sort((a, b) => this.restUntil(route, a) - this.restUntil(route, b));
    const others = accounts.filter((a) => a !== picked && !resting(a)).sort(cmp);
    return [picked, ...others, ...rest];
  }

  /**
   * 左侧账号卡片 / 会话面板「环境」区块的数据：这个会话当前用的 magpie provider / 账号 / 额度 / 状态。
   * 旧字段（account / accounts / resting / rest / usage / at）保持兼容状态栏胶囊（MagpieAccountBadge）；
   * 新增 quotaLimit / currentAccountKey / orderedAccounts 供会话面板账号列表使用（按轮询机制排序、当前账号在前）。
   * 口径：currentAccountKey / orderedAccounts[].current 必须与胶囊显示的 account 同源，即本会话主请求实际回答的账号
   * serving[sessionId].account（所有路由一致，含 order / 单账号）；只有 serving 缺失或已不在账号列表时才回退路由指针。
   * 见 docs/requirements/270102-k3m9xw-session-panel-accounts.md。
   */
  async sessionAccount(sessionId) {
    const rec = this.serving && this.serving[sessionId];
    if (!rec) return { ok: true, found: false };
    const p = this.snapshot.providers[rec.provider];
    if (!p) return { ok: true, found: false };
    const provider = rec.provider;
    const accounts = Array.isArray(p.accounts) ? p.accounts : [];
    const key = rec.account || "";
    const acct = accounts.find((a) => a.key === key) || null;
    const restMap = (this.rest && this.rest[provider]) || {};
    const now = Date.now();
    const restOf = (account) => {
      const r = restMap[account];
      if (r === undefined || r === null) return { resting: false, until: 0, raw: null };
      const until = Number(r && typeof r === "object" ? r.until : r) || 0;
      return until > now ? { resting: true, until, raw: r } : { resting: false, until: 0, raw: null };
    };
    const restInfo = key ? restOf(key) : { resting: false, until: 0, raw: null };
    const rest = restInfo.resting ? restInfo.raw : null;
    // 额度读取：优先缓存（不触发网络）；缓存缺失时只对 p.usage === true 的 provider 并发调用 accountUsage。
    // 不串行等待：30 个账号逐个 await 会把接口拖到几十秒；当前账号仍会被等待（旧行为：胶囊依赖顶层 usage）。
    const canFetchUsage = p.usage === true;
    const usageRaw = new Map(); // account key -> 原始 usage 对象（含 { error }）或 null
    const usageErrors = new Map(); // account key -> 读取失败文案
    const pending = [];
    const remember = (account, value) => {
      if (value && typeof value === "object" && value.error) {
        usageRaw.set(account, value);
        usageErrors.set(account, String(value.error));
      } else {
        usageRaw.set(account, value === undefined ? null : value);
      }
    };
    for (const a of accounts) {
      const cached = this.cachedUsage(provider, a.key);
      if (cached !== null && cached !== undefined) remember(a.key, cached);
      else if (canFetchUsage) pending.push(a.key);
      else remember(a.key, null);
    }
    if (key && !accounts.some((a) => a.key === key)) {
      const cached = this.cachedUsage(provider, key);
      if (cached !== null && cached !== undefined) remember(key, cached);
      else if (canFetchUsage) pending.push(key);
      else remember(key, null);
    }
    // 并发上限 4：既避免 30 个账号串行等待，也不在同一时刻向 loader 灌几十个 usage 请求。
    const usageWorkers = Math.min(4, pending.length);
    let usageCursor = 0;
    const usageWorker = async () => {
      for (;;) {
        const account = pending[usageCursor];
        if (usageCursor >= pending.length) return;
        usageCursor += 1;
        try {
          remember(account, await this.accountUsage(provider, account));
        } catch (error) {
          usageRaw.set(account, null);
          usageErrors.set(account, errText(error));
        }
      }
    };
    await Promise.all(Array.from({ length: usageWorkers }, usageWorker));
    const usage = key ? (usageRaw.has(key) ? usageRaw.get(key) : null) : null;
    const routing = p.routing || "quota";
    const quotaLimit = quotaLimitOr(this.quotaLimits && this.quotaLimits[p.id], quotaLimitOr(p.quotaLimit));
    // status() 不含 sticks（纯内存的 rotate 会话粘性），排序/当前账号需要它：合并一份只读快照，不改 status() 契约。
    const status = { ...this.status(), sticks: this.sticks || {} };
    // 单账号在 rebuild 里 routing 恒为 order；这里只按 routing 判断，不把 p.single（登录态是否单账号）当作轮询机制。
    // servingAccount 传 serving[sessionId].account（即顶层 account 的 key）；accounts 让 currentSessionAccountKey 校验它仍属于该 provider。
    const options = { sessionId: String(sessionId || ""), servingAccount: key, accounts };
    const currentAccountKey = currentSessionAccountKey(status, provider, routing, key, options);
    // usageByAccount：账号 key → usage 对象（读取失败时为 null，排序时按无额度数据处理）。
    const usageByAccount = {};
    for (const a of accounts) {
      const raw = usageRaw.get(a.key);
      usageByAccount[a.key] = raw && typeof raw === "object" && raw.error ? null : (raw || null);
    }
    const ordered = orderSessionAccounts(accounts, provider, routing, status, usageByAccount, now, quotaLimit, options);
    const orderedAccounts = ordered.map((a) => {
      const r = restOf(a.key);
      const raw = usageRaw.has(a.key) ? usageRaw.get(a.key) : null;
      const error = usageErrors.get(a.key) || "";
      const item = {
        key: a.key,
        label: a.label,
        resting: r.resting,
        until: r.until,
        inFlight: this.accountInFlight(provider, a.key),
        current: a.key === currentAccountKey,
        usage: error ? null : (raw || null),
      };
      if (error) item.usageError = error;
      return item;
    });
    // 轮询机制已排好序；若当前账号在列表里但不在第一位（如 quota 的紧迫度排序、drain/rotate 的 serving 兜底），
    // 把它移到第一位，其余账号保持相对顺序。order / 单账号同样把本会话 serving 账号排第一（与胶囊一致）；
    // 没有 currentAccountKey（serving 为空且无指针）时保持排序原样。
    if (currentAccountKey && orderedAccounts.length > 1) {
      const index = orderedAccounts.findIndex((a) => a.key === currentAccountKey);
      if (index > 0) orderedAccounts.unshift(...orderedAccounts.splice(index, 1));
    }
    return {
      ok: true, found: true,
      provider,
      providerName: p.displayName || providerDisplayName(p.id, p.name) || provider,
      routing,
      quotaLimit,
      currentAccountKey,
      account: acct ? { key: acct.key, label: acct.label } : (key ? { key, label: key } : null),
      accounts: accounts.map((a) => {
        const r = restOf(a.key);
        return { key: a.key, label: a.label, resting: r.resting, until: r.until };
      }),
      orderedAccounts,
      resting: !!rest,
      rest: rest ? { until: rest.until, status: rest.status } : null,
      usage,
      at: new Date().toISOString(),
    };
  }

  /** 这个会话上次答的账号（purpose 的辅助请求用它，不占轮次、不改 stick）。 */
  currentRotatingAccount(route, options) {
    const sid = options && options.sessionId !== undefined && options.sessionId !== null ? String(options.sessionId) : "";
    const bySession = this.sticks && this.sticks[route.providerId];
    return bySession && sid && bySession[sid] ? bySession[sid].account : "";
  }

  /** 账号休息（429 / 5xx 之后）：在 until 之前轮询不再选它，避免每条消息都先撞一次 429。 */
  restRotatingAccount(route, account, until, info) {
    if (!this.rest) this.rest = {};
    const m = this.rest[route.providerId] || (this.rest[route.providerId] = {});
    const prev = m[account];
    const prevUntil = prev ? (prev.until || prev) : 0;
    m[account] = {
      until: Math.max(prevUntil || 0, until),
      status: (info && info.status) || 429,
      error: (info && info.error) || "",
      at: Date.now(),
    };
    try { writeRests(this.rest); } catch (_) { /* 写盘失败不影响休息判断 */ }
  }

  /** 读取某账号当前的休息条目快照（不存在返回 null）；只读，不修改。 */
  restEntryOf(provider, account) {
    const m = this.rest && this.rest[provider];
    const r = m && Object.prototype.hasOwnProperty.call(m, account) ? m[account] : null;
    if (!r) return null;
    return { until: Number(r.until || r) || 0, status: r.status, error: r.error || "", at: r.at || 0 };
  }

  /** 两条休息条目是否同一条（用于探测前后比较：期间被其他请求解除或重写时以最新状态为准，不覆盖）。 */
  sameRestEntry(a, b) {
    if (!a || !b) return !a && !b;
    return a.until === b.until && a.status === b.status && a.error === b.error && a.at === b.at;
  }

  /** 解除某账号的休息（手动探测成功时调用）；返回是否确实删掉了一条休息记录。 */
  clearRotatingAccountRest(provider, account) {
    const m = this.rest && this.rest[provider];
    if (!m || !Object.prototype.hasOwnProperty.call(m, account)) return false;
    delete m[account];
    if (Object.keys(m).length === 0) delete this.rest[provider];
    try { writeRests(this.rest); } catch (_) { /* 写盘失败不影响内存里的休息判断 */ }
    return true;
  }

  /**
   * 为手动探测挑一个该账号可用的完整模型对象（必须有 npm/apiId/url，探测请求要走真实对话链路）。
   * 顺序：该账号缓存的模型 → 该 provider 路由里的完整模型（优先账号自己的路由）→ 原始 provider 的 configModels
   * → snapshot 的 allModels/defaultModels（精简条目，用 provider 的 npm/api 补齐）。账号声明过的模型优先。
   */
  restProbeModel(p, account) {
    const acc = (p.accounts || []).find((a) => a.key === account) || {};
    const enrich = (m) => {
      if (!m || typeof m !== "object") return null;
      const id = m.id || m.apiId || "";
      if (!id) return null;
      return { ...m, id, apiId: m.apiId || id, npm: m.npm || p.npm || "@ai-sdk/openai-compatible", url: m.url || p.api || "" };
    };
    const candidates = [];
    const push = (m) => { const e = enrich(m); if (e && !candidates.some((x) => x.id === e.id)) candidates.push(e); };
    const cached = this.modelCache && this.modelCache[account] && Array.isArray(this.modelCache[account].models) ? this.modelCache[account].models : [];
    for (const m of cached) push(m);
    const routes = Object.values(this.snapshot.routes || {}).filter((r) => r && r.providerId === p.id);
    const own = routes.filter((r) => r.account === account || (Array.isArray(r.accounts) && r.accounts.includes(account)));
    for (const r of [...own, ...routes.filter((r) => !own.includes(r))]) for (const m of Array.isArray(r.models) ? r.models : []) push(m);
    const raw = (Array.isArray(this.providers) ? this.providers : []).find((x) => x && x.id === p.id) || {};
    const base = { ...raw, npm: raw.npm || p.npm || "", api: raw.api || p.api || "" };
    for (const src of [raw.configModels, p.configModels]) {
      if (src) for (const m of normalizeModels(src, base)) push(m);
    }
    for (const m of Array.isArray(p.allModels) ? p.allModels : []) push(m);
    for (const m of Array.isArray(p.defaultModels) ? p.defaultModels : []) push(m);
    if (!candidates.length) return null;
    // 账号声明过的模型优先（账号目录里的 models[].id），找不到再退回第一个候选。
    const declared = Array.isArray(acc.models) ? acc.models.map((m) => m && m.id).filter(Boolean) : [];
    for (const id of declared) { const hit = candidates.find((m) => m.id === id); if (hit) return hit; }
    return candidates[0];
  }

  /**
   * 手动探测账号是否已解除限制（用户点「测试是否解除限制」时调用，不自动轮询）。
   * 走真实对话同一套链路（testModelOnce：host.fetchStream + protocolForNpm/encodeRequest，maxTokens 16 的 ping）。
   * 休息状态的裁决（见 docs/requirements/261229-22g7lg-magpie-rest-probe-bigger-detail.md）：
   *  - 2xx：仅当账号此刻仍在休息且休息条目与探测前是同一条时解除休息并写回 rests.json；
   *  - 429：保持休息，若条目未被其他请求改动则把 until 刷新为 now + REST_MS（沿用固定 30 分钟规则）、error 更新为本次响应；
   *  - 402 / 5xx / 其它 HTTP / 网络错误：保持休息不变，返回错误信息供提示；一次探测失败绝不清掉休息；
   *  - 探测期间账号休息被其他请求解除或重写：以最新状态为准，不覆盖。
   */
  async probeRest(provider, account) {
    const p = this.snapshot.providers[provider];
    if (!p) return { ok: false, cleared: false, error: "没有这个 provider：" + provider };
    if (!(p.accounts || []).some((a) => a.key === account)) return { ok: false, cleared: false, error: "没有这个账号：" + account };
    const before = this.restEntryOf(provider, account);
    const restingBefore = !!(before && before.until > Date.now());
    const model = this.restProbeModel(p, account);
    if (!model) return { ok: false, cleared: false, resting: restingBefore, error: "这个账号没有可用模型，无法测试" };
    let probe;
    try { probe = await this.testModelOnce(provider, account, model); }
    catch (error) { probe = { ok: false, error: String(error && error.message ? error.message : error) }; }
    const current = this.restEntryOf(provider, account);
    const unchanged = this.sameRestEntry(before, current);
    if (probe && probe.ok === true) {
      // 2xx：账号已可用。探测期间休息被解除（当前已不在休息）同样视为已解除；若被改写成新的休息则不覆盖。
      if (!restingBefore) return { ok: true, cleared: false, status: probe.status, message: "账号当前未被限制，探测成功" };
      if (!current || !(current.until > Date.now())) return { ok: true, cleared: true, status: probe.status, message: "限制已解除，账号恢复可用" };
      if (!unchanged) return { ok: true, cleared: false, status: probe.status, message: "探测成功，但账号休息状态刚被其他请求更新，以最新状态为准" };
      this.clearRotatingAccountRest(provider, account);
      return { ok: true, cleared: true, status: probe.status, message: "限制已解除，账号恢复可用" };
    }
    const status = probe && Number(probe.status) > 0 ? Number(probe.status) : 0;
    const error = String((probe && probe.error) || "探测失败");
    if (status === 429) {
      // 仍限流：保持休息；条目未变时按固定 30 分钟规则刷新 until/error，条目已被其他请求改动则不覆盖。
      if (unchanged && current && restingBefore) {
        this.restRotatingAccount({ providerId: provider }, account, Date.now() + REST_MS, { status: 429, error });
      }
      const changed = !unchanged;
      return {
        ok: false, cleared: false, limited: true, status, error,
        message: changed ? "仍被限流（休息状态已被其他请求更新，以最新状态为准）" : "仍被限流，休息 30 分钟后会自动再试这个账号",
        rest: this.restEntryOf(provider, account),
      };
    }
    if (status === 402) {
      return { ok: false, cleared: false, limited: true, status, error, message: "仍被限制：额度不足（HTTP 402），休息保持不变", rest: current };
    }
    if (status >= 500) {
      return { ok: false, cleared: false, limited: true, status, error, message: "上游暂时不可用（HTTP " + status + "），账号保持休息", rest: current };
    }
    if (status > 0) {
      return { ok: false, cleared: false, status, error, message: "探测返回 HTTP " + status + "，账号保持休息", rest: current };
    }
    return { ok: false, cleared: false, error, message: "探测失败：" + error + "，账号保持休息", rest: current };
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
        provider, account, model: model.apiId || model.id, npm, protocol, modelUrl: model.url || "", url: "", method: "POST", headers: {},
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
    // 数据源是「国内镜像」时安装直接走 npmmirror；官方源安装遇到网络错误自动用 npmmirror 重试一次。
    // npm 上没有的 @magpie-community 包由 installPlugin 自动回退到社区 dist 分支（对齐 magpie installDist）。
    const source = readMarketSource();
    // 与 refresh 的 load 互斥，避免 pnpm 改写 node_modules 时 loader 正在读插件入口（见 withPluginFsLock）。
    const result = await this.withPluginFsLock(() => this._installPlugin(spec, source === "mirror" ? { registry: NPMMIRROR, source } : { fallbackRegistry: NPMMIRROR, source }));
    if (!result.ok) return result;
    try { await this.refresh(); } catch (error) { log("magpie", "安装后刷新失败：" + String(error && error.message ? error.message : error)); }
    return {
      ok: true, spec: result.spec, version: result.version || "", installSource: result.installSource || "npm",
      registryUsed: result.registryUsed, retriedWithMirror: result.retriedWithMirror === true,
    };
  }

  async uninstall(name) {
    const result = await this.withPluginFsLock(() => this._removePlugin(name));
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
        // 先把「登录成功但正在同步账号」告诉前端，等 refresh 把账号/路由/模型都更新完再报 ok——
        // 否则前端拿到 ok 就刷新 status，看到的还是旧账号列表，要等一会儿才出现新账号。
        this.logins.set(session, { status: "pending", stage: "refreshing", provider: result.provider, account: result.account });
        try { await this.refresh(); } catch (error) { log("magpie", "登录后刷新失败：" + String(error && error.message ? error.message : error)); }
        this.logins.set(session, { status: "ok", provider: result.provider, account: result.account });
      } else {
        this.logins.set(session, { status: "error", error: (result && result.error) || "登录失败" });
      }
    }).catch((error) => {
      // 即使写 logins 时出错也不能让 rejection 漏出去：它在 host 主进程里会直接变成致命退出。
      try { this.logins.set(session, { status: "error", error: errText(error) }); } catch (_) { /* 不向进程外抛 */ }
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
    // 一次性清掉所有受管计时器（签到、账本换日、插件更新、LLM 重试……），旧一代在热重载后不再触发任何回调。
    for (const handle of Array.from(this._timers || [])) { try { clearTimeout(handle); clearInterval(handle); } catch (_) { /* already gone */ } }
    if (this._timers) this._timers.clear();
    this.checkinTimer = null;
    this._checkinFirstTimer = null;
    this._checkinSoonTimer = null;
    this.ledgerTimer = null;
    this.pluginUpdateTimer = null;
    this.pluginUpdateFirst = null;
    this.quotaTimer = null;
    this.quotaFirstTimer = null;
    this.renewTimer = null;
    this.renewAt = 0;
    this.renewRunning = false;
    this.renewFailed = new Map();
    this.inFlight = new Map();
    this._llmRetryTimer = null;
    try { this.host.stop(); } catch (_) { /* gone */ }
    try { if (this.handle) this.handle(); } catch (_) { /* already gone */ }
    this.handle = null;
    this.importing = false;
    setMagpieSnapshot({ providers: {}, routes: {} });
    if (current === this) current = null;
    try { if (generationState().current === this) generationState().current = null; } catch (_) { /* 全局槽不可写不影响释放 */ }
  }
}
