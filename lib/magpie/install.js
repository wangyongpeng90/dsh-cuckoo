/**
 * Install / remove magpie plugins with the pnpm + Node that DSH itself bundles.
 *
 * DSH desktop ships node + pnpm under resources/runtime/primary-runtime/dependencies
 * (it has no npm). The runtime directory is located from the Electron executable,
 * DSH_INSTALL_DIR and ~/.dsh/dsh-runtimes; if none is found we fall back to a pnpm
 * on PATH. --dir and --store-dir always point inside our data dir so a pnpm run
 * never touches the current working directory or a global store.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { pluginsDir, pnpmStoreDir } from "./store.js";

function candidateDependencyDirs() {
  const out = [];
  try {
    if (process.execPath) out.push(path.join(path.dirname(process.execPath), "resources", "runtime", "primary-runtime", "dependencies"));
  } catch (_) { /* ignore */ }
  const installDir = process.env.DSH_INSTALL_DIR;
  if (installDir) {
    out.push(path.resolve(installDir, "..", "..", "..", "..", "..", "..", "resources", "runtime", "primary-runtime", "dependencies"));
    out.push(path.join(installDir, "runtime", "primary-runtime", "dependencies"));
  }
  out.push(path.join(os.homedir(), ".dsh", "dsh-runtimes", "dsh-primary-runtime", "dependencies"));
  return out;
}

function exeName(name) {
  return process.platform === "win32" ? name + ".exe" : name;
}

/** Find DSH's bundled node + pnpm.cjs. Returns { node, pnpm } or null. */
export function findBundledRuntime() {
  for (const dir of candidateDependencyDirs()) {
    try {
      const node = path.join(dir, "node", "bin", exeName("node"));
      const pnpm = path.join(dir, "pnpm", "bin", "pnpm.cjs");
      if (fs.existsSync(node) && fs.existsSync(pnpm)) return { node, pnpm };
    } catch (_) { /* try next */ }
  }
  return null;
}

function ensureProject() {
  const dir = pluginsDir();
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(pnpmStoreDir(), { recursive: true });
  const pkgPath = path.join(dir, "package.json");
  if (!fs.existsSync(pkgPath)) {
    fs.writeFileSync(pkgPath, JSON.stringify({ name: "dsh-cuckoo-magpie-plugins", private: true, dependencies: {} }, null, 2), "utf8");
  }
  return dir;
}

function runPnpm(args, timeoutMs) {
  return new Promise((resolve) => {
    const runtime = findBundledRuntime();
    let command;
    let fullArgs;
    let options = { cwd: pluginsDir(), windowsHide: true, env: { ...process.env } };
    if (runtime) {
      command = runtime.node;
      fullArgs = [runtime.pnpm, ...args];
      options.env.ELECTRON_RUN_AS_NODE = "1";
    } else {
      command = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
      fullArgs = args;
      options.shell = process.platform === "win32";
    }
    let child;
    try {
      child = spawn(command, fullArgs, options);
    } catch (error) {
      resolve({ ok: false, output: "", error: "pnpm 启动失败：" + String(error && error.message ? error.message : error) });
      return;
    }
    let output = "";
    let done = false;
    const finish = (result) => { if (done) return; done = true; clearTimeout(timer); resolve(result); };
    const timer = setTimeout(() => { try { child.kill(); } catch (_) {} finish({ ok: false, output, error: "pnpm 超时" }); }, timeoutMs || 300000);
    child.stdout.on("data", (data) => { output += String(data); if (output.length > 200000) output = output.slice(-200000); });
    child.stderr.on("data", (data) => { output += String(data); if (output.length > 200000) output = output.slice(-200000); });
    child.on("error", (error) => finish({ ok: false, output, error: "pnpm 启动失败：" + String(error && error.message ? error.message : error) }));
    child.on("close", (code) => {
      if (code === 0) finish({ ok: true, output });
      else finish({ ok: false, output, error: "pnpm 退出码 " + code + "：" + String(output || "").trim().slice(-600) });
    });
  });
}

function pnpmBaseArgs() {
  return ["--dir", pluginsDir(), "--store-dir", pnpmStoreDir()];
}

/** 网络类安装失败（可用镜像重试）：pnpm 输出/错误里出现这些关键字。 */
export function looksLikeNetworkFailure(text) {
  return /ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ERR_SOCKET_TIMEOUT|fetch failed|network|socket hang up|timed? ?out|超时|ERR_PNPM_FETCH|ERR_PNPM_META_FETCH|502|503|504/i.test(String(text || ""));
}

/**
 * Install one npm spec (name, name@version, …) into the plugins project.
 * options.registry：给 pnpm 传 --registry=<url>（国内镜像）；options.fallbackRegistry：官方源安装遇到网络错误时
 * 自动改用这个镜像重试一次（结果里 registryUsed 标明实际用的源）。
 */
export async function installPlugin(spec, options = {}) {
  const clean = String(spec || "").trim();
  if (!clean) return { ok: false, error: "缺少 npm 包名" };
  if (/[\s;|&`$<>]/.test(clean)) return { ok: false, error: "包名不合法" };
  ensureProject();
  const withRegistry = (registry) => [...pnpmBaseArgs(), "add", "--save-exact", ...(registry ? ["--registry=" + registry] : []), clean];
  const firstRegistry = options.registry || "";
  const result = await runPnpm(withRegistry(firstRegistry));
  if (result.ok) return { ok: true, output: result.output.slice(-2000), spec: clean, registryUsed: firstRegistry || "default" };
  const fallback = options.fallbackRegistry || "";
  if (fallback && fallback !== firstRegistry && looksLikeNetworkFailure(result.error + "\n" + result.output)) {
    const retry = await runPnpm(withRegistry(fallback));
    if (retry.ok) return { ok: true, output: retry.output.slice(-2000), spec: clean, registryUsed: fallback, retriedWithMirror: true };
    return { ok: false, error: retry.error, output: retry.output.slice(-2000), registryUsed: fallback, retriedWithMirror: true };
  }
  return { ok: false, error: result.error, output: result.output.slice(-2000), registryUsed: firstRegistry || "default" };
}

export async function removePlugin(name) {
  const clean = String(name || "").trim();
  if (!clean) return { ok: false, error: "缺少插件包名" };
  ensureProject();
  const result = await runPnpm([...pnpmBaseArgs(), "remove", clean]);
  if (result.ok) return { ok: true, output: result.output.slice(-2000) };
  return { ok: false, error: result.error, output: result.output.slice(-2000) };
}