const CACHE = "krikbuzz-static-v81";
const STATIC_ASSETS = [
  "/styles.css",
  "/app.js",
  "/cinematic-intro.js",
  "/cinematic-config.js",
  "/cinematic-audio.js",
  "/videos/cricket-intro-audio.mp3",
  "/scroll-video.js",
  "/glass-fracture.js",
  "/dashboard-reveal.js",
  "/images/stadium-night.jpg",
  "/images/cinematic-batter.svg",
  "/manifest.webmanifest",
  "/icon.svg"
];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(STATIC_ASSETS)));
  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
  );
  self.clients.claim();
});

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;

  if (url.pathname === "/api/matches" || /^\/api\/matches\/[^/]+\/balls$/.test(url.pathname)) {
    event.respondWith(
      fetch(request).then(response => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then(cache => cache.put(request, copy));
        }
        return response;
      }).catch(async () => (await caches.match(request)) || new Response(
        JSON.stringify({ error: "Offline; showing your last saved score when available." }),
        { status: 503, headers: { "Content-Type": "application/json" } }
      ))
    );
    return;
  }

  if (STATIC_ASSETS.includes(url.pathname) || url.pathname.startsWith("/_next/static/")) {
    event.respondWith(
      caches.match(request).then(cached => cached || fetch(request).then(response => {
        const copy = response.clone();
        caches.open(CACHE).then(cache => cache.put(request, copy));
        return response;
      }))
    );
  }
});
