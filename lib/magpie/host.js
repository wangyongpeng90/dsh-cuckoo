/**
 * Parent side of the magpie plugin loader: one long-lived Node child process,
 * JSON lines over stdin/stdout. Requests/responses are matched by id; a fetch
 * streams back as head / chunk events and ends with result null.
 *
 * 崩溃防护（见 docs/requirements/261229-magpie-stability-usage-image.md）：本模块运行在 DSH host 进程里。
 * loader 子进程退出的一瞬间继续往它的 stdin 写，会收到异步的 EPIPE/EOF error 事件；没有监听器时它会被当成
 * 未捕获异常，DSH 的 app-boot 会因此直接退出整个 host。所以 stdin/stdout/stderr 都挂 error 监听，写入前
 * 检查可写，写入失败只让在途请求失败并记日志，不向进程外抛。
 */
import { spawn } from "node:child_process";
import readline from "node:readline";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { errorFromFacts } from "./fetch-error.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOADER = path.join(HERE, "loader-host.js");

function errText(error) {
  return String(error && error.message ? error.message : error);
}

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
    this._onReady = null;
    this._readyTimer = null;
    this._onStartReject = null;
  }

  start() {
    if (this.ready) return this.ready;
    this.stopped = false;
    this.ready = new Promise((resolve, reject) => {
      let settled = false;
      let child;
      try {
        const env = { ...process.env };
        // DSH desktop runs as Electron: the same executable runs as plain Node with this flag.
        if (process.versions && process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";
        child = spawn(process.execPath, [LOADER], { cwd: this.cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
      } catch (error) {
        reject(new Error("无法启动 magpie 插件加载器：" + errText(error)));
        return;
      }
      this.child = child;
      // stdin 是管道：子进程先退出时写入会异步报 EPIPE/EOF。没有 error 监听器的话 Node 会把它抛成未捕获异常。
      // 这里只记日志并让在途请求失败；子进程的 exit 事件会做同样的收尾，两者幂等。
      child.stdin.on("error", (error) => {
        if (this.child !== child) return;
        this.onLog("stdin: " + errText(error));
        this.failAll(new Error("magpie 插件加载器输入流已关闭：" + errText(error)));
      });
      child.stdout.on("error", (error) => { this.onLog("stdout: " + errText(error)); });
      child.stderr.on("error", (error) => { this.onLog("stderr: " + errText(error)); });
      const rl = readline.createInterface({ input: child.stdout });
      rl.on("line", (line) => {
        try { this.handleLine(line); } catch (error) { this.onLog("处理加载器消息失败：" + errText(error)); }
      });
      rl.on("error", (error) => { this.onLog("readline: " + errText(error)); });
      child.stderr.on("data", (data) => { this.onLog("stderr: " + String(data).slice(0, 1000)); });
      child.on("error", (error) => {
        if (!settled) { settled = true; reject(new Error("magpie 插件加载器启动失败：" + errText(error))); }
        if (this.child === child) this.failAll(new Error("magpie 插件加载器进程错误：" + errText(error)));
      });
      child.on("exit", (code) => {
        // 旧子进程的 exit 可能在新子进程启动之后才到：只收尾属于当前子进程的那一个。
        if (this.child !== child) return;
        this.child = null;
        this.ready = null;
        this.clearReadyTimer();
        if (!this.stopped) this.failAll(new Error("magpie 插件加载器已退出（code " + code + "）"));
        if (!settled) { settled = true; reject(new Error("magpie 插件加载器启动后立即退出（code " + code + "）")); }
      });
      this._onReady = () => { this.clearReadyTimer(); if (!settled) { settled = true; resolve(this); } };
      // stop() 可能在启动完成前被调用：由它用这个函数结束尚未落定的 start() Promise，避免调用方永久挂起。
      this._onStartReject = (error) => { if (!settled) { settled = true; reject(error); } };
      // 兜底：ready 消息迟迟不来也按已启动处理（后续请求各自有超时）。句柄要保存，在 ready/exit/stop 时清掉。
      this._readyTimer = setTimeout(() => { this._readyTimer = null; if (this._onReady) this._onReady(); }, 3000);
      this._readyTimer.unref?.();
    });
    return this.ready;
  }

  clearReadyTimer() {
    if (this._readyTimer) { clearTimeout(this._readyTimer); this._readyTimer = null; }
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
      // 保留 loader-host 回传的 message/code/causeCode/status/hasHead/phase（见 fetch-error.js 与
      // docs/requirements/261229-8m2k4p-magpie-stream-retry.md），generate.js 据此分类首包前/流式中途失败。
      else if (msg.error) stream.fail(errorFromFacts(msg.error, "fetch 失败"));
      else if (msg.result !== undefined) stream.result();
      return;
    }
    const pending = this.pending.get(msg.id);
    if (!pending) return;
    this.pending.delete(msg.id);
    if (pending.timer) clearTimeout(pending.timer);
    if (msg.error) pending.reject(errorFromFacts(msg.error, "magpie 插件调用失败"));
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
    const child = this.child;
    const stdin = child && child.stdin;
    if (!stdin || stdin.destroyed || !stdin.writable) throw new Error("magpie 插件加载器未运行");
    try {
      // 写回调里的错误与 stdin 的 error 事件可能先后到达：都只记日志，不抛。
      stdin.write(JSON.stringify(message) + "\n", "utf8", (error) => { if (error) this.onLog("stdin: " + errText(error)); });
    } catch (error) {
      throw new Error("magpie 插件加载器未运行：" + errText(error));
    }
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
    this.clearReadyTimer();
    if (this._onStartReject) { try { this._onStartReject(new Error("magpie 插件加载器已停止")); } catch (_) { /* 不向进程外抛 */ } }
    this._onReady = null;
    this._onStartReject = null;
    this.failAll(new Error("magpie 插件加载器已停止"));
    const child = this.child;
    this.child = null;
    this.ready = null;
    if (!child) return;
    // 先关 stdin 让 loader-host 自己退出（它监听 end 后 process.exit(0)），再兜底 kill；写入错误由上面的监听收口。
    try { if (child.stdin && !child.stdin.destroyed) child.stdin.end(); } catch (_) { /* gone */ }
    try { child.kill(); } catch (_) { /* gone */ }
  }
}
