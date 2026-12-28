/* songfetch service worker (hand-written, Phase 4).
 *
 * Strategy:
 * - Versioned app-shell cache. Bump CACHE_VERSION when the shell changes;
 *   old caches are deleted on activate, and skipWaiting + clients.claim
 *   mean a new worker takes over immediately instead of stranding users
 *   on an old shell (the page reloads once on controllerchange).
 * - Install precaches the shell: index.html plus every same-origin asset
 *   it references (the hashed JS/CSS bundle), the manifest, icons and
 *   self-hosted fonts, so the very first visit is enough to open offline.
 * - Navigations: network-first, falling back to the cached index.html
 *   when the home PC is unreachable.
 * - Hashed static assets (/assets/*, /fonts/*, /icons/*, favicon):
 *   cache-first (they are immutable per build / per file name).
 * - /api/* is NEVER cached: API responses must be honest, so the app can
 *   tell "server unreachable" apart from "signed out". Audio streams and
 *   covers are /api/* too; offline playback uses IndexedDB blobs instead.
 */
const CACHE_VERSION = "v1";
const SHELL_CACHE = `songfetch-shell-${CACHE_VERSION}`;

const PRECACHE = [
  "/",
  "/index.html",
  "/manifest.webmanifest",
  "/favicon.png",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
  "/icons/apple-touch-icon.png",
  "/fonts/dm-sans-latin.woff2",
  "/fonts/dm-sans-latin-ext.woff2",
  "/fonts/manrope-latin.woff2",
  "/fonts/manrope-latin-ext.woff2",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      // Discover the hashed bundle files referenced by index.html; they
      // change every build, so they cannot be hard-coded here.
      const urls = new Set(PRECACHE);
      try {
        const index = await fetch("/index.html", { cache: "no-cache" });
        if (index.ok) {
          const html = await index.clone().text();
          await cache.put("/index.html", index);
          for (const match of html.matchAll(/(?:src|href)="(\/[^"]+)"/g)) {
            urls.add(match[1]);
          }
        }
      } catch {
        // Offline during install: fall back to the static list below.
      }
      await Promise.allSettled([...urls].map((url) => cache.add(url)));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith("songfetch-") && key !== SHELL_CACHE)
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    void self.skipWaiting();
  }
});

function isStaticAsset(url) {
  return (
    url.pathname.startsWith("/assets/") ||
    url.pathname.startsWith("/fonts/") ||
    url.pathname.startsWith("/icons/") ||
    url.pathname === "/favicon.png" ||
    url.pathname === "/manifest.webmanifest"
  );
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Never cache the API: honest offline detection depends on it.
  if (url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const fresh = await fetch(request);
          const cache = await caches.open(SHELL_CACHE);
          void cache.put("/index.html", fresh.clone());
          return fresh;
        } catch {
          const cached = await caches.match("/index.html");
          if (cached) return cached;
          throw new Error("offline and no cached shell");
        }
      })(),
    );
    return;
  }

  if (isStaticAsset(url)) {
    event.respondWith(
      (async () => {
        const cached = await caches.match(request);
        if (cached) return cached;
        const fresh = await fetch(request);
        if (fresh.ok) {
          const cache = await caches.open(SHELL_CACHE);
          void cache.put(request, fresh.clone());
        }
        return fresh;
      })(),
    );
  }
});
