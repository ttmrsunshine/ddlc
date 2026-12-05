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
        // Touch-Geräte (iPad/Handy): 1:1 spart viel GPU-Arbeit und Akku
        if (navigator.maxTouchPoints > 0) return 1;
        return Math.min(realDpr, Math.ceil(needed * 4) / 4); // in 0.25er-Schritten
    }
    try {
        Object.defineProperty(window, 'devicePixelRatio', {
            get: cappedDpr,
            configurable: true,
        });
    } catch (e) { /* ignore */ }

    // ---------------------------------------------------------------------
    // 1b) WebGL-Leinwand ohne Transparenz: iOS muss das Spielbild dann nicht
    //     bei jedem Frame mit der Webseite verrechnen.
    // ---------------------------------------------------------------------
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, attrs) {
        if (this.id === 'canvas' && /webgl/i.test(type)) {
            attrs = Object.assign({}, attrs || {}, {
                alpha: false, antialias: false, powerPreference: 'low-power',
                preserveDrawingBuffer: false,
            });
        }
        return origGetContext.call(this, type, attrs);
    };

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
        if (!e.target.closest('#fileList, #statusTextDiv, #inputDiv, #intro-text, #ddlcFiles, #ContextMenu')) e.preventDefault();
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
    const CACHE_NAME = 'ddlc-web-v9';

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
        if (e && e.target && e.target.closest && e.target.closest('#ContextContainer')) return;
        const pb = e && e.target && e.target.closest && e.target.closest('[data-preset]');
        if (pb) applyPreset(pb.dataset.preset);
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
        // erst starten, wenn ein evtl. Reset abgeschlossen ist
        const appendPre = () => document.body.appendChild(pre);
        pre.onload = () => {
            window.ddlcInstallExitHandler();
            const main = document.createElement('script');
            main.src = 'renpy.js';
            main.async = true;
            document.body.appendChild(main);
        };
        (window.ddlcResetReady || Promise.resolve()).then(appendPre, appendPre);
    }

    document.addEventListener('DOMContentLoaded', () => {
        const intro = document.getElementById('intro-text');
        const cur = currentPreset();
        document.querySelectorAll('[data-preset]').forEach((b) => {
            if (b.dataset.preset === cur) b.classList.add('active');
        });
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
    // 9) DDLC-Meta-Mechaniken: Charakter-Dateien (/characters/*.chr).
    //    Das Spiel löscht/erstellt diese Dateien selbst (Akt-Wechsel), und
    //    im 3. Akt muss man monika.chr löschen. Der Ordner wird bei jedem
    //    Start neu entpackt -> wir merken uns den Zustand im Browser.
    // ---------------------------------------------------------------------
    const CHR_KEY = 'ddlc_chr';
    let chrReady = false;

    function chrList() {
        try {
            return Object.keys(FS.lookupPath('/characters').node.contents)
                .filter((n) => n.toLowerCase().endsWith('.chr')).sort();
        } catch (e) { return null; }
    }

    function saveChrState() {
        if (!chrReady) return;
        const l = chrList();
        if (l) localStorage.setItem(CHR_KEY, JSON.stringify(l));
    }

    window.ddlcApplyChrState = function () {
        try {
            const raw = localStorage.getItem(CHR_KEY);
            if (raw) {
                const keep = JSON.parse(raw);
                for (const n of chrList() || []) {
                    if (!keep.includes(n)) { FS.unlink('/characters/' + n); console.log('[ddlc] chr entfernt (gespeichert):', n); }
                }
            }
        } catch (e) { console.warn('chr state', e); }
        chrReady = true;
        snapshotFiles();
        if (window.ddlcStartPreload) window.ddlcStartPreload();
    };

    setInterval(saveChrState, 1000);
    window.addEventListener('pagehide', saveChrState);

    // Dateien, die beim Start existierten (um neue Dateien des Spiels zu erkennen)
    let initialFiles = new Set();
    function listDir(dir) {
        try {
            const c = FS.lookupPath(dir).node.contents;
            return Object.keys(c).filter((n) => !FS.isDir(c[n].mode)).map((n) => (dir === '/' ? '' : dir) + '/' + n);
        } catch (e) { return []; }
    }
    function snapshotFiles() {
        initialFiles = new Set([...listDir('/'), ...listDir('/game')]);
    }

    function renderFilePanel() {
        const list = document.getElementById('ddlcFileList');
        list.innerHTML = '';
        const chr = (chrList() || []).map((n) => '/characters/' + n);
        const extra = [...listDir('/'), ...listDir('/game')].filter((f) => !initialFiles.has(f) && !/\/(log|traceback|errors)\.txt$/.test(f) && !f.startsWith('/game/cache'));
        const files = [...chr, ...extra];
        if (!files.length) {
            list.innerHTML = '<li class="empty">Der Ordner „characters“ ist leer.</li>';
        }
        for (const f of files) {
            const li = document.createElement('li');
            const name = document.createElement('span');
            name.textContent = f.replace(/^\//, '');
            const open = document.createElement('button');
            open.textContent = 'Öffnen';
            open.onclick = () => window.FSDownload && window.FSDownload(f);
            const del = document.createElement('button');
            del.textContent = 'Löschen';
            del.className = 'danger';
            del.onclick = () => {
                try { FS.unlink(f); } catch (e) { }
                saveChrState();
                renderFilePanel();
            };
            li.append(name, open, del);
            list.appendChild(li);
        }
    }

    window.ddlcShowFiles = function () {
        if (typeof FS === 'undefined' || !chrReady) {
            alert('Bitte zuerst das Spiel starten.');
            return;
        }
        renderFilePanel();
        document.getElementById('ddlcFiles').style.display = 'flex';
    };
    window.ddlcHideFiles = function () {
        document.getElementById('ddlcFiles').style.display = 'none';
    };

    // ---------------------------------------------------------------------
    // 10) Das Spiel beendet sich in DDLC absichtlich (z.B. nach Akt 1).
    //     Statt Fehlermeldung: speichern und per Tippen neu starten.
    // ---------------------------------------------------------------------
    function onGameExit() {
        saveChrState();
        const done = () => {
            const o = document.getElementById('ddlcExit');
            o.style.display = 'flex';
            const go = () => location.reload();
            o.addEventListener('touchend', go, { once: true });
            o.addEventListener('click', go, { once: true });
        };
        try { FS.syncfs(false, done); } catch (e) { done(); }
    }
    window.ddlcInstallExitHandler = function () { window.atExit = onGameExit; };

    // ---------------------------------------------------------------------
    // 11) Einstellungen: Bildrate, Akku-Sparmodus, FPS-Anzeige, Reset.
    // ---------------------------------------------------------------------
    window.ddlcSetFps = function (v) { localStorage.setItem('ddlc_fps', String(v)); location.reload(); };
    window.ddlcSetSaver = function (on) { localStorage.setItem('ddlc_saver', on ? '1' : '0'); location.reload(); };
    window.ddlcSetInstantText = function (on) { localStorage.setItem('ddlc_instanttext', on ? '1' : '0'); location.reload(); };

    let fpsTimer = null;
    window.ddlcToggleFps = function () {
        const el = document.getElementById('ddlcFps');
        if (fpsTimer) { clearInterval(fpsTimer); fpsTimer = null; el.style.display = 'none'; return; }
        const canvas = document.getElementById('canvas');
        const gl = canvas.getContext('webgl2');
        if (!gl) return;
        if (!gl.__ddlcCount) {
            gl.__ddlcCount = 0;
            const orig = gl.clear.bind(gl);
            gl.clear = (...a) => { gl.__ddlcCount++; return orig(...a); };
        }
        let last = gl.__ddlcCount;
        el.style.display = 'block';
        fpsTimer = setInterval(() => {
            el.textContent = (gl.__ddlcCount - last) + ' FPS';
            last = gl.__ddlcCount;
        }, 1000);
    };

    window.ddlcResetAll = function () {
        if (!confirm('Wirklich ALLES zurücksetzen? Alle Spielstände und der Fortschritt (Akte) werden gelöscht.')) return;
        localStorage.removeItem(CHR_KEY);
        const req = indexedDB.deleteDatabase('/home/web_user/.renpy');
        const go = () => location.reload();
        req.onsuccess = go; req.onerror = go; req.onblocked = go;
    };

    document.addEventListener('DOMContentLoaded', () => {
        const fp = document.getElementById('ddlcFiles');
        ['touchstart', 'touchend', 'touchmove', 'mousedown', 'mouseup', 'click'].forEach((ev) =>
            fp.addEventListener(ev, (e) => e.stopPropagation()));
        const saver = localStorage.getItem('ddlc_saver');
        const touch = navigator.maxTouchPoints > 0;
        const fps = localStorage.getItem('ddlc_fps') || (touch && saver !== '0' ? '20' : '30');
        const it = localStorage.getItem('ddlc_instanttext') === '1';
        const label = document.getElementById('ddlcSettingsInfo');
        if (label) label.textContent = 'Aktuell: ' + fps + ' FPS, Akku-Sparmodus ' + (saver === '0' ? 'aus' : 'an') + ', Text ' + (it ? 'sofort' : 'normal');
    });


    // ---------------------------------------------------------------------
    // 12) Einmaliger Reset für ALLE Geräte (bei neuer SAVE_EPOCH).
    // ---------------------------------------------------------------------
    const SAVE_EPOCH = '2026-11-30-reset1';
    const IDB_NAME = '/home/web_user/.renpy';

    function wipeAll() {
        return new Promise((resolve) => {
            try {
                localStorage.removeItem('ddlc_chr');
                localStorage.removeItem('ddlc_quality');
            } catch (e) { }
            const jobs = [];
            if ('caches' in window) {
                jobs.push(caches.keys().then((ks) => Promise.all(ks.map((k) => caches.delete(k)))).catch(() => { }));
            }
            jobs.push(new Promise((res) => {
                try {
                    const r = indexedDB.deleteDatabase(IDB_NAME);
                    r.onsuccess = r.onerror = r.onblocked = () => res();
                } catch (e) { res(); }
            }));
            Promise.all(jobs).then(() => resolve());
        });
    }

    const resetReady = (localStorage.getItem('ddlc_epoch') === SAVE_EPOCH)
        ? Promise.resolve()
        : wipeAll().then(() => { localStorage.setItem('ddlc_epoch', SAVE_EPOCH); console.log('[ddlc] Reset auf Akt 1 durchgeführt'); });
    window.ddlcResetReady = resetReady;

    // ---------------------------------------------------------------------
    // 13) Spielstand exportieren / importieren (Handy <-> Tablet).
    //     Enthält: alle Ren'Py-Spielstände + persistente Daten (Akt-Fortschritt)
    //     + Zustand der Charakter-Dateien.
    // ---------------------------------------------------------------------
    const SAVE_ROOT = '/home/web_user/.renpy';

    function walk(dir, out) {
        let names = [];
        try { names = FS.readdir(dir); } catch (e) { return out; }
        for (const n of names) {
            if (n === '.' || n === '..') continue;
            const p = dir + '/' + n;
            const st = FS.stat(p);
            if (FS.isDir(st.mode)) walk(p, out);
            else out.push(p);
        }
        return out;
    }

    function b64(u8) {
        let s = '';
        for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
        return btoa(s);
    }
    function unb64(str) {
        const s = atob(str); const u8 = new Uint8Array(s.length);
        for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
        return u8;
    }

    function gameRunning() {
        return typeof FS !== 'undefined' && chrReady;
    }

    window.ddlcExportSave = function () {
        if (!gameRunning()) { alert('Bitte zuerst das Spiel starten (Tippen zum Starten).'); return; }
        saveChrState();
        FS.syncfs(false, () => {
            const files = {};
            for (const p of walk(SAVE_ROOT, [])) files[p.slice(SAVE_ROOT.length + 1)] = b64(FS.readFile(p));
            const data = { app: 'ddlc-web', v: 1, date: new Date().toISOString(),
                chr: JSON.parse(localStorage.getItem('ddlc_chr') || 'null'), files };
            const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = 'ddlc-spielstand-' + new Date().toISOString().slice(0, 10) + '.json';
            document.body.appendChild(a); a.click();
            setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
        });
    };

    window.ddlcImportSave = function () {
        if (!gameRunning()) { alert('Bitte zuerst das Spiel starten (Tippen zum Starten), dann importieren.'); return; }
        document.getElementById('ddlcImportFile').click();
    };

    async function importFile(file) {
        try {
            const data = JSON.parse(await file.text());
            if (data.app !== 'ddlc-web' || !data.files) throw new Error('Keine DDLC-Spielstand-Datei');
            // alte Spielstände löschen
            for (const p of walk(SAVE_ROOT, [])) { try { FS.unlink(p); } catch (e) { } }
            for (const [rel, content] of Object.entries(data.files)) {
                const full = SAVE_ROOT + '/' + rel;
                FS.mkdirTree(full.slice(0, full.lastIndexOf('/')));
                FS.writeFile(full, unb64(content));
            }
            if (data.chr) localStorage.setItem('ddlc_chr', JSON.stringify(data.chr));
            else localStorage.removeItem('ddlc_chr');
            chrReady = false; // nicht mehr vom laufenden Spiel überschreiben lassen
            FS.syncfs(false, () => {
                alert('Spielstand importiert. Das Spiel startet neu.');
                location.reload();
            });
        } catch (e) {
            alert('Import fehlgeschlagen: ' + e.message);
        }
    }

    document.addEventListener('DOMContentLoaded', () => {
        const inp = document.getElementById('ddlcImportFile');
        inp.addEventListener('change', () => { if (inp.files[0]) importFile(inp.files[0]); inp.value = ''; });
    });


    // ---------------------------------------------------------------------
    // 14) Grafik-Stufen (beim Start wählbar).
    //     low  = iPad / Akku sparen, mid = Mittel, high = volle Qualität.
    // ---------------------------------------------------------------------
    const PRESETS = {
        low: { fps: 20, saver: '1', quality: 1, label: 'Niedrig' },
        mid: { fps: 30, saver: '1', quality: 1.5, label: 'Mittel' },
        high: { fps: 60, saver: '0', quality: 3, label: 'Hoch' },
    };
    function isIpadLike() {
        return /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 0;
    }
    function currentPreset() {
        return localStorage.getItem('ddlc_preset') || (isIpadLike() ? 'low' : 'high');
    }
    function applyPreset(name) {
        const p = PRESETS[name]; if (!p) return;
        localStorage.setItem('ddlc_preset', name);
        localStorage.setItem('ddlc_fps', String(p.fps));
        localStorage.setItem('ddlc_saver', p.saver);
        localStorage.setItem('ddlc_quality', String(p.quality));
    }
    window.ddlcSetPreset = function (name) { applyPreset(name); location.reload(); };

    // ---------------------------------------------------------------------
    // 15) Figuren (und je nach Stufe Hintergründe/CGs) im Hintergrund
    //     vorladen, damit nie ein unscharfer Platzhalter erscheint.
    // ---------------------------------------------------------------------
    const PRELOAD_DIRS = {
        low: ['sayori', 'monika', 'natsuki', 'yuri'],
        mid: ['sayori', 'monika', 'natsuki', 'yuri', 'bg'],
        high: ['sayori', 'monika', 'natsuki', 'yuri', 'bg', 'cg'],
    };
    async function preloadImages() {
        try {
            const dirs = PRELOAD_DIRS[currentPreset()] || PRELOAD_DIRS.low;
            const cat = await (await fetch('pwa_catalog.json')).json();
            const files = [];
            for (const d of dirs) {
                for (const f of cat.files) if (f.startsWith('game/images/' + d + '/')) files.push(f);
            }
            let done = 0;
            const queue = files.slice();
            async function worker() {
                while (queue.length) {
                    const f = queue.shift();
                    const path = '/' + f;
                    try {
                        try { FS.stat(path); done++; continue; } catch (e) { /* fehlt noch */ }
                        const url = f.split('/').map(encodeURIComponent).join('/');
                        const r = await fetch(url);
                        if (!r.ok) continue;
                        const buf = new Uint8Array(await r.arrayBuffer());
                        FS.mkdirTree(path.slice(0, path.lastIndexOf('/')));
                        try { FS.stat(path); } catch (e) { FS.writeFile(path, buf); }
                        done++;
                    } catch (e) { /* nächste Datei */ }
                }
            }
            await Promise.all([worker(), worker(), worker()]);
            console.log('[ddlc] vorgeladen:', done, '/', files.length);
        } catch (e) { console.warn('[ddlc] preload', e); }
    }
    window.ddlcStartPreload = function () { setTimeout(preloadImages, 1500); };


    // ---------------------------------------------------------------------
    // 16) Überspringen + Akt-Auswahl.
    // ---------------------------------------------------------------------
    function needGame() {
        if (!gameRunning()) { alert('Bitte zuerst das Spiel starten.'); return false; }
        return true;
    }
    window.ddlcSkip = function (mode) {
        if (!needGame()) return;
        const py = (mode === 'fast')
            ? "renpy.game.preferences.skip_unseen = True\nrenpy.config.skipping = 'fast'\nrenpy.exports.restart_interaction()\nresult = 1"
            : "renpy.game.preferences.skip_unseen = True\nrenpy.config.skipping = None if renpy.config.skipping else 'slow'\nrenpy.exports.restart_interaction()\nresult = renpy.config.skipping or 'aus'";
        window.renpy_exec(py).catch(() => { });
    };

    const ACTS = {
        1: { pt: 0, chr: ['monika', 'natsuki', 'sayori', 'yuri'], auto: 'None' },
        2: { pt: 1, chr: ['monika', 'natsuki', 'yuri'], auto: 'None' },
        3: { pt: 3, chr: ['monika'], auto: "'ch30_autoload'" },
        4: { pt: 4, chr: ['natsuki', 'sayori', 'yuri'], auto: 'None' },
    };
    window.ddlcGotoAct = function (n) {
        if (!needGame()) return;
        const a = ACTS[n]; if (!a) return;
        if (!confirm('Zu Akt ' + n + ' springen? Der Story-Fortschritt wird auf den Anfang von Akt ' + n + ' gesetzt (Speicherstände bleiben).')) return;
        const py = 'renpy.store.persistent.playthrough = ' + a.pt + '\n' +
            'renpy.store.persistent.autoload = ' + a.auto + '\n' +
            'renpy.store.persistent.first_run = True\n' +
            'renpy.save_persistent()\nresult = 1';
        window.renpy_exec(py).then(() => {
            // Charakter-Dateien passend zum Akt setzen
            for (const n2 of chrList() || []) { try { FS.unlink('/characters/' + n2); } catch (e) { } }
            for (const c of a.chr) {
                try { FS.writeFile('/characters/' + c + '.chr', FS.readFile('/game/' + c + '.chr')); } catch (e) { }
            }
            saveChrState();
            chrReady = false;
            FS.syncfs(false, () => location.reload());
        }).catch((e) => alert('Fehler: ' + e));
    };

    // ---------------------------------------------------------------------
    // 7) Service Worker
    // ---------------------------------------------------------------------
    if ('serviceWorker' in navigator && location.protocol !== 'file:') {
        resetReady.then(() => navigator.serviceWorker.register('./service-worker.js').catch(() => { }));
    }
})();
