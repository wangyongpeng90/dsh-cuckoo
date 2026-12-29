/**
 * Update awareness for the plugin itself.
 *
 * The running version comes from the package this module belongs to: the
 * installed copy for the bootstrap, and the hot-reload build copy, whose
 * package.json carries the same version. The registry lookup reuses the shared
 * HTTP helper, so a configured proxy applies to it too.
 *
 * Applying an update has two paths (see docs/requirements/261229-3gi4ls-update-apply-fix.md):
 * - npm/pnpm install under <profile>/node_modules: run the profile's package manager.
 * - source checkout / link: install: run `git pull --ff-only` in the checkout; the
 *   hot-reload watcher picks the new lib/ up without a restart.
 */
import crypto from "node:crypto";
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

/** Read one manifest; null when it is missing or malformed. */
function readManifest(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (_) { return null; }
}

/**
 * Manifests that may describe the package this copy came from, most specific first.
 *
 * The installed copy sits at <pkg>/lib/update.js, so its manifest is ../package.json.
 * The hot-reload build copy is flat: <dataDir>/build/<nonce>/update.js, so its own
 * manifest is ./package.json and carries dshInstallDir — the package directory it
 * was built from. Prefer that package's manifest: the build copy's own version is
 * the version at build time and goes stale the moment package.json is bumped for a
 * release, which would make 「检查更新」 report the wrong current version.
 */
function candidateManifests() {
  const self = readManifest(path.join(SOURCE_DIR, "package.json"));
  const parent = readManifest(path.join(SOURCE_DIR, "..", "package.json"));
  const hint = (self && typeof self.dshInstallDir === "string" && self.dshInstallDir)
    || (parent && typeof parent.dshInstallDir === "string" && parent.dshInstallDir) || "";
  return [
    ...(hint ? [path.join(hint, "package.json")] : []),
    path.join(SOURCE_DIR, "..", "package.json"),
    path.join(SOURCE_DIR, "package.json"),
    path.join(process.cwd(), "node_modules", PACKAGE, "package.json"),
    path.join(process.cwd(), "package.json"),
  ];
}

export function localVersion() {
  for (const file of candidateManifests()) {
    const pkg = readManifest(file);
    if (pkg && pkg.name === PACKAGE && typeof pkg.version === "string") return pkg.version;
  }
  return null;
}

export function readUpdateState() {
  let saved = null;
  try {
    const state = JSON.parse(fs.readFileSync(stateFile(), "utf8"));
    if (state && typeof state === "object") saved = state;
  } catch (_) { /* never checked yet */ }
  const current = localVersion();
  const out = Object.assign({ checkedAt: 0, current, latest: null, available: false, error: "" }, saved || {});
  if (current !== null) {
    // update.json is only a cache: the version on disk is authoritative. Recompute
    // availability so a stale file can neither hide an update nor claim one that
    // has already been installed (e.g. right after 立即更新 before the next check).
    out.current = current;
    out.available = !!out.latest && compareVersions(out.latest, current) > 0;
  }
  return out;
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
  // Merge over the previous state so settings kept beside it (autoMode) survive.
  const state = Object.assign({}, readUpdateState(), {
    checkedAt: Date.now(), current, latest: null, available: false, error: "",
  });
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

/**
 * True when the running copy is a source checkout (a link: install or a
 * dev checkout) rather than an npm package under <profile>/node_modules.
 * Those are updated with git, not with the profile's package manager.
 */
function isSourceCheckout(pkgDir) {
  if (path.basename(path.dirname(pkgDir)) !== "node_modules") return true;
  try {
    return fs.realpathSync(pkgDir) !== path.resolve(pkgDir);
  } catch (_) {
    return false;
  }
}

/** "source" when the running copy is a checkout/link that updates with git, else "package". */
export function updateSource() {
  return isSourceCheckout(installDir()) ? "source" : "package";
}

/** Where and how the profile would install a newer version. */
export function updateCommand() {
  const pkgDir = installDir();
  if (isSourceCheckout(pkgDir)) {
    return { manager: "git", cwd: pkgDir, args: ["pull", "--ff-only"], display: "git pull --ff-only" };
  }
  const profile = path.resolve(pkgDir, "..", "..");
  const manager = fs.existsSync(path.join(profile, "pnpm-lock.yaml")) ? "pnpm"
    : fs.existsSync(path.join(profile, "yarn.lock")) ? "yarn"
      : "npm";
  const action = manager === "npm" ? "install" : "add";
  return { manager, cwd: profile, args: [action, PACKAGE + "@latest"], display: manager + " " + action + " " + PACKAGE + "@latest" };
}

function runCommand(command, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command.manager, command.args, { cwd: command.cwd, shell: true, windowsHide: true });
    } catch (error) {
      resolve({ code: -1, output: String(error && error.message ? error.message : error) });
      return;
    }
    const out = [];
    const timer = setTimeout(() => { try { child.kill(); } catch (_) { /* already gone */ } }, timeoutMs || 180000);
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.on("data", (chunk) => out.push(chunk));
    child.on("error", (error) => { clearTimeout(timer); out.push(String(error && error.message ? error.message : error)); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, output: Buffer.concat(out).toString("utf8") }); });
  });
}

