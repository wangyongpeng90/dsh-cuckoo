/**
 * One-slot navigation signal from the host (AI tools / slash command) to the
 * management page. The page lives in the DSH client and cannot be called
 * directly from the host, so the host stores the latest requested target and
 * the client polls GET /cuckoo/magpie/ui-nav?after=<lastSeq>.
 *
 * The slot lives on globalThis under a registered symbol so a hot-reload
 * generation and its HTTP route share the same sequence number; otherwise a
 * request made right before a swap would be lost or replayed.
 * 见 docs/requirements/270101-vn587t-magpie-ai-guide.md。
 */
const KEY = Symbol.for("dsh-cuckoo.magpie.ui-nav");
const VIEWS = new Set(["connect", "installed", "market"]);
const TABS = new Set(["accounts", "models", "advanced"]);
const fallback = { seq: 0, target: null, at: 0 };

function slot() {
  try {
    const existing = globalThis[KEY];
    if (existing && typeof existing === "object") return existing;
    const created = { seq: 0, target: null, at: 0 };
    globalThis[KEY] = created;
    return created;
  } catch (_) { return fallback; }
}

/** Validate and normalize a navigation target. */
export function normalizeUiTarget(input) {
  const raw = input && typeof input === "object" ? input : {};
  const provider = typeof raw.provider === "string" ? raw.provider.trim() : "";
  let view = typeof raw.view === "string" ? raw.view.trim() : "";
  let tab = typeof raw.tab === "string" ? raw.tab.trim() : "";
  if (!VIEWS.has(view)) view = provider ? "installed" : "";
  if (!view) return { ok: false, error: "view 必须是 connect / installed / market 之一" };
  if (tab && !TABS.has(tab)) return { ok: false, error: "tab 必须是 accounts / models / advanced 之一" };
  if (tab && !provider) return { ok: false, error: "指定 tab 时必须同时指定 provider" };
  return { ok: true, target: { view, ...(provider ? { provider } : {}), ...(tab ? { tab } : {}) } };
}

/** Record a navigation request; the next client poll sees it as a new sequence. */
export function requestUiNav(input) {
  const normalized = normalizeUiTarget(input);
  if (!normalized.ok) return normalized;
  const state = slot();
  state.seq += 1;
  state.target = normalized.target;
  state.at = Date.now();
  return { ok: true, seq: state.seq, target: normalized.target, at: state.at };
}

/** Latest target, or null when the caller has already seen that sequence. */
export function getUiNav(after = 0) {
  const state = slot();
  const n = Number(after);
  const seen = Number.isFinite(n) ? n : 0;
  const target = state.target && state.seq > seen ? state.target : null;
  return { ok: true, seq: state.seq, target, at: state.at };
}

/** Test helper: clear the shared slot. */
export function resetUiNav() {
  const state = slot();
  state.seq = 0;
  state.target = null;
  state.at = 0;
}
