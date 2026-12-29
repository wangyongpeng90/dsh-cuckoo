import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { mintSessionToken } from "./auth.js";
import { callApp } from "./api.js";
import { TUNNEL_URL, INVOKE_NOTICE } from "./config.js";
import { log } from "../store.js";

const require = createRequire(import.meta.url);

/**
 * Tunnel state lives on globalThis, not in module scope.
 *
 * The HMR watcher hot-reloads this plugin whenever a file under lib/ changes,
 * which re-evaluates the module. Module-scope state would be reset on every
 * reload: the live socket would be orphaned and a second socket would be opened
 * for the same device, and capy closes the duplicate - which is what makes the
 * device flap between offline and ready. Keeping the map process-global makes a
 * reload transparent: the new instance sees the socket is already ready and
 * does not start another one.
 */
const tunnels = globalThis.__cuckooTunnels || (globalThis.__cuckooTunnels = new Map());
/** Live sockets by userId, also global, so a reload cannot open a duplicate. */
const sockets = globalThis.__cuckooTunnelSockets || (globalThis.__cuckooTunnelSockets = new Map());
const tokenCache = new Map();

function accountsFile(dir) {
  return path.join(dir, "accounts.json");
}

export function readAccounts(dir) {
  try {
    const list = JSON.parse(fs.readFileSync(accountsFile(dir), "utf8"));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function writeAccounts(dir, list) {
  fs.mkdirSync(dir, { recursive: true });
  const file = accountsFile(dir);
  fs.writeFileSync(file, JSON.stringify(list, null, 2), "utf8");
  try { fs.chmodSync(file, 0o600); } catch { /* Windows ignores mode */ }
}

/** 61519@qq.com -> 61519qqcom; falls back to the last six characters of userId. */
export function aliasFromEmail(email, userId) {
  const base = String(email == null ? "" : email).toLowerCase().replace(/[^a-z0-9_-]/g, "");
  if (base.length >= 2) return base;
  return "acc-" + String(userId).replace(/[^a-zA-Z0-9]/g, "").slice(-6).toLowerCase();
}

function uniqueAlias(list, desired, userId) {
  const taken = new Set(list.filter((a) => a.userId !== userId && a.alias).map((a) => String(a.alias)));
  if (!taken.has(desired)) return desired;
  let n = 2;
  while (taken.has(desired + "-" + n)) n += 1;
  return desired + "-" + n;
}

/** One row per userId: logging in again updates the row and keeps its alias. */
export function upsertAccount(dir, record) {
  const list = readAccounts(dir);
  const i = list.findIndex((a) => a.userId === record.userId);
  const alias = (i >= 0 ? list[i].alias : "") || uniqueAlias(list, aliasFromEmail(record.email, record.userId), record.userId);
  if (i >= 0) list[i] = Object.assign({}, list[i], record, { alias, device: list[i].device || record.device });
  else list.push(Object.assign({}, record, { alias }));
  writeAccounts(dir, list);
}

export function updateAccount(dir, userId, patch) {
  const list = readAccounts(dir);
  const i = list.findIndex((a) => a.userId === userId);
  if (i < 0) return;
  list[i] = Object.assign({}, list[i], patch);
  writeAccounts(dir, list);
}

export function deleteAccount(dir, userId) {
  writeAccounts(dir, readAccounts(dir).filter((a) => a.userId !== userId));
  const entry = tunnels.get(userId);
  if (entry && entry.socket) {
    try { entry.socket.close(); } catch { /* already closed */ }
  }
  tunnels.delete(userId);
  tokenCache.delete(userId);
}

export function listAccounts(dir) {
  return readAccounts(dir).map((a) => {
    const t = tunnels.get(a.userId);
    return Object.assign({}, a, {
      tunnel: t && t.status ? t.status : "offline",
      tunnelDetail: (t && t.detail) || "",
    });
  });
}

/** Session JWTs live 60s; refresh at 45s. */
async function freshToken(account) {
  const hit = tokenCache.get(account.userId);
  if (hit && Date.now() - hit.at < 45000) return hit.jwt;
  const jwt = await mintSessionToken(account);
  tokenCache.set(account.userId, { jwt, at: Date.now() });
  return jwt;
}

export async function ensureOrgId(dir, account) {
  if (account.orgId) return account.orgId;
  const jwt = await freshToken(account);
  const orgs = await callApp(jwt, "GET", "/organizations");
  const orgId = Array.isArray(orgs) && orgs.length > 0 ? String(orgs[0].id) : null;
  if (orgId) updateAccount(dir, account.userId, { orgId });
  return orgId;
}

/** capy sends a user to onboarding while /app/me has an empty onboardedAt. */
export async function isOnboarded(account) {
  const jwt = await freshToken(account);
  const me = await callApp(jwt, "GET", "/me");
  return me && me.onboardedAt !== null && me.onboardedAt !== undefined;
}

/**
 * Device code flow: request a code, approve it with the account's own token,
 * then poll until the device record and token come back.
 */
export async function enrollDevice(jwt, orgId) {
  const hostname = os.hostname();
  const arch = process.arch === "x64" ? "x86_64" : process.arch;
  const start = await callApp(jwt, "POST", "/devices/code", { hostname, os: process.platform, arch });
  const userCode = start && start.userCode;
  const deviceCode = start && start.deviceCode;
  if (!userCode || !deviceCode) throw new Error("设备码申请失败");
  await callApp(jwt, "POST", "/orgs/" + orgId + "/devices/code/approve", { userCode, name: hostname });
  const interval = Number(start.pollIntervalSeconds) > 0 ? Number(start.pollIntervalSeconds) : 5;
  for (let i = 0; i < 40; i += 1) {
    const poll = await callApp(jwt, "POST", "/devices/code/poll", { deviceCode });
    const status = poll && poll.status;
    if (status === "approved") {
      const enrolled = poll.enrolled || poll;
      const device = enrolled.device || {};
      const deviceId = device.id || enrolled.deviceId;
      const token = enrolled.token;
      if (!deviceId || !token) throw new Error("设备注册返回缺少 id 或 token");
      return { deviceId: String(deviceId), name: hostname, token: String(token), enrolledAt: new Date().toISOString() };
    }
    if (status === "denied" || status === "expired") throw new Error("设备注册被拒绝或过期：" + status);
    await new Promise((r) => setTimeout(r, interval * 1000));
  }
  throw new Error("设备注册轮询超时");
}

function openSocket(url, headers) {
  const Ctor = globalThis.WebSocket;
  if (typeof Ctor === "function") return new Ctor(url, { headers });
  const ws = require("ws");
  const W = ws && (ws.WebSocket || ws);
  return new W(url, { headers });
}

/** Record the current tunnel status for one device. Exported for diagnostics. */
export function setTunnel(userId, status, detail) {
  const cur = tunnels.get(userId) || { status: "offline" };
  cur.status = status;
  cur.detail = detail || "";
  tunnels.set(userId, cur);
}

export function tunnelStatus(userId) {
  const t = tunnels.get(userId);
  return t && t.status ? t.status : "offline";
}

/**
 * Close a live socket this instance does not own.
 *
 * A hot-reloaded previous instance may still hold one. Leaving it in place keeps
 * the status stuck at error while capy still reports the device as connected, and
 * a new connection then gets displaced by the stale one.
 */
function takeOver(userId) {
  const live = sockets.get(userId);
  if (!live || live.closed) return;
  try { live.socket.close(1000, "takeover"); } catch { /* already gone */ }
  live.closed = true;
  sockets.delete(userId);
  log("tunnel", "接管上一实例的连接");
}

/**
 * Device tunnel: hello, wait for session-config, then ready.
 * Tool invocations are refused with the notice cuckoo-code uses, so the
 * server-side agent falls back to text and never executes anything here.
 *
 * Exactly one socket per device. A reconnect timer and a waitForTunnel call can
 * race; opening a second socket makes capy displace one of them, which closes the
 * socket we track and starts the device flapping between ready and error.
 */
export function startTunnel(userId, device) {
  const cur = tunnels.get(userId);
  if (cur && (cur.status === "connecting" || cur.status === "ready")) return;
  takeOver(userId);
  setTunnel(userId, "connecting");

  const streams = new Map();
  let attempt = 0;
  let stopped = false;
  let closeHandled = false;

  const connect = () => {
    if (stopped) return;
    // Never open a second socket while one is still live.
    const live = sockets.get(userId);
    if (live && !live.closed) return;
    closeHandled = false;
    setTunnel(userId, "connecting");

    let readyTimer = null;
    let socket;
    try {
      socket = openSocket(TUNNEL_URL, { Authorization: "Bearer " + device.token });
    } catch (e) {
      setTunnel(userId, "error", String(e && e.message ? e.message : e));
      return;
    }
    try { socket.binaryType = "arraybuffer"; } catch (_) { /* node ws */ }
    const entry = tunnels.get(userId);
    if (entry) entry.socket = socket;
    sockets.set(userId, { socket, closed: false });

    const send = (payload) => {
      try { socket.send(typeof payload === "string" ? payload : JSON.stringify(payload)); } catch (_) { /* closed */ }
    };

    const respond = (streamId) => {
      const reply = Buffer.from(JSON.stringify({ status: "failed", error: { code: "use_cuckoo_tools", message: INVOKE_NOTICE } }));
      send({ type: "response", streamId, status: 200, headers: { "content-type": "application/json" } });
      try {
        const head = Buffer.alloc(4);
        head.writeUInt32BE(streamId, 0);
        socket.send(Buffer.concat([head, reply]));
      } catch (_) { /* closed */ }
      send({ type: "close", streamId });
    };

    let helloSent = false;

    const sendHello = () => {
      if (helloSent) return;
      helloSent = true;
      log("tunnel", "已发 hello 设备=" + String(device.deviceId).slice(0, 12));
      send({
        type: "hello",
        contractVersion: 2,
        deviceId: device.deviceId,
        hostname: os.hostname(),
        os: process.platform,
        workspaces: [],
        worktreeBase: process.cwd(),
        clientVersion: "0.10.0",
        drive: false,
      });
    };

    const onBinary = (data) => {
      try {
        const chunk = Buffer.from(data);
        if (chunk.length < 4) return;
        const list = streams.get(chunk.readUInt32BE(0));
        if (list) list.push(chunk.subarray(4));
      } catch (_) { /* ignore */ }
    };

    const onMessage = (event) => {
      // 隧道事件来自 WebSocket 回调，不在任何 Promise 链里：这里抛出的异常会直接变成 host 的未捕获异常。
      try {
      const data = event && typeof event === "object" && "data" in event ? event.data : event;
      if (typeof data !== "string") { onBinary(data); return; }
      let frame;
      try { frame = JSON.parse(data); } catch (_) { return; }
      if (!frame || typeof frame.type !== "string") return;
      if (frame.type === "ping") { send({ type: "pong" }); sendHello(); return; }
      if (frame.type === "session-config") {
        clearTimeout(readyTimer);
        readyTimer = setTimeout(() => {
          try {
            send({ type: "ready" });
            setTunnel(userId, "ready");
            log("tunnel", "已发 ready，隧道就绪");
          } catch (error) { log("tunnel", "ready 处理失败：" + String(error && error.message ? error.message : error)); }
        }, 600);
        readyTimer.unref?.();
        return;
      }
      if (frame.type === "open") { streams.set(frame.streamId, []); return; }
      if (frame.type === "reset") { streams.delete(frame.streamId); return; }
      if (frame.type === "close") {
        streams.delete(frame.streamId);
        respond(frame.streamId);
      }
      } catch (error) { log("tunnel", "消息处理失败：" + String(error && error.message ? error.message : error)); }
    };

    const onClose = (event) => {
      try {
      clearTimeout(readyTimer);
      if (stopped || closeHandled) return;
      closeHandled = true;
      const live = sockets.get(userId);
      if (live && live.socket === socket) { live.closed = true; sockets.delete(userId); }
      const wasReady = tunnelStatus(userId) === "ready";
      const code = String(event && event.code !== undefined ? event.code : "");
      setTunnel(userId, wasReady ? "offline" : "error", "连接已断开 code=" + code);
      attempt += 1;
      const base = Math.min(2000 * Math.pow(2, Math.min(attempt - 1, 3)), 15000);
      const delay = attempt >= 8 ? 300000 : attempt >= 5 ? 60000 : base;
      log("tunnel", "断开 code=" + code + "，" + Math.round(delay / 1000) + "s 后重连");
      setTimeout(() => { try { connect(); } catch (error) { log("tunnel", "重连失败：" + String(error && error.message ? error.message : error)); } }, delay).unref?.();
      } catch (error) { log("tunnel", "断开处理失败：" + String(error && error.message ? error.message : error)); }
    };

    // A transient error on an open socket must not tear the connection down;
    // the close event is the reliable terminal signal.
    const onError = (event) => {
      try {
        if (socket.readyState === 1) { log("tunnel", "连接错误，连接仍在线"); return; }
        onClose(event);
      } catch (error) { log("tunnel", "错误处理失败：" + String(error && error.message ? error.message : error)); }
    };

    if (typeof socket.addEventListener === "function") {
      socket.addEventListener("open", () => { attempt = 0; sendHello(); });
      socket.addEventListener("message", onMessage);
      socket.addEventListener("close", onClose);
      socket.addEventListener("error", onError);
    } else {
      socket.on("open", () => { attempt = 0; sendHello(); });
      socket.on("message", onMessage);
      socket.on("close", onClose);
      socket.on("error", onError);
    }
  };

  connect();
}

/**
 * Full hand-over after login: token, organization, device (enroll if missing),
 * then the tunnel. Resolves once the tunnel reports ready or the wait expires.
 */
export async function connectAccount(dir, userId, onStep) {
  const account = readAccounts(dir).find((a) => a.userId === userId);
  if (!account) return { ok: false, error: "账号不存在" };
  try {
    const jwt = await freshToken(account);
    const orgs = await callApp(jwt, "GET", "/organizations");
    const orgId = Array.isArray(orgs) && orgs.length > 0 ? String(orgs[0].id) : null;
    if (!orgId) throw new Error("这个账号没有可用组织");
    updateAccount(dir, userId, { orgId });
    let device;
    if (account.device && account.device.deviceId && account.device.token) {
      device = account.device;
    } else {
      if (onStep) onStep({ step: "registering", message: "正在注册虚拟设备" });
      device = await enrollDevice(jwt, orgId);
      updateAccount(dir, userId, { device });
    }
    startTunnel(userId, device);
    if (onStep) onStep({ step: "device", message: "虚拟设备状态：连接中" });
    for (let i = 0; i < 25; i += 1) {
      const status = tunnelStatus(userId);
      if (status === "ready") {
        if (onStep) onStep({ step: "device", message: "虚拟设备状态：在线" });
        return { ok: true, deviceId: device.deviceId };
      }
      if (status === "error") throw new Error("虚拟设备连接失败");
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error("虚拟设备连接超时（25 秒仍未就绪）");
  } catch (e) {
    setTunnel(userId, "error", String(e && e.message ? e.message : e));
    return { ok: false, error: String(e && e.message ? e.message : e) };
  }
}

export async function reconnectAccounts(dir, force) {
  for (const account of listAccounts(dir)) {
    if (!account.device || !account.device.deviceId) continue;
    if (!force && (account.tunnel === "ready" || account.tunnel === "connecting")) continue;
    try { await connectAccount(dir, account.userId); } catch { /* one failure must not block the rest */ }
  }
}

/**
 * Close every live tunnel. Diagnostics and a real process shutdown use it; it
 * is deliberately not wired into plugin teardown, because a hot reload must not
 * tear down a socket that is still healthy.
 */
export function stopAllTunnels() {
  for (const [userId, entry] of sockets) {
    try { entry.socket.close(1000, "plugin shutdown"); } catch { /* already gone */ }
  }
  sockets.clear();
  tunnels.clear();
}
