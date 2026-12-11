import fs from "node:fs";
import path from "node:path";
import { dataDir } from "./store.js";

const DEFAULTS = { proxy: "", gateways: [], contextWindows: {} };

function file() {
  return path.join(dataDir(), "settings.json");
}

export function readSettings() {
  try {
    const raw = JSON.parse(fs.readFileSync(file(), "utf8"));
    const merged = Object.assign({}, DEFAULTS, raw && typeof raw === "object" ? raw : {});
    if (!Array.isArray(merged.gateways)) merged.gateways = [];
    if (!merged.contextWindows || typeof merged.contextWindows !== "object") merged.contextWindows = {};
    return merged;
  } catch {
    return Object.assign({}, DEFAULTS);
  }
}

function save(next) {
  fs.mkdirSync(dataDir(), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(next, null, 2), "utf8");
  return next;
}

export function writeSettings(patch) {
  return save(Object.assign({}, readSettings(), patch || {}));
}

/** Section-level overrides: { name: { original, text } }. */
export function readOverrides() {
  const raw = readSettings().overrides;
  return raw && typeof raw === "object" ? raw : {};
}

export function writeOverride(name, original, text) {
  const settings = readSettings();
  const overrides = settings.overrides && typeof settings.overrides === "object" ? settings.overrides : {};
  if (String(text || "").length === 0) delete overrides[name];
  else overrides[name] = { original: String(original || ""), text: String(text) };
  settings.overrides = overrides;
  return save(settings);
}

/** The deployment-specific scenario prompt appended after the DSH system prompt. */
export function readScenario() {
  const value = readSettings().scenario;
  return typeof value === "string" ? value : "";
}

export function writeScenario(text) {
  const settings = readSettings();
  settings.scenario = String(text || "");
  return save(settings);
}

/**
 * Section switches: name -> true keeps that section. All three prompt sections
 * stay on by default: the PTC rule, the run_code SDK manual, and the agent loop
 * guidance are what make a tool-calling turn work at all.
 */
const DEFAULT_SECTION_POLICY = { "tools:sdk": true, "tools:ptc-only": true, "agent:loop": true };

export function readSectionPolicy() {
  const raw = readSettings().sections;
  if (!raw || typeof raw !== "object") return Object.assign({}, DEFAULT_SECTION_POLICY);
  return raw;
}

export function writeSectionPolicy(policy) {
  const settings = readSettings();
  settings.sections = policy && typeof policy === "object" ? policy : {};
  return save(settings);
}

/** Per-model context capacity overrides: model id -> tokens. */
export function readContextWindows() {
  const raw = readSettings().contextWindows;
  return raw && typeof raw === "object" ? raw : {};
}

/** Set (or clear, with a non-positive value) one model's context capacity. */
export function writeContextWindow(modelId, value) {
  const settings = readSettings();
  const map = settings.contextWindows && typeof settings.contextWindows === "object" ? settings.contextWindows : {};
  const tokens = Number(value);
  if (!Number.isFinite(tokens) || tokens <= 0) delete map[modelId];
  else map[modelId] = Math.floor(tokens);
  settings.contextWindows = map;
  return save(settings);
}

export function proxyUrl() {
  return String(readSettings().proxy || "");
}

/** Third-party Cuko API providers, configured from the management page. */
export function readGateways() {
  return readSettings().gateways.filter((g) => g && typeof g === "object" && g.id);
}

export function writeGateways(list) {
  return save(Object.assign({}, readSettings(), { gateways: list }));
}

export function upsertGateway(entry) {
  const list = readGateways();
  const i = list.findIndex((g) => g.id === entry.id);
  if (i >= 0) list[i] = Object.assign({}, list[i], entry);
  else list.push(entry);
  return writeGateways(list);
}

export function removeGateway(id) {
  return writeGateways(readGateways().filter((g) => g.id !== id));
}
