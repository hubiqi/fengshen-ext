/* 风神远程前端 · 离线缓存（Service Worker）
 *
 * 目标：每次在线加载成功后把最新页面 / 资源留在本地；下次网络不通时直接回放，
 *      作为「热更新失败」的兜底（比扩展里那份发版时的 X.local.html 新）。
 *
 * 策略：
 *   · install：预缓存全部页面与资源（第一次装上就能离线用）
 *   · fetch：网络优先（保证看到最新），成功即写缓存；失败回缓存（忽略查询串）
 *   · 网络最多等 6 秒：GitHub Pages 被墙 / 很慢时立即回放缓存，
 *     否则外层薄壳（12 秒）会先判「远端不可用」而不是用上缓存
 *   · activate：清掉旧版本缓存
 */
const CACHE = "fengshen-remote-v3";
const NET_TIMEOUT_MS = 6000;
// 由 scripts/sync-webapp.sh 写入当前前端版本：预缓存也走 ?v= 新 URL，
// 避免发版后 10 分钟内把 CDN 上的旧脚本缓存下来。
const BUILD = "3.67.101";
const V = (p) => (BUILD ? p + "?v=" + BUILD : p);
const ASSETS = [
  "index.html",
  "dashboard.html", "dashboard.css", "dashboard.js",
  "attendance.html", "attendance.css", "attendance.js",
  "workforce.html", "workforce.css", "workforce.js",
  "schedule.html", "schedule.css", "schedule.js",
  "rent.html", "rent.css", "rent.js",
  "realtime.html", "realtime.css", "realtime.js",
  "quality.html", "quality.css", "quality.js",
  "fulfill.html", "fulfill.css", "fulfill.js",
  "tools.html", "tools.css", "tools.js",
  "todo.html", "todo.css", "todo.js",
  "shim.js", "daycache.js", "xlsx.js", "assess.js", "sync.js", "capture.js", "auto-refresh.js", "hevc-player.js"
];

/** 单个资源最多等 6 秒：某个文件卡住不能把整个安装（和激活）拖死 */
async function precache(cache, url) {
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch (e) { /* ignore */ } }, NET_TIMEOUT_MS) : null;
  try {
    const r = await fetch(new Request(V(url), { cache: "reload" }), { signal: ctrl ? ctrl.signal : undefined });
    if (r && r.ok) await cache.put(V(url), r);
  } catch (err) { /* 单个失败不影响其它资源 */ }
  finally { if (timer) clearTimeout(timer); }
}

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => Promise.allSettled(ASSETS.map((f) => precache(c, f))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (!req || req.method !== "GET") return;
  let url;
  try { url = new URL(req.url); } catch (err) { return; }
  if (url.origin !== self.location.origin) return;

  e.respondWith((async () => {
    // cache: "reload" 绕过 HTTP 缓存，保证 HTML 与 JS/CSS 版本一致（发版后不会拿到 10 分钟前的旧资源）
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch (e) { /* ignore */ } }, NET_TIMEOUT_MS) : null;
    try {
      const r = await fetch(req, { cache: "reload", signal: ctrl ? ctrl.signal : undefined });
      if (r && r.ok) {
        const copy = r.clone();
        caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
      }
      return r;
    } catch (err) {
      const hit = await caches.match(req, { ignoreSearch: true });
      if (hit) return hit;
      // 页面导航没命中时，退回缓存里的首页，至少不是浏览器错误页
      if (req.mode === "navigate") {
        const home = await caches.match("index.html", { ignoreSearch: true });
        return home || new Response("离线：本地还没有缓存这份界面", {
          status: 503,
          headers: { "Content-Type": "text/plain; charset=utf-8" }
        });
      }
      return new Response("", { status: 504 });
    } finally {
      if (timer) clearTimeout(timer);
    }
  })());
});
