// Service worker: kabuk dosyalarini onbellege alir.
// Amac: ana ekrana eklendiginde tam ekran acilmasi ve ag yokken kabugun gelmesi.
// Yayin akislari onbellege ALINMAZ (buyuk ve telifli icerik).

const CACHE = "arik-tv-shell-v2";
const SHELL = ["./", "./index.html", "./app.js", "./manifest.json"];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  // Baska kaynaklara giden istekler (akislar, katalog, CDN) hicbir zaman onbellege girmez.
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    caches.match(request).then(hit =>
      hit || fetch(request).then(response => {
        if (response.ok && response.type === "basic") {
          const copy = response.clone();
          caches.open(CACHE).then(cache => cache.put(request, copy));
        }
        return response;
      }).catch(() => caches.match("./index.html"))
    )
  );
});
