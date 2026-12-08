import fs from "node:fs";
import path from "node:path";
import { dataDir } from "./store.js";

const ORDER_HINT = {
  "harness:identity": -1000,
  "deployment:persona-prefix": 0,
  "team:policy": 600,
  "tools:ptc-only": 800,
  "mcp-resource-servers": 3100,
  "mcp:everything": 3100,
  "tools:sdk": 5000,
  "ui:deliverable-file-references": 9000,
  "harness:source": 10000,
  "app:web-surface": 10100,
  "deployment:persona-suffix": 10200,
  "working-directory:current": 100,
  "sandbox:policy": 110,
  "approval:policy": 115,
};

const REGION_ANCHORS = [
  { needle: "You are a coding agent powered by", label: "agent:loop 通用指引（含模型名，动态）" },
  { needle: "is the only tool you can call directly", label: "tools:ptc-only 只能用 run_code 的硬规则" },
  { needle: "## Writing code for run_code", label: "tools:sdk run_code 用法说明" },
  { needle: "A skill is a reusable set of task-specific instructions", label: "技能目录（上下文）" },
];

function orderOf(section) {
  if (typeof section.order === "number" && Number.isFinite(section.order)) return section.order;
  const hint = ORDER_HINT[section.name];
  return typeof hint === "number" ? hint : "?";
}

function contentText(content) {
  if (!Array.isArray(content)) return "";
  return content.map((block) => {
    if (!block || typeof block !== "object") return "";
    if (block.type === "text") return String(block.text || "");
    if (block.type === "reasoning") return "[reasoning] " + String(block.text || "");
    if (block.type === "tool-call") return "[tool-call " + String(block.name || "") + "] " + String(block.arguments || "");
    if (block.type === "image") return "[image]";
    if (block.type === "file") return "[file]";
    return "";
  }).filter((t) => t.length > 0).join("\n");
}

function marker(text) {
  const line = "=".repeat(78);
  return line + "\n" + text + "\n" + line;
}

function subMarker(text) {
  return "── " + text + " " + "─".repeat(Math.max(4, 74 - text.length));
}

function labelRegions(text) {
  const body = String(text || "");
  const hits = [];
  for (const anchor of REGION_ANCHORS) {
    let at = body.indexOf(anchor.needle);
    while (at >= 0) {
      hits.push({ at, label: anchor.label });
      at = body.indexOf(anchor.needle, at + anchor.needle.length);
    }
  }
  hits.sort((a, b) => a.at - b.at);
  if (hits.length === 0) return [{ label: "会话作用域内容", text: body }];
  const parts = [];
  if (hits[0].at > 0) parts.push({ label: "（前置）", text: body.slice(0, hits[0].at) });
  for (let i = 0; i < hits.length; i += 1) {
    const end = i + 1 < hits.length ? hits[i + 1].at : body.length;
    parts.push({ label: hits[i].label, text: body.slice(hits[i].at, end) });
  }
  return parts;
}

export function buildCapture(input) {
  const sections = Array.isArray(input.sections) ? input.sections.slice() : [];
  const systemText = String(input.systemText || "");
  const out = [];

  out.push("# DSH 提示词完整捕获（全文，无截断）");
  out.push("");
  out.push("- 时间：" + input.time);
  out.push("- 后端：" + input.scope + "（provider " + input.provider + "，model " + input.model + "）");
  out.push("- 系统提示词：" + systemText.length + " 字符，消息 " + (input.messages || []).length + " 条");
  out.push("");

  out.push(marker("一、系统提示词（按 DSH 段顺序标注）"));
  let cursor = 0;
  let matched = 0;
  for (const section of sections) {
    const text = String(section.text || "");
    if (text.length === 0) {
      out.push("");
      out.push(subMarker("[" + orderOf(section) + "] " + section.name + "（空段）"));
      continue;
    }
    const at = systemText.indexOf(text, cursor);
    if (at < 0) {
      out.push("");
      out.push(subMarker("[" + orderOf(section) + "] " + section.name + "（本次未启用）"));
      continue;
    }
    if (at > cursor) {
      const region = systemText.slice(cursor, at);
      for (const part of labelRegions(region)) {
        out.push("");
        out.push(subMarker("[会话作用域] " + part.label + "，" + part.text.length + " 字符"));
        out.push(part.text);
      }
    }
    out.push("");
    out.push(subMarker("[" + orderOf(section) + "] " + section.name + "（" + (section.dynamic ? "动态生成" : "固定") + "，" + text.length + " 字符）"));
    out.push(text);
    cursor = at + text.length;
    matched += 1;
  }
  if (cursor < systemText.length) {
    const tail = systemText.slice(cursor);
    for (const part of labelRegions(tail)) {
      out.push("");
      out.push(subMarker("[尾部] " + part.label + "，" + part.text.length + " 字符"));
      out.push(part.text);
    }
  }
  out.push("");
  out.push("（按段定位成功 " + matched + " / " + sections.length + "）");

  const contexts = Array.isArray(input.contexts) ? input.contexts : [];
  out.push("");
  out.push(marker("二、运行时上下文（作为独立快照消息插入历史）"));
  if (contexts.length === 0) out.push("（本轮没有上下文贡献）");
  for (const context of contexts) {
    const text = String(context.text || "");
    if (text.length === 0) continue;
    out.push("");
    out.push(subMarker("[" + orderOf(context) + "] " + context.name + "，" + text.length + " 字符）"));
    out.push(text);
  }

  out.push("");
  out.push(marker("三、本轮请求消息（按顺序，全文）"));
  const messages = Array.isArray(input.messages) ? input.messages : [];
  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i] || {};
    const body = contentText(message.content);
    out.push("");
    out.push(subMarker("消息 #" + (i + 1) + " role=" + String(message.role || "?") + "，" + body.length + " 字符）"));
    out.push(body);
  }

  out.push("");
  out.push(marker("四、实际发给对方的文本（全文）"));
  out.push(String(input.outgoing || ""));

  return out.join("\n");
}

export function writeCapture(name, content) {
  fs.mkdirSync(dataDir(), { recursive: true });
  const file = path.join(dataDir(), name);
  fs.writeFileSync(file, String(content), "utf8");
  return file;
}
