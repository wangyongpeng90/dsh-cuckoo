/**
 * Cuko API v1 client: a stateful provider protocol over SSE.
 *
 * Only two calls matter: GET /v1/models for the catalog and
 * POST /v1/responses for one turn. The provider keeps the conversation, so a
 * follow-up sends only the new input plus the providerSessionId it handed back.
 */

function joinUrl(baseUrl, suffix) {
  const base = String(baseUrl || "").replace(/\/+$/, "");
  return base + suffix;
}

/**
 * fetch() rejections carry the reason on `cause`; wrap them so a failed call
 * names the URL and the cause instead of surfacing only "fetch failed".
 */
async function request(url, init) {
  try {
    return await fetch(url, init);
  } catch (error) {
    const cause = error && error.cause ? (error.cause.code || error.cause.message || String(error.cause)) : "";
    const detail = cause.length > 0 ? "：" + cause : "";
    const reason = String(error && error.message ? error.message : error);
    throw new Error("请求失败 " + url + detail + "（" + reason + "）");
  }
}

function headersOf(token) {
  const headers = { Accept: "text/event-stream", "Content-Type": "application/json" };
  const value = String(token || "");
  if (value.length > 0) headers.Authorization = "Bearer " + value;
  return headers;
}

export async function fetchModels(baseUrl, token, timeoutMs) {
  const res = await request(joinUrl(baseUrl, "/v1/models"), {
    method: "GET",
    headers: Object.assign({ Accept: "application/json" }, token ? { Authorization: "Bearer " + token } : {}),
    signal: AbortSignal.timeout(timeoutMs && timeoutMs > 0 ? timeoutMs : 15000),
  });
  const text = await res.text();
  if (res.status < 200 || res.status >= 300) {
    throw new Error("GET /v1/models -> HTTP " + res.status + ": " + String(text).slice(0, 200));
  }
  let body = null;
  try { body = JSON.parse(text); } catch { body = null; }
  const items = body && Array.isArray(body.data) ? body.data : [];
  return items
    .filter((m) => m && typeof m.id === "string")
    .map((m) => {
      const window = m.contextWindow === undefined ? m.context_window : m.contextWindow;
      return {
        id: m.id,
        name: typeof m.name === "string" && m.name.length > 0 ? m.name : m.id,
        ...Number.isInteger(window) && window > 0 ? { contextWindow: window } : {},
      };
    });
}

function parseEvent(raw) {
  const lines = String(raw).split(/\r?\n/);
  let event = "message";
  const dataLines = [];
  for (const line of lines) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
  }
  if (dataLines.length === 0) return null;
  const text = dataLines.join("\n");
  let data = null;
  try { data = JSON.parse(text); } catch { data = { output: [text] }; }
  return { type: event, data };
}

/**
 * Stream one turn. Yields { type: 'message' | 'done' | 'error', data }.
 * The caller owns cancellation through options.signal.
 */
export async function* streamTurn(options) {
  const res = await request(joinUrl(options.baseUrl, "/v1/responses"), {
    method: "POST",
    headers: headersOf(options.token),
    body: JSON.stringify(options.body),
    signal: options.signal,
  });
  if (res.status < 200 || res.status >= 300) {
    const text = await res.text();
    throw new Error("POST /v1/responses -> HTTP " + res.status + ": " + String(text).slice(0, 300));
  }
  if (!res.body) throw new Error("Cuko API 没有返回响应体");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      buffer += decoder.decode(next.value, { stream: true });
      let cut = buffer.indexOf("\n\n");
      while (cut >= 0) {
        const raw = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        const event = parseEvent(raw);
        if (event) yield event;
        cut = buffer.indexOf("\n\n");
      }
    }
    const tail = parseEvent(buffer);
    if (tail) yield tail;
  } finally {
    try { await reader.cancel(); } catch { /* already closed */ }
  }
}

export async function pingGateway(baseUrl, token) {
  const models = await fetchModels(baseUrl, token, 10000);
  return { ok: true, count: models.length, first: models[0] || null };
}
