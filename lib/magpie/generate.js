/** Turn one DSH model request into a magpie plugin `fetch` call and translate the reply. */
import { magpieRoute } from "./state.js";
import { getMagpieService } from "./service.js";
import { protocolForNpm, encodeRequest, translateStream } from "./protocol.js";
import { recordUsageLedger } from "./ledger.js";
import { log } from "../store.js";
import { REST_MS } from "./rests.js";
import {
  MAGPIE_LOADER_RETRY_CODE,
  isLoaderLifecycleError,
  tagLoaderLifecycleError,
  waitForMagpieReady,
  notReadyError,
} from "./retry.js";
import {
  MAGPIE_RETRY_MAX,
  MAGPIE_ATTEMPTS_PER_ACCOUNT,
  internalRetryDelayMs,
  tagStreamRetryError,
  acquireRetryChain,
  saveRetryChain,
  clearRetryChain,
  reconcileRetryChain,
} from "./stream-retry.js";

/**
 * Common image budget: long edge 2048px, hard 5 MB, soft target 4 MB. DSH only resizes
 * through readImageRequest when the adapter's imageRequestTarget is smaller than the source;
 * the default adapter target is the image itself (no compression).
 */
export const MAGPIE_IMAGE_TARGET = { width: 2048, height: 2048, maxImageBytes: 5 * 1024 * 1024, imageTargetBytes: 4 * 1024 * 1024 };

// 上游把「上下文超限」当普通 HTTP 400 返回（如 WorkBuddy：code 11115 + "prompt is too long: N tokens > M maximum"）。
// DSH 只对失败码 CONTEXT_WINDOW_EXCEEDED 触发 compaction-basic 的自动压缩并重试；普通 Error 会被归一成 UNKNOWN，
// 整个回合直接报错结束。这里按 DSH 官方适配器的约定给 Error 加自己的 code 与 failure 快照，消息文本保持原样。
// 正则对齐 magpie internal/gateway/gateway.go 的 tooLongRe：多厂商、中英文通用措辞集合（不是某个插件专属）。
// 见 docs/requirements/261229-magpie-stability-usage-image.md。
const CONTEXT_OVERFLOW = new RegExp([
  "prompt is too long:\\s*\\d+\\s*tokens?\\s*>\\s*\\d+\\s*maximum",
  "context[_\\s-](?:length|window)[_\\s-](?:exceed(?:ed|s)?|overflow(?:ed)?|limit[_\\s-]exceeded)",
  "(?:maximum|max)\\s+(?:allowed\\s+|supported\\s+)?context\\s+(?:length|window)",
  "context_length_exceeded|prompt is too long|input is too long",
  "(?:exceeds?|exceeded|over|beyond)(?: the)?(?: model'?s?)?(?: maximum)? context",
  "context (?:window )?(?:is )?full\\b|maximum context length|too many (?:input |prompt )?tokens",
  "input token count.*exceeds the maximum|maximum prompt length is \\d|reduce the length of the messages",
  "maximum allowed input length|longer than the model'?s? context length|available context size",
  "greater than the context length|prompt token count of [\\d,]+ exceeds the limit|context window exceeds limit",
  "exceeded model token limit|configured context size|prompt too long|prompt exceeds max length",
  "context_window_exceeded|exceeded (?:max |maximum )?context length|range of input length should be",
  "token limit exceeded|input tokens? (?:count )?(?:exceeds?|exceeded) (?:the )?(?:max(?:imum)? )?limit",
  "prompt length (?:of )?\\d+ (?:must (?:be )?less than|exceeds?|is (?:greater|more|larger) than) (?:the )?max(?:imum)? input length",
  "(?:内容|输入|文本|提示词?|prompt|问题|对话|消息)(?:内容|文本)?(?:长度)?\\s*(?:太长|过长|超长)|字数(?:太多|过多)",
  "(?:内容|输入|文本|提示词?|prompt|问题|对话|消息)[^，。,.;；!！]{0,12}超(?:过|出)[^，。,.;；!！]{0,12}(?:长度|token|令牌|字数)",
  "(?:输入|提示词?|prompt)\\s*的?\\s*(?:长度|token|令牌|字数)[^，。,.;；!！]{0,8}超(?:过|出)",
].join("|"), "i");

