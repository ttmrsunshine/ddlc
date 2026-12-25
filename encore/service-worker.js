/*
 * Web player for Doki Doki Encore: keeps the player on the device. (The files
 * of the game are kept by player.js.)
 *
 * Everything comes from the device first, so the game starts and works without
 * internet. A new version of the page has a new version of this file, and that
 * brings all files of the page with it (the "shell"), so old and new ones are
 * never mixed. The big files (engine, archive, pictures, music) never change
 * under the same name, so they are only downloaded once.
 */

const VERSION = '3';
const BUILD = '2'; // The number in the names of the engine and its archive.

const SHELL = 'encore-shell-' + VERSION;
const ASSETS = 'encore-engine';

const PAGE_FILES = [
    'index.html', 'player.js', 'player.css', 'engine-pre.js', 'files.json', 'importer.js',
];

// What the current version uses. Everything else at the top level is a
// leftover of an older one.
const ENGINE_FILES = [
    'engine-' + BUILD + '.js', 'player-' + BUILD + '.zip', 'renpy.wasm', 'renpy.data',
];

const ROOT = new URL('./', self.location.href).pathname;

// This is in a shell when all of its files are there.
const COMPLETE = ROOT + 'complete';

/** The path of a file inside the site, or null if it's something else. */
function local(url) {
    const u = new URL(url);
    if (u.origin !== self.location.origin || !u.pathname.startsWith(ROOT)) return null;
    return decodeURIComponent(u.pathname.slice(ROOT.length));
}

self.addEventListener('install', (e) => {
    e.waitUntil((async () => {
        const cache = await caches.open(SHELL);
        await cache.addAll(PAGE_FILES.map((f) => new Request(ROOT + f, { cache: 'reload' })));

        // Right after a release, some of them can still be the old ones. The
        // browser tries again later then.
        const page = await (await cache.match(ROOT + 'index.html')).text();
        const port = await (await cache.match(ROOT + 'player.js')).text();
        if (!page.includes('player.js?v=' + VERSION) || !port.includes("VERSION = '" + VERSION + "'")) {
            await caches.delete(SHELL);
            throw new Error('Version ' + VERSION + ' is not completely online yet.');
        }

        await cache.put(COMPLETE, new Response(VERSION));
    })());
});

// This happens when no page uses the old version any more.
self.addEventListener('activate', (e) => {
    e.waitUntil((async () => {
        // The others belong to other pages of this site.
        for (const name of (await caches.keys()).filter((n) => n.startsWith('encore-') && n !== 'encore-files')) {
            if (name !== SHELL && name !== ASSETS) await caches.delete(name);
        }

        const assets = await caches.open(ASSETS);
        for (const request of await assets.keys()) {
            const path = local(request.url);
            if (path === null || (!path.includes('/') && !ENGINE_FILES.includes(path))) await assets.delete(request);
        }

        await self.clients.claim();
    })());
});

// A page asks for its own version of its files. A new page gets the newest one
// that's complete, even while an old service worker is still in charge.
async function shell(version) {
    const names = (await caches.keys()).filter((name) => name.startsWith('encore-shell-'));
    if (version && names.includes('encore-shell-' + version)) return caches.open('encore-shell-' + version);

    const number = (name) => Number(name.split('-').pop());
    for (const name of names.sort((a, b) => number(b) - number(a))) {
        const cache = await caches.open(name);
        if (await cache.match(COMPLETE)) return cache;
    }
    return caches.open(SHELL);
}

async function pageFile(path, version) {
    const url = ROOT + path;
    const cache = await shell(version);
    const hit = await cache.match(url);
    if (hit) return hit;

    const response = await fetch(url, { cache: 'no-cache' });
    if (response.status === 200) await cache.put(url, response.clone()).catch(() => { });
    return response;
}

// What's being downloaded or looked up right now. If the same file is wanted
// twice at the same time, the second one waits for the first.
const busy = new Map();

async function bigFile(request, event) {
    const key = new URL(request.url).pathname;
    while (busy.has(key)) await busy.get(key);

    let ready;
    busy.set(key, new Promise((resolve) => { ready = resolve; }));
    const done = () => { busy.delete(key); ready(); };

    try {
        const cache = await caches.open(ASSETS);
        const hit = await cache.match(request, { ignoreSearch: true });
        if (hit) {
            done();
            return hit;
        }

        const response = await fetch(request);
        if (response.status !== 200) {
            done();
            return response;
        }

        // In the background, the game doesn't have to wait for it. (It fails
        // when the device is full. The game still works then.)
        event.waitUntil(cache.put(request, response.clone()).catch(() => { }).then(done));
        return response;
    } catch (e) {
        done();
        throw e;
    }
}

self.addEventListener('fetch', (e) => {
    const request = e.request;
    if (request.method !== 'GET' || request.headers.has('range')) return;

    let path = local(request.url);
    if (path === null) return;
    if (path === '') path = 'index.html';

    const version = new URL(request.url).searchParams.get('v');
    e.respondWith(PAGE_FILES.includes(path) ? pageFile(path, version) : bigFile(request, e));
});
