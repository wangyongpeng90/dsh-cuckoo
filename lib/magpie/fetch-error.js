/**
 * 加载器子进程 fetch 异常的结构化事实与父进程还原。
 *
 * 背景（见 docs/requirements/261229-8m2k4p-magpie-stream-retry.md）：
 * 200 之后流式中途断流时，undici 会抛 TypeError("terminated")，真正原因是 error.cause.code = UND_ERR_SOCKET。
 * 旧实现只把 message 回传父进程，丢了 causeCode 与「是否已经发过 head / HTTP status」，父进程无法区分
 * 首包前失败与流式中途失败。这里把可序列化事实统一成 plain object，loader-host 回传、host.js 还原成 Error，
 * generate.js 据此决定重试/换号（并保留原 message 给用户与日志）。
 */

const FACT_KEYS = ["name", "code", "causeCode", "causeMessage", "status", "hasHead", "phase"];

/**
 * 把一个 fetch 异常 + 已发 head 状态（null 表示尚未发 head）转成可 JSON 序列化的事实。
 * headStatus 由 fetchOne 在 send head 之前记录：非 null 即说明已经向父进程发过 head，属于 200 之后的流式阶段。
 */
export function fetchErrorFacts(error, headStatus = null) {
  const message = String(error && error.message ? error.message : error);
  const facts = { message };
  if (error && typeof error === "object") {
    if (typeof error.name === "string" && error.name && error.name !== "Error") facts.name = error.name;
    if (error.code !== undefined && error.code !== null) facts.code = String(error.code);
    const cause = error.cause;
    if (cause && typeof cause === "object") {
      if (cause.code !== undefined && cause.code !== null) facts.causeCode = String(cause.code);
      if (typeof cause.message === "string" && cause.message) facts.causeMessage = cause.message.slice(0, 300);
    } else if (typeof cause === "string" && cause) {
      facts.causeMessage = cause.slice(0, 300);
    }
  }
  if (headStatus !== null && headStatus !== undefined) {
    facts.hasHead = true;
    facts.status = Number(headStatus);
    facts.phase = "stream";
  } else {
    facts.hasHead = false;
    facts.phase = "request";
  }
  return facts;
}

/**
 * 父进程把 loader-host 回传的 error 对象还原成 Error：message 保持原样，附带 code/causeCode/status/hasHead/phase。
 * 这些字段是普通 own property，generate.js 与测试可直接读取；不依赖跨进程的 cause 链。
 */
export function errorFromFacts(facts, fallbackMessage = "fetch 失败") {
  const info = facts && typeof facts === "object" ? facts : {};
  const message = typeof info.message === "string" && info.message.length > 0 ? info.message : fallbackMessage;
  const error = new Error(message);
  for (const key of FACT_KEYS) {
    if (info[key] !== undefined) {
      try { error[key] = info[key]; } catch (_) { /* 字段写入失败不影响原错误 */ }
    }
  }
  return error;
}

/**
 * 把 Error 序列化成 loader-host → host.js 的 { message, ... } error payload。
 * 用于 fetchOne 抛出的结构化错误；控制面 handle() 的异常也可复用（没有额外字段时只有 message）。
 */
export function errorPayload(error) {
  const payload = { message: String(error && error.message ? error.message : error) };
  if (error && typeof error === "object") {
    for (const key of FACT_KEYS) {
      if (error[key] === undefined) continue;
      if (key === "name" && (error[key] === "" || error[key] === "Error")) continue;
      payload[key] = error[key];
    }
  }
  return payload;
}

/** 诊断用：判断是否 undici/网络断流（terminated、UND_ERR_SOCKET、other side closed 等）。 */
export function isTerminatedError(error) {
  if (!error || typeof error !== "object") return false;
  const text = [error.message, error.code, error.causeCode, error.causeMessage].filter(Boolean).join(" ");
  return /(?:^|\b)terminated\b/i.test(text) || /UND_ERR_SOCKET|UND_ERR_CLOSED|other side closed|socket hang up/i.test(text);
}
