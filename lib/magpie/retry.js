/**
 * Magpie 加载器生命周期错误的分类、DSH 失败码打标，以及「等待新一代 Magpie service 就绪」。
 *
 * 背景与取舍见 docs/requirements/261229-k7m2qx-magpie-loader-stopped.md：
 * 热重载 swap() 先 dispose 旧一代（host.stop() → failAll），在途 fetchStream 立刻以
 * 「magpie 插件加载器已停止 / 未运行」reject；同时 snapshot 被清空，新一代要重新 spawn loader、
 * 加载插件、拉账号模型列表、rebuild，实测约 14s 才 ready。这些是我们插件自身的生命周期错误，
 * 不是上游/账号错误，不能进入 13 个账号的 failover 耗尽；也不能在已向 DSH yield 分片后由
 * generate.js 自己重跑（会重复 block/delta、破坏 DSH 流协议）。因此打上专用 code 交给 DSH 的
 * providerRetryPolicy：llm-retry 在 agent/request-finish 上整步重跑（失败尝试只记 assistant/attempt，
 * UI 收到 llm/retry 后重置半截输出），最多重试 5 次；重试时由本模块 + generate.js 重新解析并等待新代。
 */

// DSH provider retry policy 的 retryableCodes 只放本插件专属 code：
// 上游 4xx/5xx/429、上下文超限、取消、普通上游异常都不会命中这个 code。
export const MAGPIE_LOADER_RETRY_CODE = "MAGPIE_LOADER_UNAVAILABLE";
export const MAGPIE_RETRY_MAX = 5;
// 每次 attempt（首次或 DSH 重试）发出请求前，最多等新一代 service 就绪的时间；
// 轮询而不是固定 sleep：swap() 里 current 在 start() 完成前就指向新对象，各阶段 ready 状态不同。
export const READY_WAIT_MS = 3000;
export const READY_POLL_MS = 150;
// 同一代 host 崩溃后触发 refresh() 的冷却：并发请求/连续重试不要重复排队整轮 load。
export const RESTART_COOLDOWN_MS = 5000;

/**
 * 给 DSH 的 provider retry policy（normal mode）。
 * - maxRetries: 5 = 初始请求失败后最多再重试 5 次（总请求最多 6 次）；5 次重试均失败时
 *   llm-retry 交回下游，turn 以最后一次失败结束，与改动前一样是报错而不是无限重试。
 * - backoff: 1s → 2s → 4s → 4s → 4s（±10% 抖动），配合每次 attempt 最多 3s 的 ready 等待，
 *   最坏约 30s；实测热重载约 14s，可在前 4 次重试内等到新一代 ready。
 *   initialDelayMs 至少 1s：给 swap() 里「旧 adapter 注销 → 新 adapter restoreCarryOver 注册」
 *   留出时间，避开暂无 adapter 的 NO_ADAPTER 窗口（那段窗口没有 provider policy，无法重试）。
 * 注意：DSH 在 registerAdapter / handle.replace 时调用 providerRetryPolicy 并按 provider 捕获本对象；
 * 这是静态常量（不依赖当前 snapshot），所以任何一次注册/替换都拿到同一策略，retry 计数键也稳定。
 * 形状必须是 DSH 的 ResolvedRetryPolicy（退避字段 initialDelayMs / maxDelayMs / jitterRatio 扁平在顶层）：
 * LlmRuntime.prepareRoutes() 把 providerRetryPolicy() 返回值**直接当已解析策略使用**，不调用 resolveRetryPolicy
 * （只有返回 undefined 时才 resolveRetryPolicy(undefined)）；带 backoff 嵌套的配置形状只用于 provider 配置 schema。
 * 若写成 backoff 嵌套，llm-retry 的 localDelay / retryPolicyKey 会读到 undefined → NaN → setTimeout(NaN) 立即触发，
 * 1s 初始退避与避开 NO_ADAPTER 窗口的设计会完全失效。
 */
export const MAGPIE_RETRY_POLICY = Object.freeze({
  mode: "normal",
  maxRetries: MAGPIE_RETRY_MAX,
  retryableCodes: Object.freeze([MAGPIE_LOADER_RETRY_CODE]),
  // ResolvedRetryPolicy：扁平退避字段（不是配置形态的 backoff 对象）。
  initialDelayMs: 1000,
  maxDelayMs: 4000,
  jitterRatio: 0.1,
});

