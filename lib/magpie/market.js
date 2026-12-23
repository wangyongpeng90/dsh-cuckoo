/**
 * The provider-plugin market, modelled on magpie's Discover page.
 *
 * Sources:
 *  - community: magpie-community/plugins registry.json entries with providers (community: true)
 *  - third:     registry.json provider entries from other authors (community false)
 *  - github:    GitHub repositories tagged with the magpie-plugin topic whose package.json
 *               looks like a provider plugin (runs a module and is not a middleware / agent /
 *               hooks / page / privacy plugin)
 *
 * Popularity comes from usemagpie.ai's stats board (users last 7 days, likes) — the same
 * numbers magpie shows and sorts by. GitHub items have no npm download count; stars stand in.
 */
import { readRegistryCache, writeRegistryCache } from "./store.js";

export const REGISTRY_URL = "https://raw.githubusercontent.com/magpie-community/plugins/main/registry.json";
const STATS_URL = "https://usemagpie.ai/api/plugins/stats";
const GITHUB_SEARCH = "https://api.github.com/search/repositories";
const GITHUB_RAW = "https://raw.githubusercontent.com";
const TTL_MS = 6 * 60 * 60 * 1000;
const CACHE_VERSION = 4;
// magpie 自带一套品牌图标（icon 字段是 slug 时用它）；png 图标单独列出（见 magpie 的 pngIcons）。
const MAGPIE_ICONS = "https://raw.githubusercontent.com/yetone/magpie/main/internal/gui/assets/icons/";
const PNG_ICONS = new Set(["aigocode", "crush", "zcode", "alma", "hanako", "cindy", "lody", "typesafe", "atomcode", "snow", "mlx-serve", "gpustack", "mothx", "zoo-code", "kimi-code-desktop", "catpaw", "openbot", "avibe", "kun", "nowledge-mem", "orca", "pi-desktop", "popagent", "hindsight", "copilot-app"]);

/* ---------- 数据源：官方源（默认）/ 国内镜像 ---------- */
// 需求见 docs/requirements/261223-nt69it-magpie-market-mirror.md。
// 镜像与 magpie 本体 internal/source/source.go 用同一批可信镜像：jsDelivr 原样副本、gh-proxy、npmmirror。
export const MARKET_SOURCES = ["official", "mirror"];
export const NPMMIRROR = "https://registry.npmmirror.com";
const GH_PROXY = "https://gh-proxy.com/";
const JSDELIVR_GH = "https://cdn.jsdelivr.net/gh/";

export function normalizeMarketSource(value) {
  return value === "mirror" ? "mirror" : "official";
}

/** 某个官方地址对应的国内镜像；没有镜像（或不是官方地址）返回 ""。 */
export function mirrorUrlOf(rawUrl) {
  const url = String(rawUrl || "");
  if (url === REGISTRY_URL) return JSDELIVR_GH + "magpie-community/plugins@main/registry.json";
  if (url.startsWith("https://api.github.com/") || url.startsWith(GITHUB_RAW + "/")) return GH_PROXY + url;
  if (url.startsWith("https://registry.npmjs.org/")) return NPMMIRROR + url.slice("https://registry.npmjs.org".length);
  return "";
}

/** 按数据源决定请求顺序：official 官方在前，mirror 镜像在前；没有镜像只有官方一个。 */
function sourceOrder(rawUrl, ctx) {
  const mirror = mirrorUrlOf(rawUrl);
  if (!mirror) return [rawUrl];
  const mirrorFirst = Boolean(ctx && (ctx.source === "mirror" || ctx.preferMirror === true));
  return mirrorFirst ? [mirror, rawUrl] : [rawUrl, mirror];
}

/**
 * 带自动回退的 GET：官方源访问不了（网络错误 / 超时 / 非 2xx）时自动改用国内镜像重试；
 * 手动切到 mirror 时镜像优先，镜像失败再回退官方。每次尝试都新建超时信号，避免官方耗掉整个超时后镜像立刻被中止。
 * 实际用到了镜像时 ctx.mirrored = true；官方失败后 ctx.preferMirror = true，同一轮后续请求直接走镜像，不再逐个等官方超时。
 */
