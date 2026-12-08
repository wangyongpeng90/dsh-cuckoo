/**
 * dsh-cuckoo plugin entry.
 *
 * Registers the cukoo provider, restarts the account backends, and mounts the
 * host routes the management page uses. The webServer service may activate
 * after this plugin, so routes are mounted inside a child fiber.
 */
import { dataDir } from "./store.js";
import { reconnectAccounts } from "./capy/accounts.js";
import { registerProviders, registerGatewayRoute } from "./provider.js";
import { mountRoutes } from "./routes.js";

export { registerGatewayRoute };

export const name = "cuckoo";
export const inject = [];

export function apply(ctx) {
  reconnectAccounts(dataDir()).catch((error) => {
    console.warn("[cuckoo] 账号重连失败: " + String(error && error.message ? error.message : error));
  });

  ctx.inject(["llm"], (llmCtx) => {
    try {
      registerProviders(llmCtx);
      console.log("[cuckoo] provider registered");
    } catch (error) {
      console.warn("[cuckoo] provider 注册失败: " + String(error && error.message ? error.message : error));
    }
  });

  ctx.inject(["webServer"], (webCtx) => {
    webCtx.effect(() => mountRoutes(webCtx), "dsh-cuckoo: routes");
  });

  console.log("[cuckoo] plugin loaded");
}
