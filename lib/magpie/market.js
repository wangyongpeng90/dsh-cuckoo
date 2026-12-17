/** The community plugin market: registry.json, filtered to provider (「订阅」) entries. */
import { readRegistryCache, writeRegistryCache } from "./store.js";

export const REGISTRY_URL = "https://raw.githubusercontent.com/magpie-community/plugins/main/registry.json";
const TTL_MS = 6 * 60 * 60 * 1000;

function normalize(listing) {
  const providers = Array.isArray(listing.providers) ? listing.providers.filter((x) => typeof x === "string" && x) : [];
  const summary = listing.summary && typeof listing.summary === "object" ? listing.summary : {};
  return {
    package: String(listing.package || ""),
    name: String(listing.name || listing.package || ""),
    providers,
    community: listing.community === true,
    replaces: typeof listing.replaces === "string" ? listing.replaces : "",
    icon: typeof listing.icon === "string" ? listing.icon : "",
    summary: { en: String(summary.en || ""), zh: String(summary.zh || summary.en || "") },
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

export async function fetchRegistry() {
  const res = await fetch(REGISTRY_URL, { headers: { Accept: "application/json", "User-Agent": "dsh-cuckoo" }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error("registry.json HTTP " + res.status);
  const data = await res.json();
  const items = providerListings(data);
  const cached = { at: new Date().toISOString(), items };
  writeRegistryCache(cached);
  return cached;
}

/** Market items from cache when fresh (or when `force` is false); network otherwise. */
export async function getMarket(options = {}) {
  const cached = readRegistryCache();
  const fresh = cached && cached.at && Date.now() - Date.parse(cached.at) < TTL_MS && Array.isArray(cached.items);
  if (fresh && !options.force) return { items: cached.items, at: cached.at, stale: false };
  try {
    const got = await fetchRegistry();
    return { items: got.items, at: got.at, stale: false };
  } catch (error) {
    if (cached && Array.isArray(cached.items)) return { items: cached.items, at: cached.at, stale: true, error: String(error && error.message ? error.message : error) };
    return { items: [], at: null, stale: true, error: String(error && error.message ? error.message : error) };
  }
}