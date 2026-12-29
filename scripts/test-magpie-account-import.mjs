/** 账号导入回归测试：只用合成凭据和临时目录，绝不读写真实 profile。 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { magpieAuthSourcePath, mergeMagpieAccounts, importMagpieAccounts } from "../lib/magpie/account-import.js";
import { mountMagpieRoutes } from "../lib/magpie/routes.js";

const oauth = (id, extra = {}) => ({ type: "oauth", access: "access-" + id, refresh: "refresh-" + id, expires: 9999999999999, accountId: id, ...extra });
const withTemp = (fn) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-cuckoo-import-test-")); return Promise.resolve().then(() => fn(dir)).finally(() => fs.rmSync(dir, { recursive: true, force: true })); };
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

test("Magpie 源路径：默认 ~/.config/magpie，绝对 XDG_CONFIG_HOME 优先，忽略相对路径", () => {
  assert.equal(magpieAuthSourcePath({}, "C:/fake-home"), path.join("C:/fake-home", ".config", "magpie", "plugin-auth.json"));
  assert.equal(magpieAuthSourcePath({ XDG_CONFIG_HOME: "D:/portable-config" }, "C:/fake-home"), path.join("D:/portable-config", "magpie", "plugin-auth.json"));
  assert.equal(magpieAuthSourcePath({ XDG_CONFIG_HOME: "relative" }, "C:/fake-home"), path.join("C:/fake-home", ".config", "magpie", "plugin-auth.json"));
});

test("合并：按已安装 provider 筛选、保留已有值、新增账号键冲突另开 #slot、重复导入幂等", () => {
  const existing = { "vendor": oauth("same-local"), "vendor#taken": oauth("taken-local"), "other": oauth("other-local") };
  const source = { "vendor": oauth("same-remote"), "vendor#taken": oauth("new-remote"), "vendor#free": oauth("free-remote"), "not-installed": oauth("ignored"), "other": oauth("other-remote") };
  const snapshot = structuredClone([existing, source]);
  // 随机槽位默认保证唯一；这里用计数器验证“每次冲突都重新要一个槽”。
  let n = 0;
  const first = mergeMagpieAccounts(existing, source, { providers: ["vendor", "other"], makeSlot: () => "slot0" + (++n) });
  assert.deepEqual([existing, source], snapshot, "不得修改入参");
  // 这里所有账号的 accountId 都不同：即使 refresh/access 在测试里用了相同前缀，也不能误认成同一账号。
  assert.deepEqual({ imported: first.imported, existing: first.existing, ignored: first.ignored, skipped: first.skipped }, { imported: 4, existing: 0, ignored: 1, skipped: 0 });
  assert.deepEqual(first.byProvider, { vendor: 3, other: 1 });
  assert.deepEqual(first.auth.vendor, existing.vendor);
  assert.deepEqual(first.auth["vendor#taken"], existing["vendor#taken"]);
  assert.deepEqual(first.auth.other, existing.other);
  assert.deepEqual(first.auth["vendor#slot01"], source["vendor"]);
  assert.deepEqual(first.auth["vendor#slot02"], source["vendor#taken"]);
  assert.deepEqual(first.auth["vendor#free"], source["vendor#free"]);
  assert.deepEqual(first.auth["other#slot03"], source.other);
  assert.equal("not-installed" in first.auth, false);
  const again = mergeMagpieAccounts(first.auth, source, { providers: ["vendor", "other"] });
  assert.equal(again.imported, 0);
  assert.equal(again.existing, 4);
  assert.deepEqual(again.auth, first.auth);
});

test("合并：同一 provider 用稳定身份去重，不按 email/accountId 的裸键匹配，租户不同不合并", () => {
  const existing = { "workbuddy-ai#other": oauth("old", { accountId: "Account-A", uid: "U-1", enterpriseId: "Team-A" }), "plain#same": oauth("plain", { accountId: "aid-1" }) };
  const source = { "workbuddy-ai": oauth("rotated", { accountId: "account-a", uid: "U-1", enterpriseId: "team-a" }), "workbuddy-ai#personal": oauth("p", { accountId: "account-b", uid: "U-1" }), "workbuddy-ai#team-b": oauth("t", { accountId: "account-c", uid: "U-1", enterpriseId: "Team-B" }), "plain": oauth("p2", { accountId: "aid-1" }) };
  let slot = 0;
  const r = mergeMagpieAccounts(existing, source, { providers: ["workbuddy-ai", "plain"], makeSlot: () => "x7k2a" + (++slot) });
  // 相同 accountId 且同租户的轮换凭据算已存在；其它同 uid 但 accountId 不同的个人/团队登录不能被 uid 误合并。
  assert.equal(r.existing, 2);
  assert.equal(r.imported, 2, "个人版与团队版即便 uid 相同，只要 accountId 或租户不同就是不同账号");
  assert.deepEqual(r.byProvider, { "workbuddy-ai": 2 });
  assert.deepEqual(r.auth["workbuddy-ai#other"], existing["workbuddy-ai#other"], "相同账号不覆盖本地令牌");
  assert.deepEqual(r.auth["plain#same"], existing["plain#same"], "裸键不等于 provider 的主键");
  // 主键空闲且不同账号时用原键逐条保留；已有主键冲突的其它登录才用新槽，不能覆盖。
  assert.equal(r.auth["workbuddy-ai#team-b"].refresh, "refresh-t");
  assert.equal(r.auth["workbuddy-ai#personal"].refresh, "refresh-p");
  assert.equal("workbuddy-ai#x7k2a1" in r.auth, false);
  assert.equal("workbuddy-ai#x7k2a2" in r.auth, false);
});

test("合并：API key 按 key 去重，缺字段或未知类型跳过，不导入不支持的 provider", () => {
  const existing = { "acme": { type: "api", key: "k1" }, "vendor": oauth("a") };
  const source = { "acme": { type: "api", key: "k1" }, "acme#fresh": { type: "api", key: "k2" }, "vendor": { type: "oauth", access: "", refresh: "" }, "vendor#null": null, "vendor#bad": { type: "oauth", access: 1 }, "vendor#unknown": { type: "magic" }, "uninstalled": { type: "api", key: "no" } };
  const r = mergeMagpieAccounts(existing, source, { providers: ["acme", "vendor"] });
  assert.deepEqual({ imported: r.imported, existing: r.existing, skipped: r.skipped, ignored: r.ignored }, { imported: 1, existing: 1, skipped: 4, ignored: 1 });
  assert.equal(r.auth["acme#fresh"].key, "k2");
  assert.equal(r.auth["vendor"].refresh, "refresh-a");
});

function snap(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).map((e) => ({ name: e.name, dir: e.isDirectory(), mtime: fs.statSync(path.join(dir, e.name)).mtimeMs }));
}

test("落盘：只向 dsh-cuckoo 新增并备份原目标；源文件字节/目录清单/修改时间保持不变，重复点击幂等", () => withTemp((dir) => {
  const src = path.join(dir, "source.json");
  const target = path.join(dir, "nested", "auth.json");
  const originalTarget = JSON.stringify({ "acme": { type: "api", key: "local" } }, null, 2) + "\n";
  const originalSource = JSON.stringify({ "acme": { type: "api", key: "local" }, "acme#second": { type: "api", key: "remote" } }, null, 2) + "\n";
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, originalTarget);
  fs.writeFileSync(src, originalSource);
  const sourceMtime = fs.statSync(src).mtimeMs;
  const beforeNames = snap(dir).map((x) => x.name).sort();
  const opts = { sourcePath: src, targetPath: target, providers: ["acme"] };
  const first = importMagpieAccounts(opts);
  assert.deepEqual(first, { ok: true, imported: 1, existing: 1, ignored: 0, skipped: 0, byProvider: { acme: 1 }, backupCreated: true });
  assert.deepEqual(readJson(target), { "acme": { type: "api", key: "local" }, "acme#second": { type: "api", key: "remote" } });
  assert.equal(fs.readFileSync(src, "utf8"), originalSource, "导入后 Magpie 源账号一个也不能少、字节不能变");
  assert.equal(fs.statSync(src).mtimeMs, sourceMtime, "不应触碰源文件");
  assert.equal(fs.existsSync(src + ".lock"), false, "不应创建源锁文件");
  assert.deepEqual(snap(dir).map((x) => x.name).sort().filter((n) => !n.startsWith("auth.json")), beforeNames.filter((n) => !n.startsWith("auth.json")), "源目录不应出现备份或临时文件");
  const backups = fs.readdirSync(path.dirname(target)).filter((name) => name.startsWith("auth.json.bak-magpie-import-"));
  assert.equal(backups.length, 1);
  assert.equal(fs.readFileSync(path.join(path.dirname(target), backups[0]), "utf8"), originalTarget);
  const again = importMagpieAccounts(opts);
  assert.deepEqual({ ok: again.ok, imported: again.imported, existing: again.existing, backupCreated: again.backupCreated }, { ok: true, imported: 0, existing: 2, backupCreated: false });
  assert.equal(fs.readdirSync(path.dirname(target)).filter((name) => name.startsWith("auth.json.bak-magpie-import-")).length, 1);
  assert.equal(fs.readdirSync(path.dirname(target)).some((name) => name.includes(".tmp-import-")), false);
  assert.equal(fs.readFileSync(src, "utf8"), originalSource);
}));

test("落盘：目标不存在时只创建 dsh-cuckoo；保留源 OAuth 字段且 Magpie 源不变；已有源账号不清空", () => withTemp((dir) => {
  const src = path.join(dir, "source.json");
  const target = path.join(dir, "auth.json");
  const raw = JSON.stringify({ "acme": oauth("a", { extraField: { nested: true }, enterpriseId: "team" }), "other#old": oauth("b") }, null, 2);
  fs.writeFileSync(src, raw);
  const out = importMagpieAccounts({ sourcePath: src, targetPath: target, providers: ["acme"] });
  assert.equal(out.ok, true);
  assert.equal(out.imported, 1);
  assert.equal(out.backupCreated, false);
  assert.equal(fs.readFileSync(target, "utf8"), JSON.stringify({ "acme": oauth("a", { extraField: { nested: true }, enterpriseId: "team" }) }, null, 2));
  assert.equal(fs.readFileSync(src, "utf8"), raw, "只导入 acme，不删除也未选中的源账号");
  assert.deepEqual(fs.readdirSync(dir).sort(), ["source.json", "auth.json"].sort());
}));

test("异常：缺失源、坏 JSON、非对象、坏本地文件都不覆盖目标也不改源", () => withTemp((dir) => {
  const src = path.join(dir, "source.json");
  const target = path.join(dir, "auth.json");
  assert.match(importMagpieAccounts({ sourcePath: src, targetPath: target, providers: ["acme"] }).error, /没有找到 Magpie/);
  assert.equal(fs.existsSync(target), false);
  for (const bad of ["not-json", "[]", "null", "123"]) {
    fs.writeFileSync(src, bad);
    assert.equal(importMagpieAccounts({ sourcePath: src, targetPath: target, providers: ["acme"] }).ok, false);
    assert.equal(fs.existsSync(target), false);
    assert.equal(fs.readFileSync(src, "utf8"), bad);
  }
  fs.writeFileSync(src, JSON.stringify({ "acme": oauth("remote") }));
  const rawSource = fs.readFileSync(src, "utf8");
  for (const badTarget of ["{broken", "[]", "null"]) {
    fs.writeFileSync(target, badTarget);
    const r = importMagpieAccounts({ sourcePath: src, targetPath: target, providers: ["acme"] });
    assert.equal(r.ok, false);
    assert.equal(fs.readFileSync(target, "utf8"), badTarget);
    assert.equal(fs.readdirSync(dir).some((name) => name.includes(".bak-magpie-import-")), false);
  }
  assert.equal(fs.readFileSync(src, "utf8"), rawSource);
}));

test("落盘：写目标失败或源被锁定/并发刷新都不改变 Magpie 源；只读源可导入", () => withTemp((dir) => {
  const src = path.join(dir, "source.json");
  const target = path.join(dir, "target.json");
  const rawSource = JSON.stringify({ "acme": oauth("remote") }, null, 2);
  const rawTarget = JSON.stringify({ "keep": { type: "api", key: "old" } });
  fs.writeFileSync(src, rawSource);
  fs.writeFileSync(target, rawTarget);
  // 模拟 Magpie 正在写自己的锁或刷新源：纯导入只读源，不应等待、创建、删除该锁。
  const foreignLock = src + ".lock";
  fs.writeFileSync(foreignLock, "held-by-magpie");
  fs.writeFileSync(src, rawSource + "  \n");
  const changedSource = fs.readFileSync(src, "utf8");
  const out = importMagpieAccounts({ sourcePath: src, targetPath: target, providers: ["acme"], lockTimeoutMs: 1 });
  assert.equal(out.ok, true);
  assert.equal(out.imported, 1);
  assert.equal(fs.readFileSync(src, "utf8"), changedSource, "即使源内容/时间在导入前变化，也不得改源");
  assert.equal(fs.readFileSync(foreignLock, "utf8"), "held-by-magpie", "不碰 Magpie 的锁文件");
  assert.equal(readJson(target).keep.key, "old");
  assert.equal(readJson(target).acme.refresh, "refresh-remote");
  assert.equal(fs.existsSync(target + ".lock"), false);
  fs.unlinkSync(foreignLock);
  // 将源设为只读：只读源也应可导入，且源内容和 mtime 都不变。
  fs.chmodSync(src, 0o444);
  try {
    const mtime = fs.statSync(src).mtimeMs;
    const next = importMagpieAccounts({ sourcePath: src, targetPath: target, providers: ["acme"] });
    assert.equal(next.ok, true);
    assert.equal(next.imported, 0);
    assert.equal(fs.readFileSync(src, "utf8"), changedSource);
    assert.equal(fs.statSync(src).mtimeMs, mtime);
  } finally { fs.chmodSync(src, 0o666); }
  // 目标父路径被普通文件占住，写入必然失败：源仍需保持原样。
  const blockedParent = path.join(dir, "not-a-directory");
  fs.writeFileSync(blockedParent, "x");
  const failed = importMagpieAccounts({ sourcePath: src, targetPath: path.join(blockedParent, "auth.json"), providers: ["acme"] });
  assert.equal(failed.ok, false);
  assert.equal(fs.readFileSync(src, "utf8"), changedSource);
  assert.equal(fs.readFileSync(src, "utf8"), changedSource);
}));

test("自导入保护：源和目标是同一文件路径、大小写别名或符号链接时拒绝，源和目标都不变", () => withTemp((dir) => {
  const src = path.join(dir, "auth.json");
  const raw = JSON.stringify({ "acme": oauth("remote") }, null, 2);
  fs.writeFileSync(src, raw);
  const before = snap(dir);
  for (const target of [src, src.toUpperCase(), src.toLowerCase()]) {
    const same = importMagpieAccounts({ sourcePath: src, targetPath: target, providers: ["acme"] });
    assert.equal(same.ok, false);
    assert.match(same.error, /同一个文件/);
    assert.equal(fs.readFileSync(src, "utf8"), raw);
    assert.deepEqual(snap(dir).map((x) => x.name).sort(), before.map((x) => x.name).sort());
  }
  const link = path.join(dir, "alias.json");
  fs.symlinkSync(src, link, "file");
  const beforeLink = snap(dir);
  const aliased = importMagpieAccounts({ sourcePath: src, targetPath: link, providers: ["acme"] });
  assert.equal(aliased.ok, false);
  assert.equal(fs.readFileSync(src, "utf8"), raw);
  assert.deepEqual(snap(dir).map((x) => x.name).sort(), beforeLink.map((x) => x.name).sort());
  // 兼容旧的 transfer 参数也不能删除源；没有任何“移交”入口。
  const legacy = importMagpieAccounts({ sourcePath: src, targetPath: path.join(dir, "other.json"), providers: ["acme"], transfer: true });
  assert.equal(legacy.ok, true);
  assert.equal(fs.readFileSync(src, "utf8"), raw, "即使调用方传入旧 transfer 参数，也只导入、不移动源");
  assert.equal(fs.existsSync(path.join(dir, "other.json")), true);
}));

test("落盘：目标已存在时只新增缺失账号，原有 dsh-cuckoo 账号与其令牌绝不被源覆盖", () => withTemp((dir) => {
  const src = path.join(dir, "source.json");
  const target = path.join(dir, "auth.json");
  const shared = { accountId: "account-1", uid: "uid-1" };
  fs.writeFileSync(src, JSON.stringify({ "workbuddy-ai#b": oauth("same", { ...shared, refresh: "source-refresh" }), "workbuddy-ai#new": oauth("new", { accountId: "account-2" }), "not-installed#x": oauth("x", { accountId: "account-3" }) }, null, 2));
  const rawTarget = JSON.stringify({ "workbuddy-ai#local": oauth("same", { ...shared, refresh: "local-refresh" }), "other": { type: "api", key: "local-other" } }, null, 2);
  fs.writeFileSync(target, rawTarget);
  const rawSrc = fs.readFileSync(src, "utf8");
  const out = importMagpieAccounts({ sourcePath: src, targetPath: target, providers: ["workbuddy-ai"] });
  assert.equal(out.ok, true);
  assert.equal(out.imported, 1, "已存在的同身份账号不新增；只导入缺失账号");
  assert.equal(out.existing, 1);
  assert.equal(out.ignored, 1);
  const after = readJson(target);
  assert.equal(after["workbuddy-ai#local"].refresh, "local-refresh", "dsh-cuckoo 原有令牌不被源凭据覆盖");
  assert.equal(after["workbuddy-ai#new"].refresh, "refresh-new");
  assert.equal(after.other.key, "local-other");
  assert.equal("not-installed#x" in after, false);
  assert.equal(fs.readFileSync(src, "utf8"), rawSrc, "未选中的源账号和已导入的源账号都原样保留");
  const next = importMagpieAccounts({ sourcePath: src, targetPath: target, providers: ["workbuddy-ai"] });
  assert.equal(next.imported, 0);
  assert.equal(next.backupCreated, false);
  assert.deepEqual(readJson(target), after);
}));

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
  const source = path.join(home, ".config", "magpie", "plugin-auth.json");
  const target = path.join(dir, "cuckoo", "auth.json");
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.mkdirSync(path.dirname(target), { recursive: true });
  return { env: { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: "", HOMEDRIVE: path.parse(home).root.replace(/\\$/, ""), HOMEPATH: home.slice(path.parse(home).root.length - 1) }, source, target };
}

function fixturePlugin(dir, sourceCode) {
  const plugin = path.join(dir, "fixture-plugin.mjs");
  fs.writeFileSync(plugin, sourceCode);
  return [{ spec: "fixture-plugin", target: plugin, options: {} }];
}

test("加载器：预览不写盘；导入只写 dsh-cuckoo，Magpie 源原样；auth.set 刷新回写不丢新增账号", () => withTemp(async (dir) => {
  const { env, source, target } = fixtureEnvironment(dir);
  const rawSource = JSON.stringify({ "acme": oauth("remote"), "acme#kept": oauth("already"), "uninstalled": oauth("ignored") }, null, 2);
  fs.writeFileSync(source, rawSource);
  const sourceMtime = fs.statSync(source).mtimeMs;
  fs.writeFileSync(target, JSON.stringify({ "other": { type: "api", key: "keep-me" }, "acme#existing": oauth("remote") }));
  const plugins = fixturePlugin(dir, [
    "export default async function fixture(input) {",
    "  const client = input.client;",
    "  return { auth: { provider: \"acme\", methods: [{ type: \"oauth\", label: \"test\" }], loader: async (getAuth) => ({ apiKey: (await getAuth()).access, baseURL: \"http://127.0.0.1:1\" }) },",
    "    \"chat.params\": async () => { await client.auth.set({ path: { id: \"acme#existing\" }, body: { type: \"oauth\", access: \"access-refreshed\", refresh: \"refresh-refreshed\", expires: 9999999999999, accountId: \"remote\" } }); } };",
    "}",
  ].join("\n"));
  const loader = spawnLoader(env);
  try {
    await loader.ready;
    const loaded = await loader.request("load", { authPath: target, directory: dir, plugins });
    assert.ok(loaded.results.every((r) => r.ok), "合成测试插件应加载成功");
    const before = { source: fs.readFileSync(source, "utf8"), target: fs.readFileSync(target, "utf8") };
    const preview = await loader.request("accountsPreview", { providers: ["acme"] });
    assert.deepEqual([preview.ok, preview.preview, preview.imported, preview.existing, preview.ignored], [true, true, 1, 1, 1]);
    assert.deepEqual([fs.readFileSync(source, "utf8"), fs.readFileSync(target, "utf8")], [before.source, before.target], "预览不写任何文件");
    const first = await loader.request("importAccounts", { providers: ["acme"] });
    assert.deepEqual([first.ok, first.imported, first.existing, first.ignored], [true, 1, 1, 1]);
    assert.equal("movedFromSource" in first, false);
    const afterFirst = readJson(target);
    // 源 acme 与本地 acme#existing 是同一个 accountId，保留本地已有令牌；源 acme#kept 才是新增账号。
    assert.equal(afterFirst["acme#existing"].refresh, "refresh-remote", "同一账号保留 dsh-cuckoo 原有令牌");
    assert.equal(afterFirst["acme#kept"].refresh, "refresh-already", "新增账号保留源凭据");
    assert.equal("acme" in afterFirst, false, "不会新增与已有账号重复的主键");
    assert.equal(afterFirst.other.key, "keep-me");
    assert.equal(fs.readFileSync(source, "utf8"), rawSource, "导入后 Magpie 账号原样：既有 acme 仍在，新导入的源键也没有被删");
    assert.equal(fs.statSync(source).mtimeMs, sourceMtime, "加载器导入不触碰 Magpie 源");
    assert.equal(fs.readdirSync(path.dirname(source)).some((n) => n.includes(".bak-")), false, "不为只读源生成备份文件");
    assert.ok(fs.readdirSync(path.dirname(target)).some((n) => n.startsWith("auth.json.bak-magpie-import-")));
    // 插件真实调用 auth.set：必须保留刚导入的账号，不可拿旧快照整文件覆盖。
    await loader.request("fetch", { provider: "acme", model: "test", body: Buffer.from(JSON.stringify({ messages: [] })).toString("base64") }).catch(() => {});
    const refreshed = readJson(target);
    assert.equal(refreshed["acme#existing"].access, "access-refreshed", "刷新回写已生效");
    assert.equal(refreshed["acme#existing"].refresh, "refresh-refreshed");
    assert.equal(refreshed["acme#kept"].refresh, "refresh-already", "刷新保留其它账号");
    assert.equal(refreshed.other.key, "keep-me");
    assert.equal(fs.readFileSync(source, "utf8"), rawSource, "dsh-cuckoo 刷新不写回 Magpie");
    const again = await loader.request("accountsPreview", { providers: ["acme"] });
    assert.equal(again.ok, true);
    assert.equal(again.imported, 0);
    // 源账号不再被移出：Magpie 仍有 acme 与 acme#kept，dsh-cuckoo 也都有，所以两个都算已存在。
    assert.equal(again.existing, 2);
    const noop = await loader.request("importAccounts", { providers: ["acme"] });
    assert.equal(noop.ok, true);
    assert.equal(noop.imported, 0);
    assert.equal(noop.backupCreated, false);
    assert.deepEqual(readJson(target), refreshed);
    assert.equal(fs.readFileSync(source, "utf8"), rawSource);
  } finally { await loader.stop(); }
}));

function fakeServiceHost(plugins, authPath) {
  return { child: {}, async request(method, params) {
    if (method === "load") { return { results: [{ spec: "fixture-plugin", ok: true }] }; }
    if (method === "providers") { return [{ id: "acme", spec: "fixture-plugin", name: "Acme" }, { id: "ignored-provider", spec: "not-installed", name: "Ignored" }]; }
    if (method === "models") { return { ok: true, models: {} }; }
    if (method === "accountsPreview") return { ok: true, preview: true, imported: 1, existing: 1, ignored: 0, skipped: 0, byProvider: { acme: 1 } };
    if (method === "importAccounts") return { ok: true, imported: 1, existing: 1, ignored: 0, skipped: 0, byProvider: { acme: 1 }, backupCreated: true };
    throw new Error("unexpected " + method);
  } };
}

test("服务：预览不刷新路由，提交后重建并返回真实计数；重复点击被合并为进行中错误", () => withTemp(async (dir) => {
  const { MagpieService } = await import("../lib/magpie/service.js");
  process.env.DSH_CUCKOO_DATA = path.join(dir, "cuckoo-data");
  fs.mkdirSync(path.join(process.env.DSH_CUCKOO_DATA, "magpie", "plugins"), { recursive: true });
  fs.writeFileSync(path.join(process.env.DSH_CUCKOO_DATA, "magpie", "plugins", "package.json"), JSON.stringify({ dependencies: { "fixture-plugin": "1.0.0" } }));
  const service = new MagpieService(null);
  try {
    const seen = [];
    service.host = { child: {}, async request(method, params) { seen.push([method, params]); return fakeServiceHost([], "").request(method, params); } };
    service.ready = true;
    service.providers = [{ id: "acme", spec: "fixture-plugin", name: "Acme" }];
    let refreshes = 0; let release; service.refresh = () => { refreshes += 1; return new Promise((resolve) => { release = resolve; }); };
    const preview = await service.importMagpieAccounts({ preview: true });
    assert.equal(preview.ok, true);
    assert.deepEqual(preview.providers, [{ id: "acme", name: "Acme", displayName: "Acme" }]);
    assert.equal(refreshes, 0);
    assert.equal(seen[0][0], "accountsPreview");
    assert.deepEqual(seen[0][1].providers, ["acme"]);
    assert.equal("sourcePath" in seen[0][1], false);
    const pending = service.importMagpieAccounts();
    assert.match((await service.importMagpieAccounts()).error, /正在进行/);
    assert.equal(seen[1][0], "importAccounts");
    assert.deepEqual(seen[1][1].providers, ["acme"]);
    assert.equal("transfer" in seen[1][1], false);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(refreshes, 1);
    release();
    const done = await pending;
    assert.deepEqual([done.ok, done.imported], [true, 1]);
    assert.equal("movedFromSource" in done, false);
    assert.equal(service.importing, false);
  } finally { service.dispose(); delete process.env.DSH_CUCKOO_DATA; }
}));

function routeCall(service) {
  const routes = new Map();
  mountMagpieRoutes(
    (route, fn) => routes.set(route, fn),
    async (req) => { let raw = ""; for await (const c of req) raw += c; return raw ? JSON.parse(raw) : {}; },
    (res, status, body) => { res.result = { status, body }; },
    () => service,
  );
  return async (method, body) => {
    const req = Readable.from(body !== undefined ? [Buffer.from(JSON.stringify(body))] : []);
    req.method = method; req.url = "/cuckoo/magpie/accounts/import";
    const res = {};
    await routes.get("/cuckoo/magpie/accounts/import")(req, res);
    return res.result;
  };
}

test("路由：仅接受 POST；默认提交、preview:true 只预览；异常不泄露凭据", async () => {
  const seen = [];
  const service = {
    async importMagpieAccounts(options) {
      seen.push(options);
      return { ok: true, preview: options.preview === true, imported: 1, existing: 0, ignored: 0, skipped: 0, byProvider: { acme: 1 } };
    },
  };
  const call = routeCall(service);
  const wrong = await call("GET");
  assert.equal(wrong.status, 405);
  assert.equal(wrong.body.ok, false);
  assert.equal(seen.length, 0);
  const preview = await call("POST", { preview: true });
  assert.equal(preview.body.ok, true);
  assert.equal(preview.body.preview, true);
  assert.deepEqual(seen[0], { preview: true });
  const commit = await call("POST", {});
  assert.equal(commit.body.ok, true);
  assert.deepEqual(seen[1], { preview: false });
  // 请求体里的 preview 为字符串、路径字段等都不能改变后端语义。
  await call("POST", { preview: "true", sourcePath: "C:/fake/attacker.json" });
  assert.deepEqual(seen[2], { preview: false });
  service.importMagpieAccounts = async () => { throw new Error("internal stack with secret-material-should-not-leak"); };
  const error = await call("POST", {});
  assert.equal(error.status, 200);
  assert.equal(error.body.ok, false);
  assert.match(error.body.error, /^导入账号失败/);
  assert.equal(JSON.stringify(error.body).includes("refresh-"), false);
});

test("路由：无服务返回 503", async () => {
  const call = routeCall(null);
  const result = await call("POST", {});
  assert.equal(result.status, 503);
  assert.match(result.body.error, /未启动/);
});
