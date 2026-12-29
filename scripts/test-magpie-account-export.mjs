/** 账号导出/从导出文件导入回归测试：只用合成凭据和临时目录，绝不读写真实 profile。 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  EXPORT_FORMAT, EXPORT_VERSION, exportAccounts, parseExportFile, planExportedImport, importExportedAccounts, importExportedFile,
} from "../lib/magpie/account-export.js";
import { mountMagpieRoutes } from "../lib/magpie/routes.js";

const oauth = (id, extra = {}) => ({ type: "oauth", access: "access-" + id, refresh: "refresh-" + id, expires: 9999999999999, accountId: id, ...extra });
const withTemp = (fn) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-cuckoo-export-test-")); return Promise.resolve().then(() => fn(dir)).finally(() => fs.rmSync(dir, { recursive: true, force: true })); };
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const PROVIDERS = [
  { id: "workbuddy-ai", name: "WorkBuddy AI", displayName: "WorkBuddy 国际版 (WorkBuddy AI)" },
  { id: "acme", name: "Acme AI" },
  { id: "qoder", name: "Qoder" },
];
const SAMPLE = {
  "workbuddy-ai": oauth("wb-main", { uid: "U-1", domain: "workbuddy.example", refreshExpiresAt: 8888888888888, tokenType: "Bearer", enterpriseId: "Team-A" }),
  "workbuddy-ai#4ga93v": oauth("wb-second", { uid: "U-2", domain: "workbuddy.example", refreshExpiresAt: 7777777777777, tokenType: "Bearer" }),
  "acme": { type: "api", key: "sk-acme-secret-key" },
  "qoder": oauth("qd-1", { phoneLabel: "138****0000", cardName: "个人版", email: "user@example.test", name: "Tester", machineId: "machine-1", deviceToken: "dev-token", deviceRefresh: "dev-refresh" }),
};

test("导出：只包含选中账号，未选中账号不出现；完整保留 oauth / api 全部字段与格式元信息", () => {
  const snapshot = structuredClone(SAMPLE);
  const out = exportAccounts({ accounts: SAMPLE, providers: PROVIDERS, keys: ["workbuddy-ai#4ga93v", "acme"], labels: { "workbuddy-ai#4ga93v": "账号 2" }, now: Date.UTC(2026, 11, 29, 8, 0, 0), appVersion: "0.0.19" });
  assert.equal(out.ok, true);
  assert.deepEqual(SAMPLE, snapshot, "不得修改入参");
  assert.equal(out.fileName, "cuckoo-magpie-accounts-2026-12-29.json");
  assert.equal(out.count, 2);
  const parsed = JSON.parse(out.text);
  assert.equal(parsed.format, EXPORT_FORMAT);
  assert.equal(parsed.version, EXPORT_VERSION);
  assert.equal(parsed.source, "dsh-cuckoo");
  assert.equal(parsed.exportedAt, "2026-12-29T08:00:00.000Z");
  assert.equal(parsed.appVersion, "0.0.19");
  assert.match(parsed.note, /凭据|令牌/);
  assert.equal(parsed.accounts.length, 2);
  const keys = parsed.accounts.map((a) => a.key);
  assert.deepEqual(keys, ["workbuddy-ai#4ga93v", "acme"]);
  assert.equal(out.text.includes("wb-main"), false, "未选中的主账号不应出现在导出文本中");
  assert.equal(out.text.includes("qd-1"), false, "未选中的 qoder 账号不应出现");
  assert.equal(out.text.includes("access-wb-main"), false);
  assert.equal(out.text.includes("refresh-wb-main"), false);
  const wb = parsed.accounts.find((a) => a.key === "workbuddy-ai#4ga93v");
  assert.equal(wb.provider, "workbuddy-ai");
  assert.equal(wb.providerName, "WorkBuddy 国际版 (WorkBuddy AI)");
  assert.equal(wb.label, "账号 2");
  assert.equal(wb.type, "oauth");
  assert.equal(wb.accountId, "wb-second");
  assert.deepEqual(wb.credential, SAMPLE["workbuddy-ai#4ga93v"], "OAuth 凭据字段全部保留");
  const api = parsed.accounts.find((a) => a.key === "acme");
  assert.equal(api.type, "api");
  assert.equal(api.providerName, "Acme AI");
  assert.equal(api.label, "acme");
  assert.deepEqual(api.credential, { type: "api", key: "sk-acme-secret-key" });
  assert.deepEqual(out.providers.map((p) => p.id), ["workbuddy-ai", "acme"]);
});

test("导出：空选择、未知 key、格式不支持、重复 key 与非法入参都明确报错", () => {
  const bad = { "acme#bad": { type: "oauth", access: "", refresh: "" }, "acme#weird": { type: "magic" }, "acme#null": null };
  assert.match(exportAccounts({ accounts: SAMPLE, providers: PROVIDERS, keys: [] }).error, /至少选择一个/);
  assert.match(exportAccounts({ accounts: SAMPLE, providers: PROVIDERS, keys: ["  ", ""] }).error, /至少选择一个/);
  assert.match(exportAccounts({ accounts: SAMPLE, providers: PROVIDERS }).error, /至少选择一个/);
  assert.match(exportAccounts({ accounts: null, providers: PROVIDERS, keys: ["acme"] }).error, /没有可导出/);
  const missing = exportAccounts({ accounts: SAMPLE, providers: PROVIDERS, keys: ["acme", "nope#1"] });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /不存在.*nope#1/);
  const unsupported = exportAccounts({ accounts: { ...SAMPLE, ...bad }, providers: PROVIDERS, keys: ["acme#bad", "acme#weird"] });
  assert.equal(unsupported.ok, false);
  assert.match(unsupported.error, /格式不支持导出/);
  assert.equal(unsupported.text, undefined, "报错时不返回任何凭据文本");
  const dedup = exportAccounts({ accounts: SAMPLE, providers: PROVIDERS, keys: ["acme", "acme", " acme "] });
  assert.equal(dedup.count, 1, "重复 key 去重");
  const noProviderMeta = exportAccounts({ accounts: SAMPLE, keys: ["workbuddy-ai"] });
  assert.equal(noProviderMeta.ok, true);
  assert.equal(JSON.parse(noProviderMeta.text).accounts[0].providerName, "WorkBuddy 国际版 (WorkBuddy AI)", "providers 缺省时按官方显示名回退");
});

test("解析：导出→解析往返字段一致；坏 JSON / 非本格式 / 版本/缺字段都给出明确错误", () => {
  const exported = exportAccounts({ accounts: SAMPLE, providers: PROVIDERS, keys: Object.keys(SAMPLE), labels: { qoder: "主号" }, now: 1798531200000 });
  const parsed = parseExportFile(exported.text);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.format, EXPORT_FORMAT);
  assert.equal(parsed.version, EXPORT_VERSION);
  assert.equal(parsed.exportedAt, exported.exportedAt);
  assert.equal(parsed.accounts.length, 4);
  assert.deepEqual(parsed.accounts.map((a) => a.key), Object.keys(SAMPLE));
  assert.deepEqual(parsed.accounts.find((a) => a.key === "qoder").credential, SAMPLE.qoder);
  assert.equal(parsed.accounts.find((a) => a.key === "qoder").label, "主号");
  assert.equal(parsed.accounts.find((a) => a.key === "workbuddy-ai").label, "wb-main", "无显式 label 时回退 accountId");
  // 带 BOM 的文本也可解析
  assert.equal(parseExportFile("\uFEFF" + exported.text).ok, true);
  // 坏 JSON
  assert.match(parseExportFile("{not json").error, /不是有效的 JSON/);
  assert.match(parseExportFile("").error, /为空/);
  assert.match(parseExportFile("   ").error, /为空/);
  assert.match(parseExportFile(123).error, /应为文本/);
  assert.match(parseExportFile("[]").error, /格式不正确/);
  // 非本格式（如直接拿 auth.json）
  assert.match(parseExportFile(JSON.stringify(SAMPLE)).error, /缺少 format 标识/);
  assert.match(parseExportFile(JSON.stringify({ format: "other", version: 1, accounts: [] })).error, /不是 dsh-cuckoo 导出/);
  const good = JSON.parse(exported.text);
  const mutate = (fn) => { const copy = structuredClone(good); fn(copy); return parseExportFile(JSON.stringify(copy)); };
  assert.match(mutate((x) => { delete x.version; }).error, /缺少版本号/);
  assert.match(mutate((x) => { x.version = "1"; }).error, /版本号无效/);
  assert.match(mutate((x) => { x.version = 0; }).error, /版本号无效/);
  assert.match(mutate((x) => { x.version = 99; }).error, /高于当前/);
  assert.match(mutate((x) => { x.exportedAt = "not-a-date"; }).error, /导出时间/);
  assert.match(mutate((x) => { delete x.accounts; }).error, /缺少账号列表/);
  assert.match(mutate((x) => { x.accounts = []; }).error, /没有可导入的账号/);
  assert.match(mutate((x) => { x.accounts[0] = "x"; }).error, /第 1 个账号格式不正确/);
  assert.match(mutate((x) => { x.accounts[0].provider = ""; }).error, /缺少 provider/);
  assert.match(mutate((x) => { x.accounts[0].key = ""; }).error, /缺少账号键/);
  assert.match(mutate((x) => { x.accounts[0].key = "other#1"; }).error, /不一致/);
  assert.match(mutate((x) => { x.accounts[1].key = x.accounts[0].key; }).error, /重复的账号键/);
  assert.match(mutate((x) => { delete x.accounts[0].credential; }).error, /缺少凭据字段/);
  assert.match(mutate((x) => { x.accounts[0].credential.type = "magic"; }).error, /类型不受支持/);
  assert.match(mutate((x) => { x.accounts[0].type = "api"; }).error, /type 与凭据类型不一致/);
  assert.match(mutate((x) => { x.accounts[0].credential = { type: "oauth", access: "", refresh: "" }; }).error, /缺少必要字段/);
  assert.match(mutate((x) => { x.accounts[2].credential = { type: "api", key: "" }; }).error, /缺少必要字段/);
  // 错误信息不回显凭据
  const bad = mutate((x) => { x.accounts[0].credential = { type: "oauth", access: "", refresh: "" }; });
  assert.equal(bad.error.includes("access-wb-main"), false);
  assert.equal(bad.error.includes("refresh-wb-main"), false);
  // 超大内容拒绝
  assert.match(parseExportFile("a".repeat(2 * 1024 * 1024 + 1)).error, /过大/);
});

test("导入合并：只追加缺失账号、不覆盖已有令牌、幂等、支持多 provider / oauth / api / 键冲突另开槽", () => {
  const existing = {
    "workbuddy-ai#local": oauth("wb-main", { uid: "U-1", enterpriseId: "Team-A", refresh: "local-refresh-keep" }),
    "acme": { type: "api", key: "sk-acme-secret-key" },
    "other": { type: "api", key: "keep-other" },
  };
  const exported = exportAccounts({ accounts: SAMPLE, providers: PROVIDERS, keys: Object.keys(SAMPLE) }).text;
  const snapshotExisting = structuredClone(existing);
  const result = importExportedAccounts({ source: exported, target: existing });
  assert.equal(result.ok, true);
  assert.deepEqual(existing, snapshotExisting, "不得修改入参");
  // workbuddy-ai（wb-main 同 accountId/uid/租户）与 acme（同 key）已存在，保留本地；workbuddy-ai#4ga93v 与 qoder 新增。
  assert.equal(result.existing, 2);
  assert.equal(result.imported, 2);
  assert.equal(result.ignored, 0);
  assert.equal(result.skipped, 0);
  assert.deepEqual(result.byProvider, { "workbuddy-ai": 1, qoder: 1 });
  assert.equal(result.auth["workbuddy-ai#local"].refresh, "local-refresh-keep", "已有账号令牌不被导出文件覆盖");
  assert.equal("workbuddy-ai" in result.auth, false, "同身份已存在时不新增主键");
  assert.deepEqual(result.auth["workbuddy-ai#4ga93v"], SAMPLE["workbuddy-ai#4ga93v"]);
  assert.deepEqual(result.auth.qoder, SAMPLE.qoder);
  assert.equal(result.auth.acme.key, "sk-acme-secret-key");
  assert.equal(result.auth.other.key, "keep-other");
  assert.equal(result.accounts.find((a) => a.key === "workbuddy-ai#4ga93v").status, "new");
  assert.equal(result.accounts.find((a) => a.key === "acme").status, "existing");
  assert.equal(JSON.stringify(result.accounts).includes("access-wb-second"), false, "预览元数据不含凭据");
  // 幂等：再导入一次无新增，结果 auth 不变。
  const again = importExportedAccounts({ source: exported, target: result.auth });
  assert.equal(again.imported, 0);
  assert.equal(again.existing, 4);
  assert.deepEqual(again.auth, result.auth);
});

test("导入合并：键冲突但账号不同另开 #slot；按 keys 只导入选中项；无 provider 过滤；空/未知选择报错", () => {
  const existing = { "acme": { type: "api", key: "different-key" } };
  const exported = exportAccounts({ accounts: SAMPLE, providers: PROVIDERS, keys: ["acme", "workbuddy-ai", "qoder"] }).text;
  const all = importExportedAccounts({ source: exported, target: existing, makeSlot: () => "slot9" });
  assert.equal(all.ok, true);
  assert.equal(all.auth.acme.key, "different-key", "主键被其它账号占用时不覆盖");
  assert.equal(all.auth["acme#slot9"].key, "sk-acme-secret-key", "键冲突时另开 provider#slot 保存新账号");
  assert.equal(all.imported, 3);
  const partial = importExportedAccounts({ source: exported, target: existing, keys: ["qoder"] });
  assert.equal(partial.ok, true);
  assert.equal(partial.imported, 1);
  assert.deepEqual(Object.keys(partial.auth).sort(), ["acme", "qoder"].sort());
  assert.equal(partial.total, 3, "total 仍是文件内账号总数");
  assert.equal(partial.selected, 1);
  const noKeys = importExportedAccounts({ source: exported, target: existing, keys: [] });
  assert.equal(noKeys.ok, false);
  assert.match(noKeys.error, /至少选择一个/);
  const unknownKey = importExportedAccounts({ source: exported, target: existing, keys: ["qoder", "ghost#1"] });
  assert.equal(unknownKey.ok, false);
  assert.match(unknownKey.error, /不存在所选账号.*ghost#1/);
  const badSource = importExportedAccounts({ source: "not-json", target: existing });
  assert.equal(badSource.ok, false);
  assert.match(badSource.error, /不是有效的 JSON/);
  const badTarget = importExportedAccounts({ source: exported, target: [] });
  assert.equal(badTarget.ok, false);
  assert.match(badTarget.error, /现有 Magpie 账号格式不正确/);
});

test("导入规划：new/existing/ignored 状态、missingProviders 提示、未加载 provider 也可导入", () => {
  const exported = exportAccounts({ accounts: SAMPLE, providers: PROVIDERS, keys: ["workbuddy-ai", "acme", "qoder"] }).text;
  const existing = { "workbuddy-ai#local": oauth("wb-main", { uid: "U-1", enterpriseId: "Team-A" }) };
  const plan = planExportedImport({ source: exported, target: existing, loadedProviders: ["workbuddy-ai", "acme", "workbuddy-ai"] });
  assert.equal(plan.ok, true);
  assert.equal(plan.total, 3);
  assert.equal(plan.imported, 2);
  assert.equal(plan.existing, 1);
  assert.equal(plan.ignored, 0);
  assert.deepEqual(plan.byProvider, { acme: 1, qoder: 1 });
  assert.deepEqual(plan.missingProviders, ["qoder"]);
  assert.equal(plan.accounts.find((a) => a.key === "workbuddy-ai").status, "existing");
  assert.equal(plan.accounts.find((a) => a.key === "acme").status, "new");
  assert.equal(plan.accounts.find((a) => a.key === "qoder").status, "new");
  assert.equal(JSON.stringify(plan).includes("sk-acme-secret-key"), false, "规划结果不含凭据");
  // 显式 providers 过滤（供旧导入路径复用）时未列出的 provider 计 ignored。
  const filtered = planExportedImport({ source: exported, target: existing, providers: ["workbuddy-ai"] });
  assert.equal(filtered.imported, 0);
  assert.equal(filtered.existing, 1);
  assert.equal(filtered.ignored, 2);
  // 未加载 provider 在默认文件导入中不丢账号。
  const merged = importExportedAccounts({ source: exported, target: {}, loadedProviders: [] });
  assert.equal(merged.imported, 3);
  assert.deepEqual(merged.missingProviders, ["workbuddy-ai", "acme", "qoder"]);
});

test("落盘：dryRun 不写盘；确认后只追加缺失账号并备份原目标；幂等不重复备份；坏文件/坏目标不破坏现有账号", () => withTemp((dir) => {
  const target = path.join(dir, "nested", "auth.json");
  const originalTarget = JSON.stringify({ "acme": { type: "api", key: "sk-acme-secret-key" }, "other": { type: "api", key: "keep-other" } }, null, 2) + "\n";
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, originalTarget);
  const exported = exportAccounts({ accounts: SAMPLE, providers: PROVIDERS, keys: Object.keys(SAMPLE) }).text;
  const preview = importExportedFile({ text: exported, targetPath: target, dryRun: true });
  assert.equal(preview.ok, true);
  assert.equal(preview.preview, true);
  assert.equal(preview.imported, 3, "workbuddy-ai 主账号 + #4ga93v + qoder 新增；acme 已存在");
  assert.equal(preview.existing, 1);
  assert.equal(fs.readFileSync(target, "utf8"), originalTarget, "预览不写目标");
  assert.equal(fs.readdirSync(path.dirname(target)).length, 1, "预览不产生备份/临时文件");
  assert.equal(JSON.stringify(preview).includes("access-wb-main"), false);
  const first = importExportedFile({ text: exported, targetPath: target });
  assert.equal(first.ok, true);
  assert.equal(first.imported, 3);
  assert.equal(first.existing, 1);
  assert.equal(first.backupCreated, true);
  const after = readJson(target);
  assert.equal(after.acme.key, "sk-acme-secret-key");
  assert.equal(after.other.key, "keep-other");
  assert.deepEqual(after["workbuddy-ai"], SAMPLE["workbuddy-ai"]);
  assert.deepEqual(after["workbuddy-ai#4ga93v"], SAMPLE["workbuddy-ai#4ga93v"]);
  assert.deepEqual(after.qoder, SAMPLE.qoder);
  const backups = fs.readdirSync(path.dirname(target)).filter((n) => n.startsWith("auth.json.bak-magpie-export-import-"));
  assert.equal(backups.length, 1);
  assert.equal(fs.readFileSync(path.join(path.dirname(target), backups[0]), "utf8"), originalTarget);
  assert.equal(fs.readdirSync(path.dirname(target)).some((n) => n.includes(".tmp-export-import-")), false);
  // 幂等：无新增不写盘、不再备份。
  const rawAfter = fs.readFileSync(target, "utf8");
  const again = importExportedFile({ text: exported, targetPath: target });
  assert.equal(again.ok, true);
  assert.equal(again.imported, 0);
  assert.equal(again.existing, 4);
  assert.equal(again.backupCreated, false);
  assert.equal(fs.readFileSync(target, "utf8"), rawAfter);
  assert.equal(fs.readdirSync(path.dirname(target)).filter((n) => n.startsWith("auth.json.bak-magpie-export-import-")).length, 1);
  // 只导入选中的账号。
  const partialTarget = path.join(dir, "partial.json");
  const partial = importExportedFile({ text: exported, targetPath: partialTarget, keys: ["qoder"] });
  assert.equal(partial.ok, true);
  assert.equal(partial.imported, 1);
  assert.equal(partial.backupCreated, false, "目标不存在时无需备份");
  assert.deepEqual(readJson(partialTarget), { qoder: SAMPLE.qoder });
  // 坏文件、缺字段文件、坏目标都不覆盖现有账号。
  const rawBefore = fs.readFileSync(target, "utf8");
  for (const badText of ["not-json", "{}", JSON.stringify({ format: "x" }), JSON.stringify({ format: EXPORT_FORMAT, version: 1, exportedAt: "2026-12-29T00:00:00.000Z", accounts: [{ provider: "acme", key: "acme", credential: { type: "api" } }] })]) {
    const bad = importExportedFile({ text: badText, targetPath: target });
    assert.equal(bad.ok, false);
    assert.equal(fs.readFileSync(target, "utf8"), rawBefore);
  }
  assert.equal(fs.readdirSync(path.dirname(target)).filter((n) => n.startsWith("auth.json.bak-magpie-export-import-")).length, 1, "失败不产生新备份");
  assert.match(importExportedFile({ text: exported, targetPath: "" }).error, /存储位置/);
  const brokenTarget = path.join(dir, "broken-auth.json");
  fs.writeFileSync(brokenTarget, "{broken");
  const broken = importExportedFile({ text: exported, targetPath: brokenTarget });
  assert.equal(broken.ok, false);
  assert.match(broken.error, /已停止导入以免覆盖/);
  assert.equal(fs.readFileSync(brokenTarget, "utf8"), "{broken");
  // 写入失败（父路径被文件占住）时返回错误且原目标不变。
  const blocked = path.join(dir, "not-a-dir");
  fs.writeFileSync(blocked, "x");
  const failed = importExportedFile({ text: exported, targetPath: path.join(blocked, "auth.json") });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /写入 dsh-cuckoo 的 Magpie 账号失败/);
  assert.equal(fs.readFileSync(target, "utf8"), rawBefore);
  assert.equal(fs.readFileSync(blocked, "utf8"), "x");
}));

test("往返：导出→解析→导入到空目标后凭据与原始账号完全一致", () => {
  const exported = exportAccounts({ accounts: SAMPLE, providers: PROVIDERS, keys: Object.keys(SAMPLE) }).text;
  const parsed = parseExportFile(exported);
  assert.equal(parsed.ok, true);
  const result = importExportedAccounts({ source: exported, target: {} });
  assert.equal(result.ok, true);
  assert.equal(result.imported, 4);
  for (const [key, record] of Object.entries(SAMPLE)) assert.deepEqual(result.auth[key], record, key + " 往返后一致");
  // 用解析结果再次生成导出，内容（除导出时间）应保持一致。
  const reExport = exportAccounts({ accounts: result.auth, providers: PROVIDERS, keys: parsed.accounts.map((a) => a.key), labels: Object.fromEntries(parsed.accounts.map((a) => [a.key, a.label])), now: Date.parse(parsed.exportedAt) });
  assert.deepEqual(JSON.parse(reExport.text), JSON.parse(exported));
});

// 通过真实 loader 子进程，使用临时 HOME / XDG_CONFIG_HOME 的合成数据；绝不碰真实 profile。
const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOADER = path.join(HERE, "..", "lib", "magpie", "loader-host.js");
function spawnLoader(env) {
  const child = spawn(process.execPath, [LOADER], { cwd: HERE, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  let buf = ""; const pending = new Map(); let nextId = 1; let spawnError = null;
  const ready = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { buf += chunk; let pos; while ((pos = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, pos); buf = buf.slice(pos + 1); if (!line.trim()) continue; const msg = JSON.parse(line); if (msg.event === "ready") resolve(); else if (msg.id && pending.has(msg.id)) { const p = pending.get(msg.id); pending.delete(msg.id); if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result); } } });
  });
  child.on("exit", (code) => { spawnError = new Error("loader exited " + code); for (const p of pending.values()) p.reject(spawnError); pending.clear(); });
  const request = (method, params) => new Promise((resolve, reject) => { const id = nextId++; pending.set(id, { resolve, reject }); child.stdin.write(JSON.stringify({ id, method, params }) + "\n"); });
  const stop = () => new Promise((resolve) => { if (child.exitCode !== null) return resolve(); child.once("exit", resolve); child.stdin.end(); setTimeout(() => { try { child.kill(); } catch (_) {} resolve(); }, 2500).unref(); });
  return { ready, request, stop };
}

function fixtureEnvironment(dir) {
  const home = path.join(dir, "home");
  const target = path.join(dir, "cuckoo", "auth.json");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(path.dirname(target), { recursive: true });
  return { env: { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: "", HOMEDRIVE: path.parse(home).root.replace(/\\$/, ""), HOMEPATH: home.slice(path.parse(home).root.length - 1) }, target };
}

test("加载器：importAccountsFile 预览不写盘；确认由加载器写入；auth.set 刷新回写不丢导入账号；幂等", () => withTemp(async (dir) => {
  const { env, target } = fixtureEnvironment(dir);
  const initial = { "acme": { type: "api", key: "sk-acme-secret-key" }, "workbuddy-ai#local": oauth("wb-main", { uid: "U-1", enterpriseId: "Team-A", refresh: "local-refresh-keep" }) };
  fs.writeFileSync(target, JSON.stringify(initial));
  const plugin = path.join(dir, "fixture-plugin.mjs");
  fs.writeFileSync(plugin, [
    "export default async function fixture(input) {",
    "  const client = input.client;",
    "  return { auth: { provider: \"workbuddy-ai\", methods: [{ type: \"oauth\", label: \"test\" }], loader: async (getAuth) => ({ apiKey: (await getAuth()).access, baseURL: \"http://127.0.0.1:1\" }) },",
    "    \"chat.params\": async () => { await client.auth.set({ path: { id: \"workbuddy-ai#4ga93v\" }, body: { type: \"oauth\", access: \"access-refreshed\", refresh: \"refresh-refreshed\", expires: 9999999999999, accountId: \"wb-second\", uid: \"U-2\" } }); } };",
    "}",
  ].join("\n"));
  const exported = exportAccounts({ accounts: SAMPLE, providers: PROVIDERS, keys: Object.keys(SAMPLE) }).text;
  const loader = spawnLoader(env);
  try {
    await loader.ready;
    const loaded = await loader.request("load", { authPath: target, directory: dir, plugins: [{ spec: "fixture-plugin", target: plugin, options: {} }] });
    assert.ok(loaded.results.every((r) => r.ok), "合成测试插件应加载成功");
    const before = fs.readFileSync(target, "utf8");
    const preview = await loader.request("importAccountsFile", { text: exported, loadedProviders: ["workbuddy-ai", "acme"], dryRun: true });
    assert.equal(preview.ok, true);
    assert.equal(preview.preview, true);
    assert.equal(preview.imported, 2, "workbuddy-ai#4ga93v 与 qoder 新增；acme 与主账号已存在");
    assert.equal(preview.existing, 2);
    assert.deepEqual(preview.missingProviders, ["qoder"], "qoder 未加载，提示需安装启用插件");
    assert.equal(fs.readFileSync(target, "utf8"), before, "预览不写盘");
    assert.equal(JSON.stringify(preview).includes("access-wb-second"), false);
    const first = await loader.request("importAccountsFile", { text: exported, loadedProviders: ["workbuddy-ai", "acme"] });
    assert.equal(first.ok, true);
    assert.equal(first.imported, 2);
    assert.equal(first.existing, 2);
    assert.equal(first.backupCreated, true);
    assert.equal(JSON.stringify(first).includes("sk-acme-secret-key"), false, "加载器返回结果不含凭据");
    const afterFirst = readJson(target);
    assert.equal(afterFirst["workbuddy-ai#local"].refresh, "local-refresh-keep", "已有账号保留本地令牌");
    assert.deepEqual(afterFirst["workbuddy-ai#4ga93v"], SAMPLE["workbuddy-ai#4ga93v"]);
    assert.deepEqual(afterFirst.qoder, SAMPLE.qoder);
    assert.equal(afterFirst.acme.key, "sk-acme-secret-key");
    // 插件真实调用 auth.set：必须保留刚导入的账号，不可拿旧快照整文件覆盖。
    await loader.request("fetch", { provider: "workbuddy-ai", model: "test", body: Buffer.from(JSON.stringify({ messages: [] })).toString("base64") }).catch(() => {});
    const refreshed = readJson(target);
    assert.equal(refreshed["workbuddy-ai#4ga93v"].access, "access-refreshed", "刷新回写已生效");
    assert.equal(refreshed["workbuddy-ai#4ga93v"].refresh, "refresh-refreshed");
    assert.equal(refreshed.qoder.refresh, "refresh-qd-1", "刷新保留其它账号");
    assert.equal(refreshed["workbuddy-ai#local"].refresh, "local-refresh-keep");
    assert.equal(refreshed.acme.key, "sk-acme-secret-key");
    const again = await loader.request("importAccountsFile", { text: exported });
    assert.equal(again.ok, true);
    assert.equal(again.imported, 0);
    assert.equal(again.existing, 4);
    assert.equal(again.backupCreated, false);
    assert.deepEqual(readJson(target), refreshed);
    // 非法文件返回明确错误且不写盘。
    const bad = await loader.request("importAccountsFile", { text: "{\"format\":\"other\"}" });
    assert.equal(bad.ok, false);
    assert.match(bad.error, /缺少 format 标识|不是 dsh-cuckoo 导出/);
    assert.deepEqual(readJson(target), refreshed);
  } finally { await loader.stop(); }
}));

function routeHarness(service) {
  const routes = new Map();
  mountMagpieRoutes(
    (route, fn) => routes.set(route, fn),
    async (req) => { let raw = ""; for await (const c of req) raw += c; return raw ? JSON.parse(raw) : {}; },
    (res, status, body) => { res.result = { status, body }; },
    () => service,
  );
  return async (method, route, body) => {
    const req = Readable.from(body !== undefined ? [Buffer.from(JSON.stringify(body))] : []);
    req.method = method; req.url = route;
    const res = {};
    await routes.get(route)(req, res);
    return res.result;
  };
}

test("服务：exportableAccounts 只含元数据；exportMagpieAccounts 只导出选中项；importMagpieAccountsFile 预览/提交/刷新/并发保护", () => withTemp(async (dir) => {
  const { MagpieService } = await import("../lib/magpie/service.js");
  process.env.DSH_CUCKOO_DATA = path.join(dir, "cuckoo-data");
  fs.mkdirSync(path.join(process.env.DSH_CUCKOO_DATA, "magpie", "plugins"), { recursive: true });
  fs.writeFileSync(path.join(process.env.DSH_CUCKOO_DATA, "magpie", "plugins", "package.json"), JSON.stringify({ dependencies: { "fixture-plugin": "1.0.0" } }));
  fs.writeFileSync(path.join(process.env.DSH_CUCKOO_DATA, "magpie", "auth.json"), JSON.stringify(SAMPLE));
  const service = new MagpieService(null);
  try {
    service.ready = true;
    service.providers = [{ id: "workbuddy-ai", spec: "fixture-plugin", name: "WorkBuddy AI" }, { id: "acme", spec: "fixture-plugin", name: "Acme AI" }, { id: "qoder", spec: "fixture-plugin", name: "Qoder" }];
    const list = service.exportableAccounts();
    assert.equal(list.ok, true);
    assert.equal(list.total, 4);
    assert.deepEqual(list.providers.map((p) => p.id), ["workbuddy-ai", "acme", "qoder"]);
    assert.deepEqual(list.providers[0].accounts.map((a) => a.key), ["workbuddy-ai", "workbuddy-ai#4ga93v"]);
    assert.equal(list.providers[0].displayName, "WorkBuddy 国际版 (WorkBuddy AI)");
    assert.equal(JSON.stringify(list).includes("access-wb-main"), false, "清单不含凭据");
    assert.equal(JSON.stringify(list).includes("sk-acme-secret-key"), false);
    const exported = service.exportMagpieAccounts(["workbuddy-ai#4ga93v", "qoder"]);
    assert.equal(exported.ok, true);
    assert.equal(exported.count, 2);
    assert.equal(exported.fileName.startsWith("cuckoo-magpie-accounts-"), true);
    assert.equal(exported.content.includes("wb-main"), false, "未选中的账号不导出");
    assert.equal(exported.content.includes("sk-acme-secret-key"), false);
    assert.equal(exported.content.includes("refresh-wb-second"), true);
    assert.match(service.exportMagpieAccounts([]).error, /至少选择一个/);
    assert.match(service.exportMagpieAccounts(["ghost"]).error, /不存在/);
    const seen = [];
    const requests = [];
    let release;
    service.host = { child: {}, async request(method, params) {
      seen.push([method, params]);
      if (method === "importAccountsFile") {
        requests.push(params);
        if (params.dryRun === true) return { ok: true, preview: true, imported: 1, existing: 1, ignored: 0, skipped: 0, byProvider: { qoder: 1 }, total: 2, selected: 2, accounts: [{ key: "qoder", provider: "qoder", status: "new" }], missingProviders: [] };
        return { ok: true, imported: 1, existing: 1, ignored: 0, skipped: 0, byProvider: { qoder: 1 }, total: 2, selected: 2, accounts: [{ key: "qoder", provider: "qoder", status: "new" }], missingProviders: [], backupCreated: true };
      }
      throw new Error("unexpected " + method);
    } };
    let refreshes = 0; service.refresh = () => { refreshes += 1; return new Promise((resolve) => { release = resolve; }); };
    const fileText = JSON.stringify({ format: EXPORT_FORMAT, version: 1, exportedAt: "2026-12-29T00:00:00.000Z", accounts: [{ provider: "qoder", key: "qoder", credential: SAMPLE.qoder }] });
    const preview = await service.importMagpieAccountsFile({ text: fileText, preview: true });
    assert.equal(preview.ok, true);
    assert.equal(preview.preview, true);
    assert.equal(refreshes, 0);
    assert.equal(requests[0].dryRun, true);
    assert.equal("text" in preview, false, "服务响应不回传文件内容");
    const pending = service.importMagpieAccountsFile({ text: fileText });
    assert.match((await service.importMagpieAccountsFile({ text: fileText })).error, /正在进行/);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(refreshes, 1, "导入新增账号后刷新");
    release();
    const done = await pending;
    assert.equal(done.ok, true);
    assert.equal(done.imported, 1);
    assert.equal(service.importing, false);
    assert.equal(requests[1].dryRun, false);
    assert.deepEqual(requests[1].loadedProviders, ["workbuddy-ai", "acme", "qoder"]);
    assert.equal(requests[1].keys, undefined, "未指定 keys 时导入文件内全部账号");
    // 参数与错误处理
    assert.match((await service.importMagpieAccountsFile({ text: "" })).error, /请先选择或粘贴/);
    assert.match((await service.importMagpieAccountsFile({ text: fileText, keys: [] })).error, /至少选择一个/);
    service.host.request = async () => ({ ok: false, error: "坏文件" });
    assert.equal((await service.importMagpieAccountsFile({ text: fileText })).ok, false);
    service.host.request = async () => { throw new Error("internal secret-material-should-not-leak"); };
    const failed = await service.importMagpieAccountsFile({ text: fileText });
    assert.equal(failed.ok, false);
    assert.match(failed.error, /^从文件导入账号失败/);
  } finally { service.dispose(); delete process.env.DSH_CUCKOO_DATA; }
}));

test("路由：仅接受 POST；export 只传 keys；import-file 只传 text/keys/preview；无服务 503；异常不泄露凭据", async () => {
  const seen = [];
  const service = {
    exportableAccounts() { return { ok: true, providers: [{ id: "acme", accounts: [{ key: "acme", label: "acme", type: "api" }] }], total: 1 }; },
    async exportMagpieAccounts(keys) { seen.push(["export", keys]); return { ok: true, fileName: "cuckoo-magpie-accounts-2026-12-29.json", content: "{}", count: keys.length }; },
    async importMagpieAccountsFile(options) { seen.push(["import", options]); return { ok: true, preview: options.preview === true, imported: 1, existing: 0, ignored: 0, skipped: 0, byProvider: { acme: 1 } }; },
  };
  const call = routeHarness(service);
  const list = await call("GET", "/cuckoo/magpie/accounts/exportable");
  assert.equal(list.status, 200);
  assert.equal(list.body.ok, true);
  assert.equal(list.body.total, 1);
  assert.equal((await call("GET", "/cuckoo/magpie/accounts/export")).status, 405);
  assert.equal((await call("GET", "/cuckoo/magpie/accounts/import-file")).status, 405);
  const exported = await call("POST", "/cuckoo/magpie/accounts/export", { keys: ["acme"], path: "C:/fake/attacker.json", target: "x" });
  assert.equal(exported.body.ok, true);
  assert.deepEqual(seen[0], ["export", ["acme"]], "路由只透传 keys，忽略路径字段");
  await call("POST", "/cuckoo/magpie/accounts/export", {});
  assert.deepEqual(seen[1], ["export", []], "缺 keys 时传空数组，由服务报错，不会导出全部");
  const preview = await call("POST", "/cuckoo/magpie/accounts/import-file", { text: "{}", preview: true, targetPath: "C:/fake/auth.json", path: "x" });
  assert.equal(preview.body.ok, true);
  assert.equal(preview.body.preview, true);
  assert.deepEqual(seen[2], ["import", { text: "{}", keys: undefined, preview: true }], "路由不把路径字段传给服务");
  await call("POST", "/cuckoo/magpie/accounts/import-file", { text: "{}", keys: ["acme"], preview: "true" });
  assert.deepEqual(seen[3], ["import", { text: "{}", keys: ["acme"], preview: false }], "preview 必须是布尔 true");
  await call("POST", "/cuckoo/magpie/accounts/import-file", { text: 123, keys: "acme" });
  assert.deepEqual(seen[4], ["import", { text: "", keys: undefined, preview: false }]);
  service.exportMagpieAccounts = async () => { throw new Error("stack with refresh-wb-secret-should-not-leak"); };
  const exportError = await call("POST", "/cuckoo/magpie/accounts/export", { keys: ["acme"] });
  assert.equal(exportError.status, 200);
  assert.equal(exportError.body.ok, false);
  assert.match(exportError.body.error, /^导出账号失败/);
  assert.equal(JSON.stringify(exportError.body).includes("refresh-"), false);
  service.importMagpieAccountsFile = async () => { throw new Error("stack with access-wb-secret-should-not-leak"); };
  const importError = await call("POST", "/cuckoo/magpie/accounts/import-file", { text: "{}" });
  assert.equal(importError.status, 200);
  assert.equal(importError.body.ok, false);
  assert.match(importError.body.error, /^从文件导入账号失败/);
  assert.equal(JSON.stringify(importError.body).includes("access-"), false);
  const noService = routeHarness(null);
  const unavailable = await noService("POST", "/cuckoo/magpie/accounts/export", { keys: ["acme"] });
  assert.equal(unavailable.status, 503);
  assert.match(unavailable.body.error, /未启动/);
  assert.equal((await noService("POST", "/cuckoo/magpie/accounts/import-file", { text: "{}" })).status, 503);
});