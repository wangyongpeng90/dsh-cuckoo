// macOS 上安装 Magpie 插件报 "pnpm 启动失败：spawn pnpm ENOENT" 的回归测试。
// 见 docs/requirements/270102-d7jqux-magpie-macos-pnpm-runtime.md：
// - macOS 的 DSH.app 可执行文件在 Contents/MacOS，自带 node/pnpm 运行时在 Contents/Resources；
// - 旧逻辑只找 <exe 目录>/resources 与 Windows 风格的 DSH_INSTALL_DIR 相对路径，找不到就回退 PATH 上的 pnpm；
// - 修复：按平台推导 Resources 位置，并优先使用 DSH_PRIMARY_RUNTIME / process.resourcesPath / DSH_INSTALL_DIR 向上查找；
// - pnpm 11 的 bin 是 pnpm.mjs（兼容旧 pnpm.cjs）。
// 纯路径/规划逻辑，不启动子进程、不访问网络、不写 ~/.dsh。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cuckoo-install-runtime-"));
process.env.DSH_CUCKOO_DATA = path.join(tmpRoot, "data");
after(() => { try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) { /* ignore */ } });

const { candidateDependencyDirs, findBundledRuntime, resolvePnpmCommand } = await import("../lib/magpie/install.js");

const MAC_EXE = "/Applications/DSH.app/Contents/MacOS/DSH";
const MAC_RUNTIME = "/Applications/DSH.app/Contents/Resources/runtime/primary-runtime";
const MAC_DEPS = MAC_RUNTIME + "/dependencies";

test("macOS：从 Contents/MacOS 的可执行文件推导出 Contents/Resources 下的自带运行时", () => {
  const dirs = candidateDependencyDirs({}, MAC_EXE, "darwin", "/Users/alice");
  assert.equal(dirs[0], MAC_DEPS, "第一个候选就是 Contents/Resources/runtime/primary-runtime/dependencies");
  assert.equal(dirs[1], MAC_RUNTIME);
  // 旧逻辑会算出的错误位置（Contents/MacOS/resources）不应排在正确位置之前
  const wrong = dirs.indexOf("/Applications/DSH.app/Contents/MacOS/resources/runtime/primary-runtime/dependencies");
  assert.ok(wrong === -1 || wrong > dirs.indexOf(MAC_DEPS), "正确的 Resources 路径优先于 exe 同级 resources");
});

test("macOS：DSH_PRIMARY_RUNTIME 与 Electron resourcesPath 优先级最高", () => {
  const viaEnv = candidateDependencyDirs({ DSH_PRIMARY_RUNTIME: "/custom/primary-runtime" }, MAC_EXE, "darwin", "/Users/alice");
  assert.equal(viaEnv[0], "/custom/primary-runtime/dependencies");
  assert.equal(viaEnv[1], "/custom/primary-runtime");
  const viaResources = candidateDependencyDirs({}, MAC_EXE, "darwin", "/Users/alice", "/Applications/DSH.app/Contents/Resources");
  assert.equal(viaResources[0], MAC_DEPS);
  assert.equal(viaResources[1], MAC_RUNTIME);
});

test("macOS：DSH_INSTALL_DIR 指向 app.asar 内部时向上查找仍能命中 Contents/Resources/runtime", () => {
  const installDir = "/Applications/DSH.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh";
  const dirs = candidateDependencyDirs({ DSH_INSTALL_DIR: installDir }, MAC_EXE, "darwin", "/Users/alice");
  assert.ok(dirs.includes(MAC_DEPS), "向上遍历 12 层能找到 " + MAC_DEPS);
  const fromEnvOnly = candidateDependencyDirs({ DSH_INSTALL_DIR: installDir }, "", "darwin", "/Users/alice");
  assert.ok(fromEnvOnly.includes(MAC_DEPS), "即使没有 execPath，仅凭 DSH_INSTALL_DIR 也能找到");
});

test("Windows / Linux：保持原有 <exe 目录>/resources 布局与 DSH_INSTALL_DIR 推导", () => {
  const winDirs = candidateDependencyDirs({ DSH_INSTALL_DIR: "C:\\d\\dsh\\resources\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh" }, "C:\\d\\dsh\\DeepSeek Harness.exe", "win32", "C:\\Users\\alice");
  assert.equal(winDirs[0], "C:\\d\\dsh\\resources\\runtime\\primary-runtime\\dependencies");
  assert.equal(winDirs[1], "C:\\d\\dsh\\resources\\runtime\\primary-runtime");
  const linuxDirs = candidateDependencyDirs({}, "/opt/dsh/dsh", "linux", "/home/alice");
  assert.equal(linuxDirs[0], "/opt/dsh/resources/runtime/primary-runtime/dependencies");
  assert.equal(linuxDirs[1], "/opt/dsh/resources/runtime/primary-runtime");
});

