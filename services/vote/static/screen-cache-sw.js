/* Only explicit, complete downloads are stored. Never cache API, identity or
 * control traffic, and never cache a media element's partial network response. */
const SCREEN_CACHE = 'dankou-screen-assets-v1';
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

async function localAsset(request, clientId) {
  const client = clientId ? await self.clients.get(clientId) : null;
  // A projector's persistent pack must not pin old cues or artwork in a phone,
  // admin, or rehearsal tab sharing this origin.
  if (!client || !/^\/(?:screen(?:\.html)?|s\/[^/]+\/screen)\/?$/.test(new URL(client.url).pathname)) return fetch(request);
  const url = new URL(request.url); url.search = ''; url.hash = '';
  const cache = await caches.open(SCREEN_CACHE);
  const response = await cache.match(url.href);
  if (!response || response.headers.get('X-Dankou-Complete') !== '1') return fetch(request);
  const range = request.headers.get('Range');
  if (!range) return response;
  const blob = await response.blob(), size = blob.size;
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  let start, end;
  if (match && (match[1] || match[2])) {
    start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
    end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= size || end < start) {
    return new Response(null, {status: 416, headers: {'Content-Range': 'bytes */' + size}});
  }
  const headers = new Headers(response.headers);
  headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
  headers.set('Content-Length', String(end - start + 1)); headers.set('Accept-Ranges', 'bytes');
  return new Response(blob.slice(start, end + 1, blob.type), {status: 206, headers});
}
self.addEventListener('fetch', event => {
  const {request} = event, url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin ||
      !/^\/(?:assets|media)\//.test(url.pathname) || request.headers.get('X-Dankou-Precache') === '1') return;
  event.respondWith(localAsset(request, event.clientId));
});
