/**
 * 从独立 Magpie 客户端导入（只读复制）账号到 dsh-cuckoo 的 Magpie 数据目录。
 * 见 docs/requirements/261229-af8500-magpie-account-import.md：
 * 用户要求只导入：Magpie 的 plugin-auth.json 是只读来源，任何路径都不删除、不移出、不改写或加锁它。
 * 只在 dsh-cuckoo 侧追加缺失账号；已有账号、键、令牌全部保留，重复导入幂等。
 * 刷新令牌可能轮换；两边各自运行可能使其中一方失效，这属于用户的独立登录状态，不在导入时清理源。
 * 写入由插件加载器子进程完成，与插件的 auth.set 保持同一写入者，避免 loader 里的旧快照覆盖新账号。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** 独立 Magpie 安装模式的配置目录（与 Magpie internal/appdir 一致）：支持绝对 XDG_CONFIG_HOME；不处理便携 data 目录。 */
export function magpieAuthSourcePath(env = process.env, home = os.homedir()) {
  const xdg = typeof env.XDG_CONFIG_HOME === "string" ? env.XDG_CONFIG_HOME.trim() : "";
  const base = xdg && path.isAbsolute(xdg) ? xdg : path.join(home, ".config");
  return path.join(base, "magpie", "plugin-auth.json");
}

function isRecord(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function own(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function providerOfKey(key) {
  return String(key).split("#")[0];
}

/** 可用的 OpenCode 形状账号：OAuth 至少有 access/refresh，API Key 至少有 key。 */
export function isImportableAccount(record) {
  if (!isRecord(record)) return false;
  if (record.type === "oauth") return !!(text(record.access) || text(record.refresh));
  if (record.type === "api") return typeof record.key === "string" && record.key.length > 0;
  return false;
}

function enterpriseOf(record) {
  return text(record.enterpriseId) || (isRecord(record.metadata) ? text(record.metadata.enterpriseId) : "");
}

/**
 * 判断两条同一 provider 下的凭据是否指向同一个账号。
 * 不直接复用 loader-host 的 sameAccount：WorkBuddy 同一个人可有不同企业账号，
 * uid 相同但 enterpriseId 明确不同（或一边缺少）时不能当成同一个账号覆盖/去重。
 */
export function sameImportedAccount(a, b) {
  if (!isRecord(a) || !isRecord(b) || a.type !== b.type) return false;
  if (a.type === "api") return typeof a.key === "string" && a.key.length > 0 && a.key === b.key;
  if (a.type !== "oauth") return false;
  const aidA = text(a.accountId);
  const aidB = text(b.accountId);
  const uidA = text(a.uid);
  const uidB = text(b.uid);
  // WorkBuddy 同一个人可有个人版与团队版：uid 可能相同，租户明确不同就不能合并。
  const entA = enterpriseOf(a).toLowerCase();
  const entB = enterpriseOf(b).toLowerCase();
  if (entA && entB && entA !== entB) return false;
  if (aidA && aidB) {
    if (aidA.toLowerCase() !== aidB.toLowerCase()) return false;
    if (entA || entB) return entA === entB; // 一边缺企业信息时不能确认同租户。
    return true;
  }
  if (uidA && uidB) {
    if (uidA.toLowerCase() !== uidB.toLowerCase()) return false;
    if (entA || entB) return entA === entB;
    return true;
  }
  for (const field of ["email", "user", "login"]) {
    const x = text(a[field]).toLowerCase();
    const y = text(b[field]).toLowerCase();
    if (x && y && x === y) return true;
  }
  const emailA = isRecord(a.metadata) ? text(a.metadata.email).toLowerCase() : "";
  const emailB = isRecord(b.metadata) ? text(b.metadata.email).toLowerCase() : "";
  if (emailA && emailB && emailA === emailB) return true;
  // 没有稳定身份字段的旧式凭据，只认同一份 refresh/access（重复导入幂等）。
  if (text(a.refresh) && text(a.refresh) === text(b.refresh)) return true;
  if (text(a.access) && text(a.access) === text(b.access)) return true;
  return false;
}

function defaultSlot() {
  return Math.random().toString(36).slice(2, 8).padEnd(6, "0");
}

/** 同 provider 的主键（无 #）优先保留；键冲突但账号不同时另开 provider#slot，绝不覆盖旧记录。 */
function allocateKey(auth, provider, preferred, makeSlot) {
  const validPreferred = preferred === provider || preferred.startsWith(provider + "#");
  if (validPreferred && !own(auth, preferred)) return preferred;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const slot = String(makeSlot() || "").replace(/[^a-z0-9]/gi, "").slice(0, 12);
    if (!slot) continue;
    const key = provider + "#" + slot;
    if (!own(auth, key)) return key;
  }
  throw new Error("无法为导入账号分配唯一键");
}

/** 纯合并：只读两份映射，返回新映射与计数，不修改入参。 */
export function mergeMagpieAccounts(existingAuth, sourceAuth, options = {}) {
  const eligible = new Set((Array.isArray(options.providers) ? options.providers : []).map((x) => String(x || "")).filter(Boolean));
  const next = { ...existingAuth };
  const stats = { imported: 0, existing: 0, ignored: 0, skipped: 0, byProvider: {} };
  const makeSlot = typeof options.makeSlot === "function" ? options.makeSlot : defaultSlot;
  for (const [key, record] of Object.entries(sourceAuth || {})) {
    const provider = providerOfKey(key);
    if (!eligible.has(provider)) { stats.ignored += 1; continue; }
    if (!isImportableAccount(record)) { stats.skipped += 1; continue; }
    const duplicate = Object.keys(next).some((k) => providerOfKey(k) === provider && sameImportedAccount(next[k], record));
    if (duplicate) { stats.existing += 1; continue; }
    const targetKey = allocateKey(next, provider, key, makeSlot);
    next[targetKey] = record;
    stats.imported += 1;
    stats.byProvider[provider] = (stats.byProvider[provider] || 0) + 1;
  }
  return { auth: next, ...stats };
}

function errorText(error) {
  return String(error && error.message ? error.message : error);
}

function canonicalPath(file) {
  try { return fs.realpathSync(file); } catch (_) { return path.resolve(file); }
}

/** 源和目标是同一账号文件时，写目标就等于写 Magpie；必须拒绝，保证只导入、不碰源。 */
function sameFilePath(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) return false;
  const left = canonicalPath(a);
  const right = canonicalPath(b);
  const norm = (p) => process.platform === "win32" ? p.toLowerCase() : p;
  if (norm(left) === norm(right)) return true;
  try { const x = fs.statSync(left), y = fs.statSync(right); return x.dev === y.dev && x.ino === y.ino; } catch (_) { return false; }
}

