/*
 * Web player for the mods of DDLC: everything the page does around the game.
 *
 * No mod is part of this site. The player chooses a ZIP file, and importer.js
 * keeps what's inside in the storage of the browser. The Python half of the player
 * is renpy/ddlc_web.py and mod_web.py, see src/.
 *
 * Most of this is the same as port.js in https://github.com/ttmrsunshine/ddlc,
 * so the names of some functions begin with "ddlc".
 */
(function () {
    'use strict';

    // The page, and the files of the engine it belongs to. The same numbers are in
    // service-worker.js and index.html.
    const VERSION = '36';
    const BUILD = '18';
    // The first version that prepares the scripts like this one does. What it has
    // prepared is still good, so nobody has to wait for that again.
    const PREPARED = '15';
    const ENGINE = 'renpy-' + BUILD + '.js';
    const GAME_ZIP = 'game-' + BUILD + '.zip';
    window.ddlcGameZip = GAME_ZIP;

    // Which mod is it?
    const ID = new URLSearchParams(location.search).get('m') || '';
    let title = 'Mod';

    const $ = (id) => document.getElementById(id);

    // Private windows can refuse localStorage. The game still works then, it
    // just doesn't remember the choices on this page.
    const settings = {
        get(key, fallback) {
            try {
                const v = localStorage.getItem(key);
                return v === null ? fallback : v;
            } catch (e) { return fallback; }
        },
        set(key, value) { try { localStorage.setItem(key, value); } catch (e) { /* ignore */ } },
        remove(key) { try { localStorage.removeItem(key); } catch (e) { /* ignore */ } },
    };

    /***************************************************************************
     * 1. Which device is this, and what may the graphics cost?
     ***************************************************************************/

    // There are two ways to play: "mobile" for fingers, and "pc" for a mouse and
    // a keyboard. The page guesses, the player decides.
    function detectDevice() {
        const ua = navigator.userAgent;
        const touch = navigator.maxTouchPoints > 0;

        // iPads pretend to be Macs, but Macs have no touch screen.
        if (/iPhone|iPod|iPad|Android/.test(ua) || (/Macintosh/.test(ua) && touch)) return 'mobile';
        if (navigator.userAgentData && navigator.userAgentData.mobile) return 'mobile';

        // "Desktop site" on a phone: only a finger, no mouse.
        if (touch && matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches) return 'mobile';

        return 'pc';
    }

    const detected = detectDevice();

    const isIOS = /iPhone|iPod|iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 0);

    const isIPad = isIOS && !/iPhone|iPod/.test(navigator.userAgent);

    // iPads don't have much memory, and neither have some phones.
    const littleMemory = isIPad || navigator.deviceMemory <= 4;

    function currentDevice() {
        const d = settings.get('mod_device', '');
        return d === 'pc' ? 'pc' : d && d !== 'auto' ? 'mobile' : detected;
    }

    // Low draws DDLC's art 1:1 (it was made for 1280x720), Medium draws Full
    // HD, High draws every pixel the display has.
    const PRESETS = {
        low: { label: 'Low', lines: 720, fps: 30, musicRate: 32000 },
        mid: { label: 'Medium', lines: 1080, fps: 60 },
        high: { label: 'High (Original)', lines: Infinity, fps: 60 },
    };

    const recommended = () => (littleMemory ? 'mid' : 'high');

    function currentPreset() {
        const p = settings.get('mod_preset', '');
        return PRESETS[p] ? p : recommended();
    }

    Object.defineProperty(window, 'ddlcDevice', { get: currentDevice });
    Object.defineProperty(window, 'ddlcPreset', { get: currentPreset });
    window.ddlcLittleMemory = littleMemory;
    window.ddlcPhone = detected !== 'pc'; // It runs on battery.

    function applyPreset() {
        const p = PRESETS[currentPreset()];
        fps = p.fps;
        // Decoded music is by far the biggest thing in memory.
        window.ddlcMusicRate = p.musicRate || 0;
    }

    /***************************************************************************
     * 2. The place of the game on the screen, and its resolution.
     *
     *    The canvas always has the shape of the game (16:9), so nothing is
     *    drawn that can't be seen.
     ***************************************************************************/

    const dprOwner = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio') ? window : Window.prototype;
    const dprGetter = (Object.getOwnPropertyDescriptor(dprOwner, 'devicePixelRatio') || {}).get;
    const plainDpr = window.devicePixelRatio || 1;

    function realDpr() {
        return (dprGetter ? dprGetter.call(window) : plainDpr) || 1;
    }

    // What the engine is told: this decides how many pixels it draws.
    let engineDpr = plainDpr;

    try {
        Object.defineProperty(window, 'devicePixelRatio', { get: () => engineDpr, configurable: true });
    } catch (e) { /* The game is drawn at full resolution then. */ }

    let started = false;
    let typing = false; // The keyboard is open: don't move anything around.
    let lastLayout = '';

    function insets() {
        const s = getComputedStyle($('insets'));
        const n = (v) => parseFloat(v) || 0;
        return { top: n(s.paddingTop), right: n(s.paddingRight), bottom: n(s.paddingBottom), left: n(s.paddingLeft) };
    }

    function layout() {
        if (typing) return;

        const canvas = $('canvas');
        if (!canvas) return;

        const W = window.innerWidth, H = window.innerHeight;
        if (W < 50 || H < 50) return;

        const real = realDpr();
        const safe = insets();

        // Whole pixels of the display, so that the picture stays sharp.
        let lines = Math.floor(Math.min(H * real, W * real * 9 / 16) / 9) * 9;
        // (SDL thinks it owns the canvas if it happens to have the size it
        // asked for, and doesn't follow the window any more.)
        if (lines === 720 && real === 1) lines -= 9;

        const w = lines * 16 / 9 / real, h = lines / real;

        // In the middle, or a little higher on an upright phone.
        let left = (W - w) / 2, top = (H - h) / 2;
        if (H > W) top = Math.max(safe.top + 8, (H - h) * 0.4);

        left = Math.round(left * real) / real;
        top = Math.round(top * real) / real;

        const key = [w, h, left, top, real, currentPreset()].join();
        if (key === lastLayout) return;
        lastLayout = key;

        canvas.style.width = w + 'px';
        canvas.style.height = h + 'px';
        canvas.style.left = left + 'px';
        canvas.style.top = top + 'px';

        // SDL multiplies the measured size of the canvas with this, and cuts
        // off what's behind the decimal point.
        const drawn = Math.min(lines, PRESETS[currentPreset()].lines);
        const box = canvas.getBoundingClientRect();
        engineDpr = Math.max((drawn * 16 / 9 + 0.01) / (box.width || w), (drawn + 0.01) / (box.height || h));

        const root = document.documentElement;
        root.dataset.device = currentDevice();
        root.dataset.ipad = isIPad ? '1' : '0';
        root.dataset.portrait = H > W ? '1' : '0';
        root.style.setProperty('--game-left', left + 'px');
        root.style.setProperty('--game-top', top + 'px');
        root.style.setProperty('--game-width', w + 'px');
        root.style.setProperty('--game-height', h + 'px');

        // SDL measures the canvas when the window changes its size.
        if (started && !inResize) {
            inResize = true;
            try { window.dispatchEvent(new Event('resize')); } finally { inResize = false; }
        }
    }

    let inResize = false;
    let layoutTimer = 0;

    window.addEventListener('resize', () => {
        if (inResize) return;
        inResize = true;
        try { layout(); } finally { inResize = false; }
        // iOS reports the new size late when the device is turned.
        clearTimeout(layoutTimer);
        layoutTimer = setTimeout(() => { layout(); redraw(); }, 350);
    });
    window.addEventListener('orientationchange', () => setTimeout(layout, 120));

    // An opaque canvas doesn't have to be blended with the page in each frame.
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, attributes) {
        if (this.id === 'canvas' && /webgl/i.test(type)) {
            attributes = Object.assign({}, attributes || {}, {
                alpha: false, antialias: false, preserveDrawingBuffer: false,
                powerPreference: currentPreset() === 'high' ? 'high-performance' : 'low-power',
            });
        }
        return getContext.call(this, type, attributes);
    };

    /***************************************************************************
     * 3. Timing.
     *
     *    The engine calls emscripten.sleep() whenever it has nothing to do.
     *    With setTimeout, browsers wait at least 4 ms each time, which cost
     *    more than half of the frame rate. So:
     *
     *      0        come back at once, after the browser had its turn
     *      FRAME    come back when the next frame is due
     *      FRAME+2  the same, but it's only for something that never stops moving
     *      other    sleep, but wake up early when there's input or a timer
     ***************************************************************************/

    const FRAME = 100001; // The same as WEB_FRAME in renpy/display/core.py.

    let fps = 60;
    let activeFrames = 0, activeTime = 0, lastFrame = 0; // For the frame rate display.
    let frameStart = 0;

    const channel = new MessageChannel();
    const soonQueue = [];
    channel.port1.onmessage = () => { const f = soonQueue.shift(); if (f) f(); };

    function soon(f) {
        soonQueue.push(f);
        channel.port2.postMessage(0);
    }

    // The menus have a background that never stops moving. On a phone, it's drawn
    // half as often while nobody touches anything.
    let touched = 0;
    for (const n of ['pointerdown', 'pointermove', 'keydown']) window.addEventListener(n, () => { touched = performance.now(); }, { capture: true, passive: true });
    const calm = () => fps > 30 && state > 0 && !!(state & (MAIN_MENU | IN_MENU)) && detected !== 'pc' && performance.now() - touched > 15000;

    // Clouds that move less than half a pixel each time look the same with half of
    // the frames. Everything else that never stops moving only gets fewer of them
    // when the phone has been put away. (The engine only asks for this on phones and
    // tablets.)
    const half = (kind) => {
        if (fps <= 30 || kind !== 2) return false;
        const still = performance.now() - touched;
        return still > 45000 || (still > 1000 && !!window.ddlcPaint && window.ddlcPaint.speed < 15);
    };

    // Some displays have 90 pictures each second. 60 don't fit into that evenly.
    let period = 0, lastTick = 0;
    const ticks = [];
    function measure(time) {
        ticks.push(time - lastTick);
        lastTick = time;
        if (ticks.length < 31) return;
        period = ticks.sort((a, b) => a - b)[3]; // Some of them are missed when there is much to do.
        ticks.length = 0;
    }

    function nextFrame(run, kind) {
        const slow = calm() || half(kind);
        const step = slow ? 1000 / 30 : fps === 60 && period > 9.5 && period < 13.5 ? period : 1000 / fps;
        const now = performance.now();
        if (now - lastFrame < 100) { activeFrames++; activeTime += now - lastFrame; }
        lastFrame = now;

        if (document.hidden) {
            setTimeout(run, 200);
            return;
        }

        // Late already: go on at once, waiting for the display would halve
        // the frame rate.
        if (now - frameStart >= step) {
            frameStart = now;
            soon(run);
            return;
        }

        const due = frameStart + step - Math.min(4.5, step * 0.3);
        let done = false;

        const go = () => {
            if (done) return;
            done = true;
            clearTimeout(guard);
            frameStart = performance.now();
            run();
        };

        const tick = (time) => {
            if (done) return;
            measure(time);
            if (performance.now() >= due) go();
            else requestAnimationFrame(tick);
        };

        // In case the browser doesn't show the page and stops drawing.
        const guard = setTimeout(go, step + 100);

        // With 30 frames on a display with 120 Hz, there's nothing to do in most
        // of its cycles, so don't even ask for them.
        const rest = due - performance.now();
        if (rest > 12) setTimeout(() => requestAnimationFrame(tick), rest - 6);
        else requestAnimationFrame(tick);
    }

    let sleeper = null;

    window.ddlcSleep = function (run, ms) {
        if (ms >= FRAME) return nextFrame(run, ms - FRAME);
        if (!(ms > 0)) return soon(run);

        // The timer can fire while an early wake-up is already on its way. The
        // engine must never be woken up twice.
        let done = false;
        const go = () => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            if (sleeper === go) sleeper = null;
            run();
        };
        const timer = setTimeout(go, ms);
        sleeper = go;
    };

    window.ddlcWake = function () {
        if (!sleeper) return;
        const go = sleeper;
        sleeper = null;
        soon(go);
    };

    /***************************************************************************
     * 4. Talking to the game.
     ***************************************************************************/

    // The bits of renpy.ddlc_web.periodic().
    const MAIN_MENU = 1, IN_MENU = 2, QUICK = 4, SKIPPING = 8, AUTO = 16, OPEN = 64, SEARCH = 128;
    let state = -1;

    function python(code) {
        if (!window.renpy_exec || !running()) return Promise.reject(new Error('The game is not running.'));
        const p = window.renpy_exec(code);
        window.ddlcWake(); // event_wait() looks for commands when it wakes up.
        return p;
    }

    function press(name) {
        python('result = renpy.ddlc_web.button(' + JSON.stringify(name) + ')').catch(() => { });
    }

    function redraw() {
        if (running()) python('renpy.display.interface.force_redraw = True\nresult = 1').catch(() => { });
    }
    window.ddlcRedraw = redraw;

    window.ddlcState = function (s) {
        state = s;
        if (s & AUTO) wakeLock();
        else if (lock) { lock.release(); lock = null; }
        document.documentElement.dataset.search = s & SEARCH ? '1' : '0';
        // On phones, the button in the corner comes and goes with the menu of the
        // game.
        document.documentElement.dataset.corner = s & (MAIN_MENU | IN_MENU | OPEN) ? '1' : '0';
        if (!bundled && s & QUICK) setTimeout(keepBundle, 3000);
    };

    // While the text goes on by itself, the display stays on.
    let lock = null;
    async function wakeLock() {
        try {
            if (!lock && navigator.wakeLock && !document.hidden && started && state >= 0 && state & AUTO) {
                lock = await navigator.wakeLock.request('screen');
                lock.addEventListener('release', () => { lock = null; });
            }
        } catch (e) { /* Not important. */ }
    }

    document.addEventListener('visibilitychange', () => {
        if (document.hidden) return;
        redraw();
        wakeLock();
    });
    window.addEventListener('pageshow', redraw);

    /***************************************************************************
     * 5. The folder "characters".
     *
     *    It's kept in the browser, together
     *    with the save files (see engine-pre.js).
     ***************************************************************************/

    let folderReady = false;

    const exists = (path) => { try { FS.stat(path); return true; } catch (e) { return false; } };
    const running = () => typeof FS !== 'undefined' && folderReady;

    const FOLDER = '/characters/';

    function characters() {
        try {
            return FS.readdir(FOLDER).filter((n) => !n.startsWith('.')).sort();
        } catch (e) { return []; }
    }

    function storeFolder() {
        try { FS.syncfs(false, () => { }); } catch (e) { /* It's done with the next save. */ }
    }

    // Called by renpy.ddlc_web.start(), after the archive of the player has been
    // unpacked, and before the game is read.
    window.ddlcRestoreFolder = function () {
        const place = (full, data) => {
            FS.mkdirTree(full.slice(0, full.lastIndexOf('/')));
            FS.writeFile(full, data, { canOwn: true });
        };

        // First DDLC, then the mod on top of it. The scripts of DDLC are put aside,
        // see add_ddlc() in renpy/mod_web.py.
        for (const [path, data] of baseFiles) {
            if (/^(cache\/|_ready)/.test(path)) continue;
            if (!/\.rpyc?$/.test(path)) place('/game/' + path, data);
            else if (!bundled) place('/ddlc/' + path, data);
        }
        baseFiles = null;

        const firstStart = !characters().length && !exists(SAVES + '/started');
        for (const [path, data] of gameFiles) {
            if (path.startsWith('../characters/')) { if (firstStart) place(path.slice(2), data); continue; }
            place('/game/' + path, data);
            if (path.endsWith('.rpyc') && exists('/game/' + path.slice(0, -1))) FS.unlink('/game/' + path.slice(0, -1));
        }
        if (firstStart) {
            for (const n of ['monika', 'natsuki', 'sayori', 'yuri']) if (!exists('/characters/' + n + '.chr') && exists('/game/' + n + '.chr')) place('/characters/' + n + '.chr', FS.readFile('/game/' + n + '.chr'));
            FS.writeFile(SAVES + '/started', '1');
        }
        gameFiles.clear();
        const list = '/game/renpyweb_remote_files.txt';
        FS.writeFile(list, FS.readFile(list, { encoding: 'utf8' }) + modLines.map((x) => x.join('\n') + '\n').join(''));
        folderReady = true;
        placeEarlyPictures();
        preloadPictures();
    };

    function showFolder() {
        if (!needGame()) return;
        const list = $('folderList');
        list.textContent = '';
        const names = characters();

        if (!names.length) {
            const li = document.createElement('li');
            li.className = 'empty';
            li.textContent = 'The folder is empty.';
            list.appendChild(li);
        }

        for (const n of names) {
            const li = document.createElement('li');
            const name = document.createElement('span');
            name.textContent = n;
            const open = document.createElement('button');
            open.textContent = 'Download';
            open.onclick = () => window.FSDownload(FOLDER + n);
            const del = document.createElement('button');
            del.textContent = 'Delete';
            del.className = 'danger';
            del.onclick = () => {
                try { FS.unlink(FOLDER + n); } catch (e) { /* It's gone already. */ }
                storeFolder();
                showFolder();
            };
            li.append(name, open, del);
            list.appendChild(li);
        }

        openPanel('folderPanel');
    }

    /***************************************************************************
     * 6. Panels, and the menu in the corner.
     ***************************************************************************/

    function openPanel(id) {
        for (const p of document.querySelectorAll('.panel')) p.hidden = p.id !== id;
    }
    function closePanels() { openPanel(''); }
    const panelOpen = () => !!document.querySelector('.panel:not([hidden])');

    window.ddlcAbout = () => openPanel('aboutPanel');

    // Asks inside the page: a browser dialog would stop the music and end
    // fullscreen mode.
    function ask(title, text, button) {
        return new Promise((resolve) => {
            $('askTitle').textContent = title;
            $('askText').textContent = text;
            $('askYes').textContent = button || 'OK';
            $('askNo').hidden = button === undefined;
            openPanel('askPanel');
            const done = (v) => () => { closePanels(); resolve(v); };
            $('askYes').onclick = done(true);
            $('askNo').onclick = done(false);
        });
    }

    function needGame() {
        if (running()) return true;
        ask('Start the game first', 'This only works while the game is running.');
        return false;
    }

    function showMenu() {
        for (const b of document.querySelectorAll('#menuPanel [data-graphics]')) {
            b.classList.toggle('on', b.dataset.graphics === currentPreset());
        }
        for (const b of document.querySelectorAll('#menuPanel [data-device]')) {
            b.classList.toggle('on', b.dataset.device === currentDevice());
        }
        $('fullscreenButton').textContent = isFullscreen() ? 'Leave full screen' : 'Full screen';
        openPanel('menuPanel');
    }

    async function reloadFor(what) {
        if (started && !await ask(what, 'The game has to start again for this. Anything you haven\'t saved in the game is lost.', 'Restart the game')) return false;
        return true;
    }

    /***************************************************************************
     * 8. Full screen.
     ***************************************************************************/

    const isStandalone = () => navigator.standalone === true ||
        matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches;
    const isFullscreen = () => !!(document.fullscreenElement || document.webkitFullscreenElement);

    // Keep the launcher upright, and turn the screen sideways only while a game runs.
    function lockGameOrientation() {
        if (detected !== 'mobile' || !screen.orientation || !screen.orientation.lock) return;
        try {
            const result = screen.orientation.lock('landscape');
            if (result && result.catch) result.catch(() => { });
        } catch (e) { /* Not supported on every mobile browser. */ }
    }

    function unlockGameOrientation() {
        try {
            if (screen.orientation && screen.orientation.unlock) screen.orientation.unlock();
        } catch (e) { /* Not supported on every mobile browser. */ }
    }

    // A previous game session may have left the app in landscape.
    unlockGameOrientation();

    function setFullscreen(on) {
        const root = document.documentElement;
        try {
            if (on && !isFullscreen()) {
                const f = root.requestFullscreen || root.webkitRequestFullscreen;
                const r = f && f.call(root, { navigationUI: 'hide' });
                if (r && r.then) {
                    r.then(() => {
                        // The game is wide. Phones would show it tiny otherwise.
                        if (detected === 'mobile' && Math.min(screen.width, screen.height) < 600) lockGameOrientation();
                        // Escape opens the menu of the game. (Chrome and Edge: hold it
                        // down to leave full screen.)
                        if (detected === 'pc' && navigator.keyboard && navigator.keyboard.lock) {
                            navigator.keyboard.lock(['Escape']).catch(() => { });
                        }
                    }).catch(() => { });
                }
            } else if (!on && isFullscreen()) {
                const f = document.exitFullscreen || document.webkitExitFullscreen;
                const r = f && f.call(document);
                if (r && r.catch) r.catch(() => { });
            }
        } catch (e) { /* Not available, for example on iPhones. */ }
    }
    window.ddlcSetFullscreen = setFullscreen;

    // Keep "Window / Fullscreen" in the settings of the game up to date.
    function tellFullscreen() {
        python('result = renpy.ddlc_web.set_fullscreen(' + (isFullscreen() ? 'True' : 'False') + ')').catch(() => { });
    }

    for (const ev of ['fullscreenchange', 'webkitfullscreenchange']) {
        document.addEventListener(ev, () => {
            layout();
            setTimeout(() => { layout(); tellFullscreen(); }, 500);
        });
    }

    /***************************************************************************
     * 9. Typing.
     *
     *    Phones and tablets only open their keyboard for a text field of the
     *    page. What's typed there is sent to the game as key presses. With a
     *    real keyboard, the player types right into the game.
     ***************************************************************************/

    let gameWantsText = false;
    let lastPointer = 'mouse';
    let typedText = null; // What the game has got so far. (null: we don't know.)

    function sendText(text, enter) {
        // Only what has changed.
        let same = 0;
        let back = 40;
        if (typedText !== null) {
            while (same < text.length && text[same] === typedText[same]) same++;
            back = typedText.length - same;
        }
        typedText = text;

        python('import pygame_sdl2 as pg\n' +
            'def key(k, u, pg=pg):\n' +
            '    for t in (pg.KEYDOWN, pg.KEYUP):\n' +
            '        pg.event.post(pg.event.Event(t, key=k, mod=0, unicode=u, scancode=0, repeat=False))\n' +
            'for _i in range(' + back + '):\n    key(pg.K_BACKSPACE, "\\b")\n' +
            'for _c in ' + JSON.stringify(text.slice(same)) + ':\n    pg.event.post(pg.event.Event(pg.TEXTINPUT, text=_c))\n' +
            (enter ? 'key(pg.K_RETURN, "\\r")\n' : '') + 'result = 1').catch((e) => console.error('text input', e));
    }

    window.ddlcShowNativeInput = function () {
        gameWantsText = true;
        if (currentDevice() === 'pc' && lastPointer !== 'touch') return;
        typedText = null;
        $('nameField').value = '';
        // The list of topics can be searched, but most of the time, nobody wants
        // to. Its text field is there after a touch.
        setTimeout(() => { if (gameWantsText && !(state & SEARCH)) $('nameBox').hidden = false; }, 200);
    };

    document.addEventListener('pointerup', (e) => {
        if (!gameWantsText || !(state & SEARCH) || e.target !== $('canvas') || !$('nameBox').hidden) return;
        const box = $('canvas').getBoundingClientRect();
        if ((e.clientX - box.left) / box.width < 0.55 || (e.clientY - box.top) / box.height > 0.09) return;
        $('nameBox').hidden = false;
        $('nameField').focus();
    });

    window.ddlcHideNativeInput = function () {
        gameWantsText = false;
        $('nameField').blur();
        $('nameBox').hidden = true;
        typing = false;
        setTimeout(layout, 300);
    };

    /***************************************************************************
     * 10. Loading.
     ***************************************************************************/

    const parts = { files: [0, 1], engine: [0, 15153274], game: [0, 8900000], unpack: [0, 1], script: [0, 1] };
    let loadingNote = '';

    function showProgress() {
        const f = (p) => Math.min(1, parts[p][1] ? parts[p][0] / parts[p][1] : 0);
        const download = (f('files') * (firstTime ? 2 : 1) + f('engine') + f('game')) / (firstTime ? 4 : 3);
        const percent = Math.round(firstTime ? download * 45 + f('unpack') * 5 + f('script') * 50
            : download * 55 + f('unpack') * 15 + f('script') * 30);
        $('loadingBar').style.width = percent + '%';
        $('loadingText').textContent = loadingNote || (firstTime
            ? download < 1 ? 'Reading the mod\u2026 ' : 'Setting everything up. This is only needed once\u2026 '
            : download < 1 ? 'Loading\u2026 ' : 'Starting\u2026 ') + percent + '%';
        // The connection is free while the engine is starting.
        if (download >= 1) preloadPictures();
    }

    window.ddlcProgress = function (part, done, total) {
        parts[part] = [done, total || parts[part][1]];
        showProgress();
    };

    window.ddlcLoaded = function () {
        const l = $('loading');
        if (!l) return;
        document.documentElement.dataset.running = '1';
        wakeLock();
        l.classList.add('gone');
        setTimeout(() => l.remove(), 500);
        layout();
        if (isFullscreen()) setTimeout(tellFullscreen, 1000);
    };

    window.ddlcError = function (text) {
        $('errorText').textContent = text;
        const copy = $('copyError');
        copy.textContent = 'Copy error';
        copy.onclick = async () => {
            const value = $('errorText').textContent;
            try {
                if (!navigator.clipboard || !navigator.clipboard.writeText) throw new Error('Clipboard API unavailable');
                await navigator.clipboard.writeText(value);
            } catch (e) {
                const area = document.createElement('textarea');
                area.value = value;
                area.setAttribute('readonly', '');
                area.style.position = 'fixed';
                area.style.opacity = '0';
                document.body.appendChild(area);
                area.select();
                const ok = document.execCommand('copy');
                area.remove();
                if (!ok) {
                    copy.textContent = 'Copy failed';
                    return;
                }
            }
            copy.textContent = 'Copied!';
            setTimeout(() => { if (copy.isConnected) copy.textContent = 'Copy error'; }, 1800);
        };
        openPanel('errorPanel');
    };

    function start(preset) {
        if (started) return;
        started = true;

        settings.set('mod_preset', preset);
        applyPreset();

        // These all need the tap that got us here.
        if (detected === 'mobile') {
            if (!isStandalone()) setFullscreen(true);
            else lockGameOrientation();
        }
        try {
            const c = new (window.AudioContext || window.webkitAudioContext)();
            const s = c.createBufferSource();
            s.buffer = c.createBuffer(1, 1, 22050);
            s.connect(c.destination);
            s.start(0);
            c.resume().then(() => c.close()).catch(() => { });
        } catch (e) { /* ignore */ }
        // Ask the browser not to throw the save files away.
        try { navigator.storage.persist().catch(() => { }); } catch (e) { /* ignore */ }

        // The back button of Android opens the menu, and doesn't end the game.
        // (Pressed twice, it does.)
        if (/Android/.test(navigator.userAgent)) {
            if (history.state !== 'game') history.pushState('game', '');
            window.addEventListener('popstate', () => {
                if (leaving) return;
                history.pushState('game', '');
                if (panelOpen()) closePanels();
                else python('result = renpy.ddlc_web.back()').catch(() => { });
            });
        }

        $('intro').remove();
        $('loading').hidden = false;
        $('canvas').hidden = false;
        showProgress();
        lastLayout = ''; // It can only be measured now.
        layout();

        const add = (src, next) => {
            const s = document.createElement('script');
            s.src = src;
            s.onload = next;
            s.onerror = () => window.ddlcError('Could not load ' + src + '. Please check your internet connection.');
            document.body.appendChild(s);
        };

        // Get these on their way, they're needed next.
        for (const f of ['renpy.wasm', 'renpy.data', GAME_ZIP]) {
            fetch(f, { priority: 'low' }).then(async (r) => {
                const reader = r.body.getReader();
                while (!(await reader.read()).done) { /* The service worker keeps it. */ }
            }).catch(() => { });
        }

        resetReady.then(getGame).then(() => add('engine-pre.js?v=' + VERSION, () => {
            window.atExit = gameExited;
            add(ENGINE);
        })).catch((e) => {
            console.error(e);
            window.ddlcError(title + ' could not be loaded. (' + (e.message || e) + ')');
        });
    }

    /***************************************************************************
     * 11. Leaving.
     ***************************************************************************/

    function sync(then) {
        let done = false;
        const go = () => { if (!done) { done = true; then(); } };
        try { FS.syncfs(false, go); } catch (e) { go(); }
        setTimeout(go, 4000);
    }

    // The browser can bring a page back exactly as it was when it was left, also in
    // the middle of leaving. Then nothing would work any more, so start afresh.
    window.addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });

    let leaving = false;

    // Back to all games.
    async function goHome() {
        const go = () => {
            unlockGameOrientation();
            // Really back, so that the back button of Home doesn't lead here again.
            let from = '';
            try { from = new URL(document.referrer); } catch (e) { /* It was opened directly. */ }
            const target = new URL('index.html', location.href);
            const n = history.state === 'game' ? 2 : 1;
            if (from && from.origin === target.origin && from.pathname.replace(/index\.html$/, '') === target.pathname.replace(/index\.html$/, '') && history.length > n) {
                const timer = setTimeout(() => location.replace(target), 1500);
                window.addEventListener('pagehide', () => clearTimeout(timer));
                history.go(-n);
            } else location.replace(target);
        };
        if (leaving) return;
        if (started && running()) {
            if (!await ask('Back to all games?', 'Anything you haven\'t saved in the game is lost.', 'Leave the game')) return;
            leaving = true;
            sync(go);
            return;
        }
        leaving = true;
        go();
    }

    // Skips everything until something has to be decided.
    function skipToChoice() {
        closePanels();
        if (!running() || !(state & QUICK) || state & (MAIN_MENU | IN_MENU)) {
            ask('Not possible right now', 'Start the story first. Then this skips to the next choice.');
            return;
        }
        python('import renpy\nresult = renpy.ddlc_web.skip(True)').catch(() => { });
    }

    function gameExited() {
        leaving = true;
        unlockGameOrientation();
        // It never got as far as showing something.
        if ($('loading')) { sync(() => failed_(lastWords())); return; }
        sync(() => {
            closePanels();
            $('exit').hidden = false;
            $('exit').addEventListener('click', () => location.reload(), { once: true });
        });
    }

    async function eraseEverything() {
        if (!await ask('Erase everything?', 'All save files of this mod on this device are deleted. This can\'t be undone. The mod is kept.', 'Erase')) return;
        leaving = true;
        folderReady = false;
        await wipe();
        location.reload();
    }

    /***************************************************************************
     * 12. Storage.
     ***************************************************************************/

    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    // Everything the game remembers. Other games on this site have their own.
    const SAVES = ddlcImport.savesOf(ID);
    window.ddlcSaves = SAVES;

    // The files of the game, its pictures, and its music.
    const FILES = ddlcImport.filesOf(ID);

    // Changing this erases everything once on every device: the games, their save
    // files and the settings. Home does it, the other pages go there first.
    const RESET = '2026-12-25-all';

    const resetReady = (async () => {
        // A browser that can't remember this would do it every time.
        try {
            if (localStorage.getItem('ddlc_reset') === RESET) return;
            localStorage.setItem('ddlc_reset', 'started');
            if (localStorage.getItem('ddlc_reset') !== 'started') return;
        } catch (e) { return; }

        location.replace('index.html');
        await new Promise(() => { }); // This page doesn't go on.
    })().catch((e) => console.error(e));

    function wipe() {
        return new Promise((resolve) => {
            try {
                const r = indexedDB.deleteDatabase(SAVES);
                r.onsuccess = r.onerror = r.onblocked = () => resolve();
            } catch (e) { resolve(); }
        });
    }

    let catalogPromise = null;

    function catalog() {
        if (!catalogPromise) {
            catalogPromise = fetch('pwa_catalog.json?v=' + VERSION).then((r) => r.json()).then(async (c) => {
                const mod = await modIndex();
                if (!mod) throw new Error('its files are missing');
                const site = {}, ddlc = {};
                c.files.forEach((f, i) => { if (f.startsWith('game/')) ddlc[f.slice(5)] = [c.sizes[i], 1]; else site[f] = c.sizes[i]; });
                return { source: MOD, original: 'game/', site, core: mod.core, remote: { ...ddlc, ...mod.remote }, lines: mod.lines, mod, id: PREPARED + '-' + mod.id };
            });
            catalogPromise.catch(() => { catalogPromise = null; });
        }
        return catalogPromise;
    }

    const encode = (f) => f.split('/').map(encodeURIComponent).join('/');

    /***************************************************************************
     * The mod: its name, its picture, and removing it.
     ***************************************************************************/

    const MOD = ddlcImport.placeOf(ID);

    async function modIndex() {
        try {
            const hit = await caches.match(MOD + '_index.json');
            return hit ? await hit.json() : null;
        } catch (e) { return null; }
    }

    let info = null;

    async function showMod() {
        info = (await ddlcImport.mods()).find((m) => m.id === ID);
        if (!info || !await modIndex()) { location.replace('index.html'); return; }
        title = info.name;
        document.title = title;
        window.ddlcTitle = title;
        $('modName').textContent = title;
        const picture = await ddlcImport.iconOf(ID);
        if (picture) $('modIcon').src = picture;
        $('needDDLC').hidden = await ddlcImport.base();
    }

    function editMod() {
        $('editName').value = info.name;
        openPanel('editPanel');
    }

    async function saveEdit() {
        const name = $('editName').value.trim();
        if (name) await ddlcImport.change(ID, { ...info, name: name.slice(0, 60) });
        closePanels();
        showMod();
    }

    async function choosePicture(file) {
        $('pictureFile').value = '';
        if (!file) return;
        try {
            await ddlcImport.change(ID, info, await ddlcImport.icon(file));
            showMod();
        } catch (e) { ask('That didn\'t work', 'This file isn\'t a picture.'); }
    }

    async function removeMod() {
        if (!await ask('Remove this mod?', 'The mod is deleted from this device. Your save files are kept. To play again, you need its ZIP file.', 'Remove')) return;
        leaving = true;
        await ddlcImport.remove(ID);
        location.replace('index.html');
    }

    /***************************************************************************
     * When a mod doesn't work.
     ***************************************************************************/

    // The last thing the engine has said about an error.
    function lastWords() {
        const log = window.ddlcLog || [];
        const errors = log.filter((l) => /^\s*\w*(Error|Exception)\b.*:|^File "game\/|^Exception/.test(l));
        return errors.slice(-3).join('\n').slice(0, 500);
    }

    function failed_(details) {
        window.ddlcError('This mod doesn\'t work in this player yet, sorry. It was made for computers, and something in it can\'t be adapted automatically.' + (details ? '\n\nDetails: ' + details : ''));
    }

    /***************************************************************************
     * Videos.
     *
     *    Called by movie_cutscene() in renpy/mod_web.py. The browser plays the
     *    video on top of the game. A touch, a click or a key ends it.
     ***************************************************************************/

    let video = null;

    window.ddlcMovie = async function (path) {
        window.ddlcMovieDone = false;
        const end = () => { window.ddlcMovieDone = true; };

        try {
            const el = video = document.createElement('video');
            el.id = 'movie';
            el.playsInline = true;
            // The file has a space in its name where the script has a "_", so the
            // original can't play it on every computer.
            const plain = (n) => n.toLowerCase().replace(/^\//, '').replace(/[ _]/g, '');
            const file = Object.keys((await catalog()).remote).find((f) => plain(f) === plain(path));
            const hit = await (await store()).match(await address(file));
            const link = URL.createObjectURL(await hit.blob());
            el.src = link;
            el.onended = el.onerror = end;
            $('stage').after(el);
            const opened = Date.now();
            el.onclick = () => { if (el.paused) el.play().catch(end); else if (Date.now() - opened > 800) end(); };
            // Some browsers only play a video with sound after a touch.
            await el.play().catch(() => { el.controls = true; });
        } catch (e) { console.warn('video', e); end(); }
    };

    window.ddlcMovieEnd = function () {
        if (!video) return;
        video.pause();
        URL.revokeObjectURL(video.src);
        video.remove();
        video = null;
    };

    window.addEventListener('keydown', (e) => {
        if (video && /^(Enter| |Escape)$/.test(e.key)) { e.preventDefault(); e.stopPropagation(); window.ddlcMovieDone = true; }
    }, true);

    // Where a file of the game folder comes from: the pictures and the music of
    // DDLC from the other game on this site, everything else from
    // the ZIP file.
    async function address(f) {
        const { source, original, core, remote } = await catalog();
        return !(f in core) && (!remote[f] || remote[f][1]) ? new URL(original + encode(f), location.href).href : source + encode(f.replace(/^\.\.\//, '__up/'));
    }

    const store = () => caches.open(FILES);

    async function stored(f) {
        try { return !!await caches.match(await address(f)); } catch (e) { return false; }
    }

    // GitHub doesn't like it when somebody wants too much at once. Then all
    // downloads take a break.
    let breakUntil = 0;
    let breaks = 0;

    async function getFile(f, priority) {
        const where = await address(f);

        try {
            const hit = await caches.match(where);
            if (hit) return new Uint8Array(await hit.arrayBuffer());
        } catch (e) { /* Private windows may not have a storage. */ }

        const signal = AbortSignal.timeout ? AbortSignal.timeout(90000) : undefined;
        const r = await fetch(where, { priority: priority || 'auto', signal, credentials: 'omit' });

        if (r.status === 429 && Date.now() > breakUntil) {
            breakUntil = Date.now() + Math.min(60000, 3000 * 2 ** breaks++);
        }
        if (!r.ok) throw new Error('Status ' + r.status);

        const data = await r.arrayBuffer();
        breaks = Math.max(0, breaks - 0.02);

        // Each file is downloaded once, and then kept.
        try { await (await store()).put(where, new Response(data.slice(0))); } catch (e) { /* The device is full. */ }
        return new Uint8Array(data);
    }

    // Until it works. Returns null if the page is about to be closed.
    async function getForSure(f, priority, trouble) {
        for (let n = 0; !leaving; n++) {
            while (Date.now() < breakUntil && !leaving) await pause(500);
            try {
                return await getFile(f, priority);
            } catch (e) {
                if (n >= 3 && /404/.test(e.message)) throw e; // It won't get better.
                if (trouble) trouble(e, n);
                await Promise.race([
                    pause(Math.min(20000, 1000 * 2 ** n)),
                    new Promise((resolve) => window.addEventListener('online', resolve, { once: true })),
                ]);
            }
        }
        return null;
    }

    async function inParallel(items, n, work) {
        const queue = items.slice();
        await Promise.all(Array.from({ length: n }, async () => {
            while (queue.length && !leaving) await work(queue.shift());
        }));
    }

    // The scripts and everything else the game needs before it can start.
    const gameFiles = new Map();
    let baseFiles = null; // What DDLC has in its folder, except for the pictures and the music.
    let modLines = []; // The pictures and the music of the mod, for the engine.
    let firstTime = false;
    let bundled = false;

    const bundleName = async () => new URL('bundle-' + (await catalog()).id, location.href).href;

    async function getGame() {
        const { core: coreFiles, lines, mod } = await catalog();
        const core = Object.keys(coreFiles);
        modLines = lines;
        window.ddlcMod = true;
        window.ddlcComplete = !!mod.complete;
        window.ddlcPython3 = !!mod.python3;

        baseFiles = await ddlcImport.basePack();
        if (!baseFiles) throw new Error('DDLC is missing. Please add it on Home first');

        // Later, there's one file with all of it, ready to use.
        try {
            const hit = await caches.match(await bundleName());
            if (hit) {
                const all = new Uint8Array(await hit.arrayBuffer());
                const size = new DataView(all.buffer).getUint32(0);
                let at = 4 + size;
                for (const [path, length] of JSON.parse(new TextDecoder().decode(all.subarray(4, at)))) {
                    gameFiles.set(path, all.slice(at, at + length));
                    at += length;
                }
                bundled = true;
                window.ddlcPrepared = true;
                window.ddlcProgress('files', 1, 1);
                return;
            }
        } catch (e) { console.warn('bundle', e); gameFiles.clear(); }

        firstTime = true;
        let done = 0;

        await inParallel(core, 6, async (f) => {
            const data = await getForSure(f, 'auto', (e, n) => {
                loadingNote = navigator.onLine === false ? 'No internet connection. Waiting…'
                    : breakUntil > Date.now() ? 'GitHub needs a short break. It goes on by itself…'
                        : n > 1 ? 'The connection is slow. Trying again…' : '';
                showProgress();
            });
            if (!data) return;
            gameFiles.set(f, data);
            if (Date.now() > breakUntil) loadingNote = '';
            window.ddlcProgress('files', ++done, core.length);
        });
        loadingNote = '';
    }

    // The engine has translated the scripts now. Keep the result, that saves most
    // of the time the next time.
    async function keepBundle() {
        if (bundled || !running() || leaving) return;
        bundled = true;

        try {
            const core = Object.keys((await catalog()).core);
            const paths = [];
            const add = (dir) => {
                for (const n of FS.readdir(dir)) {
                    if (n === '.' || n === '..') continue;
                    const p = dir + '/' + n;
                    if (p !== '/game/cache' && !/^\/game\/(images|saves)$/.test(p) && dir !== '/game/cache' && FS.isDir(FS.stat(p).mode)) { add(p); continue; }
                    if (/\.rpym?c$/.test(n) || (dir === '/game/cache' && !FS.isDir(FS.stat(p).mode))) paths.push(p.slice(6));
                }
            };
            add('/game');
            if (exists('/game/cache')) add('/game/cache');
            for (const f of core) if (!/\.(rpyc?|rpymc?)$/.test(f) && !f.startsWith('../') && exists('/game/' + f)) paths.push(f);

            const files = paths.map((p) => FS.readFile('/game/' + p));
            const head = new TextEncoder().encode(JSON.stringify(paths.map((p, i) => [p, files[i].length])));
            const size = new DataView(new ArrayBuffer(4));
            size.setUint32(0, head.length);

            const cache = await store();
            const name = await bundleName();
            await cache.put(name, new Response(new Blob([size.buffer, head, ...files])));

            // Bundles of older versions, and what's in this one.
            for (const r of await cache.keys()) if (r.url.includes('/bundle-') && r.url !== name) await cache.delete(r);
        } catch (e) {
            console.warn('bundle', e);
        }
    }

    /***************************************************************************
     * 13. Pictures.
     *
     *    They're downloaded one by one. The game never shows a picture before
     *    it's completely there: it asks for what it needs and waits (see
     *    "Pictures" in renpy/webloader.py). So that this hardly ever happens,
     *    the characters and the places they're at are fetched in the
     *    background, starting before the game does.
     ***************************************************************************/

    // Which pictures are put into memory in advance, and stay there. The others
    // are only there while they're needed.
    const keepPictures = () => ['gui/'];

    // Music and sounds, called by the engine.
    window.ddlcFile = (path) => getFile(path.replace(/^.*?game\//, ''), 'high');

    // Called by renpy.ddlc_web.quality().
    Object.defineProperty(window, 'ddlcKeep', { get: () => JSON.stringify(keepPictures()) });

    const onTheWay = new Map(); // The downloads, by path.
    const early = new Map(); // What has arrived before the game folder was there.
    const urgent = new Set(); // What the game is waiting for.
    const failed = new Set(); // What the game wanted, but couldn't be downloaded.

    const there = (path) => early.has(path) || (running() && exists(path));

    function placePicture(path, data) {
        if (!running()) {
            early.set(path, data);
        } else if (!exists(path)) {
            FS.mkdirTree(path.slice(0, path.lastIndexOf('/')));
            FS.writeFile(path, data, { canOwn: true });
        }
    }

    function placeEarlyPictures() {
        for (const [path, data] of early) placePicture(path, data);
        early.clear();
    }

    function downloadPicture(path, priority) {
        if (!onTheWay.has(path)) {
            onTheWay.set(path, (async () => {
                try {
                    placePicture(path, await getFile(path.slice('/game/'.length), priority));
                } finally {
                    onTheWay.delete(path);
                }
            })());
        }
        return onTheWay.get(path);
    }

    // While the game isn't waiting for anything: first what it's going to need
    // soon, then everything else.
    const nearby = [];
    let background = [];
    let fetching = 0;
    let resting = false; // The connection is down.

    function fetchMore() {
        while (fetching < 4 && !urgent.size && !resting && !leaving) {
            const path = nearby.shift() || background.shift();
            if (!path) return;
            if (there(path) || onTheWay.has(path)) continue;
            fetching++;
            downloadPicture(path, 'low').catch(() => {
                resting = true;
                background.unshift(path);
            }).then(() => { fetching--; fetchMore(); });
        }
    }

    // What the game can't go on without.
    async function getPicture(path) {
        if (urgent.has(path)) return;
        urgent.add(path);
        showWaiting();

        for (let n = 0; ; n++) {
            try {
                await downloadPicture(path, 'high');
                // If the connection has just come back, get the others, too.
                if (failed.delete(path) || resting) retryPictures();
                break;
            } catch (e) {
                // Another try, unless it's clear that the connection is down.
                if (n >= 3 || failed.size || navigator.onLine === false) {
                    failed.add(path);
                    break;
                }
                await pause(300 << n);
            }
        }

        urgent.delete(path);
        showWaiting();
        window.ddlcWake();
        fetchMore();
    }

    // Called by the game, with paths inside the game folder.
    window.ddlcPictures = function (files, notYet) {
        const paths = files.map((f) => '/game/' + f).filter((path) => !exists(path));
        if (notYet) {
            nearby.push(...paths);
            fetchMore();
        } else {
            for (const path of paths) getPicture(path);
        }
    };

    // Is there no hope for these at the moment?
    window.ddlcFailed = (files) => files.every((f) => failed.has('/game/' + f)) ? 1 : 0;

    function retryPictures() {
        for (const path of [...failed]) getPicture(path);
        resting = false;
        fetchMore();
    }
    setInterval(retryPictures, 5000);
    window.addEventListener('online', retryPictures);

    // Tells the player why nothing happens, but only if it takes a while.
    let waitingTimer = 0;

    function showWaiting() {
        const el = $('waiting');
        if (urgent.size) {
            if (!waitingTimer && el.hidden) {
                waitingTimer = setTimeout(() => {
                    waitingTimer = 0;
                    if (!urgent.size) return;
                    el.textContent = 'Loading pictures…';
                    el.hidden = false;
                }, 400);
            }
        } else {
            clearTimeout(waitingTimer);
            waitingTimer = 0;
            el.textContent = 'No connection. Some pictures are missing.';
            el.hidden = !failed.size;
        }
    }

    let preloading = false;

    async function preloadPictures() {
        if (preloading) return;
        preloading = true;

        try {
            const files = Object.keys((await catalog()).remote);
            const list = keepPictures();
            const place = (f) => list.findIndex((p) => f.startsWith(p));

            background = files.filter((f) => place(f) >= 0).sort((a, b) => place(a) - place(b)).map((f) => '/game/' + f);
            fetchMore();
        } catch (e) { console.warn('preload', e); }
    }

    /***************************************************************************
     * 14. Playing without internet.
     *
     *    Everything is downloaded once, in the background, and stays on the
     *    device: the player itself (kept by the service worker), the scripts of
     *    the game, and its pictures and music.
     ***************************************************************************/

    const url = (f) => encode(f);
    const pathOf = (f) => new URL(url(f), location.href).pathname;

    const SAVED = '\u2713 Saved on this device. You can play without internet.';
    let savedText = '';

    function showSaved(text) {
        savedText = text;
        for (const el of document.querySelectorAll('.saved')) {
            el.textContent = text;
            el.classList.toggle('done', text === SAVED);
        }
    }

    async function filesOnDevice() {
        const have = new Set();
        for (const name of await caches.keys()) {
            for (const r of await (await caches.open(name)).keys()) have.add(r.url);
        }
        return have;
    }

    // Does the game need the connection for itself at the moment?
    const busy = () => urgent.size || nearby.length || background.length || fetching || (started && !running());

    // Until its own service worker is there, the one of DDLC looks after this page.
    const ownWorker = () => (navigator.serviceWorker.controller || {}).scriptURL === new URL('service-worker.js', location.href).href;

    let saving = false;

    async function saveEverything() {
        if (saving || !await modIndex()) return;
        saving = true;

        try {
            if (!('caches' in window) || !('serviceWorker' in navigator)) {
                showSaved('This browser can\'t keep the game for playing without internet.');
                return;
            }

            await navigator.serviceWorker.ready;
            for (let n = 0; n < 100 && !ownWorker(); n++) await pause(200);

            const { site, core, remote } = await catalog();
            const bundle = await bundleName();

            // First what's needed for the start, then the pictures in the order
            // they'll probably be needed, and the music.
            const all = [];
            for (const f in site) all.push({ f, size: site[f], where: new URL(url(f), location.href).href, own: true });
            const coreFiles = [];
            for (const f in core) coreFiles.push({ f, size: core[f], where: await address(f) });
            const list = keepPictures();
            const place = (f) => { const i = list.findIndex((p) => f.startsWith(p)); return i < 0 ? list.length : i; };
            const later = [];
            for (const f in remote) later.push({ f, size: remote[f][0], where: await address(f) });
            later.sort((a, b) => place(a.f) - place(b.f));

            for (let before = Infinity; ;) {
                const have = await filesOnDevice();
                const wanted = [...all, ...(have.has(bundle) ? [] : coreFiles), ...later];
                const total = wanted.reduce((a, x) => a + x.size, 0);
                const missing = wanted.filter((x) => !have.has(x.where));
                const size = missing.reduce((a, x) => a + x.size, 0);

                if (!missing.length) {
                    showSaved(SAVED);
                    return;
                }

                // The second look finds what couldn't be written.
                if (missing.length >= before || !await enoughSpace(size)) {
                    showSaved('There isn\'t enough free space on this device to save the whole game. It still works with internet.');
                    return;
                }
                before = missing.length;

                await saveFiles(missing, total - size, total);
                if (leaving) return;
                await pause(1500);
            }
        } catch (e) {
            console.warn('offline', e);
        } finally {
            saving = false;
        }
    }

    async function enoughSpace(size) {
        try {
            await navigator.storage.persist();
        } catch (e) { /* ignore */ }
        try {
            const { quota, usage } = await navigator.storage.estimate();
            return !quota || quota - usage > size * 1.05;
        } catch (e) { return true; }
    }

    async function saveFiles(files, done, total) {
        const show = () => {
            const percent = Math.min(99, Math.floor(100 * done / total));
            showSaved((navigator.onLine === false ? 'No internet. Saved so far: '
                : Date.now() < breakUntil ? 'GitHub needs a short break. It goes on by itself\u2026 '
                    : 'Saving the game for playing without internet\u2026 ') + percent + '%');
        };
        show();
        const timer = setInterval(show, 2000);

        let lanes = 0;

        const lane = async () => {
            lanes++;
            while (files.length && !leaving) {
                // The game goes first, and doesn't have to share for long.
                if (busy()) { await pause(300); continue; }
                if (started && lanes > 2) break;

                const x = files.shift();

                if (x.own) {
                    for (let n = 0; !leaving; n++) {
                        try {
                            const r = await fetch(url(x.f), { priority: 'low' });
                            if (!r.ok) throw new Error('Status ' + r.status);
                            const reader = r.body.getReader();
                            while (!(await reader.read()).done) { /* The service worker keeps it. */ }
                            break;
                        } catch (e) { await pause(Math.min(20000, 1000 * 2 ** n)); }
                    }
                } else if (!await stored(x.f)) {
                    try { await getForSure(x.f, 'low', show); } catch (e) { console.warn(x.f, e); }
                }

                done += x.size;
                show();
            }
            lanes--;
        };

        try {
            await Promise.all(Array.from({ length: 5 }, lane));
        } finally {
            clearInterval(timer);
        }
    }

    // The service worker starts the page from the device, and gets a new version
    // in the background. The page changes to it if the game isn't running yet.
    async function changeToNewest() {
        try {
            for (const name of await caches.keys()) {
                const version = Number((/^ddlc-shell-(\d+)$/.exec(name) || [])[1]);
                if (!(version > Number(VERSION)) || !await (await caches.open(name)).match('complete')) continue;
                if (started || sessionStorage.getItem('ddlc_version') === String(version)) return;
                sessionStorage.setItem('ddlc_version', version); // Only once.
                location.reload();
                return;
            }
        } catch (e) { /* It's there the next time. */ }
    }

    if ('serviceWorker' in navigator && location.protocol !== 'file:') {
        resetReady.then(() => navigator.serviceWorker.register('./service-worker.js', { updateViaCache: 'none' })).then((r) => {
            const watch = (w) => { if (w) w.addEventListener('statechange', () => { if (w.state === 'installed') changeToNewest(); }); };
            watch(r.installing);
            r.addEventListener('updatefound', () => watch(r.installing));
            changeToNewest();
        }).catch((e) => console.warn('service worker', e));
    }

    // Chrome, Edge and others offer to install the page as an app.
    let installPrompt = null;

    window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        installPrompt = e;
        showHomeHint();
    });
    window.addEventListener('appinstalled', () => { installPrompt = null; showHomeHint(); });

    function showHomeHint() {
        const el = $('homeHint');
        if (!el) return;
        el.hidden = isStandalone() || (detected === 'pc' && !installPrompt);
        $('homeHintIOS').hidden = !isIOS;
        $('homeHintOther').hidden = isIOS || !!installPrompt;
        $('installButton').hidden = !installPrompt;
    }

    /***************************************************************************
     * 15. Frame rate display.
     ***************************************************************************/

    let fpsTimer = 0;

    function toggleFps() {
        const el = $('fps');
        if (fpsTimer) {
            clearInterval(fpsTimer);
            fpsTimer = 0;
            el.hidden = true;
            return;
        }
        activeFrames = activeTime = 0;
        el.hidden = false;
        el.textContent = '…';
        fpsTimer = setInterval(() => {
            // Only the time in which the game draws something. In between, it sleeps.
            el.textContent = activeFrames > 2 ? Math.round(1000 * activeFrames / activeTime) + ' fps' : 'idle';
            activeFrames = activeTime = 0;
        }, 1000);
    }

    /***************************************************************************
     * 16. Fingers, mouse and keyboard.
     ***************************************************************************/

    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { /* ignore */ }

    for (const ev of ['gesturestart', 'gesturechange', 'gestureend']) {
        document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });
    }

    document.addEventListener('touchmove', (e) => {
        if (!e.target.closest('.scroll')) e.preventDefault();
    }, { passive: false });

    // Two quick taps are two taps, not a zoom.
    let lastTouch = 0;
    document.addEventListener('touchend', (e) => {
        const now = Date.now();
        if (now - lastTouch < 350 && !e.target.closest('input, button, a, .panel, #intro')) e.preventDefault();
        lastTouch = now;
    }, { passive: false });

    document.addEventListener('pointerdown', (e) => { lastPointer = e.pointerType || 'mouse'; }, true);

    const ACTIONS = {
        menu: () => (panelOpen() ? closePanels() : showMenu()),
        close: closePanels,
        folder: showFolder,
        about: () => openPanel('aboutPanel'),
        next: skipToChoice,
        remove: removeMod,
        edit: editMod,
        picture: () => $('pictureFile').click(),
        saveEdit,
        fullscreen: () => { closePanels(); setFullscreen(!isFullscreen()); },
        fps: () => { closePanels(); toggleFps(); },
        log: () => { if (needGame()) window.FSDownload('/log.txt', 'text/plain'); },
        erase: eraseEverything,
        home: goHome,
        reload: () => { leaving = true; location.reload(); },
    };

    document.addEventListener('DOMContentLoaded', () => {
        layout();

        // ---- The start page ----

        $('aboutText').innerHTML = $('legal').innerHTML;
        $('pictureFile').addEventListener('change', () => choosePicture($('pictureFile').files[0]));
        showMod();

        const showChoice = () => {
            for (const b of document.querySelectorAll('#devices [data-start]')) {
                b.classList.toggle('best', b.dataset.start === currentDevice());
            }
            for (const b of document.querySelectorAll('#graphics [data-preset]')) {
                const on = b.dataset.preset === currentPreset();
                b.classList.toggle('on', on);
                b.setAttribute('aria-pressed', on);
            }
            const p = document.querySelector('#graphics [data-preset="' + currentPreset() + '"]');
            $('graphicsText').textContent = p.dataset.text;
        };
        showChoice();

        $('graphics').addEventListener('click', (e) => {
            const b = e.target.closest('[data-preset]');
            if (!b) return;
            settings.set('mod_preset', b.dataset.preset);
            showChoice();
        });

        $('devices').addEventListener('click', (e) => {
            const b = e.target.closest('[data-start]');
            if (!b) return;
            settings.set('mod_device', b.dataset.start === detected ? 'auto' : b.dataset.start);
            start(currentPreset());
        });

        showHomeHint();
        if ($('installButton')) $('installButton').addEventListener('click', () => {
            const p = installPrompt;
            installPrompt = null;
            if (p) p.prompt();
            showHomeHint();
        });

        // An app on the Home Screen of an iPhone or iPad has its own storage. So
        // in Safari, there's no point in saving everything before the game is
        // really played there.
        if (!isIOS || isStandalone()) setTimeout(saveEverything, 500);

        // ---- Buttons ----

        document.addEventListener('click', async (e) => {
            const b = e.target.closest('[data-do], #menuPanel [data-graphics], #menuPanel [data-device]');
            if (!b) return;

            if (b.dataset.do) ACTIONS[b.dataset.do]();
            else if (b.dataset.graphics) {
                if (b.dataset.graphics === currentPreset()) return;
                if (await reloadFor('Change the graphics?')) {
                    settings.set('mod_preset', b.dataset.graphics);
                    window.ddlcReload();
                }
            } else if (b.dataset.device) {
                if (b.dataset.device === currentDevice()) return;
                if (await reloadFor('Change the device mode?')) {
                    settings.set('mod_device', b.dataset.device === detected ? 'auto' : b.dataset.device);
                    window.ddlcReload();
                }
            }
        });

        // A click beside a panel closes it.
        for (const p of document.querySelectorAll('.panel')) {
            p.addEventListener('click', (e) => { if (e.target === p && !p.dataset.keep) closePanels(); });
        }

        // The black area around the game belongs to the game, too.
        $('stage').addEventListener('pointerup', (e) => {
            if (e.target === $('stage') && e.isPrimary && e.button === 0 && running()) press('dismiss');
        });

        // The engine listens to the whole window.
        for (const el of document.querySelectorAll('.panel, #nameBox, #menuButton')) {
            for (const ev of ['touchstart', 'touchend', 'touchcancel', 'mousedown', 'mouseup', 'mousemove', 'wheel', 'keypress', 'keyup', 'keydown']) {
                el.addEventListener(ev, (e) => { if (e.key !== 'Escape') e.stopPropagation(); }, { passive: true });
            }
        }

        // ---- The name ----

        const field = $('nameField');
        let timer = 0;

        field.addEventListener('focus', () => { typing = true; });
        field.addEventListener('blur', () => { typing = false; setTimeout(layout, 300); });
        $('nameBox').addEventListener('click', (e) => { if (e.target.tagName !== 'BUTTON') field.focus(); });
        field.addEventListener('input', (e) => {
            const name = field.value;
            clearTimeout(timer);
            timer = setTimeout(() => sendText(name, false), 150);
        });
        $('nameForm').addEventListener('submit', (e) => {
            e.preventDefault();
            clearTimeout(timer);
            const name = field.value;
            window.ddlcHideNativeInput();
            sendText(name, true);
        });

        // ---- Keyboard ----

        window.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && panelOpen()) {
                closePanels();
                e.stopImmediatePropagation();
                return;
            }
            if (!started || gameWantsText || panelOpen() || e.target.tagName === 'INPUT') return;
            const f = (e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.altKey && !e.metaKey;
            if (f || (e.key === 'Enter' && e.altKey)) {
                e.preventDefault();
                e.stopImmediatePropagation();
                if (!e.repeat) setFullscreen(!isFullscreen());
            }
        }, true);

        // With a mouse, the corner button is only there while it's moving.
        let idle = 0;
        const showCorner = () => {
            document.documentElement.dataset.mouse = '1';
            clearTimeout(idle);
            idle = setTimeout(() => { document.documentElement.dataset.mouse = '0'; }, 2500);
        };
        document.addEventListener('pointermove', (e) => { if (e.pointerType !== 'touch') showCorner(); }, { passive: true });
        document.addEventListener('pointerup', (e) => { if (e.pointerType === 'touch') setTimeout(showCorner, 50); }, { passive: true });
    });
})();
