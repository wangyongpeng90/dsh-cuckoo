/** Magpie 插件的数据文件：插件安装目录、已安装清单、登录态。与 magpie 自己的数据目录完全隔离。 */
import fs from "node:fs";
import path from "node:path";
import { dataDir } from "../store.js";
import { parseQuotaLimit } from "./quota-limit.js";

export function magpieDir() {
  return path.join(dataDir(), "magpie");
}

export function pluginsDir() {
  return path.join(magpieDir(), "plugins");
}

export function pnpmStoreDir() {
  return path.join(magpieDir(), "pnpm-store");
}

/** 社区 dist 分支回退安装的 tarball 存放目录（对齐 magpie 的 plugins/dist）。 */
export function distDir() {
  return path.join(pluginsDir(), "dist");
}

export function authPath() {
  return path.join(magpieDir(), "auth.json");
}

export function statePath() {
  return path.join(magpieDir(), "state.json");
}

export function registryCachePath() {
  return path.join(magpieDir(), "registry-cache.json");
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (_) { return fallback; }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp-" + process.pid + "-" + Date.now();
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

/** The magpie data directory's own state: which installed plugins are turned off. */
export function readState() {
  const raw = readJson(statePath(), {});
  return { disabled: Array.isArray(raw && raw.disabled) ? raw.disabled.filter((x) => typeof x === "string") : [] };
}

export function writeState(next) {
  writeJson(statePath(), next);
  return next;
}

/** Installed plugins, read from the pnpm project's package.json dependencies plus the enable state. */
export function readInstalled() {
  const pkg = readJson(path.join(pluginsDir(), "package.json"), null);
  const deps = pkg && pkg.dependencies && typeof pkg.dependencies === "object" ? pkg.dependencies : {};
  const disabled = new Set(readState().disabled);
  return Object.entries(deps)
    .filter(([name]) => typeof name === "string" && name.length > 0)
    .map(([name, spec]) => {
      // 从 dist 分支 tarball 装的依赖记成 file:dist/<name>-<version>.tgz（或 ./dist/...），
      // 不是 semver：版本号以已安装包的 package.json 为准，其次从文件名解析。
      // 见 docs/requirements/261229-bpunyo-magpie-install-404.md。
      const raw = String(spec || "");
      let version = raw;
      let source = "npm";
      if (/^(?:file:)?\.?\/?dist\//i.test(raw)) {
        source = "dist";
        version = "";
        try {
          const meta = readJson(path.join(pluginTarget(name), "package.json"), null);
          if (meta && typeof meta.version === "string" && meta.version) version = meta.version;
        } catch (_) { /* 还没装好或已卸载 */ }
        if (!version) {
          const m = /(?:^|[-/])(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\.tgz$/i.exec(raw);
          if (m) version = m[1];
        }
        if (!version) version = raw;
      }
      return { name, version, spec: raw, source, enabled: !disabled.has(name) };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function setPluginEnabled(name, enabled) {
  const state = readState();
  const set = new Set(state.disabled);
  if (enabled) set.delete(name); else set.add(name);
  return writeState({ ...state, disabled: [...set] });
}

export function pluginTarget(name) {
  return path.join(pluginsDir(), "node_modules", name);
}

/** Read the OpenCode-shaped auth map: key -> { type: 'api' | 'oauth', ... }. */
export function readAuth() {
  const raw = readJson(authPath(), {});
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
}

export function writeAuth(all) {
  writeJson(authPath(), all);
  return all;
}

export function removeAccount(provider, account) {
  const all = readAuth();
  if (!(account in all)) return false;
  if (provider && account.split("#")[0] !== provider) return false;
  delete all[account];
  writeAuth(all);
  return true;
}

/** Accounts belonging to one provider id, primary (bare id) first. */
export function accountsOf(all, provider) {
  return Object.keys(all)
    .filter((key) => key === provider || key.startsWith(provider + "#"))
    .sort((a, b) => (a === provider ? -1 : b === provider ? 1 : a < b ? -1 : a > b ? 1 : 0));
}

export function checkinStatePath() {
  return path.join(magpieDir(), "checkin-state.json");
}

/** 自动签到开关（auto[provider]）与每个账号最近一次签到结果（results[account]）。 */
export function prefsPath() {
  return path.join(magpieDir(), "prefs.json");
}

/** 用户偏好：每个 provider 启用的模型（modelSelection）与插件 auth.options 的开关值（options）。 */
export function readPrefs() {
  const raw = readJson(prefsPath(), {});
  const modelSelection = raw && raw.modelSelection && typeof raw.modelSelection === "object" ? raw.modelSelection : {};
  const options = raw && raw.options && typeof raw.options === "object" ? raw.options : {};
  const modelSettings = raw && raw.modelSettings && typeof raw.modelSettings === "object" ? raw.modelSettings : {};
  const routing = raw && raw.routing && typeof raw.routing === "object" ? raw.routing : {};
  const marketSource = raw && raw.marketSource === "mirror" ? "mirror" : "official";
  // 额度优先（quota）的「额度使用上限」：provider → 1–100 的整数百分比（默认 80）。
  // 旧 prefs.json 没有这个字段，或值不是合法整数时按默认 80 读；其它 provider 的配置保留。
  // 见 docs/requirements/261229-o6npsf-magpie-quota-usage-limit.md。
  const quotaLimit = {};
  if (raw && raw.quotaLimit && typeof raw.quotaLimit === "object" && !Array.isArray(raw.quotaLimit)) {
    for (const [provider, value] of Object.entries(raw.quotaLimit)) {
      const n = parseQuotaLimit(value);
      if (n != null) quotaLimit[provider] = n;
    }
  }
  return { modelSelection, options, modelSettings, routing, marketSource, quotaLimit };
}

export function writePrefs(next) {
  writeJson(prefsPath(), next);
  return next;
}

/** 市场数据源：'official'（默认）| 'mirror'（国内镜像）。 */
export function readMarketSource() {
  return readPrefs().marketSource;
}

export function writeMarketSource(source) {
  const value = source === "mirror" ? "mirror" : "official";
  const prefs = readPrefs();
  prefs.marketSource = value;
  writePrefs(prefs);
  return value;
}

export function restsPath() {
  return path.join(magpieDir(), "rests.json");
}

/** 账号 429 / 5xx 休息状态：providerId → accountKey → { until, status, error, at }（跨热重载/重启保留）。 */
export function readRests() {
  const raw = readJson(restsPath(), {});
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
}

export function writeRests(next) {
  writeJson(restsPath(), next);
  return next;
}

export function readCheckinState() {
  const raw = readJson(checkinStatePath(), {});
  const auto = raw && raw.auto && typeof raw.auto === "object" ? raw.auto : {};
  const results = raw && raw.results && typeof raw.results === "object" ? raw.results : {};
  return { auto, results };
}

export function writeCheckinState(next) {
  writeJson(checkinStatePath(), next);
  return next;
}

export function readRegistryCache() {
  return readJson(registryCachePath(), null);
}

export function writeRegistryCache(value) {
  writeJson(registryCachePath(), value);
}

export function usageSnapshotPath() {
  return path.join(magpieDir(), "usage-snapshot.json");
}

/**
 * 服务商详情「上次刷新」的用量快照：providerId → { accounts, at, lastRefreshAt }。
 * 落盘到 magpie/usage-snapshot.json（不写进 auth.json，避免和凭据混在一起），热重载/重启后保留。
 * 坏文件或字段不合法时按没有快照处理，不让页面打不开。见 docs/requirements/261229-n5g5q2-magpie-manual-usage-refresh.md。
 */
export function readUsageSnapshot() {
  const raw = readJson(usageSnapshotPath(), {});
  const providers = raw && typeof raw === "object" && !Array.isArray(raw) && raw.providers && typeof raw.providers === "object" && !Array.isArray(raw.providers) ? raw.providers : {};
  const out = {};
  for (const [id, entry] of Object.entries(providers)) {
    if (!entry || typeof entry !== "object" || !Array.isArray(entry.accounts)) continue;
    out[id] = {
      accounts: entry.accounts.filter((a) => a && typeof a === "object" && typeof a.account === "string"),
      at: typeof entry.at === "string" ? entry.at : "",
      lastRefreshAt: typeof entry.lastRefreshAt === "string" ? entry.lastRefreshAt : "",
    };
  }
  return out;
}

export function writeUsageSnapshot(next) {
  writeJson(usageSnapshotPath(), { version: 1, providers: next && typeof next === "object" ? next : {} });
  return next;
}
