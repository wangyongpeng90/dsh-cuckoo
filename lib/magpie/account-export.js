/**
 * dsh-cuckoo Magpie 账号导出 / 从导出文件导入。
 * 见 docs/requirements/261229-acc3xp-magpie-account-export.md：
 * 用户要求把选中的 Magpie 账号导出成一个文件，拿到另一台电脑导入；导出只包含选中的账号。
 * 导出文件带明确格式标识与版本，完整保留凭据字段（credential 为 auth.json 的原始记录），不依赖本机路径。
 * 导入只追加缺失账号：沿用 account-import.js 的 sameImportedAccount / 幂等 / 不覆盖已有令牌原则，
 * 支持多 provider、oauth 与 api key 账号；写入由插件加载器子进程完成（与 auth.set 同一写入者），
 * 避免 loader 里的旧 auth 快照在令牌刷新时覆盖新导入的账号。
 * 本模块的返回值只在导出 / 预览路径包含凭据；错误信息、日志与预览元数据绝不回显令牌。
 */
import fs from "node:fs";
import path from "node:path";
import { isImportableAccount, mergeMagpieAccounts, providerOfKey, sameImportedAccount } from "./account-import.js";
import { providerDisplayName } from "./display-name.js";

/** 导出文件格式标识与版本；解析时严格校验，避免把 auth.json 或别的 JSON 误当导出文件导入。 */
export const EXPORT_FORMAT = "cuckoo-magpie-accounts";
export const EXPORT_VERSION = 1;
/** 导出文件上限：与 HTTP 请求体上限配套；账号凭据通常每条几百字节，2 MB 足够数百个账号。 */
export const EXPORT_MAX_BYTES = 2 * 1024 * 1024;
export const EXPORT_MAX_ACCOUNTS = 500;

const EXPORT_NOTE = "本文件由 dsh-cuckoo 导出，包含 Magpie 账号登录凭据（OAuth 令牌 / API Key）。请妥善保管，不要分享、上传或提交到代码仓库；在另一台电脑导入后，旧令牌可能因刷新轮换而失效。";