async function fetchWithFallback(rawUrl, ctx, options = {}) {
  const headers = options.headers || { "User-Agent": "dsh-cuckoo" };
  const timeoutMs = options.timeoutMs || 20000;
  let lastError = null;
  for (const url of sourceOrder(rawUrl, ctx)) {
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) throw new Error("HTTP " + res.status);
      if (ctx) {
        if (url !== rawUrl) {
          ctx.mirrored = true;
          if (ctx.source !== "mirror") ctx.preferMirror = true;
        } else if (ctx.source === "mirror") {
          // 手动选镜像但镜像请求失败，回退到了官方源
          ctx.officialFallback = true;
        }
      }
      return res;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("请求失败");
}

/** icon field → a picture URL: absolute URLs and data URIs as they are, slugs via magpie's icon set. */
function iconUrlOf(icon) {
  const v = String(icon || "").trim();
  if (!v) return "";
  if (/^https?:\/\//i.test(v) || v.startsWith("data:")) return v;
  if (/^[a-z0-9][a-z0-9-]*$/i.test(v)) return MAGPIE_ICONS + v + (PNG_ICONS.has(v) ? ".png" : ".svg");
  return "";
}
const GITHUB_PAGES = 2;
const GITHUB_FETCH_LIMIT = 120;
const GITHUB_AT_ONCE = 16;

function msg(error) {
  return String(error && error.message ? error.message : error);
}

function normalize(listing) {
  const providers = Array.isArray(listing.providers) ? listing.providers.filter((x) => typeof x === "string" && x) : [];
  const summary = listing.summary && typeof listing.summary === "object" ? listing.summary : {};
  const community = listing.community === true;
  return {
    package: String(listing.package || ""),
    name: String(listing.name || listing.package || ""),
    providers,
    community,
    source: community ? "community" : "third",
    replaces: typeof listing.replaces === "string" ? listing.replaces : "",
    icon: typeof listing.icon === "string" ? listing.icon : "",
    iconUrl: iconUrlOf(listing.icon),
    summary: { en: String(summary.en || ""), zh: String(summary.zh || summary.en || "") },
    github: null,
    npm: null,
    installSpec: String(listing.package || ""),
    version: "",
    users: 0,
    likes: 0,
  };
}

/** Only provider plugins: registry entries with a non-empty `providers` array (magpie's Subscriptions tab). */
export function providerListings(registry) {
  const plugins = registry && Array.isArray(registry.plugins) ? registry.plugins : [];
  return plugins
    .filter((p) => p && typeof p.package === "string" && Array.isArray(p.providers) && p.providers.length > 0)
    .map(normalize)
    .filter((p) => p.package.length > 0);
}

async function fetchRegistryListings(ctx) {
  const res = await fetchWithFallback(REGISTRY_URL, ctx, { headers: { Accept: "application/json", "User-Agent": "dsh-cuckoo" }, timeoutMs: 20000 });
  const data = await res.json();
  return providerListings(data);
}

/** usemagpie.ai's stats board: { package: { users, likes } } — the counts magpie's Discover uses. */
async function fetchStats(ctx) {
  // 热度只有官方 usemagpie.ai 有；镜像模式不等待这个大概率访问不了的地址，热度沿用上次缓存值。
  if (ctx && ctx.source === "mirror") return null;
  const res = await fetchWithFallback(STATS_URL, ctx, { headers: { Accept: "application/json", "User-Agent": "dsh-cuckoo" }, timeoutMs: 20000 });
  const data = await res.json();
  const plugins = data && data.plugins && typeof data.plugins === "object" ? data.plugins : {};
  return plugins;
}

async function fetchGithubRepos(ctx) {
  const repos = [];
  for (let page = 1; page <= GITHUB_PAGES; page += 1) {
    const params = new URLSearchParams({
      q: "topic:magpie-plugin archived:false fork:false",
      sort: "stars", order: "desc", per_page: "100", page: String(page),
    });
    const res = await fetchWithFallback(GITHUB_SEARCH + "?" + params.toString(), ctx, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "dsh-cuckoo" },
      timeoutMs: 30000,
    });
    const data = await res.json();
    const items = Array.isArray(data.items) ? data.items : [];
    for (const it of items) {
      if (!it || it.archived || it.fork) continue;
      if (it.owner && String(it.owner.login).toLowerCase() === "magpie-community") continue;
      if (!it.full_name || !String(it.full_name).includes("/")) continue;
      repos.push(it);
    }
    if (items.length < 100) break;
  }
  return repos;
}

