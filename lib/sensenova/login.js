/** 商汤日日新控制台：打开浏览器、探测页面结构（后续的建 key 逻辑接在这里）。 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { findChrome } from "../capy/login.js";
import { log } from "../store.js";
import { withPage } from "./cdp.js";

export const CONSOLE_KEYS = "https://platform.sensenova.cn/console/keys";
export const SENSENOVA_PORT = 9334;

function profileDir(dataDir) {
  return path.join(dataDir, "sensenova-profile");
}

/** 独立进程 + 独立 profile：不复用 capy 的浏览器状态，退出互不影响。 */
function launch(dataDir) {
  const exe = findChrome();
  if (exe === null) throw new Error("没有找到 Chrome，可用 CHROME_PATH 指定");
  const dir = profileDir(dataDir);
  fs.mkdirSync(dir, { recursive: true });
  const child = spawn(exe, [
    "--remote-debugging-port=" + SENSENOVA_PORT,
    "--user-data-dir=" + dir,
    "--no-first-run",
    "--no-default-browser-check",
    CONSOLE_KEYS,
  ], { detached: true, stdio: "ignore", windowsHide: false });
  child.on("error", (error) => log("sensenova", "浏览器启动失败：" + String(error && error.message ? error.message : error)));
  child.unref();
  return { exe, port: SENSENOVA_PORT, pid: child.pid || null };
}

export function startSensenovaLogin(dataDir) {
  try {
    const out = launch(dataDir);
    log("sensenova", "已打开控制台：" + CONSOLE_KEYS);
    return { ok: true, url: CONSOLE_KEYS, port: out.port, pid: out.pid };
  } catch (error) {
    return { ok: false, error: String(error && error.message ? error.message : error) };
  }
}

const SNAPSHOT = `(() => {
  const text = (el) => (el.innerText || el.textContent || "").trim().slice(0, 60);
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const buttons = [...document.querySelectorAll("button, a, [role=button]")].filter(visible).map(text).filter(Boolean);
  const inputs = [...document.querySelectorAll("input")].filter(visible).map((el) => ({ type: el.type, placeholder: el.placeholder || "", name: el.name || "" }));
  return { url: location.href, title: document.title, buttons: [...new Set(buttons)].slice(0, 40), inputs, bodyLength: document.body.innerText.length };
})()`;

export async function probeSensenova() {
  try {
    const snapshot = await withPage(SENSENOVA_PORT, "sensenova.cn", (client) => client.eval(SNAPSHOT));
    return { ok: true, snapshot };
  } catch (error) {
    return { ok: false, error: String(error && error.message ? error.message : error) };
  }
}
