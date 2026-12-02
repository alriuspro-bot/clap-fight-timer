/* Saves every file on the phone on first load, so the app works with no internet.
   Bump CACHE on every release: the new files download in the background and are
   used on the next open. */
const CACHE = "cft-web-1.0";
const FILES = [
  "./", "index.html", "style.css", "app.js", "clap-worklet.js", "manifest.webmanifest",
  "icons/apple-touch-icon.png", "icons/icon-192.png", "icons/icon-512.png", "icons/icon-maskable.png", "icons/logo.png",
  "sounds/beep.wav", "sounds/bell_fight.wav", "sounds/bell_out.wav", "sounds/bell_rest.wav",
  "sounds/clap_warning.wav", "sounds/whistle.wav",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/* Saved copy first (instant, works offline); the page itself checks online for a newer copy. */
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return;
  if (req.mode === "navigate") {
    e.respondWith(
      fetch(req)
        .then((res) => { const copy = res.clone(); caches.open(CACHE).then((c) => c.put("index.html", copy)); return res; })
        .catch(() => caches.match("index.html"))
    );
    return;
  }
  e.respondWith(caches.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req)));
});
