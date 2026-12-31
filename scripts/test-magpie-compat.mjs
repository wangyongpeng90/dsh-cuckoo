// 多插件兼容性回归测试（见 docs/requirements/261229-bpunyo-magpie-install-404.md）：
// - badge-quota：账号胶囊不再写死「名字带 token 的窗口」，按 aside/credits/balance/已用比例通用选主窗口；
// - normalizeUsage：保留 magpie host.js usageOf 的 kind / startsAt / actions，未知字段不报错；
// - quotaSignal：按插件返回的窗口通用计算，不依赖窗口名。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// 隔离用户数据：MagpieService 构造时读 prefs.json 的 quotaLimit（261229-o6npsf），这里按默认 80 断言。
const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "cuckoo-compat-"));
process.env.DSH_CUCKOO_DATA = tmpData;

import { pickMainWindow, windowRatio, pctOf, badgeQuotaOf, badgeSlidesOf, shortWindowName, resetInText, usageToneOf } from "../lib/magpie/badge-quota.js";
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

test("badge-quota：badgeSlidesOf 主窗口在前、其余按已用比例降序，只给数值与短名", () => {
  const usage = {
    windows: [
      { name: "Credits", used: 40, display: "40 / 100", amount: 40, limit: 100, resetsAt: "2026-12-29T12:00:00Z" },
      { name: "Extra credits", used: 80, display: "412.49 / 525", amount: 412.49, limit: 525, aside: true },
      { name: "Total credits", used: 60, display: "512.49 / 594", amount: 512.49, limit: 594, aside: true },
      { name: "deepseek-v4.1-flash tokens (est.)", used: 62.4, display: "31.2M / ~50M", amount: 31.2e6, limit: 50e6, aside: true },
      { name: "Prepaid credits", balance: 12.5, display: "12.5 credits" },
    ],
  };
  const slides = badgeSlidesOf(usage);
  // 主窗口：阻塞窗口里已用最高 → Credits；其余按 windowRatio（优先 used）降序：Extra 80 → deepseek 62.4 → Total 60；Prepaid 无比例 ratio=-1 排最后
  assert.deepEqual(slides.map((s) => s.fullName), ["Credits", "Extra credits", "deepseek-v4.1-flash tokens (est.)", "Total credits", "Prepaid credits"]);
  assert.deepEqual(slides.map((s) => s.name), ["积分", "额外积分", "deepseek 估算", "总积分", "预付费积分"]);
  // 胶囊轮播只显示数值 + 百分比（不带窗口名）
  assert.equal(slides[0].value, "40 / 100 · 40%");
  assert.equal(slides[1].value, "412.49 / 525 · 79%");
  assert.equal(slides[2].value, "31.2M / ~50M · 62%");
  assert.equal(slides[4].value, "12.5 credits");
  assert.equal(slides[1].fullTip, "Extra credits  412.49 / 525 · 79%");
  assert.equal(slides[0].ratio, 40);
  assert.equal(slides[4].ratio, -1);
  assert.equal(typeof slides[0].resetText, "string");
  assert.equal(badgeSlidesOf(null).length, 0);
  assert.equal(badgeSlidesOf({ windows: "nope" }).length, 0);
});

