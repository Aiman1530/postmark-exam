const CACHE_NAME = "postmark-shell-v2";
const SHELL_URLS = ["/", "/register", "/editor", "/laboratory", "/margins", "/journal", "/index.html", "/manifest.webmanifest"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_URLS).catch(() => null))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== CACHE_NAME)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Never cache SSE streams or auth mutations
  if (url.pathname.endsWith("/feed") || url.pathname === "/metrics") return;

  if (url.pathname.startsWith("/api/")) {
    // Network-first for API reads with cache fallback for offline reload
    event.respondWith(
      fetch(request)
        .then((resp) => {
          if (resp.ok) {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then((c) => c.put(request, copy)).catch(() => null);
          }
          return resp;
        })
        .catch(() => caches.match(request)),
    );
    return;
  }

  // SPA navigation / static assets: cache-first with background refresh
  event.respondWith(
    caches.match(request).then((cached) => {
      const net = fetch(request)
        .then((resp) => {
          if (resp.ok) {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then((c) => c.put(request, copy)).catch(() => null);
          }
          return resp;
        })
        .catch(() => cached || caches.match("/index.html"));
      return cached || net;
    }),
  );
});
