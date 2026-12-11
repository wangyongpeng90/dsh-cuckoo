import fs from "node:fs";
import path from "node:path";
import { dataDir } from "./store.js";

/**
 * DSH session -> upstream conversation mapping, kept on disk.
 *
 * The map used to live in memory only, so every DSH restart (or plugin reload)
 * silently opened a brand new capy jam on the next turn. The jam then looked
 * like a fresh conversation to capy, and because only the user-role text was
 * replayed, the model also lost the assistant and tool history.
 *
 * The file is read on every access: it is small, a turn is not latency-critical,
 * and a cache would reintroduce a stale-view bug between two writers.
 */

const MAX_ENTRIES = 200;
const VERSION = 1;

function file() {
  return path.join(dataDir(), "jams.json");
}

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(file(), "utf8"));
    const entries = raw && typeof raw === "object" && raw.entries && typeof raw.entries === "object" ? raw.entries : null;
    return entries === null ? {} : entries;
  } catch (_) {
    return {};
  }
}

function save(entries) {
  const keys = Object.keys(entries);
  if (keys.length > MAX_ENTRIES) {
    keys.sort((a, b) => (Number(entries[a] && entries[a].at) || 0) - (Number(entries[b] && entries[b].at) || 0));
    for (const key of keys.slice(0, keys.length - MAX_ENTRIES)) delete entries[key];
  }
  try {
    fs.mkdirSync(dataDir(), { recursive: true });
    const target = file();
    const temp = target + ".tmp";
    fs.writeFileSync(temp, JSON.stringify({ version: VERSION, entries }, null, 2), "utf8");
    fs.renameSync(temp, target);
  } catch (_) { /* a read-only data dir must not break a turn */ }
}

/** One mapping entry, or null when this conversation has no jam yet. */
export function getJam(key) {
  const entry = load()[key];
  return entry && typeof entry === "object" ? entry : null;
}

/** Record (or refresh) the jam bound to one conversation. */
export function setJam(key, entry) {
  const entries = load();
  entries[key] = Object.assign({}, entry, { at: Date.now() });
  save(entries);
  return entries[key];
}

/** Forget one binding; the next turn opens a fresh jam with full context. */
export function dropJam(key) {
  const entries = load();
  if (!(key in entries)) return false;
  delete entries[key];
  save(entries);
  return true;
}

/** Forget every binding that belongs to one account alias. */
export function forgetAlias(alias) {
  const entries = load();
  let removed = 0;
  for (const key of Object.keys(entries)) {
    if (entries[key] && entries[key].alias === alias) { delete entries[key]; removed += 1; }
  }
  if (removed > 0) save(entries);
  return removed;
}

export function jamCount() {
  return Object.keys(load()).length;
}

/** All bindings, for the management page's diagnostics. */
export function listJams() {
  return Object.entries(load()).map(([key, entry]) => ({
    key,
    alias: entry.alias || "",
    orgId: entry.orgId || "",
    jamId: entry.jamId || "",
    sentCount: Number(entry.sentCount) || 0,
    scope: entry.scope || "",
    at: entry.at || 0,
  }));
}
