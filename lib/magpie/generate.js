/** Turn one DSH model request into a magpie plugin `fetch` call and translate the reply. */
import { magpieRoute } from "./state.js";
import { getMagpieService } from "./service.js";
import { protocolForNpm, encodeRequest, translateStream } from "./protocol.js";
import { recordUsageLedger } from "./ledger.js";
import { log } from "../store.js";
import {
  MAGPIE_LOADER_RETRY_CODE,
  isLoaderLifecycleError,
  tagLoaderLifecycleError,
  waitForMagpieReady,
  notReadyError,
} from "./retry.js";

/**
 * Common image budget: long edge 2048px, hard 5 MB, soft target 4 MB. DSH only resizes
 * through readImageRequest when the adapter's imageRequestTarget is smaller than the source;
 * the default adapter target is the image itself (no compression).
 */
export const MAGPIE_IMAGE_TARGET = { width: 2048, height: 2048, maxImageBytes: 5 * 1024 * 1024, imageTargetBytes: 4 * 1024 * 1024 };

// 上游把「上下文超限」当普通 HTTP 400 返回（WorkBuddy：code 11115 + "prompt is too long: N tokens > M maximum"）。
// DSH 只对失败码 CONTEXT_WINDOW_EXCEEDED 触发 compaction-basic 的自动压缩并重试；普通 Error 会被归一成 UNKNOWN，
// 整个回合直接报错结束。这里按 DSH 官方适配器的约定给 Error 加自己的 code 与 failure 快照，消息文本保持原样。
// 见 docs/requirements/261229-magpie-stability-usage-image.md。
const CONTEXT_OVERFLOW = /prompt is too long:\s*\d+\s*tokens?\s*>\s*\d+\s*maximum|context[_\s-](?:length|window)[_\s-](?:exceed(?:ed|s)?|overflow(?:ed)?|limit[_\s-]exceeded)|(?:maximum|max)\s+(?:allowed\s+|supported\s+)?context\s+(?:length|window)/i;

// 429 限流 / 5xx / 402 额度不足后的固定休息时长（用户 2026-12-29 决定：不再采用上游给的恢复时间）。
// 见 docs/requirements/261229-csc6t7-magpie-account-rotation.md。
export const REST_MS = 30 * 60 * 1000;

// 429 响应体里其实是「余额/额度耗尽」的措辞（与 magpie 的 brokeWords 同源）：按额度不足处理，不当普通限流。
// 参考 magpie/internal/gateway/routing.go 的 brokeWords。
const BROKE_WORDS = /insufficient.?\s*(?:balance|credit|fund)|\bcredits? (?:are )?exhausted\b|credit.?balance.?exhausted|quota.?exhausted|usage.?limit.?exceeded|余额不足|欠费|请充值|额度不足|积分不足|资源包/i;

export function asContextOverflow(error, status, detail) {
  // status 为空表示错误发生在 200 之后的流内（上游以 error 事件报上下文超限）；显式状态只认请求体被拒的 400/413/422。
  if (status !== undefined && status !== 400 && status !== 413 && status !== 422) return error;
  if (!CONTEXT_OVERFLOW.test(String(detail || ""))) return error;
  const code = "CONTEXT_WINDOW_EXCEEDED";
  try {
    error.code = code;
    if (status !== undefined) error.status = status;
    error.failure = Object.freeze(status === undefined ? { message: error.message, code } : { message: error.message, code, status });
  } catch (_) { /* 打标失败就按普通错误抛出，不影响原错误 */ }
  return error;
}

async function collectImages(hostCtx, options) {
  const map = new Map();
  let any = false;
  for (const message of options.messages || []) {
    for (const block of message && message.content ? message.content : []) {
      if (block && block.type === "image" && block.offloaded !== true) { any = true; }
    }
  }
  if (!any) return map;
  const attachments = hostCtx && typeof hostCtx.get === "function" ? hostCtx.get("attachments") : undefined;
  if (!attachments || typeof attachments.readImageRequest !== "function") throw new Error("DSH 附件服务不可用，无法读取图片");
  for (const message of options.messages || []) {
    for (const block of message && message.content ? message.content : []) {
      if (!block || block.type !== "image" || block.offloaded === true) continue;
      const ref = block.attachment;
      if (!ref || !ref.attachmentId || map.has(ref.attachmentId)) continue;
      const out = await attachments.readImageRequest(ref, MAGPIE_IMAGE_TARGET, options.signal);
      map.set(ref.attachmentId, { mediaType: out.mediaType, data: Buffer.from(out.data).toString("base64") });
    }
  }
  return map;
}

