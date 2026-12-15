const CACHE_NAME = 'soundslide-v2';
const BASE_URL = new URL('./', self.location.href);
const BASE_PATH = BASE_URL.pathname;
const INDEX_SHELL_URL = new URL('./', BASE_URL).href;
const INDEX_HTML_URL = new URL('./index.html', BASE_URL).href;
const PRECACHE_URLS = [
  INDEX_SHELL_URL,
  INDEX_HTML_URL,
  new URL('./manifest.webmanifest', BASE_URL).href,
  new URL('./icon.svg', BASE_URL).href,
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

function shouldCacheRequest(request, url) {
  if (request.method !== 'GET') return false;
  if (url.origin !== self.location.origin) return false;
  if (!url.pathname.startsWith(BASE_PATH)) return false;
  const relPath = url.pathname.slice(BASE_PATH.length);
  if (relPath.startsWith('assets/')) return true;
  if (relPath.startsWith('audio/')) return true;
  return /\.(?:js|css|svg|png|jpg|jpeg|webp|gif|woff2?|mp3|webmanifest)$/i.test(relPath);
}

function cacheResponse(request, response) {
  if (!response || !response.ok || response.status !== 200) return;
  const copy = response.clone();
  caches
    .open(CACHE_NAME)
    .then((cache) => cache.put(request, copy))
    .catch(() => {});
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      caches
        .match(INDEX_SHELL_URL)
        .then((cached) => {
          if (cached) return cached;
          return fetch(request)
            .then((response) => {
              if (response && response.ok) {
                const copy = response.clone();
                caches
                  .open(CACHE_NAME)
                  .then((cache) => cache.put(INDEX_SHELL_URL, copy))
                  .catch(() => {});
              }
              return response;
            })
            .catch(() => caches.match(INDEX_HTML_URL));
        }),
    );
    return;
  }

  if (!shouldCacheRequest(request, url)) return;

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        cacheResponse(request, response);
        return response;
      });
    }),
  );
});
