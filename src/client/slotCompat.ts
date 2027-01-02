/**
 * 客户端向宿主 slot 注册部件时的容错（见 docs/requirements/270102-50n7a5-magpie-credits-total.md 的发布说明与 270102-k3m9xw）。
 *
 * 背景：不同版本的 DSH 声明的 slot 不同（例如旧版没有右侧会话面板 conversation.session.panel.environment.row，
 * 或没有输入框下方状态栏 conversation.composer.dock）。新版 DSH（0.4.0）的 slots.inject 对未声明 slot 是惰性的，
 * 但旧版/其它宿主可能没有 slots.inject，或对未知 slot 直接抛错（"slot ... is not declared"）。
 * 如果直接调用 ctx.slots.inject / ctx.slots.register 且不兜底，一个 slot 不存在就可能让整个 apply() 失败，
 * 连 cuckoo 管理页都打不开。这里统一兜底：任何 slot 注册失败只告警一次，不影响其它 slot 与插件其余功能。
 *
 * 单独成模块是为了能被 node 直接导入做单测（entry.tsx 依赖 host-react / Astryx，不能在 Node 里跑）。
 */

export type SlotWarn = (key: string, error: unknown) => void;

/**
 * 向宿主注册一个 slot 部件；返回是否真的调用了 slots.inject。
 *  - ctx / ctx.slots 缺失或没有 inject/register 方法 → 直接跳过（返回 false），不抛错；
 *  - factory 里的 register 抛错 → 告警一次，返回 undefined，不抛错；
 *  - slots.inject 同步抛错或返回 rejected Promise → 告警一次，不抛错。
 */
export function registerSlot(ctx: any, key: string, factory: () => any, onWarn?: SlotWarn): boolean {
  const slots = ctx && ctx.slots;
  if (!slots || typeof slots.inject !== 'function' || typeof slots.register !== 'function') return false;
  const warn = (error: unknown) => { try { if (onWarn) onWarn(key, error); } catch (_) { /* 告警失败不影响注册流程 */ } };
  const safeFactory = () => {
    try {
      return factory();
    } catch (error) {
      warn(error);
      return undefined;
    }
  };
  try {
    const result = slots.inject(key, safeFactory);
    if (result && typeof result.catch === 'function') result.catch((error: unknown) => warn(error));
    return true;
  } catch (error) {
    warn(error);
    return false;
  }
}
