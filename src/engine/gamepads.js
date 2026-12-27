/*
 * DDLC web port: Chrome for Android looks for gamepads about 250 times each second,
 * for as long as a page is interested in them, so the processor never gets to sleep.
 *
 * So on Android, the page isn't interested before there's a sign of one: its buttons
 * arrive as keys that no keyboard has.
 */
function ddlcGamepads(table) {
    'use strict';

    if (!window.ddlcPhone || !/Android/i.test(navigator.userAgent)) return;

    let there = false;
    const waiting = [];

    for (const k in table) {
        const f = table[k];
        if (typeof f !== 'function') continue;
        if (/^_emscripten_set_gamepad(dis)?connected_callback/.test(f.name)) table[k] = (...a) => { if (there) return f(...a); waiting.push(() => f(...a)); return 0; };
        if (f.name === '_emscripten_sample_gamepad_data') table[k] = () => (there ? f() : -1);
    }

    window.addEventListener('keydown', function found(e) {
        if (e.keyCode === 229 || e.isComposing || /^(INPUT|TEXTAREA)$/.test((e.target && e.target.tagName) || '')) return;
        if (e.code && e.code !== 'Unidentified' && !/gamepad|button/i.test(e.code + e.key)) return;
        window.removeEventListener('keydown', found, true);
        there = true;
        for (const f of waiting.splice(0)) f();
    }, true);
}
