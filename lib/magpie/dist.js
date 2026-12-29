/**
 * 社区插件 dist 分支回退（对齐 magpie internal/plugin/dist.go 与 store.go 的 installDist）。
 *
 * 背景（见 docs/requirements/261229-bpunyo-magpie-install-404.md）：
 * 社区仓库 magpie-community/plugins 的 publish 工作流把每个 @magpie-community 包同时
 * 打包到 dist 分支（index.json + tgz/），npm 发布走 OIDC 可信发布，但「包的第一个版本」
 * 无法用可信发布创建，需要 owner 手动发布或仓库配了 NPM_TOKEN；在那之前 npm 上没有这个包
 * （registry.npmjs.org 返回 404，npmmirror 同样没有），magpie 官方在 bun add 失败后改用
 * dist 分支的 tgz，并按 index.json 里的 sha512 校验。我们的 pnpm 安装器以前只查 npm，
 * 于是这类「registry 有、npm 还没发布」的插件必然 404。
 *
 * 通用性：只按作用域 @magpie-community/ 判断，不针对任何具体插件名；任何社区包在 npm
 * 上缺失或安装失败时都走同一条回退。dist 分支没有该包时返回明确错误，不会伪造来源。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const DIST_SCOPE = "@magpie-community/";
export const DIST_INDEX_URLS = [
  "https://raw.githubusercontent.com/magpie-community/plugins/dist/index.json",
  "https://cdn.jsdelivr.net/gh/magpie-community/plugins@dist/index.json",
];
export const DIST_TARBALL_BASES = [
  "https://raw.githubusercontent.com/magpie-community/plugins/dist/",
  "https://cdn.jsdelivr.net/gh/magpie-community/plugins@dist/",
];
const DIST_INDEX_TTL_MS = 10 * 60 * 1000;
// 与 magpie dist.go 的 distFile 一致：index 只能指向 tgz/ 下的文件名，不能跳出 dist 分支。
const DIST_FILE = /^tgz\/[A-Za-z0-9._-]+\.tgz$/;
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const PACKAGE_NAME = /^@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/i;

let indexCache = null; // { at, key, data }

export function clearDistCache() {
  indexCache = null;
}

/**
 * 解析一个安装 spec 是否适合走 dist 回退：只接受 @magpie-community/<name>、
 * 可选 @latest 或精确版本。范围版本（^1.0.0）、git / file / path 等一律不接管。
 */
