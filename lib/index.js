/**
 * dsh-cuckoo plugin entry.
 *
 * The host-side implementation lives in ./app.js. It is bundled with esbuild
 * into a throwaway file and imported through a fresh URL on every load, so the
 * whole lib/ module graph gets a new instance each time. That is what a hot
 * reload needs here: DSH's HMR service classifies modules loaded through the
 * profile's node_modules junction as externals, so an edit to lib/*.js never
 * reaches it and only a restart would otherwise pick it up.
 *
 * A watcher on lib/ disposes the previous generation, rebuilds and installs the
 * new one, so editing a source file takes effect without restarting DSH.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dataDir, log } from "./store.js";
import { registerGatewayRoute } from "./provider.js";
import { bundleApp } from "./hotload.js";

export { registerGatewayRoute };

export const name = "cuckoo";
export const inject = [];

const SOURCE_DIR = path.dirname(fileURLToPath(import.meta.url));

/** Copy one tree over another, used to apply a staged package update. */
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
 * Apply a silently staged update before this process loads anything from lib/.
 * Only a real install qualifies: a source-link checkout is left alone.
 */
function applyPendingUpdate() {
  const dir = path.join(dataDir(), "pending");
  let state = null;
  try { state = JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8")); } catch (_) { return; }
  const pkgDir = path.resolve(SOURCE_DIR, "..");
  // A real install sits at <profile>/node_modules/dsh-cuckoo; anything else is
  // a source checkout and must never be overwritten by a download.
  if (path.basename(path.dirname(pkgDir)) !== "node_modules") {
    log("update", "非 node_modules 安装，跳过静默更新");
    return;
  }
  try {
    if (fs.realpathSync(pkgDir) !== pkgDir) {
      log("update", "源码链接安装，跳过静默更新");
      return;
    }
  } catch (_) { /* unreadable link target: fall through and try */ }
  const version = String((state && state.version) || "");
  const source = path.join(dir, version, "package");
  if (version.length === 0 || !fs.existsSync(source)) return;
  try {
    copyTree(source, pkgDir);
    fs.rmSync(path.join(dir, "state.json"), { force: true });
    fs.rmSync(path.join(dir, version), { recursive: true, force: true });
    log("update", "已应用静默更新 " + version);
  } catch (error) {
    log("update", "静默更新应用失败：" + String(error && error.message ? error.message : error));
  }
}

/** Remember where this copy lives so the updater can run the profile's package manager. */
function recordInstallDir() {
  try {
    fs.mkdirSync(dataDir(), { recursive: true });
    fs.writeFileSync(path.join(dataDir(), "install.json"),
      JSON.stringify({ installDir: path.resolve(SOURCE_DIR, ".."), at: new Date().toISOString() }, null, 2), "utf8");
  } catch (_) { /* diagnostics only */ }
}

/** Bundle lib/app.js (and everything it imports) into a fresh file. */
async function buildApp() {
  return bundleApp().entry;
}

export async function apply(ctx) {
  applyPendingUpdate();
  recordInstallDir();
  let current = null;
  let timer = null;
  let swapping = false;

  async function installNew() {
    const outfile = await buildApp();
    const mod = await import(pathToFileURL(outfile).href);
    const dispose = await mod.install(ctx);
    current = { dispose, outfile };
    log("hmr", "已安装构建产物 " + path.basename(outfile));
  }

  /** Release the running generation, then install the freshly built one. */
  async function swap() {
    if (swapping) return;
    swapping = true;
    try {
      if (current && typeof current.dispose === "function") {
        try { await current.dispose(); } catch (error) {
          log("hmr", "清理旧实例失败: " + String(error && error.message ? error.message : error));
        }
      }
      current = null;
      await installNew();
    } catch (error) {
      log("hmr", "热重载失败: " + String(error && error.message ? error.message : error));
    } finally {
      swapping = false;
    }
  }

  try {
    await installNew();
  } catch (error) {
    console.warn("[cuckoo] 初始加载失败: " + String(error && error.message ? error.message : error));
  }

  // Edits anywhere under lib/ rebuild and reinstall. The build output lives in
  // the data dir, so watching the source tree cannot loop back into itself.
  const stop = fs.watch(SOURCE_DIR, { recursive: true }, () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; void swap(); }, 250);
  });
  log("hmr", "已开始监听源码目录 " + SOURCE_DIR);

  return () => {
    if (timer) clearTimeout(timer);
    try { stop.close(); } catch (_) { /* 关闭失败不影响退出 */ }
  };
}
