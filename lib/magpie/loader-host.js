/**
 * Magpie 社区 provider 插件的加载器（子进程）。
 *
 * 按公开的 OpenCode 1.x 插件约定加载 npm 包：插件函数 (input, options) => hooks，
 * hooks 里有 auth（methods / loader）、provider.models、config、chat.headers 等。
 * 本文件不引用 magpie 的源码，只实现反代需要的 hook 子集；
 * 与父进程之间用 stdin/stdout 一行一条 JSON 通信（见 lib/magpie/host.js）。
 */
import fs from "node:fs";
import path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { pathToFileURL } from "node:url";
import { importMagpieAccounts, magpieAuthSourcePath } from "./account-import.js";
import { importExportedFile } from "./account-export.js";
import { normalizeUsage } from "./usage.js";
import { fetchErrorFacts, errorPayload } from "./fetch-error.js";
import { providerDisplayName } from "./display-name.js";
import {
  normalizeActions, normalizeActionResult, normalizeOptions, normalizeCheckinResult,
  normalizeCallsResult, normalizeImportResults, providerFlagsOf, modelExtrasOf, shown,
  renewAtOf, refreshLeadOf, secretOf, authChanged, retryAfter, keepsAlive,
} from "./hooks.js";

const INDEX_FILES = ["index.ts", "index.tsx", "index.js", "index.mjs", "index.cjs"];
const SUFFIX = { anthropic: "/messages", chat: "/chat/completions", responses: "/responses" };
const scope = new AsyncLocalStorage();
// Magpie 客户端登录的账号与 dsh-cuckoo 的登录在各自目录；不直接读取 Magpie 的业务文件，只认下面这个入口。
const IMPORT_SOURCE = magpieAuthSourcePath();

let authPath = "";
let directory = "";
let hooks = []; // { spec, target, hooks }
const providers = new Map(); // id -> provider record
const loaders = new Map(); // account key -> { sig, value }
const sessions = new Map(); // session id -> pending sign-in
let nextSession = 1;
let loadNonce = Date.now();
let configObject = {};
let chosenOptions = {}; // provider id -> { optionKey: boolean }（用户对 auth.options 的选择，load 时由父进程传入）

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

function toErr(error) {
  return String(error && error.stack ? error.stack : error && error.message ? error.message : error);
}

function log(message) {
  send({ event: "log", message: String(message) });
}