function shortAccount(a) {
  const s = String(a);
  const i = s.indexOf("#");
  return i >= 0 ? s.slice(i + 1) : s;
}

function restClock(ms) {
  const d = new Date(ms);
  const hm = String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  return d.toDateString() === new Date().toDateString() ? hm : (d.getMonth() + 1) + "-" + d.getDate() + " " + hm;
}

/** 所有候选账号都失败之后：把「试过哪些账号、各自的结果 / 恢复时间」拼成一条人话错误。 */
export function exhaustedError(attempts, lastError) {
  // 只有「每一次尝试都是 429」才说都被限流；有账号是网络/插件异常（status 0）或 5xx 时，不能误报成全是 429
  const all429 = attempts.length > 0 && attempts.every((a) => a.status === 429);
  const describe = (a) => {
    if (a.status === 429) return a.until ? restClock(a.until) + " 恢复" : "";
    if (a.status === 402) return "额度不足（402）" + (a.until ? " · " + restClock(a.until) + " 恢复" : "");
    if (a.status >= 500) return "HTTP " + a.status + (a.until ? " · " + restClock(a.until) + " 可重试" : "");
    return "请求异常";
  };
  // 402 或 429 里带余额不足措辞的，不算「被限流」；有这类结果时聚合文案说「额度不足或请求失败」。
  const anyBroke = attempts.some((a) => a.status === 402 || (a.status === 429 && BROKE_WORDS.test(String(a.error || ""))));
  const parts = attempts.map((a) => {
    const note = describe(a);
    return shortAccount(a.account) + (note ? " " + note : "");
  });
  const untils = attempts.filter((a) => a.status === 429).map((a) => a.until || 0).filter((x) => x > 0);
  const earliest = untils.length ? Math.min(...untils) : 0;
  const head = anyBroke
    ? "所有 Magpie 账号都额度不足或请求失败，已依次尝试 " + attempts.length + " 个账号：" + parts.join(" → ")
    : all429
      ? "所有 Magpie 账号都被限流（429），已自动依次尝试 " + attempts.length + " 个账号：" + parts.join(" → ")
      : "所有 Magpie 账号都请求失败，已依次尝试 " + attempts.length + " 个账号：" + parts.join(" → ");
  const tail = earliest ? "。" + (all429 ? "最早 " : "限流账号里最早 ") + restClock(earliest) + " 恢复" : "";
  // 不是 429 的异常单独列出来：别让休息中账号的 429 把真正的原因盖住
  const odd = attempts.filter((a) => a.status !== 429);
  const oddText = odd.length
    ? "\n其中 " + odd.map((a) => shortAccount(a.account) + "：" + String(a.error || "请求失败").slice(0, 240)).join("；")
    : "";
  return new Error(head + tail + oddText + "\n最后一次错误：" + String(lastError && lastError.message ? lastError.message : lastError).slice(0, 500));
}

/**
 * 加载器生命周期错误统一出口：打上 DSH 失败码并记一行日志，交给 provider retry policy。
 * 非加载器错误（含取消、上下文超限、上游错误）返回 null，调用方继续原有逻辑。
 * 见 docs/requirements/261229-k7m2qx-magpie-loader-stopped.md。
 */
function loaderFailure(error, signal, stage) {
  if (!isLoaderLifecycleError(error, signal)) return null;
  const tagged = tagLoaderLifecycleError(error);
  log("magpie", "加载器生命周期错误（" + stage + "，由 DSH 重试策略处理）：" + String(tagged && tagged.message ? tagged.message : "").slice(0, 240));
  return tagged;
}

/**
 * @param {object} options DSH GenerateOptions
 * @param {object} hostCtx DSH host context
 * @param {object} [overrides] 仅单测用的依赖注入（getService / getRoute / readyWait），生产调用不传。
 */
