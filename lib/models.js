import { readAccounts } from "./capy/accounts.js";

export const PROVIDER_ID = "cuckoo";
export const PROVIDER_NAME = "cuckoo 免费模型";

/** Hidden -ads variants, the free tier that capy serves. */
export const FREE_MODELS = [
  { id: "deepseek/deepseek-v4.1-flash-ads", name: "DeepSeek V4.1 Flash" },
  { id: "zai/glm-5.3-flash-ads", name: "GLM-5.3 Flash" },
  { id: "particle/particle-1", name: "Particle-1" },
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

export function listModelInfos(dir, provider) {
  const infos = [];
  for (const account of readAccounts(dir)) {
    if (!account.alias) continue;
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
