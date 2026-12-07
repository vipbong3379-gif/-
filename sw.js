/* ==========================================================================
   매트릭 (Metric) — 서비스 워커
   - 앱 껍데기(셸)를 미리 캐시해 오프라인에서도 켜집니다.
   - 화면(HTML)은 네트워크 우선: 새로 배포하면 다시 열 때 바로 새 화면이 나옵니다.
   - 대화·할 일·API 키는 localStorage에 있으므로 SW가 건드리지 않습니다.
   ========================================================================== */
'use strict';

var CACHE = 'metric-shell-v6';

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
      // 브라우저 HTTP 캐시에 남은 옛 파일을 쓰지 않고 새로 받아 둡니다.
      return Promise.all(SHELL.map(function (url) {
        return cache.add(new Request(url, { cache: 'reload' })).catch(function () {});
      }));
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener('activate', function (ev) {
  ev.waitUntil(
    caches.keys().then(function (keys) {
      var stale = keys.filter(function (k) { return k !== CACHE; });
      return Promise.all(stale.map(function (k) { return caches.delete(k); })).then(function () {
        return stale.length;
      });
    }).then(function (removed) {
      return self.clients.claim().then(function () {
        // 예전 버전을 쓰던 화면이 있으면 한 번만 새로 열어 새 버전을 보여 줍니다.
        // (처음 설치할 때는 지운 캐시가 없으므로 새로고침하지 않습니다.)
        if (!removed) return;
        return self.clients.matchAll({ type: 'window' }).then(function (list) {
          return Promise.all(list.map(function (client) {
            try { return client.navigate(client.url).catch(function () {}); }
            catch (e) { return null; }
          }));
        });
      });
    })
  );
});

function cachePut(req, res) {
  if (!res || !res.ok) return res;
  var copy = res.clone();
  caches.open(CACHE).then(function (cache) { cache.put(req, copy); });
  return res;
}

self.addEventListener('fetch', function (ev) {
  var req = ev.request;
  if (req.method !== 'GET') return;

  var url = new URL(req.url);

  // Gemini API는 절대 캐시하지 않습니다.
  if (url.hostname === 'generativelanguage.googleapis.com') return;

  if (url.origin === self.location.origin) {
    // 화면: 네트워크 우선 (새 배포가 있으면 바로 보임), 오프라인이면 캐시
    if (req.mode === 'navigate') {
      ev.respondWith(
        fetch(req).then(function (res) {
          if (res && res.ok) {
            var copy = res.clone();
            caches.open(CACHE).then(function (cache) { cache.put('./index.html', copy); });
          }
          return res;
        }).catch(function () {
          return caches.match('./index.html', { ignoreSearch: true }).then(function (cached) {
            return cached || Response.error();
          });
        })
      );
      return;
    }

    // 같은 출처의 앱 자원: 캐시 우선, 없으면 네트워크
    ev.respondWith(
      caches.match(req, { ignoreSearch: true }).then(function (cached) {
        if (cached) return cached;
        return fetch(req).then(function (res) {
          return cachePut(req, res);
        }).catch(function () {
          return caches.match('./index.html', { ignoreSearch: true }).then(function (shell) {
            return shell || Response.error();
          });
        });
      })
    );
    return;
  }

  // 외부 자원(아이콘 CDN 등): 네트워크 우선, 실패 시 캐시
  ev.respondWith(
    fetch(req).then(function (res) {
      return cachePut(req, res);
    }).catch(function () {
      return caches.match(req);
    })
  );
});
