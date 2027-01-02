import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { dataDir, log } from "./store.js";
import { readSettings, writeSettings, proxyUrl, readGateways, upsertGateway, removeGateway, readOverrides, writeOverride, readSectionPolicy, writeSectionPolicy, readScenario, writeScenario, readContextWindows, writeContextWindow } from "./settings.js";
import { scenarioInstruction } from "./capy/format.js";
import { httpText } from "./net.js";
import { listAccounts, deleteAccount, reconnectAccounts } from "./capy/accounts.js";
import { startBrowserLogin, getBrowserLoginStatus } from "./capy/login.js";
import { fetchModels } from "./cuko/client.js";
import { registerAccountRoute, registerGatewayRoute } from "./provider.js";
import { listJams } from "./jams.js";
import { startSensenovaLogin, probeSensenova } from "./sensenova/login.js";
import { mountMagpieRoutes } from "./magpie/routes.js";
import { mountFingerprintRoutes, disposeFingerprintRuns } from "./fingerprint/routes.js";
import { applyUpdate, autoUpdateTick, checkForUpdate, discardPending, localVersion, readMode, readPending, readUpdateState, updateSource, writeMode } from "./update.js";
import { FREE_MODELS, PROVIDER_ID, PROVIDER_NAME, contextWindowFor, listModelInfos, providerIdFor } from "./models.js";

export { FREE_MODELS };

const SUPPORTED_COUNTRIES = ["US", "CA", "GB", "AU", "NZ", "IE"];
const COUNTRY_NAMES = { US: "美国", CA: "加拿大", GB: "英国", AU: "澳大利亚", NZ: "新西兰", IE: "爱尔兰" };

/** What each prompt section is for, so the page can explain it next to the text. */
const SECTION_DOC = {
  "harness:identity": "固定开场身份句：声明自己是由 DeepSeek Harness 驱动的 agent。",
  "deployment:persona-prefix": "部署级人设前缀，来自 DSH 配置里的 personaPrefix。",
  "deployment:persona-suffix": "部署级人设后缀，来自 DSH 配置里的 personaSuffix；人设一般写在最后。",
  "app:web-surface": "Web 界面的运行时说明：入口地址、构建与刷新方式。",
  "team:policy": "智能体团队协作策略；没启用团队时为 0 字符。",
  "ui:deliverable-file-references": "交付文件（deliverable）在对话里的引用呈现规则。",
  "mcp-resource-servers": "已连接 MCP 资源服务器的总览；由各 server 的上报拼成。",
  "mcp:everything": "MCP server 自带的 instructions，属于外部内容，最占上下文。",
  "harness:source": "DSH 自身源码与安装路径说明，供开发调试用。",
  "tools:sdk": "按当前会话工具集渲染的 TypeScript SDK 声明与调用说明（run_code 的用法就在这段）。",
  "tools:ptc-only": "PTC 模式的硬规则：只能直接调用 run_code，其它工具都要在程序里用 SDK 调。",
  "working-directory:current": "当前工作目录快照，随会话切换目录而变化。",
  "sandbox:policy": "文件/命令的沙箱策略快照。",
  "approval:policy": "审批策略快照（读、写、执行分别要不要确认）。",
};

/** DSH SECTION_ORDERS positions, keyed by the section names that use them. */
const SECTION_ORDER_HINT = {
  "harness:identity": -1000,
  "deployment:persona-prefix": 0,
  "deployment:persona-suffix": 10200,
  "plan:policy": 500,
  "team:policy": 600,
  "tools:ptc-only": 800,
  "file:references": 900,
  "mcp-resource-servers": 3100,
  "mcp:everything": 3100,
  "tools:sdk": 5000,
  "ui:deliverable-file-references": 9000,
  "harness:source": 10000,
  "app:web-surface": 10100,
  "working-directory:current": 100,
  "sandbox:policy": 110,
  "approval:policy": 115,
  "subagent:delegation": 120,
};