export function parseDistSpec(spec) {
  const clean = String(spec || "").trim();
  if (!clean || /[\s;|&`$<>]/.test(clean)) return null;
  if (/^(github:|git\+|git:|file:|link:|npm:|\.\/|\.\.\/|\/|[a-z]:\\)/i.test(clean)) return null;
  if (clean.includes("://")) return null;
  let name = clean;
  let version = "";
  const at = clean.lastIndexOf("@");
  if (at > 0) {
    name = clean.slice(0, at);
    version = clean.slice(at + 1);
  }
  if (!name.startsWith(DIST_SCOPE) || name.length <= DIST_SCOPE.length) return null;
  if (!PACKAGE_NAME.test(name)) return null;
  if (version === "" || version === "latest") version = "latest";
  else if (!EXACT_VERSION.test(version)) return null;
  return { name, version };
}

/** dist 分支数据源顺序：官方模式 raw 在前，国内镜像模式 jsDelivr 在前。 */
export function distIndexUrls(source) {
  return source === "mirror" ? [DIST_INDEX_URLS[1], DIST_INDEX_URLS[0]] : [DIST_INDEX_URLS[0], DIST_INDEX_URLS[1]];
}

export function distTarballBases(source) {
  return source === "mirror" ? [DIST_TARBALL_BASES[1], DIST_TARBALL_BASES[0]] : [DIST_TARBALL_BASES[0], DIST_TARBALL_BASES[1]];
}

/**
 * 读 dist 分支的 index.json（约 9MB），10 分钟内复用。index 的 165 个包里既有
 * @magpie-community 的 provider 包，也有 agent/middleware 包，调用方按包名取。
 */
export async function readDistIndex(options = {}) {
  const now = Date.now();
  const ttl = Number.isFinite(options.ttlMs) ? options.ttlMs : DIST_INDEX_TTL_MS;
  const urls = Array.isArray(options.urls) && options.urls.length ? options.urls : distIndexUrls(options.source);
  const key = urls.join("|");
  if (!options.force && indexCache && indexCache.key === key && now - indexCache.at < ttl) return indexCache.data;
  const fetchImpl = typeof options.fetch === "function" ? options.fetch : fetch;
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 60000;
  let lastError = null;
  for (const url of urls) {
    try {
      const res = await fetchImpl(url, { headers: { Accept: "application/json", "User-Agent": "dsh-cuckoo" }, signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();
      if (!data || typeof data !== "object" || !data.packages || typeof data.packages !== "object") throw new Error("dist index 格式不正确");
      indexCache = { at: now, key, data };
      return data;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("社区 dist 分支不可用");
}

/** 一个包的 dist 条目：{ latest, versions }；没有返回 null。 */
export function distEntry(index, name) {
  const p = index && index.packages && typeof index.packages === "object" ? index.packages[name] : null;
  if (!p || typeof p !== "object" || !p.versions || typeof p.versions !== "object") return null;
  return { latest: typeof p.latest === "string" ? p.latest : "", versions: p.versions };
}

/** 一个包在 dist 分支上的最新版本；没有返回 ""。 */
export async function distLatestVersion(name, options = {}) {
  const index = await readDistIndex(options);
  const entry = distEntry(index, name);
  return entry ? entry.latest : "";
}

function integrityOf(buffer) {
  return "sha512-" + crypto.createHash("sha512").update(buffer).digest("base64");
}

/**
 * 下载并校验某个版本的 tgz。只有 index 指名的 sha512 与下载内容一致才返回；
 * 校验失败直接报错，不安装来源不明的包（与 magpie fetchDist 的 distTarball.add 一致）。
 */
export async function fetchDistTarball(name, version, options = {}) {
  const index = await readDistIndex(options);
  const entry = distEntry(index, name);
  if (!entry) throw new Error("社区 dist 分支没有这个包：" + name);
  const wanted = version === "latest" || !version ? entry.latest : version;
  if (!wanted) throw new Error("社区 dist 分支没有给出 " + name + " 的版本");
  const meta = entry.versions[wanted];
  if (!meta || typeof meta !== "object") throw new Error("社区 dist 分支没有 " + name + "@" + wanted);
  const file = typeof meta.file === "string" ? meta.file : "";
  if (!DIST_FILE.test(file)) throw new Error("社区 dist 分支给 " + name + "@" + wanted + " 的文件名不合法：" + file);
  const integrity = typeof meta.integrity === "string" ? meta.integrity : "";
  if (!integrity) throw new Error("社区 dist 分支没有给出 " + name + "@" + wanted + " 的 sha512，拒绝安装");
  const fetchImpl = typeof options.fetch === "function" ? options.fetch : fetch;
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 60000;
  const bases = Array.isArray(options.bases) && options.bases.length ? options.bases : distTarballBases(options.source);
  let lastError = null;
  let buffer = null;
  for (const base of bases) {
    try {
      const res = await fetchImpl(base + file, { headers: { "User-Agent": "dsh-cuckoo" }, signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) throw new Error("HTTP " + res.status);
      buffer = Buffer.from(await res.arrayBuffer());
      break;
    } catch (error) {
      lastError = error;
    }
  }
  if (!buffer) throw lastError || new Error("下载 " + file + " 失败");
  const got = integrityOf(buffer);
  if (got !== integrity) throw new Error(name + "@" + wanted + " 的 dist tarball 与 index 的 sha512 不一致（期望 " + integrity + "，实际 " + got + "）");
  return { name, version: wanted, file: path.basename(file), data: buffer };
}

/**
 * 从 dist 分支安装一个 @magpie-community 包：下载并校验 tgz → 放到 plugins/dist/ →
 * 用 pnpm 按本地 tarball 安装。pnpm 会把依赖记成 file:dist/<tgz>，readInstalled 会从
 * 已安装的 package.json 读真实版本号，更新检查也能用 dist latest 比较。
 * options.runPnpm(args) 由 install.js 注入（复用同一个 pnpm 与 store）；测试可注入桩。
 */
export async function installFromDist(spec, options = {}) {
  const wanted = parseDistSpec(spec);
  if (!wanted) return { ok: false, applicable: false, error: "不是 @magpie-community 作用域的包，dist 分支不接管：" + String(spec || "") };
  const distDir = options.distDir || "";
  if (!distDir) return { ok: false, applicable: true, error: "缺少 dist 目录" };
  let tarball;
  try {
    tarball = await fetchDistTarball(wanted.name, wanted.version, options);
  } catch (error) {
    return { ok: false, applicable: true, error: String(error && error.message ? error.message : error) };
  }
  try {
    fs.mkdirSync(distDir, { recursive: true });
    const target = path.join(distDir, tarball.file);
    const tmp = target + ".tmp-" + process.pid + "-" + Date.now();
    fs.writeFileSync(tmp, tarball.data);
    fs.renameSync(tmp, target);
  } catch (error) {
    return { ok: false, applicable: true, error: "写入 dist tarball 失败：" + String(error && error.message ? error.message : error) };
  }
  if (typeof options.runPnpm !== "function") return { ok: false, applicable: true, error: "缺少 pnpm 执行器" };
  const relative = "./dist/" + tarball.file;
  const result = await options.runPnpm(["add", "--save-exact", relative]);
  if (result && result.ok) {
    return { ok: true, spec: wanted.name, version: tarball.version, installSource: "dist", registryUsed: "dist", output: String(result.output || "").slice(-2000) };
  }
  return {
    ok: false, applicable: true, installSource: "dist", version: tarball.version,
    error: (result && result.error) || "pnpm 安装 dist tarball 失败",
    output: String((result && result.output) || "").slice(-2000),
  };
}
