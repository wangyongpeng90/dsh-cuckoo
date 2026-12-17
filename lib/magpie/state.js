/** Shared snapshot of magpie plugin providers / routes, read by the DSH adapter synchronously. */

export const MAGPIE_PREFIX = "cuckoo-magpie-";

let snapshot = { providers: {}, routes: {} };

export function setMagpieSnapshot(next) {
  snapshot = next || { providers: {}, routes: {} };
}

export function getMagpieSnapshot() {
  return snapshot;
}

export function isMagpieProvider(provider) {
  return typeof provider === "string" && provider.startsWith(MAGPIE_PREFIX);
}

export function magpieRoute(routeId) {
  return snapshot.routes[routeId] || null;
}

/** Route id for one account: the primary account (key === provider id) has no suffix. */
export function magpieRouteId(providerId, accountKey) {
  if (accountKey === providerId) return MAGPIE_PREFIX + providerId;
  const suffix = String(accountKey).split("#")[1] || "";
  const clean = suffix.replace(/[^a-zA-Z0-9_-]/g, "").toLowerCase();
  return MAGPIE_PREFIX + providerId + "-" + (clean || "alt");
}