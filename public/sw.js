const CACHE_NAME = 'zuoying-core-mobility-v6.4.1';
const TILE_CACHE = 'zuoying-tiles-v6.4';
const APP_SHELL = [
  './',
  './index.html',
  './styles.css',
  './js/static-engine.js',
  './js/map-engine.js',
  './js/app.js',
  './data/osm-network.json',
  './manifest.webmanifest',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME && k !== TILE_CACHE).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET') return;

  // 1. MapLibre CDN 與 Esri 底圖圖磚：Cache First，二次開圖極速 < 0.3 秒
  if (url.hostname === 'server.arcgisonline.com' || url.hostname === 'cdn.jsdelivr.net') {
    event.respondWith(
      caches.open(TILE_CACHE).then((cache) =>
        cache.match(event.request).then((cached) => {
          const net = fetch(event.request)
            .then((res) => {
              if (res && res.status === 200) cache.put(event.request, res.clone());
              return res;
            })
            .catch(() => cached);
          return cached || net;
        })
      )
    );
    return;
  }

  // 2. 大型靜態 GeoJSON 與圖示：Cache First + 背景更新
  if (url.origin === self.location.origin && (url.pathname.includes('/data/') || url.pathname.includes('/icons/'))) {
    event.respondWith(
      caches.match(event.request).then((cached) => {
        const net = fetch(event.request)
          .then((res) => {
            if (res && res.status === 200) {
              const clone = res.clone();
              caches.open(CACHE_NAME).then((c) => c.put(event.request, clone));
            }
            return res;
          })
          .catch(() => cached);
        return cached || net;
      })
    );
    return;
  }

  // 3. HTML / JS / CSS / API：Network First（離線時自動降級快取，確保新版上線立即生效）
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(event.request)
        .then((res) => {
          if (res && res.status === 200) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(event.request, clone));
          }
          return res;
        })
        .catch(() => caches.match(event.request))
    );
  }
});
