/* ==========================================================================
   매트릭 (Metric) — 서비스 워커
   - 앱 껍데기(셸)를 미리 캐시해 오프라인에서도 켜집니다.
   - 대화·할 일·API 키는 localStorage에 있으므로 SW가 건드리지 않습니다.
   ========================================================================== */
'use strict';

var CACHE = 'metric-shell-v1';

var SHELL = [
  './',
  './index.html',
  './manifest.json',
  './styles.css',
  './app.js',
  './knowledge.js',
  './gemini.js',
  './demo.js',
  './orb.js',
  './icon.svg',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png'
];

self.addEventListener('install', function (ev) {
  ev.waitUntil(
    caches.open(CACHE).then(function (cache) {
      return cache.addAll(SHELL).catch(function () {
        // 하나가 실패해도 나머지는 캐시합니다.
        return Promise.all(SHELL.map(function (url) {
          return cache.add(url).catch(function () {});
        }));
      });
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener('activate', function (ev) {
  ev.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) {
        return caches.delete(k);
      }));
    }).then(function () {
      return self.clients.claim();
    })
  );
});

self.addEventListener('fetch', function (ev) {
  var req = ev.request;
  if (req.method !== 'GET') return;

  var url = new URL(req.url);

  // Gemini API는 절대 캐시하지 않습니다.
  if (url.hostname === 'generativelanguage.googleapis.com') return;

  // 같은 출처의 앱 자원: 캐시 우선, 없으면 네트워크
  if (url.origin === self.location.origin) {
    ev.respondWith(
      caches.match(req, { ignoreSearch: true }).then(function (cached) {
        if (cached) return cached;
        return fetch(req).then(function (res) {
          if (res && res.ok) {
            var copy = res.clone();
            caches.open(CACHE).then(function (cache) { cache.put(req, copy); });
          }
          return res;
        }).catch(function () {
          // 오프라인이고 캐시에도 없으면 앱 셸로 돌려줍니다.
          if (req.mode === 'navigate') {
            return caches.match('./index.html');
          }
          return Response.error();
        });
      })
    );
    return;
  }

  // 외부 자원(아이콘 CDN 등): 네트워크 우선, 실패 시 캐시
  ev.respondWith(
    fetch(req).then(function (res) {
      if (res && res.ok) {
        var copy = res.clone();
        caches.open(CACHE).then(function (cache) { cache.put(req, copy); });
      }
      return res;
    }).catch(function () {
      return caches.match(req);
    })
  );
});