function orderOf(name, fallback) {
  if (typeof fallback === "number" && Number.isFinite(fallback)) return fallback;
  const hint = SECTION_ORDER_HINT[name];
  return typeof hint === "number" ? hint : 1e9;
}

function describeSection(name) {
  return SECTION_DOC[name] || "";
}

function publicAccount(a) {
  return {
    userId: a.userId,
    alias: a.alias || "",
    email: a.email || null,
    firstName: a.firstName || null,
    orgId: a.orgId || null,
    savedAt: a.savedAt || null,
    device: a.device && a.device.deviceId
      ? { deviceId: a.device.deviceId, name: a.device.name || null, enrolledAt: a.device.enrolledAt || null }
      : null,
    tunnel: a.tunnel || "offline",
    tunnelDetail: a.tunnelDetail || "",
  };
}

/** The provider route each capy account registered, for the management page. */
function accountProviders(dir) {
  return listAccounts(dir)
    .filter((a) => a.alias)
    .map((a) => ({ id: providerIdFor(a.alias), alias: a.alias, name: PROVIDER_NAME + " · " + a.alias }));
}

/** Register the per-account routes added since start-up, then refresh the catalog. */
function syncAccountRoutes(ctx) {
  const dir = dataDir();
  const ids = [PROVIDER_ID];
  for (const account of listAccounts(dir)) {
    if (!account.alias) continue;
    try {
      registerAccountRoute(ctx, account.alias);
    } catch (error) {
      log("llm", "账号路由注册失败 " + account.alias + "：" + String(error && error.message ? error.message : error));
    }
    const id = providerIdFor(account.alias);
    if (id !== null) ids.push(id);
  }
  for (const id of ids) notifyModels(ctx, id);
  return ids;
}

function modelRows(dir) {
  return listModelInfos(dir, PROVIDER_ID).map((info) => {
    const alias = info.id.split("/")[1];
    const model = info.id.split("/").slice(2).join("/");
    const contextWindow = contextWindowFor(model);
    return {
      provider: providerIdFor(alias),
      id: info.id,
      name: info.name,
      alias,
      model,
      contextWindow: contextWindow === undefined ? null : contextWindow,
    };
  });
}

/** Windows 系统代理：可能是 127.0.0.1:7897，也可能是 http=h:p;https=h:p。 */
const WINDOWS_PROXY_KEY = ["HKCU", "Software", "Microsoft", "Windows", "CurrentVersion", "Internet Settings"].join(String.fromCharCode(92));

function readSystemProxy() {
  if (process.platform !== "win32") return "";
  let file = "";
  try {
    file = path.join(os.tmpdir(), "cuckoo-proxy-" + process.pid + "-" + Date.now() + ".txt");
    const fd = fs.openSync(file, "w");
    try {
      execFileSync("reg", ["query", WINDOWS_PROXY_KEY, "/v", "ProxyServer"], { stdio: ["ignore", fd, "ignore"], windowsHide: true, timeout: 5000 });
    } finally {
      fs.closeSync(fd);
    }
    const text = fs.readFileSync(file, "utf8");
    const line = text.split(String.fromCharCode(10)).find((item) => item.indexOf("REG_SZ") >= 0);
    if (!line) return "";
    const raw = line.slice(line.indexOf("REG_SZ") + 6).trim();
    if (raw.length === 0) return "";
    const segments = raw.split(";").map((item) => item.trim()).filter(Boolean);
    const secure = segments.find((item) => item.indexOf("https=") === 0);
    const plain = segments.find((item) => item.indexOf("http=") === 0);
    const chosen = secure || plain || segments[0];
    if (!chosen) return "";
    const part = chosen.slice(chosen.indexOf("=") + 1).trim();
    if (part.length === 0) return "";
    return part.indexOf("://") >= 0 ? part : "http://" + part;
  } catch (_) {
    return "";
  } finally {
    if (file.length > 0) { try { fs.unlinkSync(file); } catch (_) { /* 尽力清理 */ } }
  }
}

