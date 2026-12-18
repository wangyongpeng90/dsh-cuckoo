/** Turn one DSH model request into a magpie plugin `fetch` call and translate the reply. */
import { magpieRoute } from "./state.js";
import { getMagpieService } from "./service.js";
import { protocolForNpm, encodeRequest, translateStream } from "./protocol.js";
import { recordUsageLedger } from "./ledger.js";

/**
 * Common image budget: long edge 2048px, hard 5 MB, soft target 4 MB. DSH only resizes
 * through readImageRequest when the adapter's imageRequestTarget is smaller than the source;
 * the default adapter target is the image itself (no compression).
 */
export const MAGPIE_IMAGE_TARGET = { width: 2048, height: 2048, maxImageBytes: 5 * 1024 * 1024, imageTargetBytes: 4 * 1024 * 1024 };

async function collectImages(hostCtx, options) {
  const map = new Map();
  let any = false;
  for (const message of options.messages || []) {
    for (const block of message && message.content ? message.content : []) {
      if (block && block.type === "image" && block.offloaded !== true) { any = true; }
    }
  }
  if (!any) return map;
  const attachments = hostCtx && typeof hostCtx.get === "function" ? hostCtx.get("attachments") : undefined;
  if (!attachments || typeof attachments.readImageRequest !== "function") throw new Error("DSH 附件服务不可用，无法读取图片");
  for (const message of options.messages || []) {
    for (const block of message && message.content ? message.content : []) {
      if (!block || block.type !== "image" || block.offloaded === true) continue;
      const ref = block.attachment;
      if (!ref || !ref.attachmentId || map.has(ref.attachmentId)) continue;
      const out = await attachments.readImageRequest(ref, MAGPIE_IMAGE_TARGET, options.signal);
      map.set(ref.attachmentId, { mediaType: out.mediaType, data: Buffer.from(out.data).toString("base64") });
    }
  }
  return map;
}

export async function* magpieGenerate(options, hostCtx) {
  const service = getMagpieService();
  if (!service) throw new Error("Magpie 插件服务未启动");
  const route = magpieRoute(options.provider);
  if (!route) throw new Error("未知的 Magpie 插件路由：" + String(options.provider));
  const model = (route.models || []).find((m) => m.id === options.model) || {
    id: options.model, name: options.model, apiId: options.model, npm: route.npm || "@ai-sdk/openai-compatible", url: "",
    contextWindow: undefined, maxOutput: undefined, efforts: [], inputModalities: ["text"],
  };
  const protocol = protocolForNpm(model.npm || route.npm);
  const images = await collectImages(hostCtx, options);
  const body = encodeRequest(protocol, options, model, images);
  const payload = Buffer.from(JSON.stringify(body), "utf8").toString("base64");
  const stream = service.host.fetchStream({
    provider: route.providerId,
    account: route.account,
    model: model.apiId || options.model,
    npm: model.npm || route.npm || "",
    protocol,
    url: "",
    method: "POST",
    headers: {},
    body: payload,
    session: options.sessionId !== undefined && options.sessionId !== null ? String(options.sessionId) : "",
    effort: options.reasoningEffort ? String(options.reasoningEffort) : "",
  }, options.signal);
  const iterator = stream[Symbol.asyncIterator]();
  const first = await iterator.next();
  if (first.done) throw new Error("magpie 插件没有返回响应");
  const head = first.value;
  if (!head || head.type !== "head") throw new Error("magpie 插件响应格式错误");
  if (head.status < 200 || head.status >= 300) {
    const pieces = [];
    for (;;) {
      const next = await iterator.next();
      if (next.done) break;
      if (next.value && next.value.type === "chunk") pieces.push(next.value.data);
    }
    const text = Buffer.concat(pieces).toString("utf8").slice(0, 4000);
    let message = "上游 HTTP " + head.status;
    try {
      const parsed = JSON.parse(text);
      const detail = (parsed && parsed.error && (parsed.error.message || parsed.error.type)) || (parsed && (parsed.message || parsed.detail)) || text;
      message += "：" + String(detail).slice(0, 600);
    } catch (_) { if (text) message += "：" + text.slice(0, 600); }
    throw new Error(message);
  }
  const chunks = (async function* () {
    for (;;) {
      const next = await iterator.next();
      if (next.done) return;
      if (next.value && next.value.type === "chunk") yield next.value.data;
    }
  })();
  for await (const chunk of translateStream(protocol, chunks)) {
    if (chunk && chunk.type === "usage" && chunk.usage) {
      recordUsageLedger({ provider: route.providerId, account: route.account, model: options.model, usage: chunk.usage });
    }
    yield chunk;
  }
}