test("badge-quota：边界窗口的数值/百分比回退与短名规则", () => {
  // 被拒 token 窗口：used=100、display 为空、无 amount/limit → 只显示 100%，不能算成 0 / ?
  const refused = badgeSlidesOf({ windows: [{ name: "deepseek-v4.1-flash tokens", used: 100, display: "" }] })[0];
  assert.equal(refused.value, "100%");
  assert.equal(refused.valueText, "");
  assert.equal(refused.pct, "100%");
  assert.equal(refused.name, "deepseek token");
  // 无 display 的计数窗口回退到 amount / limit（大数缩写）
  const counted = badgeSlidesOf({ windows: [{ name: "Credits", used: 0, amount: 31.2e6, limit: 50e6 }] })[0];
  assert.equal(counted.value, "31.2M / 50M · 62%");
  // 未知窗口名原样显示，不依赖插件名
  assert.equal(shortWindowName("My special window"), "My special window");
  assert.equal(shortWindowName("kimi-k3.2-flash tokens (est.)"), "kimi 估算");
  assert.equal(shortWindowName("Free model tokens"), "免费模型 token");
  assert.equal(shortWindowName(""), "额度");
  // 重置时间文案：不出现「0 分钟后重置」
  const now = Date.parse("2026-12-29T10:00:00Z");
  assert.equal(resetInText("2026-12-29T09:59:30Z", now), "即将重置");
  assert.equal(resetInText("2026-12-29T10:00:20Z", now), "1 分钟后重置");
  assert.equal(resetInText("2026-12-29T11:20:00Z", now), "2 小时后重置");
  assert.equal(resetInText("2027-01-01T10:00:00Z", now), "3 天后重置");
  assert.equal(resetInText("", now), "");
  assert.equal(resetInText("bad", now), "");
});

test("badge-quota：usageToneOf 按 90% / 100% 分档，无比例回退 ok", () => {
  assert.equal(usageToneOf(-1), "ok");
  assert.equal(usageToneOf(NaN), "ok");
  assert.equal(usageToneOf(undefined), "ok");
  assert.equal(usageToneOf(0), "ok");
  assert.equal(usageToneOf(89.9), "ok");
  assert.equal(usageToneOf(90), "warn");
  assert.equal(usageToneOf(99.9), "warn");
  assert.equal(usageToneOf(100), "full");
  assert.equal(usageToneOf(120), "full");
  // 与 badgeSlidesOf 的 ratio 字段配合：分档只看比例，不依赖窗口名/插件名
  const slides = badgeSlidesOf({ windows: [{ name: "Credits", used: 100, limit: 100 }, { name: "Extra", used: 95, limit: 100, aside: true }, { name: "Prepaid", balance: 12.5 }] });
  assert.deepEqual(slides.map((s) => usageToneOf(s.ratio)), ["full", "warn", "ok"]);
});
test("normalizeUsage：保留 kind / startsAt / actions，未知字段与缺失字段不报错", () => {
  // actions 只在插件实现了 auth.action 时保留（hasAction: true，magpie actionsOf 约定）；未声明时丢掉。
  const out = normalizeUsage({
    kind: "balance",
    plan: "Pro",
    balance: "12 credits",
    actions: [{ id: "refresh", label: "Refresh", confirm: "Sure?" }, { id: "bad" }, { id: "x", label: "X" }, { id: "y", label: "Y" }, { id: "z", label: "Z" }, { id: "w", label: "W" }],
    windows: [{ name: "Monthly", used: 10, startsAt: "2026-12-01T00:00:00Z", resetsAt: "2027-01-01T00:00:00Z", unknownField: { a: 1 } }],
    futureField: 123,
  }, { hasAction: true });
  assert.equal(out.kind, "balance");
  assert.equal(out.windows[0].startsAt, "2026-12-01T00:00:00.000Z");
  assert.equal(out.windows[0].resetsAt, "2027-01-01T00:00:00.000Z");
  assert.equal(out.actions.length, 4, "最多保留 4 个合法 action");
  assert.deepEqual(out.actions[0], { id: "refresh", label: "Refresh", confirm: "Sure?" });
  assert.equal("futureField" in out, false);
  assert.equal(normalizeUsage({ kind: "weird" }).kind, undefined);
  assert.equal(normalizeUsage({ actions: "nope" }, { hasAction: true }).actions, undefined);
  assert.equal(normalizeUsage({ actions: [{ id: "refresh", label: "Refresh" }] }).actions, undefined, "没有 auth.action 的插件不保留按钮");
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

try { fs.rmSync(tmpData, { recursive: true, force: true }); } catch (_) { /* ignore */ }
