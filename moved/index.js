// Forwards kid.cowneck.com to king.cowneck.com. A plain redirect would lose players' saved games, which browsers
// keep per address, and would never reach anyone who has the offline copy installed. So pages here hand the saved
// data over in the link (src/ui/moved.ts picks it up), and /sw.js replaces the old offline copy.

export const NEW_ORIGIN = 'https://king.cowneck.com';

const page = (origin) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="strict-origin-when-cross-origin">
<title>King of Cowneck</title>
<link rel="canonical" href="${origin}/">
<meta property="og:title" content="King of Cowneck">
<meta property="og:url" content="${origin}/">
<meta property="og:image" content="${origin}/og-image.png">
<meta name="twitter:card" content="summary_large_image">
<noscript><meta http-equiv="refresh" content="0;url=${origin}/"></noscript>
</head>
<body>
<p><a href="${origin}/">King of Cowneck</a></p>
<script>
(function () {
  var to = '${origin}' + location.pathname + location.search;
  var hash = location.hash;
  try {
    var data = {};
    var any = false;
    for (var i = 0; i < localStorage.length; i++) {
      var key = localStorage.key(i);
      if (key.indexOf('kid.') === 0) { data[key] = localStorage.getItem(key); any = true; }
    }
    if (any) hash = '#moved=' + encodeURIComponent(JSON.stringify({ hash: location.hash, data: data }));
  } catch (e) {}
  location.replace(to + hash);
})();
</script>
</body>
</html>
`;

// No fetch handler, so once this takes over, every page load reaches the forwarding page.
const SERVICE_WORKER = `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const key of await caches.keys()) await caches.delete(key);
    await self.clients.claim();
    for (const client of await self.clients.matchAll({ type: 'window' })) client.navigate(client.url).catch(() => {});
  })());
});
`;

export function respond(request, origin = NEW_ORIGIN) {
  const url = new URL(request.url);
  if (url.pathname === '/sw.js') {
    return new Response(SERVICE_WORKER, {
      headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' },
    });
  }
  if (url.pathname === '/' || url.pathname === '/index.html') {
    return new Response(page(origin), {
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' },
    });
  }
  return Response.redirect(origin + url.pathname + url.search, 301);
}

export default { fetch: (request) => respond(request) };
