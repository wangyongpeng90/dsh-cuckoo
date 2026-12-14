import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dataDir } from "../store.js";

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const PATTERN = /^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/;
const MAX_ENTRIES = 500;

function file() {
  return path.join(dataDir(), "opencode-sessions.json");
}

function readMap() {
  try {
    const raw = JSON.parse(fs.readFileSync(file(), "utf8"));
    return raw && typeof raw === "object" ? raw : {};
  } catch (_) {
    return {};
  }
}

function writeMap(map) {
  fs.mkdirSync(dataDir(), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(map, null, 2), "utf8");
}

/** 14 stable base62 characters, so one conversation keeps one upstream session. */
function tailOf(key) {
  const digest = crypto.createHash("sha256").update(String(key)).digest();
  let out = "";
  for (let i = 0; i < 14; i += 1) out += BASE62[digest[i] % 62];
  return out;
}

/**
 * The upstream session id the gateway expects: ses_ plus 12 lowercase hex and
 * 14 base62 characters.
 *
 * The hex half is the descending encoding OpenCode itself mints, so the low 48
 * bits of ~(ms << 12 | counter) are inverted from the real creation time. The
 * base62 half is derived from the conversation key, so a continued conversation
 * keeps its id and keeps the upstream prompt cache warm; other shapes are
 * rejected with 403 (see the free-tier shape gate).
 */
export function sessionIdFor(key, now) {
  const map = readMap();
  const existing = map[key];
  if (existing && typeof existing.session === "string" && PATTERN.test(existing.session)) return existing.session;
  const stamp = Number(now) || Date.now();
  const inverted = (~(BigInt(stamp) * 4096n + 3n)) & 0xffffffffffffn;
  const hex = inverted.toString(16).padStart(12, "0");
  map[key] = { session: "ses_" + hex + tailOf(key), at: stamp };
  const keys = Object.keys(map);
  if (keys.length > MAX_ENTRIES) {
    keys.sort((a, b) => Number(map[a].at || 0) - Number(map[b].at || 0));
    for (const stale of keys.slice(0, keys.length - MAX_ENTRIES)) delete map[stale];
  }
  writeMap(map);
  return map[key].session;
}
