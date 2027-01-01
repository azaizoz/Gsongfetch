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
 * - Navigations: CACHE-FIRST. The cached shell renders immediately and
 *   is revalidated in the background, so a home PC that accepts
 *   connections but never answers (Tailscale up, PC asleep) can never
 *   hang the first screen. Network-first here was the >30s airplane-
 *   mode hang: the navigation fetch simply never settled.
 * - Hashed static assets (/assets/*, /fonts/*, /icons/*, favicon):
 *   cache-first (they are immutable per build / per file name).
 * - EVERY network request this worker makes has a short timeout
 *   (fetchWithTimeout below): install, revalidation, asset fill.
 * - /api/* is NEVER intercepted or cached: API responses must be honest,
 *   so the app can tell "server unreachable" apart from "signed out".
 *   The page bounds those requests itself with AbortController
 *   timeouts (web/src/api.ts). Audio streams and covers are /api/*
 *   too, so Range playback is untouched; offline playback uses
 *   IndexedDB blobs instead.
 */
const CACHE_VERSION = "v14";
const SHELL_CACHE = `songfetch-shell-${CACHE_VERSION}`;

const PRECACHE = [
  "/",
  "/index.html",
  "/manifest.webmanifest",
  "/favicon.png",
  "/eq-worklet.js",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
  "/icons/apple-touch-icon.png",
  "/fonts/dm-sans-latin.woff2",
  "/fonts/dm-sans-latin-ext.woff2",
  "/fonts/manrope-latin.woff2",
  "/fonts/manrope-latin-ext.woff2",
];

/** fetch() that always settles: aborts after `timeoutMs`. */
async function fetchWithTimeout(request, timeoutMs, init = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(request, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      // Discover the hashed bundle files referenced by index.html; they
      // change every build, so they cannot be hard-coded here.
      const urls = new Set(PRECACHE);
      try {
        const index = await fetchWithTimeout("/index.html", 5000, {
          cache: "no-cache",
        });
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
      await Promise.allSettled(
        [...urls].map(async (url) => {
          const response = await fetchWithTimeout(url, 5000);
          if (response.ok) await cache.put(url, response);
        }),
      );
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

// A tap on a "downloads paused" notification brings the app forward.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const [open] = await self.clients.matchAll({ type: "window" });
      if (open) await open.focus();
      else await self.clients.openWindow("/");
    })(),
  );
});

function isStaticAsset(url) {
  return (
    url.pathname.startsWith("/assets/") ||
    url.pathname.startsWith("/fonts/") ||
    url.pathname.startsWith("/icons/") ||
    url.pathname === "/favicon.png" ||
    url.pathname === "/eq-worklet.js" ||
    url.pathname === "/manifest.webmanifest"
  );
}

const OFFLINE_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>songfetch</title></head>
<body style="margin:0;background:#101110;color:#f3f5ee;font-family:system-ui,sans-serif">
<main style="max-width:26rem;margin:18vh auto;padding:1.5rem">
<h1 style="font-size:1.4rem">songfetch.</h1>
<p>Your home PC is unreachable and this device has no cached copy of the
app yet. Open songfetch once while your home PC is reachable, then it
will open instantly offline with your saved music.</p>
</main></body></html>`;

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Never intercept the API: honest offline detection depends on it,
  // and the page applies its own timeouts to those requests.
  if (url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        const cache = await caches.open(SHELL_CACHE);
        const cached = await cache.match("/index.html");
        // Background revalidation, bounded at 3s: refreshes the shell
        // for next time without ever blocking this open.
        const revalidate = fetchWithTimeout(request, 3000)
          .then(async (fresh) => {
            if (fresh.ok) await cache.put("/index.html", fresh.clone());
            return fresh;
          })
          .catch(() => null);
        if (cached) {
          event.waitUntil(revalidate);
          return cached;
        }
        // No cached shell yet: network, but bounded — never hang.
        const fresh = await revalidate;
        if (fresh) return fresh;
        return new Response(OFFLINE_HTML, {
          status: 503,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      })(),
    );
    return;
  }

  if (isStaticAsset(url)) {
    event.respondWith(
      (async () => {
        const cached = await caches.match(request);
        if (cached) return cached;
        const fresh = await fetchWithTimeout(request, 5000);
        if (fresh.ok) {
          const cache = await caches.open(SHELL_CACHE);
          void cache.put(request, fresh.clone());
        }
        return fresh;
      })(),
    );
  }
});
