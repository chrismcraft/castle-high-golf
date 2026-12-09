// Offline cache for Castle High Golf scoring. Bump VERSION when files change.
const VERSION = "ch-golf-v23";
const FILES = ["./", "index.html", "manifest.webmanifest", "icon-180.png", "icon-192.png", "icon-512.png", "vendor/anthropic-sdk-1.8.0.js", "handicap.js", "player.js"];
self.addEventListener("install", e => { e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))));
  self.clients.claim();
});
// Only this app's own files are cached. Sync with the home server and Claude scans always go to the
// network, so the app never mistakes an old saved copy for the server's current data.
// Network first so updates show up, but give up after a few seconds (weak signal on the course)
// and open the saved copy instead.
const TIMEOUT_MS = 3500;
self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const net = fetch(req).then(res => { if (res.ok) cache.put(req, res.clone()); return res; });
    const saved = await cache.match(req, { ignoreSearch: req.mode === "navigate" });
    try {
      return await (saved ? Promise.race([net, new Promise((_, no) => setTimeout(() => no(new Error("slow")), TIMEOUT_MS))]) : net);
    } catch (err) {
      e.waitUntil(net.catch(() => {}));          // let a slow download finish and refresh the cache for next time
      return saved || (await cache.match("index.html")) || Response.error();
    }
  })());
});