export async function applyUpdate() {
  const pkgDir = installDir();
  const command = updateCommand();
  logs(command.display, command.cwd);
  const result = await runCommand(command, command.manager === "git" ? 60000 : 180000);
  const ok = result.code === 0;
  if (ok) {
    // Re-read the version from disk so the response (and update.json) reflect
    // what is actually installed now, and clear any pending "available" flag.
    const current = localVersion();
    const state = Object.assign(readUpdateState(), { current: current || readUpdateState().current, available: false, appliedAt: Date.now(), latest: null, error: "" });
    writeState(state);
    return { ok, ...command, code: result.code, version: current, output: String(result.output).slice(-4000) };
  }
  const tail = String(result.output || "").trim().slice(-400);
  return { ok, ...command, code: result.code, output: String(result.output).slice(-4000), error: "更新命令执行失败（" + command.display + "）" + (tail ? "：" + tail : "") };
}

function logs(message, dir) {
  log("update", message + "（" + dir + "）");
}

/** ---- staged updates: download now, apply at the next start ---- */

function pendingDir() {
  return path.join(dataDir(), "pending");
}

export function readPending() {
  try {
    return JSON.parse(fs.readFileSync(path.join(pendingDir(), "state.json"), "utf8"));
  } catch (_) {
    return null;
  }
}

/** "notify" only shows the version; "onStart" also stages it for the next start. */
export function readMode() {
  return readUpdateState().autoMode === "onStart" ? "onStart" : "notify";
}

export function writeMode(mode) {
  const state = Object.assign(readUpdateState(), { autoMode: mode === "onStart" ? "onStart" : "notify" });
  writeState(state);
  return state.autoMode;
}

function curlBin() {
  return process.platform === "win32" ? "curl.exe" : "curl";
}

/** Fetch the tarball as bytes; curl only when a proxy is configured. */
async function downloadTo(url, file) {
  const proxy = proxyUrl();
  if (proxy.length === 0) {
    const res = await fetch(url, { signal: AbortSignal.timeout(120000) });
    if (!res.ok) throw new Error("下载失败：HTTP " + res.status);
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    return;
  }
  await new Promise((resolve, reject) => {
    const child = spawn(curlBin(), ["-sSL", "--max-time", "120", "--proxy", proxy, "-o", file, url], { windowsHide: true });
    const err = [];
    child.stderr.on("data", (chunk) => err.push(chunk));
    child.on("error", (error) => reject(new Error("curl 启动失败：" + String(error && error.message ? error.message : error))));
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error("下载失败：" + Buffer.concat(err).toString("utf8").slice(0, 200)));
    });
  });
}

/** Check the registry's own digest before anything is unpacked. */
function verifyIntegrity(file, integrity) {
  const text = String(integrity || "");
  const dash = text.indexOf("-");
  if (dash < 0) throw new Error("registry 没有给出完整性摘要");
  const algo = text.slice(0, dash);
  const expected = text.slice(dash + 1);
  const actual = crypto.createHash(algo).update(fs.readFileSync(file)).digest("base64");
  if (actual !== expected) throw new Error("完整性校验失败（" + algo + "）");
}

