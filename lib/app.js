import { dataDir } from "./store.js";
import { reconnectAccounts } from "./capy/accounts.js";
import { registerProviders, registerGatewayRoute } from "./provider.js";
import { mountRoutes } from "./routes.js";
import { startMagpie } from "./magpie/service.js";
import { registerMagpieAssistant } from "./magpie/assistant.js";
import { autoUpdateTick } from "./update.js";

export { registerGatewayRoute };

export const name = "cuckoo";
export const inject = [];

/**
 * Register this build's provider adapters and host routes.
 *
 * lib/index.js reloads this module whenever the source changes: it re-bundles
 * lib/app.js and imports the fresh build. So every registration has to be
 * releasable - the disposer returned here unregisters the adapters and unmounts
 * the routes before the next generation takes over, otherwise a swap would
 * leave the old provider routes pointing at the previous module instances.
 */
export async function install(ctx) {
  const disposers = [];
  const add = (dispose) => { if (typeof dispose === "function") disposers.push(dispose); };

  // One check shortly after start-up, then every six hours. The tick may also
  // stage a download for the next start; failures stay in update.json and must
  // never disturb the provider.
  const soon = setTimeout(() => { void autoUpdateTick().catch(() => {}); }, 15000);
  const every = setInterval(() => { void autoUpdateTick().catch(() => {}); }, 6 * 60 * 60 * 1000);
  add(() => { clearTimeout(soon); clearInterval(every); });

  reconnectAccounts(dataDir()).catch((error) => {
    console.warn("[cuckoo] 账号重连失败: " + String(error && error.message ? error.message : error));
  });

  const llm = ctx.inject(["llm"], (llmCtx) => {
    try {
      for (const handle of registerProviders(llmCtx) || []) add(handle);
      console.log("[cuckoo] provider registered");
    } catch (error) {
      console.warn("[cuckoo] provider 注册失败: " + String(error && error.message ? error.message : error));
    }
  });
  if (llm && typeof llm.then === "function") await llm;

  // Magpie 社区反代插件：加载器子进程 + 路由快照，在后台完成首次加载与模型拉取。
  const magpie = await startMagpie(ctx).catch((error) => {
    console.warn("[cuckoo] magpie 插件服务启动失败: " + String(error && error.message ? error.message : error));
    return null;
  });
  if (magpie) add(() => magpie.dispose());

  // Magpie AI 引导（M1+M2+M3）：/cuckoo 命令 + 按会话启用的 magpie_* 工具作用域（不常驻；
  // 只在「问 AI」新建的会话里由 POST /cuckoo/magpie/ai-session 启用）。
  // 见 docs/requirements/270101-vn587t-magpie-ai-guide.md。
  try {
    add(await registerMagpieAssistant(ctx, magpie));
  } catch (error) {
    console.warn("[cuckoo] Magpie AI 助手注册失败: " + String(error && error.message ? error.message : error));
  }

  const web = ctx.inject(["webServer"], (webCtx) => {
    if (typeof webCtx.effect !== "function") {
      add(mountRoutes(webCtx));
      return undefined;
    }
    // Mount in an effect so the routes follow the plugin's lifecycle, and keep
    // the effect's disposer so a hot swap can release them right away.
    const effect = webCtx.effect(() => mountRoutes(webCtx), "dsh-cuckoo: routes");
    add(effect);
    return effect;
  });
  if (web && typeof web.then === "function") await web;

  console.log("[cuckoo] plugin loaded");
  return () => {
    for (const dispose of disposers.splice(0)) {
      try {
        const result = dispose();
        if (result && typeof result.then === "function") void result.catch(() => {});
      } catch (_) { /* 逐个释放，一个失败不阻塞其余 */ }
    }
  };
}
