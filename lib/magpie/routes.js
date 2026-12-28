/** HTTP routes for the Magpie 插件 management view. */
import { getMagpieService } from "./service.js";

function queryOf(req) {
  try { return new URL(req.url || "/", "http://localhost").searchParams; } catch (_) { return new URLSearchParams(); }
}

export function mountMagpieRoutes(route, readJson, sendJson) {
  const service = () => getMagpieService();
  const wrap = (fn) => async (req, res) => {
    try {
      const svc = service();
      if (!svc) { sendJson(res, 503, { ok: false, error: "Magpie 插件服务未启动" }); return; }
      await fn(req, res, svc);
    } catch (error) {
      sendJson(res, 200, { ok: false, error: String(error && error.message ? error.message : error) });
    }
  };
  const postOnly = (fn) => wrap(async (req, res, svc) => {
    if (req.method !== "POST") { sendJson(res, 405, { ok: false, error: "POST only" }); return; }
    await fn(await readJson(req), res, svc);
  });

  route("/cuckoo/magpie/status", wrap(async (_req, res, svc) => {
    sendJson(res, 200, Object.assign({ ok: true }, svc.status()));
  }));

  route("/cuckoo/magpie/market", wrap(async (req, res, svc) => {
    const q = queryOf(req);
    const out = await svc.market(q.get("force") === "1");
    sendJson(res, 200, Object.assign({ ok: true }, out));
  }));

  route("/cuckoo/magpie/market-source", postOnly(async (body, res, svc) => {
    sendJson(res, 200, await svc.setMarketSource(String(body.source || "official")));
  }));

  route("/cuckoo/magpie/detail", wrap(async (req, res, svc) => {
    const q = queryOf(req);
    sendJson(res, 200, await svc.detail(String(q.get("name") || "")));
  }));

  route("/cuckoo/magpie/install", postOnly(async (body, res, svc) => {
    sendJson(res, 200, await svc.install(String(body.spec || "")));
  }));

  route("/cuckoo/magpie/remove", postOnly(async (body, res, svc) => {
    sendJson(res, 200, await svc.uninstall(String(body.name || "")));
  }));

  route("/cuckoo/magpie/toggle", postOnly(async (body, res, svc) => {
    sendJson(res, 200, await svc.setEnabled(String(body.name || ""), body.enabled !== false));
  }));

  route("/cuckoo/magpie/refresh", postOnly(async (_body, res, svc) => {
    await svc.refresh();
    sendJson(res, 200, Object.assign({ ok: true }, svc.status()));
  }));

  // 已安装 magpie 插件更新：查询更新 / 更新单个 / 全部更新
  route("/cuckoo/magpie/plugin-updates", wrap(async (req, res, svc) => {
    const q = queryOf(req);
    if (q.get("force") === "1") sendJson(res, 200, await svc.checkPluginUpdates(true));
    else sendJson(res, 200, svc.pluginUpdatesState());
  }));

  route("/cuckoo/magpie/plugin-updates/check", postOnly(async (_body, res, svc) => {
    sendJson(res, 200, await svc.checkPluginUpdates(true));
  }));

  route("/cuckoo/magpie/plugin-updates/update", postOnly(async (body, res, svc) => {
    sendJson(res, 200, await svc.updatePlugin(String(body.name || "")));
  }));

  route("/cuckoo/magpie/plugin-updates/update-all", postOnly(async (_body, res, svc) => {
    sendJson(res, 200, await svc.updateAllPlugins());
  }));

  route("/cuckoo/magpie/usage", postOnly(async (body, res, svc) => {
    sendJson(res, 200, await svc.usage(String(body.provider || "")));
  }));

  route("/cuckoo/magpie/checkin", postOnly(async (body, res, svc) => {
    sendJson(res, 200, await svc.checkin(String(body.provider || ""), String(body.account || "")));
  }));

  route("/cuckoo/magpie/checkin-auto", postOnly(async (body, res, svc) => {
    sendJson(res, 200, svc.checkinAuto(String(body.provider || ""), body.on === true));
  }));

  route("/cuckoo/magpie/models", postOnly(async (body, res, svc) => {
    sendJson(res, 200, await svc.setModelSelection(String(body.provider || ""), Array.isArray(body.ids) ? body.ids : []));
  }));

  route("/cuckoo/magpie/test", postOnly(async (body, res, svc) => {
    sendJson(res, 200, await svc.testModels(String(body.provider || ""), Array.isArray(body.ids) ? body.ids : []));
  }));

  route("/cuckoo/magpie/routing", postOnly(async (body, res, svc) => {
    sendJson(res, 200, await svc.setRouting(String(body.provider || ""), String(body.routing || "drain")));
  }));

  route("/cuckoo/magpie/model-setting", postOnly(async (body, res, svc) => {
    sendJson(res, 200, await svc.setModelSetting(String(body.provider || ""), String(body.id || ""), body.settings === null ? null : (body.settings || {})));
  }));

  route("/cuckoo/magpie/option", postOnly(async (body, res, svc) => {
    sendJson(res, 200, await svc.setOption(String(body.provider || ""), String(body.key || ""), body.value === true));
  }));

  route("/cuckoo/magpie/login/next", postOnly(async (body, res, svc) => {
    const prompt = await svc.loginNext(String(body.provider || ""), Number(body.method) || 0, body.inputs || {});
    sendJson(res, 200, { ok: true, prompt: prompt || null });
  }));

  route("/cuckoo/magpie/login/authorize", postOnly(async (body, res, svc) => {
    const out = await svc.loginAuthorize(String(body.provider || ""), Number(body.method) || 0, body.inputs || {});
    sendJson(res, 200, out || { ok: false, error: "登录没有返回结果" });
  }));

  route("/cuckoo/magpie/login/apikey", postOnly(async (body, res, svc) => {
    const out = await svc.loginApiKey(String(body.provider || ""), Number(body.method) || 0, body.inputs || {}, typeof body.key === "string" ? body.key : "", typeof body.account === "string" ? body.account : "");
    sendJson(res, 200, out || { ok: false, error: "登录没有返回结果" });
  }));

  route("/cuckoo/magpie/login/callback", postOnly(async (body, res, svc) => {
    sendJson(res, 200, { ok: true, ...svc.loginCallback(String(body.session || ""), typeof body.code === "string" ? body.code : "") });
  }));

  route("/cuckoo/magpie/login/result", wrap(async (req, res, svc) => {
    const q = queryOf(req);
    sendJson(res, 200, Object.assign({ ok: true }, svc.loginResult(String(q.get("session") || ""))));
  }));

  route("/cuckoo/magpie/login/cancel", postOnly(async (body, res, svc) => {
    sendJson(res, 200, await svc.loginCancel(String(body.session || "")));
  }));

  route("/cuckoo/magpie/account/remove", postOnly(async (body, res, svc) => {
    sendJson(res, 200, await svc.removeAccount(String(body.provider || ""), String(body.account || "")));
  }));

  // 左侧账号卡片：当前会话用的 magpie 账号 + 额度 + 状态（会话没有走过 magpie 路由时 found:false）
  route("/cuckoo/magpie/session-account", wrap(async (req, res, svc) => {
    const q = queryOf(req);
    sendJson(res, 200, await svc.sessionAccount(String(q.get("session") || "")));
  }));
}
