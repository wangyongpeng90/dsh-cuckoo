import { normalizeActions } from "./hooks.js";

/**
 * 把插件 auth.usage 的原始返回归一化成管理页 / 轮询共用的形状（字段名与 magpie 的 host.js usageOf 一致）。
 * 单独抽成模块是为了能被测试直接导入：loader-host.js 是子进程入口，一 import 就会挂 stdin 监听。
 * 见 docs/requirements/261229-csc6t7-magpie-account-rotation.md、
 * docs/requirements/261229-bpunyo-magpie-install-404.md。
 *
 * 通用性：这里只做「插件返回什么就保留什么」的归一化，不假设某个插件的窗口名或字段：
 *  - kind: magpie host.js 的 subscription / plan / balance（插件用它说明账号类型，例如按量钱包没有 windows）；
 *  - windows[].startsAt: 窗口开始时间（magpie 画时间进度用）；
 *  - actions: 插件在用量卡上声明的按钮（auth.action 的 id/label/confirm/labels/confirms）；
 *    只有插件实现了 auth.action 时才保留（options.hasAction），最多 4 个，规则同 magpie actionsOf；
 *    见 docs/requirements/261229-h00k5x-magpie-hooks-compat.md；
 *  - 所有未知字段不参与路由，但也不会让归一化报错；没有 windows 的插件（纯余额/订阅）照常返回空数组。
 */
export function normalizeUsage(raw, options = {}) {
  const text = (v) => (typeof v === "string" ? v : "");
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : 0);
  const when = (v) => {
    if (v === undefined || v === null || v === "") return "";
    const d = new Date(typeof v === "number" && v < 1e11 ? v * 1000 : v);
    return Number.isNaN(d.getTime()) ? "" : d.toISOString();
  };
  const ids = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);
  // 注意这里必须判 raw（以前写成 typeof u === 'object'，u 处于 TDZ，调用必抛 ReferenceError）。
  const u = raw && typeof raw === "object" ? raw : {};
  // 卡片按钮（auth.action）：只有插件真的实现了 auth.action 才保留（options.hasAction），规则对齐 magpie actionsOf。
  const actions = normalizeActions(u.actions, options.hasAction === true);
  return {
    plan: text(u.plan), until: when(u.until), renew: u.renew === "auto" || u.renew === "off" ? u.renew : "",
    balance: text(u.balance), error: text(u.error), user: text(u.user),
    ...(u.kind === "subscription" || u.kind === "plan" || u.kind === "balance" ? { kind: u.kind } : {}),
    signIn: ["expired", "kept", "renewed"].includes(u.signIn) ? u.signIn : "",
    // magpie 的 Usage 里还有 resets（可手动用的限流重置卡）与 notRead（插件没去读，不是失败）；
    // 以前只保留了 windows，导致「重置卡」信息在管理页丢失。见 docs/requirements/261229-csc6t7-magpie-account-rotation.md。
    ...(u.notRead === true ? { notRead: true } : {}),
    ...(actions.length ? { actions } : {}),
    resets: u.resets && typeof u.resets === "object" ? {
      count: num(u.resets.count), until: when(u.resets.until), byWindow: u.resets.byWindow === true,
      fiveHour: num(u.resets.fiveHour), weekly: num(u.resets.weekly), team: u.resets.team === true,
      each: (Array.isArray(u.resets.each) ? u.resets.each : []).filter((r) => r && typeof r === "object").map((r) => ({
        id: text(r.id).trim().slice(0, 200), until: when(r.until), window: r.window === "fiveHour" || r.window === "weekly" ? r.window : "",
      })),
    } : null,
    windows: (Array.isArray(u.windows) ? u.windows : []).filter((w) => w && typeof w === "object").map((w) => ({
      name: text(w.name), used: w.used == null ? null : Math.max(0, Number(w.used) || 0),
      resetsAt: when(w.resetsAt), startsAt: when(w.startsAt), resetSecs: Math.max(0, Math.round(num(w.resetSecs))),
      display: text(w.display), amount: num(w.amount), limit: num(w.limit), unit: text(w.unit), span: num(w.span),
      model: text(w.model), models: ids(w.models), notModels: ids(w.notModels),
      family: text(w.family), pool: text(w.pool), aside: w.aside === true,
      runsOutAt: when(w.runsOutAt), runsOut: num(w.runsOut), outlasts: num(w.outlasts),
      credits: w.credits === true, free: w.free === true,
      balance: typeof w.balance === "number" && Number.isFinite(w.balance) ? Math.max(0, w.balance) : null,
      balanceText: text(w.balanceText),
      marker: typeof w.marker === "number" && Number.isFinite(w.marker) ? Math.max(0, Math.min(100, w.marker)) : null,
    })),
  };
}
