/*
 * DDLC web port: everything the page does around the game.
 *
 * Loaded before renpy-pre.js and the engine. The Python half of the port is
 * renpy/ddlc_web.py, inside the game archive.
 */
(function () {
    'use strict';

    // The page, and the files of the engine it belongs to. The same numbers are in
    // service-worker.js, and the first one is in index.html, too.
    const VERSION = '45';
    const BUILD = '18';
    // The first version that prepares the scripts like this one does. What it has
    // prepared is still good, so nobody has to wait for that again.
    const PREPARED = '15';
    const ENGINE = 'renpy-' + BUILD + '.js';
    const GAME_ZIP = 'game-' + BUILD + '.zip';
    window.ddlcGameZip = GAME_ZIP;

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
        const d = settings.get('ddlc_device', '');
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
        const p = settings.get('ddlc_preset', '');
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
    const MAIN_MENU = 1, IN_MENU = 2, QUICK = 4, AUTO = 16, OPEN = 64;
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
        // On phones, the button in the corner comes and goes with the menu of the
        // game. It's also there while the game doesn't show its own button.
        document.documentElement.dataset.corner = s & (MAIN_MENU | IN_MENU | OPEN) || !(s & QUICK) ? '1' : '0';
        wakeLock(!!(s & AUTO));
    };

    // Automatic reading: the display shouldn't go dark in the meantime.
    let lock = null, lockWanted = false;
    async function wakeLock(on) {
        lockWanted = on;
        try {
            if (on && !lock && navigator.wakeLock && !document.hidden) {
                lock = await navigator.wakeLock.request('screen');
                lock.addEventListener('release', () => { lock = null; });
                if (!lockWanted && lock) lock.release();
            } else if (!on && lock) {
                await lock.release();
            }
        } catch (e) { /* Not important. */ }
    }

    document.addEventListener('visibilitychange', () => {
        if (document.hidden) return;
        redraw();
        if (lockWanted) wakeLock(true);
    });
    window.addEventListener('pageshow', redraw);

    /***************************************************************************
     * 5. The game folder.
     *
     *    DDLC deletes and creates files in its own folder as part of the
     *    story, and in Act 3 the player has to do it. The folder is unpacked
     *    from the archive every time, so its state is kept in the browser.
     ***************************************************************************/

    // The files DDLC drops into its folder. (null: same as in /game.)
    const STORY_FILES = ['/hxppy thxughts.png', '/CAN YOU HEAR ME.txt', '/' + 'i'.repeat(48) + '.txt', '/have a nice weekend!', '/traceback.txt'];

    let folderReady = false;

    const exists = (path) => { try { FS.stat(path); return true; } catch (e) { return false; } };
    const running = () => typeof FS !== 'undefined' && folderReady;

    function characters() {
        try {
            return FS.readdir('/characters').filter((n) => /\.chr$/i.test(n)).sort();
        } catch (e) { return null; }
    }

    let savedFolder = '';

    function saveFolder() {
        if (!running()) return;
        const chr = characters();
        if (!chr) return;

        const files = {};
        for (const f of STORY_FILES) {
            if (!exists(f)) continue;
            if (exists('/game' + f)) files[f] = null;
            else try { files[f] = FS.readFile(f, { encoding: 'utf8' }); } catch (e) { /* ignore */ }
        }

        const now = JSON.stringify([chr, files]);
        if (now === savedFolder) return;
        savedFolder = now;
        settings.set('ddlc_chr', JSON.stringify(chr));
        settings.set('ddlc_files', JSON.stringify(files));
    }

    // Called by renpy.ddlc_web.start().
    window.ddlcRestoreFolder = function () {
        for (const [path, data] of gameFiles) {
            FS.mkdirTree(('/game/' + path).slice(0, ('/game/' + path).lastIndexOf('/')));
            FS.writeFile('/game/' + path, data, { canOwn: true });
            if (path.endsWith('.rpyc') && exists('/game/' + path.slice(0, -1))) FS.unlink('/game/' + path.slice(0, -1));
        }
        gameFiles.clear();
        try {
            FS.mkdirTree('/characters');
            for (const n of ['monika', 'natsuki', 'sayori', 'yuri']) {
                if (!exists('/characters/' + n + '.chr')) FS.writeFile('/characters/' + n + '.chr', FS.readFile('/game/' + n + '.chr'));
            }
        } catch (e) { console.warn('characters', e); }
        try {
            const keep = JSON.parse(settings.get('ddlc_chr', 'null'));
            if (Array.isArray(keep)) {
                for (const n of characters() || []) if (!keep.includes(n)) FS.unlink('/characters/' + n);
            }
            const files = JSON.parse(settings.get('ddlc_files', '{}')) || {};
            for (const f of STORY_FILES) {
                if (!(f in files) || exists(f)) continue;
                if (files[f] !== null) FS.writeFile(f, files[f]);
                else if (exists('/game' + f)) FS.writeFile(f, FS.readFile('/game' + f));
            }
        } catch (e) { console.warn('game folder', e); }
        folderReady = true;
        saveFolder();
        placeEarlyPictures();
        preloadPictures();
        saveEverything();
    };

    setInterval(saveFolder, 1000);
    window.addEventListener('pagehide', saveFolder);
    document.addEventListener('visibilitychange', saveFolder);

    function showFolder() {
        if (!needGame()) return;
        const list = $('folderList');
        list.textContent = '';

        const files = [
            ...(characters() || []).map((n) => '/characters/' + n),
            ...STORY_FILES.filter(exists),
        ];

        if (!(characters() || []).length) {
            const li = document.createElement('li');
            li.className = 'empty';
            li.textContent = 'The folder "characters" is empty.';
            list.appendChild(li);
        }

        for (const f of files) {
            const li = document.createElement('li');
            const name = document.createElement('span');
            name.textContent = f.slice(1);
            const open = document.createElement('button');
            open.textContent = 'Open';
            open.onclick = () => window.FSDownload(f);
            const del = document.createElement('button');
            del.textContent = 'Delete';
            del.className = 'danger';
            del.onclick = () => {
                try { FS.unlink(f); } catch (e) { /* It's gone already. */ }
                saveFolder();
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
        // While no game is running, the back button closes what's open.
        if (id && !started && !/^(notice|error)Panel$/.test(id) && history.state !== 'panel') history.pushState('panel', '');
    }

    window.addEventListener('popstate', () => {
        if (started) return;
        const open = document.querySelector('.panel:not([hidden])');
        // Its place in the history stays there when a panel is closed by its button.
        if (!open || open.id === 'noticePanel') { if (history.state === 'panel') history.back(); return; }
        if (open.id === 'downloadPanel') ACTIONS.cancelDownload();
        else if (open.id === 'askPanel') ($('askNo').hidden ? $('askYes') : $('askNo')).click();
        else if (open.id === 'tutorialPanel' && $('tutorialBack').style.visibility !== 'hidden') ACTIONS.tutorialBack();
        else closePanels();
    });
    document.addEventListener('DOMContentLoaded', () => { if (history.state === 'panel') history.back(); });
    function closePanels() { openPanel(''); }
    const panelOpen = () => !!document.querySelector('.panel:not([hidden])');

    window.ddlcAbout = () => openPanel('aboutPanel');

    // Asks inside the page: a browser dialog would stop the music and end
    // fullscreen mode.
    function ask(title, text, button, no) {
        return new Promise((resolve) => {
            $('askTitle').textContent = title;
            $('askText').textContent = text;
            $('askYes').textContent = button || 'OK';
            $('askNo').hidden = button === undefined;
            $('askNo').textContent = no || 'Cancel';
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
     * 7. Skipping and choosing an act.
     ***************************************************************************/

    const ACTS = {
        1: { playthrough: 0, characters: ['monika', 'natsuki', 'sayori', 'yuri'], autoload: 'None' },
        2: { playthrough: 1, characters: ['monika', 'natsuki', 'yuri'], autoload: 'None' },
        3: { playthrough: 3, characters: ['monika'], autoload: "'ch30_autoload'" },
        4: { playthrough: 4, characters: ['natsuki', 'sayori', 'yuri'], autoload: 'None' },
    };

    async function gotoAct(n) {
        if (!needGame()) return;
        const act = ACTS[n];
        if (!await ask('Start Act ' + n + '?', 'The story continues at the beginning of Act ' + n + '. Your save files are kept.', 'Start Act ' + n)) return;

        try {
            await python('p = renpy.store.persistent\n' +
                'p.playthrough = ' + act.playthrough + '\n' +
                'p.autoload = ' + act.autoload + '\n' +
                'p.yuri_kill = 0\np.monika_kill = False\np.first_run = True\n' +
                'renpy.exports.save_persistent()\nresult = 1');
        } catch (e) {
            ask('That didn\'t work', String(e));
            return;
        }

        for (const c of characters() || []) FS.unlink('/characters/' + c);
        for (const c of act.characters) FS.writeFile('/characters/' + c + '.chr', FS.readFile('/game/' + c + '.chr'));
        for (const f of STORY_FILES) if (exists(f)) FS.unlink(f);
        saveFolder();
        window.ddlcReload();
    }

    function skipToChoice() {
        if (!needGame()) return;
        python('result = renpy.ddlc_web.skip(True)').catch(() => { });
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
     * 9. Entering the name.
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
        let back = 12;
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
        $('nameBox').hidden = false;
    };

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

    const parts = { engine: [0, 15153274], game: [0, 14000000], unpack: [0, 1], script: [0, 1] };

    function showProgress() {
        const f = (p) => Math.min(1, parts[p][1] ? parts[p][0] / parts[p][1] : 0);
        const download = (f('engine') + f('game')) / 2;
        const percent = Math.round(download * 60 + f('unpack') * 15 + f('script') * 25);
        $('loadingBar').style.width = percent + '%';
        $('loadingText').textContent = download < 1
            ? 'Loading… ' + percent + '%'
            : 'Starting the game… ' + percent + '%';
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
        l.classList.add('gone');
        setTimeout(() => l.remove(), 500);
        layout();
        setTimeout(keepScripts, 4000);
        if (isFullscreen()) setTimeout(tellFullscreen, 1000);
    };

    window.ddlcError = function (text) {
        $('errorText').textContent = text;
        openPanel('errorPanel');
    };

    function start(preset) {
        if (started) return;
        started = true;

        settings.set('ddlc_preset', preset);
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
        $('home').remove();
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

        epochReady.then(getGame).then(() => add('renpy-pre.js?v=' + VERSION, () => {
            window.atExit = gameExited;
            add(ENGINE);
        })).catch((e) => window.ddlcError('DDLC could not be loaded. (' + (e.message || e) + ')'));
    }

    // The scripts, the fonts, the sounds and the pictures of the menus. They come
    // from the ZIP file of the game, like everything else in the folder "game/".
    const gameFiles = new Map();
    let prepared = false;

    async function getGame() {
        const files = await ddlcImport.basePack();
        if (!files) throw new Error('its files are missing');
        const ready = files.get('_ready');
        prepared = !!ready;
        window.ddlcPrepared = prepared;
        // What the page has added itself may have changed.
        if (ready && new TextDecoder().decode(ready) !== PREPARED) for (const f of [...files.keys()]) if (/^web_mobile\.|^cache\//.test(f)) files.delete(f);
        files.delete('_ready');
        for (const [path, data] of files) gameFiles.set(path, data);
    }

    // The engine has translated the scripts now. Keep the result, that saves most
    // of the time the next time.
    async function keepScripts() {
        if (prepared || !running() || leaving) return;
        prepared = true;
        try {
            const files = new Map();
            for (const [f, d] of await ddlcImport.basePack()) if (!/\.rpyc?$|^cache\/|^_ready/.test(f)) files.set(f, d);
            for (const f of FS.readdir('/game')) if (f.endsWith('.rpyc')) files.set(f, FS.readFile('/game/' + f));
            for (const f of FS.readdir('/game/cache')) if (!/^\./.test(f)) files.set('cache/' + f, FS.readFile('/game/cache/' + f));
            files.set('_ready', new TextEncoder().encode(PREPARED));
            await ddlcImport.saveBase(files);
        } catch (e) { console.warn('scripts', e); }
    }

    /***************************************************************************
     * 11. Leaving.
     ***************************************************************************/

    function sync(then) {
        saveFolder();
        let done = false;
        const go = () => { if (!done) { done = true; then(); } };
        try { FS.syncfs(false, go); } catch (e) { go(); }
        setTimeout(go, 4000);
    }

    let leaving = false;

    // The browser can bring a page back exactly as it was when it was left, also in
    // the middle of leaving. Then nothing would work any more, so start afresh.
    window.addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });

    // The page has two views: Home with all games, and (with #ddlc) the start
    // page of DDLC. Restarting the game keeps the address, so it stays there.
    const showView = () => { document.documentElement.dataset.view = location.hash === '#ddlc' ? 'ddlc' : 'home'; };
    showView();

    const homeAddress = () => location.pathname + location.search;

    window.addEventListener('hashchange', (e) => {
        if (location.hash === '#ddlc' && !e.oldURL.includes('#ddlc')) sessionStorage.setItem('ddlc_via_home', '1');
        if (!started) showView();
        else if (!leaving && location.hash !== '#ddlc') leaveGame(); // The back button.
    });

    const viaHome = () => { try { return sessionStorage.getItem('ddlc_via_home') === '1'; } catch (e) { return false; } };

    function leaveGame() {
        leaving = true;
        sync(() => {
            const go = () => location.replace(homeAddress());
            if (location.hash !== '#ddlc' || !viaHome()) return go();
            // Really back to Home, so that the back button doesn't lead to the game again.
            window.addEventListener('popstate', () => location.reload(), { once: true });
            history.go(history.state === 'game' ? -2 : -1);
            setTimeout(go, 1500);
        });
    }

    async function goHome() {
        if (!started && viaHome() && location.hash === '#ddlc') history.back();
        else if (!started) {
            history.replaceState(null, '', homeAddress());
            showView();
        } else if (await ask('Back to all games?', 'Anything you haven\'t saved in the game is lost.', 'Leave the game')) leaveGame();
    }

    window.ddlcReload = function () {
        leaving = true;
        unlockGameOrientation();
        folderReady = false;
        sync(() => location.reload());
    };

    // DDLC closes itself a few times. That's part of the story.
    function gameExited() {
        leaving = true;
        unlockGameOrientation();
        sync(() => {
            closePanels();
            $('exit').hidden = false;
            $('exit').addEventListener('click', () => location.reload(), { once: true });
        });
    }

    // Ctrl skips text, and Ctrl+W closes the tab ...
    window.addEventListener('beforeunload', (e) => {
        if (!leaving && detected === 'pc' && running() && state >= 0 && !(state & MAIN_MENU)) {
            e.preventDefault();
            e.returnValue = '';
        }
    });

    async function eraseEverything() {
        if (!await ask('Erase everything?', 'All save files and the progress of the story on this device are deleted. This can\'t be undone.', 'Erase')) return;
        leaving = true;
        folderReady = false;
        await wipe(false);
        location.reload();
    }

    /***************************************************************************
     * 12. Storage.
     ***************************************************************************/

    const SAVES = '/home/web_user/.renpy';
    // Changing this erases the save files on every device.
    const EPOCH = '2026-11-30-reset1';

    function wipe(downloads) {
        for (const k of ['ddlc_chr', 'ddlc_files']) settings.remove(k);
        const jobs = [new Promise((resolve) => {
            try {
                const r = indexedDB.deleteDatabase(SAVES);
                r.onsuccess = r.onerror = r.onblocked = () => resolve();
            } catch (e) { resolve(); }
        })];
        if (downloads && 'caches' in window) {
            jobs.push(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('ddlc-')).map((k) => caches.delete(k)))).catch(() => { }));
        }
        return Promise.all(jobs);
    }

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

        // Other projects are at the same address, so only what belongs to this site.
        const names = new Set(['.renpy', 'after-story', 'encore', 'fallenangel'].map((n) => '/home/web_user/' + n));
        const ours = /^(ddlc-web-|mod-(.+)-files$|mod-list$|fallenangel-|mas-app-|after-story-files$|encore-)/;
        const stores = 'caches' in window ? (await caches.keys()).filter((n) => ours.test(n)) : [];
        for (const n of stores) { const m = /^mod-(.+)-files$/.exec(n); if (m) names.add('/home/web_user/mod-' + m[1]); }
        try { for (const d of await indexedDB.databases()) if (/^\/home\/web_user\/mod-[^/]+$/.test(d.name)) names.add(d.name); } catch (e) { /* Not in all browsers. */ }

        await Promise.all([...names].map((n) => new Promise((resolve) => {
            try {
                const r = indexedDB.deleteDatabase(n);
                r.onsuccess = r.onerror = r.onblocked = () => resolve();
            } catch (e) { resolve(); }
        })));
        await Promise.all(stores.map((n) => caches.delete(n)));
        try {
            for (const r of await navigator.serviceWorker.getRegistrations()) {
                if (['afterstory/', 'encore/', 'fallenangel/'].some((d) => r.scope === new URL(d, location.href).href)) await r.unregister();
            }
        } catch (e) { /* ignore */ }

        for (const k of Object.keys(localStorage)) {
            if (/^ddlc_/.test(k) || /^(mod|mas|encore|fallenangel)_(device|preset|awake)$/.test(k)) localStorage.removeItem(k);
        }
        localStorage.setItem('ddlc_epoch', EPOCH);
        localStorage.setItem('ddlc_reset', RESET);
    })().catch((e) => console.error(e));

    const epochReady = resetReady.then(() => (settings.get('ddlc_epoch', '') === EPOCH ? null
        : wipe(true).then(() => settings.set('ddlc_epoch', EPOCH))));

    // Settings of older versions of this page.
    for (const k of ['ddlc_fps', 'ddlc_saver', 'ddlc_quality', 'ddlc_instanttext']) settings.remove(k);

    /***************************************************************************
     * 13. Pictures.
     *
     *    They're downloaded one by one. The game never shows a picture before
     *    it's completely there: it asks for what it needs and waits (see
     *    "Pictures" in renpy/webloader.py). So that this hardly ever happens,
     *    the characters and the places they're at are fetched in the
     *    background, starting before the game does.
     ***************************************************************************/

    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    // Which pictures are put into memory in advance, and stay there. The others
    // are only there while they're needed.
    const BASICS = ['menu/', 'monika/', 'sayori/', 'natsuki/', 'yuri/', 'bg/splash', 'bg/warning',
        'bg/residential', 'bg/class', 'bg/corridor', 'bg/club.'];
    const KEEP = { low: BASICS, mid: [...BASICS, 'bg/'], high: [''] };

    function keepPictures() {
        const p = currentPreset();
        return KEEP[p === 'high' && littleMemory ? 'mid' : p].map((f) => 'images/' + f);
    }

    // Music and sounds, called by the engine.
    window.ddlcFile = async (path) => {
        const r = await fetch(url(path.replace(/^\//, '')));
        if (!r.ok) throw new Error('Status ' + r.status);
        return new Uint8Array(await r.arrayBuffer());
    };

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
                    const signal = AbortSignal.timeout ? AbortSignal.timeout(60000) : undefined;
                    const r = await fetch(url(path.slice(1)), { priority, signal });
                    if (!r.ok) throw new Error('Status ' + r.status);
                    placePicture(path, new Uint8Array(await r.arrayBuffer()));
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

    // Which part of the story is this? (The player may not know: spoilers!)
    function currentAct() {
        try {
            const files = JSON.parse(settings.get('ddlc_chr', 'null'));
            const has = (name) => files.includes(name + '.chr');
            if (has('sayori')) return has('monika') ? 1 : 4;
            return has('yuri') || has('natsuki') ? 2 : 3;
        } catch (e) { return 1; }
    }

    let preloading = false;

    async function preloadPictures() {
        if (preloading) return;
        preloading = true;

        try {
            const { files, acts } = await catalog();
            const pictures = files.filter((f) => f.startsWith('game/images/'));

            // In the order the story needs them.
            const turn = new Map();
            for (const i of acts[currentAct()] || []) turn.set(files[i], turn.size);
            for (const f of pictures) if (!turn.has(f)) turn.set(f, turn.size);
            pictures.sort((a, b) => turn.get(a) - turn.get(b));

            const list = keepPictures();
            const keep = (f) => list.some((p) => f.startsWith(p, 'game/'.length));

            background = pictures.filter(keep).map((f) => '/' + f);
            fetchMore();
        } catch (e) { console.warn('preload', e); }
    }

    /***************************************************************************
     * 14. Playing without internet.
     *
     *    Everything is downloaded once, in the background, and stays on the
     *    device. The service worker keeps all files it sees, so it's enough to
     *    ask for them.
     ***************************************************************************/

    const catalog = () => fetch('pwa_catalog.json?v=' + VERSION).then((r) => r.json());
    const url = (f) => f.split('/').map(encodeURIComponent).join('/');
    const pathOf = (f) => new URL(url(f), location.href).pathname;

    const ASSETS = 'ddlc-web-v9'; // The same as in service-worker.js.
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
            if (!name.startsWith('ddlc-')) continue; // Another page of this site.
            for (const r of await (await caches.open(name)).keys()) have.add(new URL(r.url).pathname);
        }
        return have;
    }

    // Does the game need the connection for itself at the moment?
    const busy = () => urgent.size || nearby.length || background.length || fetching || (started && !running());

    let saving = false;

    async function saveEverything() {
        if (saving || !await ddlcImport.base()) return;
        saving = true;

        try {
            if (!('caches' in window) || !('serviceWorker' in navigator)) {
                showSaved('This browser can\'t keep the game for playing without internet.');
                return;
            }

            await epochReady;
            await navigator.serviceWorker.ready;
            for (let n = 0; n < 50 && !navigator.serviceWorker.controller; n++) await pause(200);

            const { files, sizes, acts } = await catalog();
            const total = sizes.reduce((a, b) => a + b, 0);

            // The engine first, because the player is about to start it. Then the
            // pictures in the order of the story, and then everything else.
            const turn = new Map();
            files.forEach((f, i) => { if (!f.includes('/')) turn.set(i, turn.size); });
            for (const i of acts[currentAct()] || []) if (!turn.has(i)) turn.set(i, turn.size);
            files.forEach((f, i) => { if (!turn.has(i)) turn.set(i, turn.size); });
            const order = [...turn.keys()];

            for (let before = Infinity; ;) {
                const have = await filesOnDevice();
                const missing = order.filter((i) => !have.has(pathOf(files[i])));
                const size = missing.reduce((a, i) => a + sizes[i], 0);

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

                await saveFiles(missing.map((i) => files[i]), total - size, total);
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
            showSaved((navigator.onLine === false ? 'No internet. Saved so far: ' : 'Saving the game for playing without internet\u2026 ') + percent + '%');
        };
        show();

        let lanes = 0;

        const lane = async () => {
            lanes++;
            while (files.length && !leaving) {
                // The game goes first, and doesn't have to share for long.
                if (busy()) { await pause(300); continue; }
                if (started && lanes > 2) break;

                const f = files.shift();
                let got = 0;

                for (let n = 0; !leaving; n++) {
                    try {
                        if (await (await caches.open(ASSETS)).match(pathOf(f), { ignoreSearch: true })) break;
                        const r = await fetch(url(f), { priority: 'low' });
                        if (!r.ok) throw new Error('Status ' + r.status);
                        // Nobody needs it now, so don't collect it in memory.
                        const reader = r.body.getReader();
                        for (;;) {
                            const part = await reader.read();
                            if (part.done) break;
                            got += part.value.length;
                            done += part.value.length;
                            show();
                        }
                        break;
                    } catch (e) {
                        done -= got;
                        got = 0;
                        show();
                        await Promise.race([
                            pause(Math.min(30000, 1500 * 2 ** n)),
                            new Promise((resolve) => window.addEventListener('online', resolve, { once: true })),
                        ]);
                    }
                }
            }
            lanes--;
        };

        await Promise.all(Array.from({ length: 6 }, lane));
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
        epochReady.then(() => navigator.serviceWorker.register('./service-worker.js', { updateViaCache: 'none' })).then((r) => {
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
        $('installLink').hidden = el.hidden;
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
        if (now - lastTouch < 350 && !e.target.closest('input, button, a, .panel, #intro, #home')) e.preventDefault();
        lastTouch = now;
    }, { passive: false });

    document.addEventListener('pointerdown', (e) => { lastPointer = e.pointerType || 'mouse'; }, true);

    const ACTIONS = {
        menu: () => (panelOpen() ? closePanels() : showMenu()),
        close: closePanels,
        folder: showFolder,
        about: () => openPanel('aboutPanel'),
        next: () => { closePanels(); skipToChoice(); },
        fullscreen: () => { closePanels(); setFullscreen(!isFullscreen()); },
        fps: () => { closePanels(); toggleFps(); },
        log: () => { if (needGame()) window.FSDownload('/log.txt', 'text/plain'); },
        erase: eraseEverything,
        home: goHome,
        add: () => openPanel('addPanel'),
        pick: () => { closePanels(); $('gameFile').click(); },
        addFree: (b) => home.addFree(b.dataset.free),
        tutorial: () => home.tutorial(),
        tutorialNext: () => home.next(),
        tutorialBack: () => home.back(),
        toHomeScreen: () => home.tutorial('screen'),
        removeGames: () => home.removeGames(),
        rules: () => openPanel('rulesPanel'),
        cancelDownload: () => home.cancelDownload(),
        noticed: () => { settings.set('ddlc_notice', '1'); closePanels(); home.resume(); },
        reload: () => { leaving = true; location.reload(); },
    };

    const home = {}; // What the buttons of Home do.

    document.addEventListener('DOMContentLoaded', () => {
        layout();

        // ---- Home ----

        $('home').addEventListener('click', async (e) => {
            const app = e.target.closest('[data-app]');
            if (!app || navigator.onLine !== false) return;
            e.preventDefault();
            const names = 'caches' in window ? await caches.keys() : [];
            if (app.dataset.app === 'mod') { location.href = app.href; return; }
            if (names.some((n) => n.startsWith({ afterstory: 'mas-app-shell-', encore: 'encore-shell-' }[app.dataset.app]))) location.href = app.href;
            else ask('No internet', 'Open this game once with internet. After that, it also works without.');
        });

        // ---- The games on this device ----

        // Without a game, there's nothing to remove.
        const showRemove = () => {
            const any = !!document.querySelector('.apps a.app:not([hidden])');
            $('removeButton').hidden = !any;
            if (!any) removing(false);
        };
        const removing = (on) => {
            document.documentElement.dataset.removing = on ? '1' : '0';
            $('removeButton').textContent = on ? 'Done' : 'Remove a game';
        };

        const showBase = async () => {
            const there = await ddlcImport.base();
            document.documentElement.dataset.ddlc = there ? '1' : '0';
            $('ddlcTile').hidden = !there;
            showRemove();
            if (there) saveEverything();
            return there;
        };

        const showMods = async () => {
            const tiles = [];
            for (const m of await ddlcImport.mods()) {
                const a = document.createElement('a');
                a.className = 'app mod';
                a.href = 'player.html?m=' + encodeURIComponent(m.id);
                a.dataset.app = 'mod';
                const img = document.createElement('img');
                img.alt = '';
                img.src = await ddlcImport.iconOf(m.id) || 'icons/icon-192.png';
                const name = document.createElement('b');
                name.textContent = m.name;
                a.append(img, name);
                tiles.push(a);
            }
            for (const el of document.querySelectorAll('.app.mod')) el.remove();
            $('addTile').before(...tiles);
            showRemove();
        };

        // Two mods are open source, and downloaded from their makers. They're only
        // there if somebody has added them.
        const FREE = { afterstory: ['Monika After Story', /^(mas-app-|after-story-files$)/] };
        // 'loading' until all of its files are here, then '2'.
        const added = (n) => settings.get('ddlc_added_' + n, '') === '2';
        const showFree = () => {
            for (const n in FREE) {
                document.querySelector('.app[data-app="' + n + '"]').hidden = !added(n);
                const b = document.querySelector('[data-free="' + n + '"]');
                b.textContent = added(n) ? 'Added' : 'Download';
                b.disabled = added(n);
            }
            showRemove();
        };
        const eraseSaves = (name) => new Promise((resolve) => {
            try {
                const r = indexedDB.deleteDatabase(name);
                r.onsuccess = r.onerror = r.onblocked = () => resolve();
            } catch (e) { resolve(); }
        });

        // In the capture phase: a tap on a game would open it otherwise.
        $('home').addEventListener('click', async (e) => {
            const app = e.target.closest('a.app');
            if (!app || document.documentElement.dataset.removing !== '1') return;
            e.preventDefault();
            e.stopPropagation();

            const n = app.dataset.app;
            const name = app.querySelector('b').textContent.replace(/\s+/g, ' ').trim();
            const text = 'The game and all of its save files are deleted from this device. This can\'t be undone.';
            if (!await ask('Remove ' + name + '?', text + (n ? '' : ' Mods don\'t work without DDLC.'), 'Remove')) return;

            if (n === 'mod') {
                const id = new URL(app.href).searchParams.get('m');
                await ddlcImport.remove(id);
                await eraseSaves(ddlcImport.savesOf(id));
            } else if (n) {
                settings.remove('ddlc_added_' + n);
                for (const c of await caches.keys()) if (FREE[n][1].test(c)) await caches.delete(c);
                try { for (const r of await navigator.serviceWorker.getRegistrations()) if (r.scope.endsWith('/' + n + '/')) await r.unregister(); } catch (e) { /* ignore */ }
                await eraseSaves('/home/web_user/after-story');
            } else {
                await ddlcImport.removeBase();
                await eraseSaves(SAVES);
                for (const k of ['ddlc_chr', 'ddlc_files']) settings.remove(k);
            }
            showFree();
            await showBase();
            await showMods();
        }, true);

        // ---- The tutorial ----

        let steps = [], step = 0;
        const showStep = (n) => {
            step = Math.max(0, Math.min(steps.length - 1, n));
            for (const el of document.querySelectorAll('#tutorialPanel [data-step]')) el.hidden = el.dataset.step !== steps[step];
            $('tutorialCount').textContent = 'Step ' + (step + 1) + ' of ' + steps.length;
            $('tutorialBack').style.visibility = step ? '' : 'hidden';
            $('tutorialNext').textContent = step === steps.length - 1 ? 'Done' : 'Next';
            openPanel('tutorialPanel');
            document.querySelector('#tutorialPanel .scroll').scrollTop = 0;
        };

        Object.assign(home, {
            async tutorial(name) {
                showHomeHint();
                // Once DDLC is installed, take players straight to the mod-download step.
                steps = await ddlcImport.base() ? ['mods'] : ['ddlc', 'file', 'upload', 'mods'];
                // On an iPhone, the app on the Home Screen has its own storage.
                if (!$('homeHint').hidden) { if (isIOS) steps.unshift('screen'); else steps.push('screen'); }
                showStep(Math.max(0, steps.indexOf(name)));
            },
            next() { if (step === steps.length - 1) closePanels(); else showStep(step + 1); },
            back() { showStep(step - 1); },
            removeGames() { removing(document.documentElement.dataset.removing !== '1'); },
            addFree() { downloadAfterStory(); },
            async cancelDownload() {
                if (await ask('Cancel the download?', 'What has been downloaded so far is deleted.', 'Yes, cancel', 'No, go on')) stopDownload();
                else if (download) openPanel('downloadPanel');
            },
            // What was interrupted goes on. ('1' is from an older version.)
            async resume() { if (/^(1|loading)$/.test(settings.get('ddlc_added_afterstory', ''))) downloadAfterStory(); },
        });

        // ---- Monika After Story: all of it, before it can be opened ----

        let download = null;

        async function stopDownload() {
            if (!download) return;
            const d = download;
            settings.remove('ddlc_added_afterstory');
            d.abort();
            await d.done;
            for (const c of await caches.keys()) if (FREE.afterstory[1].test(c)) await caches.delete(c);
            showFree();
        }

        async function downloadAfterStory() {
            if (download || importing || added('afterstory')) return;
            if (!('caches' in window)) { ask('Not possible here', 'This browser can\'t store files. (Private windows can\'t, either.)'); return; }
            if (!await ddlcImport.base()) {
                settings.remove('ddlc_added_afterstory');
                if (await ask('DDLC is missing', 'Monika After Story needs the pictures and the music of DDLC. Please add DDLC first.', 'Show me how')) home.tutorial('ddlc');
                return;
            }

            const control = new AbortController(), signal = control.signal;
            let finished;
            download = { abort: () => control.abort(), done: new Promise((resolve) => { finished = resolve; }) };
            settings.set('ddlc_added_afterstory', 'loading');
            openPanel('downloadPanel');

            let done = 0, total = 0, breakUntil = 0, waiting = '';
            const show = () => {
                const mb = (n) => Math.round(n / 1e6);
                $('downloadText').textContent = navigator.onLine === false ? 'No internet. It goes on by itself\u2026'
                    : Date.now() < breakUntil ? 'GitHub needs a short break. It goes on by itself\u2026'
                        : waiting || (total ? Math.floor(100 * done / total) + '% \u2013 ' + mb(done) + ' of ' + mb(total) + ' MB' : 'Getting ready\u2026');
                $('downloadBar').style.width = (total ? 100 * done / total : 0) + '%';
            };
            show();
            const timer = setInterval(show, 500);
            let awake = null;
            try { awake = await navigator.wakeLock.request('screen'); } catch (e) { /* Not important. */ }
            try { await navigator.storage.persist(); } catch (e) { /* ignore */ }

            const dir = new URL('afterstory/', location.href).href;
            const get = async (address, part) => {
                for (let n = 0; ; n++) {
                    while (Date.now() < breakUntil) { await pause(300); signal.throwIfAborted(); }
                    let got = 0;
                    try {
                        const quiet = new AbortController();
                        const stop = () => quiet.abort();
                        signal.addEventListener('abort', stop);
                        let alarm = setTimeout(stop, 30000);
                        try {
                            const r = await fetch(address, { signal: quiet.signal, credentials: 'omit', cache: address.startsWith(dir) ? 'no-cache' : 'default' });
                            if (r.status === 429) breakUntil = Date.now() + Math.min(60000, 4000 * 2 ** Math.min(n, 4));
                            if (!r.ok) throw Object.assign(new Error('Status ' + r.status), { gone: r.status === 404 });
                            const pieces = [], reader = r.body.getReader();
                            for (let x; !(x = await reader.read()).done;) {
                                clearTimeout(alarm);
                                alarm = setTimeout(stop, 30000); // Nothing has come for that long.
                                pieces.push(x.value);
                                got += x.value.length;
                                part(x.value.length);
                            }
                            return new Blob(pieces);
                        } finally {
                            clearTimeout(alarm);
                            signal.removeEventListener('abort', stop);
                        }
                    } catch (e) {
                        part(-got);
                        signal.throwIfAborted();
                        if (e.gone && n >= 3) throw e;
                        await Promise.race([pause(Math.min(15000, 800 * 2 ** n)), new Promise((resolve) => window.addEventListener('online', resolve, { once: true }))]);
                        signal.throwIfAborted();
                    }
                }
            };

            try {
                const list = JSON.parse(await (await get(dir + 'files.json', () => { })).text());
                const enc = (f) => f.split('/').map(encodeURIComponent).join('/');

                // Its own pages and its engine, where its service worker looks for them.
                // It only fetches them when it's new here.
                const shellThere = async () => {
                    for (const k of await caches.keys()) if (k.startsWith('mas-app-shell-') && await (await caches.open(k)).match(dir + 'complete')) return true;
                    return false;
                };
                if (!await shellThere()) {
                    for (const r of await navigator.serviceWorker.getRegistrations()) if (r.scope === dir) await r.unregister();
                    navigator.serviceWorker.register('afterstory/service-worker.js', { updateViaCache: 'none' }).catch((e) => console.warn(e));
                }
                const files = [];
                for (const f in list.site) if (!/\.(html|css)$|^(player|engine-pre|importer)\.js$/.test(f)) files.push({ cache: 'mas-app-engine', address: dir + enc(f), size: list.site[f] });
                const have = new Set();
                for (const c of ['mas-app-engine', 'after-story-files']) for (const r of await (await caches.open(c)).keys()) have.add(r.url);
                if (!have.has(dir + 'bundle-' + list.id)) for (const f in list.core) files.push({ cache: 'after-story-files', address: list.source + enc(f), size: list.core[f] });
                for (const f in list.remote) if (!list.remote[f][1]) files.push({ cache: 'after-story-files', address: list.source + enc(f), size: list.remote[f][0] });

                total = files.reduce((a, x) => a + x.size, 0);
                const queue = files.filter((x) => { const there = have.has(new URL(x.address).href); if (there) done += x.size; return !there; });
                try {
                    const { quota, usage } = await navigator.storage.estimate();
                    if (quota && quota - usage < (total - done) * 1.05) throw Object.assign(new Error('There isn\'t enough free space on this device. This needs about ' + Math.ceil((total - done) / 1e6) + ' MB.'), { tell: true });
                } catch (e) { if (e.tell) throw e; }

                await Promise.all(Array.from({ length: 8 }, async () => {
                    while (queue.length) {
                        signal.throwIfAborted();
                        const x = queue.shift();
                        const data = await get(x.address, (n) => { done += n; });
                        try { await (await caches.open(x.cache)).put(x.address, new Response(data)); } catch (e) {
                            throw Object.assign(new Error('The files couldn\'t be stored. Please free some space on this device and try again.'), { tell: true });
                        }
                    }
                }).map((p) => p.catch((e) => { control.abort(e); throw e; })));

                waiting = 'Almost done\u2026';
                for (let n = 0; !await shellThere(); n++) {
                    if (n > 80) throw new Error('its page is missing');
                    signal.throwIfAborted();
                    await pause(500);
                }

                settings.set('ddlc_added_afterstory', '2');
                closePanels();
                showFree();
                download = null;
                ask('Monika After Story is ready', 'It\'s on this device now and also works without internet. The very first start takes a minute longer.', 'Play', 'Later').then((yes) => { if (yes) location.href = 'afterstory/index.html'; });
            } catch (e) {
                const why = signal.aborted && signal.reason && signal.reason.name !== 'AbortError' ? signal.reason : e;
                if (why.name !== 'AbortError') {
                    console.warn('after story', why);
                    settings.remove('ddlc_added_afterstory');
                    ask('The download didn\'t work', (why.tell ? why.message : 'Please try again later. (' + why.message + ')') + '\nWhat has been downloaded is kept, so it goes on from there.');
                }
            } finally {
                clearInterval(timer);
                if (awake) awake.release().catch(() => { });
                download = null;
                finished();
            }
        }

        // ---- Adding games: any number of ZIP files ----

        const importText = (text) => {
            for (const el of document.querySelectorAll('.importText')) el.textContent = text;
            $('importBox').hidden = !text;
            const percent = /(\d+)%$/.exec(text);
            $('importBar').style.width = (percent ? percent[1] : 0) + '%';
        };
        let importing = false;

        $('gameFile').addEventListener('change', async () => {
            const files = [...$('gameFile').files];
            $('gameFile').value = '';
            if (!files.length || importing) return;
            importing = true;
            document.documentElement.dataset.importing = '1';
            await epochReady;
            $('home').scrollTo({ top: 0 });

            // The display stays on, a phone would stop working otherwise.
            let awake = null;
            try { awake = await navigator.wakeLock.request('screen'); } catch (e) { /* Not important. */ }

            const names = [], problems = [];
            let last = '', ddlc = false;
            for (const [i, file] of files.entries()) {
                const which = files.length > 1 ? (i + 1) + '/' + files.length + ': ' : '';
                try {
                    if (!('caches' in window)) throw new Error('this browser can\'t store files. (Private windows can\'t, either.)');
                    const r = await ddlcImport.add(file, (t) => importText(which + t));
                    if (r.ddlc) { ddlc = true; names.push('Doki Doki Literature Club!'); } else {
                        last = r.id;
                        names.push((await ddlcImport.mods()).find((m) => m.id === r.id).name);
                    }
                    await showBase();
                    await showMods();
                } catch (e) {
                    console.warn('import', e);
                    problems.push((files.length > 1 ? file.name + ': ' : '') + ddlcImport.why(e));
                }
            }

            importing = false;
            document.documentElement.dataset.importing = '0';
            if (awake) awake.release().catch(() => { });
            const there = await ddlcImport.base();
            importText([...problems, names.length && !there ? 'Now add DDLC, too: mods need it. The tutorial shows where to get it.' : ''].filter(Boolean).join('\n'));

            if (names.length && there && await ask('Added: ' + names.join(', '), 'It\'s on this device now. You can delete the ZIP file, but keeping it is safer: if the data of the browser is deleted, the game is gone, too.', files.length === 1 ? 'Play' : undefined) && files.length === 1) {
                if (ddlc) location.hash = '#ddlc';
                else location.href = 'player.html?m=' + last;
            }
        });

        window.addEventListener('beforeunload', (e) => { if (importing || download) { e.preventDefault(); e.returnValue = ''; } });

        for (const el of document.querySelectorAll('.iosHint')) el.hidden = !isIOS || isStandalone();
        epochReady.then(async () => { showFree(); await showBase(); await showMods(); });
        epochReady.then(async () => {
            // There was another mod here once. (Its ZIP file still works.)
            try {
                for (const c of await caches.keys()) if (/^encore-/.test(c)) await caches.delete(c);
                for (const r of await navigator.serviceWorker.getRegistrations()) if (r.scope.endsWith('/ddlc/encore/')) await r.unregister();
            } catch (e) { /* ignore */ }
            settings.remove('ddlc_added_encore');

            if (settings.get('ddlc_notice', '') !== '1') openPanel('noticePanel');
            else home.resume();
        });

        // What's left of the page that the first mod had.
        if ('caches' in window && 'serviceWorker' in navigator) {
            for (const n of ['fallenangel-shell-1', 'fallenangel-engine']) caches.delete(n).catch(() => { });
            navigator.serviceWorker.getRegistrations().then((l) => l.forEach((r) => { if (r.scope.endsWith('/fallenangel/')) r.unregister(); })).catch(() => { });
        }

        // ---- The start page ----

        $('aboutText').innerHTML = $('legal').innerHTML;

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
            settings.set('ddlc_preset', b.dataset.preset);
            showChoice();
        });

        $('devices').addEventListener('click', (e) => {
            const b = e.target.closest('[data-start]');
            if (!b) return;
            settings.set('ddlc_device', b.dataset.start === detected ? 'auto' : b.dataset.start);
            start(currentPreset());
        });

        showHomeHint();
        $('installButton').addEventListener('click', () => {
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
            const b = e.target.closest('[data-do], [data-act], #menuPanel [data-graphics], #menuPanel [data-device]');
            if (!b) return;

            if (b.tagName === 'A') e.preventDefault();
            if (b.dataset.do) ACTIONS[b.dataset.do](b);
            else if (b.dataset.act) gotoAct(Number(b.dataset.act));
            else if (b.dataset.graphics) {
                if (b.dataset.graphics === currentPreset()) return;
                if (await reloadFor('Change the graphics?')) {
                    settings.set('ddlc_preset', b.dataset.graphics);
                    window.ddlcReload();
                }
            } else if (b.dataset.device) {
                if (b.dataset.device === currentDevice()) return;
                if (await reloadFor('Change the device mode?')) {
                    settings.set('ddlc_device', b.dataset.device === detected ? 'auto' : b.dataset.device);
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
            // The game only takes these letters.
            const name = field.value.normalize('NFD').replace(/[^A-Za-z]/g, '').slice(0, 12);
            if (name !== field.value && !e.isComposing) field.value = name;
            clearTimeout(timer);
            timer = setTimeout(() => sendText(name, false), 150);
        });
        $('nameForm').addEventListener('submit', (e) => {
            e.preventDefault();
            clearTimeout(timer);
            const name = field.value.normalize('NFD').replace(/[^A-Za-z]/g, '').slice(0, 12);
            if (!name) { field.focus(); return; }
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