// 只匹配 host.js / generate.js 在加载器生命周期节点抛出的原文案，且要求从 message 开头匹配：
// 不匹配「上游 HTTP 500：...」里碰巧包含这些字样的上游错误。`magpie 插件调用超时`、`fetch 失败`、
// `magpie 插件没有返回响应`、`magpie 插件响应格式错误` 可能是慢插件/插件业务/协议问题，不在此列。
const LOADER_LIFECYCLE_PATTERN = /^(?:magpie 插件加载器(?:已停止|未运行|已退出|启动后立即退出|输入流已关闭|进程错误|启动失败)|无法启动 magpie 插件加载器|Magpie 插件服务未启动|未知的 Magpie 插件路由)(?:$|[：:（(\s])/;

/**
 * 是否是「我们插件自身的加载器生命周期」错误。
 * 取消（AbortError / signal.aborted）与上下文超限永远不算：前者交给 DSH 的 aborted 路径，
 * 后者由 compaction-basic 的 CONTEXT_WINDOW_EXCEEDED 流程处理。
 */
export function isLoaderLifecycleError(error, signal) {
  if (signal && signal.aborted) return false;
  if (!error || typeof error !== "object") return false;
  if (error.name === "AbortError" || error.code === "ABORTED") return false;
  if (error.code === MAGPIE_LOADER_RETRY_CODE) return true;
  if (error.code === "CONTEXT_WINDOW_EXCEEDED") return false;
  const message = typeof error.message === "string" ? error.message : "";
  return LOADER_LIFECYCLE_PATTERN.test(message);
}

/**
 * 给错误加 DSH 认识的失败码与 failure 快照（与 generate.js 的 asContextOverflow 同一约定）。
 * DSH 的 normalizeLlmFailure 只在 error.code 与 error.failure.code 是「own data property 且相等」时
 * 才保留我们的 code；普通 Error 会被归一成 UNKNOWN，provider retry policy 就不会重试。
 * 打标失败时保持原错误抛出（按现状失败，不吞错）。
 */
export function tagLoaderLifecycleError(error) {
  if (!error || typeof error !== "object") return error;
  if (!isLoaderLifecycleError(error)) return error;
  const code = MAGPIE_LOADER_RETRY_CODE;
  const message = typeof error.message === "string" && error.message.length > 0 ? error.message : "Magpie 插件加载器暂不可用";
  try {
    error.code = code;
    error.failure = Object.freeze({ message, code });
  } catch (_) { /* 不可扩展对象：按普通错误抛出，不影响原错误 */ }
  return error;
}

function hostUsable(service) {
  if (!service || service.disposed === true) return false;
  const host = service.host;
  if (!host || host.stopped === true) return false;
  return !!host.child;
}

// 子进程已退出/崩溃（不是 dispose、不是启动中）：MagpieHost.exit 会把 child 与 ready 都置 null；
// 启动中 host.ready 是 Promise，spawn 同步失败时是 rejected Promise，都不算 crashed（refresh 也救不了）。
function hostCrashed(service) {
  const host = service && service.host;
  if (!host || host.stopped === true) return false;
  return !host.child && host.ready == null;
}

/** 新一代就绪判定：非 disposed、ready === true、host 子进程可用、provider 路由存在。 */
export function isMagpieServiceReady(service, provider, getRoute) {
  if (!service || service.disposed === true || service.ready !== true) return false;
  if (!hostUsable(service)) return false;
  const route = typeof getRoute === "function" ? getRoute(provider) : null;
  return !!route;
}

function cancelledError() {
  const error = new Error("请求已取消");
  error.name = "AbortError";
  return error;
}

function defaultRestart(service) {
  if (!service || typeof service.refresh !== "function") return undefined;
  const pending = service.refresh();
  if (pending && typeof pending.catch === "function") pending.catch(() => {});
  return pending;
}

// 只记录本次模块实例里哪些 service 已经触发过 restart；新代模块图是全新实例，旧代 disposed 后也无需记录。
const restartMarks = new WeakMap();

/**
 * 有上限地等待新一代 Magpie service 就绪。
 * 每次轮询都重新调用 getService/getRoute：swap() 里 current 在 service.start() 之前就指向新对象、
 * 旧代 dispose 后为 null，固定 sleep 或缓存旧 service 都不可靠；disposed/stopped 的旧代绝不返回。
 * 同一代 service 未 dispose 但 host 子进程已退出时（ready 还是上一轮的 true），调用 refresh() 重启
 * （refresh 在 !host.child 时会 host.start()），用 5s 冷却避免并发请求重复排队 refresh；dispose 过的不碰。
 * 返回 { ready, service, route }；超时 ready=false，由调用方按当前实际状态抛对应错误。
 * 等待期间用户取消则抛 AbortError（不会被当成加载器错误重试）。
 */
export async function waitForMagpieReady(provider, options = {}) {
  const getService = typeof options.getService === "function" ? options.getService : () => null;
  const getRoute = typeof options.getRoute === "function" ? options.getRoute : () => null;
  const signal = options.signal;
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs >= 0 ? Number(options.timeoutMs) : READY_WAIT_MS;
  const pollMs = Number.isFinite(options.pollMs) && options.pollMs > 0 ? Number(options.pollMs) : READY_POLL_MS;
  const now = typeof options.now === "function" ? options.now : Date.now;
  const sleep = typeof options.sleep === "function" ? options.sleep : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const restart = options.restart === undefined ? defaultRestart : options.restart;
  const cooldownMs = Number.isFinite(options.restartCooldownMs) ? Number(options.restartCooldownMs) : RESTART_COOLDOWN_MS;
  const deadline = now() + timeoutMs;
  for (;;) {
    if (signal && signal.aborted) throw cancelledError();
    const service = getService();
    if (isMagpieServiceReady(service, provider, getRoute)) {
      return { ready: true, service, route: getRoute(provider) };
    }
    // 同一代 host 崩溃（不是 dispose）：触发 refresh 并把 ready 置回 false，
    // 否则 ready 还是旧 true，host 一重新 spawn 就会在 refresh 完成前被误判为就绪。
    // 也包括 refresh 进行到一半 host 又崩了（ready 已是 false）：refresh 的 _chain 会重新 host.start()。
    if (service && service.disposed !== true && hostCrashed(service) && typeof restart === "function") {
      const stamp = now();
      const last = restartMarks.has(service) ? restartMarks.get(service) : -Infinity;
      if (stamp - last >= cooldownMs) {
        restartMarks.set(service, stamp);
        try { service.ready = false; } catch (_) { /* 假对象/只读对象 */ }
        try {
          const pending = restart(service);
          if (pending && typeof pending.catch === "function") pending.catch(() => {});
        } catch (_) { /* refresh 同步抛错时让轮询继续/超时；下一轮重试再试 */ }
      }
    }
    const remaining = deadline - now();
    if (remaining <= 0) break;
    await sleep(Math.min(pollMs, remaining));
  }
  if (signal && signal.aborted) throw cancelledError();
  const service = getService();
  return {
    ready: false,
    service: service && service.disposed !== true ? service : null,
    route: getRoute(provider),
  };
}

/**
 * 等待超时后按「当前实际状态」生成既有的报错文案（调用方负责打加载器失败码）：
 * 无 service/已 dispose → Magpie 插件服务未启动；路由缺失 → 未知的 Magpie 插件路由；
 * host 已停止 → magpie 插件加载器已停止；host 不在 → magpie 插件加载器未运行；
 * service 还在但 refresh 未完成 → Magpie 插件服务未启动。这些都是现状里已有的错误文案。
 */
export function notReadyError(provider, state = {}) {
  const service = state.service;
  if (!service || service.disposed === true) return new Error("Magpie 插件服务未启动");
  if (!state.route) return new Error("未知的 Magpie 插件路由：" + String(provider));
  const host = service.host;
  if (host && host.stopped === true) return new Error("magpie 插件加载器已停止");
  if (!host || !host.child) return new Error("magpie 插件加载器未运行");
  return new Error("Magpie 插件服务未启动");
}
