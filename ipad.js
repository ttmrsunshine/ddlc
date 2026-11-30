/*
 * iPad / Touch-Optimierungen für den DDLC-Web-Port.
 * Wird VOR renpy-pre.js / renpy.js geladen.
 */
(function () {
    'use strict';

    // ---------------------------------------------------------------------
    // 1) Render-Auflösung begrenzen.
    //    DDLC ist 1280x720. Auf dem iPad (devicePixelRatio 2) würde Ren'Py
    //    sonst ~2160x1620 Pixel pro Frame zeichnen (~3x mehr als nötig).
    //    Wir begrenzen auf "knapp über nativ" -> scharf, aber deutlich flüssiger.
    // ---------------------------------------------------------------------
    const realDpr = window.devicePixelRatio || 1;
    function cappedDpr() {
        // CSS-Breite der 16:9-Spielfläche
        const gameW = Math.min(window.innerWidth, window.innerHeight * 16 / 9);
        const needed = Math.max(1, 1280 / Math.max(1, gameW));
        const q = Number(localStorage.getItem('ddlc_quality') || '0'); // 0 = auto
        if (q > 0) return Math.min(realDpr, q);
        return Math.min(realDpr, Math.ceil(needed * 4) / 4); // in 0.25er-Schritten
    }
    try {
        Object.defineProperty(window, 'devicePixelRatio', {
            get: cappedDpr,
            configurable: true,
        });
    } catch (e) { /* ignore */ }

    // ---------------------------------------------------------------------
    // 2) iOS-Audio: Stummschalter ignorieren (iOS 17+), wie bei Spiele-Apps.
    // ---------------------------------------------------------------------
    try {
        if (navigator.audioSession) navigator.audioSession.type = 'playback';
    } catch (e) { /* ignore */ }

    // ---------------------------------------------------------------------
    // 3) Kein Zoomen / Scrollen / Kontextmenü durch Gesten.
    // ---------------------------------------------------------------------
    ['gesturestart', 'gesturechange', 'gestureend'].forEach((ev) =>
        document.addEventListener(ev, (e) => e.preventDefault(), { passive: false }));

    document.addEventListener('touchmove', (e) => {
        // Scrollen nur in Listen/Eingaben erlauben
        if (!e.target.closest('#fileList, #statusTextDiv, #inputDiv')) e.preventDefault();
    }, { passive: false });

    let lastTouchEnd = 0;
    document.addEventListener('touchend', (e) => {
        const now = Date.now();
        // Doppeltipp-Zoom verhindern (Doppeltipp = 2x weiterklicken im Spiel)
        if (now - lastTouchEnd < 350 && !e.target.closest('input, button, a')) {
            e.preventDefault();
        }
        lastTouchEnd = now;
    }, { passive: false });

    // ---------------------------------------------------------------------
    // 4) Vollbild (iPadOS unterstützt die Fullscreen-API im Safari).
    // ---------------------------------------------------------------------
    function isStandalone() {
        return window.navigator.standalone === true ||
            window.matchMedia('(display-mode: standalone)').matches ||
            window.matchMedia('(display-mode: fullscreen)').matches;
    }

    function requestFullscreen() {
        if (isStandalone()) return;
        const el = document.documentElement;
        const fn = el.requestFullscreen || el.webkitRequestFullscreen;
        if (fn && !(document.fullscreenElement || document.webkitFullscreenElement)) {
            try {
                const r = fn.call(el);
                if (r && r.catch) r.catch(() => { });
            } catch (e) { /* ignore */ }
        }
    }
    window.ddlcFullscreen = requestFullscreen;

    // ---------------------------------------------------------------------
    // 5) Offline-Download: alle Spieldateien in den Cache laden.
    // ---------------------------------------------------------------------
    const CACHE_NAME = 'ddlc-web-v4';

    async function preloadAll() {
        if (!('caches' in window)) {
            alert('Dieser Browser unterstützt keinen Offline-Cache.');
            return;
        }
        const status = document.getElementById('statusDiv');
        const text = document.getElementById('statusTextDiv');
        const bar = document.getElementById('statusProgress');
        status.classList.remove('hidden');
        status.classList.add('visible');
        bar.style.display = 'block';
        text.textContent = 'Lade alle Spieldateien für Offline-Nutzung …';

        try {
            if (navigator.storage && navigator.storage.persist) {
                await navigator.storage.persist();
            }
            const catalog = await (await fetch('pwa_catalog.json', { cache: 'no-store' })).json();
            const files = catalog.files;
            const cache = await caches.open(CACHE_NAME);
            let done = 0, failed = 0;
            bar.max = files.length;

            const queue = files.slice();
            async function worker() {
                while (queue.length) {
                    const f = queue.shift();
                    const url = new URL(f.split('/').map(encodeURIComponent).join('/'), location.href).href;
                    try {
                        if (!(await cache.match(url))) {
                            const r = await fetch(url);
                            if (r.ok) await cache.put(url, r);
                            else failed++;
                        }
                    } catch (e) { failed++; }
                    done++;
                    bar.value = done;
                    text.textContent = 'Offline-Download: ' + done + ' / ' + files.length;
                }
            }
            await Promise.all([worker(), worker(), worker(), worker()]);
            text.textContent = failed
                ? 'Fertig, aber ' + failed + ' Dateien fehlgeschlagen. Nochmal versuchen.'
                : 'Fertig! Das Spiel läuft jetzt auch offline.';
        } catch (e) {
            text.textContent = 'Offline-Download fehlgeschlagen: ' + e;
        }
        setTimeout(() => {
            status.classList.remove('visible');
            status.classList.add('hidden');
            bar.style.display = 'none';
        }, 4000);
    }
    window.ddlcPreloadAll = preloadAll;

    window.ddlcSetQuality = function (v) {
        localStorage.setItem('ddlc_quality', String(v));
        location.reload();
    };

    // ---------------------------------------------------------------------
    // 6) Start per Tippen (iOS feuert "click" auf <body> oft nicht).
    // ---------------------------------------------------------------------
    let started = false;
    function start(e) {
        if (started) return;
        if (e && e.target && e.target.closest && e.target.closest('#ContextContainer, #startOptions')) return;
        started = true;
        if (e) e.preventDefault();

        requestFullscreen();

        // AudioContext im User-Gesture "entsperren" (iOS)
        try {
            const AC = window.AudioContext || window.webkitAudioContext;
            const ctx = new AC();
            const b = ctx.createBuffer(1, 1, 22050);
            const s = ctx.createBufferSource();
            s.buffer = b; s.connect(ctx.destination); s.start(0);
            ctx.resume().then(() => ctx.close()).catch(() => { });
        } catch (err) { /* ignore */ }

        const intro = document.getElementById('intro-text');
        if (intro) intro.remove();

        const canvas = document.getElementById('canvas');
        canvas.classList.remove('hidden');

        const pre = document.createElement('script');
        pre.src = 'renpy-pre.js';
        pre.onload = () => {
            const main = document.createElement('script');
            main.src = 'renpy.js';
            main.async = true;
            document.body.appendChild(main);
        };
        document.body.appendChild(pre);
    }

    document.addEventListener('DOMContentLoaded', () => {
        const intro = document.getElementById('intro-text');
        intro.addEventListener('touchend', start, { passive: false });
        intro.addEventListener('click', start);

        const btn = document.getElementById('ContextButton');
        const menu = document.getElementById('ContextMenu');
        const cont = document.getElementById('ContextContainer');
        btn.addEventListener('click', (e) => {
            const open = menu.style.display === 'none';
            menu.style.display = open ? 'block' : 'none';
            cont.classList.toggle('shown', open);
            e.preventDefault();
            e.stopPropagation();
        });
        menu.addEventListener('click', (e) => {
            if (e.target.tagName === 'A') {
                menu.style.display = 'none';
                cont.classList.remove('shown');
            }
        });
    });


    // ---------------------------------------------------------------------
    // 8) Namenseingabe mit nativer iPad-Tastatur.
    //    Ren'Py ruft ddlcShowNativeInput() auf, sobald ein Eingabefeld aktiv
    //    wird. Der Text wird als echte Tastatur-Events an Ren'Py geschickt.
    // ---------------------------------------------------------------------
    function sendTextToRenpy(text, pressEnter) {
        if (!window.renpy_exec) return;
        const K = (key, u) =>
            'pg.event.post(pg.event.Event(pg.KEYDOWN, key=' + key + ', mod=0, unicode="' + u + '", scancode=0, repeat=False))\n' +
            'pg.event.post(pg.event.Event(pg.KEYUP, key=' + key + ', mod=0, unicode="' + u + '", scancode=0, repeat=False))\n';
        const py =
            'import pygame_sdl2 as pg\n' +
            'for _i in range(40):\n' +
            '    ' + K('pg.K_BACKSPACE', '\\b').trim().split('\n').join('\n    ') + '\n' +
            'for _c in ' + JSON.stringify(text).replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) + ':\n' +
            '    pg.event.post(pg.event.Event(pg.TEXTINPUT, text=_c))\n' +
            (pressEnter ? K('pg.K_RETURN', '\\r') : '') +
            'result = True\n';
        window.renpy_exec(py).catch((e) => console.error('native input', e));
    }

    window.ddlcShowNativeInput = function () {
        const box = document.getElementById('nativeInput');
        const field = document.getElementById('nativeInputText');
        if (!box || box.style.display === 'flex') return;
        field.value = '';
        box.style.display = 'flex';
    };

    window.ddlcHideNativeInput = function () {
        const box = document.getElementById('nativeInput');
        if (!box) return;
        box.style.display = 'none';
        document.getElementById('nativeInputText').blur();
    };

    document.addEventListener('DOMContentLoaded', () => {
        const box = document.getElementById('nativeInput');
        const field = document.getElementById('nativeInputText');
        const form = document.getElementById('nativeInputForm');
        ['touchstart', 'touchend', 'touchmove', 'mousedown', 'mouseup', 'click',
            'keydown', 'keyup', 'keypress'].forEach((ev) =>
                box.addEventListener(ev, (e) => e.stopPropagation()));

        // Tippen irgendwo auf die Box öffnet die iPad-Tastatur
        box.addEventListener('touchend', (e) => {
            if (e.target.tagName !== 'BUTTON') { field.focus(); }
        });

        // Live-Vorschau im Spiel (ohne Enter)
        let t = null;
        field.addEventListener('input', () => {
            clearTimeout(t);
            t = setTimeout(() => sendTextToRenpy(field.value, false), 150);
        });
        form.addEventListener('submit', (e) => {
            e.preventDefault();
            clearTimeout(t);
            const v = field.value.trim();
            if (!v) { field.focus(); return; }
            window.ddlcHideNativeInput();
            sendTextToRenpy(v, true);
        });
    });

    // ---------------------------------------------------------------------
    // 7) Service Worker
    // ---------------------------------------------------------------------
    if ('serviceWorker' in navigator && location.protocol !== 'file:') {
        navigator.serviceWorker.register('./service-worker.js').catch(() => { });
    }
})();
