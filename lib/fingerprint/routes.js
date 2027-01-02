/**
 * 模型指纹测试的 HTTP 路由（挂在 /cuckoo/fingerprint/*，风格对齐 lib/magpie/routes.js 的 mountMagpieRoutes）。
 * 见 docs/requirements/270102-mf7x2a-model-fingerprint-test.md（方案 §3 后端探测接口设计）。
 *
 * 路由表：
 *   GET  /cuckoo/fingerprint/catalog        目录（provider/model/probes/library + probesVersion/libraryVersion，只读无网络）
 *   POST /cuckoo/fingerprint/run            启动批次，立即返回 runId
 *   GET  /cuckoo/fingerprint/run?id=<id>    查询进度/结果（含 probesVersion/libraryVersion）
 *   POST /cuckoo/fingerprint/cancel         取消批次（保留已完成结果）
 *   POST /cuckoo/fingerprint/retry          只重跑失败/未完成目标（合并回原 run）
 *   GET  /cuckoo/fingerprint/report?id=<id> 完整报告（含版本信息，可选）
 *
 * 所有路由统一 200 + { ok:false, error } 表达业务错误（与既有 /cuckoo/* 路由一致），不抛 500。
 */
import {
  listCatalog,
  startRun,
  getRun,
  cancelRun,
  retryRun,
  activeRun,
  disposeFingerprintRuns,
  librarySummary,
  probesSummary,
  runFingerprintBatch,
} from "./runner.js";
import { PROBES_VERSION, LIBRARY_VERSION } from "./verdict.js";

function queryOf(req) {
  try { return new URL(req.url || "/", "http://localhost").searchParams; } catch (_) { return new URLSearchParams(); }
}

function errText(error, max = 500) {
  const text = String(error && error.message ? error.message : error);
  return text.length > max ? text.slice(0, max) : text;
}

/**
 * 挂载指纹测试路由。
 * @param {(path: string, handler: Function) => void} route 与 lib/routes.js 的 route 注册器同签名
 * @param {(req: any) => Promise<object>} readJson 读取 JSON body
 * @param {(res: any, status: number, body: object) => void} sendJson 发送 JSON 响应
 * @param {object} ctx 宿主 ctx（用于 ctx.get("llm") / ctx.get("magpie") 等只读服务）
 */
export function mountFingerprintRoutes(route, readJson, sendJson, ctx) {
  const wrap = (fn) => async (req, res) => {
    try {
      await fn(req, res);
    } catch (error) {
      sendJson(res, 200, { ok: false, error: errText(error) });
    }
  };
  const postOnly = (fn) => wrap(async (req, res) => {
    if (req.method !== "POST") { sendJson(res, 405, { ok: false, error: "POST only" }); return; }
    let body = {};
    try { body = (await readJson(req)) || {}; } catch (_) { body = {}; }
    if (typeof body !== "object" || Array.isArray(body)) body = {};
    await fn(body, res);
  });

  route("/cuckoo/fingerprint/catalog", wrap(async (req, res) => {
    const out = await listCatalog(ctx);
    // P1-2：即使 llm 缺失/枚举失败也返回版本字段，报告与导出始终能记录探针套件与指纹库版本。
    if (out && typeof out === "object" && out.probesVersion === undefined) {
      out.probesVersion = String(PROBES_VERSION || "");
      out.libraryVersion = String(LIBRARY_VERSION || (out.library && out.library.version) || "");
    }
    sendJson(res, 200, out);
  }));

  route("/cuckoo/fingerprint/run", wrap(async (req, res) => {
    if (req.method === "POST") {
      let body = {};
      try { body = (await readJson(req)) || {}; } catch (_) { body = {}; }
      if (typeof body !== "object" || Array.isArray(body)) body = {};
      const out = await startRun({
        ctx,
        targets: body.targets,
        probeIds: Array.isArray(body.probeIds) ? body.probeIds : undefined,
        concurrency: body.concurrency,
        retries: body.retries,
      });
      sendJson(res, 200, out);
      return;
    }
    const q = queryOf(req);
    const runId = String(q.get("id") || "");
    const snap = runId ? getRun(runId) : null;
    if (!snap) { sendJson(res, 200, { ok: false, error: "未找到测试批次" }); return; }
    // P1-2：run 查询响应带版本（runner.snapshotOf 已写入，这里兜底），前端可直接用于报告/导出。
    if (snap.probesVersion === undefined) snap.probesVersion = String(PROBES_VERSION || "");
    if (snap.libraryVersion === undefined) snap.libraryVersion = String(LIBRARY_VERSION || "");
    sendJson(res, 200, snap);
  }));

  route("/cuckoo/fingerprint/cancel", postOnly(async (body, res) => {
    const runId = String(body.runId || "");
    if (!runId) { sendJson(res, 200, { ok: false, error: "缺少 runId" }); return; }
    const out = cancelRun(runId);
    sendJson(res, 200, out);
  }));

  route("/cuckoo/fingerprint/retry", postOnly(async (body, res) => {
    const runId = String(body.runId || "");
    if (!runId) { sendJson(res, 200, { ok: false, error: "缺少 runId" }); return; }
    const targets = Array.isArray(body.targets) ? body.targets : undefined;
    const out = await retryRun(runId, targets, { ctx });
    sendJson(res, 200, out);
  }));

  // 可选：完整报告（前端也可自行由 run 结果生成）；不落盘，只回内存里的批次。
  route("/cuckoo/fingerprint/report", wrap(async (req, res) => {
    const q = queryOf(req);
    const runId = String(q.get("id") || "");
    const snap = runId ? getRun(runId) : null;
    if (!snap) { sendJson(res, 200, { ok: false, error: "未找到测试批次" }); return; }
    const lib = librarySummary();
    sendJson(res, 200, {
      ok: true,
      report: {
        runId: snap.runId,
        state: snap.state,
        startedAt: snap.startedAt,
        finishedAt: snap.finishedAt || null,
        probesVersion: PROBES_VERSION,
        libraryVersion: LIBRARY_VERSION || lib.version,
        probes: probesSummary(),
        library: lib,
        total: snap.total,
        finished: snap.finished,
        results: snap.results,
      },
    });
  }));
}

export { disposeFingerprintRuns, activeRun, runFingerprintBatch };