test("findBundledRuntime：在伪造的 DSH 目录结构下能找到 node 与 pnpm.mjs（含旧 pnpm.cjs 兼容）", () => {
  const base = path.join(tmpRoot, "fake-dsh");
  const deps = path.join(base, "resources", "runtime", "primary-runtime", "dependencies");
  fs.mkdirSync(path.join(deps, "node", "bin"), { recursive: true });
  fs.mkdirSync(path.join(deps, "pnpm", "bin"), { recursive: true });
  fs.writeFileSync(path.join(deps, "node", "bin", "node.exe"), "");
  fs.writeFileSync(path.join(deps, "pnpm", "bin", "pnpm.mjs"), "");
  const exe = path.join(base, "DeepSeek Harness.exe");
  const runtime = findBundledRuntime({}, exe, "win32", path.join(tmpRoot, "home"));
  assert.ok(runtime, "应找到自带运行时");
  assert.equal(runtime.node, path.join(deps, "node", "bin", "node.exe"));
  assert.equal(runtime.pnpm, path.join(deps, "pnpm", "bin", "pnpm.mjs"), "优先 pnpm 11 的 pnpm.mjs");
  assert.equal(runtime.dependenciesDir, deps);

  // 旧布局只有 pnpm.cjs 时仍可用
  fs.rmSync(path.join(deps, "pnpm", "bin", "pnpm.mjs"));
  fs.writeFileSync(path.join(deps, "pnpm", "bin", "pnpm.cjs"), "");
  const legacy = findBundledRuntime({}, exe, "win32", path.join(tmpRoot, "home"));
  assert.ok(legacy && legacy.pnpm.endsWith("pnpm.cjs"));
});

test("resolvePnpmCommand：找到自带运行时时用 bundled node 执行 pnpm，并带 ELECTRON_RUN_AS_NODE=1", () => {
  const base = path.join(tmpRoot, "fake-dsh-2");
  const deps = path.join(base, "resources", "runtime", "primary-runtime", "dependencies");
  fs.mkdirSync(path.join(deps, "node", "bin"), { recursive: true });
  fs.mkdirSync(path.join(deps, "pnpm", "bin"), { recursive: true });
  fs.mkdirSync(path.join(base, "resources", "runtime", "bin"), { recursive: true });
  const node = path.join(deps, "node", "bin", "node.exe");
  const pnpm = path.join(deps, "pnpm", "bin", "pnpm.mjs");
  fs.writeFileSync(node, "");
  fs.writeFileSync(pnpm, "");
  const plan = resolvePnpmCommand(["--dir", "x", "add", "pkg"], {
    env: { Path: "C:\\Windows\\System32" },
    platform: "win32",
    execPath: path.join(base, "DeepSeek Harness.exe"),
    homedir: path.join(tmpRoot, "home"),
    resourcesPath: undefined,
  });
  assert.equal(plan.command, node);
  assert.deepEqual(plan.args, [pnpm, "--dir", "x", "add", "pkg"]);
  assert.equal(plan.options.env.ELECTRON_RUN_AS_NODE, "1");
  assert.equal(plan.options.shell, false);
  assert.ok(plan.options.runtime, "返回解析到的运行时");
  assert.ok(String(plan.options.env.Path).startsWith(path.join(deps, "node", "bin")), "PATH 前置自带 node/bin");
});

test("resolvePnpmCommand：找不到自带运行时时回退 PATH 上的 pnpm，且不误用 shell（非 Windows）", () => {
  const home = path.join(tmpRoot, "empty-home");
  fs.mkdirSync(home, { recursive: true });
  const plan = resolvePnpmCommand(["add", "pkg"], {
    env: { PATH: "/usr/bin:/bin" },
    platform: "darwin",
    execPath: "/nonexistent/Contents/MacOS/DSH",
    homedir: home,
    resourcesPath: undefined,
  });
  assert.equal(plan.command, "pnpm");
  assert.deepEqual(plan.args, ["add", "pkg"]);
  assert.equal(plan.options.runtime, null);
  assert.equal(plan.options.shell, false);
  assert.equal(plan.options.env.ELECTRON_RUN_AS_NODE, undefined, "未找到自带运行时时不设置 ELECTRON_RUN_AS_NODE");
});
