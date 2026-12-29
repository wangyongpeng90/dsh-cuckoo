/**
 * Install / remove magpie plugins with the pnpm + Node that DSH itself bundles.
 *
 * DSH desktop ships node + pnpm under resources/runtime/primary-runtime/dependencies
 * (it has no npm). The runtime directory is located from the Electron executable,
 * DSH_INSTALL_DIR and ~/.dsh/dsh-runtimes; if none is found we fall back to a pnpm
 * on PATH. --dir and --store-dir always point inside our data dir so a pnpm run
 * never touches the current working directory or a global store.
 *
 * 社区包 @magpie-community/* 的 npm 缺失/失败回退到社区仓库 dist 分支的 tarball
 * （见 ./dist.js 与 docs/requirements/261229-bpunyo-magpie-install-404.md）：
 * npm 上还没有首个版本时（magpie 官方同样如此），pnpm add 会 404，这里改为下载
 * dist 分支的 tgz、校验 sha512 后按本地 tarball 安装，对任意社区包通用。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { distDir, pluginsDir, pnpmStoreDir } from "./store.js";
import { installFromDist, parseDistSpec } from "./dist.js";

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

// 404 / 包不存在 / 没有匹配版本：确定性的「npm 上没有」，不是网络抖动，不该换镜像重试。
// 见 docs/requirements/261229-bpunyo-magpie-install-404.md：以前 ERR_PNPM_FETCH 整段算网络错误，
// 404 也会再用 npmmirror 重试一次，最终只给用户看 npmmirror 的 404，误以为是镜像/网络问题。
const NOT_FOUND_RE = /ERR_PNPM_FETCH_404|ERR_PNPM_NO_MATCHING_VERSION|\bE404\b|Not Found - 404|404 Not Found|is not in the npm registry|No matching version found|could not be found in the npm registry|404.*not found/i;
// 401/403/400 等：请求被拒（鉴权/包名不合法/范围版本写错），换镜像重试同样无意义，也不该回退 dist。
const REJECTED_RE = /ERR_PNPM_FETCH_40[0-3]\b|ERR_PNPM_FETCH_40[5-9]\b|\bE40[0135-9]\b|401 Unauthorized|403 Forbidden|E401|E403|ERR_PNPM_INVALID_SPEC|ERR_PNPM_UNSUPPORTED_PROTOCOL/i;
// 真正的网络/传输/服务端暂时不可用：换镜像或换官方源可能成功。
const NETWORK_RE = /ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ERR_SOCKET_TIMEOUT|ERR_PNPM_META_FETCH_FAIL|ERR_PNPM_FETCH_40[89]\b|ERR_PNPM_FETCH_429\b|ERR_PNPM_FETCH_5\d\d\b|fetch failed|network|socket hang up|timed? ?out|超时|(?:HTTP|status|code)[ :]+(?:408|429|50[234])\b|(?:408|429|50[234])\s+(?:Request Timeout|Too Many Requests|Service Unavailable|Bad Gateway|Gateway Timeout)/i;

/** 安装失败分类：'not-found' | 'rejected' | 'network' | 'other'。 */
export function classifyInstallFailure(text) {
  const s = String(text || "");
  if (NOT_FOUND_RE.test(s)) return "not-found";
  if (REJECTED_RE.test(s)) return "rejected";
  if (NETWORK_RE.test(s)) return "network";
  return "other";
}

/** 网络类安装失败（可用镜像重试）：只认真正的网络/超时/5xx，404 等确定性失败不算。 */
export function looksLikeNetworkFailure(text) {
  return classifyInstallFailure(text) === "network";
}

/** 从已安装目录或 spec 推出真实版本号（file:dist/<name>-<version>.tgz 不能当版本号用）。 */
export function versionFromSpecOrDisk(name, spec) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(pluginsDir(), "node_modules", name, "package.json"), "utf8"));
    if (pkg && typeof pkg.version === "string" && pkg.version) return pkg.version;
  } catch (_) { /* 还没装好或已卸载 */ }
  const m = /(?:^|[-/])(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\.tgz$/i.exec(String(spec || ""));
  if (m) return m[1];
  return String(spec || "");
}