function writeAuthAtomic(file, value) {
  const tmp = file + ".tmp-import-" + process.pid + "-" + Date.now();
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (error) {
    try { fs.unlinkSync(tmp); } catch (_) { /* 临时文件可能还没创建或已被 rename */ }
    throw error;
  }
}

function uniqueBackupPath(file, suffix) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  let candidate = file + ".bak-" + suffix + "-" + stamp;
  for (let i = 1; fs.existsSync(candidate); i += 1) candidate = file + ".bak-" + suffix + "-" + stamp + "-" + i;
  return candidate;
}

function readAccountsFile(file) {
  let raw;
  try { raw = fs.readFileSync(file, "utf8"); } catch (error) {
    if (error && error.code === "ENOENT") return { missing: true };
    return { error: errorText(error) };
  }
  try {
    const value = JSON.parse(raw);
    if (!isRecord(value)) return { error: "账号文件格式不正确：应为账号键值映射。" };
    return { raw, value };
  } catch (_) { return { error: "账号文件不是有效的 JSON。" }; }
}

/**
 * 读 Magpie 账号文件并只导入到 dsh-cuckoo；只返回计数，绝不返回或记录凭据内容。
 * 源文件只读：不删除账号、不移出、不修改、不加锁、不备份；只在目标不存在时创建或追加缺失账号。
 * 目标已有内容时先备份原字节，重复点击无新增则不再写盘。options.dryRun=true 只预览。
 */
export function importMagpieAccounts(options = {}) {
  const sourcePath = options.sourcePath || magpieAuthSourcePath();
  const targetPath = options.targetPath;
  if (!targetPath) return { ok: false, error: "没有找到 dsh-cuckoo 的 Magpie 账号存储位置。" };
  // 即使调用方绕过 loader，也绝不允许写回 Magpie 的账号文件。
  if (sameFilePath(sourcePath, targetPath)) return { ok: false, error: "Magpie 账号文件与 dsh-cuckoo 使用的是同一个文件，无法只导入而不修改 Magpie。" };
  return performImport({ sourcePath, targetPath, providers: options.providers, makeSlot: options.makeSlot, preview: options.dryRun === true });
}

function performImport({ sourcePath, targetPath, providers, makeSlot, preview }) {
  const sourceRead = readAccountsFile(sourcePath);
  if (sourceRead.missing) return { ok: false, error: "没有找到 Magpie 的账号文件（" + sourcePath + "）。请先安装并登录 Magpie 客户端。" };
  if (sourceRead.error) return { ok: false, error: "读取 Magpie 账号文件失败：" + sourceRead.error };
  const targetRead = readAccountsFile(targetPath);
  if (targetRead.error) return { ok: false, error: "读取 dsh-cuckoo 现有 Magpie 账号失败：" + targetRead.error + " 已停止导入以免覆盖。" };
  const existing = targetRead.missing ? {} : targetRead.value;
  let merged;
  try { merged = mergeMagpieAccounts(existing, sourceRead.value, { providers, makeSlot }); } catch (error) { return { ok: false, error: "整理待导入账号失败：" + errorText(error) }; }
  const stats = { imported: merged.imported, existing: merged.existing, ignored: merged.ignored, skipped: merged.skipped, byProvider: merged.byProvider };
  if (preview) return { ok: true, ...stats, preview: true };
  if (stats.imported === 0) return { ok: true, ...stats, backupCreated: false };
  const rawTarget = targetRead.missing ? null : targetRead.raw;
  let targetBackup = null;
  try {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    if (rawTarget !== null) {
      targetBackup = uniqueBackupPath(targetPath, "magpie-import");
      fs.writeFileSync(targetBackup, rawTarget, { encoding: "utf8", flag: "wx", mode: 0o600 });
    }
    writeAuthAtomic(targetPath, merged.auth);
    return { ok: true, ...stats, backupCreated: targetBackup !== null };
  } catch (error) {
    return { ok: false, error: "写入 dsh-cuckoo 的 Magpie 账号失败：" + errorText(error) + (targetBackup ? "（导入前的账号已备份）" : "") };
  }
}