// 429 限流 / 5xx / 402 额度不足后的固定休息时长（用户 2026-12-29 决定：不再采用上游给的恢复时间）。
// 见 docs/requirements/261229-csc6t7-magpie-account-rotation.md。常量放在 rests.js 供 service.probeRest 共用。
export { REST_MS };

// 429 响应体里其实是「余额/额度耗尽」的措辞（与 magpie 的 brokeWords 同源）：按额度不足处理，不当普通限流。
// 参考 magpie/internal/gateway/routing.go 的 brokeWords 与 internal/provider/key_lacks_model.go 的 PointsSpent；
// 多语言通用措辞集合（不是某个插件专属）：除 magpie 原有词外补上常见的 quota/usage limit/中文余额措辞。
const BROKE_WORDS = /insufficient.?\s*(?:balance|credit|fund)|\bcredits? (?:are )?exhausted\b|credit.?balance.?exhausted|\bastron points exhausted\b|quota.?exhausted|usage.?limit.?exceeded|余额不足|欠费|请充值|额度不足|积分不足|资源包/i;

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

// 空响应（EMPTY_RESPONSE）：与当前 profile 实际产生该错误的 dsh-purge-community `requireResponseOutput`
// 以及 DSH 内置适配器的空响应语义对齐（见 docs/requirements/261229-emp2rsp-magpie-empty-response-retry.md）。
// 核心 DSH 0.4.0-rc.1 没有通用空响应守卫；magpie 路由上的这句中文错误来自 dsh-purge-community 对 llm/stream 的包装，
// 它把「无可见正文/工具调用」的 stop finish 改成 finish error { code: EMPTY_RESPONSE, message }。
export const EMPTY_RESPONSE_CODE = "EMPTY_RESPONSE";
export const EMPTY_RESPONSE_MESSAGE = "模型结束响应时未返回正文或工具调用，请重试。";

/**
 * 一个 StreamChunk 是否构成「可见输出」（用于空响应判定）：
 * - 正文：非空白 text-delta，或 block-end 的 text 块 trim 后非空；
 * - tool-call：block-end 的 tool-call 块，或 raw `tool-call` chunk；
 * - image / file 的 block-end 也算已交付内容（与 dsh-purge-community 的 requireResponseOutput 对齐）。
 * reasoning（delta/block）、usage、finish 都不算；单独的 block-start / tool-call-delta 也不算——
 * translateStream 正常结束时会为未闭合的 tool-call 补 block-end，所以真实 tool-call 不会漏判；
 * 只有 delta 没有 block-end 属于异常截断，按空响应重试更安全（也避免与 purge 的检测分歧）。
 */
export function isVisibleOutputChunk(chunk) {
  if (!chunk || typeof chunk !== "object") return false;
  if (chunk.type === "text-delta") return String(chunk.text || "").trim().length > 0;
  if (chunk.type === "tool-call") return true;
  if (chunk.type !== "block-end") return false;
  const block = chunk.block;
  if (!block || typeof block !== "object") return false;
  if (block.type === "text") return String(block.text || "").trim().length > 0;
  return block.type === "tool-call" || block.type === "image" || block.type === "file";
}

/**
 * 构造空响应错误：单账号/最终失败时保留 EMPTY_RESPONSE code 与 failure 快照（UI 显示与原 DSH 错误一致）；
 * 我们的 DSH policy retryableCodes 只有 MAGPIE_STREAM_RETRY，所以该终态错误不会被 DSH 再重试。
 * 预算未尽且已 yield 分片时，handleFailure → retryViaDsh 会把它改打 MAGPIE_STREAM_RETRY 交 DSH 整步重跑。
 */