function cleanSpec(spec) {
  const clean = String(spec || "").trim();
  if (!clean) return { error: "缺少 npm 包名" };
  if (/[\s;|&`$<>]/.test(clean)) return { error: "包名不合法" };
  return { clean };
}

/** 组合安装失败信息：npm 原因 + dist 回退原因，避免只抛一段底层 pnpm 输出。 */
function failureMessage({ spec, npmError, npmOutput, kind, distError, retriedWithMirror, distApplicable }) {
  const name = String(spec || "").split("@").slice(0, 2).join("@") || String(spec || "");
  const head = kind === "not-found"
    ? "npm 上没有这个包：" + name + "（可能尚未发布、名称有误或已下架）"
    : kind === "rejected"
      ? "npm 拒绝了安装请求：" + name
      : kind === "network"
        ? "网络错误，安装失败：" + name
        : "安装失败：" + name;
  const parts = [head];
  if (kind === "not-found") {
    parts.push(retriedWithMirror ? "官方源与镜像都返回 404，这不是网络问题。" : "当前 npm 源返回 404，这不是网络问题（未重试镜像）。");
  } else if (kind === "rejected") {
    parts.push("请检查包名/版本写法，或该包是否要求登录/权限。");
  } else if (kind === "network") {
    parts.push("已尝试官方源与镜像仍无法完成，请检查网络或代理后重试。");
  }
  if (distError) parts.push("社区 dist 分支回退也失败：" + distError);
  else if (kind === "not-found" && distApplicable === false) parts.push("这个包不在 @magpie-community 作用域，没有社区 dist 分支可回退。");
  const detail = String(npmError || npmOutput || "").trim().slice(-500);
  if (detail) parts.push("pnpm：" + detail);
  return parts.join(" ");
}

/**
 * Install one npm spec (name, name@version, …) into the plugins project.
 * options.registry：给 pnpm 传 --registry=<url>（国内镜像）；options.fallbackRegistry：官方源安装遇到网络错误时
 * 自动改用这个镜像重试一次（结果里 registryUsed 标明实际用的源）。
 * options.source：'official' | 'mirror'，决定 dist 分支回退时 raw / jsDelivr 的顺序。
 * options.distFallback === false 可关闭 dist 回退（测试用）；options.dist 可注入 dist 选项（测试用）。
 */
export async function installPlugin(spec, options = {}) {
  const checked = cleanSpec(spec);
  if (checked.error) return { ok: false, error: checked.error };
  const clean = checked.clean;
  ensureProject();
  // 仅单测注入：生产走 runPnpm（DSH 自带 node + pnpm）。见 scripts/test-magpie-install-404.mjs。
  const run = typeof options.runPnpm === "function" ? options.runPnpm : runPnpm;
  const withRegistry = (registry) => [...pnpmBaseArgs(), "add", "--save-exact", ...(registry ? ["--registry=" + registry] : []), clean];
  const firstRegistry = options.registry || "";
  const source = options.source || (firstRegistry === "https://registry.npmmirror.com" ? "mirror" : "official");
  let result = await run(withRegistry(firstRegistry));
  let retriedWithMirror = false;
  let registryUsed = firstRegistry || "default";
  if (result.ok) {
    const pkgName = clean.startsWith("@") ? clean.split("@").slice(0, 2).join("@") : clean.split("@")[0];
    return { ok: true, output: result.output.slice(-2000), spec: clean, registryUsed, installSource: "npm", version: versionFromSpecOrDisk(pkgName, clean) };
  }
  let kind = classifyInstallFailure(result.error + "\n" + result.output);
  const fallback = options.fallbackRegistry || "";
  // 只有真正的网络错误才换镜像重试；404 / 401 / 403 等确定性失败不重试（见 classifyInstallFailure）。
  if (fallback && fallback !== firstRegistry && kind === "network") {
    const retry = await run(withRegistry(fallback));
    retriedWithMirror = true;
    registryUsed = fallback;
    if (retry.ok) {
      const pkgName = clean.startsWith("@") ? clean.split("@").slice(0, 2).join("@") : clean.split("@")[0];
      return { ok: true, output: retry.output.slice(-2000), spec: clean, registryUsed, retriedWithMirror: true, installSource: "npm", version: versionFromSpecOrDisk(pkgName, clean) };
    }
    result = retry;
    kind = classifyInstallFailure(result.error + "\n" + result.output);
  }
  // 社区包回退：npm 上没有/装不上时，从社区仓库 dist 分支取 tarball（对齐 magpie 的 installDist）。
  // 只对 @magpie-community/ 作用域生效，任何社区包一视同仁；被拒（401/403/400）不接管。
  let distError = "";
  const distApplicable = !!parseDistSpec(clean);
  if (options.distFallback !== false && kind !== "rejected" && kind !== "other" && distApplicable) {
    const dist = await installFromDist(clean, {
      ...(options.dist || {}),
      source,
      distDir: distDir(),
      runPnpm: (args) => run([...pnpmBaseArgs(), ...args]),
    });
    if (dist.ok) {
      return { ok: true, output: dist.output || "", spec: dist.spec, registryUsed: "dist", retriedWithMirror, installSource: "dist", version: dist.version };
    }
    if (dist.applicable) distError = dist.error || "dist 回退失败";
  }
  return {
    ok: false,
    error: failureMessage({ spec: clean, npmError: result.error, npmOutput: result.output, kind, distError, retriedWithMirror, distApplicable }),
    output: result.output.slice(-2000),
    registryUsed,
    retriedWithMirror,
    failureKind: kind,
    distError,
  };
}

export async function removePlugin(name) {
  const clean = String(name || "").trim();
  if (!clean) return { ok: false, error: "缺少插件包名" };
  ensureProject();
  const result = await runPnpm([...pnpmBaseArgs(), "remove", clean]);
  if (result.ok) return { ok: true, output: result.output.slice(-2000) };
  return { ok: false, error: result.error, output: result.output.slice(-2000) };
}
