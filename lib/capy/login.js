import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { SIGN_IN_URL } from "./config.js";
import { proxyUrl } from "../settings.js";
import { httpText } from "../net.js";
import { upsertAccount, readAccounts, ensureOrgId, isOnboarded, connectAccount } from "./accounts.js";
import { log } from "../store.js";

const WAIT_MS = 5 * 60 * 1000;
/** A brand new account still has to create an organization in the browser. */
const ORG_WAIT_MS = 3 * 60 * 1000;
const POLL_MS = 2000;
const DEBUG_PORT = 9333;

let watcher = null;
/** Bumped on every login click; an older watcher sees the change and exits. */
let generation = 0;
let lastPid = null;
let lastResult = null;
let flow = { step: "idle", message: "" };

export function getLoginFlow() {
  return flow;
}

export function getLoginResult() {
  return lastResult;
}

export function findChrome() {
  const home = os.homedir();
  const local = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
  const candidates = [
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    path.join(local, "Google", "Chrome", "Application", "chrome.exe"),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    // Ubuntu ships Chromium as a snap: the launcher lives in /snap/bin, not /usr/bin.
    "/snap/bin/chromium",
    "/snap/bin/chromium-browser",
    "/snap/bin/google-chrome",
    // Flatpak exposes the launcher under exports/bin, system-wide or per user.
    "/var/lib/flatpak/exports/bin/org.chromium.Chromium",
    path.join(home, ".local", "share", "flatpak", "exports", "bin", "org.chromium.Chromium"),
    "/var/lib/flatpak/exports/bin/com.google.Chrome",
    path.join(home, ".local", "share", "flatpak", "exports", "bin", "com.google.Chrome"),
  ].filter((p) => typeof p === "string" && p.length > 0);
  const found = candidates.find((p) => fs.existsSync(p));
  if (found) return found;
  // Distro packages, Nix and Homebrew can put the launcher in any PATH directory.
  const names = process.platform === "win32"
    ? ["chrome.exe"]
    : ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"];
  const dirs = String(process.env.PATH || "").split(path.delimiter).filter((d) => d.length > 0);
  for (const name of names) {
    for (const dir of dirs) {
      const candidate = path.join(dir, name);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

export function launchChrome(profileDir, port) {
  const exe = findChrome();
  if (exe === null) throw new Error("没有找到 Chrome/Chromium，可安装 Chrome 或用 CHROME_PATH 指定可执行文件路径");
  fs.mkdirSync(profileDir, { recursive: true });
  const args = [
    "--remote-debugging-port=" + port,
    "--user-data-dir=" + profileDir,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    SIGN_IN_URL,
  ];
  const child = spawn(exe, args, { detached: true, stdio: "ignore", windowsHide: false });
  child.on("error", (e) => log("login", "浏览器启动失败：" + String(e && e.message ? e.message : e)));
  lastPid = child.pid || null;
  child.unref();
  return { exe, port };
}

async function cdpTarget(port) {
  for (let i = 0; i < 40; i += 1) {
    try {
      const res = await fetch("http://127.0.0.1:" + port + "/json/list", { signal: AbortSignal.timeout(3000) });
      const list = await res.json();
      const page = (list || []).find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (page) return page;
    } catch { /* debug port not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("Chrome 调试端口没就绪（" + port + "）");
}

async function readCookies(port) {
  const target = await cdpTarget(port);
  const Ctor = globalThis.WebSocket;
  if (typeof Ctor !== "function") throw new Error("当前运行时不支持 WebSocket");
  const ws = new Ctor(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", () => resolve(), { once: true });
    ws.addEventListener("error", () => reject(new Error("CDP 连接失败")), { once: true });
  });
  let id = 0;
  const send = (method, params) => new Promise((resolve) => {
    const myId = ++id;
    const onMessage = (event) => {
      let msg;
      try { msg = JSON.parse(String(event.data)); } catch { return; }
      if (msg.id !== myId) return;
      ws.removeEventListener("message", onMessage);
      resolve(msg.result);
    };
    ws.addEventListener("message", onMessage);
    ws.send(JSON.stringify({ id: myId, method, params: params || {} }));
  });
  await send("Network.enable");
  const result = await send("Storage.getCookies");
  try { ws.close(); } catch { /* closed */ }
  return (result && result.cookies) || [];
}

function pickClerkCookies(cookies) {
  const get = (name) => {
    const hit = (cookies || []).find((c) => c.name === name);
    return hit ? hit.value : null;
  };
  return { clientToken: get("__client"), sessionCookie: get("__session") };
}

function dropProfile(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* still locked */ }
}

function closePid(pid) {
  if (pid === null) return;
  try { process.kill(pid); } catch { /* already gone */ }
  if (lastPid === pid) lastPid = null;
}

function closeLaunched() {
  closePid(lastPid);
}

function dropProfileLater(dir) {
  const t = setTimeout(() => dropProfile(dir), 5000);
  if (typeof t.unref === "function") t.unref();
}

function sweepOldProfiles() {
  try {
    const root = os.tmpdir();
    for (const name of fs.readdirSync(root)) {
      if (!name.startsWith("cuckoo-capy-login-")) continue;
      const p = path.join(root, name);
      try {
        if (Date.now() - fs.statSync(p).mtimeMs > 30 * 60 * 1000) dropProfile(p);
      } catch { /* in use */ }
    }
  } catch { /* unreadable temp dir */ }
}

async function watch(dir, port, profileDir, gen, pid) {
  const deadline = Date.now() + WAIT_MS;
  flow = { step: "waiting", message: "等待你在浏览器里完成登录" };
  while (Date.now() < deadline && gen === generation) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    let cookies = [];
    try {
      cookies = await readCookies(port);
    } catch (e) {
      flow = { step: "waiting", message: "等待你在浏览器里完成登录", detail: "读取浏览器状态失败：" + String(e && e.message ? e.message : e) };
      continue;
    }
    const picked = pickClerkCookies(cookies);
    if (!picked.clientToken) continue;

    let session = null;
    let user = null;
    try {
      const res = await httpText("GET", "https://clerk.capy.ai/v1/client", {
        Authorization: "Bearer " + picked.clientToken,
        Accept: "application/json",
      }, undefined, { timeoutMs: 15000, proxy: proxyUrl() });
      if (res.status !== 200) continue;
      let body;
      try { body = JSON.parse(res.text); } catch { continue; }
      session = (body && body.response && body.response.sessions && body.response.sessions[0]) || null;
      user = (session && session.user) || (body && body.response && body.response.user) || null;
    } catch { continue; }
    if (!session || !session.id) continue;

    const userId = String((user && user.id) || session.id);
    const email = (user && user.email_addresses && user.email_addresses[0] && user.email_addresses[0].email_address) || null;
    const account = {
      userId,
      email,
      firstName: (user && user.first_name) || null,
      clientToken: picked.clientToken,
      sessionId: String(session.id),
      source: "browser",
      savedAt: new Date().toISOString(),
      device: null,
    };
    upsertAccount(dir, account);
    lastResult = { ok: true, userId, email, firstName: account.firstName };
    log("login", "已获取登录态 userId=" + userId);

    flow = { step: "registering", message: "登录成功，等待网页完成 onboarding", userId };
    const orgDeadline = Date.now() + ORG_WAIT_MS;
    while (Date.now() < orgDeadline && gen === generation) {
      let done = false;
      try { done = await isOnboarded(account); } catch { done = false; }
      if (done) break;
      flow = { step: "registering", message: "等待你在网页里完成 onboarding（完了会自己跳到 /new）", userId };
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
    if (gen !== generation) return;

    const stored = readAccounts(dir).find((a) => a.userId === userId);
    let orgId = (stored && stored.orgId) || null;
    for (let i = 0; i < 6 && !orgId; i += 1) {
      try { orgId = await ensureOrgId(dir, account); } catch { orgId = null; }
      if (!orgId) await new Promise((r) => setTimeout(r, 1000));
    }
    if (gen !== generation) return;
    if (!orgId) {
      flow = { step: "error", message: "账号还没有组织，初始化没完成", detail: "在网页里创建组织后再点一次登录", userId };
      closePid(pid);
      dropProfileLater(profileDir);
      return;
    }

    flow = { step: "registering", message: "已拿到组织，正在注册虚拟设备", userId };
    const res = await connectAccount(dir, userId, (s) => {
      flow = Object.assign({}, flow, { step: s.step, message: s.message });
    });
    const aliasRow = readAccounts(dir).find((a) => a.userId === userId);
    const alias = aliasRow && aliasRow.alias;
    if (res.ok) flow = { step: "ready", message: "已成功接入 capy", userId, alias };
    else flow = { step: "error", message: "接入失败", detail: res.error, userId, alias };

    closePid(pid);
    dropProfileLater(profileDir);
    return;
  }
  closePid(pid);
  dropProfileLater(profileDir);
  if (gen !== generation) return;
  flow = { step: "error", message: "登录超时", detail: "5 分钟内没有在浏览器里完成登录" };
  lastResult = { ok: false, error: "等待超时，没有在浏览器里完成登录" };
  log("login", "浏览器登录等待超时");
}

export function startBrowserLogin(dir) {
  sweepOldProfiles();
  closeLaunched();
  generation += 1;
  const gen = generation;
  const port = DEBUG_PORT + (gen % 40);
  const profileDir = path.join(os.tmpdir(), "cuckoo-capy-login-" + Date.now());
  let pid = null;
  try {
    launchChrome(profileDir, port);
    pid = lastPid;
  } catch (e) {
    flow = { step: "error", message: "打开浏览器失败", detail: String(e && e.message ? e.message : e) };
    return { ok: false, error: String(e && e.message ? e.message : e) };
  }
  lastResult = null;
  flow = { step: "browser", message: "已打开浏览器" };
  watcher = watch(dir, port, profileDir, gen, pid).finally(() => {
    if (gen === generation) watcher = null;
  });
  return { ok: true, port };
}

export function getBrowserLoginStatus() {
  return { watching: watcher !== null, result: lastResult, flow };
}
