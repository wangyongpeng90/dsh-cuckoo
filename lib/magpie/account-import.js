/**
 * 从独立 Magpie 客户端迁移账号到 dsh-cuckoo 的 Magpie 数据目录。
 * 见 docs/requirements/261229-af8500-magpie-account-import.md：
 * WorkBuddy / Trae / Qoder 等 OAuth 的 refresh token 会在刷新时轮换，两个进程各自持有同一份会互相踢下线。
 * 因此默认「导入」采用安全移交：先写 dsh-cuckoo（含原账号备份），成功后再从 Magpie 的 plugin-auth.json
 * 移除本次真正新增的账号（同样留备份）；已有账号一律不动。整个过程不回写 Magpie 的令牌，不删除已有登录。
 * 写入由插件加载器子进程完成，与插件的 auth.set 保持同一写入者，避免 loader 内存里的旧快照覆盖新账号。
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
  const stats = { imported: 0, existing: 0, ignored: 0, skipped: 0, byProvider: {}, addedKeys: [] };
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
    stats.addedKeys.push(key);
  }
  return { auth: next, ...stats };
}

function errorText(error) {
  return String(error && error.message ? error.message : error);
}

function canonicalPath(file) {
  try { return fs.realpathSync(file); } catch (_) { return path.resolve(file); }
}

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

// 与 Magpie internal/plugin/store.go 的 authLockStale / lockAuth 一致：plugin-auth.json.lock 由 O_EXCL 创建。
const AUTH_LOCK_STALE_MS = 10000;
const sleepCell = new Int32Array(new SharedArrayBuffer(4));

function withSourceLock(file, options, fn) {
  const lock = file + ".lock";
  const staleMs = Number.isFinite(options.lockStaleMs) ? options.lockStaleMs : AUTH_LOCK_STALE_MS;
  const waitMs = Number.isFinite(options.lockTimeoutMs) ? options.lockTimeoutMs : 3000;
  const started = Date.now();
  let held = false;
  while (!held) {
    try { const fd = fs.openSync(lock, "wx", 0o600); fs.closeSync(fd); held = true; break; } catch (error) {
      if (!error || (error.code !== "EEXIST" && error.code !== "EPERM")) throw error;
      let stale = false;
      try { stale = Date.now() - fs.statSync(lock).mtimeMs > staleMs; } catch (_) { continue; /* 刚被释放 */ }
      if (stale) { try { fs.unlinkSync(lock); } catch (_) { /* 另一个进程先清理了 */ } continue; }
      if (Date.now() - started >= waitMs) throw new Error("Magpie 正在写入账号，请稍后重试。");
      Atomics.wait(sleepCell, 0, 0, 20);
    }
  }
  try { return fn(); } finally { try { fs.unlinkSync(lock); } catch (_) { /* 已不存在 */ } }
}

function statsOf(merged) {
  return { imported: merged.imported, existing: merged.existing, ignored: merged.ignored, skipped: merged.skipped, byProvider: merged.byProvider };
}

function rollbackTarget(targetPath, rawTarget) {
  try {
    if (rawTarget === null) fs.unlinkSync(targetPath);
    else fs.writeFileSync(targetPath, rawTarget, { encoding: "utf8", mode: 0o600 });
    return true;
  } catch (_) { return false; }
}

/**
 * 读 Magpie 账号文件并导入 dsh-cuckoo；只返回计数，绝不返回或记录凭据内容。
 * options.dryRun=true 只预览（不加锁、不写盘）；options.transfer=true 时把本次新增账号从 Magpie 移除，
 * 这样轮换型 refresh token 只由 dsh-cuckoo 持有。文件锁只覆盖本次读写；确认前应退出独立 Magpie，
 * 防止其内存中的会话继续刷新或回写。默认 false 用于纯复制/底层测试。
 */
