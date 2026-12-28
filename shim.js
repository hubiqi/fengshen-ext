/* 远程前端 · 扩展能力垫片（shim）
 *
 * 让从扩展搬到远端的页面代码继续按原样调用 chrome.*：
 *   chrome.runtime.sendMessage / getURL / getManifest / id
 *   chrome.storage.local.get / set
 *   chrome.tabs.create / remove
 *   chrome.downloads.download
 * 所有调用都通过 postMessage 交给扩展外壳，由外壳用真正的 chrome.* 执行。
 *
 * 必须在所有模块脚本之前加载。
 */
(function () {
  "use strict";

  // 内置版（扩展自己的 webapp 目录）直接用真实 chrome.*，不需要桥
  if (location.protocol === "chrome-extension:") return;

  const params = new URLSearchParams(location.search);
  // 版本 / ID 优先取 URL 参数，其次取上次握手缓存（页面内跳转时 URL 不带参数也能同步拿到）
  let cached = {};
  try { cached = JSON.parse(localStorage.getItem("wb_remote_ext") || "{}") || {}; } catch (e) { cached = {}; }
  let EXT_VERSION = params.get("extv") || cached.version || "";
  let EXT_ID = params.get("extid") || cached.extId || "";

  // 独立标签打开（没有外壳）时不做握手：否则消息会发给自己，被当成「桥接失败」
  const STANDALONE = !window.parent || window.parent === window;

  const pending = new Map();
  let seq = 0;

  function bridge(type, payload, timeoutMs) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      try {
        window.parent.postMessage(Object.assign({ __wb: true, id, type }, payload || {}), "*");
      } catch (e) {
        pending.delete(id);
        return reject(e);
      }
      setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        reject(new Error("扩展桥接超时：" + type));
      }, timeoutMs || 60000);
    });
  }

  window.addEventListener("message", (ev) => {
    const m = ev.data || {};
    if (!m || m.__wb !== true || m.id == null) return;
    // 只处理外壳的「回复」（带 ok 布尔值）。独立标签打开时，自己发出去的请求会被
    // postMessage 回显给自己，旧逻辑会把它当成失败回复（控制台一直报「桥接失败」）。
    if (typeof m.ok !== "boolean") return;
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.ok) return p.resolve(m.data);
    p.reject(new Error(m.error || "桥接失败"));
  });

  // v3.58.94：握手放在最前面，避免后面的能力垫片初始化（Service Worker 注册等）
  // 在部分内核上抛错，导致外壳一直收不到 hello、误判「远端不可用」。
  window.__WB_SHIM__ = true;
  function handshake() {
    bridge("hello").then((info) => {
      if (info && info.version) EXT_VERSION = info.version;
      if (info && info.extId) EXT_ID = info.extId;
      window.WB_REMOTE_INFO = info || {};
      try { localStorage.setItem("wb_remote_ext", JSON.stringify({ version: EXT_VERSION, extId: EXT_ID })); } catch (e) { /* ignore */ }
    }).catch(() => { /* 外壳没连上时保持 URL 参数 / 缓存里的值 */ });
  }
  if (!STANDALONE) handshake();

  // 把远端页面的报错转发到外壳，方便排查（外壳记录在 window.__rmLogs）
  function sendLog(level, args) {
    try {
      const text = Array.prototype.map.call(args, (x) => {
        if (x instanceof Error) return x.message;
        if (typeof x === "string") return x;
        try { return JSON.stringify(x); } catch (e) { return String(x); }
      }).join(" ");
      window.parent.postMessage({ __wb: true, type: "log", level, text: text.slice(0, 800) }, "*");
    } catch (e) { /* ignore */ }
  }
  const origErr = console.error, origWarn = console.warn;
  console.error = function () { sendLog("error", arguments); return origErr.apply(console, arguments); };
  console.warn = function () { sendLog("warn", arguments); return origWarn.apply(console, arguments); };
  window.addEventListener("error", (e) => sendLog("error", [(e && e.message) + " @" + (e.filename || "") + ":" + (e.lineno || "")]));
  window.addEventListener("unhandledrejection", (e) => sendLog("error", ["unhandled", e && e.reason && (e.reason.message || e.reason)]));

  // v3.58.68：注册远端站的 Service Worker —— 每次在线加载成功都会更新本地缓存，
  // 下次网络不通时由它回放最新版界面（作为热更新失败的兜底）。
  try {
    if ("serviceWorker" in navigator) {
      // updateViaCache:none —— 每次都绕过 HTTP 缓存检查 sw.js，
      // 避免 GitHub Pages 的 10 分钟 CDN 缓存把新策略挡在门外。
      navigator.serviceWorker.register("sw.js", { scope: "./", updateViaCache: "none" }).catch(() => {});
    }
  } catch (e) { /* ignore */ }

  // 让模块优先走「静默桥接」通道，避免从网页直连 ele.me 被 CORS 拦
  try { localStorage.setItem("wb_via", "bridge"); } catch (e) { /* ignore */ }

  function cbOf(fn) { return typeof fn === "function" ? fn : null; }

  const storageLocal = {
    get(keys, cb) {
      const done = cbOf(cb);
      return bridge("storage-get", { keys }).then((data) => {
        const out = data || {};
        if (done) done(out);
        return out;
      });
    },
    set(obj, cb) {
      const done = cbOf(cb);
      return bridge("storage-set", { value: obj }).then(() => {
        if (done) done();
        return true;
      });
    },
    remove(key, cb) {
      const done = cbOf(cb);
      return bridge("storage-remove", { keys: key }).then(() => {
        if (done) done();
        return true;
      });
    }
  };

  const listeners = { addListener() {}, removeListener() {} };

  const shimChrome = {
    runtime: {
      get id() { return EXT_ID; },
      get lastError() { return undefined; },
      getManifest() { return { version: EXT_VERSION || "0.0.0", manifest_version: 3, name: "风神考核看板" }; },
      getURL(p) { return new URL(String(p || ""), location.href).href; },
      sendMessage(msg, cb) {
        const done = cbOf(cb);
        const T = msg && msg.type;
        // 接口请求统一由外壳代发（扩展源有主机权限 + 登录态，网页侧无 CORS）
        if (T === "FETCH_PROXY") {
          return bridge("http", { url: msg.url, method: msg.method, headers: msg.headers, body: msg.body })
            .then((r) => { if (done) done(r); return r; })
            .catch((e) => { const r = { ok: false, error: String(e && e.message ? e.message : e) }; if (done) done(r); return r; });
        }
        if (T === "BRIDGE_API" || T === "BRIDGE_QUERY" || T === "BRIDGE_GET") {
          const isGet = T === "BRIDGE_GET";
          const url = msg.api || msg.url;
          const payload = msg.payload;
          const body = isGet ? undefined : JSON.stringify(payload || {});
          return bridge("http", {
            url, method: isGet ? "GET" : "POST",
            headers: Object.assign({ "Content-Type": "text/plain;charset=UTF-8" }, msg.headers || {}),
            body
          }).then((r) => {
            let json = null;
            try { json = JSON.parse(r.text); } catch (e) { json = null; }
            const resp = { ok: !!(r && r.ok), json };
            if (done) done(resp);
            return resp;
          }).catch((e) => {
            const resp = { ok: false, error: String(e && e.message ? e.message : e) };
            if (done) done(resp);
            return resp;
          });
        }
        // 二进制下载走「binary」通道：外壳代取后以 ArrayBuffer 回传（不受网页 CORS 限制）
        if (T === "FETCH_BINARY") {
          return bridge("binary", { url: msg.url }).then((buf) => {
            const resp = { ok: true, buffer: buf };
            if (done) done(resp);
            return resp;
          }).catch((e) => {
            const resp = { ok: false, error: String(e && e.message ? e.message : e) };
            if (done) done(resp);
            return resp;
          });
        }
        const slow = T === "WB_UPD_APPLY_NATIVE" ? 330000 : 0;
        return bridge("runtime", { msg }, slow || undefined).then((resp) => {
          if (done) done(resp);
          return resp;
        }).catch((e) => {
          if (done) done({ ok: false, error: String(e && e.message ? e.message : e) });
          throw e;
        });
      },
      onMessage: listeners,
      getPackageDirectoryEntry: null,
      reload() { location.reload(); }
    },
    storage: { local: storageLocal, onChanged: listeners },
    tabs: {
      create(opts, cb) {
        const done = cbOf(cb);
        return bridge("open", { url: (opts && opts.url) || "" }).then(() => { if (done) done({}); return {}; });
      },
      remove(id, cb) { const done = cbOf(cb); if (done) setTimeout(done, 0); },
      onUpdated: { addListener() {}, removeListener() {} }
    },
    downloads: {
      download(opts, cb) {
        const done = cbOf(cb);
        return bridge("download", { opts }).then((r) => {
          if (done) done(r && r.id);
          return r && r.id;
        });
      },
      onChanged: { addListener() {}, removeListener() {} }
    },
    scripting: { executeScript() { return Promise.resolve([]); } },
    action: { setBadgeText() {}, setBadgeBackgroundColor() {} }
  };

  // v3.58.94：部分 Chromium 内核（360 / QQ / 企业策略）把 window.chrome 设成只读，
  // 直接赋值会在严格模式下抛错并中断整个 shim（页面能显示但取不到数）。
  // 这里逐级降级：整体赋值 → defineProperty → 只挂实际用到的子对象。
  try {
    window.chrome = shimChrome;
  } catch (e) {
    try {
      Object.defineProperty(window, "chrome", { value: shimChrome, configurable: true, writable: true });
    } catch (e2) {
      try {
        if (!window.chrome) window.chrome = {};
        window.chrome.runtime = shimChrome.runtime;
        window.chrome.storage = shimChrome.storage;
        window.chrome.tabs = shimChrome.tabs;
        window.chrome.downloads = shimChrome.downloads;
        window.chrome.scripting = shimChrome.scripting;
        window.chrome.action = shimChrome.action;
      } catch (e3) { /* 实在挂不上，下面会通过 READY 让外壳知道页面本身能跑 */ }
    }
  }
})();
