import { createHash } from 'node:crypto';
import { defineConfig, type Plugin } from 'vite';

/** Emits `dist/sw.js` precaching the exact hashed Vite bundle so the PWA works offline. */
function offlineServiceWorker(): Plugin {
  return {
    name: 'kid-offline-sw',
    apply: 'build',
    generateBundle(_, bundle) {
      const staticFiles = ['./', './index.html', './manifest.webmanifest', './favicon.svg', './icon-192.png', './icon-512.png', './apple-touch-icon.png'];
      const builtFiles = Object.keys(bundle)
        .filter((f) => f !== 'sw.js')
        .sort()
        .map((f) => `./${f}`);
      const assets = [...new Set([...staticFiles, ...builtFiles])];
      const version = createHash('sha256').update(assets.join('\n')).digest('hex').slice(0, 10);
      const cacheName = `kid-${version}`;
      const source = `// Auto-generated offline service worker (${cacheName})
const CACHE = ${JSON.stringify(cacheName)};
const ASSETS = ${JSON.stringify(assets)};

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('kid-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Never intercept API or WebSocket upgrade endpoints.
  if (url.pathname.includes('/api/') || url.pathname.includes('/rooms/')) return;
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put('./index.html', copy));
          }
          return res;
        })
        .catch(() => caches.match('./index.html')),
    );
    return;
  }
  e.respondWith(
    caches.match(req).then(
      (hit) =>
        hit ||
        fetch(req).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
          }
          return res;
        }),
    ),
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
  plugins: [offlineServiceWorker()],
});
