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
const CACHE_VERSION = 3;
// magpie 自带一套品牌图标（icon 字段是 slug 时用它）；png 图标单独列出（见 magpie 的 pngIcons）。
const MAGPIE_ICONS = "https://raw.githubusercontent.com/yetone/magpie/main/internal/gui/assets/icons/";
const PNG_ICONS = new Set(["aigocode", "crush", "zcode", "alma", "hanako", "cindy", "lody", "typesafe", "atomcode", "snow", "mlx-serve", "gpustack", "mothx", "zoo-code", "kimi-code-desktop", "catpaw", "openbot", "avibe", "kun", "nowledge-mem", "orca", "pi-desktop", "popagent", "hindsight", "copilot-app"]);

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

async function fetchRegistryListings() {
  const res = await fetch(REGISTRY_URL, { headers: { Accept: "application/json", "User-Agent": "dsh-cuckoo" }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error("registry.json HTTP " + res.status);
  const data = await res.json();
  return providerListings(data);
}

/** usemagpie.ai's stats board: { package: { users, likes } } — the counts magpie's Discover uses. */
async function fetchStats() {
  const res = await fetch(STATS_URL, { headers: { Accept: "application/json", "User-Agent": "dsh-cuckoo" }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error("usemagpie.ai stats HTTP " + res.status);
  const data = await res.json();
  const plugins = data && data.plugins && typeof data.plugins === "object" ? data.plugins : {};
  return plugins;
}

async function fetchGithubRepos() {
  const repos = [];
  for (let page = 1; page <= GITHUB_PAGES; page += 1) {
    const params = new URLSearchParams({
      q: "topic:magpie-plugin archived:false fork:false",
      sort: "stars", order: "desc", per_page: "100", page: String(page),
    });
    const res = await fetch(GITHUB_SEARCH + "?" + params.toString(), {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "dsh-cuckoo" },
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) throw new Error("GitHub search HTTP " + res.status);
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

async function readGithubPackage(repo) {
  const res = await fetch(GITHUB_RAW + "/" + repo.full_name + "/HEAD/package.json", {
    headers: { "User-Agent": "dsh-cuckoo" },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) return null;
  try { return await res.json(); } catch (_) { return null; }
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

async function fetchGithubListings(registryPackages) {
  const repos = await fetchGithubRepos();
  const subset = repos.slice(0, GITHUB_FETCH_LIMIT);
  const reads = await mapLimit(subset, GITHUB_AT_ONCE, async (repo) => ({ repo, pj: await readGithubPackage(repo) }));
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
async function fetchMarket(previous) {
  const errors = [];
  const registry = await fetchRegistryListings();
  const packages = new Set(registry.map((x) => x.package));
  let github = [];
  try {
    github = await fetchGithubListings(packages);
  } catch (error) {
    errors.push("GitHub：" + msg(error));
    if (previous && Array.isArray(previous.items)) github = previous.items.filter((x) => x && x.source === "github");
  }
  let stats = null;
  try { stats = await fetchStats(); } catch (error) { errors.push("热度数据：" + msg(error)); }
  const prevByPackage = new Map();
  if (previous && Array.isArray(previous.items)) for (const item of previous.items) if (item && item.package) prevByPackage.set(item.package, item);
  const items = [...registry, ...github];
  for (const item of items) {
    const live = stats ? stats[item.package] : null;
    const prev = prevByPackage.get(item.package);
    item.users = Number(live && live.users) || (stats ? 0 : Number(prev && prev.users) || 0);
    item.likes = Number(live && live.likes) || (stats ? 0 : Number(prev && prev.likes) || 0);
  }
  return { version: CACHE_VERSION, at: new Date().toISOString(), items, errors };
}

/** Market items from cache when fresh (or when `force` is false); network otherwise. */
export async function getMarket(options = {}) {
  const cached = readRegistryCache();
  const fresh = cached && cached.version === CACHE_VERSION && cached.at
    && Date.now() - Date.parse(cached.at) < TTL_MS && Array.isArray(cached.items);
  if (fresh && !options.force) return { items: cached.items, at: cached.at, stale: false, errors: cached.errors || [] };
  try {
    const got = await fetchMarket(cached);
    writeRegistryCache(got);
    return { items: got.items, at: got.at, stale: false, errors: got.errors || [] };
  } catch (error) {
    if (cached && Array.isArray(cached.items)) return { items: cached.items, at: cached.at, stale: true, error: msg(error), errors: [] };
    return { items: [], at: null, stale: true, error: msg(error), errors: [] };
  }
}
