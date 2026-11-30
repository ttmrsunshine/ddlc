// DDLC web – Service Worker (iPad-optimiert)
// Cache-first für große, unveränderliche Spieldateien (Engine, game.zip,
// Bilder, Musik) => nach dem ersten Laden startet das Spiel ohne Netz-
// Roundtrips und läuft auch offline. HTML/JS-Wrapper werden network-first
// geladen, damit Updates ankommen.

const CACHE_NAME = 'ddlc-web-v4';

const NETWORK_FIRST = [
    /\/$/,
    /\/index\.html$/,
    /\/renpy-pre\.js$/,
    /\/ipad\.js$/,
    /\/manifest\.json$/,
    /\/pwa_catalog\.json$/,
];

self.addEventListener('install', (e) => {
    self.skipWaiting();
});

self.addEventListener('activate', (e) => {
    e.waitUntil((async () => {
        const keys = await caches.keys();
        await Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)));
        await self.clients.claim();
    })());
});

function isNetworkFirst(url) {
    const path = new URL(url).pathname;
    return NETWORK_FIRST.some((re) => re.test(path));
}

async function networkFirst(request) {
    const cache = await caches.open(CACHE_NAME);
    try {
        const response = await fetch(request);
        if (response.ok) cache.put(request, response.clone());
        return response;
    } catch (e) {
        const cached = await cache.match(request, { ignoreSearch: true });
        if (cached) return cached;
        throw e;
    }
}

async function cacheFirst(request) {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;

    const response = await fetch(request);
    // Nur vollständige Antworten cachen (keine 206/Range-Antworten).
    if (response.status === 200) {
        try { await cache.put(request, response.clone()); } catch (e) { /* Speicher voll */ }
    }
    return response;
}

self.addEventListener('fetch', (e) => {
    const req = e.request;
    if (req.method !== 'GET') return;
    if (new URL(req.url).origin !== self.location.origin) return;
    if (req.headers.has('range')) return;

    // Kompatibilität mit Ren'Pys "?cached"-Abfrage des Katalogs.
    if (req.url.endsWith('?cached')) {
        e.respondWith((async () => {
            const cache = await caches.open(CACHE_NAME);
            const hit = await cache.match(req.url.replace(/\?cached$/, ''));
            return hit || new Response('Not found in cache.', { status: 404 });
        })());
        return;
    }

    e.respondWith(isNetworkFirst(req.url) ? networkFirst(req) : cacheFirst(req));
});

self.addEventListener('message', (e) => {
    if (e.data && e.data[0] === 'clearCache') {
        caches.delete(CACHE_NAME);
    }
});
