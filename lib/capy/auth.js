import { CLERK_FAPI, WEB_ORIGIN } from "./config.js";
import { proxyUrl } from "../settings.js";
import { httpText } from "../net.js";

/**
 * Exchange the long lived Clerk client token for a short lived session JWT.
 *
 * The __client cookie is not an API credential: calling api.capy.ai with it
 * returns 401. The JWT must come from the session endpoint, with Origin set,
 * or it is minted without the azp claim and is rejected as well.
 */
export async function mintSessionToken(account) {
  const url = CLERK_FAPI + "/v1/client/sessions/" + encodeURIComponent(account.sessionId) + "/tokens";
  const res = await httpText("POST", url, {
    Cookie: "__client=" + account.clientToken,
    Origin: WEB_ORIGIN,
    "Content-Type": "application/json",
    Accept: "application/json",
  }, "{}", { timeoutMs: 30000, proxy: proxyUrl() });
  if (res.status < 200 || res.status >= 300) {
    throw new Error("Clerk 换 token 失败: HTTP " + res.status + " " + String(res.text).slice(0, 200));
  }
  let body;
  try { body = JSON.parse(res.text); } catch { body = null; }
  const jwt = body && (body.jwt || body.token);
  if (typeof jwt !== "string" || jwt.length === 0) throw new Error("Clerk 没有返回 jwt");
  return jwt;
}
