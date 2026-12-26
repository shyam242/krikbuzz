const STATIC_CACHE = "krikbuzz-static-v100";
const SCORECARD_CACHE = "krikbuzz-scorecards-v1";
const STATIC_ASSETS = [
  "/styles.css",
  "/app.js",
  "/cinematic-intro.js",
  "/cinematic-config.js",
  "/cinematic-audio.js",
  "/videos/cricket-intro-audio.mp3",
  "/videos/cinematic-poster.webp",
  "/scroll-video.js",
  "/glass-fracture.js",
  "/dashboard-reveal.js",
  "/images/stadium-night.jpg",
  "/images/cinematic-batter.svg",
  "/manifest.webmanifest",
  "/icon.svg",
  "/icons/icon-192.png",
  "/icons/icon-512.png"
];

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(STATIC_CACHE);
    await cache.addAll(STATIC_ASSETS);
    await cache.add("/");
  })());
  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys
      .filter(key =>
        (key.startsWith("krikbuzz-static-") && key !== STATIC_CACHE) ||
        (key.startsWith("krikbuzz-scorecards-") && key !== SCORECARD_CACHE)
      )
      .map(key => caches.delete(key))))
  );
  self.clients.claim();
});

self.addEventListener("message", event => {
  const message = event.data;
  if (message?.type !== "cache-scorecard") return;
  const { matchId, scorecard } = message;
  if (typeof matchId !== "string" || !/^[a-z0-9-]{1,80}$/i.test(matchId) ||
      scorecard?.match?.id !== matchId || !Array.isArray(scorecard.balls)) return;

  event.waitUntil(caches.open(SCORECARD_CACHE).then(cache => {
    const request = new Request(`/api/matches/${encodeURIComponent(matchId)}/scorecard`);
    const response = new Response(JSON.stringify(scorecard), {
      headers: { "Content-Type": "application/json" }
    });
    return cache.put(request, response);
  }));
});

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(STATIC_CACHE);
          await cache.put("/", response.clone());
        }
        return response;
      } catch {
        return (await caches.match("/")) || new Response(
          "You are offline and this page has not been saved yet.",
          { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } }
        );
      }
    })());
    return;
  }

  if (url.pathname === "/api/matches" || /^\/api\/matches\/[^/]+\/balls$/.test(url.pathname)) {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(STATIC_CACHE);
          await cache.put(request, response.clone());
        }
        return response;
      } catch {
        return (await caches.match(request)) || new Response(
          JSON.stringify({ error: "Offline; showing your last saved score when available." }),
          { status: 503, headers: { "Content-Type": "application/json" } }
        );
      }
    })());
    return;
  }

  if (/^\/api\/matches\/[^/]+\/scorecard$/.test(url.pathname)) {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(SCORECARD_CACHE);
          await cache.put(request, response.clone());
        }
        return response;
      } catch {
        return (await caches.match(request)) || new Response(
          JSON.stringify({ error: "Offline; no saved scorecard is available." }),
          { status: 503, headers: { "Content-Type": "application/json" } }
        );
      }
    })());
    return;
  }

  if (STATIC_ASSETS.includes(url.pathname) || url.pathname.startsWith("/_next/static/")) {
    event.respondWith((async () => {
      const cached = await caches.match(request) ||
        (!url.search ? await caches.match(url.pathname) : null);
      if (cached) return cached;
      const response = await fetch(request);
      if (response.ok) {
        const cache = await caches.open(STATIC_CACHE);
        await cache.put(request, response.clone());
      }
      return response;
    })());
  }
});

self.addEventListener("push", event => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (error) {
    console.warn("Ignoring malformed push notification:", error.message);
  }
  const matchId = typeof payload.matchId === "string" ? payload.matchId : "";
  const url = matchId
    ? `/?matchId=${encodeURIComponent(matchId)}#live-match`
    : "/#live-match";
  event.waitUntil(self.registration.showNotification(payload.title || "Wicket!", {
    body: payload.body || "A wicket has fallen in the live match.",
    icon: "/icon.svg",
    badge: "/icon.svg",
    tag: payload.tag || `wicket-${matchId}-${payload.seq || Date.now()}`,
    data: { url }
  }));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil((async () => {
    const target = new URL(event.notification.data?.url || "/#live-match", self.location.origin);
    if (target.origin !== self.location.origin) return;
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const existing = windows.find(client => "focus" in client);
    if (existing) {
      await existing.navigate(target.href);
      return existing.focus();
    }
    return self.clients.openWindow(target.href);
  })());
});
