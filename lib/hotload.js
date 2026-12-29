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
 *
 * 一致性（见 docs/requirements/261229-magpie-stability-usage-image.md）：
 * - 每个构建目录是一次性的 nonce 目录，不会覆盖上一代产物；写完后才返回入口路径，调用方 import 的永远是完整副本。
 * - 读源文件时若发现文件在读取期间又被改动（mtime/size 变化），重读一次，避免把半截内容拷进构建。
 * - 所有 .js 先全部读进内存再落盘：读阶段抛错时构建目录里不会留下「一半新、一半旧」的混合树。
 */

const SOURCE_DIR = path.dirname(fileURLToPath(import.meta.url));

/** name/version of the package this lib/ belongs to, when readable. */
function readIdentity() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(SOURCE_DIR, "..", "package.json"), "utf8"));
    const identity = {};
    if (typeof pkg.name === "string") identity.name = pkg.name;
    if (typeof pkg.version === "string") identity.version = pkg.version;
    // The build copy lives in the data directory, so it has to carry the real
    // install location for the updater to find the profile's package manager.
    identity.dshInstallDir = path.resolve(SOURCE_DIR, "..");
    return identity;
  } catch (_) {
    return {};
  }
}

/** import "./x.js", export ... from "./x.js", import("./x.js"). */
const SPECIFIER = /(\bfrom\s*|\bimport\s*\()\s*(['"])(\.{1,2}\/[^'"]+)\2/g;

/** Read a file that may be in the middle of being saved; re-read when its stat changes during the read. */
function readStable(full) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const before = fs.statSync(full);
    const text = fs.readFileSync(full, "utf8");
    const after = fs.statSync(full);
    if (before.size === after.size && before.mtimeMs === after.mtimeMs && Buffer.byteLength(text, "utf8") === after.size) return text;
  }
  return fs.readFileSync(full, "utf8");
}

/**
 * Copy lib/ into a fresh build directory with cache-busted relative imports.
 * @returns The entry path plus every file written, for diagnostics.
 */
export function bundleApp() {
  const nonce = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const outRoot = path.join(dataDir(), "build", nonce);
  const written = [];
  const pending = [];

  const collect = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { collect(full); continue; }
      if (!entry.name.endsWith(".js")) continue;
      const rel = path.relative(SOURCE_DIR, full).split(path.sep).join("/");
      pending.push({ rel, text: readStable(full) });
    }
  };
  // 先把整棵源码树读进内存：读的过程中出错不会留下半成品构建目录。
  collect(SOURCE_DIR);

  fs.mkdirSync(outRoot, { recursive: true });
  // Mark the build tree as ESM so Node never has to re-detect the module type.
  fs.writeFileSync(path.join(outRoot, "package.json"), JSON.stringify(Object.assign({ type: "module" }, readIdentity())), "utf8");
  for (const { rel, text } of pending) {
    const rewritten = text.replace(SPECIFIER, (match, prefix, quote, spec) => prefix + quote + spec + "?v=" + nonce + quote);
    const target = path.join(outRoot, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, rewritten, "utf8");
    written.push(target);
  }

  return { entry: path.join(outRoot, "app.js"), files: written };
}
