import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function curlBin() {
  return process.platform === "win32" ? "curl.exe" : "curl";
}

/**
 * Bodies bigger than this are staged in a temp file instead of being passed
 * inline. A Windows command line is capped at 32767 characters, and a chat
 * request body is the replayed prompt - the system prompt alone is tens of
 * KB - so passing it inline makes curl fail to start with "spawn ENAMETOOLONG".
 */
const INLINE_BODY_LIMIT = 4096;

/**
 * Turn a request body into the curl args that carry it, plus a cleanup that
 * removes a temp file when one was written. Returns an empty arg list for a
 * body-less request.
 */
export function stageBody(body) {
  if (body === undefined || body === null) return { args: [], cleanup: () => {} };
  const text = typeof body === "string" ? body : JSON.stringify(body);
  if (text.length <= INLINE_BODY_LIMIT) {
    return { args: ["--data-binary", text], cleanup: () => {} };
  }
  const file = path.join(os.tmpdir(), "cuckoo-http-" + process.pid + "-" + Date.now() + ".body");
  fs.writeFileSync(file, text, "utf8");
  return {
    args: ["--data-binary", "@" + file],
    cleanup: () => { try { fs.unlinkSync(file); } catch (_) { /* already gone */ } },
  };
}

/**
 * One HTTP exchange. Without a proxy it uses fetch; with one it shells out to
 * curl, because Node's fetch has no cross-version proxy dispatcher built in.
 * Returns { status, text } and never throws on non-2xx.
 */
export async function httpText(method, url, headers, body, options) {
  const opts = options || {};
  const timeoutMs = opts.timeoutMs && opts.timeoutMs > 0 ? opts.timeoutMs : 30000;
  const proxy = opts.proxy || "";
  if (proxy.length === 0) {
    const init = { method, headers: headers || {}, signal: AbortSignal.timeout(timeoutMs) };
    if (body !== undefined) init.body = body;
    let res;
    try {
      res = await fetch(url, init);
    } catch (error) {
      const cause = error && error.cause ? (error.cause.code || error.cause.message || String(error.cause)) : "";
      throw new Error("请求失败 " + url + (cause.length > 0 ? "：" + cause : "") + "（" + String(error && error.message ? error.message : error) + "）");
    }
    return { status: res.status, text: await res.text() };
  }
  const args = [
    "-s", "-S", "-X", method,
    "--max-time", String(Math.ceil(timeoutMs / 1000)),
    "--proxy", proxy,
    "-w", "\n%{http_code}",
  ];
  for (const [k, v] of Object.entries(headers || {})) args.push("-H", k + ": " + v);
  const staged = stageBody(body);
  args.push(...staged.args);
  args.push(url);

  const result = await new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(curlBin(), args, { windowsHide: true });
    } catch (error) {
      staged.cleanup();
      reject(new Error("curl 启动失败（代理 " + proxy + "）：" + String(error && error.message ? error.message : error)));
      return;
    }
    const out = [];
    const err = [];
    child.stdout.on("data", (c) => out.push(c));
    child.stderr.on("data", (c) => err.push(c));
    child.on("error", (error) => {
      staged.cleanup();
      reject(new Error("curl 启动失败（代理 " + proxy + "）：" + String(error && error.message ? error.message : error)));
    });
    child.on("close", () => {
      staged.cleanup();
      resolve({ text: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") });
    });
  });
  const cut = result.text.lastIndexOf("\n");
  const status = Number(result.text.slice(cut + 1)) || 0;
  const text = cut >= 0 ? result.text.slice(0, cut) : result.text;
  if (status === 0) throw new Error("curl 请求失败：" + String(result.stderr || "无输出").slice(0, 200));
  return { status, text };
}
