import { spawn } from "node:child_process";

function curlBin() {
  return process.platform === "win32" ? "curl.exe" : "curl";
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
    const res = await fetch(url, init);
    return { status: res.status, text: await res.text() };
  }
  const args = [
    "-s", "-S", "-X", method,
    "--max-time", String(Math.ceil(timeoutMs / 1000)),
    "--proxy", proxy,
    "-w", "\n%{http_code}",
  ];
  for (const [k, v] of Object.entries(headers || {})) args.push("-H", k + ": " + v);
  if (body !== undefined) args.push("--data-binary", body);
  args.push(url);
  const result = await new Promise((resolve, reject) => {
    const child = spawn(curlBin(), args, { windowsHide: true });
    const out = [];
    const err = [];
    child.stdout.on("data", (c) => out.push(c));
    child.stderr.on("data", (c) => err.push(c));
    child.on("error", reject);
    child.on("close", () => resolve({ text: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") }));
  });
  const cut = result.text.lastIndexOf("\n");
  const status = Number(result.text.slice(cut + 1)) || 0;
  const text = cut >= 0 ? result.text.slice(0, cut) : result.text;
  if (status === 0) throw new Error("curl 请求失败：" + String(result.stderr || "无输出").slice(0, 200));
  return { status, text };
}
