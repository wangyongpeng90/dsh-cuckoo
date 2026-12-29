// 账本泛化回归测试（见 docs/requirements/261229-bpunyo-magpie-install-404.md）：
// 以前 ensureLedgerDay 写死 workbuddy-ai / deepseek-v4.1-flash，换日时整文件重写只留 workbuddy 的行，
// 其他 provider（qoder/trae/…）的记录全被丢掉，且全新安装时会凭空写出 workbuddy 的 0 行。
// 现在：从账本里出现过的 (provider, providerAccount, model) 组合保留，并把同 provider 下 auth 里
// 所有账号 × 该 provider 出现过的模型补成 0 行；不硬编码任何插件名/模型名；账本为空时不伪造行。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "cuckoo-ledger-"));
process.env.DSH_CUCKOO_DATA = tmpData;
after(() => { fs.rmSync(tmpData, { recursive: true, force: true }); });

const { ledgerDay, ledgerPath, ledgerTriples, ledgerZeroRows, ensureLedgerDay, recordUsageLedger } = await import("../lib/magpie/ledger.js");
const { magpieDir, authPath } = await import("../lib/magpie/store.js");

function writeAuth(auth) {
  fs.mkdirSync(magpieDir(), { recursive: true });
  fs.writeFileSync(authPath(), JSON.stringify(auth, null, 2), "utf8");
}
function readRows() {
  return fs.readFileSync(ledgerPath(), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
}
function resetLedger() {
  fs.rmSync(ledgerPath(), { force: true });
  fs.rmSync(path.join(magpieDir(), "usage-state.json"), { force: true });
}

test("ledgerDay 按北京时间换日", () => {
  assert.equal(ledgerDay(Date.parse("2026-12-28T15:59:59Z")), "2026-12-28");
  assert.equal(ledgerDay(Date.parse("2026-12-28T16:00:00Z")), "2026-12-29");
});

test("ledgerTriples 跳过坏行与缺字段行，按 (provider, 账号, 模型) 去重", () => {
  const text = [
    JSON.stringify({ provider: "a", providerAccount: "u1", model: "m1", in: 1 }),
    "{not json",
    JSON.stringify({ provider: "a", providerAccount: "u1", model: "m1", in: 2 }),
    JSON.stringify({ provider: "b", providerAccount: "u2", model: "m2" }),
    JSON.stringify({ provider: "c", providerAccount: "", model: "m3" }),
    JSON.stringify({ provider: "d", model: "m4" }),
    "",
  ].join("\n");
  assert.deepEqual(ledgerTriples(text), [
    { provider: "a", providerAccount: "u1", model: "m1" },
    { provider: "b", providerAccount: "u2", model: "m2" },
  ]);
});

test("换日：保留所有 provider 的历史组合，并给同 provider 的所有账号补 0 行（不硬编码 workbuddy）", () => {
  resetLedger();
  const now = Date.parse("2026-12-29T01:00:00Z"); // 北京时间 09:00
  writeAuth({
    "workbuddy-ai": { accountId: "wb-1", uid: "u1" },
    "workbuddy-ai#x1": { accountId: "wb-2", uid: "u2" },
    "qoder": { accountId: "q-1@example.com", uid: "u3" },
    "qoder#x2": { accountId: "q-2@example.com" },
    "trae-cn": { user: "t-user" },
    "other#z": { uid: "u9" },
  });
  fs.mkdirSync(magpieDir(), { recursive: true });
  fs.writeFileSync(ledgerPath(), [
    JSON.stringify({ t: "2026-12-28T03:00:00Z", provider: "workbuddy-ai", providerAccount: "wb-1", model: "deepseek-v4.1-flash", status: 200, in: 100, out: 10, cache_read: 0, cache_write: 0, reasoning: 0 }),
    JSON.stringify({ t: "2026-12-28T04:00:00Z", provider: "workbuddy-ai", providerAccount: "wb-1", model: "kimi-k3.2-flash", status: 200, in: 50, out: 5, cache_read: 0, cache_write: 0, reasoning: 0 }),
    JSON.stringify({ t: "2026-12-28T05:00:00Z", provider: "qoder", providerAccount: "q-1@example.com", model: "qwen3-coder", status: 200, in: 20, out: 2, cache_read: 0, cache_write: 0, reasoning: 0 }),
    JSON.stringify({ t: "2026-12-28T06:00:00Z", provider: "trae-cn", providerAccount: "t-user", model: "doubao-code", status: 200, in: 30, out: 3, cache_read: 0, cache_write: 0, reasoning: 0 }),
    JSON.stringify({ t: "2026-12-28T07:00:00Z", provider: "other", providerAccount: "u9", model: "custom-model", status: 200, in: 1, out: 1, cache_read: 0, cache_write: 0, reasoning: 0 }),
  ].join("\n") + "\n", "utf8");

  assert.equal(ensureLedgerDay(now), true);
  const rows = readRows();
  const key = (r) => r.provider + "|" + r.providerAccount + "|" + r.model;
  const keys = new Set(rows.map(key));
  // workbuddy：2 个账号 × 2 个模型
  assert.ok(keys.has("workbuddy-ai|wb-1|deepseek-v4.1-flash"));
  assert.ok(keys.has("workbuddy-ai|wb-1|kimi-k3.2-flash"));
  assert.ok(keys.has("workbuddy-ai|wb-2|deepseek-v4.1-flash"), "同 provider 第二个账号也要有 0 行");
  assert.ok(keys.has("workbuddy-ai|wb-2|kimi-k3.2-flash"));
  // qoder：2 个账号 × 1 个模型（以前换日会把 qoder 行整段丢掉）
  assert.ok(keys.has("qoder|q-1@example.com|qwen3-coder"));
  assert.ok(keys.has("qoder|q-2@example.com|qwen3-coder"));
  // trae / 任意其他 provider 同样保留
  assert.ok(keys.has("trae-cn|t-user|doubao-code"));
  assert.ok(keys.has("other|u9|custom-model"));
  assert.equal(rows.length, 8, "2×2 + 2×1 + 1 + 1");
  for (const r of rows) {
    assert.equal(r.status, 200);
    assert.equal(r.reset, true);
    assert.equal(r.in, 0); assert.equal(r.out, 0); assert.equal(r.cache_read, 0);
    assert.equal(r.t, new Date(now).toISOString());
  }
  // 同一天重复调用不再重写
  fs.appendFileSync(ledgerPath(), JSON.stringify({ t: new Date(now + 1000).toISOString(), provider: "qoder", providerAccount: "q-1@example.com", model: "qwen3-coder", status: 200, in: 7, out: 1, cache_read: 0, cache_write: 0, reasoning: 0 }) + "\n");
  assert.equal(ensureLedgerDay(now + 5000), false);
  assert.equal(readRows().length, 9, "同一天不重置");
});

test("全新安装（账本为空）：换日不伪造任何 provider/模型行", () => {
  resetLedger();
  writeAuth({ "workbuddy-ai": { accountId: "wb-1" }, "qoder": { accountId: "q-1" } });
  const now = Date.parse("2026-12-29T01:00:00Z");
  assert.equal(ensureLedgerDay(now), true);
  assert.equal(fs.readFileSync(ledgerPath(), "utf8"), "", "没有历史账本就没有可保留的组合");
  const state = JSON.parse(fs.readFileSync(path.join(magpieDir(), "usage-state.json"), "utf8"));
  assert.equal(state.day, "2026-12-29");
});

test("recordUsageLedger：任意 provider/账号写入后，次日换日仍保留它的组合", () => {
  resetLedger();
  writeAuth({ "trae-cn": { accountId: "trae-user-1" }, "qoder#a": { accountId: "qoder-user-1" } });
  const day1 = Date.parse("2026-12-29T02:00:00Z");
  // recordUsageLedger 内部用 Date.now() 换日：把「今天」固定在 day1，否则测试结果会随真实日期漂移
  // （真实日期已经到 12-30 时，写入阶段就把 usage-state 记为 12-30，后面 ensureLedgerDay(day2) 自然返回 false）。
  const realNow = Date.now;
  Date.now = () => day1;
  try {
    recordUsageLedger({ provider: "trae-cn", account: "trae-cn", model: "doubao-code", usage: { inputTokens: 10, outputTokens: 5 } });
    recordUsageLedger({ provider: "qoder", account: "qoder#a", model: "qwen3-coder", usage: { inputTokens: 3, outputTokens: 2 } });
  } finally { Date.now = realNow; }
  const rows1 = readRows();
  assert.equal(rows1.length, 2);
  assert.equal(rows1[0].providerAccount, "trae-user-1");
  assert.equal(rows1[1].providerAccount, "qoder-user-1");
  // 次日：两条历史组合都保留为 0 行
  const day2 = Date.parse("2026-12-30T01:00:00Z");
  assert.equal(ensureLedgerDay(day2), true);
  const rows2 = readRows();
  assert.deepEqual(rows2.map((r) => r.provider + "|" + r.providerAccount + "|" + r.model).sort(), [
    "qoder|qoder-user-1|qwen3-coder",
    "trae-cn|trae-user-1|doubao-code",
  ]);
  assert.ok(rows2.every((r) => r.reset === true && r.in === 0 && r.out === 0));
  assert.ok(day1 < day2);
});

test("ledgerZeroRows：不修改入参，auth 缺失也不抛错", () => {
  const triples = [{ provider: "p", providerAccount: "acc", model: "m" }];
  const before = JSON.stringify(triples);
  assert.deepEqual(ledgerZeroRows(null, triples), triples);
  assert.deepEqual(ledgerZeroRows({}, triples), triples);
  assert.equal(JSON.stringify(triples), before);
});
