/**
 * Update awareness for the plugin itself.
 *
 * The running version comes from the package this module belongs to: the
 * installed copy for the bootstrap, and the hot-reload build copy, whose
 * package.json carries the same version. The registry lookup reuses the shared
 * HTTP helper, so a configured proxy applies to it too.
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dataDir, log } from "./store.js";
import { httpText } from "./net.js";
import { proxyUrl } from "./settings.js";

const PACKAGE = "dsh-cuckoo";
const REGISTRY = "https://registry.npmjs.org";
const SOURCE_DIR = path.dirname(fileURLToPath(import.meta.url));

function stateFile() {
  return path.join(dataDir(), "update.json");
}

/** Manifests that may describe the package this copy came from, most specific first. */
function candidateManifests() {
  const fromBuild = (() => {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(SOURCE_DIR, "..", "package.json"), "utf8"));
      return typeof pkg.dshInstallDir === "string" ? path.join(pkg.dshInstallDir, "package.json") : null;
    } catch (_) { return null; }
  })();
  return [
    path.join(SOURCE_DIR, "..", "package.json"),
    ...(fromBuild === null ? [] : [fromBuild]),
    path.join(process.cwd(), "node_modules", PACKAGE, "package.json"),
    path.join(process.cwd(), "package.json"),
  ];
}

export function localVersion() {
  for (const file of candidateManifests()) {
    try {
      const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
      if (pkg && pkg.name === PACKAGE && typeof pkg.version === "string") return pkg.version;
    } catch (_) { /* next candidate */ }
  }
  return null;
}

export function readUpdateState() {
  try {
    const state = JSON.parse(fs.readFileSync(stateFile(), "utf8"));
    if (state && typeof state === "object") return state;
  } catch (_) { /* never checked yet */ }
  return { checkedAt: 0, current: localVersion(), latest: null, available: false, error: "" };
}

function writeState(state) {
  try {
    fs.mkdirSync(dataDir(), { recursive: true });
    fs.writeFileSync(stateFile(), JSON.stringify(state, null, 2), "utf8");
  } catch (_) { /* diagnostics only */ }
}

/** Numeric compare on the release part, prerelease sorts below its release. */
export function compareVersions(left, right) {
  const split = (value) => String(value).replace(/^v/, "").split("-")[0].split(".").map((n) => Number(n) || 0);
  const a = split(left);
  const b = split(right);
  for (let i = 0; i < 3; i += 1) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  const pa = String(left).includes("-");
  const pb = String(right).includes("-");
  if (pa === pb) return 0;
  return pa ? -1 : 1;
}

export async function checkForUpdate() {
  const current = localVersion();
  const state = { checkedAt: Date.now(), current, latest: null, available: false, error: "" };
  try {
    const res = await httpText("GET", REGISTRY + "/" + PACKAGE + "/latest", { Accept: "application/json" }, undefined, {
      timeoutMs: 8000,
      proxy: proxyUrl(),
    });
    if (res.status < 200 || res.status >= 300) throw new Error("HTTP " + res.status);
    const body = JSON.parse(res.text);
    state.latest = typeof body.version === "string" ? body.version : null;
    state.available = state.latest !== null && current !== null && compareVersions(state.latest, current) > 0;
  } catch (error) {
    state.error = String(error && error.message ? error.message : error);
  }
  writeState(state);
  return state;
}

/** Package directory of the running copy, as recorded at bootstrap. */
function installDir() {
  try {
    const info = JSON.parse(fs.readFileSync(path.join(dataDir(), "install.json"), "utf8"));
    if (typeof info.installDir === "string" && info.installDir.length > 0) return info.installDir;
  } catch (_) { /* fall back to a resolved manifest */ }
  for (const file of candidateManifests()) {
    try {
      const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
      if (pkg && pkg.name === PACKAGE) return path.dirname(file);
    } catch (_) { /* next candidate */ }
  }
  return path.resolve(SOURCE_DIR, "..");
}

/** Where and how the profile would install a newer version. */
export function updateCommand() {
  const pkgDir = installDir();
  const profile = path.resolve(pkgDir, "..", "..");
  const manager = fs.existsSync(path.join(profile, "pnpm-lock.yaml")) ? "pnpm"
    : fs.existsSync(path.join(profile, "yarn.lock")) ? "yarn"
      : "npm";
  const action = manager === "npm" ? "install" : "add";
  return { manager, cwd: profile, args: [action, PACKAGE + "@latest"], display: manager + " " + action + " " + PACKAGE + "@latest" };
}

/** True when the package directory is a link to a source checkout. */
function isLinked(pkgDir) {
  try {
    return fs.realpathSync(pkgDir) !== path.resolve(pkgDir);
  } catch (_) {
    return false;
  }
}

export async function applyUpdate() {
  const pkgDir = installDir();
  if (isLinked(pkgDir)) {
    return { ok: false, linked: true, error: "当前是源码链接安装（junction），不自动更新，请在源码目录自行 git pull" };
  }
  const command = updateCommand();
  logs(command.display, command.cwd);
  const result = await new Promise((resolve) => {
    let child;
    try {
      child = spawn(command.manager, command.args, { cwd: command.cwd, shell: true, windowsHide: true });
    } catch (error) {
      resolve({ code: -1, output: String(error && error.message ? error.message : error) });
      return;
    }
    const out = [];
    const timer = setTimeout(() => { try { child.kill(); } catch (_) { /* already gone */ } }, 180000);
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.on("data", (chunk) => out.push(chunk));
    child.on("error", (error) => { clearTimeout(timer); out.push(String(error && error.message ? error.message : error)); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, output: Buffer.concat(out).toString("utf8") }); });
  });
  const ok = result.code === 0;
  if (ok) {
    const state = Object.assign(readUpdateState(), { available: false, appliedAt: Date.now(), latest: null });
    writeState(state);
  }
  return { ok, ...command, code: result.code, output: String(result.output).slice(-4000) };
}

function logs(message, dir) {
  log("update", message + "（" + dir + "）");
}
