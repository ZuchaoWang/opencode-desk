// OpenCode Desk service worker.
//
// Caches the application shell and its hashed assets at runtime. API responses
// are never cached: they carry the user's session and change on the server.
// Navigations are network-first so a new build replaces the shell; when the
// network is gone the cached shell still opens and the app shows its offline
// states.
const CACHE_NAME = "desk-shell-v1";

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)));
      await self.clients.claim();
    })(),
  );
});

function isCacheable(response) {
  return response.ok && (response.type === "basic" || response.type === "default");
}

async function networkFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const response = await fetch(request);
    if (isCacheable(response)) await cache.put(request, response.clone());
    return response;
  } catch {
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached !== undefined) return cached;
    if (request.mode === "navigate") {
      const shell = await cache.match(new URL("./", self.location.href).href);
      if (shell !== undefined) return shell;
    }
    throw new Error("offline and not cached");
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached !== undefined) return cached;
  const response = await fetch(request);
  if (isCacheable(response)) await cache.put(request, response.clone());
  return response;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // The API is authenticated and live; never serve it from a cache.
  if (url.pathname.includes("/api/") || url.pathname === "/api") return;

  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request));
    return;
  }

  // Hashed build assets are immutable; everything else revalidates first.
  if (url.pathname.includes("/assets/")) {
    event.respondWith(cacheFirst(request));
    return;
  }

  event.respondWith(networkFirst(request));
});