function isRecord(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function own(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function errorText(error) {
  return String(error && error.message ? error.message : error);
}

function providerMetaMap(providers) {
  const map = new Map();
  if (Array.isArray(providers)) {
    for (const p of providers) {
      if (!isRecord(p) || typeof p.id !== "string" || !p.id) continue;
      map.set(p.id, { id: p.id, name: text(p.name) || p.id, displayName: text(p.displayName) || providerDisplayName(p.id, p.name) });
    }
  } else if (isRecord(providers)) {
    for (const [id, p] of Object.entries(providers)) {
      if (!id) continue;
      const rec = isRecord(p) ? p : {};
      map.set(id, { id, name: text(rec.name) || id, displayName: text(rec.displayName) || providerDisplayName(id, rec.name) });
    }
  }
  return map;
}

function providerMetaOf(map, id) {
  return map.get(id) || { id, name: id, displayName: providerDisplayName(id) };
}

/** 账号展示名：优先用调用方（管理页快照）给的 label，其次凭据里的身份字段，最后用 key 后缀。 */
function labelOf(record, key, labels) {
  if (isRecord(labels) && text(labels[key])) return text(labels[key]).slice(0, 120);
  if (isRecord(record)) {
    for (const field of ["email", "accountId", "name", "user", "login", "label"]) {
      const value = text(record[field]);
      if (value) return value.slice(0, 120);
    }
  }
  const hash = String(key).indexOf("#");
  return hash >= 0 ? String(key).slice(hash + 1) : String(key);
}

/**
 * 生成导出对象（纯函数，不读写文件）。
 * options: { accounts, providers, keys, labels, now, appVersion }
 * - accounts: dsh-cuckoo auth.json 的账号映射（key -> OpenCode 形状凭据）
 * - providers: 已加载 provider 元数据数组（或 id -> 元数据映射），只用于写入 providerName；不在其中的账号仍可导出（按 id 回退）
 * - keys: 用户勾选的账号键列表；空选择、未知键、格式不支持的凭据都明确报错，绝不静默扩大范围
 * 返回 { ok, payload, text, fileName, count, exportedAt, providers }；失败返回 { ok: false, error }。
 */
export function exportAccounts(options = {}) {
  const accounts = options.accounts;
  if (!isRecord(accounts)) return { ok: false, error: "没有可导出的 Magpie 账号。" };
  if (!Array.isArray(options.keys)) return { ok: false, error: "请至少选择一个要导出的账号。" };
  const keys = [];
  const seen = new Set();
  for (const value of options.keys) {
    const key = text(value);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
  }
  if (keys.length === 0) return { ok: false, error: "请至少选择一个要导出的账号。" };
  if (keys.length > EXPORT_MAX_ACCOUNTS) return { ok: false, error: "一次最多导出 " + EXPORT_MAX_ACCOUNTS + " 个账号。" };
  const missing = keys.filter((key) => !own(accounts, key));
  if (missing.length > 0) {
    const list = missing.slice(0, 5).join("、") + (missing.length > 5 ? " 等 " + missing.length + " 个" : "");
    return { ok: false, error: "所选账号不存在：" + list + "。" };
  }
  const unsupported = keys.filter((key) => !isImportableAccount(accounts[key]));
  if (unsupported.length > 0) {
    const list = unsupported.slice(0, 5).join("、") + (unsupported.length > 5 ? " 等 " + unsupported.length + " 个" : "");
    return { ok: false, error: "账号凭据格式不支持导出：" + list + "。" };
  }
  const providerMap = providerMetaMap(options.providers);
  const labels = isRecord(options.labels) ? options.labels : {};
  const entries = keys.map((key) => {
    const record = accounts[key];
    const provider = providerOfKey(key);
    const meta = providerMetaOf(providerMap, provider);
    const entry = {
      provider,
      providerName: meta.displayName,
      key,
      label: labelOf(record, key, labels),
      type: record.type,
      // 凭据整条深拷贝：refresh/access/expires/domain/accountId/uid/refreshExpiresAt/tokenType/key 等字段全部保留。
      credential: structuredClone(record),
    };
    const accountId = text(record.accountId);
    if (accountId) entry.accountId = accountId;
    return entry;
  });
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const exportedAt = new Date(now).toISOString();
  const payload = {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt,
    source: "dsh-cuckoo",
    note: EXPORT_NOTE,
    accounts: entries,
  };
  const appVersion = text(options.appVersion);
  if (appVersion) payload.appVersion = appVersion;
  const textOut = JSON.stringify(payload, null, 2) + "\n";
  const fileName = "cuckoo-magpie-accounts-" + exportedAt.slice(0, 10) + ".json";
  const providerIds = [...new Set(entries.map((entry) => entry.provider))];
  return {
    ok: true,
    payload,
    text: textOut,
    fileName,
    count: entries.length,
    exportedAt,
    providers: providerIds.map((id) => providerMetaOf(providerMap, id)),
  };
}

/** 校验并归一化导出对象；任何字段缺失、类型不符、格式标识不对都返回明确错误（不回显凭据）。 */
function normalizeExportPayload(root) {
  if (!isRecord(root)) return { ok: false, error: "导出文件格式不正确：应为 dsh-cuckoo 导出的账号文件对象。" };
  if (root.format !== EXPORT_FORMAT) {
    const seen = text(root.format);
    return { ok: false, error: seen
      ? "不是 dsh-cuckoo 导出的 Magpie 账号文件（format 应为 " + EXPORT_FORMAT + "）。"
      : "不是 dsh-cuckoo 导出的 Magpie 账号文件（缺少 format 标识）。" };
  }
  if (!own(root, "version")) return { ok: false, error: "导出文件缺少版本号（version）。" };
  if (!Number.isInteger(root.version) || root.version < 1) return { ok: false, error: "导出文件版本号无效（version）。" };
  if (root.version > EXPORT_VERSION) {
    return { ok: false, error: "导出文件版本（v" + root.version + "）高于当前 dsh-cuckoo 支持的版本（v" + EXPORT_VERSION + "），请先升级 dsh-cuckoo。" };
  }
  const exportedAt = text(root.exportedAt);
  if (!exportedAt || Number.isNaN(Date.parse(exportedAt))) return { ok: false, error: "导出文件缺少有效的导出时间（exportedAt）。" };
  if (!Array.isArray(root.accounts)) return { ok: false, error: "导出文件缺少账号列表（accounts）。" };
  if (root.accounts.length === 0) return { ok: false, error: "导出文件中没有可导入的账号。" };
  if (root.accounts.length > EXPORT_MAX_ACCOUNTS) return { ok: false, error: "导出文件包含的账号过多（最多 " + EXPORT_MAX_ACCOUNTS + " 个）。" };
  const seenKeys = new Set();
  const accounts = [];
  for (let i = 0; i < root.accounts.length; i += 1) {
    const raw = root.accounts[i];
    const at = "第 " + (i + 1) + " 个账号";
    if (!isRecord(raw)) return { ok: false, error: at + "格式不正确。" };
    const provider = text(raw.provider);
    const key = text(raw.key);
    if (!provider) return { ok: false, error: at + "缺少 provider。" };
    if (!key) return { ok: false, error: at + "缺少账号键（key）。" };
    if (providerOfKey(key) !== provider) return { ok: false, error: at + "的 key（" + key + "）与 provider（" + provider + "）不一致。" };
    if (seenKeys.has(key)) return { ok: false, error: "导出文件包含重复的账号键：" + key + "。" };
    if (!isRecord(raw.credential)) return { ok: false, error: at + "（" + key + "）缺少凭据字段（credential）。" };
    const type = text(raw.credential.type);
    if (type !== "oauth" && type !== "api") return { ok: false, error: at + "（" + key + "）的凭据类型不受支持。" };
    if (raw.type !== undefined && raw.type !== type) return { ok: false, error: at + "（" + key + "）的 type 与凭据类型不一致。" };
    if (!isImportableAccount(raw.credential)) return { ok: false, error: at + "（" + key + "）的凭据缺少必要字段。" };
    seenKeys.add(key);
    accounts.push({
      provider,
      providerName: text(raw.providerName) || providerDisplayName(provider),
      key,
      label: text(raw.label) || labelOf(raw.credential, key),
      accountId: text(raw.accountId) || text(raw.credential.accountId),
      type,
      credential: raw.credential,
    });
  }
  return {
    ok: true,
    format: EXPORT_FORMAT,
    version: root.version,
    exportedAt,
    source: text(root.source) || "",
    appVersion: text(root.appVersion) || "",
    note: text(root.note) || "",
    accounts,
  };
}

/**
 * 解析并校验导出文件文本（纯函数）。
 * 返回 { ok: true, format, version, exportedAt, source, appVersion, note, accounts } 或 { ok: false, error }。
 * accounts 每项：{ provider, providerName, key, label, accountId, type, credential }，credential 保留原始全部字段。
 */
export function parseExportFile(input) {
  if (typeof input !== "string") return { ok: false, error: "导出文件内容应为文本。" };
  let raw = input;
  if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
  if (!raw.trim()) return { ok: false, error: "导出文件内容为空。" };
  if (Buffer.byteLength(raw, "utf8") > EXPORT_MAX_BYTES) {
    return { ok: false, error: "导出文件过大（上限 " + Math.round(EXPORT_MAX_BYTES / 1024 / 1024) + " MB）。" };
  }
  let root;
  try { root = JSON.parse(raw); } catch (_) { return { ok: false, error: "导出文件不是有效的 JSON，请确认选择的是 dsh-cuckoo 导出的账号文件。" }; }
  return normalizeExportPayload(root);
}

function resolveParsed(source) {
  if (typeof source === "string") return parseExportFile(source);
  if (isRecord(source) && source.format === EXPORT_FORMAT) return normalizeExportPayload(source);
  if (isRecord(source) && source.ok === true && Array.isArray(source.accounts)) return source;
  return { ok: false, error: "导出文件内容格式不正确。" };
}

/** 按调用方勾选的 key 过滤待导入账号；不传 keys 表示全部导入，传空数组/不存在的 key 都报错。 */
function resolveSelection(parsed, keys) {
  if (keys === undefined || keys === null) return { ok: true, entries: parsed.accounts };
  if (!Array.isArray(keys)) return { ok: false, error: "待导入账号列表格式不正确。" };
  const wanted = new Set(keys.map((key) => text(key)).filter(Boolean));
  if (wanted.size === 0) return { ok: false, error: "请至少选择一个要导入的账号。" };
  const entries = parsed.accounts.filter((entry) => wanted.has(entry.key));
  const found = new Set(entries.map((entry) => entry.key));
  const missing = [...wanted].filter((key) => !found.has(key));
  if (missing.length > 0) {
    return { ok: false, error: "导出文件中不存在所选账号：" + missing.slice(0, 5).join("、") + (missing.length > 5 ? " 等 " + missing.length + " 个" : "") + "。" };
  }
  return { ok: true, entries };
}

function missingProvidersOf(entries, loadedProviders) {
  if (!Array.isArray(loadedProviders)) return [];
  const installed = new Set(loadedProviders.map((id) => String(id || "")).filter(Boolean));
  return [...new Set(entries.map((entry) => entry.provider))].filter((id) => !installed.has(id));
}

function eligibleProvidersOf(entries, providers) {
  if (Array.isArray(providers)) return providers.map((id) => String(id || "")).filter(Boolean);
  // 文件导入默认不按已安装插件过滤：新电脑可能还没装对应插件，账号先落盘，装好/启用后自动出现。
  return [...new Set(entries.map((entry) => entry.provider))];
}

function statusOf(existing, entry, eligible) {
  if (eligible && !eligible.has(entry.provider)) return "ignored";
  const duplicate = Object.keys(existing).some((key) => providerOfKey(key) === entry.provider && sameImportedAccount(existing[key], entry.credential));
  return duplicate ? "existing" : "new";
}

/**
 * 预览 / 规划导入：只读计算，不修改入参、不写盘。
 * 返回每个待导入账号的元数据与状态（new / existing / ignored，绝不含凭据）、按 provider 的新增计数、
 * 以及文件里出现但当前未加载的 provider（missingProviders，供 UI 提示「需安装启用插件后显示」）。
 */
export function planExportedImport(options = {}) {
  const parsed = resolveParsed(options.source);
  if (!parsed.ok) return parsed;
  const existing = options.target === undefined ? {} : options.target;
  if (!isRecord(existing)) return { ok: false, error: "dsh-cuckoo 现有 Magpie 账号格式不正确，已停止导入以免覆盖。" };
  const selection = resolveSelection(parsed, options.keys);
  if (!selection.ok) return selection;
  const eligibleList = Array.isArray(options.providers) ? options.providers.map((id) => String(id || "")).filter(Boolean) : null;
  const eligible = eligibleList ? new Set(eligibleList) : null;
  const accounts = [];
  const byProvider = {};
  let imported = 0;
  let existingCount = 0;
  let ignored = 0;
  for (const entry of selection.entries) {
    const status = statusOf(existing, entry, eligible);
    if (status === "new") { imported += 1; byProvider[entry.provider] = (byProvider[entry.provider] || 0) + 1; }
    else if (status === "existing") existingCount += 1;
    else ignored += 1;
    accounts.push({ key: entry.key, provider: entry.provider, providerName: entry.providerName, label: entry.label, type: entry.type, status });
  }
  return {
    ok: true,
    format: parsed.format,
    version: parsed.version,
    exportedAt: parsed.exportedAt,
    appVersion: parsed.appVersion || "",
    total: parsed.accounts.length,
    selected: selection.entries.length,
    accounts,
    imported,
    existing: existingCount,
    ignored,
    skipped: 0,
    byProvider,
    missingProviders: missingProvidersOf(selection.entries, options.loadedProviders),
  };
}

/**
 * 合并导出文件中的账号到现有 auth 映射（纯函数，不写盘）。
 * 只追加缺失账号：同一 provider 下已存在同一账号时保留本地令牌，不覆盖；重复导入幂等；
 * 键冲突但账号不同时由 mergeMagpieAccounts 另开 provider#slot，绝不覆盖旧记录。
 * 返回 { ok, auth, imported, existing, ignored, skipped, byProvider, total, selected, accounts, missingProviders }。
 * 注意：auth 含全部凭据，调用方不得把它原样回传前端或写入日志。
 */
export function importExportedAccounts(options = {}) {
  const parsed = resolveParsed(options.source);
  if (!parsed.ok) return parsed;
  const existing = options.target === undefined ? {} : options.target;
  if (!isRecord(existing)) return { ok: false, error: "dsh-cuckoo 现有 Magpie 账号格式不正确，已停止导入以免覆盖。" };
  const selection = resolveSelection(parsed, options.keys);
  if (!selection.ok) return selection;
  const sourceAuth = {};
  for (const entry of selection.entries) sourceAuth[entry.key] = structuredClone(entry.credential);
  const eligible = eligibleProvidersOf(selection.entries, options.providers);
  let merged;
  try { merged = mergeMagpieAccounts(existing, sourceAuth, { providers: eligible, makeSlot: options.makeSlot }); }
  catch (error) { return { ok: false, error: "整理待导入账号失败：" + errorText(error) }; }
  const plan = planExportedImport({ source: parsed, target: existing, keys: selection.entries.map((entry) => entry.key), providers: options.providers, loadedProviders: options.loadedProviders });
  return {
    ok: true,
    auth: merged.auth,
    imported: merged.imported,
    existing: merged.existing,
    ignored: merged.ignored,
    skipped: merged.skipped,
    byProvider: merged.byProvider,
    total: parsed.accounts.length,
    selected: selection.entries.length,
    accounts: plan.ok ? plan.accounts : [],
    missingProviders: missingProvidersOf(selection.entries, options.loadedProviders),
  };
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

function writeAuthAtomic(file, value) {
  const tmp = file + ".tmp-export-import-" + process.pid + "-" + Date.now();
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

/**
 * 从导出文件文本导入到 dsh-cuckoo 的 auth.json（只写目标，写前备份原字节，原子替换）。
 * dryRun=true 只预览（不写盘、不备份）；目标已存在时只追加缺失账号，没有新增时不写盘。
 * 返回结果不含 auth 全量映射，可安全回传前端（只含计数与账号元数据）。
 */
export function importExportedFile(options = {}) {
  const targetPath = options.targetPath;
  if (typeof targetPath !== "string" || !targetPath) return { ok: false, error: "没有找到 dsh-cuckoo 的 Magpie 账号存储位置。" };
  const parsed = parseExportFile(options.text);
  if (!parsed.ok) return parsed;
  const selection = resolveSelection(parsed, options.keys);
  if (!selection.ok) return selection;
  const targetRead = readAccountsFile(targetPath);
  if (targetRead.error) return { ok: false, error: "读取 dsh-cuckoo 现有 Magpie 账号失败：" + targetRead.error + " 已停止导入以免覆盖。" };
  const existing = targetRead.missing ? {} : targetRead.value;
  const plan = planExportedImport({ source: parsed, target: existing, keys: options.keys, providers: options.providers, loadedProviders: options.loadedProviders });
  if (!plan.ok) return plan;
  if (options.dryRun === true) return { ok: true, preview: true, ...plan };
  const result = importExportedAccounts({ source: parsed, target: existing, keys: options.keys, providers: options.providers, loadedProviders: options.loadedProviders, makeSlot: options.makeSlot });
  if (!result.ok) return result;
  const meta = { accounts: plan.accounts, total: plan.total, selected: plan.selected, missingProviders: plan.missingProviders, preview: false };
  if (result.imported === 0) {
    return { ok: true, imported: result.imported, existing: result.existing, ignored: result.ignored, skipped: result.skipped, byProvider: result.byProvider, ...meta, backupCreated: false };
  }
  const rawTarget = targetRead.missing ? null : targetRead.raw;
  let targetBackup = null;
  try {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    if (rawTarget !== null) {
      targetBackup = uniqueBackupPath(targetPath, "magpie-export-import");
      fs.writeFileSync(targetBackup, rawTarget, { encoding: "utf8", flag: "wx", mode: 0o600 });
    }
    writeAuthAtomic(targetPath, result.auth);
    return { ok: true, imported: result.imported, existing: result.existing, ignored: result.ignored, skipped: result.skipped, byProvider: result.byProvider, ...meta, backupCreated: targetBackup !== null };
  } catch (error) {
    return { ok: false, error: "写入 dsh-cuckoo 的 Magpie 账号失败：" + errorText(error) + (targetBackup ? "（导入前的账号已备份）" : "") };
  }
}