function readAuth() {
  try {
    const value = JSON.parse(fs.readFileSync(authPath, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch (_) {
    return {};
  }
}

function writeAuth(all) {
  fs.mkdirSync(path.dirname(authPath), { recursive: true });
  const tmp = authPath + ".tmp-" + process.pid + "-" + Date.now();
  fs.writeFileSync(tmp, JSON.stringify(all, null, 2), "utf8");
  fs.renameSync(tmp, authPath);
}

function accountsOf(provider) {
  const all = readAuth();
  return Object.keys(all)
    .filter((key) => key === provider || key.startsWith(provider + "#"))
    .sort((a, b) => (a === provider ? -1 : b === provider ? 1 : a < b ? -1 : a > b ? 1 : 0));
}

function providerOf(key) {
  return String(key).split("#")[0];
}

function freshKey(provider) {
  const all = readAuth();
  if (!(provider in all)) return provider;
  for (;;) {
    const key = provider + "#" + Math.random().toString(36).slice(2, 8);
    if (!(key in all)) return key;
  }
}

function signInKey(provider, account, single) {
  if (single) return accountsOf(provider)[0] || provider;
  if (account && providerOf(account) === provider) return account;
  return freshKey(provider);
}

function authCopy(key) {
  const value = readAuth()[key];
  return value === undefined ? undefined : structuredClone(value);
}

function dropLoader(key) {
  loaders.delete(key);
}

// 见 docs/requirements/261229-af8500-magpie-account-import.md：
// 只导入不修改 Magpie。两个账号文件若相同（测试或误配置），写目标就等于写 Magpie，所以拒绝导入。
function isOwnAuthPath(sourcePath) {
  if (typeof sourcePath !== "string" || !sourcePath || !authPath) return true;
  try {
    const canonical = (file) => fs.existsSync(file) ? fs.realpathSync(file) : path.resolve(file);
    const target = canonical(authPath);
    const source = canonical(sourcePath);
    const norm = (p) => process.platform === "win32" ? p.toLowerCase() : p;
    if (norm(target) === norm(source)) return true;
    if (!fs.existsSync(target) || !fs.existsSync(source)) return false;
    const a = fs.statSync(target), b = fs.statSync(source);
    return a.dev === b.dev && a.ino === b.ino;
  } catch (_) { return true; /* 无法确认路径时宁可拒绝导入，避免误写 Magpie 账号文件 */ }
}

function makeClient() {
  const known = {
    auth: {
      set: async (opts) => {
        const id = opts && opts.path ? opts.path.id : opts && opts.id;
        const body = opts && opts.body ? opts.body : opts && opts.auth;
        if (typeof id === "string" && body && typeof body === "object") {
          const store = scope.getStore();
          const key = store && store.provider === id ? store.key : id;
          const all = readAuth();
          all[key] = body;
          writeAuth(all);
          dropLoader(key);
          send({ event: "auth", provider: providerOf(key), account: key });
        }
        return { data: true };
      },
      remove: async (opts) => {
        const id = opts && opts.path ? opts.path.id : opts && opts.id;
        if (typeof id === "string") {
          const store = scope.getStore();
          const key = store && store.provider === id ? store.key : id;
          const all = readAuth();
          delete all[key];
          writeAuth(all);
          dropLoader(key);
        }
        return { data: true };
      },
      // magpie 约定（host.js underRenewLock）：client.auth.lock({path: {id}}, fn) 让插件在「该账号的续期锁」内
      // 执行 fn(stored)，stored 是此刻磁盘上的凭据；fn 里用 auth.set 保存的结果在锁释放前落盘。
      // 嵌套调用（同一账号已在锁内，如 auth.refresh 内部）直接执行。旧宿主没有这个方法时插件会退回原逻辑。
      lock: async (opts, fn) => {
        const id = opts && opts.path ? opts.path.id : opts && opts.id;
        const store = scope.getStore();
        const key = typeof id === "string" && store && store.provider === id ? store.key : (typeof id === "string" ? id : (store ? store.key : ""));
        if (typeof fn !== "function") return { data: undefined };
        const held = renewHeld.getStore();
        if (held && held.has(key)) return { data: await fn(authCopy(key)) };
        // 同一账号的 lock 串行（也等正在进行的宿主续期结束），避免一次性的 refresh token 被花两次。
        const prev = authLocks.get(key) || Promise.resolve();
        let release;
        const gate = new Promise((ok) => { release = ok; });
        const chained = prev.then(() => gate, () => gate);
        authLocks.set(key, chained);
        try {
          await prev.catch(() => {});
          const renewingNow = renewing.get(key);
          if (renewingNow) await renewingNow.catch(() => {});
          return { data: await renewHeld.run(new Set([...(held || []), key]), () => fn(authCopy(key))) };
        } finally {
          release();
          if (authLocks.get(key) === chained) authLocks.delete(key);
        }
      },
    },
    app: {
      log: async (opts) => {
        const body = opts && opts.body ? opts.body : opts || {};
        log("[" + (body.service || "plugin") + "] " + (body.message || ""));
        return { data: true };
      },
    },
    tui: {
      showToast: async () => ({ data: true }),
    },
    config: {
      get: async () => ({ data: configObject }),
    },
  };
  const stub = (name) => {
    const fn = async () => ({ data: undefined });
    return new Proxy(fn, {
      get(_, key) {
        if (key === "then") return undefined;
        return stub(name + "." + String(key));
      },
      apply() { return Promise.resolve({ data: undefined }); },
    });
  };
  const wrap = (target, name) => new Proxy(target, {
    get(obj, key) {
      if (key in obj) {
        const value = obj[key];
        return value && typeof value === "object" ? wrap(value, name + "." + String(key)) : value;
      }
      if (key === "then") return undefined;
      return stub(name + "." + String(key));
    },
  });
  return wrap(known, "client");
}

/** auth.options（magpie 的插件选项）: {key, label, description, default, confirm, labels, descriptions, confirms, filtersModels, placement}。
 *  归一化规则（含 confirms / filtersModels / placement）在 hooks.js 的 normalizeOptions，见 docs/requirements/261229-h00k5x-magpie-hooks-compat.md。 */
function optionDefsOf(auth) {
  return normalizeOptions(auth);
}

function optionValue(provider, key) {
  const own = chosenOptions && chosenOptions[provider];
  if (own && typeof own[key] === "boolean") return own[key];
  const p = providers.get(provider);
  const def = optionDefsOf(p && p.auth).find((o) => o.key === key);
  return !!(def && def.default === true);
}

function optionValues(provider) {
  const p = providers.get(provider);
  const out = {};
  for (const o of optionDefsOf(p && p.auth)) out[o.key] = optionValue(provider, o.key);
  return out;
}

function makeInput() {
  return {
    client: makeClient(),
    project: { id: "magpie", worktree: directory, vcs: undefined, time: { created: Date.now() } },
    directory,
    worktree: directory,
    serverUrl: new URL("http://127.0.0.1:4096"),
    $: () => { throw new Error("Bun.$ 不可用：该插件需要 Bun shell"); },
    magpie: {
      option: (provider, key) => optionValue(provider, key),
      options: (provider) => optionValues(provider),
      load: () => {},
      tag: () => {},
      usage: () => {},
      account: (id) => { const s = scope.getStore(); return s && s.provider === id ? s.key : id; },
      // 我们已实现 auth.action（用量卡按钮）与 checkin 的 action_required 结果，插件可据此探测；
      // 其余仍按不支持声明（askedOnlySearches / chatSearches / searchCards 暂无对应场景）。
      // 见 docs/requirements/261229-h00k5x-magpie-hooks-compat.md。
      cardActions: true, askedOnlySearches: false, chatSearches: false, searchCards: false, checkinActionRequired: true,
    },
  };
}

function readPkg(target) {
  try { return JSON.parse(fs.readFileSync(path.join(target, "package.json"), "utf8")); } catch (_) { return null; }
}

/**
 * The files an OpenCode 1.x plugin may load from, in priority order (main before exports[.]).
 *
 * 返回的是入口文件的 realpath，而不是 node_modules 里的符号链接路径（见 docs/requirements/261231-gd8f3i-magpie-plugin-update-reload.md）：
 * Node 的 ESM 解析器会按「真实路径」缓存解析结果。pnpm 更新插件时把 node_modules/<pkg> 链接从旧版本指向新版本
 * （.pnpm/<pkg>@旧 → .pnpm/<pkg>@新），但同一个 loader 进程里再次 import 旧链接路径时，Node 仍会回到第一次解析出的
 * .pnpm/...@旧/index.mjs；旧版本目录被 pnpm 清理后就抛 ENOENT（插件加载失败），没被清理时则继续跑旧代码。
 * 先 realpath 再 import，每次加载都会拿到当前链接真正指向的版本目录。
 */
function entries(target) {
  const stat = fs.statSync(target, { throwIfNoEntry: false });
  if (!stat) throw new Error("插件目录不存在：" + target);
  if (!stat.isDirectory()) return [target];
  const out = [];
  const add = (value) => { if (typeof value === "string" && value.trim()) out.push(path.resolve(target, value.trim())); };
  const pick = (value) => (typeof value === "string" ? value : value && (value.import || value.default));
  const pkg = readPkg(target);
  if (pkg) {
    const ex = pkg.exports && typeof pkg.exports === "object" && !Array.isArray(pkg.exports) ? pkg.exports : undefined;
    if (ex) add(pick(ex["./server"]));
    add(pkg.main);
    if (ex) add(pick(ex["."]));
    if (typeof pkg.exports === "string") add(pkg.exports);
  }
  for (const name of INDEX_FILES) {
    const file = path.join(target, name);
    if (fs.existsSync(file)) out.push(file);
  }
  if (out.length === 0) throw new Error((pkg && pkg.name ? pkg.name : target) + " 不是 OpenCode 插件：package.json 没有 main / exports，也没有 index 文件");
  // 链接路径和 realpath 都保留：Node 对符号链接默认按 realpath 解析模块，但显式传 realpath 可避免它先按链接路径
  // 记下旧缓存；文件不存在时（例如入口被删除）原样交给 import，让调用方拿到原始错误。
  return [...new Set(out)].map((file) => { try { return fs.realpathSync(file); } catch (_) { return file; } });
}

/** Plugin functions exported by a module: default { server }, or every function / { server } export. */
function servers(mod) {
  const d = mod.default;
  if (d && typeof d === "object" && ("server" in d || "id" in d || "tui" in d)) {
    return typeof d.server === "function" ? [d.server] : [];
  }
  const seen = new Set();
  const out = [];
  for (const value of Object.values(mod)) {
    if (seen.has(value)) continue;
    seen.add(value);
    if (typeof value === "function") out.push(value);
    else if (value && typeof value === "object" && typeof value.server === "function") out.push(value.server);
  }
  return out;
}

function sanitizeMethods(auth) {
  return (Array.isArray(auth && auth.methods) ? auth.methods : []).map((m, index) => ({
    index,
    type: m.type,
    label: String(m.label || (m.type === "api" ? "API Key" : "OAuth 登录")),
    // magpie 约定：登录方式可带 labels { zh, 'zh-TW', ja, de, ... } 本地化标签（对齐 host.js methods() 的 byLang）；
    // 中文界面优先显示 labels.zh / labels['zh-CN']，未提供时回退英文 label。
    labels: m.labels && typeof m.labels === "object" && !Array.isArray(m.labels) ? m.labels : null,
    keyless: m.type === "api" && m.keyless === true && typeof m.authorize === "function",
    placeholder: typeof m.placeholder === "string" ? m.placeholder.slice(0, 200) : "",
    hasPrompts: Array.isArray(m.prompts) && m.prompts.length > 0,
    hasSecretPrompt: Array.isArray(m.prompts) && m.prompts.some((p) => p && p.type === "password"),
  }));
}

// magpie 的 rateOf：数值或 "x0.03" / "×0.03" 字符串都认；0 或无法解析视为无倍率。
function rateOf(v) {
  const n = typeof v === "string" ? Number(v.trim().replace(/^[x×]\s*|\s*[x×]$/gi, "")) : v;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0;
}

function normalizeConfigModels(cfg) {
  const out = {};
  const models = cfg && cfg.models && typeof cfg.models === "object" ? cfg.models : {};
  for (const [key, raw] of Object.entries(models)) {
    const m = raw && typeof raw === "object" ? raw : {};
    // 对齐 magpie info() 末尾：config 里 disabled: true 的模型不列出
    if (m.disabled === true) continue;
    const npm = (m.provider && m.provider.npm) || cfg.npm || "@ai-sdk/openai-compatible";
    const input = m.modalities && Array.isArray(m.modalities.input) ? m.modalities.input : ["text"];
    out[key] = {
      id: key,
      name: m.name || key,
      api: { id: m.id || key, npm, url: (m.provider && m.provider.api) || cfg.api || "" },
      limit: m.limit || {},
      capabilities: {
        reasoning: m.reasoning === true,
        attachment: m.attachment === true,
        toolcall: m.tool_call !== false,
        input: { text: true, image: input.includes("image") },
      },
      variants: m.variants || {},
      // 插件 config 模型也可能带 free / rate / rateWas（如 WorkBuddy、Qoder 的 configModels）；
      // 以前在这里被丢掉，管理页的免费/倍率徽标与价格排序只能等 provider.models 实时列表。
      free: m.free === true,
      rate: rateOf(m.rate),
      rateWas: rateOf(m.rateWas),
      ...modelExtrasOf({ ...m, id: m.id || key }),
    };
  }
  return out;
}

function buildProviders() {
  providers.clear();
  for (const h of hooks) {
    const auth = h.hooks && h.hooks.auth;
    const providerHook = h.hooks && h.hooks.provider;
    const id = (auth && auth.provider) || (providerHook && providerHook.id);
    if (!id) continue;
    const cfg = (configObject && configObject.provider && configObject.provider[id]) || {};
    const existing = providers.get(id);
    if (existing) continue; // first plugin wins, as with duplicate provider ids
    providers.set(id, {
      id,
      spec: h.spec,
      target: h.target,
      name: String(cfg.name || id),
      // displayName = 插件 config 给的 name，没有 name 时回退 id（不再有内置 id → 展示名硬映射）。
      displayName: providerDisplayName(id, cfg.name),
      npm: cfg.npm || "",
      api: cfg.api || "",
      // provider 级 magpie 字段：website（只认 https）、decide、searches、deferredTools、passthrough。
      // 见 docs/requirements/261229-h00k5x-magpie-hooks-compat.md。
      ...providerFlagsOf(cfg),
      methods: sanitizeMethods(auth),
      single: !!(auth && auth.single === true),
      icon: auth && typeof auth.icon === "string" ? auth.icon : "",
      configModels: normalizeConfigModels(cfg),
      auth,
      providerHook,
      hooks: h.hooks,
    });
  }
}

function providerInfoOf(p) {
  return {
    id: p.id, name: p.name, npm: p.npm, api: p.api,
    website: p.website || "",
    decide: p.decide === true, searches: p.searches === true, deferredTools: p.deferredTools === true, passthrough: p.passthrough === true,
    models: structuredClone(p.configModels || {}),
  };
}

function normalizeModel(id, m) {
  if (!m || typeof m !== "object") return null;
  const api = m.api && typeof m.api === "object" ? m.api : {};
  // 对齐 magpie host.js 的 hooked()：有的插件在模型上直接给 reasoning / attachment / modalities，
  // 没有放进 capabilities；只认 capabilities 会让这些模型被当成不支持推理/图片。
  const caps = m.capabilities && typeof m.capabilities === "object" ? { ...m.capabilities } : {};
  if (caps.reasoning === undefined && typeof m.reasoning === "boolean") caps.reasoning = m.reasoning;
  if (caps.attachment === undefined && typeof m.attachment === "boolean") caps.attachment = m.attachment;
  if (caps.input === undefined && m.modalities && Array.isArray(m.modalities.input)) {
    const kinds = m.modalities.input;
    caps.input = { text: kinds.includes("text"), image: kinds.includes("image"), audio: kinds.includes("audio"), video: kinds.includes("video"), pdf: kinds.includes("pdf") };
  }
  return {
    id,
    name: m.name || id,
    api: { id: api.id || id, npm: api.npm || "", url: api.url || "" },
    limit: m.limit || {},
    capabilities: caps,
    variants: m.variants || {},
    status: m.status || "active",
    // magpie 的模型字段：免费 / 每次请求的倍率 / 折扣前倍率
    free: m.free === true,
    rate: rateOf(m.rate),
    rateWas: rateOf(m.rateWas),
    // 模型级 magpie 字段：decides / searches / searchTool / tag / also / former / serviceTiers
    ...modelExtrasOf({ ...m, id }),
  };
}

function sanitizeModelList(map) {
  const out = {};
  for (const [id, m] of Object.entries(map || {})) {
    const n = normalizeModel(id, m);
    if (n) out[id] = n;
  }
  return out;
}

async function loadPlugins(list) {
  hooks = [];
  providers.clear();
  loaders.clear();
  sessions.clear();
  configObject = { provider: {} };
  loadNonce = Date.now();
  const results = [];
  for (const item of list || []) {
    try {
      let fns = [];
      let lastError = null;
      for (const file of entries(item.target)) {
        try {
          const mod = await import(pathToFileURL(file).href + "?v=" + loadNonce);
          const found = servers(mod);
          if (found.length) { fns = found; break; }
        } catch (error) { lastError = error; }
      }
      if (fns.length === 0) throw lastError || new Error("exports no OpenCode plugin function");
      for (const fn of fns) {
        const result = await fn(makeInput(), item.options || {});
        hooks.push({ spec: item.spec, target: item.target, hooks: result && typeof result === "object" ? result : {} });
      }
      results.push({ spec: item.spec, ok: true });
    } catch (error) {
      results.push({ spec: item.spec, ok: false, error: toErr(error) });
    }
  }
  for (const h of hooks) {
    if (typeof h.hooks.config !== "function") continue;
    try { await h.hooks.config(configObject); } catch (error) { log(h.spec + ": config hook: " + toErr(error)); }
  }
  buildProviders();
  return results;
}

function providerRecord(provider) {
  const p = providers.get(provider);
  if (!p) throw new Error("未加载的 provider：" + provider);
  return p;
}

function nextPromptOf(method, inputs) {
  const prompts = Array.isArray(method.prompts) ? method.prompts : [];
  for (const p of prompts) {
    if (!p || typeof p !== "object") continue;
    if (p.key in (inputs || {})) continue;
    if (p.when && typeof p.when === "object") {
      const v = inputs ? inputs[p.when.key] : undefined;
      const equal = v === p.when.value;
      if (p.when.op === "eq" ? !equal : equal) continue;
    }
    if (typeof p.condition === "function") {
      try { if (!p.condition(inputs || {})) continue; } catch (_) { continue; }
    }
    return {
      type: p.type === "password" ? "password" : p.type === "select" ? "select" : "text",
      key: p.key,
      message: String(p.message || p.key),
      placeholder: typeof p.placeholder === "string" ? p.placeholder : "",
      options: p.type === "select" && Array.isArray(p.options)
        ? p.options.map((o) => ({ label: String(o.label || o.value || ""), value: String(o.value ?? o.label ?? ""), hint: String(o.hint || "") }))
        : undefined,
    };
  }
  return null;
}

async function nextPrompt(params) {
  const p = providerRecord(params.provider);
  const m = p.auth && Array.isArray(p.auth.methods) ? p.auth.methods[params.method] : null;
  if (!m) throw new Error("没有这个登录方式：" + params.provider + " / " + params.method);
  if (typeof m.ask === "function") {
    const out = await m.ask(params.inputs || {});
    return out || null;
  }
  return nextPromptOf(m, params.inputs || {});
}

function readMethod(provider, index) {
  const p = providerRecord(provider);
  const m = p.auth && Array.isArray(p.auth.methods) ? p.auth.methods[index] : null;
  if (!m) throw new Error("没有这个登录方式：" + provider + " / " + index);
  return { p, m };
}

function plainAnswers(method, inputs) {
  const prompts = Array.isArray(method && method.prompts) ? method.prompts : [];
  const out = {};
  for (const [k, v] of Object.entries(inputs || {})) {
    if (prompts.some((p) => p && p.key === k && p.type === "select")) out[k] = v;
  }
  return out;
}

/** 同一个账号的判定：优先问插件 auth.same(a, b)（magpie 约定，返回 true/false/undefined），
 *  插件不判定时回退通用规则：oauth 看 accountId / uid（email / user / login 兜底），api 看 key，或 refresh 相同。 */
function sameAccount(provider, a, b) {
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const p = providers.get(provider);
  const hook = p && p.auth && typeof p.auth.same === "function" ? p.auth.same : null;
  if (hook) {
    try {
      const told = hook(a, b);
      if (typeof told === "boolean") return told;
    } catch (_) { /* 插件判定抛错时回退通用规则，不让登录失败 */ }
  }
  for (const f of ["accountId", "uid", "email", "user", "login"]) {
    const x = a[f];
    const y = b[f];
    if (typeof x === "string" && x && typeof y === "string" && y && x.toLowerCase() === y.toLowerCase()) return true;
  }
  if (a.type === "api" && b.type === "api" && a.key && a.key === b.key) return true;
  if (a.refresh && b.refresh && a.refresh === b.refresh) return true;
  return false;
}

/**
 * 存一条登录凭据。同一个账号（accountId / uid 相同）已经在 auth 里 → 覆盖那一条，
 * 不再新增 key（和 magpie 一样：重复登录同一个账号不会多出一个账号）。
 */
function storeSignIn(provider, key, record) {
  const all = readAuth();
  const dup = accountsOf(provider).find((k) => k !== key && sameAccount(provider, all[k], record));
  const target = dup || key;
  if (target !== key) delete all[key];
  all[target] = record;
  writeAuth(all);
  dropLoader(target);
  dropLoader(key);
  return target;
}

function saveSignIn(provider, key, r, inputs, method, apiKey) {
  let record = null;
  if ("refresh" in r) {
    const { type: _type, provider: _provider, refresh, access, expires, ...extra } = r;
    record = { type: "oauth", refresh: refresh || "", access: access || "", expires: expires || 0, ...extra };
  } else if ("key" in r || apiKey) {
    const md = { ...plainAnswers(method, inputs), ...(r.metadata && typeof r.metadata === "object" ? r.metadata : {}) };
    record = { type: "api", key: r.key !== undefined ? r.key : apiKey, ...(Object.keys(md).length ? { metadata: md } : {}) };
  } else {
    return null;
  }
  return storeSignIn(provider, key, record);
}

function failureOf(r) {
  const why = r && typeof r.error === "string" ? r.error.trim() : r && r.error && r.error.message ? String(r.error.message) : "";
  return why ? why.slice(0, 500) : "";
}

async function authorize(params) {
  const { p, m } = readMethod(params.provider, params.method);
  if (m.type !== "oauth") throw new Error("不是 OAuth 登录方式");
  const key = signInKey(p.id, params.account, p.single);
  const ctl = new AbortController();
  aborters.set(params.id, ctl);
  const a = await scope.run({ provider: p.id, key }, () => m.authorize(Array.isArray(m.prompts) && m.prompts.length ? params.inputs || {} : undefined, { signal: ctl.signal }));
  if (a && a.type === "failed") return { ok: false, error: failureOf(a) };
  if (!a || typeof a.callback !== "function") return { ok: false, error: p.id + " 的登录没有给出可完成的回调" };
  const session = String(nextSession++);
  sessions.set(session, { provider: p.id, key, a, inputs: params.inputs || {}, method: params.method });
  return { ok: true, session, url: a.url || "", instructions: a.instructions || "", method: a.method || "auto", opened: a.opened === true };
}

async function callback(params) {
  const s = sessions.get(params.session);
  if (!s) throw new Error("没有这个登录会话（可能已过期或已取消）");
  sessions.delete(params.session);
  const ctl = new AbortController();
  aborters.set(params.id, ctl);
  let r;
  try {
    r = await scope.run({ provider: s.provider, key: s.key }, () => (s.a.method === "code" ? s.a.callback(params.code || "", { signal: ctl.signal }) : s.a.callback(undefined, { signal: ctl.signal })));
  } catch (error) {
    return { ok: false, error: failureOf(error) || toErr(error).slice(0, 500) };
  }
  if (!r || r.type !== "success") return { ok: false, error: failureOf(r) || "登录失败" };
  let kept = r;
  if (!("refresh" in r) && !("key" in r)) {
    if (typeof r.access === "string" && r.access) kept = { ...r, refresh: "" };
    else return { ok: false, error: "登录没有返回可保存的凭据" };
  }
  const { p } = { p: providerRecord(s.provider) };
  const saved = saveSignIn(s.provider, s.key, kept, s.inputs, p.auth.methods[s.method], undefined);
  if (!saved) return { ok: false, error: "登录没有返回可保存的凭据" };
  return { ok: true, provider: s.provider, account: saved };
}

async function apiKey(params) {
  const { p, m } = readMethod(params.provider, params.method);
  if (m.type !== "api") throw new Error("不是 API Key 登录方式");
  const key = signInKey(p.id, params.account, p.single);
  const ctl = new AbortController();
  aborters.set(params.id, ctl);
  if (typeof m.authorize !== "function") {
    if (!params.key) return { ok: false, error: "请输入 API Key" };
    const md = params.inputs && Object.keys(params.inputs).length ? { metadata: params.inputs } : {};
    const account = storeSignIn(p.id, key, { type: "api", key: params.key, ...md });
    return { ok: true, provider: p.id, account };
  }
  const r = await scope.run({ provider: p.id, key }, () => m.authorize(params.inputs || {}, { signal: ctl.signal }));
  if (!r || r.type !== "success") return { ok: false, error: failureOf(r) || "登录失败" };
  if (!("key" in r) && !("refresh" in r) && !params.key) return { ok: false, error: "登录没有返回 API Key" };
  const saved = saveSignIn(p.id, key, r, params.inputs, m, params.key);
  if (!saved) return { ok: false, error: "登录没有返回可保存的凭据" };
  return { ok: true, provider: p.id, account: saved };
}

const aborters = new Map();

// ---- 后台主动续期（auth.refresh / keepAlive / refreshLead，magpie keepSignedIn） ----
// 见 docs/requirements/261229-h00k5x-magpie-hooks-compat.md：
// 插件把续期交给宿主时，在凭据到期前 refreshLead（默认 5 分钟）调用 auth.refresh，
// 把返回的字段合并回原凭据。一个账号同一时刻只续一次；失败按 retryAfter 退避，
// 插件说 signIn: "expired" 的凭据不再自动续（等用户重新登录）。
const renewing = new Map(); // account key -> Promise（进行中的续期，同一账号同一时刻只续一次）
const authLocks = new Map(); // account key -> Promise（client.auth.lock 的内存串行锁）
const unrenewed = new Map(); // account key -> { at, secret, gone, error, n }
const renewHeld = new AsyncLocalStorage(); // 当前持锁的账号 key 集合（client.auth.lock 嵌套调用直接执行）

function secretNow(record) {
  return secretOf(record);
}

/** 记录一次续期失败（同 magpie failedRenewal）：同一个凭据连续失败才累加次数。 */
function failedRenewal(key, was, gone, error) {
  const f = unrenewed.get(key);
  const secret = secretNow(was);
  const n = f && f.secret === secret ? (f.n ?? 1) + 1 : 1;
  unrenewed.set(key, { at: Date.now(), secret, gone, error, n });
}

function changedRecord(now, was) {
  return authChanged(now, was);
}

/** 续期一次（magpie renewLocked）：重新读凭据 → 调 auth.refresh → 合并字段写回。 */
async function renewLocked(provider, key, p, was) {
  const now = readAuth()[key];
  if (changedRecord(now, was)) { unrenewed.delete(key); return true; }
  const at = renewAtOf(p.auth, now);
  if (!at || Date.now() < at) return true;
  was = now;
  let got;
  try {
    got = await renewHeld.run(new Set([...(renewHeld.getStore() || []), key]), () => scope.run({ provider, key }, () => p.auth.refresh(structuredClone(was), provider)));
  } catch (error) {
    // 另一个进程/请求已经续过并写回了：以文件为准，不算失败
    if (changedRecord(readAuth()[key], was)) { unrenewed.delete(key); return true; }
    const refused = !!(error && error.signIn === "expired");
    failedRenewal(key, was, refused, String(error && error.message ? error.message : error).slice(0, 300));
    if (refused) send({ event: "signIn", provider, account: key, said: "expired" });
    log((refused ? "[error] " : "[warn] ") + provider + ": auth.refresh: " + String(error && error.message ? error.message : error) + (refused ? "; refused by the vendor, the account is marked to sign in again" : "; not renewed this time, the sign-in is kept and renewed on a later try"));
    return false;
  }
  if (!got || typeof got !== "object") {
    // 没有可保留的字段：视为本次没续到，退避后再试（magpie 同样按失败处理，避免每个请求都问一次）
    failedRenewal(key, was, false, "");
    return false;
  }
  const all = readAuth();
  // 续期期间被登出/重新登录/别的进程续过：以最新为准，不覆盖
  if (changedRecord(all[key], was)) { unrenewed.delete(key); return true; }
  const { type: _type, ...fields } = got;
  all[key] = { ...was, ...fields, type: "oauth" };
  writeAuth(all);
  dropLoader(key);
  unrenewed.delete(key);
  send({ event: "auth", provider, account: key, again: true });
  send({ event: "signIn", provider, account: key, said: "renewed" });
  return true;
}

/** 续期（同一账号同一时刻只跑一次；到期才续）。返回 Promise<boolean> 是否已是最新。 */
function renewalOf(provider, key, p) {
  const held = renewing.get(key);
  if (held) return held;
  const stored = readAuth()[key];
  const at = renewAtOf(p.auth, stored);
  if (!at || Date.now() < at) return Promise.resolve(true);
  const f = unrenewed.get(key);
  if (f && f.secret === secretNow(stored) && (f.gone || Date.now() - f.at < retryAfter(f.n ?? 1))) return Promise.resolve(false);
  const run = renewLocked(provider, key, p, stored).catch((error) => {
    failedRenewal(key, stored, false, String(error && error.message ? error.message : error).slice(0, 300));
    log("[warn] " + provider + ": auth.refresh: " + String(error && error.message ? error.message : error));
    return false;
  }).finally(() => { renewing.delete(key); });
  renewing.set(key, run);
  return run;
}

/** 请求/列表/用量/签到前把到期的凭据续一下（magpie fresh）：最多等 15 秒，超时让请求先用旧凭据。 */
async function fresh(provider, key) {
  const p = providers.get(provider);
  if (!p || !p.auth || typeof p.auth.refresh !== "function") return;
  const r = renewalOf(provider, key, p);
  let timer;
  await Promise.race([r, new Promise((ok) => { timer = setTimeout(ok, 15000); })]);
  if (timer) clearTimeout(timer);
}

/** 后台续期（magpie keepSignedIn 的宿主侧）：对到期的账号续一次，返回结果给父进程。 */
async function keepSignedIn(params) {
  const p = providerRecord(params.provider);
  const key = accountKeyFor(params.provider, params.account);
  const was = readAuth()[key];
  if (!was) throw new Error("账号未登录");
  const at = keepsAlive(p.auth) ? renewAtOf(p.auth, was) : 0;
  if (!at || Date.now() < at) return { due: false, renewed: false, waiting: false, gone: false, error: "" };
  const before = renewing.has(key);
  const r = renewalOf(p.id, key, p);
  await r;
  const now = readAuth()[key];
  if (now && changedRecord(now, was)) return { due: true, renewed: true, waiting: false, gone: false, error: "" };
  const f = unrenewed.get(key);
  const failed = !!f && f.secret === secretNow(was);
  // waiting：这次没有真正发起续期（退避中/gone），而上次续期失败过（同 magpie keepSignedIn）
  return { due: true, renewed: false, waiting: !before && failed, gone: failed && !!f.gone, error: failed ? (f.error ?? "") : "" };
}

async function getLoader(provider, key) {
  const p = providerRecord(provider);
  // 请求前把到期的凭据续一下（magpie fresh）：续期可能改变 auth，从而让下面的 loader 签名变化、重新建 loader。
  await fresh(provider, key);
  const auth = authCopy(key);
  const sig = JSON.stringify(auth || null);
  const held = loaders.get(key);
  if (held && held.sig === sig) return held.value;
  let opts = {};
  if (p.auth && typeof p.auth.loader === "function" && auth) {
    const info = providerInfoOf(p);
    opts = await scope.run({ provider, key }, () => p.auth.loader(async () => authCopy(key), JSON.parse(JSON.stringify(info)))) || {};
  }
  if (!opts.apiKey && auth && auth.type === "api") opts = { ...opts, apiKey: auth.key };
  loaders.set(key, { sig, value: opts });
  return opts;
}

async function models(params) {
  const p = providerRecord(params.provider);
  const key = params.account && providerOf(params.account) === p.id ? params.account : accountsOf(p.id)[0] || p.id;
  const auth = authCopy(key);
  const base = p.configModels || {};
  if (!p.providerHook || typeof p.providerHook.models !== "function") return { ok: true, models: base };
  if (!auth) return { ok: true, models: base };
  try {
    // 到期先续期（magpie 的 models hook 前 fresh），失败不阻塞列表
    await fresh(p.id, key);
    const info = providerInfoOf(p);
    const got = await scope.run({ provider: p.id, key }, () => p.providerHook.models(info, { auth: structuredClone(authCopy(key)), signal: new AbortController().signal }));
    const merged = { ...base, ...sanitizeModelList(got || {}) };
    return { ok: true, models: merged };
  } catch (error) {
    return { ok: false, error: String(error && error.message ? error.message : error), models: base };
  }
}

function accountKeyFor(provider, account) {
  const p = providerRecord(provider);
  return account && providerOf(account) === p.id ? account : accountsOf(p.id)[0] || p.id;
}

// normalizeUsage 抽到 usage.js（见 docs/requirements/261229-csc6t7-magpie-account-rotation.md）：可被测试直接导入。

async function usageOf(params, id) {
  const p = providerRecord(params.provider);
  const key = accountKeyFor(params.provider, params.account);
  if (!authCopy(key)) return { ok: false, error: "账号未登录" };
  if (!p.auth || typeof p.auth.usage !== "function") return { ok: false, error: "这个 provider 的插件没有 auth.usage hook" };
  const info = providerInfoOf(p);
  const ctl = new AbortController();
  aborters.set(id, ctl);
  try {
    await fresh(p.id, key);
    const u = await scope.run({ provider: p.id, key }, () => p.auth.usage(async () => authCopy(key), JSON.parse(JSON.stringify(info)), { signal: ctl.signal, asked: true }));
    if (u && ["expired", "kept", "renewed"].includes(u.signIn)) send({ event: "signIn", provider: p.id, account: key, said: u.signIn });
    const usage = normalizeUsage(u, { hasAction: typeof p.auth.action === "function" });
    // 记住该账号最近一次读数声明的按钮 id（magpie cardActionIDs）：auth.action 只允许执行这里出现过的 id。
    cardActionIDs.set(p.id + "\0" + key, (usage.actions || []).map((a) => a.id));
    return { ok: true, usage };
  } catch (error) {
    if (error && ["expired", "kept", "renewed"].includes(error.signIn)) send({ event: "signIn", provider: p.id, account: key, said: error.signIn });
    return { ok: false, error: String(error && error.message ? error.message : error).slice(0, 500) };
  }
}

/**
 * auth.checkin(getAuth, provider) → outcome / credit / streak / message / until / signIn。
 * outcome 含 action_required（需要用户到厂商页面手动处理，插件不代做；message 说明做什么、去哪里）。
 * 规则在 hooks.js 的 normalizeCheckinResult（与 magpie checkinOf 一致），见 docs/requirements/261229-h00k5x-magpie-hooks-compat.md。
 */
async function checkinOf(params, id) {
  const p = providerRecord(params.provider);
  const key = accountKeyFor(params.provider, params.account);
  if (!authCopy(key)) return { ok: false, error: "账号未登录" };
  if (!p.auth || typeof p.auth.checkin !== "function") return { ok: false, error: "这个 provider 的插件没有 auth.checkin hook" };
  const info = providerInfoOf(p);
  const ctl = new AbortController();
  aborters.set(id, ctl);
  await fresh(p.id, key);
  let r;
  try {
    r = await scope.run({ provider: p.id, key }, () => p.auth.checkin(async () => authCopy(key), JSON.parse(JSON.stringify(info))));
  } catch (error) {
    if (error && ["expired", "kept", "renewed"].includes(error.signIn)) send({ event: "signIn", provider: p.id, account: key, said: error.signIn });
    return { ok: true, outcome: "failed", credit: 0, streak: 0, message: String(error && error.message ? error.message : error).slice(0, 300), until: "", signIn: "" };
  }
  const out = normalizeCheckinResult(r);
  if (out.signIn) send({ event: "signIn", provider: p.id, account: key, said: out.signIn });
  return { ok: true, ...out };
}

// ---- 用量卡按钮（auth.action） ----
// magpie 约定（host.js cardActions / actionOf）：
//   auth.usage 返回 actions: [{ id ([a-z0-9_-]{1,40}), label, confirm?, labels?, confirms? }]
//   auth.action(getAuth, provider, { id, signal }) → { message?, messages?, url? }
// 只有最近一次 usage 读数里声明过的 id 才能执行；插件没有 auth.action 时按钮不出现。
// 执行后返回 message/messages（按语言）与 https 的 url（浏览器打开），由管理页展示/打开并重读用量。
// 见 docs/requirements/261229-h00k5x-magpie-hooks-compat.md。
const cardActionIDs = new Map(); // "provider\0account" -> string[]

async function actionOf(params, id) {
  const p = providerRecord(params.provider);
  if (!p.auth || typeof p.auth.action !== "function") return { ok: false, error: "这个 provider 的插件没有 auth.action hook" };
  const key = accountKeyFor(params.provider, params.account);
  if (!authCopy(key)) return { ok: false, error: "账号未登录" };
  const actionId = typeof params.id === "string" ? params.id : "";
  if (!/^[a-z0-9_-]{1,40}$/.test(actionId)) return { ok: false, error: "无效的按钮动作 id" };
  const cardKey = p.id + "\0" + key;
  // 宿主重启后（或该账号还没读过用量）先读一次用量，拿到这个账号的按钮清单
  if (!cardActionIDs.has(cardKey) && typeof p.auth.usage === "function") await usageOf({ provider: p.id, account: key }, id);
  const allowed = cardActionIDs.get(cardKey) || [];
  if (!allowed.includes(actionId)) return { ok: false, error: "这个账号的用量卡上没有这个按钮：" + actionId };
  const info = providerInfoOf(p);
  const ctl = new AbortController();
  aborters.set(id, ctl);
  await fresh(p.id, key);
  try {
    const r = await scope.run({ provider: p.id, key }, () => p.auth.action(async () => authCopy(key), JSON.parse(JSON.stringify(info)), { id: actionId, signal: ctl.signal }));
    const out = normalizeActionResult(r);
    return { ok: true, ...out };
  } catch (error) {
    return { ok: false, error: String(error && error.message ? error.message : error).slice(0, 500) };
  }
}

// ---- 账号在别处产生的调用记录（auth.calls） ----
// magpie 约定（host.js callsOf）：auth.calls(getAuth, provider, { since, own, signal }) → { calls: [...] }
// own 恒为 true：允许插件列出它自己为网关发出的调用并标记 own。只做归一化与转发，不落账本。
async function callsOf(params, id) {
  const p = providerRecord(params.provider);
  if (!p.auth || typeof p.auth.calls !== "function") return { ok: false, error: "这个 provider 的插件没有 auth.calls hook" };
  const key = accountKeyFor(params.provider, params.account);
  if (!authCopy(key)) return { ok: false, error: "账号未登录" };
  const info = providerInfoOf(p);
  const ctl = new AbortController();
  aborters.set(id, ctl);
  await fresh(p.id, key);
  try {
    const r = await scope.run({ provider: p.id, key }, () => p.auth.calls(async () => authCopy(key), JSON.parse(JSON.stringify(info)), { since: Number(params.since) || 0, own: true, signal: ctl.signal }));
    return { ok: true, ...normalizeCallsResult(r) };
  } catch (error) {
    return { ok: false, error: String(error && error.message ? error.message : error).slice(0, 500), calls: [] };
  }
}

// ---- 从文件导入账号（auth.import） ----
// magpie 约定（host.js importFiles）：auth.import(texts, { signal }) → 一个或多个登录结果
// （{ type: "success", ... } 与 callback / api authorize 的返回同形，或 { type: "failed", error, accountId? }）。
// 每个 success 按登录结果保存（同一账号覆盖，不重复新增），最多 100 个；写入仍由本子进程（唯一写入者）完成。
// auth.importFrom / auth.importFroms 说明该选什么文件（本地化文案）。
async function importOf(params, id) {
  const p = providerRecord(params.provider);
  if (!p.auth || typeof p.auth.import !== "function") return { ok: false, error: "这个 provider 的插件不支持从文件导入账号" };
  const files = (Array.isArray(params.texts) ? params.texts : []).filter((t) => typeof t === "string" && t.trim());
  if (!files.length) return { ok: false, error: "没有可导入的文件内容" };
  const ctl = new AbortController();
  aborters.set(id, ctl);
  let got;
  try {
    got = await scope.run({ provider: p.id, key: freshKey(p.id) }, () => p.auth.import(files, { signal: ctl.signal }));
  } catch (error) {
    return { ok: false, error: String(error && error.message ? error.message : error).slice(0, 500), results: [] };
  }
  const list = normalizeImportResults(got);
  const results = [];
  // 账号显示名同 magpie whoOf：accountId → metadata.email → email；都没有时留空。
  const whoOf = (x) => {
    for (const v of [x && x.accountId, x && x.metadata && x.metadata.email, x && x.email]) {
      if (typeof v === "string" && v.trim()) return v.trim().slice(0, 200);
    }
    return "";
  };
  for (const r of list) {
    const user = whoOf(r);
    if (!r || r.type !== "success") {
      const why = r && typeof r.error === "string" ? r.error.trim().slice(0, 300) : (r && r.error && r.error.message ? String(r.error.message).slice(0, 300) : "");
      results.push({ status: "failed", user, error: why || (p.id + " 没有接受这份内容") });
      continue;
    }
    let kept = r;
    if (!("refresh" in r) && !("key" in r)) {
      if (typeof r.access === "string" && r.access) kept = { ...r, refresh: "" };
      else { results.push({ status: "failed", user, error: p.id + " 没有返回可保存的凭据" }); continue; }
    }
    const had = new Set(accountsOf(p.id));
    const before = accountsOf(p.id).find((k) => sameAccount(p.id, readAuth()[k], kept));
    // 文件导入没有登录方式对象：method 传 null，plainAnswers 已做空值兜底（与 magpie importFiles 一致，只保留 metadata）。
    const saved = saveSignIn(p.id, freshKey(p.id), kept, {}, null, undefined);
    if (!saved) { results.push({ status: "failed", user, error: p.id + " 没有返回可保存的凭据" }); continue; }
    results.push({ status: before || had.has(saved) ? "updated" : "added", user, provider: p.id, account: saved });
  }
  return { ok: true, results };
}

function sdkHeaders(npm, key) {
  if (!key) return {};
  if (npm === "@ai-sdk/anthropic" || npm === "@ai-sdk/google-vertex/anthropic") return { "x-api-key": key };
  // 与 magpie host.js 的 sdkHeaders 一致：Google 的 AI SDK 用 x-goog-api-key，其余 Bearer。
  if (npm === "@ai-sdk/google") return { "x-goog-api-key": key };
  return { authorization: "Bearer " + key };
}

async function fetchOne(id, params) {
  let headStatus = null;
  try {
    const p = providerRecord(params.provider);
    const key = params.account && providerOf(params.account) === p.id ? params.account : accountsOf(p.id)[0] || p.id;
    const ctl = new AbortController();
    aborters.set(id, ctl);
    const signal = ctl.signal;
    const npm = params.npm || p.npm || "@ai-sdk/openai-compatible";
    const o = await getLoader(p.id, key);
    const protocol = params.protocol || "chat";
    let base = typeof o.baseURL === "string" && o.baseURL ? o.baseURL : params.modelUrl || p.api || "";
    // 对齐 magpie provider/plugins.go 的 pluginRequestBase：loader 给了 provider 级 baseURL、
    // 但模型自己的 api.url 明确以 /v1 结尾（Anthropic Messages）而 base 不是 /v1 时，补上 /v1，
    // 否则 base + "/messages" 会打到 /v2/messages 这类错误路径。
    if (o.baseURL && params.modelUrl && protocol === "anthropic" && /\/v1\/?$/.test(String(params.modelUrl)) && !/\/v1\/?$/.test(String(base).replace(/\/+$/, ""))) {
      base = String(base).replace(/\/+$/, "") + "/v1";
    }
    let url = params.url || (base ? String(base).replace(/\/+$/, "") + (SUFFIX[protocol] || "") : "");
    if (!url) throw new Error("插件没有给出上游地址（loader.baseURL / 模型 api.url 都为空）");
    const h = new Headers();
    for (const [k, v] of Object.entries(sdkHeaders(npm, o.apiKey))) h.set(k, v);
    for (const [k, v] of Object.entries(o.headers || {})) h.set(k, String(v));
    h.set("content-type", "application/json");
    if (protocol === "anthropic" && !h.has("anthropic-version")) h.set("anthropic-version", "2023-06-01");
    for (const [k, v] of Object.entries(params.headers || {})) h.set(k, v);
    if (params.effort) h.set("x-magpie-effort", String(params.effort));
    const session = params.session || "";
    let bodyText = params.body ? Buffer.from(params.body, "base64").toString("utf8") : undefined;
    // chat.headers: let the plugin add or override request headers
    const headerHooks = hooks.filter((x) => x.hooks && typeof x.hooks["chat.headers"] === "function");
    if (headerHooks.length) {
      const info = providerInfoOf(p);
      const model = { id: params.model, providerID: p.id, api: { id: params.model, npm, url } };
      for (const x of headerHooks) {
        const out = { headers: {} };
        try {
          await x.hooks["chat.headers"]({ sessionID: session, agent: "build", model, provider: { source: "custom", info, options: o }, message: { id: "", sessionID: session, role: "user", time: { created: Date.now() }, agent: "build", model: { providerID: p.id, modelID: params.model } } }, out);
        } catch (error) { log(x.spec + ": chat.headers: " + toErr(error)); }
        for (const [k, v] of Object.entries(out.headers || {})) h.set(k, String(v));
      }
    }
    // chat.params: a plugin may adjust sampling options; options go to the request body top level
    const paramHooks = hooks.filter((x) => x.hooks && typeof x.hooks["chat.params"] === "function");
    if (paramHooks.length && bodyText) {
      try {
        const bodyObj = JSON.parse(bodyText);
        const info = providerInfoOf(p);
        const model = { id: params.model, providerID: p.id, api: { id: params.model, npm, url } };
        const out = { temperature: bodyObj.temperature, topP: bodyObj.top_p, topK: bodyObj.top_k, options: {} };
        for (const x of paramHooks) {
          try { await x.hooks["chat.params"]({ sessionID: session, agent: "build", model, provider: { source: "custom", info, options: o }, message: { id: "", sessionID: session, role: "user", time: { created: Date.now() }, agent: "build", model: { providerID: p.id, modelID: params.model } } }, out); } catch (error) { log(x.spec + ": chat.params: " + toErr(error)); }
        }
        if (out.temperature !== undefined) bodyObj.temperature = out.temperature;
        if (out.topP !== undefined) bodyObj.top_p = out.topP;
        if (out.topK !== undefined) bodyObj.top_k = out.topK;
        if (out.options && typeof out.options === "object") Object.assign(bodyObj, out.options);
        bodyText = JSON.stringify(bodyObj);
      } catch (_) { /* 不是 JSON 的 body 原样发出 */ }
    }
    const f = typeof o.fetch === "function" ? o.fetch : fetch;
    const res = await scope.run({ provider: p.id, key }, () => f(url, { method: params.method || "POST", headers: h, body: bodyText, signal }));
    // 先记下 head 状态：之后 res.body 迭代抛错（如 undici terminated）时，父进程能知道这是 200 之后的中途失败。
    headStatus = res.status;
    const rh = {};
    res.headers.forEach((v, k) => { rh[k] = v; });
    send({ id, event: "head", status: res.status, headers: rh });
    if (res.body) {
      for await (const chunk of res.body) {
        if (signal.aborted) break;
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        send({ id, event: "chunk", data: bytes.toString("base64") });
      }
    }
    send({ id, result: null });
  } catch (error) {
    // 保留 message/code/causeCode/是否已发 head/HTTP status 回传父进程（见 docs/requirements/261229-8m2k4p-magpie-stream-retry.md）。
    const facts = fetchErrorFacts(error, headStatus);
    const wrapped = new Error(facts.message);
    Object.assign(wrapped, facts);
    try { if (error && error.stack) wrapped.stack = error.stack; } catch (_) { /* 保留原始栈失败不影响错误回传 */ }
    throw wrapped;
  }
}

async function handle(msg) {
  const id = msg.id;
  const params = msg.params || {};
  const method = msg.method;
  try {
    let result;
    switch (method) {
      case "load":
        authPath = params.authPath;
        directory = params.directory || directory;
        chosenOptions = params.optionValues && typeof params.optionValues === "object" ? params.optionValues : {};
        result = { results: await loadPlugins(params.plugins || []) };
        break;
      case "providers":
        result = [...providers.values()].map((p) => ({
          id: p.id, name: p.name, displayName: p.displayName || providerDisplayName(p.id, p.name), spec: p.spec, npm: p.npm, api: p.api, single: p.single, icon: p.icon, // displayName = 插件 name，无 name 回退 id
          website: p.website || "",
          decide: p.decide === true, searches: p.searches === true, deferredTools: p.deferredTools === true, passthrough: p.passthrough === true,
          methods: p.methods, configModels: p.configModels,
          usage: !!(p.auth && typeof p.auth.usage === "function"),
          checkin: !!(p.auth && typeof p.auth.checkin === "function"),
          actions: !!(p.auth && typeof p.auth.action === "function"),
          calls: !!(p.auth && typeof p.auth.calls === "function"),
          // auth.import / importFrom / importFroms：插件支持从文件导入账号时的入口与选文件提示（按语言）。
          ...(p.auth && typeof p.auth.import === "function" ? {
            importable: true,
            importFrom: shown(p.auth.importFrom, 300),
            importFroms: (() => {
              const m = p.auth.importFroms;
              if (!m || typeof m !== "object" || Array.isArray(m)) return undefined;
              const out = {};
              for (const [k, v] of Object.entries(m)) { const lang = String(k).trim(); const said = shown(v, 300); if (lang && lang.length <= 16 && said && Object.keys(out).length < 16) out[lang] = said; }
              return Object.keys(out).length ? out : undefined;
            })(),
          } : {}),
          // 后台主动续期：有 auth.refresh 且 keepAlive !== false（magpie keepsAlive）
          renews: keepsAlive(p.auth),
          renewLead: keepsAlive(p.auth) ? refreshLeadOf(p.auth) : 0,
          options: optionDefsOf(p.auth),
        }));
        break;
      case "nextPrompt": result = await nextPrompt(params); break;
      case "authorize": result = await authorize({ ...params, id }); break;
      case "callback": result = await callback({ ...params, id }); break;
      case "apiKey": result = await apiKey({ ...params, id }); break;
      case "models": result = await models(params); break;
      case "accountsPreview": {
        if (isOwnAuthPath(IMPORT_SOURCE)) throw new Error("Magpie 账号文件与 dsh-cuckoo 使用的是同一个文件，无法只导入而不修改 Magpie。");
        result = importMagpieAccounts({ sourcePath: IMPORT_SOURCE, targetPath: authPath, providers: params.providers, dryRun: true });
        break;
      }
      // 见 docs/requirements/261229-af8500-magpie-account-import.md：
      // 导入必须由加载器子进程这个唯一写入者落盘，否则它手里的旧 auth 快照会在令牌刷新时覆盖新账号。
      // importMagpieAccounts 全程同步，中间没有 await，不会与 auth.set 的半次写入交错。
      case "importAccounts": {
        if (isOwnAuthPath(IMPORT_SOURCE)) throw new Error("Magpie 账号文件与 dsh-cuckoo 使用的是同一个文件，无法只导入而不修改 Magpie。");
        // 只写 dsh-cuckoo 的 authPath；源路径只读，不删除、不移出、不改写。
        result = importMagpieAccounts({ sourcePath: IMPORT_SOURCE, targetPath: authPath, providers: params.providers });
        break;
      }
      // 见 docs/requirements/261229-acc3xp-magpie-account-export.md：
      // 从导出文件导入账号同样必须由加载器子进程这个唯一写入者落盘，否则它手里的旧 auth 快照会在令牌刷新时覆盖新账号。
      // importExportedFile 全程同步，中间没有 await，不会与 auth.set 的半次写入交错；返回结果只含计数与元数据，不含凭据。
      case "importAccountsFile": {
        result = importExportedFile({
          text: typeof params.text === "string" ? params.text : "",
          keys: Array.isArray(params.keys) ? params.keys : undefined,
          targetPath: authPath,
          providers: Array.isArray(params.providers) ? params.providers : undefined,
          loadedProviders: Array.isArray(params.loadedProviders) ? params.loadedProviders : [...providers.keys()],
          dryRun: params.dryRun === true,
        });
        break;
      }
      case "usage": result = await usageOf(params, id); break;
      case "checkin": result = await checkinOf(params, id); break;
      case "action": result = await actionOf(params, id); break;
      case "calls": result = await callsOf(params, id); break;
      case "import": result = await importOf(params, id); break;
      case "keepSignedIn": result = await keepSignedIn(params); break;
      case "abort": { const c = aborters.get(params.target || params.for); if (c) c.abort(); result = null; break; }
      case "cancel": { sessions.delete(params.session); result = null; break; }
      default: throw new Error("unknown method " + method);
    }
    send({ id, result: result === undefined ? null : result });
  } catch (error) {
    send({ id, error: errorPayload(error) });
  } finally {
    aborters.delete(id);
  }
}

function handleFetch(id, params) {
  fetchOne(id, params).catch((error) => {
    try { send({ id, error: errorPayload(error) }); } catch (_) { /* closed */ }
  }).finally(() => { aborters.delete(id); });
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let cut;
  while ((cut = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, cut);
    buffer = buffer.slice(cut + 1);
    if (!line.trim()) continue;
    let msg;
    try { msg = JSON.parse(line); } catch (_) { continue; }
    if (msg.method === "fetch") handleFetch(msg.id, msg.params || {});
    else void handle(msg);
  }
});
process.stdin.on("end", () => { process.exit(0); });

// 子进程不因插件留下的未处理 rejection 退出：记日志继续跑。
process.on("unhandledRejection", (reason) => { log("unhandledRejection: " + toErr(reason)); });
process.on("uncaughtException", (error) => { log("uncaughtException: " + toErr(error)); });

send({ event: "ready" });
