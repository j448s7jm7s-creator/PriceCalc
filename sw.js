// The release builder inserts the immutable asset paths and their SHA-256 digests.
const release = /* PRICECALC_RELEASE */ null;
const scope = new URL(self.registration.scope);
const cachePrefix = 'pricecalc-release:' + encodeURIComponent(scope.href) + ':';
const cacheName = cachePrefix + release.id;
const entry = new URL('index.html', scope).href;
const releases = new URL('releases/', scope).href;
const assets = new Map(release.assets.map(({path, sha256}) => [new URL(path, scope).href, sha256]));

async function verifiedResponse(url, expected) {
  const response = await fetch(url, {cache: 'reload', credentials: 'same-origin', redirect: 'error'});
  if (!response.ok) throw new Error('PriceCalc release resource unavailable: ' + url);
  const bytes = await response.clone().arrayBuffer();
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const actual = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
  if (actual !== expected) throw new Error('PriceCalc release resource checksum mismatch: ' + url);
  return response;
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const files = await Promise.all([...assets].map(async ([url, hash]) => [url, await verifiedResponse(url, hash)]));
    const cache = await caches.open(cacheName);
    try {
      await Promise.all(files.map(([url, response]) => cache.put(url, response)));
    } catch (error) {
      await caches.delete(cacheName);
      throw error;
    }
  })());
});

self.addEventListener('message', event => {
  if (event.data?.type === 'PRICECALC_ACTIVATE_RELEASE') event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    await self.clients.claim();
    const older = (await caches.keys()).filter(key => key.startsWith(cachePrefix) && key !== cacheName);
    await Promise.all(older.slice(0, -2).map(key => caches.delete(key)));
  })());
});

async function releaseResource(url, hash) {
  const cache = await caches.open(cacheName);
  const stored = await cache.match(url);
  if (stored) return stored;
  try {
    const response = await verifiedResponse(url, hash);
    await cache.put(url, response.clone());
    return response;
  } catch {
    return new Response('PriceCalc release unavailable', {status: 503});
  }
}

async function olderResource(url) {
  const folder = url.slice(releases.length).split('/')[0];
  const stored = await caches.match(url, {cacheName: cachePrefix + folder});
  return stored ?? new Response('PriceCalc release unavailable', {status: 503});
}

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== scope.origin) return;
  if (event.request.mode === 'navigate' && (url.pathname === scope.pathname || url.pathname === new URL(entry).pathname)) {
    event.respondWith(releaseResource(entry, assets.get(entry)));
  } else if (assets.has(url.href)) {
    event.respondWith(releaseResource(url.href, assets.get(url.href)));
  } else if (url.href.startsWith(releases)) {
    event.respondWith(olderResource(url.href));
  } else if (url.href.startsWith(scope.href)) {
    // Serve still-open tabs from the previous, unversioned preview until they reload.
    event.respondWith((async () =>
      await caches.match(event.request, {cacheName: 'pricecalc-shell-v12'}) ?? fetch(event.request)
    )());
  }
});
