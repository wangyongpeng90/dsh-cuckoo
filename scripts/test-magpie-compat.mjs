// 多插件兼容性回归测试（见 docs/requirements/261229-bpunyo-magpie-install-404.md）：
// - badge-quota：账号胶囊不再写死「名字带 token 的窗口」，按 aside/credits/balance/已用比例通用选主窗口；
// - normalizeUsage：保留 magpie host.js usageOf 的 kind / startsAt / actions，未知字段不报错；
// - quotaSignal：按插件返回的窗口通用计算，不依赖窗口名。
import { test } from "node:test";
import assert from "node:assert/strict";

import { pickMainWindow, windowRatio, pctOf, badgeQuotaOf } from "../lib/magpie/badge-quota.js";
import { normalizeUsage } from "../lib/magpie/usage.js";
import { MagpieService } from "../lib/magpie/service.js";

test("badge-quota：qoder 这类只有 Credits 的插件能选中并显示百分比", () => {
  const usage = { windows: [{ name: "Credits", used: 100, display: "0 credits left" }] };
  assert.equal(pickMainWindow(usage).name, "Credits");
  const out = badgeQuotaOf(usage);
  assert.equal(out.text, "0 credits left");
  assert.match(out.tip, /Credits/);
});

test("badge-quota：多窗口时选阻塞窗口里最紧张的，不按名字带不带 token", () => {
  const usage = {
    windows: [
      { name: "deepseek-v4.1-flash tokens (est.)", used: 10, aside: true },
      { name: "5-hour window", used: 80, limit: 100, amount: 80, resetsAt: "2026-12-29T12:00:00Z" },
      { name: "Weekly", used: 20, limit: 100, amount: 20 },
      { name: "Credits", used: 100, credits: true },
    ],
  };
  const main = pickMainWindow(usage);
  assert.equal(main.name, "5-hour window", "aside / credits 不参与限额，取已用最高的阻塞窗口");
  assert.equal(badgeQuotaOf(usage).text, "80 / 100 · 80%");
});

test("badge-quota：全是 aside（WorkBuddy 估算 token 窗口）时仍展示 aside 里已用最高的", () => {
  const usage = {
    windows: [
      { name: "deepseek-v4.1-flash tokens (est.)", used: 22, limit: 100, amount: 22, aside: true },
      { name: "kimi-k3.2-flash tokens (est.)", used: 5, limit: 25, amount: 5, aside: true },
    ],
  };
  assert.equal(pickMainWindow(usage).name, "deepseek-v4.1-flash tokens (est.)");
  assert.equal(badgeQuotaOf(usage).text, "22 / 100 · 22%");
});

test("badge-quota：余额型窗口优先于百分比窗口；没有 windows 时用 balance / plan 兜底", () => {
  const wallet = { windows: [
    { name: "Monthly", used: 50, limit: 100, amount: 50 },
    { name: "Wallet", used: 0, balance: 12.5, balanceText: "12.5 积分 left", limit: 0 },
  ] };
  assert.equal(pickMainWindow(wallet).name, "Wallet");
  assert.equal(badgeQuotaOf(wallet).text, "12.5 积分 left");
  assert.equal(badgeQuotaOf({ balance: "1,234 credits", plan: "Pro" }).text, "1,234 credits");
  assert.equal(badgeQuotaOf({ plan: "Free plan" }).text, "Free plan");
  assert.deepEqual(badgeQuotaOf(null), { text: "", tip: "" });
});

test("badge-quota：窗口缺 limit 时用 used 显示、不算百分比；未知形状不抛错", () => {
  assert.equal(pctOf({ used: 100, display: "0 credits left" }), "");
  assert.equal(badgeQuotaOf({ windows: [{ name: "Credits", used: 100, display: "0 credits left" }] }).text, "0 credits left");
  assert.equal(windowRatio({}), -1);
  assert.equal(pickMainWindow({ windows: "nope" }), null);
  assert.equal(pickMainWindow({}), null);
  assert.equal(badgeQuotaOf({ windows: [null, 42, { name: "ok", used: 1 }] }).text.length > 0, true);
});

test("normalizeUsage：保留 kind / startsAt / actions，未知字段与缺失字段不报错", () => {
  const out = normalizeUsage({
    kind: "balance",
    plan: "Pro",
    balance: "12 credits",
    actions: [{ id: "refresh", label: "Refresh", confirm: "Sure?" }, { id: "bad" }, { id: "x", label: "X" }, { id: "y", label: "Y" }, { id: "z", label: "Z" }, { id: "w", label: "W" }],
    windows: [{ name: "Monthly", used: 10, startsAt: "2026-12-01T00:00:00Z", resetsAt: "2027-01-01T00:00:00Z", unknownField: { a: 1 } }],
    futureField: 123,
  });
  assert.equal(out.kind, "balance");
  assert.equal(out.windows[0].startsAt, "2026-12-01T00:00:00.000Z");
  assert.equal(out.windows[0].resetsAt, "2027-01-01T00:00:00.000Z");
  assert.equal(out.actions.length, 4, "最多保留 4 个合法 action");
  assert.deepEqual(out.actions[0], { id: "refresh", label: "Refresh", confirm: "Sure?" });
  assert.equal("futureField" in out, false);
  assert.equal(normalizeUsage({ kind: "weird" }).kind, undefined);
  assert.equal(normalizeUsage({ actions: "nope" }).actions, undefined);
});

test("quotaSignal：通用窗口选择不受 aside/credits/窗口名影响", () => {
  const svc = new MagpieService({});
  const now = Date.now();
  const iso = (ms) => new Date(ms).toISOString();
  const route = { providerId: "p", routeId: "cuckoo-magpie-p", account: "p", accounts: ["p", "p#2"], routing: "quota" };
  // 账号 A 只有 aside 估算窗口（已用 99% 但不算限额）；B 有阻塞窗口 10%
  svc.usageCache.set("p|p", { at: now, value: { windows: [{ name: "deepseek-v4.1-flash tokens (est.)", used: 99, limit: 100, aside: true }] } });
  svc.usageCache.set("p|p#2", { at: now, value: { windows: [{ name: "Credits", used: 10, limit: 100, resetsAt: iso(now + 3600e3) }] } });
  assert.equal(svc.quotaSignal("p", "p", now).blocked, false, "aside 窗口不阻塞账号");
  assert.equal(svc.pickQuotaAccount(route), "p#2", "有阻塞窗口和重置时间的账号更紧迫；只有 aside 的账号紧迫度 Infinity 排后");
  // 账号 A 阻塞窗口用尽 → 跳过；B 仍可选
  svc.usageCache.set("p|p", { at: now, value: { windows: [{ name: "Credits", used: 100, limit: 100, resetsAt: iso(now + 3600e3) }] } });
  assert.equal(svc.quotaSignal("p", "p", now).blocked, true);
  assert.equal(svc.pickQuotaAccount(route), "p#2");
  // 账号 A 的窗口已重置（resetsAt 过期）→ 不再阻塞
  svc.usageCache.set("p|p", { at: now, value: { windows: [{ name: "Credits", used: 100, limit: 100, resetsAt: iso(now - 1000) }] } });
  assert.equal(svc.quotaSignal("p", "p", now).blocked, false);
});