async function checkEgress() {
  const proxy = proxyUrl();
  try {
    const res = await httpText("GET", "https://ipinfo.io/json", { Accept: "application/json" }, undefined, { timeoutMs: 10000, proxy });
    let info = null;
    try { info = JSON.parse(res.text); } catch { info = null; }
    if (res.status !== 200 || !info) return { ok: false, error: "出口检测失败：HTTP " + res.status, proxy };
    const country = String(info.country || "").toUpperCase();
    return {
      ok: true,
      ip: info.ip || "",
      country,
      countryName: COUNTRY_NAMES[country] || country,
      supported: SUPPORTED_COUNTRIES.includes(country),
      proxy,
    };
  } catch (e) {
    return { ok: false, error: String(e && e.message ? e.message : e), proxy };
  }
}

/** Tell DSH the provider catalog changed; the client refreshes on this event. */
function notifyModels(ctx, providerId) {
  const targets = [];
  try { if (ctx && ctx.root && typeof ctx.root.emit === "function") targets.push(ctx.root); } catch (_) { /* no root */ }
  if (ctx && typeof ctx.emit === "function") targets.push(ctx);
  for (const target of targets) {
    try { target.emit("llm/models-updated", providerId); } catch (_) { /* bus missing */ }
  }
}

export function mountRoutes(ctx) {
  const webServer = ctx.get && ctx.get("webServer");
  if (!webServer) return undefined;
  const disposers = [];
  const route = (path, handler) => disposers.push(webServer.register({ kind: "exact", path, handler }));

  const sendJson = (res, status, body) => {
    const text = JSON.stringify(body);
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Length": Buffer.byteLength(text),
    });
    res.end(text);
  };

  const readJson = async (req) => {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > 256 * 1024) throw new Error("body too large");
      chunks.push(c);
    }
    if (chunks.length === 0) return {};
    try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return {}; }
  };

  route("/cuckoo/status", (_req, res) => {
    const dir = dataDir();
    sendJson(res, 200, {
      ok: true,
      version: "0.1.0",
      plugin: "dsh-cuckoo",
      dataDir: dir,
      accounts: listAccounts(dir).map(publicAccount),
      flow: getBrowserLoginStatus().flow,
      models: modelRows(dir),
      gateways: readGateways().map((g) => ({
        id: g.id, name: g.name || g.id, baseUrl: g.baseUrl, enabled: g.enabled !== false, models: g.models || [],
      })),
      proxy: readSettings().proxy || "",
      update: Object.assign({ autoMode: readMode(), pending: readPending(), source: updateSource() }, readUpdateState()),
    });
  });

  route("/cuckoo/accounts", (_req, res) => {
    const dir = dataDir();
    sendJson(res, 200, { ok: true, accounts: listAccounts(dir).map(publicAccount) });
  });

  route("/cuckoo/login", async (req, res) => {
    if (req.method === "POST") {
      const started = startBrowserLogin(dataDir());
      setTimeout(() => {
        // 同步账号路由可能在注册表里抛错；裸 setTimeout 里的异常会直接打崩 DSH host（见 docs/requirements/261229-magpie-stability-usage-image.md）。
        try { syncAccountRoutes(ctx); } catch (error) { log("llm", "同步账号路由失败：" + String(error && error.message ? error.message : error)); }
      }, 4000).unref?.();
      sendJson(res, started.ok ? 200 : 500, started);
      return;
    }
    sendJson(res, 200, getBrowserLoginStatus());
  });

  route("/cuckoo/accounts/delete", async (req, res) => {
    if (req.method !== "POST") { sendJson(res, 405, { ok: false, error: "POST only" }); return; }
    const body = await readJson(req);
    if (!body.userId) { sendJson(res, 400, { ok: false, error: "缺少 userId" }); return; }
    deleteAccount(dataDir(), String(body.userId));
    log("accounts", "已删除账号 " + String(body.userId).slice(0, 12));
    sendJson(res, 200, { ok: true });
  });

  route("/cuckoo/accounts/reconnect", async (req, res) => {
    if (req.method !== "POST") { sendJson(res, 405, { ok: false, error: "POST only" }); return; }
    const dir = dataDir();
    await reconnectAccounts(dir, true);
    syncAccountRoutes(ctx);
    sendJson(res, 200, { ok: true, accounts: listAccounts(dir).map(publicAccount) });
  });

  route("/cuckoo/models", (_req, res) => {
    const dir = dataDir();
    sendJson(res, 200, {
      ok: true,
      provider: PROVIDER_ID,
      displayName: PROVIDER_NAME,
      providers: accountProviders(dir),
      models: modelRows(dir),
    });
  });

  route("/cuckoo/context-windows", async (req, res) => {
    if (req.method === "POST") {
      const body = await readJson(req);
      const modelId = String(body.modelId || "").trim();
      if (modelId.length === 0) { sendJson(res, 400, { ok: false, error: "缺少 modelId" }); return; }
      writeContextWindow(modelId, Number(body.contextWindow));
      syncAccountRoutes(ctx);
      sendJson(res, 200, { ok: true, contextWindows: readContextWindows(), models: modelRows(dataDir()) });
      return;
    }
    sendJson(res, 200, { ok: true, contextWindows: readContextWindows() });
  });

  route("/cuckoo/sensenova/login", async (req, res) => {
    if (req.method !== "POST") { sendJson(res, 405, { ok: false, error: "POST only" }); return; }
    sendJson(res, 200, startSensenovaLogin(dataDir()));
  });

  route("/cuckoo/sensenova/probe", async (_req, res) => {
    sendJson(res, 200, await probeSensenova());
  });
  route("/cuckoo/update", (_req, res) => {
    sendJson(res, 200, Object.assign(
      { ok: true, current: localVersion(), autoMode: readMode(), pending: readPending(), source: updateSource() },
      readUpdateState(),
    ));
  });

  route("/cuckoo/update/mode", async (req, res) => {
    if (req.method !== "POST") { sendJson(res, 405, { ok: false, error: "POST only" }); return; }
    const body = await readJson(req);
    sendJson(res, 200, { ok: true, autoMode: writeMode(String(body.mode || "")) });
  });

  route("/cuckoo/update/discard", async (req, res) => {
    if (req.method !== "POST") { sendJson(res, 405, { ok: false, error: "POST only" }); return; }
    sendJson(res, 200, { ok: true, discarded: discardPending(), pending: readPending() });
  });

  route("/cuckoo/update/tick", async (req, res) => {
    if (req.method !== "POST") { sendJson(res, 405, { ok: false, error: "POST only" }); return; }
    try {
      sendJson(res, 200, Object.assign({ ok: true }, await autoUpdateTick()));
    } catch (error) {
      sendJson(res, 200, { ok: false, error: String(error && error.message ? error.message : error) });
    }
  });

  route("/cuckoo/update/check", async (req, res) => {
    if (req.method !== "POST") { sendJson(res, 405, { ok: false, error: "POST only" }); return; }
    try {
      sendJson(res, 200, Object.assign({ ok: true }, await checkForUpdate()));
    } catch (error) {
      sendJson(res, 200, { ok: false, error: String(error && error.message ? error.message : error) });
    }
  });

  route("/cuckoo/update/apply", async (req, res) => {
    if (req.method !== "POST") { sendJson(res, 405, { ok: false, error: "POST only" }); return; }
    try {
      sendJson(res, 200, await applyUpdate());
    } catch (error) {
      sendJson(res, 200, { ok: false, error: String(error && error.message ? error.message : error) });
    }
  });

  route("/cuckoo/llm", async (_req, res) => {
    const llm = ctx.get && ctx.get("llm");
    if (!llm) { sendJson(res, 200, { ok: false, error: "llm 服务不可用" }); return; }
    const out = { ok: true, providerIds: [], modelsById: {} };
    try {
      const providers = typeof llm.listProviders === "function" ? await llm.listProviders() : [];
      out.providerIds = (Array.isArray(providers) ? providers : []).map((p) => p && p.id);
    } catch (e) {
      out.listProviders = "ERR " + String(e && e.message ? e.message : e);
    }
    for (const id of out.providerIds) {
      try {
        const models = await llm.listModels(id);
        out.modelsById[id] = (Array.isArray(models) ? models : []).map((m) => m.id).slice(0, 8);
      } catch (e) {
        out.modelsById[id] = "ERR " + String(e && e.message ? e.message : e);
      }
    }
    sendJson(res, 200, out);
  });

  route("/cuckoo/scenario", async (req, res) => {
    if (req.method === "POST") {
      const body = await readJson(req);
      writeScenario(typeof body.text === "string" ? body.text : "");
      sendJson(res, 200, { ok: true });
      return;
    }
    const custom = readScenario();
    sendJson(res, 200, { ok: true, text: custom.length > 0 ? custom : scenarioInstruction(), custom: custom.length > 0 });
  });

  route("/cuckoo/section-policy", async (req, res) => {
    if (req.method === "POST") {
      const body = await readJson(req);
      const policy = body && body.policy && typeof body.policy === "object" ? body.policy : {};
      writeSectionPolicy(policy);
      sendJson(res, 200, { ok: true, policy });
      return;
    }
    sendJson(res, 200, { ok: true, policy: readSectionPolicy() });
  });

  route("/cuckoo/prompt-sections", async (req, res) => {
    const sp = ctx.get && ctx.get("systemPrompt");
    if (!sp || typeof sp.assemble !== "function") {
      sendJson(res, 200, { ok: false, error: "systemPrompt 服务不可用" });
      return;
    }
    if (req.method === "POST") {
      const body = await readJson(req);
      const name = String(body.name || "");
      if (name.length === 0) { sendJson(res, 400, { ok: false, error: "缺少 name" }); return; }
      try {
        const live = await sp.assemble({});
        const target = (live.sections || []).find((s) => s.name === name);
        if (!target) { sendJson(res, 404, { ok: false, error: "段不存在：" + name }); return; }
        writeOverride(name, String(target.text || ""), String(body.text || ""));
        sendJson(res, 200, { ok: true });
      } catch (e) {
        sendJson(res, 200, { ok: false, error: String(e && e.message ? e.message : e) });
      }
      return;
    }
    try {
      const assembly = await sp.assemble({});
      const overrides = readOverrides();
      const dynamic = (name) => /(^|:)sdk$|^mcp|:mcp|runtime|working-directory/i.test(String(name));
      const sections = (assembly.sections || []).map((s) => {
        const original = String(s.text || "");
        const override = overrides[s.name];
        return {
          name: s.name,
          order: orderOf(s.name, s.order),
          chars: original.length,
          dynamic: dynamic(s.name),
          description: describeSection(s.name),
          text: override ? override.text : original,
          edited: override !== undefined,
        };
      }).sort((a, b) => (a.order - b.order) || String(a.name).localeCompare(String(b.name)));
      const contexts = (assembly.contexts || []).map((c) => ({
        name: c.name, order: orderOf(c.name, c.order), chars: String(c.text || "").length, dynamic: true, kind: "context",
        description: describeSection(c.name),
      })).sort((a, b) => (a.order - b.order) || String(a.name).localeCompare(String(b.name)));
      const tools = (assembly.tools || []).map((t) => ({ name: t.name, chars: String(t.description || "").length, text: String(t.description || "") }));
      sendJson(res, 200, { ok: true, sections, contexts, tools });
    } catch (e) {
      sendJson(res, 200, { ok: false, error: String(e && e.message ? e.message : e) });
    }
  });

  route("/cuckoo/gateways", async (req, res) => {
    if (req.method === "POST") {
      const body = await readJson(req);
      const baseUrl = String(body.baseUrl || "").trim();
      if (baseUrl.length === 0) { sendJson(res, 400, { ok: false, error: "缺少 baseUrl" }); return; }
      const id = String(body.id || "").trim() || ("gw" + Date.now().toString(36));
      const entry = {
        id,
        name: String(body.name || "").trim() || id,
        baseUrl,
        token: typeof body.token === "string" ? body.token : "",
        enabled: body.enabled === false ? false : true,
        models: Array.isArray(body.models) ? body.models : [],
      };
      upsertGateway(entry);
      try { registerGatewayRoute(ctx, entry); } catch (e) {
        log("gateway", "路由注册失败：" + String(e && e.message ? e.message : e));
      }
      notifyModels(ctx, "cuko-" + id);
      sendJson(res, 200, { ok: true, gateway: Object.assign({}, entry, { token: entry.token.length > 0 }) });
      return;
    }
    sendJson(res, 200, {
      ok: true,
      gateways: readGateways().map((g) => Object.assign({}, g, { token: g.token ? "***" : "" })),
    });
  });

  route("/cuckoo/gateways/remove", async (req, res) => {
    if (req.method !== "POST") { sendJson(res, 405, { ok: false, error: "POST only" }); return; }
    const body = await readJson(req);
    if (!body.id) { sendJson(res, 400, { ok: false, error: "缺少 id" }); return; }
    removeGateway(String(body.id));
    sendJson(res, 200, { ok: true });
  });

  route("/cuckoo/gateways/models", async (req, res) => {
    if (req.method !== "POST") { sendJson(res, 405, { ok: false, error: "POST only" }); return; }
    const body = await readJson(req);
    const id = String(body.id || "");
    const list = readGateways();
    const gateway = list.find((g) => g.id === id);
    if (!gateway) { sendJson(res, 404, { ok: false, error: "网关不存在" }); return; }
    try {
      const models = await fetchModels(gateway.baseUrl, gateway.token, 20000);
      upsertGateway(Object.assign({}, gateway, { models }));
      sendJson(res, 200, { ok: true, models });
    } catch (e) {
      sendJson(res, 200, { ok: false, error: String(e && e.message ? e.message : e) });
    }
  });

  route("/cuckoo/sessions", (_req, res) => {
    sendJson(res, 200, { ok: true, count: listJams().length, sessions: listJams() });
  });

  route("/cuckoo/debug/providers", async (_req, res) => {
    try {
      const llm = ctx.get("llm");
      const rows = [];
      for (const provider of llm.listProviders()) {
        let models = [];
        let error = "";
        try { models = await llm.listModels(provider.id); } catch (e) { error = String(e && e.message ? e.message : e); }
        rows.push({ id: provider.id, name: provider.name, models: models.map((m) => m.id), error });
      }
      sendJson(res, 200, { ok: true, providers: rows });
    } catch (e) {
      sendJson(res, 200, { ok: false, error: String(e && e.message ? e.message : e) });
    }
  });

  route("/cuckoo/egress", async (_req, res) => {
    sendJson(res, 200, await checkEgress());
  });

  route("/cuckoo/proxy/system", (_req, res) => {
    sendJson(res, 200, { ok: true, system: readSystemProxy() });
  });

  route("/cuckoo/proxy", async (req, res) => {
    if (req.method === "POST") {
      const body = await readJson(req);
      const proxy = typeof body.proxy === "string" ? body.proxy.trim() : "";
      writeSettings({ proxy });
      sendJson(res, 200, { ok: true, proxy });
      return;
    }
    sendJson(res, 200, { ok: true, proxy: readSettings().proxy || "" });
  });

  // Magpie 插件（反代 provider）管理路由，见 docs/requirements/261216-rpzf61-magpie-provider-plugins.md
  mountMagpieRoutes(route, readJson, sendJson);

  // 模型指纹测试：目录 / 批次执行 / 取消 / 重试，见 docs/requirements/270102-mf7x2a-model-fingerprint-test.md。
  mountFingerprintRoutes(route, readJson, sendJson, ctx);

  return () => {
    // 插件 dispose / 热重载：先中止指纹测试的在途请求并清掉内存批次/定时器，再卸载路由。
    try { disposeFingerprintRuns(); } catch (_) { /* ignore */ }
    for (const d of disposers) { try { if (d) d(); } catch (_) { /* ignore */ } }
  };
}
