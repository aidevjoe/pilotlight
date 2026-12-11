// 极简 Service Worker：仅为 PWA 可安装；静态壳缓存，/api 与 /ws 永远走网络。
const CACHE = "pilotlight-shell-v2";
self.addEventListener("install", (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(["/", "/logo.svg"]))
      .then(() => self.skipWaiting()),
  );
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (
    e.request.method !== "GET" ||
    url.pathname.startsWith("/api") ||
    url.pathname.startsWith("/ws")
  )
    return;
  const isNavigation = e.request.mode === "navigate" || e.request.destination === "document";
  e.respondWith(
    fetch(e.request).catch(() =>
      caches.match(e.request).then((r) => {
        if (r) return r;
        if (isNavigation) return caches.match("/");
        return Response.error();
      }),
    ),
  );
});
