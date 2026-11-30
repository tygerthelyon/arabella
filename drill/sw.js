// Arabella offline cache (hosted copy only). The page and its icons are fetched from the network first, so a
// deploy shows up at once, and served from this cache when offline. Sets and play history live in the browser
// already; /api/ calls are never cached, and syncing catches up when the connection returns.
const CACHE = "arabella-v30";
const SHELL = ["./", "db.css", "db.js", "stock.js", "favicon.svg", "favicon.ico", "manifest.webmanifest", "icon-192.png", "icon-512.png", "icon-maskable-512.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;

  if (url.pathname.startsWith("/stock-index/")) {
    const isShard = /^\/stock-index\/[0-9a-f]{2}\.json$/i.test(url.pathname);
    e.respondWith(caches.open(CACHE).then((cache) => cache.match(e.request).then((cached) => {
      if (isShard && cached) return cached;
      const net = fetch(e.request).then((r) => {
        if (r.ok && !r.redirected) cache.put(e.request, r.clone());
        return r;
      });
      if (cached) {
        net.catch(() => {});
        return cached;
      }
      return net;
    })));
    return;
  }

  const key = e.request.mode === "navigate" ? "./" : e.request;
  e.respondWith(fetch(e.request, e.request.mode === "navigate" ? { cache: "no-cache" } : undefined).then((r) => {
    if (r.ok && !r.redirected) {
      const copy = r.clone();
      caches.open(CACHE).then((c) => c.put(key, copy));
    }
    return r;
  }).catch(() => caches.match(key).then((m) => m || caches.match("./"))));
});
