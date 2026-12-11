const ANCHORS = [
  { name: "agent:loop", needle: "You are a coding agent powered by" },
  { name: "tools:ptc-only", needle: "is the only tool you can call directly" },
  { name: "tools:sdk", needle: "## Writing code for run_code" },
];

export const DEFAULT_POLICY = { "tools:sdk": true, "tools:ptc-only": true, "agent:loop": true };

function boundariesFor(systemText, sections) {
  const marks = [];
  let cursor = 0;
  for (const section of sections || []) {
    const text = String(section.text || "");
    if (text.length === 0) continue;
    const at = systemText.indexOf(text, cursor);
    if (at < 0) continue;
    marks.push({ name: section.name, start: at, end: at + text.length });
    cursor = at + text.length;
  }
  for (const anchor of ANCHORS) {
    let at = systemText.indexOf(anchor.needle);
    while (at >= 0) {
      const inside = marks.some((m) => at >= m.start && at < m.end);
      if (!inside) marks.push({ name: anchor.name, start: at, end: -1 });
      at = systemText.indexOf(anchor.needle, at + anchor.needle.length);
    }
  }
  marks.sort((a, b) => a.start - b.start);
  for (let i = 0; i < marks.length; i += 1) {
    if (marks[i].end < 0) marks[i].end = i + 1 < marks.length ? marks[i + 1].start : systemText.length;
  }
  return marks;
}

export function filterSystem(systemText, sections, enabled) {
  const policy = enabled && typeof enabled === "object" ? enabled : DEFAULT_POLICY;
  const marks = boundariesFor(systemText, sections);
  if (marks.length === 0) return { text: systemText, kept: [] };
  const kept = [];
  let out = "";
  let cursor = 0;
  for (const mark of marks) {
    if (mark.start > cursor) out += systemText.slice(cursor, mark.start);
    if (policy[mark.name] === true) {
      out += systemText.slice(mark.start, mark.end);
      kept.push(mark.name);
    }
    cursor = Math.max(cursor, mark.end);
  }
  if (cursor < systemText.length) out += systemText.slice(cursor);
  return { text: out, kept };
}
