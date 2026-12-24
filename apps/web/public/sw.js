// Service Worker：PWA 可安装壳缓存（构建指纹版本化 + 带 hash 静态资源 Cache-First）+ Web Push 推送展示、角标同步与快捷审批；/api 与 /ws 永远走网络。
const SW_BUILD = "__PILOTLIGHT_SW_BUILD__";
const CACHE = `pilotlight-shell-${SW_BUILD}`;

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(["/", "/logo.svg", "/icon-192.png"])));
});

self.addEventListener("message", (e) => {
  const data = e.data;
  if (!data || typeof data !== "object") return;
  if (data.type === "pilotlight:get-build" && e.ports?.[0]) {
    e.ports[0].postMessage({ build: SW_BUILD });
    return;
  }
  if (data.type === "pilotlight:skip-waiting") {
    void self.skipWaiting();
  }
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
    url.origin !== self.location.origin ||
    url.pathname.startsWith("/api") ||
    url.pathname.startsWith("/ws")
  )
    return;

  // Vite 产出的 /assets/* 均带内容 hash，走 Cache-First 加速 PWA 冷启动
  if (url.pathname.startsWith("/assets/")) {
    e.respondWith(
      caches.match(e.request).then((cached) => {
        if (cached) return cached;
        return fetch(e.request).then((res) => {
          if (res.ok && res.type === "basic") {
            const copy = res.clone();
            void caches.open(CACHE).then((c) => c.put(e.request, copy));
          }
          return res;
        });
      }),
    );
    return;
  }

  const isNavigation = e.request.mode === "navigate" || e.request.destination === "document";
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (isNavigation && res.ok && res.type === "basic") {
          const copy = res.clone();
          void caches.open(CACHE).then((c) => c.put("/", copy));
        }
        return res;
      })
      .catch(() =>
        caches.match(e.request).then((r) => {
          if (r) return r;
          if (isNavigation) return caches.match("/");
          return Response.error();
        }),
      ),
  );
});

self.addEventListener("push", (e) => {
  let data = {};
  try {
    data = e.data ? e.data.json() : {};
  } catch {
    data = { title: "Pilotlight", body: e.data ? e.data.text() : "" };
  }
  const title = typeof data.title === "string" && data.title ? data.title : "Pilotlight";
  const body = typeof data.body === "string" ? data.body : "";
  const url = typeof data.url === "string" && data.url ? data.url : "/#/dashboard";
  const tag = typeof data.tag === "string" && data.tag ? data.tag : "pilotlight-notification";
  const maxActions =
    typeof self.Notification?.maxActions === "number" && self.Notification.maxActions > 0
      ? Math.min(self.Notification.maxActions, 3)
      : 2;
  const actions = Array.isArray(data.actions)
    ? data.actions
        .filter((a) => a && typeof a.action === "string" && typeof a.title === "string")
        .slice(0, maxActions)
        .map((a) => ({ action: a.action, title: a.title }))
    : [];
  const extraData = data.data && typeof data.data === "object" ? data.data : {};

  const badgeCount =
    typeof data.badgeCount === "number" && data.badgeCount > 0 ? data.badgeCount : undefined;
  const tasks = [
    self.registration.showNotification(title, {
      body,
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      tag,
      renotify: true,
      requireInteraction: Boolean(data.requireInteraction || actions.length > 0),
      actions,
      data: {
        ...extraData,
        url,
        runId: typeof data.runId === "string" ? data.runId : undefined,
      },
    }),
  ];
  if (typeof self.navigator?.setAppBadge === "function") {
    tasks.push(
      (badgeCount !== undefined
        ? self.navigator.setAppBadge(badgeCount)
        : self.navigator.setAppBadge()
      ).catch(() => {}),
    );
  }

  e.waitUntil(Promise.all(tasks));
});

async function focusOrOpenUrl(rawUrl) {
  let parsedTarget;
  try {
    parsedTarget = new URL(rawUrl, self.location.origin);
  } catch {
    parsedTarget = new URL("/#/dashboard", self.location.origin);
  }
  const targetUrl = parsedTarget.href;
  if (parsedTarget.origin !== self.location.origin) {
    if (self.clients.openWindow) {
      await self.clients.openWindow(targetUrl);
    }
    return;
  }
  const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  for (const client of clients) {
    let sameOrigin = false;
    try {
      sameOrigin = new URL(client.url).origin === self.location.origin;
    } catch {
      sameOrigin = false;
    }
    if (sameOrigin) {
      if ("focus" in client) {
        await client.focus().catch(() => {});
      }
      try {
        client.postMessage({ type: "pilotlight:navigate", url: rawUrl });
      } catch {
        // ignore postMessage errors
      }
      if (typeof client.navigate === "function" && client.url !== targetUrl) {
        await client.navigate(targetUrl).catch(() => {});
      }
      return;
    }
  }
  if (self.clients.openWindow) {
    await self.clients.openWindow(targetUrl);
  }
}

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const notifData =
    e.notification.data && typeof e.notification.data === "object" ? e.notification.data : {};
  const rawUrl =
    typeof notifData.url === "string" && notifData.url ? notifData.url : "/#/dashboard";

  // 通知栏快捷动作按钮：带一次性 X-Approval-Token 静默回调后端，失败或无 token 时降级打开审批页
  if (e.action && typeof notifData.approvalId === "string" && typeof notifData.token === "string") {
    const approvalId = notifData.approvalId;
    const token = notifData.token;
    const action = e.action;
    e.waitUntil(
      (async () => {
        try {
          const res = await fetch(`/api/approvals/${encodeURIComponent(approvalId)}/resolve`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Approval-Token": token,
            },
            body: JSON.stringify({ action }),
          });
          if (res.ok) {
            return;
          }
        } catch {
          // 网络异常时降级打开审批页
        }
        await focusOrOpenUrl(rawUrl);
      })(),
    );
    return;
  }

  e.waitUntil(focusOrOpenUrl(rawUrl));
});
