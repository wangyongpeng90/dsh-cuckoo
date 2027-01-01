/** HTTP routes for the Magpie 插件 management view. */
import { getMagpieService } from "./service.js";
import { getUiNav } from "./ui-nav.js";
import { armAiSession, disarmAiSession, armedAiSessions } from "./assistant.js";

function queryOf(req) {
  try { return new URL(req.url || "/", "http://localhost").searchParams; } catch (_) { return new URLSearchParams(); }
}

export function mountMagpieRoutes(route, readJson, sendJson, resolveService = getMagpieService) {
  const service = () => resolveService();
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

  // 已安装插件工具栏：从独立 Magpie 客户端导入已安装插件对应的账号；preview 只统计，不写盘。
  route("/cuckoo/magpie/accounts/import", postOnly(async (body, res, svc) => {
    try {
      sendJson(res, 200, await svc.importMagpieAccounts({ preview: body && body.preview === true }));
    } catch (_) {
      // 异常可能带有插件路径或凭据片段，不把内部细节回显到客户端。
      sendJson(res, 200, { ok: false, error: "导入账号失败，请稍后重试。" });
    }
  }));

  // 导出账号：可导出清单（只含元数据，不含凭据）/ 导出选中账号（返回文件内容，含凭据）。见 docs/requirements/261229-acc3xp-magpie-account-export.md。
  route("/cuckoo/magpie/accounts/exportable", wrap(async (_req, res, svc) => {
    sendJson(res, 200, svc.exportableAccounts());
  }));

  route("/cuckoo/magpie/accounts/export", postOnly(async (body, res, svc) => {
    try {
      sendJson(res, 200, await svc.exportMagpieAccounts(Array.isArray(body && body.keys) ? body.keys : []));
    } catch (_) {
      // 异常可能带有凭据片段或路径，不把内部细节回显到客户端。
      sendJson(res, 200, { ok: false, error: "导出账号失败，请稍后重试。" });
    }
  }));

  // 从导出文件导入账号：body.text 为导出文件内容；preview:true 只校验并返回预览，确认后才写盘。
  route("/cuckoo/magpie/accounts/import-file", postOnly(async (body, res, svc) => {
    try {
      sendJson(res, 200, await svc.importMagpieAccountsFile({
        text: typeof (body && body.text) === "string" ? body.text : "",
        keys: body && Array.isArray(body.keys) ? body.keys : undefined,
        preview: body && body.preview === true,
      }));
    } catch (_) {
      // 异常可能带有凭据片段或路径，不把内部细节回显到客户端。
      sendJson(res, 200, { ok: false, error: "从文件导入账号失败，请稍后重试。" });
    }
  }));
  route("/cuckoo/magpie/usage", postOnly(async (body, res, svc) => {
    // 默认只读缓存快照，不自动刷新；body.refresh === true 才让服务实时读上游。
    // 见 docs/requirements/261229-n5g5q2-magpie-manual-usage-refresh.md。
    sendJson(res, 200, await svc.usage(String(body.provider || ""), { refresh: !!(body && body.refresh === true) }));
  }));

  // 用量卡按钮（auth.action）：body.provider/account/id；返回 { ok, message?, messages?, url? }（url 仅 https）。
  // 见 docs/requirements/261229-h00k5x-magpie-hooks-compat.md。
  route("/cuckoo/magpie/usage/action", postOnly(async (body, res, svc) => {
    sendJson(res, 200, await svc.usageAction(String(body.provider || ""), String(body.account || ""), String(body.id || "")));
  }));

  // 账号在别处产生的调用记录（auth.calls）：body.provider/account/since。
  route("/cuckoo/magpie/calls", postOnly(async (body, res, svc) => {
    sendJson(res, 200, await svc.providerCalls(String(body.provider || ""), String(body.account || ""), Number(body.since) || 0));
  }));

  // 从文件导入账号（auth.import）：body.provider、body.texts（文件文本数组）。
  route("/cuckoo/magpie/accounts/import-plugin", postOnly(async (body, res, svc) => {
    try {
      sendJson(res, 200, await svc.importProviderAccounts(String(body.provider || ""), Array.isArray(body.texts) ? body.texts : []));
    } catch (_) {
      // 异常可能带有凭据片段或路径，不把内部细节回显到客户端。
      sendJson(res, 200, { ok: false, error: "从文件导入账号失败，请稍后重试。", results: [] });
    }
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

  // 额度优先（quota）的「额度使用上限」：body.provider、body.limit（1–100 的整数百分比，默认 80）。
  // 校验失败返回 { ok:false, error }，不写盘；成功返回 { ok:true, provider, quotaLimit }。
  // 见 docs/requirements/261229-o6npsf-magpie-quota-usage-limit.md。
  route("/cuckoo/magpie/quota-limit", postOnly(async (body, res, svc) => {
    sendJson(res, 200, await svc.setQuotaLimit(String(body.provider || ""), body.limit));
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

  // 手动探测休息中的账号是否已解除限制：body.provider/account；只在用户点击时调用，不轮询。
  // 成功解除休息、429 刷新休息、其它错误保持休息。见 docs/requirements/261229-22g7lg-magpie-rest-probe-bigger-detail.md。
  route("/cuckoo/magpie/account/probe-rest", postOnly(async (body, res, svc) => {
    sendJson(res, 200, await svc.probeRest(String(body.provider || ""), String(body.account || "")));
  }));

  // 左侧账号卡片：当前会话用的 magpie 账号 + 额度 + 状态（会话没有走过 magpie 路由时 found:false）
  route("/cuckoo/magpie/session-account", wrap(async (req, res, svc) => {
    const q = queryOf(req);
    sendJson(res, 200, await svc.sessionAccount(String(q.get("session") || "")));
  }));

  // AI 工具 / /cuckoo 命令请求管理页切换视图的导航信号；客户端带 after=<已见 seq> 轮询，
  // 只有新序列才返回 target。不依赖 MagpieService，服务重启期间也能工作。
  // 见 docs/requirements/270101-vn587t-magpie-ai-guide.md。
  // 「问 AI」新建会话后，为该会话的作用域注册 magpie_* 工具（只影响这一个会话，其它对话不常驻任何 Magpie 工具/提示词）。
  // 见 docs/requirements/270101-vn587t-magpie-ai-guide.md。
  route("/cuckoo/magpie/ai-session", async (req, res) => {
    try {
      if (req.method === "POST") {
        const body = await readJson(req);
        const sessionId = String(body.sessionId || "").trim();
        if (!sessionId) { sendJson(res, 200, { ok: false, error: "缺少 sessionId" }); return; }
        if (body.disarm === true) { sendJson(res, 200, { ok: true, ...disarmAiSession(sessionId) }); return; }
        sendJson(res, 200, armAiSession(sessionId));
        return;
      }
      sendJson(res, 200, { ok: true, armed: armedAiSessions() });
    } catch (error) {
      sendJson(res, 200, { ok: false, error: String(error && error.message ? error.message : error) });
    }
  });

  route("/cuckoo/magpie/ui-nav", async (req, res) => {
    try {
      const q = queryOf(req);
      sendJson(res, 200, getUiNav(Number(q.get("after") || 0)));
    } catch (error) {
      sendJson(res, 200, { ok: false, error: String(error && error.message ? error.message : error) });
    }
  });
}
