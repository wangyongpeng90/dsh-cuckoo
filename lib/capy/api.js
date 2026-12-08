import { API_ORIGIN, APP_BASE, WEB_ORIGIN, CLIENT_FEATURES, CLIENT_ID } from "./config.js";
import { proxyUrl } from "../settings.js";
import { httpText } from "../net.js";

/** One authenticated call against api.capy.ai/app. */
export async function callApp(jwt, method, pathName, body, timeoutMs) {
  const headers = {
    Authorization: "Bearer " + jwt,
    Accept: "application/json",
    "Content-Type": "application/json",
    Origin: WEB_ORIGIN,
    "x-capy-client-features": CLIENT_FEATURES,
    "x-capy-client-surface": "web",
    "x-capy-client-id": CLIENT_ID,
    "x-capy-client-timezone": "Asia/Shanghai",
  };
  const res = await httpText(
    method,
    API_ORIGIN + APP_BASE + pathName,
    headers,
    body === undefined ? undefined : JSON.stringify(body),
    { timeoutMs: timeoutMs && timeoutMs > 0 ? timeoutMs : 30000, proxy: proxyUrl() },
  );
  let parsed;
  try { parsed = res.text.length === 0 ? undefined : JSON.parse(res.text); } catch { parsed = res.text; }
  if (res.status < 200 || res.status >= 300) {
    throw new Error(method + " " + pathName + " -> HTTP " + res.status + ": " + String(res.text).slice(0, 240));
  }
  return parsed;
}
