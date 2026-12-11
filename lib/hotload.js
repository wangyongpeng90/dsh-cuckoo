import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dataDir } from "./store.js";

/**
 * Hot-reload bundler for lib/app.js.
 *
 * The module graph has to be re-imported on every source change, and Node only
 * serves a fresh graph for a URL it has never seen. So this copy of lib/
 * rewrites every relative import to carry a per-build query string
 * (./models.js?v=abc), writes the tree into the data directory, and lets the
 * entry be imported through a new URL. Only relative specifiers are touched:
 * node: builtins and bare package imports keep resolving as before.
 *
 * A hand-rolled rewrite beats esbuild here: esbuild spawns a native binary to
 * write its output, which Windows (and the DSH host running under Electron)
 * blocks with EACCES, and lib/ has no npm dependencies to bundle anyway.
 */

const SOURCE_DIR = path.dirname(fileURLToPath(import.meta.url));

/** import "./x.js", export ... from "./x.js", import("./x.js"). */
const SPECIFIER = /(\bfrom\s*|\bimport\s*\()\s*(['"])(\.{1,2}\/[^'"]+)\2/g;

/**
 * Copy lib/ into a fresh build directory with cache-busted relative imports.
 * @returns The entry path plus every file written, for diagnostics.
 */
export function bundleApp() {
  const nonce = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const outRoot = path.join(dataDir(), "build", nonce);
  fs.mkdirSync(outRoot, { recursive: true });
  // Mark the build tree as ESM so Node never has to re-detect the module type.
  fs.writeFileSync(path.join(outRoot, "package.json"), JSON.stringify({ type: "module" }), "utf8");
  const written = [];

  const copy = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { copy(full); continue; }
      if (!entry.name.endsWith(".js")) continue;
      const rel = path.relative(SOURCE_DIR, full).split(path.sep).join("/");
      const text = fs.readFileSync(full, "utf8");
      const rewritten = text.replace(SPECIFIER, (match, prefix, quote, spec) => prefix + quote + spec + "?v=" + nonce + quote);
      const target = path.join(outRoot, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, rewritten, "utf8");
      written.push(target);
    }
  };
  copy(SOURCE_DIR);

  return { entry: path.join(outRoot, "app.js"), files: written };
}
