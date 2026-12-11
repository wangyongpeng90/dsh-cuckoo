function blockText(block) {
  if (!block || typeof block !== "object") return "";
  if (block.type === "text") return String(block.text || "");
  if (block.type === "reasoning") return "";
  if (block.type === "tool-call") {
    return "（这一步调用了工具：\n" + String(block.arguments || "") + "\n）";
  }
  return "";
}

export function contentText(content) {
  if (!Array.isArray(content)) return "";
  return content.map(blockText).filter((t) => t.length > 0).join("\n");
}

/** Kept for call sites; text is never truncated. */
export function clip(text) {
  return String(text || "");
}

/** One chat-store message for a tool result the model wrote earlier. */
export function toolText(message) {
  const body = clip(contentText(message.content));
  return "工具执行结果（" + (message.isError ? "失败" : "成功") + "）：\n" + body;
}

export function userText(message) {
  return clip(contentText(message.content));
}

/**
 * The whole conversation as plain text: user, assistant and tool results.
 *
 * A jam is stateful, so this is only used when a jam has to be opened in the
 * middle of a conversation (first turn, or recovering from a dead jam). Replaying
 * only the user-role text there loses every assistant reply and tool result.
 */
export function conversationText(messages) {
  const parts = [];
  for (const message of messages || []) {
    if (!message) continue;
    if (message.role === "user") {
      const text = userText(message);
      if (text.length > 0) parts.push("用户:\n" + text);
    } else if (message.role === "assistant") {
      const text = contentText(message.content);
      if (text.length > 0) parts.push("助手:\n" + clip(text));
    } else if (message.role === "tool") {
      parts.push(toolText(message));
    }
  }
  return parts.join("\n\n");
}

/** First message of a jam: system prompt, injected context, then the task last. */
export function openingText(systemText, contextText, taskText) {
  const system = String(systemText || "");
  const context = String(contextText || "");
  const parts = [];
  if (system.length > 0) parts.push("【系统指令】\n" + clip(system));
  if (context.length > 0) parts.push("【环境信息】\n" + clip(context));
  if (String(taskText || "").length > 0) parts.push(String(taskText));
  return parts.join("\n\n");
}

/** Fence marker used when describing the code-block convention. */
const FENCE = String.fromCharCode(96, 96, 96);

/** The operational situation every cuckoo turn runs in, explained for the model. */
export function scenarioInstruction() {
  return [
    "# 背景",
    "现在我有个机器因为权限问题，只能通过一个古老的后管进行操作。",
    "这个后管只提供了：",
    "- 一个 js 窗口",
    "- 一个结果展示框（需要展示结果可以使用 log() 方法）",
    "- 一份使用说明，就是后面 Writing code for run_code 的内容",
    "",
    "只能在里面写 js，并且只能用它提供的 js 方法来操作文件。可我并不懂如何操作，希望你能帮助我操作。",
    "",
    "## 关于系统",
    "- 由于我是小白，如果你想让我在执行窗口里执行 js 代码，需要放在以 " + FENCE + "cuckoo 开头、以 " + FENCE + " 结尾的代码块中，便于我分辨。",
    "- 正确的做法：需要我确认时，不要在回复中使用 cuckoo 代码块。",
    "- 错误的做法：需要我确认时却还输出 cuckoo 代码，cuckoo 会自动执行，导致我没法及时回复你。",
    "- 你的任何 " + FENCE + "cuckoo" + FENCE + " 代码块都会被系统立即执行。",
  ].join("\n");
}