export function emptyResponseError() {
  const error = new Error(EMPTY_RESPONSE_MESSAGE);
  try {
    error.code = EMPTY_RESPONSE_CODE;
    error.failure = Object.freeze({ message: EMPTY_RESPONSE_MESSAGE, code: EMPTY_RESPONSE_CODE });
  } catch (_) { /* 打标失败按普通错误抛出，不影响原错误 */ }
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

function routingFlags(route) {
  const multi = Array.isArray(route.accounts) && route.accounts.length > 1;
  return {
    rotating: route.routing === "rotate" && multi,
    draining: route.routing === "drain" && multi,
    quota: route.routing === "quota" && multi,
  };
}

/** 沿用既有 rotating / draining / quota / order 的选号与候选顺序（新链只在第一次尝试算一次）。 */
function pickCandidates(service, route, options, flags) {
  const aux = options.purpose !== undefined && options.purpose !== null && options.purpose !== "";
  const picked = flags.rotating
    ? ((aux ? (service.currentRotatingAccount(route, options) || service.rotatingPool(route)[0]) : service.pickRotatingAccount(route, options)))
    : flags.draining ? service.pickDrainAccount(route, options)
    : flags.quota ? service.pickQuotaAccount(route, options)
    : route.account;
  const candidates = flags.rotating ? service.rotatingCandidates(route, picked)
    : flags.draining ? service.drainCandidates(route, picked)
    : flags.quota ? service.quotaCandidates(route, picked)
    : [route.account];
  return Array.isArray(candidates) && candidates.length > 0 ? candidates : [route.account];
}

function isAborted(error, signal) {
  return !!(signal && signal.aborted) || !!(error && (error.name === "AbortError" || error.code === "ABORTED"));
}

function errorText(error, max = 800) {
  return String(error && error.message ? error.message : error).slice(0, max);
}

function errorDetail(error) {
  const base = errorText(error, 240);
  const extra = [];
  if (error && error.name && error.name !== "Error" && base.indexOf(error.name) < 0) extra.push(String(error.name));
  if (error && error.code && error.code !== MAGPIE_LOADER_RETRY_CODE && base.indexOf(String(error.code)) < 0) extra.push(String(error.code));
  if (error && error.causeCode) extra.push(String(error.causeCode));
  return base + (extra.length ? "（" + extra.join(" / ") + "）" : "");
}

function exhaustedOrOriginal(attempts, error) {
  return attempts.length > 1 ? exhaustedError(attempts, error) : error;
}

/**
 * 把一次模型请求转成 Magpie 上游 fetch 流，并负责 cuckoo 侧的重试/账号切换。
 *
 * 计数语义（见 docs/requirements/261229-8m2k4p-magpie-stream-retry.md）：
 * - 每个候选账号独立预算：初始尝试 1 次 + 最多重试 5 次 = 6 次尝试；第 6 次失败后切下一个候选账号，
 *   新账号重新获得 5 次重试预算；全部候选耗尽后按现状抛 exhaustedError（多账号）或原错误（单账号）。
 * - 加载器生命周期错误重试同样占当前账号预算，但耗尽后直接抛加载器错误、不换号（所有账号共用同一加载器）。
 * - 429/402/余额不足：保持既有语义，立即休息 30 分钟并换号，不重试；5xx：同账号重试 5 次后再休息并换号；
 *  其它 4xx/3xx 与上下文超限：保持现状直接抛（上下文超限交 compaction），不换号。
 * - 未向 DSH yield 任何分片前的失败（含 5xx、网络/插件异常、terminated、head 前加载器错误）：在本次调用内重试/切号。
 * - 已 yield 过分片后的流式中途失败：不能在本生成器内重新 yield，保留 cuckoo 链状态并抛 MAGPIE_STREAM_RETRY，
 *   由 DSH llm-retry 整步重跑；重跑时按链状态继续同账号或切到下一个账号；预算耗尽时抛非重试错误让 DSH 停止。
 * - 防放大：DSH policy 的 maxRetries 只是「账号数 × 6 - 1」的安全上限，真实次数由 globalThis 链状态控制；
 *   链状态跨热重载的新模块图保留（不存 service/route 对象），成功/终止/取消时清理。
 *
 * @param {object} options DSH GenerateOptions
 * @param {object} hostCtx DSH host context
 * @param {object} [overrides] 仅单测用依赖注入（getService / getRoute / readyWait / retrySleep / now），生产调用不传。
 */
export async function* magpieGenerate(options, hostCtx, overrides = {}) {
  const getService = typeof overrides.getService === "function" ? overrides.getService : getMagpieService;
  const getRoute = typeof overrides.getRoute === "function" ? overrides.getRoute : magpieRoute;
  const readyWait = overrides.readyWait || {};
  const retrySleep = typeof overrides.retrySleep === "function"
    ? overrides.retrySleep
    : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const chainNow = typeof overrides.now === "function" ? overrides.now : Date.now;
  // 热重载期间旧代被 dispose、snapshot 清空，新一代要重新 spawn/load/rebuild 才 ready（实测 ~14s）。
  // 每次尝试（含 DSH 整步重试）发出请求前都有上限地等新一代就绪；正常请求首轮即过。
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
  // 图片收集一次性完成（与账号无关）；失败直接抛，不进入重试链。
  const images = await collectImages(hostCtx, options);
  // 链状态挂在 globalThis 上：DSH 整步重试的新一次 stream 调用、以及热重载后的新一代模块图都读同一条链。
  const chain = acquireRetryChain(options, chainNow());
  let keepChain = false;
  try {
    const retryViaDsh = (error) => {
      // 已向 DSH yield 过分片：保留链状态并打上唯一可重试 code，让 DSH 在 agent/request-finish 上整步重跑
      // （失败尝试只记 assistant/attempt，UI 收到 llm/retry 重置半截输出；见 docs/requirements/261229-8m2k4p-magpie-stream-retry.md）。
      keepChain = true;
      saveRetryChain(chain, chainNow());
      return tagStreamRetryError(error);
    };
    const retryInternal = async (error, stage) => {
      const delay = internalRetryDelayMs(chain.attemptsOnAccount);
      log("magpie", "账号 " + shortAccount(chain.account || "?") + " " + stage + "失败（" + errorDetail(error) + "），重试 " + chain.attemptsOnAccount + "/" + MAGPIE_RETRY_MAX + "（" + delay + "ms 后）");
      await retrySleep(delay);
    };
    // 加载器生命周期错误：所有账号共用同一加载器，换号无意义；同账号重试 5 次后直接按加载器错误终止。
    const handleLoaderFailure = async (error, { yielded, stage }) => {
      if (isAborted(error, options.signal)) return { action: "throw", error };
      const tagged = tagLoaderLifecycleError(error) || error;
      if (chain.attemptsOnAccount < MAGPIE_ATTEMPTS_PER_ACCOUNT) {
        if (yielded) {
          log("magpie", "账号 " + shortAccount(chain.account || "?") + " 流式输出被加载器生命周期错误打断（" + errorDetail(tagged) + "），交给 DSH 整步重试");
          return { action: "throw", error: retryViaDsh(tagged) };
        }
        await retryInternal(tagged, stage);
        return { action: "continue" };
      }
      log("magpie", "账号 " + shortAccount(chain.account || "?") + " 连续 " + chain.attemptsOnAccount + " 次加载器生命周期错误（" + errorDetail(tagged) + "），不再重试/不换号");
      return { action: "throw", error: tagged };
    };

    for (;;) {
      // 1) 每次尝试前等待新一代 service 就绪（旧代/半成品不复用；同代 host 崩溃由 retry.js 触发 refresh）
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
        // 就绪等待超时算一次加载器失败尝试，计入当前账号预算（还没选过账号时计入首个账号）
        chain.attemptsOnAccount += 1;
        saveRetryChain(chain, chainNow());
        const outcome = await handleLoaderFailure(notReadyError(options.provider, ready), { yielded: false, stage: "等待服务就绪" });
        if (outcome.action === "continue") continue;
        throw outcome.error;
      }
      const service = ready.service;
      const route = ready.route;
      // 2) 候选账号/当前账号：新链按既有规则选号；续跑沿用链里的候选顺序并对齐新一代 route 的账号列表
      if (!Array.isArray(chain.candidates) || chain.candidates.length === 0) {
        chain.candidates = pickCandidates(service, route, options, routingFlags(route));
        chain.index = 0;
        chain.account = chain.candidates[0];
        // 注意：不重置 attemptsOnAccount——首次就绪前的等待失败已计入首个账号预算
      } else {
        reconcileRetryChain(chain, route);
      }
      // 3) 本次实际请求计入当前账号预算：初始 1 次 + 最多 5 次重试 = 6 次尝试
      chain.attemptsOnAccount += 1;
      saveRetryChain(chain, chainNow());
      const account = chain.account;
      const flags = routingFlags(route);
      const aux = options.purpose !== undefined && options.purpose !== null && options.purpose !== "";
      // 记下这个会话正在用哪个 magpie provider（左侧账号卡片据此显示；失败也记）
      service.noteSessionUse(route, options);
      const model = (route.models || []).find((m) => m.id === options.model) || {
        id: options.model, name: options.model, apiId: options.model, npm: route.npm || "@ai-sdk/openai-compatible", url: "",
        contextWindow: undefined, maxOutput: undefined, efforts: [], inputModalities: ["text"],
      };
      const protocol = protocolForNpm(model.npm || route.npm);
      const body = encodeRequest(protocol, options, model, images);
      const payload = Buffer.from(JSON.stringify(body), "utf8").toString("base64");
      let yielded = false;
      // 在途计数：覆盖成功、失败、取消与流中断；选号据此优先挑空闲账号（尽量不并发）。
      service.beginAccountUse(route.providerId, account);
      // 当前尝试的失败裁决：{ action:"continue" }（未 yield，内部重试/换号）或 { action:"throw", error }。
      const handleFailure = async ({ error, kind, yielded: didYield, stage, status }) => {
        if (isAborted(error, options.signal)) return { action: "throw", error };
        if (error && error.code === "CONTEXT_WINDOW_EXCEEDED") return { action: "throw", error };
        if (kind === "httpOther") {
          // 非 429/402/5xx 的 HTTP 状态（4xx/3xx）：请求本身的问题，保持现状直接抛；
          // 若已是最后一个候选且前面有账号耗尽，沿用既有 exhaustedError 聚合。
          const final = !hasNextCandidate(chain) && chain.attempts.length > 1 ? exhaustedError(chain.attempts, error) : error;
          return { action: "throw", error: final };
        }
        const moveOn = (restUntil) => {
          if (restUntil) {
            service.restRotatingAccount(route, account, restUntil, { status, error: errorText(error) });
            chain.attempts.push({ account, status, until: restUntil, error: errorText(error) });
          } else {
            chain.attempts.push({ account, status: 0, until: 0, error: errorText(error) });
          }
          if (!hasNextCandidate(chain)) return { action: "throw", error: exhaustedOrOriginal(chain.attempts, error) };
          const from = account;
          chain.index += 1;
          chain.account = chain.candidates[chain.index];
          chain.attemptsOnAccount = 0;
          saveRetryChain(chain, chainNow());
          log("magpie", "账号 " + shortAccount(from) + " 已失败 " + MAGPIE_ATTEMPTS_PER_ACCOUNT + " 次（" + errorDetail(error) + "），切换下一个账号 " + shortAccount(chain.account));
          if (didYield) return { action: "throw", error: retryViaDsh(error) };
          return { action: "continue" };
        };
        if (kind === "quota") {
          // 429 限流 / 402 额度不足 / 429 余额不足措辞：保持既有语义，立即休息 30 分钟并换下一个账号，不在同一账号上重试。
          return moveOn(Date.now() + REST_MS);
        }
        if (kind === "http5xx") {
          // 5xx：同一账号重试 5 次（共 6 次尝试）仍失败 → 休息 30 分钟并切换下一个账号。
          if (chain.attemptsOnAccount < MAGPIE_ATTEMPTS_PER_ACCOUNT) {
            await retryInternal(error, stage);
            return { action: "continue" };
          }
          return moveOn(Date.now() + REST_MS);
        }
        // kind === "transport"：网络/插件异常/terminated/流式上游 in-band 错误等
        if (chain.attemptsOnAccount < MAGPIE_ATTEMPTS_PER_ACCOUNT) {
          if (didYield) return { action: "throw", error: retryViaDsh(error) };
          await retryInternal(error, stage);
          return { action: "continue" };
        }
        // 账号预算耗尽：记 status 0（请求异常），切下一个账号；已 yield 则交 DSH 整步重跑，未 yield 则内部继续。
        return moveOn(0);
      };

      try {
        let iterator;
        let head;
        try {
          const stream = service.host.fetchStream({
            provider: route.providerId,
            account,
            model: model.apiId || options.model,
            npm: model.npm || route.npm || "",
            protocol,
            // 模型级 api.url（如 WorkBuddy 的 Claude 模型走 /v1、普通模型走 /v2）必须传给插件 fetch；
            // loader-host 在 loader 没给 baseURL 时用 params.modelUrl 决定端点，否则回退到 provider.api 会打错路径。
            modelUrl: model.url || "",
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
          // 首包（head）之前失败：加载器生命周期错误走加载器预算；其余网络/插件异常/响应格式错误按 transport 预算重试/换号。
          const loaderError = error && error.code === MAGPIE_LOADER_RETRY_CODE
            ? error
            : (isLoaderLifecycleError(error, options.signal) ? tagLoaderLifecycleError(error) : null);
          const outcome = loaderError
            ? await handleLoaderFailure(loaderError, { yielded: false, stage: "首次请求" })
            : await handleFailure({ error, kind: "transport", yielded: false, stage: "首次请求" });
          if (outcome.action === "continue") continue;
          throw outcome.error;
        }
        if (head.status < 200 || head.status >= 300) {
          const pieces = [];
          let bodyReadError = null;
          try {
            for (;;) {
              const next = await iterator.next();
              if (next.done) break;
              if (next.value && next.value.type === "chunk") pieces.push(next.value.data);
            }
          } catch (error) {
            bodyReadError = error;
          }
          if (bodyReadError) {
            // 读错误正文时加载器被热重载停掉：按加载器生命周期错误处理（未 yield，安全重试）；
            // 其它读错误正文失败仍按原逻辑忽略，不影响后面的 HTTP 错误判断。
            const loaderError = bodyReadError.code === MAGPIE_LOADER_RETRY_CODE
              ? bodyReadError
              : (isLoaderLifecycleError(bodyReadError, options.signal) ? tagLoaderLifecycleError(bodyReadError) : null);
            if (loaderError) {
              const outcome = await handleLoaderFailure(loaderError, { yielded: false, stage: "读取错误正文" });
              if (outcome.action === "continue") continue;
              throw outcome.error;
            }
          }
          const text = Buffer.concat(pieces).toString("utf8").slice(0, 4000);
          let message = "上游 HTTP " + head.status;
          try {
            const parsed = JSON.parse(text);
            const detail = (parsed && parsed.error && (parsed.error.message || parsed.error.type)) || (parsed && (parsed.message || parsed.detail)) || text;
            message += "：" + String(detail).slice(0, 600);
          } catch (_) { if (text) message += "：" + text.slice(0, 600); }
          let httpError = new Error(message);
          // 上下文超限：打上 DSH 认识的失败码，交给 compaction-basic 自动压缩后重试（不要对 400 做账号重试）。
          httpError = asContextOverflow(httpError, head.status, text);
          if (httpError.code === "CONTEXT_WINDOW_EXCEEDED") throw httpError;
          // 上下文超限不是账号问题：即使前面有账号 429/5xx，也要把带 CONTEXT_WINDOW_EXCEEDED 码的原错误交给 DSH 自动压缩，
          // 不能被聚合错误包成普通 Error 丢掉失败码。
          const broke = head.status === 402 || (head.status === 429 && BROKE_WORDS.test(text));
          const kind = head.status === 429 || head.status === 402 || broke ? "quota" : head.status >= 500 ? "http5xx" : "httpOther";
          const outcome = await handleFailure({ error: httpError, kind, yielded: false, stage: "上游 HTTP " + head.status, status: head.status });
          if (outcome.action === "continue") continue;
          throw outcome.error;
        }
        if (flags.rotating && !aux) service.noteRotatingAccount(route, account, options);
        // 「用尽再换」：成功回答的账号成为当前账号（429 换号成功后，指针跟着新账号走；热重载/重启后仍接着用）
        if (flags.draining) service.noteDrainAccount(route, account);
        // 额度轮询：记下最近一次实际回答的账号，管理页「当前：xxx」用；不落盘（重置时间变化后自然换号）。
        if (flags.quota) service.noteQuotaAccount(route, account);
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
              if (isLoaderLifecycleError(error, options.signal)) throw tagLoaderLifecycleError(error);
              throw error;
            }
            if (next.done) return;
            if (next.value && next.value.type === "chunk") yield next.value.data;
          }
        })();
        // 空响应检测：finish 先暂存，等确认有可见输出后再 yield；避免先 emit finish stop、
        // 随后又抛 EMPTY_RESPONSE/MAGPIE_STREAM_RETRY 造成同一 attempt 出现两个 finish（破坏流协议/被 DSH 误判）。
        let finishChunk = null;
        let finishKind = null;
        let hasVisibleOutput = false;
        try {
          for await (const chunk of translateStream(protocol, chunks)) {
            if (chunk && chunk.type === "usage" && chunk.usage) {
              recordUsageLedger({ provider: route.providerId, account, model: options.model, usage: chunk.usage });
            }
            if (chunk && chunk.type === "finish") {
              finishChunk = chunk;
              finishKind = chunk.reason && chunk.reason.kind ? chunk.reason.kind : "stop";
              continue;
            }
            if (isVisibleOutputChunk(chunk)) hasVisibleOutput = true;
            yielded = true;
            yield chunk;
          }
        } catch (error) {
          // 200 之后的流式阶段失败：加载器生命周期错误（chunks 已打标）走加载器预算；上下文超限保持现状交 compaction；
          // 其余（terminated/网络/上游 in-band 错误等）走 transport 预算；已 yield 时通过 MAGPIE_STREAM_RETRY 交 DSH 整步重跑。
          let failure = error;
          if (isAborted(failure, options.signal)) throw failure;
          if (failure && failure.code === MAGPIE_LOADER_RETRY_CODE) {
            const outcome = await handleLoaderFailure(failure, { yielded, stage: "流式输出" });
            if (outcome.action === "continue") continue;
            throw outcome.error;
          }
          failure = asContextOverflow(failure, undefined, failure && failure.message);
          if (failure && failure.code === "CONTEXT_WINDOW_EXCEEDED") throw failure;
          const outcome = await handleFailure({ error: failure, kind: "transport", yielded, stage: "流式输出" });
          if (outcome.action === "continue") continue;
          throw outcome.error;
        }
        // 流正常结束：没有可见正文且没有 tool-call（reasoning/usage 不算）且不是 max-tokens 截断 → 空响应失败。
        // 与 dsh-purge-community requireResponseOutput 的条件对齐（见 docs/requirements/261229-emp2rsp-magpie-empty-response-retry.md）。
        const effectiveFinishKind = finishKind || "stop";
        const signalAborted = !!(options.signal && options.signal.aborted);
        if (!hasVisibleOutput && effectiveFinishKind !== "max-tokens" && !signalAborted) {
          // 走 transport 失败路径：已 yield 过分片（如只有 reasoning）→ 保留链并抛 MAGPIE_STREAM_RETRY 交 DSH 整步重跑；
          // 未 yield 过（上游直接空 stop）→ 内部重试；第 6 次失败换下一账号；全耗尽时单账号保留 EMPTY_RESPONSE 原错误。
          const outcome = await handleFailure({ error: emptyResponseError(), kind: "transport", yielded, stage: "空响应" });
          if (outcome.action === "continue") continue;
          throw outcome.error;
        }
        yielded = true;
        yield finishChunk || { type: "finish", reason: { kind: "stop" } };
        // 流完整结束：成功，finally 清理链状态
        return;
      } finally {
        service.endAccountUse(route.providerId, account);
      }
    }
  } finally {
    // 只有「已 yield、交 DSH 整步重跑」时保留链状态；成功、终止、取消、生成器被消费者提前关闭都清理。
    if (!keepChain) clearRetryChain(chain.key);
  }
}

function hasNextCandidate(chain) {
  return Array.isArray(chain.candidates) && chain.index + 1 < chain.candidates.length;
}
