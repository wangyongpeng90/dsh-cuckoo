/**
 * Locate and read the bundled Magpie guide (docs/magpie-guide.md).
 *
 * lib/index.js hot-reloads by copying lib/ into <dataDir>/build/<nonce>/, so
 * import.meta.url of the running module points at that throwaway build copy,
 * not at the installed package. The guide has to be resolved from the real
 * package directory: install.json (written at bootstrap) → package.json
 * dshInstallDir carried by the build copy → the source checkout layout.
 * 见 docs/requirements/270101-vn587t-magpie-ai-guide.md。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dataDir } from "../store.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (_) { return null; }
}

/** Candidate package roots, most authoritative first. */
function packageRoots() {
  const roots = [];
  const info = readJson(path.join(dataDir(), "install.json"));
  if (info && typeof info.installDir === "string" && info.installDir.length > 0) roots.push(info.installDir);
  const self = readJson(path.join(HERE, "..", "package.json"));
  if (self && typeof self.dshInstallDir === "string" && self.dshInstallDir.length > 0) roots.push(self.dshInstallDir);
  roots.push(path.resolve(HERE, "..", ".."));
  return Array.from(new Set(roots));
}

/** Absolute path of the guide file. Falls back to the first candidate when missing. */
export function guidePath() {
  const roots = packageRoots();
  for (const root of roots) {
    const candidate = path.join(root, "docs", "magpie-guide.md");
    if (fs.existsSync(candidate)) return candidate;
  }
  return path.join(roots[0], "docs", "magpie-guide.md");
}

/** Read the guide text; never throws. */
export function readGuide() {
  const file = guidePath();
  try {
    return { ok: true, path: file, text: fs.readFileSync(file, "utf8") };
  } catch (error) {
    return { ok: false, path: file, text: "", error: "读取 Magpie 指南失败：" + String(error && error.message ? error.message : error) };
  }
}
