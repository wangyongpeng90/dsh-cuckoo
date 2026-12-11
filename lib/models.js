import { readAccounts } from "./capy/accounts.js";
import { readSettings } from "./settings.js";

export const PROVIDER_ID = "cuckoo";
export const PROVIDER_NAME = "cuckoo 免费模型";

/**
 * One provider route per capy account (capy-<alias>) so the model picker shows
 * which account serves a model instead of one bucket for every account. Model
 * ids keep the cukoo/<alias>/<model> shape, so existing session bindings and
 * the legacy cuckoo route keep resolving untouched.
 */
export const ACCOUNT_PREFIX = "capy-";

export function providerIdFor(alias) {
  const clean = String(alias || "").toLowerCase().replace(/[^a-z0-9_-]/g, "");
  return clean.length === 0 ? null : ACCOUNT_PREFIX + clean;
}

export function aliasOfProvider(provider) {
  const text = String(provider || "");
  return text.startsWith(ACCOUNT_PREFIX) ? text.slice(ACCOUNT_PREFIX.length) || null : null;
}

/**
 * Hidden -ads variants, the free tier that capy serves.
 *
 * Efforts mirror the fallback table capy applies to the same models: the -ads
 * variants never appear in the upstream catalog, so their levels cannot be
 * discovered and have to be declared here.
 */
export const FREE_MODELS = [
  { id: "deepseek/deepseek-v4.1-flash-ads", name: "DeepSeek V4.1 Flash", contextWindow: 1048576, efforts: ["low", "high", "max"], defaultEffort: "max" },
  { id: "zai/glm-5.3-flash-ads", name: "GLM-5.3 Flash", efforts: ["low", "high", "max"], defaultEffort: "max" },
  { id: "particle/particle-1", name: "Particle-1", efforts: ["low", "medium", "high"], defaultEffort: "high" },
];

export function modelIdFor(alias, model) {
  return "cukoo/" + alias + "/" + model;
}

/** Accept both spellings so older ids keep resolving. */
export function parseModelId(modelId) {
  const parts = String(modelId || "").split("/");
  if (parts.length < 3) return null;
  if (parts[0] !== "cukoo" && parts[0] !== "cuckoo") return null;
  const alias = parts[1];
  const model = parts.slice(2).join("/");
  if (alias.length === 0 || model.length === 0) return null;
  return { alias, model };
}

/**
 * Context capacity for one model id, undefined when nobody knows it.
 *
 * DSH only shows context occupancy as a fraction when the adapter resolves the
 * model with `context.contextWindow`; the agent then logs `request/context` and
 * token-meter pairs it with the provider-reported prompt size. A settings
 * override wins over the catalog because an endpoint may serve the same model
 * with a different capacity than the free tier does.
 */
export function contextWindowFor(modelId) {
  const overrides = readSettings().contextWindows;
  const explicit = overrides && typeof overrides === "object" ? overrides[modelId] : undefined;
  if (Number.isInteger(explicit) && explicit > 0) return explicit;
  const catalog = FREE_MODELS.find((m) => m && m.id === modelId);
  const value = catalog ? catalog.contextWindow : undefined;
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

/**
 * Selectable reasoning levels for one model id, undefined when the model has
 * none. DSH offers an effort picker only when resolveModel returns this, and
 * the chosen level comes back as options.reasoningEffort.
 */
export function reasoningFor(modelId) {
  const catalog = FREE_MODELS.find((m) => m && m.id === modelId);
  if (!catalog || !Array.isArray(catalog.efforts) || catalog.efforts.length === 0) return undefined;
  const efforts = catalog.efforts.map((id) => ({ id, name: id.charAt(0).toUpperCase() + id.slice(1) }));
  const known = catalog.defaultEffort;
  const defaultEffort = efforts.some((e) => e.id === known) ? known : efforts[Math.floor(efforts.length / 2)].id;
  return { efforts, defaultEffort };
}

export function listModelInfos(dir, provider) {
  const only = aliasOfProvider(provider);
  const infos = [];
  for (const account of readAccounts(dir)) {
    if (!account.alias) continue;
    if (only !== null && account.alias !== only) continue;
    for (const m of FREE_MODELS) {
      infos.push({
        provider,
        id: modelIdFor(account.alias, m.id),
        name: m.name + " · capy · " + account.alias,
        description: "capy 免费模型（" + account.alias + "）",
      });
    }
  }
  return infos;
}
