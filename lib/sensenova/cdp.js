/** 最小 CDP 客户端：连到本地 Chrome 的调试端口，在页面里求值。 */
const PAGE_TIMEOUT_MS = 15000;

export async function listTargets(port) {
  const res = await fetch("http://127.0.0.1:" + port + "/json/list", { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error("CDP 列表失败：HTTP " + res.status);
  return res.json();
}

export async function pickPage(port, urlPrefix, timeoutMs) {
  const until = Date.now() + (timeoutMs || PAGE_TIMEOUT_MS);
  while (Date.now() < until) {
    try {
      const targets = await listTargets(port);
      const page = targets.find((t) => t.type === "page" && String(t.url || "").includes(urlPrefix));
      if (page && page.webSocketDebuggerUrl) return page;
    } catch (_) { /* 还没起来 */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("没找到目标页面：" + urlPrefix);
}

export async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", () => resolve(), { once: true });
    ws.addEventListener("error", () => reject(new Error("CDP 连接失败")), { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  ws.addEventListener("message", (event) => {
    let msg = null;
    try { msg = JSON.parse(String(event.data)); } catch (_) { return; }
    if (!msg || msg.id === undefined) return;
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (msg.error) entry.reject(new Error(msg.error.message || "CDP 调用失败"));
    else entry.resolve(msg.result);
  });
  return {
    ws,
    call(method, params) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params: params || {} }));
        setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error("CDP 超时：" + method)); } }, 20000);
      });
    },
    async eval(expression) {
      const out = await this.call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (out && out.exceptionDetails) throw new Error(out.exceptionDetails.text || "页面求值失败");
      return out && out.result ? out.result.value : null;
    },
    close() { try { ws.close(); } catch (_) { /* ignore */ } },
  };
}

export async function withPage(port, urlPrefix, fn) {
  const page = await pickPage(port, urlPrefix);
  const client = await connect(page.webSocketDebuggerUrl);
  try { return await fn(client); } finally { client.close(); }
}