async function readGithubPackage(repo, ctx) {
  const rawUrl = GITHUB_RAW + "/" + repo.full_name + "/HEAD/package.json";
  for (const url of sourceOrder(rawUrl, ctx)) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": "dsh-cuckoo" }, signal: AbortSignal.timeout(15000) });
      if (res.status === 404) return null; // 仓库没有 package.json；换镜像也是 404，直接跳过
      if (!res.ok) continue;
      const data = await res.json().catch(() => null);
      if (url !== rawUrl && ctx) {
        ctx.mirrored = true;
        if (ctx.source !== "mirror") ctx.preferMirror = true;
      }
      return data;
    } catch (_) { /* 换下一个源 */ }
  }
  return null;
}

async function mapLimit(list, limit, fn) {
  const out = new Array(list.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next;
      next += 1;
      if (i >= list.length) return;
      try { out[i] = await fn(list[i], i); } catch (_) { out[i] = null; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
  return out;
}

function ownSummary(value) {
  if (!value || typeof value !== "object") return null;
  const out = {};
  if (typeof value.en === "string" && value.en.trim()) out.en = value.en.trim();
  if (typeof value.zh === "string" && value.zh.trim()) out.zh = value.zh.trim();
  return Object.keys(out).length > 0 ? out : null;
}

/** A tagged GitHub repository's package.json → a market item, when it is a provider plugin. */
function githubListing(repo, pj) {
  if (!pj || typeof pj !== "object" || typeof pj.name !== "string" || pj.name.length === 0) return null;
  const magpie = pj.magpie && typeof pj.magpie === "object" ? pj.magpie : {};
  // same classification as magpie's github.go: middleware / agent / hooks / page / privacy are not providers
  if (magpie.middleware || magpie.agent || magpie.hooks || magpie.privacyModels) return null;
  if (magpie.page && magpie.page.file) return null;
  const runs = Boolean(pj.main) || pj.exports !== undefined;
  if (!runs) return null;
  const summary = ownSummary(magpie.summary) || { en: String(repo.description || ""), zh: String(repo.description || "") };
  const name = typeof magpie.name === "string" && magpie.name.trim() ? magpie.name.trim() : pj.name;
  return {
    package: pj.name,
    name,
    providers: [],
    community: false,
    source: "github",
    replaces: "",
    icon: typeof magpie.icon === "string" ? magpie.icon : "",
    iconUrl: iconUrlOf(magpie.icon),
    summary,
    github: {
      repo: repo.full_name,
      url: repo.html_url || ("https://github.com/" + repo.full_name),
      stars: Number(repo.stargazers_count) || 0,
      owner: (repo.owner && repo.owner.login) || "",
    },
    npm: null,
    installSpec: "github:" + repo.full_name,
    version: typeof pj.version === "string" ? pj.version : "",
    users: 0,
    likes: 0,
  };
}

async function fetchGithubListings(registryPackages, ctx) {
  const repos = await fetchGithubRepos(ctx);
  const subset = repos.slice(0, GITHUB_FETCH_LIMIT);
  const reads = await mapLimit(subset, GITHUB_AT_ONCE, async (repo) => ({ repo, pj: await readGithubPackage(repo, ctx) }));
  const seen = new Set(registryPackages);
  const out = [];
  for (const r of reads) {
    if (!r || !r.pj) continue;
    const item = githubListing(r.repo, r.pj);
    if (!item || seen.has(item.package)) continue;
    seen.add(item.package);
    out.push(item);
  }
  return out;
}

/** Build the whole market. Registry is required; GitHub and stats degrade to the previous cache. */
async function fetchMarket(previous, ctx) {
  const errors = [];
  const registry = await fetchRegistryListings(ctx);
  const packages = new Set(registry.map((x) => x.package));
  let github = [];
  try {
    github = await fetchGithubListings(packages, ctx);
  } catch (error) {
    errors.push("GitHub：" + msg(error));
    if (previous && Array.isArray(previous.items)) github = previous.items.filter((x) => x && x.source === "github");
  }
  let stats = null;
  try { stats = await fetchStats(ctx); } catch (error) { errors.push("热度数据：" + msg(error)); }
  const prevByPackage = new Map();
  if (previous && Array.isArray(previous.items)) for (const item of previous.items) if (item && item.package) prevByPackage.set(item.package, item);
  const items = [...registry, ...github];
  for (const item of items) {
    const live = stats ? stats[item.package] : null;
    const prev = prevByPackage.get(item.package);
    item.users = Number(live && live.users) || (stats ? 0 : Number(prev && prev.users) || 0);
    item.likes = Number(live && live.likes) || (stats ? 0 : Number(prev && prev.likes) || 0);
  }
  return { version: CACHE_VERSION, at: new Date().toISOString(), items, errors, source: ctx.source, mirrored: ctx.mirrored === true, officialFallback: ctx.officialFallback === true };
}

/** Market items from cache when fresh (or when `force` is false); network otherwise. */
export async function getMarket(options = {}) {
  const source = normalizeMarketSource(options.source);
  const cached = readRegistryCache();
  // 缓存只在「同一数据源 + 版本匹配 + 未过期」时命中；切换数据源后必须重新拉取。
  const fresh = cached && cached.version === CACHE_VERSION && cached.at && cached.source === source
    && Date.now() - Date.parse(cached.at) < TTL_MS && Array.isArray(cached.items);
  if (fresh && !options.force) return { items: cached.items, at: cached.at, stale: false, errors: cached.errors || [], source, mirrored: cached.mirrored === true, officialFallback: cached.officialFallback === true };
  const ctx = { source, mirrored: false, preferMirror: false, officialFallback: false };
  try {
    const got = await fetchMarket(cached, ctx);
    writeRegistryCache(got);
    return { items: got.items, at: got.at, stale: false, errors: got.errors || [], source, mirrored: got.mirrored === true, officialFallback: got.officialFallback === true };
  } catch (error) {
    if (cached && Array.isArray(cached.items)) return { items: cached.items, at: cached.at, stale: true, error: msg(error), errors: [], source, mirrored: ctx.mirrored === true, officialFallback: ctx.officialFallback === true, cacheSource: cached.source || "official" };
    return { items: [], at: null, stale: true, error: msg(error), errors: [], source, mirrored: ctx.mirrored === true, officialFallback: ctx.officialFallback === true };
  }
}

/* ---------- plugin detail for market items that are not installed yet ---------- */

const detailCache = new Map();
const DETAIL_TTL_MS = 30 * 60 * 1000;

function licenseText(value) {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object" && typeof value.type === "string") return value.type;
  return "";
}

function repoText(value) {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object" && typeof value.url === "string") return value.url;
  return "";
}

/** npm's page of a package: latest manifest, README and the last-week downloads. */
async function npmDetail(pkg, ctx) {
  const res = await fetchWithFallback("https://registry.npmjs.org/" + encodeURIComponent(pkg), ctx, {
    headers: { Accept: "application/json", "User-Agent": "dsh-cuckoo" },
    timeoutMs: 20000,
  });
  const data = await res.json();
  const latest = (data["dist-tags"] && data["dist-tags"].latest) || "";
  const v = (latest && data.versions && data.versions[latest]) || {};
  const out = {
    version: latest || v.version || "",
    description: v.description || data.description || "",
    license: licenseText(v.license || data.license),
    repository: repoText(v.repository || data.repository),
    homepage: v.homepage || data.homepage || "",
    readme: String(data.readme || "").slice(0, 20000),
    updated: (data.time && (data.time.modified || (latest && data.time[latest]))) || "",
    weekly: 0,
  };
  // npmmirror 没有 downloads API：镜像模式下直接省略下载量（0），不白等超时。
  if (!(ctx && ctx.source === "mirror")) {
    try {
      const wr = await fetch("https://api.npmjs.org/downloads/point/last-week/" + encodeURIComponent(pkg), {
        headers: { "User-Agent": "dsh-cuckoo" }, signal: AbortSignal.timeout(10000),
      });
      if (wr.ok) { const wj = await wr.json(); out.weekly = Number(wj && wj.downloads) || 0; }
    } catch (_) { /* downloads are a nice-to-have */ }
  }
  return out;
}

/** A GitHub-tagged plugin's README (the repository is the only source when npm doesn't have it). */
async function githubReadme(repo, ctx) {
  for (const name of ["README.md", "readme.md", "README.markdown", "README.MD"]) {
    const rawUrl = GITHUB_RAW + "/" + repo + "/HEAD/" + name;
    for (const url of sourceOrder(rawUrl, ctx)) {
      try {
        const res = await fetch(url, { headers: { "User-Agent": "dsh-cuckoo" }, signal: AbortSignal.timeout(15000) });
        if (res.status === 404) break; // 这个名字不存在，换下一个拼写
        if (!res.ok) continue;
        const text = await res.text();
        if (text.trim()) return text.slice(0, 20000);
      } catch (_) { /* try the next source / spelling */ }
    }
  }
  return "";
}

let distIndex = null; // { at, data } — the community repo's dist branch index (large; read only when npm has no such package)

/** Community plugins npm doesn't have yet are packed on the plugins repo's dist branch (index.json). */
async function distDetail(pkg) {
  if (!pkg.startsWith("@magpie-community/")) return null;
  if (!distIndex || Date.now() - distIndex.at > DETAIL_TTL_MS) {
    try {
      // jsDelivr's copy answers in ~1.5s where raw.githubusercontent took ~40s for 7.4MB
      let res = await fetch("https://cdn.jsdelivr.net/gh/magpie-community/plugins@dist/index.json", {
        headers: { "User-Agent": "dsh-cuckoo" }, signal: AbortSignal.timeout(60000),
      });
      if (!res.ok) res = await fetch("https://raw.githubusercontent.com/magpie-community/plugins/dist/index.json", {
        headers: { "User-Agent": "dsh-cuckoo" }, signal: AbortSignal.timeout(60000),
      });
      if (res.ok) distIndex = { at: Date.now(), data: await res.json() };
    } catch (_) { /* fall through to the market summary */ }
  }
  const p = distIndex && distIndex.data && distIndex.data.packages ? distIndex.data.packages[pkg] : null;
  if (!p) return null;
  const latest = p.latest || "";
  const v = p.versions && latest ? p.versions[latest] : null;
  const m = (v && v.manifest) || {};
  return {
    version: latest,
    description: m.description || "",
    license: licenseText(m.license),
    repository: repoText(m.repository),
    homepage: m.homepage || "",
    readme: String(p.readme || "").slice(0, 20000),
    updated: "",
    weekly: 0,
  };
}

/**
 * Detail dialog data for a market item: npm's copy when it exists, else what the
 * market item (GitHub tag) says plus its README. Kept in memory for 30 minutes so
 * opening the same card again doesn't hit npm/GitHub every time.
 */
export async function fetchPackageDetail(pkg, item, options = {}) {
  const source = normalizeMarketSource(options.source);
  const hit = detailCache.get(pkg);
  if (hit && hit.source === source && Date.now() - hit.at < DETAIL_TTL_MS) return hit.data;
  const ctx = { source, mirrored: false, preferMirror: false };
  let out = null;
  try { out = await npmDetail(pkg, ctx); } catch (_) { out = null; }
  if (!out) {
    try { out = await distDetail(pkg); } catch (_) { out = null; }
  }
  if (!out) {
    out = { version: "", description: "", license: "", repository: "", homepage: "", readme: "", updated: "", weekly: 0 };
  }
  if (item) {
    if (!out.version) out.version = item.version || "";
    if (!out.description) out.description = (item.summary && (item.summary.zh || item.summary.en)) || "";
    if (!out.repository && item.github && item.github.url) out.repository = item.github.url;
  }
  if (!out.readme && item && item.github && item.github.repo) out.readme = await githubReadme(item.github.repo, ctx);
  detailCache.set(pkg, { at: Date.now(), data: out, source });
  return out;
}
