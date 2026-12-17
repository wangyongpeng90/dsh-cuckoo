/**
 * Parent side of the magpie plugin loader: one long-lived Node child process,
 * JSON lines over stdin/stdout. Requests/responses are matched by id; a fetch
 * streams back as head / chunk events and ends with result null.
 */
import { spawn } from "node:child_process";
import readline from "node:readline";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOADER = path.join(HERE, "loader-host.js");

export class MagpieHost {
  constructor(options = {}) {
    this.child = null;
    this.nextId = 1;
    this.pending = new Map();
    this.streams = new Map();
    this.stopped = false;
    this.onLog = options.onLog || (() => {});
    this.cwd = options.cwd || HERE;
    this.ready = null;
  }

  start() {
    if (this.ready) return this.ready;
    this.ready = new Promise((resolve, reject) => {
      let settled = false;
      let child;
      try {
        const env = { ...process.env };
        // DSH desktop runs as Electron: the same executable runs as plain Node with this flag.
        if (process.versions && process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";
        child = spawn(process.execPath, [LOADER], { cwd: this.cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
      } catch (error) {
        reject(new Error("无法启动 magpie 插件加载器：" + String(error && error.message ? error.message : error)));
        return;
      }
      this.child = child;
      const rl = readline.createInterface({ input: child.stdout });
      rl.on("line", (line) => this.handleLine(line));
      child.stderr.on("data", (data) => { this.onLog("stderr: " + String(data).slice(0, 1000)); });
      child.on("error", (error) => {
        if (!settled) { settled = true; reject(new Error("magpie 插件加载器启动失败：" + String(error && error.message ? error.message : error))); }
        this.failAll(new Error("magpie 插件加载器进程错误：" + String(error && error.message ? error.message : error)));
      });
      child.on("exit", (code) => {
        this.child = null;
        this.ready = null;
        if (!this.stopped) this.failAll(new Error("magpie 插件加载器已退出（code " + code + "）"));
        if (!settled) { settled = true; reject(new Error("magpie 插件加载器启动后立即退出（code " + code + "）")); }
      });
      const onReady = () => { if (!settled) { settled = true; resolve(this); } };
      this._onReady = onReady;
      setTimeout(onReady, 3000);
    });
    return this.ready;
  }

  handleLine(line) {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch (_) { return; }
    if (msg.event === "ready") { if (this._onReady) this._onReady(); return; }
    if (msg.id === undefined || msg.id === null) {
      if (msg.event === "log") this.onLog(String(msg.message || ""));
      return;
    }
    const stream = this.streams.get(msg.id);
    if (stream) {
      if (msg.event === "head" || msg.event === "chunk") stream.event(msg);
      else if (msg.error) stream.fail(new Error(msg.error.message || "fetch 失败"));
      else if (msg.result !== undefined) stream.result();
      return;
    }
    const pending = this.pending.get(msg.id);
    if (!pending) return;
    this.pending.delete(msg.id);
    if (pending.timer) clearTimeout(pending.timer);
    if (msg.error) pending.reject(new Error(msg.error.message || "magpie 插件调用失败"));
    else pending.resolve(msg.result);
  }

  failAll(error) {
    for (const pending of this.pending.values()) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    for (const stream of this.streams.values()) stream.fail(error);
    this.streams.clear();
  }

  write(message) {
    if (!this.child || !this.child.stdin || this.child.stdin.destroyed) throw new Error("magpie 插件加载器未运行");
    this.child.stdin.write(JSON.stringify(message) + "\n");
  }

  request(method, params, timeoutMs) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const entry = { resolve, reject, timer: null };
      if (timeoutMs && timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          if (this.pending.has(id)) { this.pending.delete(id); reject(new Error("magpie 插件调用超时：" + method)); }
        }, timeoutMs);
      }
      this.pending.set(id, entry);
      try { this.write({ id, method, params: params || {} }); } catch (error) {
        this.pending.delete(id);
        if (entry.timer) clearTimeout(entry.timer);
        reject(error);
      }
    });
  }

  /** Send a control message whose reply we don't wait for (abort / cancel). */
  notify(method, params) {
    try { this.write({ id: this.nextId++, method, params: params || {} }); } catch (_) { /* child gone */ }
  }

  fetchStream(params, signal) {
    const id = this.nextId++;
    const queue = [];
    let waiter = null;
    let ended = false;
    let failure = null;
    const wake = () => { if (waiter) { const w = waiter; waiter = null; w(); } };
    const push = (item) => { queue.push(item); wake(); };
    this.streams.set(id, {
      event: (msg) => {
        if (msg.event === "head") push({ type: "head", status: msg.status, headers: msg.headers || {} });
        else if (msg.event === "chunk") push({ type: "chunk", data: Buffer.from(msg.data, "base64") });
      },
      result: () => { ended = true; wake(); },
      fail: (error) => { failure = error; ended = true; wake(); },
    });
    const abort = () => { try { this.write({ id: this.nextId++, method: "abort", params: { target: id } }); } catch (_) { /* gone */ } };
    let aborted = false;
    const onAbort = () => { aborted = true; abort(); wake(); };
    if (signal) { if (signal.aborted) aborted = true; else signal.addEventListener("abort", onAbort, { once: true }); }
    try { this.write({ id, method: "fetch", params }); } catch (error) { failure = error; ended = true; }
    const self = this;
    return (async function* () {
      try {
        while (true) {
          if (aborted) { const e = new Error("请求已取消"); e.name = "AbortError"; throw e; }
          if (queue.length > 0) { yield queue.shift(); continue; }
          if (failure) throw failure;
          if (ended) return;
          await new Promise((resolve) => { waiter = resolve; });
        }
      } finally {
        if (signal) signal.removeEventListener("abort", onAbort);
        self.streams.delete(id);
        if (!ended) abort();
      }
    })();
  }

  stop() {
    this.stopped = true;
    this.failAll(new Error("magpie 插件加载器已停止"));
    if (this.child) { try { this.child.kill(); } catch (_) { /* gone */ } }
    this.child = null;
    this.ready = null;
  }
}