function extract(file, dest) {
  return new Promise((resolve, reject) => {
    const child = spawn("tar", ["-xzf", file, "-C", dest], { windowsHide: true });
    const err = [];
    child.stderr.on("data", (chunk) => err.push(chunk));
    child.on("error", (error) => reject(new Error("解包失败：" + String(error && error.message ? error.message : error))));
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error("解包失败：" + Buffer.concat(err).toString("utf8").slice(0, 200)));
    });
  });
}

function sameFile(left, right) {
  try {
    return fs.readFileSync(left).equals(fs.readFileSync(right));
  } catch (_) {
    return false;
  }
}

function copyTree(from, to) {
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) {
      fs.mkdirSync(target, { recursive: true });
      copyTree(source, target);
    } else {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(source, target);
    }
  }
}

/**
 * Whether the new build can replace this one in place.
 *
 * Only lib/ modules are swapped by the plugin's own watcher; the bootstrap and
 * the bundler are already executing. So a live update requires those two files
 * to be byte-identical, plus a real node_modules install.
 */
function liveEligible(pkgDir, stagedRoot) {
  if (path.basename(path.dirname(pkgDir)) !== "node_modules") return { ok: false, reason: "not-node_modules" };
  if (isLinked(pkgDir)) return { ok: false, reason: "linked" };
  for (const rel of ["lib/index.js", "lib/hotload.js"]) {
    if (!sameFile(path.join(pkgDir, rel), path.join(stagedRoot, "package", rel))) {
      return { ok: false, reason: "entry-changed" };
    }
  }
  return { ok: true };
}

export async function stageUpdate() {
  const current = localVersion();
  const res = await httpText("GET", REGISTRY + "/" + PACKAGE + "/latest", { Accept: "application/json" }, undefined, {
    timeoutMs: 8000,
    proxy: proxyUrl(),
  });
  if (res.status < 200 || res.status >= 300) throw new Error("查询 npm 失败：HTTP " + res.status);
  const body = JSON.parse(res.text);
  const version = typeof body.version === "string" ? body.version : null;
  const tarball = body.dist && typeof body.dist.tarball === "string" ? body.dist.tarball : null;
  const integrity = body.dist && typeof body.dist.integrity === "string" ? body.dist.integrity : null;
  if (version === null || tarball === null) throw new Error("registry 返回的元数据不完整");
  if (current !== null && compareVersions(version, current) <= 0) {
    return { ok: true, skipped: true, version, current };
  }
  const dir = pendingDir();
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, PACKAGE + "-" + version + ".tgz");
  await downloadTo(tarball, file);
  verifyIntegrity(file, integrity);
  const target = path.join(dir, version);
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true });
  await extract(file, target);
  try { fs.unlinkSync(file); } catch (_) { /* keep the tree clean */ }

  // Prefer replacing this copy in place: the watcher then swaps lib/ within
  // seconds, which needs no restart and no user action at all.
  const pkgDir = installDir();
  const live = liveEligible(pkgDir, target);
  if (live.ok) {
    try {
      copyTree(path.join(target, "package"), pkgDir);
      fs.rmSync(target, { recursive: true, force: true });
      fs.rmSync(path.join(dir, "state.json"), { force: true });
      log("update", "已就地更新到 " + version + "，热重载会紧接着生效");
      return { ok: true, applied: "live", version, current };
    } catch (error) {
      log("update", "就地更新失败，改为下次启动生效：" + String(error && error.message ? error.message : error));
    }
  }

  fs.writeFileSync(path.join(dir, "state.json"),
    JSON.stringify({ version, tarball, integrity, stagedAt: Date.now(), deferred: live.reason || "unknown" }, null, 2), "utf8");
  log("update", "已静默下载 " + version + "，下次启动生效（" + (live.reason || "unknown") + "）");
  return { ok: true, staged: true, deferred: live.reason || "unknown", version, current };
}

/** Drop a staged update without applying it. */
export function discardPending() {
  try {
    fs.rmSync(pendingDir(), { recursive: true, force: true });
    return true;
  } catch (_) {
    return false;
  }
}

/** One scheduled tick: check always, stage only when the mode asks for it. */
export async function autoUpdateTick() {
  const state = await checkForUpdate();
  return state;
  let staged = null;
  try {
    staged = await stageUpdate();
  } catch (error) {
    staged = { ok: false, error: String(error && error.message ? error.message : error) };
  }
  return Object.assign({}, state, { staged });
}
