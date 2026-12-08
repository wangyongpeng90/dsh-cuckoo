import os from "node:os";
import path from "node:path";

/** Where accounts.json and browser profiles live. Never inside the repo. */
export function dataDir() {
  const env = process.env.DSH_CUCKOO_DATA;
  if (typeof env === "string" && env.length > 0) return path.resolve(env);
  return path.join(os.homedir(), ".dsh", "cuckoo");
}

export function log(scope, message) {
  const line = "[cuckoo] " + scope + " " + message;
  if (scope === "error") console.warn(line);
  else console.log(line);
}
