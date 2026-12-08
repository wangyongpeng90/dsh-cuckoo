window.__ModuleLoader__.load({
  id: "dsh-cuckoo",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    var react = require("react");
    var h = react.createElement;

    var name = "dsh-cuckoo";
    var inject = ["slots", "layout"];

    var PANEL_ID = "cuckoo";
    var NS = "cuckoo";

    var COLORS = {
      text: "var(--dsw-alias-label-primary, CanvasText)",
      sub: "var(--dsw-alias-label-secondary, GrayText)",
      muted: "var(--dsw-alias-label-tertiary, GrayText)",
      line: "var(--dsw-alias-border-l1, rgba(128,128,128,.3))",
      line2: "var(--dsw-alias-border-l2, rgba(128,128,128,.22))",
      panel: "var(--dsw-alias-bg-layer-1, Canvas)",
      panel2: "var(--dsw-alias-bg-layer-2, Canvas)",
      brand: "var(--dsw-alias-brand-primary, #4f8cff)",
      err: "var(--dsw-alias-state-error-primary, #e05252)",
    };

    var S = {
      page: { display: "flex", flexDirection: "column", height: "100%", minHeight: 0, color: COLORS.text },
      header: {
        display: "flex", alignItems: "center", gap: "12px", padding: "18px 28px 12px",
        borderBottom: "1px solid " + COLORS.line, flexWrap: "wrap",
      },
      title: { fontSize: "17px", fontWeight: 600, margin: 0 },
      sub: { color: COLORS.sub, fontSize: "12px" },
      body: { flex: 1, overflowY: "auto", padding: "20px 28px 64px" },
      inner: { maxWidth: "860px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "16px" },
      card: { background: COLORS.panel, border: "1px solid " + COLORS.line, borderRadius: "10px", padding: "16px" },
      h2: { fontSize: "13px", color: COLORS.sub, fontWeight: 600, margin: "0 0 10px" },
      row: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", padding: "9px 0", borderBottom: "1px solid " + COLORS.line2 },
      primary: { color: COLORS.text, fontSize: "13px", fontWeight: 600 },
      muted: { color: COLORS.muted, fontSize: "12px" },
      btn: { background: COLORS.brand, color: "#fff", border: 0, borderRadius: "7px", padding: "7px 13px", fontSize: "13px", cursor: "pointer" },
      btnGhost: { background: "transparent", color: COLORS.text, border: "1px solid " + COLORS.line, borderRadius: "7px", padding: "6px 12px", fontSize: "13px", cursor: "pointer" },
      btnDanger: { background: "transparent", color: COLORS.err, border: "1px solid " + COLORS.err, borderRadius: "7px", padding: "5px 10px", fontSize: "12px", cursor: "pointer" },
      pill: function (kind) {
        var c = kind === "ok" ? "#37c07a" : kind === "err" ? COLORS.err : COLORS.muted;
        return { display: "inline-block", padding: "1px 8px", borderRadius: "999px", fontSize: "11px", border: "1px solid " + c, color: c };
      },
      input: { background: COLORS.panel2, border: "1px solid " + COLORS.line, color: COLORS.text, borderRadius: "7px", padding: "7px 9px", fontSize: "13px", minWidth: "260px", outline: "none" },
      mono: { fontFamily: "ui-monospace, Consolas, monospace", fontSize: "12px" },
      err: { color: COLORS.err, fontSize: "12px" },
      hint: { color: COLORS.muted, fontSize: "12px", marginTop: "8px" },
      spacer: { flex: 1 },
    };

    var clientCtx = null;

    function openPanel() {
      try { if (clientCtx) clientCtx.layout.selectPanel(PANEL_ID); } catch (e) { /* panel service missing */ }
    }

    async function api(path, init) {
      var r = await fetch(path, init);
      var data = null;
      try { data = await r.json(); } catch (e) { data = null; }
      if (!r.ok) throw new Error((data && data.error) || ("HTTP " + r.status));
      return data;
    }
    function post(path, body) {
      return api(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
    }

    function CuckooIcon(props) {
      var size = typeof props.size === "number" ? props.size : 18;
      return h("svg", {
        width: size, height: size, viewBox: "0 0 24 24", fill: "none",
        stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round",
      },
        h("path", { d: "M4 14c0-4 3.6-6.5 7.5-6.5 2 0 3.6.6 4.6 1.6" }),
        h("path", { d: "M16.1 9.1 21 7l-1.6 4.2c.2 4.2-3 7.3-7.4 7.3-4.2 0-7-2.4-7-5.5" }),
        h("circle", { cx: 15.6, cy: 10.4, r: 0.9, fill: "currentColor", stroke: "none" }),
        h("path", { d: "M9 20.5 8 22M13 20.5 12.4 22" }));
    }

    function Section(props) {
      return h("section", { style: S.card }, props.title ? h("h2", { style: S.h2 }, props.title) : null, props.children);
    }

    function ManagerPage() {
      var dataState = react.useState(null);
      var data = dataState[0];
      var setData = dataState[1];
      var errorState = react.useState("");
      var error = errorState[0];
      var setError = errorState[1];
      var busyState = react.useState("");
      var busy = busyState[0];
      var busySet = busyState[1];
      var egressState = react.useState(null);
      var egress = egressState[0];
      var egressSet = egressState[1];
      var proxyState = react.useState("");
      var proxy = proxyState[0];
      var proxySet = proxyState[1];
      var gwNameState = react.useState("");
      var gwName = gwNameState[0];
      var gwNameSet = gwNameState[1];
      var gwUrlState = react.useState("");
      var gwUrl = gwUrlState[0];
      var gwUrlSet = gwUrlState[1];
      var gwTokenState = react.useState("");
      var gwToken = gwTokenState[0];
      var gwTokenSet = gwTokenState[1];
      var promptScopeState = react.useState("capy");
      var promptScope = promptScopeState[0];
      var promptScopeSet = promptScopeState[1];
      var promptModeState = react.useState("append");
      var promptMode = promptModeState[0];
      var promptModeSet = promptModeState[1];
      var promptTextState = react.useState("");
      var promptText = promptTextState[0];
      var promptTextSet = promptTextState[1];
      var promptLoadedRef = react.useRef("");
      var sectionsState = react.useState(null);
      var sections = sectionsState[0];
      var sectionsSet = sectionsState[1];
      var scenarioState = react.useState("");
      var scenarioText = scenarioState[0];
      var scenarioSet = scenarioState[1];
      var scenarioLoaded = react.useRef(false);
      var policyState = react.useState({});
      var policy = policyState[0];
      var policySet = policyState[1];

      var refresh = react.useCallback(async function () {
        try {
          var next = await api("/cuckoo/status");
          setData(next);
          proxySet(next.proxy || "");
          if (promptLoadedRef.current.length === 0) loadPromptFrom(next, "capy");
          setError("");
        } catch (e) {
          setError(String(e && e.message ? e.message : e));
        }
      }, []);

      react.useEffect(function () {
        refresh();
        loadSections();
        loadScenario();
        var timer = setInterval(refresh, 4000);
        return function () { clearInterval(timer); };
      }, [refresh]);

      var accounts = (data && data.accounts) || [];
      var flow = (data && data.flow) || { step: "idle", message: "" };
      var models = (data && data.models) || [];
      var gateways = (data && data.gateways) || [];

      async function login() {
        busySet("login");
        setError("");
        try { await post("/cuckoo/login"); await refresh(); }
        catch (e) { setError(String(e && e.message ? e.message : e)); }
        finally { busySet(""); }
      }
      async function remove(userId) {
        if (!window.confirm("确定删除这个账号？模型目录会随之刷新。")) return;
        busySet("delete:" + userId);
        try { await post("/cuckoo/accounts/delete", { userId }); await refresh(); }
        catch (e) { setError(String(e && e.message ? e.message : e)); }
        finally { busySet(""); }
      }
      async function reconnect() {
        busySet("reconnect");
        try { await post("/cuckoo/accounts/reconnect"); await refresh(); }
        catch (e) { setError(String(e && e.message ? e.message : e)); }
        finally { busySet(""); }
      }
      async function checkEgress() {
        busySet("egress");
        setError("");
        try { egressSet(await api("/cuckoo/egress")); }
        catch (e) { setError(String(e && e.message ? e.message : e)); }
        finally { busySet(""); }
      }
      async function addGateway() {
        busySet("gateway");
        setError("");
        try {
          await post("/cuckoo/gateways", { name: gwName, baseUrl: gwUrl, token: gwToken });
          gwNameSet("");
          gwUrlSet("");
          gwTokenSet("");
          await refresh();
        } catch (e) { setError(String(e && e.message ? e.message : e)); }
        finally { busySet(""); }
      }
      async function pullModels(id) {
        busySet("pull:" + id);
        setError("");
        try {
          var out = await post("/cuckoo/gateways/models", { id: id });
          if (out && out.ok === false) setError(out.error || "拉取失败");
          await refresh();
        } catch (e) { setError(String(e && e.message ? e.message : e)); }
        finally { busySet(""); }
      }
      async function dropGateway(id) {
        if (!window.confirm("删除这个网关？对应的模型会从选择器消失。")) return;
        busySet("drop:" + id);
        try { await post("/cuckoo/gateways/remove", { id: id }); await refresh(); }
        catch (e) { setError(String(e && e.message ? e.message : e)); }
        finally { busySet(""); }
      }
      function loadPromptFrom(next, scope) {
        var prompts = (next && next.prompts) || {};
        var entry = prompts[scope] || { mode: "append", text: "" };
        promptModeSet(entry.mode === "replace" ? "replace" : "append");
        promptTextSet(entry.text || "");
        promptLoadedRef.current = scope;
      }
      async function loadSections() {
        try { sectionsSet(await api("/cuckoo/prompt-sections")); }
        catch (e) { setError(String(e && e.message ? e.message : e)); }
        try {
          var out = await api("/cuckoo/section-policy");
          policySet((out && out.policy) || {});
        } catch (e) { /* policy endpoint may predate this client */ }
      }
      function toggleSection(name) {
        var next = Object.assign({}, policy);
        if (next[name] === true) delete next[name];
        else next[name] = true;
        policySet(next);
      }
      async function loadScenario() {
        try {
          var out = await api("/cuckoo/scenario");
          if (!scenarioLoaded.current) { scenarioSet(out.text || ""); scenarioLoaded.current = true; }
        } catch (e) { /* endpoint may predate this client */ }
      }
      async function saveScenario() {
        busySet("scenario");
        setError("");
        try { await post("/cuckoo/scenario", { text: scenarioText }); }
        catch (e) { setError(String(e && e.message ? e.message : e)); }
        finally { busySet(""); }
      }
      async function savePolicy() {
        busySet("policy");
        setError("");
        try { await post("/cuckoo/section-policy", { policy: policy }); await loadSections(); }
        catch (e) { setError(String(e && e.message ? e.message : e)); }
        finally { busySet(""); }
      }
      async function saveSection(name, text) {
        busySet("section:" + name);
        setError("");
        try {
          await post("/cuckoo/prompt-sections", { name: name, text: text });
          await loadSections();
        } catch (e) { setError(String(e && e.message ? e.message : e)); }
        finally { busySet(""); }
      }
      async function savePrompt() {
        busySet("prompt");
        setError("");
        try {
          await post("/cuckoo/prompts", { scope: promptScope, mode: promptMode, text: promptText });
          await refresh();
        } catch (e) { setError(String(e && e.message ? e.message : e)); }
        finally { busySet(""); }
      }
      async function saveProxy() {
        busySet("proxy");
        try { await post("/cuckoo/proxy", { proxy: proxy }); await refresh(); }
        catch (e) { setError(String(e && e.message ? e.message : e)); }
        finally { busySet(""); }
      }

      var flowKind = flow.step === "ready" ? "ok" : flow.step === "error" ? "err" : "muted";

      return h("div", { style: S.page },
        h("div", { style: S.header },
          h("h1", { style: S.title }, "cuckoo 管理"),
          h("span", { style: S.sub }, "capy 免费模型 · 账号与出口"),
          flow.message ? h("span", { style: S.pill(flowKind) }, flow.message) : null,
          h("span", { style: S.spacer }),
          h("button", { style: S.btnGhost, onClick: refresh }, "刷新")
        ),
        h("div", { style: S.body },
          h("div", { style: S.inner },
            error ? h("div", { style: S.err }, error) : null,

            h(Section, { title: "capy 账号" },
              accounts.length === 0
                ? h("div", { style: S.muted }, "还没有账号。点下面的按钮，会在宿主机上打开一个临时 Chrome 完成登录。")
                : accounts.map(function (a) {
                    return h("div", { key: a.userId, style: S.row },
                      h("div", { style: { display: "flex", flexDirection: "column", gap: "2px" } },
                        h("span", { style: S.primary }, a.alias || a.userId),
                        h("span", { style: S.muted }, (a.email || "无邮箱") + (a.orgId ? " · org " + String(a.orgId).slice(0, 10) : "")),
                        h("span", { style: S.muted }, a.device ? "设备 " + String(a.device.deviceId).slice(0, 12) : "未注册设备")
                      ),
                      h("div", { style: { display: "flex", alignItems: "center", gap: "10px" } },
                        h("span", { style: S.pill(a.tunnel === "ready" ? "ok" : a.tunnel === "error" ? "err" : "muted") }, a.tunnel),
                        h("button", { style: S.btnDanger, onClick: function () { remove(a.userId); }, disabled: busy === "delete:" + a.userId }, "删除")
                      )
                    );
                  }),
              h("div", { style: { display: "flex", gap: "10px", alignItems: "center", marginTop: "12px", flexWrap: "wrap" } },
                h("button", { style: S.btn, onClick: login, disabled: busy === "login" }, busy === "login" ? "正在打开浏览器…" : "登录 capy / 添加账号"),
                h("button", { style: S.btnGhost, onClick: reconnect, disabled: busy === "reconnect" }, "刷新设备状态"),
                h("span", { style: S.hint }, "登录窗口开在宿主机上；登录完成后会等网页 onboarding，再注册虚拟设备。")
              ),
              flow.detail ? h("div", { style: S.hint }, flow.detail) : null
            ),

            h(Section, { title: "Cuko API 网关（第三方 provider）" },
              gateways.length === 0
                ? h("div", { style: S.muted }, "还没有配置。填对方的服务地址（例如 http://127.0.0.1:3000）和令牌，添加后点“拉取模型”。")
                : gateways.map(function (g) {
                    return h("div", { key: g.id, style: S.row },
                      h("div", { style: { display: "flex", flexDirection: "column", gap: "2px" } },
                        h("span", { style: S.primary }, g.name + (g.enabled === false ? "（已停用）" : "")),
                        h("span", { style: S.mono }, g.baseUrl),
                        h("span", { style: S.muted }, "模型 " + String((g.models || []).length) + " 个，provider id: cuko-" + g.id)
                      ),
                      h("div", { style: { display: "flex", alignItems: "center", gap: "8px" } },
                        h("button", { style: S.btnGhost, onClick: function () { pullModels(g.id); }, disabled: busy === "pull:" + g.id }, busy === "pull:" + g.id ? "拉取中…" : "拉取模型"),
                        h("button", { style: S.btnDanger, onClick: function () { dropGateway(g.id); }, disabled: busy === "drop:" + g.id }, "删除")
                      )
                    );
                  }),
              h("div", { style: { display: "flex", gap: "8px", alignItems: "center", marginTop: "12px", flexWrap: "wrap" } },
                h("input", { style: S.input, value: gwName, placeholder: "名字，例如 infinall", onChange: function (e) { gwNameSet(e.target.value); } }),
                h("input", { style: S.input, value: gwUrl, placeholder: "服务地址 http://127.0.0.1:3000", onChange: function (e) { gwUrlSet(e.target.value); } }),
                h("input", { style: S.input, value: gwToken, placeholder: "令牌（可留空）", onChange: function (e) { gwTokenSet(e.target.value); } }),
                h("button", { style: S.btn, onClick: addGateway, disabled: busy === "gateway" }, busy === "gateway" ? "添加中…" : "添加网关")
              ),
              h("div", { style: S.hint }, "协议是 Cuko API v1（GET /v1/models、POST /v1/responses 的 SSE）。每个网关在模型选择器里是一个独立 provider，显示名就是这里的名字。")
            ),

            h(Section, { title: "出口与代理" },
              h("div", { style: { display: "flex", gap: "10px", alignItems: "center", flexWrap: "wrap" } },
                h("button", { style: S.btnGhost, onClick: checkEgress, disabled: busy === "egress" }, busy === "egress" ? "检测中…" : "开始检测"),
                egress
                  ? h("span", { style: S.muted },
                      egress.ok
                        ? (egress.ip + " · " + (egress.country || "?") + (egress.supported ? "（支持免费模型）" : "（不支持免费模型）"))
                        : ("检测失败：" + (egress.error || "未知")))
                  : null
              ),
              h("div", { style: { display: "flex", gap: "10px", alignItems: "center", marginTop: "12px", flexWrap: "wrap" } },
                h("input", { style: S.input, value: proxy, placeholder: "http://127.0.0.1:7890 或 socks5://…", onChange: function (e) { proxySet(e.target.value); } }),
                h("button", { style: S.btnGhost, onClick: saveProxy, disabled: busy === "proxy" }, "保存"),
                h("span", { style: S.hint }, "支持 http:// 与 socks5://。保存后 capy 的请求与出口检测都走它。")
              )
            ),

            h(Section, { title: "模型（capy 的隐藏 -ads 变体）" },
              models.length === 0
                ? h("div", { style: S.muted }, "登录一个账号后这里会出现 cukoo/<别名>/<模型> 的模型 id。")
                : h("div", { style: { display: "flex", flexDirection: "column" } },
                    models.map(function (m) {
                      return h("div", { key: m.id, style: S.row },
                        h("span", { style: S.mono }, m.id),
                        h("span", { style: S.muted }, m.name)
                      );
                    })),
              h("div", { style: S.hint }, "这些模型注册给 DSH 的 cukoo provider，在模型选择器里直接选。")
            ),

            h(Section, { title: "系统提示词（只对 capy / 网关生效）" },
              h("div", { style: { display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" } },
                h("select", {
                  style: S.input,
                  value: promptScope,
                  onChange: function (e) {
                    var scope = e.target.value;
                    promptScopeSet(scope);
                    loadPromptFrom(data, scope);
                  },
                },
                  h("option", { value: "capy" }, "capy 直连"),
                  gateways.map(function (g) { return h("option", { key: g.id, value: g.id }, g.name); })
                ),
                h("select", {
                  style: S.input,
                  value: promptMode,
                  onChange: function (e) { promptModeSet(e.target.value); },
                },
                  h("option", { value: "append" }, "追加到 DSH 提示词之后"),
                  h("option", { value: "replace" }, "完全替换（会冲掉 PTC 约定）")
                ),
                h("button", { style: S.btn, onClick: savePrompt, disabled: busy === "prompt" }, busy === "prompt" ? "保存中…" : "保存")
              ),
              h("textarea", {
                style: { width: "100%", minHeight: "96px", marginTop: "10px", background: "var(--dsw-alias-bg-layer-2, Canvas)", color: COLORS.text, border: "1px solid " + COLORS.line, borderRadius: "8px", padding: "9px", font: "inherit", fontSize: "13px", resize: "vertical" },
                value: promptText,
                placeholder: "例如：始终用中文回答；不要输出解释性开场白。",
                onChange: function (e) { promptTextSet(e.target.value); },
              }),
              h("div", { style: S.hint }, "两种后端都是有状态协议，提示词只在新建会话的第一轮发送，改完要新开一个对话才生效。")
            ),

            h(Section, { title: "我们独有的提示词（后管场景）" },
              h("div", { style: S.hint }, "这段文本会拼在【系统指令】里，位于 DSH 提示词之后、执行约定之前；留空则用内置默认文案。"),
              h("textarea", {
                style: { width: "100%", minHeight: "220px", marginTop: "10px", background: "var(--dsw-alias-bg-layer-2, Canvas)", color: COLORS.text, border: "1px solid " + COLORS.line, borderRadius: "8px", padding: "9px", font: "inherit", fontSize: "12px", resize: "vertical" },
                value: scenarioText,
                onChange: function (e) { scenarioSet(e.target.value); },
              }),
              h("div", { style: { marginTop: "10px", display: "flex", gap: "8px" } },
                h("button", { style: S.btn, onClick: saveScenario, disabled: busy === "scenario" }, busy === "scenario" ? "保存中…" : "保存这段提示词"),
                h("button", { style: S.btnGhost, onClick: function () { post("/cuckoo/scenario", { text: "" }).then(loadScenario); } }, "恢复内置默认")
              )
            ),

            h(Section, { title: "发给 capy / 网关的段开关" },
              h("div", { style: S.hint }, "只有勾选的段会进请求。默认只勾 tools:sdk；顺序与内容仍按 DSH 原样。"),
              h("div", { style: { display: "flex", flexDirection: "column", gap: "6px", marginTop: "10px" } },
                ["tools:sdk", "tools:ptc-only", "agent:loop"].map(function (name) {
                  return h("label", { key: name, style: { display: "flex", alignItems: "center", gap: "8px", fontSize: "13px" } },
                    h("input", { type: "checkbox", checked: policy[name] === true, onChange: function () { toggleSection(name); } }),
                    h("span", { style: S.mono }, name),
                    h("span", { style: S.muted }, name === "tools:sdk" ? "run_code 用法与 SDK 声明（会话作用域）" : name === "tools:ptc-only" ? "只能用 run_code 的硬规则（会话作用域）" : "agent 通用指引（会话作用域）")
                  );
                }),
                (sections && sections.sections ? sections.sections : []).map(function (s) {
                  return h("label", { key: s.name, style: { display: "flex", alignItems: "center", gap: "8px", fontSize: "13px" } },
                    h("input", { type: "checkbox", checked: policy[s.name] === true, onChange: function () { toggleSection(s.name); } }),
                    h("span", { style: S.mono }, "[" + s.order + "] " + s.name),
                    h("span", { style: S.muted }, s.dynamic ? "动态生成" : "固定")
                  );
                }),
                (sections && sections.contexts ? sections.contexts : []).map(function (c) {
                  return h("label", { key: "ctx:" + c.name, style: { display: "flex", alignItems: "center", gap: "8px", fontSize: "13px" } },
                    h("input", { type: "checkbox", checked: policy[c.name] === true, onChange: function () { toggleSection(c.name); } }),
                    h("span", { style: S.mono }, "[" + c.order + "] " + c.name),
                    h("span", { style: S.muted }, "运行时上下文")
                  );
                })
              ),
              h("div", { style: { marginTop: "10px" } },
                h("button", { style: S.btn, onClick: savePolicy, disabled: busy === "policy" }, busy === "policy" ? "保存中…" : "保存开关")
              )
            ),

            h(Section, { title: "系统提示词组成（按 DSH 顺序）" },
              !sections || sections.ok === false
                ? h("div", { style: S.muted }, sections && sections.error ? ("读取失败：" + sections.error) : "读取中…")
                : h("div", { style: { display: "flex", flexDirection: "column", gap: "12px" } },
                    (sections.sections || []).map(function (s) {
                      return h("div", { key: s.name, style: { borderBottom: "1px solid " + COLORS.line2, paddingBottom: "10px" } },
                        h("div", { style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } },
                          h("span", { style: S.mono }, String(s.order)),
                          h("span", { style: S.primary }, s.name),
                          h("span", { style: S.pill(s.dynamic ? "muted" : "ok") }, s.dynamic ? "动态生成" : "固定"),
                          s.edited ? h("span", { style: S.pill("ok") }, "已覆盖") : null,
                          h("span", { style: S.muted }, String(s.chars) + " 字符"),
                          s.dynamic ? null : h("span", { style: S.spacer }),
                          s.dynamic ? null : h("button", {
                            style: S.btnGhost,
                            disabled: busy === "section:" + s.name,
                            onClick: function (e) { saveSection(s.name, e.target.closest("div").parentNode.querySelector("textarea").value); },
                          }, "保存本段")
                        ),
                        s.description ? h("div", { style: S.muted }, s.description) : null,
                        s.dynamic
                          ? h("div", { style: S.hint }, "按当前会话的工具集/服务实时渲染，不提供编辑。")
                          : h("textarea", {
                              defaultValue: s.text,
                              readOnly: false,
                              style: { width: "100%", minHeight: "72px", marginTop: "8px", background: "var(--dsw-alias-bg-layer-2, Canvas)", color: COLORS.text, border: "1px solid " + COLORS.line, borderRadius: "8px", padding: "8px", font: "inherit", fontSize: "12px" },
                            })
                      );
                    }),
                    (sections.contexts || []).length > 0
                      ? h("div", { style: { marginTop: "4px" } },
                          h("h2", { style: S.h2 }, "运行时上下文（动态，插在历史里的快照）"),
                          (sections.contexts || []).map(function (c) {
                            return h("div", { key: "ctx:" + c.name, style: S.row },
                              h("div", { style: { display: "flex", flexDirection: "column", gap: "2px" } },
                                h("span", { style: S.mono }, String(c.order) + "  " + c.name),
                                c.description ? h("span", { style: S.muted }, c.description) : null
                              ),
                              h("span", { style: S.pill("muted") }, String(c.chars) + " 字符 · 动态生成")
                            );
                          }))
                      : null,
                    h("div", { style: S.hint }, "改动会在下一次新建会话的首轮生效；空文本保存等于从提示词里删掉该段。")
                  )
            )
          )
        )
      );
    }

    function apply(ctx) {
      clientCtx = ctx;
      ctx.slots.inject("main", function () {
        return ctx.slots.register({ name: "main", key: PANEL_ID, locale: NS }, ManagerPage);
      });
      ctx.slots.inject("sidebar.panellist", function () {
        return ctx.slots.register({
          name: "sidebar.panellist", id: PANEL_ID, order: 20,
          label: function () { return "cuckoo 管理"; },
        }, CuckooIcon);
      });
    }

    exports.apply = apply;
    exports.inject = inject;
    exports.name = name;
    return module.exports;
  }
});