export function importMagpieAccounts(options = {}) {
  const sourcePath = options.sourcePath || magpieAuthSourcePath();
  const targetPath = options.targetPath;
  if (!targetPath) return { ok: false, error: "没有找到 dsh-cuckoo 的 Magpie 账号存储位置。" };
  const preview = options.dryRun === true;
  const transfer = options.transfer === true && !preview;
  // 防御性检查：即使调用方绕过 loader，也绝不允许把源和目标是同一文件的账号“移交”掉。
  if (transfer && sameFilePath(sourcePath, targetPath)) return { ok: false, error: "Magpie 账号文件与 dsh-cuckoo 使用的是同一个文件，无法移交。" };
  const run = () => performImport({ ...options, sourcePath, targetPath, preview, transfer });
  if (!transfer) return run();
  try { return withSourceLock(sourcePath, options, run); } catch (error) { return { ok: false, error: errorText(error) === "Magpie 正在写入账号，请稍后重试。" ? errorText(error) : "无法取得 Magpie 账号文件锁：" + errorText(error) }; }
}

function performImport({ sourcePath, targetPath, providers, makeSlot, preview, transfer }) {
  const sourceRead = readAccountsFile(sourcePath);
  if (sourceRead.missing) return { ok: false, error: "没有找到 Magpie 的账号文件（" + sourcePath + "）。请先安装并登录 Magpie 客户端。" };
  if (sourceRead.error) return { ok: false, error: "读取 Magpie 账号文件失败：" + sourceRead.error };
  const targetRead = readAccountsFile(targetPath);
  if (targetRead.error) return { ok: false, error: "读取 dsh-cuckoo 现有 Magpie 账号失败：" + targetRead.error + " 已停止导入以免覆盖。" };
  const existing = targetRead.missing ? {} : targetRead.value;
  let merged;
  try { merged = mergeMagpieAccounts(existing, sourceRead.value, { providers, makeSlot }); } catch (error) { return { ok: false, error: "整理待导入账号失败：" + errorText(error) }; }
  const stats = statsOf(merged);
  if (preview) return { ok: true, ...stats, preview: true };
  if (stats.imported === 0) return { ok: true, ...stats, backupCreated: false, movedFromSource: false, sourceBackupCreated: false };
  const rawTarget = targetRead.missing ? null : targetRead.raw;
  let targetBackup = null;
  let sourceBackup = null;
  try {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    if (rawTarget !== null) {
      targetBackup = uniqueBackupPath(targetPath, "magpie-import");
      fs.writeFileSync(targetBackup, rawTarget, { encoding: "utf8", flag: "wx", mode: 0o600 });
    }
    writeAuthAtomic(targetPath, merged.auth);
  } catch (error) {
    return { ok: false, error: "写入 dsh-cuckoo 的 Magpie 账号失败：" + errorText(error) + (targetBackup ? "（导入前的账号已备份）" : "") };
  }
  if (!transfer) return { ok: true, ...stats, backupCreated: targetBackup !== null, movedFromSource: false, sourceBackupCreated: false };
  try {
    // 释放锁前再读源文件：如果等待期间 Magpie 自己刷新了令牌，不能按旧快照删除它刚写入的新登录。
    if (fs.readFileSync(sourcePath, "utf8") !== sourceRead.raw) throw new Error("Magpie 的账号文件在导入期间发生了变化");
    const remaining = { ...sourceRead.value };
    for (const key of merged.addedKeys) delete remaining[key];
    sourceBackup = uniqueBackupPath(sourcePath, "dsh-cuckoo-import");
    fs.writeFileSync(sourceBackup, sourceRead.raw, { encoding: "utf8", flag: "wx", mode: 0o600 });
    writeAuthAtomic(sourcePath, remaining);
    return { ok: true, ...stats, backupCreated: targetBackup !== null, movedFromSource: true, sourceBackupCreated: true };
  } catch (error) {
    const restored = rollbackTarget(targetPath, rawTarget);
    return { ok: false, error: "从 Magpie 移除已导入账号失败：" + errorText(error) + "；" + (restored ? "已回滚 dsh-cuckoo 账号，未导入。" : "dsh-cuckoo 账号回滚也失败，请用备份恢复。") + (targetBackup ? "（dsh-cuckoo 备份已保留）" : "") };
  }
}