export async function* magpieGenerate(options, hostCtx, overrides = {}) {
  const getService = typeof overrides.getService === "function" ? overrides.getService : getMagpieService;
  const getRoute = typeof overrides.getRoute === "function" ? overrides.getRoute : magpieRoute;
  const readyWait = overrides.readyWait || {};
  // 见 docs/requirements/261229-k7m2qx-magpie-loader-stopped.md：
  // 热重载期间旧代被 dispose、snapshot 清空，新一代要重新 spawn/load/rebuild 才 ready（实测 ~14s）。
  // 每次请求（含 DSH 的每次整步重试）都先有上限地等新一代就绪；正常请求立即通过，无额外开销。
  // 旧代（disposed/stopped）绝不复用；同一代 host 崩溃时由 retry.js 触发 refresh() 重启。
  // 等待超时后按当前实际状态抛既有的加载器错误文案并打专用 code，让 DSH 继续按 5 次预算重试。
  const readyRestart = readyWait.restart === undefined
    ? (service) => {
      if (!service || typeof service.refresh !== "function") return undefined;
      const pending = service.refresh();
      if (pending && typeof pending.catch === "function") {
        pending.catch((error) => log("magpie", "重启 Magpie 加载器失败：" + String(error && error.message ? error.message : error)));
      }
      return pending;
    }
    : readyWait.restart;
  const ready = await waitForMagpieReady(options.provider, {
    getService,
    getRoute,
    signal: options.signal,
    timeoutMs: readyWait.timeoutMs,
    pollMs: readyWait.pollMs,
    now: readyWait.now,
    sleep: readyWait.sleep,
    restartCooldownMs: readyWait.restartCooldownMs,
    restart: readyRestart,
  });
  if (!ready.ready) {
    const error = notReadyError(options.provider, ready);
    throw loaderFailure(error, options.signal, "等待服务就绪") || error;
  }
  const service = ready.service;
  const route = ready.route;
  // 记下这个会话正在用哪个 magpie provider（左侧账号卡片据此显示；失败也记）
  service.noteSessionUse(route, options);
  const model = (route.models || []).find((m) => m.id === options.model) || {
    id: options.model, name: options.model, apiId: options.model, npm: route.npm || "@ai-sdk/openai-compatible", url: "",
    contextWindow: undefined, maxOutput: undefined, efforts: [], inputModalities: ["text"],
  };
  const protocol = protocolForNpm(model.npm || route.npm);
  const images = await collectImages(hostCtx, options);
  const body = encodeRequest(protocol, options, model, images);
  const payload = Buffer.from(JSON.stringify(body), "utf8").toString("base64");
  // 轮询路由（routing === "rotate"）：按 magpie 的 In turn —— 每个会话记住上一轮谁答的，
  // 新一轮换成「它后面的下一个账号」；同一轮里（工具结果回来的中间）留在同一个账号。
  // turn/within 从 messages 推（turnInfoOf）；purpose 的辅助请求（标题、压缩等）不占轮次。
  const rotating = route.routing === "rotate" && Array.isArray(route.accounts) && route.accounts.length > 1;
  // 「用尽再换」（routing === "drain"）：固定用一个账号，直到它 429 才换下一个（见 docs/requirements/261222-gjehl9-magpie-drain-routing.md）。
  // 选号完全由插件做：下面带着明确的 account 调 host.fetchStream，不经过 magpie 网关自己的路由。
  const draining = route.routing === "drain" && Array.isArray(route.accounts) && route.accounts.length > 1;
  // 额度轮询（routing === "quota"，默认）：优先用额度窗口重置更早的账号，尽量让同一账号不并发
  // （见 docs/requirements/261229-csc6t7-magpie-account-rotation.md）。
  const quota = route.routing === "quota" && Array.isArray(route.accounts) && route.accounts.length > 1;
  const aux = options.purpose !== undefined && options.purpose !== null && options.purpose !== "";
  // 辅助请求（标题等）跟着本会话上次答的账号走；会话还没有 stick 时从可用池里挑第一个，别去撞已 429 的 route.account
  const auxPick = service.currentRotatingAccount(route, options) || service.rotatingPool(route)[0];
  const picked = rotating ? (aux ? auxPick : service.pickRotatingAccount(route, options))
    : draining ? service.pickDrainAccount(route, options)
    : quota ? service.pickQuotaAccount(route, options)
    : route.account;
  // 轮询失败换号：picked 第一，然后是可用池里的其它账号（同 magpie after() 的 picked 放第一、其余保持原顺序），
  // 最后是还在休息的账号（按恢复时间早的在前）——全部 429 时也要把每个账号都试过再报错。
  const candidates = rotating ? service.rotatingCandidates(route, picked)
    : draining ? service.drainCandidates(route, picked)
    : quota ? service.quotaCandidates(route, picked)
    : [route.account];
  const attempts = [];
  const retried = new Set();

  let lastError = null;
  for (let ci = 0; ci < candidates.length; ci += 1) {
    const account = candidates[ci];
    // 在途计数：覆盖成功、失败、取消与流中断；选号据此优先挑空闲账号（尽量不并发）。
    service.beginAccountUse(route.providerId, account);
    try {
      const isLast = ci === candidates.length - 1;
      let iterator;
      let head;
      try {
        const stream = service.host.fetchStream({
          provider: route.providerId,
          account,
          model: model.apiId || options.model,
          npm: model.npm || route.npm || "",
          protocol,
          url: "",
          method: "POST",
          headers: {},
          body: payload,
          session: options.sessionId !== undefined && options.sessionId !== null ? String(options.sessionId) : "",
          effort: options.reasoningEffort ? String(options.reasoningEffort) : "",
        }, options.signal);
        iterator = stream[Symbol.asyncIterator]();
        const first = await iterator.next();
        if (first.done) throw new Error("magpie 插件没有返回响应");
        head = first.value;
        if (!head || head.type !== "head") throw new Error("magpie 插件响应格式错误");
      } catch (error) {
        // 加载器生命周期错误（热重载停止 / loader 退出 / 未运行）不是账号问题：
        // 不能按 13 个账号依次失败去耗尽（会变成「所有 Magpie 账号都请求失败…」），
        // 也不能给账号记 400ms 短重试/休息；直接打上 DSH 失败码交给 provider retry policy 整步重试。
        // 见 docs/requirements/261229-k7m2qx-magpie-loader-stopped.md。
        const loader = loaderFailure(error, options.signal, "首次请求");
        if (loader) throw loader;
        lastError = error;
        const aborted = !!(options.signal && options.signal.aborted);
        if (aborted) throw error;
        const msg = String(error && error.message ? error.message : error);
        // 插件抛异常（网络重置、token 刷新失败等）不是 HTTP 429，以前这里直接 continue 不进 attempts：
        // 可用账号异常后，剩下全是「休息中」的账号 429 → 聚合时漏掉这个异常账号，误报「所有账号都被限流」。
        // 这里先给同一个账号一次短重试（400ms 后），仍失败再记入 attempts（status 0 = 请求异常）继续换下一个。
        if (!retried.has(account)) {
          retried.add(account);
          await new Promise((r) => setTimeout(r, 400));
          ci -= 1;
          continue;
        }
        attempts.push({ account, status: 0, until: 0, error: msg });
        log("magpie", "账号 " + shortAccount(account) + " 请求异常（已重试 1 次）：" + msg.slice(0, 300));
        if (!isLast) continue;
        if (attempts.length > 1) throw exhaustedError(attempts, lastError);
        throw error;
      }
      if (head.status < 200 || head.status >= 300) {
        const pieces = [];
        try {
          for (;;) {
            const next = await iterator.next();
            if (next.done) break;
            if (next.value && next.value.type === "chunk") pieces.push(next.value.data);
          }
        } catch (error) {
          // 读错误正文时加载器被热重载停掉：别把半截正文当成上游 HTTP 错误去休息/换号，
          // 按加载器生命周期错误交给 DSH 重试；其它读错误正文失败仍不影响后面的判断。
          const loader = loaderFailure(error, options.signal, "读取错误正文");
          if (loader) throw loader;
          /* 读错误正文失败不影响后面的判断 */
        }
        const text = Buffer.concat(pieces).toString("utf8").slice(0, 4000);
        let message = "上游 HTTP " + head.status;
        try {
          const parsed = JSON.parse(text);
          const detail = (parsed && parsed.error && (parsed.error.message || parsed.error.type)) || (parsed && (parsed.message || parsed.detail)) || text;
          message += "：" + String(detail).slice(0, 600);
        } catch (_) { if (text) message += "：" + text.slice(0, 600); }
        lastError = new Error(message);
        // 上下文超限：打上 DSH 认识的失败码，交给 compaction-basic 自动压缩后重试（不要对 400 做账号重试）。
        lastError = asContextOverflow(lastError, head.status, text);
        // 失败分类：
        //  - 429 限流 / 5xx：休息 30 分钟（用户 2026-12-29 决定：不再读上游的 resetAt / 额度窗口的 resetsAt，统一 30 分钟）；
        //  - 402 Payment Required = 额度 / 余额不足（与 magpie 的 failCredit 同义）；
        //  - 429 但响应体命中余额不足措辞（WorkBuddy 14018 "Credits exhausted"、OpenAI credit_balance_exhausted、
        //    智谱 1113 余额不足等）：同样按额度不足处理，而不是当普通限流。
        const broke = head.status === 402 || (head.status === 429 && BROKE_WORDS.test(text));
        const retryable = head.status === 429 || head.status >= 500 || broke;
        if (retryable) {
          const restUntil = Date.now() + REST_MS;
          service.restRotatingAccount(route, account, restUntil, { status: head.status, error: message.slice(0, 800) });
          attempts.push({ account, status: head.status, until: restUntil, error: message.slice(0, 800) });
        }
        // 只有上述可换号的情况才换下一个账号重试；其它状态是请求本身的问题，直接抛。
        if (!isLast && retryable) continue;
        // 所有候选账号都试完了：拼一条说明「试了哪些账号、各自什么时候恢复」的错误，别只丢最后一个 429。
        // 上下文超限不是账号问题：即使前面有账号 429/5xx，也要把带 CONTEXT_WINDOW_EXCEEDED 码的原错误交给 DSH 自动压缩，
        // 不能被聚合错误包成普通 Error 丢掉失败码。
        if (lastError && lastError.code === "CONTEXT_WINDOW_EXCEEDED") throw lastError;
        if (isLast && attempts.length > 1) throw exhaustedError(attempts, lastError);
        throw lastError;
      }
      if (rotating && !aux) service.noteRotatingAccount(route, account, options);
      // 「用尽再换」：成功回答的账号成为当前账号（429 换号成功后，指针跟着新账号走；热重载/重启后仍接着用）
      if (draining) service.noteDrainAccount(route, account);
      // 额度轮询：记下最近一次实际回答的账号，管理页「当前：xxx」用；不落盘（重置时间变化后自然换号）。
      if (quota) service.noteQuotaAccount(route, account);
      // 记下这个会话最近一次实际由哪个账号回答的（左侧账号卡片用；主请求才记，标题等辅助请求不记）
      if (!aux) service.noteServingAccount(route, account, options);
      const chunks = (async function* () {
        for (;;) {
          let next;
          try {
            next = await iterator.next();
          } catch (error) {
            // 只有这一段直接来自 host.fetchStream；加载器生命周期错误在这里打标，
            // 不把 translateStream 之后可能抛出的上游 in-band 错误（文本碰巧相似）误判成加载器问题。
            const loader = loaderFailure(error, options.signal, "流式输出");
            if (loader) throw loader;
            throw error;
          }
          if (next.done) return;
          if (next.value && next.value.type === "chunk") yield next.value.data;
        }
      })();
      try {
        for await (const chunk of translateStream(protocol, chunks)) {
          if (chunk && chunk.type === "usage" && chunk.usage) {
            recordUsageLedger({ provider: route.providerId, account, model: options.model, usage: chunk.usage });
          }
          yield chunk;
        }
      } catch (error) {
        // 200 之后上游才在流里报错（Anthropic error 事件 / Chat 的 error 对象 / Responses response.failed）：
        // 上下文超限同样打上失败码，DSH 才能自动压缩重试；已由 chunks 打标的加载器生命周期错误保持原样抛出；
        // 其它错误原样抛出（不按 message 再分类，避免把上游错误文本误判为加载器问题）。
        if (error && error.code === MAGPIE_LOADER_RETRY_CODE) throw error;
        throw asContextOverflow(error, undefined, error && error.message);
      }
      return;
    } finally {
      service.endAccountUse(route.providerId, account);
    }
  }
  throw lastError || new Error("magpie 插件没有返回响应");
}
