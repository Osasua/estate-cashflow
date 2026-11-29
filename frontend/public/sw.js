/* Ferrano Court Portal — app-shell service worker.
 *
 * Caching policy:
 *  - app shell ('/', manifest, icons): precached at install TOGETHER WITH the
 *    exact hashed JS/CSS bundles that shell references (see install handler);
 *    navigations are network-first with cached fallback so the app OPENS with
 *    no connection and still picks up deploys;
 *  - hashed static assets (js/css/images): stale-while-revalidate;
 *  - /api/* : NEVER cached — financial data must always be live; the app's
 *    own offline write-queue handles mutations made without connectivity.
 *
 * v4: install now also precaches the asset URLs referenced by the cached
 * shell. v3 precached only '/' itself, so a navigation served from the
 * fallback (network hiccup — e.g. pressing Back on a flaky connection) could
 * receive an OLD index.html whose hashed bundles were neither in the cache
 * nor still hosted (Vercel prunes superseded deploys). The module script then
 * 404s silently and the page renders a blank, coloured screen. Pinning shell
 * and its assets atomically at install closes that hole.
 */
const CACHE = 'fcp-shell-v4';
const SHELL = ['/', '/manifest.webmanifest', '/favicon.png', '/icon-192.png', '/ferrano-logo.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then(async (c) => {
        await c.addAll(SHELL);
        // Pin the exact bundles the cached shell references, so the shell and
        // its assets can never drift apart across deploys.
        try {
          const html = await (await fetch('/', { cache: 'no-store' })).text();
          const re = /(?:src|href)="(\/assets\/[^"]+)"/g;
          const urls = [];
          let m;
          while ((m = re.exec(html))) urls.push(m[1]);
          if (urls.length) await c.addAll(urls);
        } catch {
          /* shell-only cache still opens the app offline; assets fill in later */
        }
      })
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;                  // never intercept writes/replays
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;  // no third-party caching
  if (url.pathname.startsWith('/api/')) return;     // money data: network only
  if (url.pathname.startsWith('/videos/')) return;  // media streams: never cache

  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then((res) => {
          // Cache ONLY healthy responses — caching a 404/500 shell (e.g. a
          // reload landing mid-deploy) would poison every later load.
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then(async (c) => {
              await c.put('/', copy);
              // Re-pin the bundles this new shell references so the offline
              // fallback always holds a matching shell+assets pair.
              try {
                const html = await copy.clone().text();
                const re = /(?:src|href)="(\/assets\/[^"]+)"/g;
                const urls = [];
                let m;
                while ((m = re.exec(html))) urls.push(m[1]);
                if (urls.length) await c.addAll(urls);
              } catch { /* next visit will pin them */ }
            });
          }
          return res;
        })
        .catch(() => caches.match('/'))
    );
    return;
  }

  e.respondWith(
    caches.match(req).then((cached) => {
      const refresh = fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => cached);
      return cached || refresh;
    })
  );
});
