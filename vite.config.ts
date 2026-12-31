import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

/** Emits `dist/sw.js` precaching the exact hashed Vite bundle so the PWA works offline and on flaky networks. */
function offlineServiceWorker(): Plugin {
  return {
    name: 'kid-offline-sw',
    apply: 'build',
    generateBundle(_, bundle) {
      const entryFiles = ['./', './index.html', './manifest.webmanifest'];
      const staticFiles = [...entryFiles, './favicon.svg', './icon-192.png', './icon-512.png', './icon-maskable-192.png', './icon-maskable-512.png', './apple-touch-icon.png'];
      const builtFiles = Object.keys(bundle)
        .filter((f) => f !== 'sw.js')
        .sort()
        .map((f) => `./${f}`);
      const assets = [...new Set([...staticFiles, ...builtFiles])];
      // Hash both asset list and actual emitted contents so unhashed file edits also rotate the cache.
      const hash = createHash('sha256');
      hash.update(assets.join('\n'));
      for (const fileName of Object.keys(bundle).sort()) {
        if (fileName === 'sw.js') continue;
        const item = bundle[fileName];
        hash.update(fileName);
        hash.update(item.type === 'chunk' ? item.code : item.source);
      }
      const version = hash.digest('hex').slice(0, 10);
      const cacheName = `kid-${version}`;
      const source = `// Auto-generated offline service worker (${cacheName})
const CACHE = ${JSON.stringify(cacheName)};
const ENTRY_ASSETS = ${JSON.stringify(entryFiles)};
const ASSETS = ${JSON.stringify(assets)};

const isHtmlAsset = (asset) => asset === './' || asset === './index.html';

const isValidAppHtml = async (res) => {
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (!res.ok || res.type !== 'basic' || !ct.includes('text/html')) return false;
  try {
    const html = await res.clone().text();
    return html.includes('id="app"');
  } catch {
    return false;
  }
};

const isValidNonHtmlAsset = (res) => {
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  return res.ok && res.type === 'basic' && !ct.includes('text/html');
};

// Safari/iOS rejects navigate responses that carry the redirected flag; unwrap if needed.
const unwrapRedirect = async (res) =>
  res.redirected
    ? new Response(await res.arrayBuffer(), { status: res.status, statusText: res.statusText, headers: res.headers })
    : res;

async function precacheAll() {
  const cache = await caches.open(CACHE);
  const entrySet = new Set(ENTRY_ASSETS);
  await Promise.all(
    ASSETS.map(async (asset) => {
      const url = new URL(asset, self.registration.scope);
      // Bypass browser HTTP cache for unhashed entry points so index.html always matches new hashed chunks.
      const req = new Request(url, { cache: entrySet.has(asset) ? 'reload' : 'default' });
      const res = await fetch(req);
      if (isHtmlAsset(asset)) {
        if (!(await isValidAppHtml(res))) {
          throw new Error('Invalid app shell HTML for ' + asset);
        }
      } else if (!isValidNonHtmlAsset(res)) {
        throw new Error('Invalid asset response for ' + asset + ' (' + res.status + ')');
      }
      await cache.put(url, await unwrapRedirect(res));
    }),
  );
}

self.addEventListener('install', (e) => {
  e.waitUntil(
    precacheAll().then(async () => {
      // On first install (no active SW yet), activate immediately so offline works on the very first visit.
      // When updating an active SW, stay waiting until the user clicks Reload so the active cache stays intact.
      if (!self.registration.active) await self.skipWaiting();
    }),
  );
});

self.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'SKIP_WAITING') {
    void self.skipWaiting();
  }
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('kid-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Never intercept API, WebSocket upgrade, or the service worker script itself.
  if (url.pathname.includes('/api/') || url.pathname.includes('/rooms/') || url.pathname.endsWith('/sw.js')) return;
  // The privacy policy and map credits are their own pages, not the game.
  if (url.pathname.endsWith('/privacy.html') || url.pathname.endsWith('/credits.html')) return;

  if (req.mode === 'navigate') {
    const appShell = new URL('./index.html', self.registration.scope);
    e.respondWith(
      caches.open(CACHE).then(async (cache) => {
        // Cache-first navigation: instant 0ms launch offline, on lie-fi, and behind captive portals.
        // Updates arrive atomically when a new sw.js precaches the matching index.html + hashed assets.
        const cached = await cache.match(appShell, { ignoreVary: true });
        if (cached) return cached;
        try {
          const res = await fetch(req);
          if (await isValidAppHtml(res)) {
            const clean = await unwrapRedirect(res);
            void cache.put(appShell, clean.clone());
            return clean;
          }
          return (await caches.match(appShell, { ignoreVary: true })) || res;
        } catch {
          return (
            (await caches.match(appShell, { ignoreVary: true })) ||
            new Response('Offline', { status: 503, statusText: 'Offline' })
          );
        }
      }),
    );
    return;
  }

  e.respondWith(
    caches.open(CACHE).then(async (cache) => {
      // ignoreVary prevents false cache misses when hosts send Vary: Origin on ES module/worker chunks.
      const hit =
        (await cache.match(req, { ignoreVary: true })) ||
        (await caches.match(req, { ignoreVary: true })) ||
        (await cache.match(req, { ignoreSearch: true, ignoreVary: true }));
      if (hit) return hit;
      try {
        const res = await fetch(req);
        if (isValidNonHtmlAsset(res)) {
          void cache.put(req, res.clone());
        }
        return res;
      } catch {
        return new Response('Offline', { status: 503, statusText: 'Offline' });
      }
    }),
  );
});
`;
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

// Relative base so the build works on GitHub Pages under any path.
export default defineConfig({
  base: './',
  define: { __APP_VERSION__: JSON.stringify(JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version) },
  resolve: { alias: { 'firebase/analytics': fileURLToPath(new URL('./src/stubs/firebase-analytics.ts', import.meta.url)) } },
  plugins: [offlineServiceWorker()],
});
