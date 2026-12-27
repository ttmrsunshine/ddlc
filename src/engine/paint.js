/*
 * DDLC web port: draws only what has changed.
 *
 * Ren'Py draws the whole screen for each frame: the background, everybody in front
 * of it, the text box and all of the text, even if only one more letter appeared. On
 * a phone, that's what empties the battery and makes it hot, and a hot phone slows down.
 *
 * So this sits between the engine and WebGL, and first only takes notes of what the
 * engine wants to have on the screen. When the frame is complete, it's compared to
 * the one before:
 *
 *      nothing is different      nothing is drawn at all
 *      a small part is           only that part is drawn, into a copy of the screen
 *      most of it is             it's drawn as always
 *
 * What's behind something opaque, like clouds behind the wall of a room, doesn't count.
 *
 * The result is the same picture. (Clouds that take minutes to pass by move in steps
 * of a tenth of a pixel, which nobody can see.) Anything that isn't known here goes to
 * WebGL the way it always did.
 *
 * (src/engine/build.py puts this into the engine.)
 */
function ddlcPaint(table, glue) {
    'use strict';

    const FLOAT = 5126, USHORT = 5123, TRIANGLES = 4, COLOR = 16384, BLEND = 3042, ADD = 32774;
    const ONE = 1, NO_ALPHA = 771, ARRAY = 34962, ELEMENTS = 34963, TEXTURE = 3553, SCISSOR = 3089;
    const FB = 36160, READ_FB = 36008, DRAW_FB = 36009, UNITS = 16;

    // speed: how fast things move, in pixels for each second. Infinity if it's more than that.
    const stats = { frames: 0, same: 0, part: 0, copied: 0, full: 0, share: 0, arrows: 0, speed: Infinity };
    window.ddlcPaint = stats;

    let gl = null;
    let works = true; // The copy of the screen.

    /***************************************************************************
     * What the engine wants, and what WebGL has right now.
     ***************************************************************************/

    const state = () => ({ program: null, unit: 0, tex: new Array(UNITS).fill(null), blend: false, func: [1, 0, 1, 0, ADD, ADD], port: [0, 0, 0, 0], clear: [0, 0, 0, 0] });
    let want = state(), has = state();
    let fb = null;
    let attributes = [];
    let vao = null, vbo = null, ibo = null, enabled = 0;

    // The copy of the screen.
    let copy = null, copyW = 0, copyH = 0, copyGood = false;

    function init() {
        gl = glue.context();
        want = state(); has = state();
        const p = gl.getParameter(gl.VIEWPORT);
        want.port = [...p]; has.port = [...p];
        fb = null;
        attributes = [];
        vao = gl.createVertexArray(); vbo = gl.createBuffer(); ibo = gl.createBuffer(); enabled = 0;
        copy = null; copyGood = false; works = true;
        fresh = aim = aimed = null; deep = false;
        before.valid = now.valid = false; recording = false; small = 0;
    }

    function setProgram(p) { if (has.program !== p) { gl.useProgram(p); has.program = p; } }
    function setUnit(u) { if (has.unit !== u) { gl.activeTexture(33984 + u); has.unit = u; } }
    function setTexture(u, t) { if (has.tex[u] !== t) { setUnit(u); gl.bindTexture(TEXTURE, t); has.tex[u] = t; } }
    function setPort(p) { const h = has.port; if (h[0] !== p[0] || h[1] !== p[1] || h[2] !== p[2] || h[3] !== p[3]) { gl.viewport(p[0], p[1], p[2], p[3]); has.port = p; } }
    function setClear(c) { const h = has.clear; if (h[0] !== c[0] || h[1] !== c[1] || h[2] !== c[2] || h[3] !== c[3]) { gl.clearColor(c[0], c[1], c[2], c[3]); has.clear = c; } }
    function setBlend(on, f) {
        if (has.blend !== on) { if (on) gl.enable(BLEND); else gl.disable(BLEND); has.blend = on; }
        const h = has.func;
        if (h === f) return;
        if (h[0] !== f[0] || h[1] !== f[1] || h[2] !== f[2] || h[3] !== f[3]) gl.blendFuncSeparate(f[0], f[1], f[2], f[3]);
        if (h[4] !== f[4] || h[5] !== f[5]) gl.blendEquationSeparate(f[4], f[5]);
        has.func = f;
    }

    // Everything the engine relies on after its own calls.
    function settle() {
        setProgram(want.program);
        for (let i = 0; i < UNITS; i++) if (has.tex[i] !== want.tex[i]) setTexture(i, want.tex[i]);
        setUnit(want.unit);
        setBlend(want.blend, want.func);
        setPort(want.port);
        setClear(want.clear);
    }

    /***************************************************************************
     * Uniforms. A program keeps them, so they are only sent when they change.
     ***************************************************************************/

    const about = (p) => p.ddlc || (p.ddlc = { slots: new Map(), list: [], want: new Float32Array(128), has: new Float32Array(128), sent: 0, size: 0, transform: -1, position: gl.getAttribLocation(p, 'a_position'), flat: !!p.ddlcFlat });

    function slot(location, kind, size) {
        const a = about(want.program);
        let s = a.slots.get(location);
        if (!s) {
            s = { id: location, location: glue.location(location), kind, size, at: a.size, sent: false };
            a.size += size;
            if (a.size > a.want.length) for (const k of ['want', 'has']) { const n = new Float32Array(a.size * 2); n.set(a[k]); a[k] = n; }
            a.slots.set(location, s);
            a.list.push(s);
            if (kind === 5 && want.program.uniformArrayNamesById && want.program.uniformArrayNamesById[location] === 'u_transform') a.transform = s.at;
        }
        return s;
    }

    function sendUniforms(p, from, at) {
        const a = p.ddlc, h = a.has;
        for (const s of a.list) {
            let same = s.sent;
            for (let i = s.at, e = i + s.size; same && i < e; i++) if (h[i] !== from[at + i]) same = false;
            if (same) continue;
            for (let i = s.at, e = i + s.size; i < e; i++) h[i] = from[at + i];
            s.sent = true;
            const i = s.at;
            switch (s.kind) {
                case 0: gl.uniform1i(s.location, h[i]); break;
                case 1: gl.uniform1f(s.location, h[i]); break;
                case 2: gl.uniform2f(s.location, h[i], h[i + 1]); break;
                case 3: gl.uniform3f(s.location, h[i], h[i + 1], h[i + 2]); break;
                case 4: gl.uniform4f(s.location, h[i], h[i + 1], h[i + 2], h[i + 3]); break;
                case 5: gl.uniformMatrix4fv(s.location, false, h, i, 16); break;
            }
        }
    }

    /***************************************************************************
     * The notes: one entry for each thing that's drawn.
     ***************************************************************************/

    const notes = () => ({ valid: false, n: 0, draws: [], v: new Float32Array(16384), vn: 0, i: new Uint16Array(16384), in: 0, u: new Float32Array(8192), un: 0, port: null, clear: null, w: 0, h: 0 });
    let now = notes(), before = notes();
    const single = notes();
    let recording = false;
    let skipped = false; // The last frame was the same, so the canvas has nothing new.
    let small = 0;
    let dirty = true; // Something may have happened to the canvas.

    for (const n of ['resize', 'orientationchange', 'pageshow', 'focus']) window.addEventListener(n, () => { dirty = true; });
    for (const n of ['visibilitychange', 'fullscreenchange', 'webkitfullscreenchange']) document.addEventListener(n, () => { dirty = true; });

    function grow(o, k, n) {
        if (n <= o[k].length) return;
        const a = new o[k].constructor(n * 2);
        a.set(o[k]);
        o[k] = a;
    }

    function start(o) { o.n = o.vn = o.in = o.un = 0; o.valid = false; }

    // Copies a draw call. The engine may use its memory for something else right after it.
    function note(o, count, indices) {
        const p = want.program, a = about(p);
        const d = o.draws[o.n] || (o.draws[o.n] = { tex: [], ver: [], at: [], x0: 0, y0: 0, x1: 0, y1: 0 });

        d.program = p; d.count = count; d.i = o.in;
        grow(o, 'i', o.in + count);
        const H16 = glue.u16(), HF = glue.f32();
        let top = 0;
        for (let i = 0, from = indices >> 1; i < count; i++) { const x = H16[from + i]; o.i[o.in + i] = x; if (x > top) top = x; }
        o.in += count;
        top++;

        d.v = o.vn; d.at.length = 0;
        let position = -1, width = 0;
        for (let l = 0; l < attributes.length; l++) {
            const t = attributes[l];
            if (!t || !t.on) continue;
            grow(o, 'v', o.vn + top * t.size);
            const step = (t.stride || t.size * 4) >> 2, v = o.v;
            if (l === a.position) { position = o.vn; width = t.size; }
            d.at.push(l, t.size, o.vn);
            for (let i = 0, from = t.ptr >> 2, to = o.vn; i < top; i++, from += step) for (let k = 0; k < t.size; k++) v[to++] = HF[from + k];
            o.vn += top * t.size;
        }
        d.vn = o.vn - d.v;

        d.u = o.un; d.un = a.size;
        grow(o, 'u', o.un + a.size);
        for (let i = 0; i < a.size; i++) o.u[o.un + i] = a.want[i];
        o.un += a.size;

        let n = 0;
        for (const s of a.list) if (s.kind === 0) { const unit = a.want[s.at], t = want.tex[unit]; d.tex[n] = t; d.ver[n] = t ? t.ddlcVersion | 0 : 0; n++; }
        d.tex.length = d.ver.length = n;
        d.blend = want.blend; d.func = want.func;

        // Where is it on the screen? Only known if nothing else moves its corners.
        d.x0 = d.y0 = -1e9; d.x1 = d.y1 = 1e9;
        if (o !== single && a.flat && a.transform >= 0 && position >= 0 && width >= 2) {
            const m = a.want, q = a.transform, v = o.v, P = want.port;
            let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9, good = true;
            for (let i = 0; i < top; i++) {
                const f = position + i * width, x = v[f], y = v[f + 1], z = width > 2 ? v[f + 2] : 0, w = width > 3 ? v[f + 3] : 1;
                const W = m[q + 3] * x + m[q + 7] * y + m[q + 11] * z + m[q + 15] * w;
                if (!(W > 1e-6)) { good = false; break; }
                const X = P[0] + ((m[q] * x + m[q + 4] * y + m[q + 8] * z + m[q + 12] * w) / W + 1) / 2 * P[2];
                const Y = P[1] + ((m[q + 1] * x + m[q + 5] * y + m[q + 9] * z + m[q + 13] * w) / W + 1) / 2 * P[3];
                if (X < x0) x0 = X; if (X > x1) x1 = X; if (Y < y0) y0 = Y; if (Y > y1) y1 = Y;
            }
            if (good && x0 === x0 && y0 === y0 && x1 === x1 && y1 === y1) { d.x0 = Math.floor(x0) - 2; d.y0 = Math.floor(y0) - 2; d.x1 = Math.ceil(x1) + 2; d.y1 = Math.ceil(y1) + 2; }
        }
        o.n++;
    }

    // How far things may be from where they should be, in pixels.
    const NEAR = 0.1;

    // If something has moved less than that, it stays where it was. It's always
    // compared to where it really should be, so it never gets further away.
    let shift = 0; // How far it has moved. -1 if that's not the only difference.
    function snap(a, x, b, y) {
        shift = -1;
        const k = x.program.ddlc, t = k.transform;
        if (t < 0 || !k.flat || x.x0 < -1e8 || y.x0 < -1e8 || x.un !== y.un || x.vn !== y.vn || x.count !== y.count) return;
        const p = x.u + t, q = y.u + t;
        let same = true;
        for (let i = 0; i < 16; i++) if (a.u[p + i] !== b.u[q + i]) { same = false; break; }
        if (same) { shift = 0; return; }
        // Only for things that are moved, not turned or tilted, with all corners at the same depth.
        for (const i of [2, 3, 6, 7, 10, 11, 14, 15]) if (a.u[p + i] !== b.u[q + i]) return;
        if (a.u[p + 3] || a.u[p + 7] || a.u[p + 11] || a.u[p + 15] !== 1) return;
        const v = x.at.indexOf(k.position), from = v % 3 === 0 ? x.at[v + 2] : -1, size = x.at[v + 1];
        if (from < 0) return;
        let most = 0;
        const u = a.u, w = b.u, n = NEAR * 2, W = b.port[2], H = b.port[3];
        for (let i = from, e = from + (x.at.length > v + 3 ? x.at[v + 5] - from : x.v + x.vn - from); i + 1 < e; i += size) {
            const X = a.v[i], Y = a.v[i + 1], Z = size > 2 ? a.v[i + 2] : 0;
            most = Math.max(most, Math.abs(((u[p] - w[q]) * X + (u[p + 4] - w[q + 4]) * Y + (u[p + 8] - w[q + 8]) * Z + u[p + 12] - w[q + 12]) * W),
                Math.abs(((u[p + 1] - w[q + 1]) * X + (u[p + 5] - w[q + 5]) * Y + (u[p + 9] - w[q + 9]) * Z + u[p + 13] - w[q + 13]) * H));
        }
        shift = most / 2;
        if (most > n) return;
        for (let i = 0; i < 16; i++) w[q + i] = u[p + i];
        y.x0 = x.x0; y.y0 = x.y0; y.x1 = x.x1; y.y1 = x.y1;
    }

    function sameDraw(a, x, b, y) {
        shift = -1;
        if (x.program !== y.program || x.count !== y.count || x.vn !== y.vn || x.un !== y.un || x.blend !== y.blend || x.tex.length !== y.tex.length || x.at.length !== y.at.length) return false;
        for (let i = 0; i < x.tex.length; i++) if (x.tex[i] !== y.tex[i] || x.ver[i] !== y.ver[i]) return false;
        if (x.func !== y.func) for (let i = 0; i < 6; i++) if (x.func[i] !== y.func[i]) return false;
        snap(a, x, b, y);
        const far = shift, t = x.program.ddlc.transform;
        shift = -1;
        let same = true;
        for (let i = 0; i < x.un; i++) if (a.u[x.u + i] !== b.u[y.u + i]) { if (far < 0 || i < t || i >= t + 16) return false; same = false; }
        for (let i = 0; i < x.vn; i++) if (a.v[x.v + i] !== b.v[y.v + i]) return false;
        for (let i = 0; i < x.count; i++) if (a.i[x.i + i] !== b.i[y.i + i]) return false;
        for (let i = 0; i < x.at.length; i += 3) if (x.at[i] !== y.at[i] || x.at[i + 1] !== y.at[i + 1] || x.at[i + 2] - x.v !== y.at[i + 2] - y.v) return false;
        shift = far;
        return same;
    }

    // Draws the notes. With a box, only what touches it.
    function draw(o, box, only) {
        if (!o.n) return;
        gl.bindVertexArray(vao);
        gl.bindBuffer(ARRAY, vbo);
        gl.bufferData(ARRAY, o.v, gl.STREAM_DRAW, 0, o.vn);
        gl.bindBuffer(ELEMENTS, ibo);
        gl.bufferData(ELEMENTS, o.i, gl.STREAM_DRAW, 0, o.in);

        for (let k = o === single || only !== undefined ? 0 : box ? bottom(o, box[0], box[1], box[2], box[3]) : bottom(o, 0, 0, o.w, o.h); k < o.n; k++) {
            if (only !== undefined && k !== only) continue;
            const d = o.draws[k];
            if (box && (d.x1 <= box[0] || d.y1 <= box[1] || d.x0 >= box[2] || d.y0 >= box[3])) continue;
            setProgram(d.program);
            const a = d.program.ddlc;
            let n = 0;
            for (const s of a.list) if (s.kind === 0 && n < d.tex.length) setTexture(o.u[d.u + s.at], d.tex[n++]);
            sendUniforms(d.program, o.u, d.u);
            setBlend(d.blend, d.func);
            let mask = 0;
            for (let i = 0; i < d.at.length; i += 3) { gl.vertexAttribPointer(d.at[i], d.at[i + 1], FLOAT, false, 0, d.at[i + 2] * 4); mask |= 1 << d.at[i]; }
            for (let i = 0, x = mask ^ enabled; x; i++, x >>= 1) if (x & 1) { if (mask >> i & 1) gl.enableVertexAttribArray(i); else gl.disableVertexAttribArray(i); }
            enabled = mask;
            gl.drawElements(TRIANGLES, d.count, USHORT, d.i * 2);
        }

        gl.bindVertexArray(null);
        gl.bindBuffer(ARRAY, glue.arrayBuffer());
    }

    function drawFull(o) {
        setPort(o.port); setClear(o.clear);
        gl.clear(COLOR);
        draw(o, null);
    }

    /***************************************************************************
     * What hides everything behind it.
     ***************************************************************************/

    // The box around everything in a picture that isn't completely opaque.
    function holesOf(w, h, pixels) {
        if (w * h < 200000) return null;
        const line = rowLength || w, from = pixels >>> 2, H = glue.u32();
        const clear = (i) => H[i] < 0xff000000;
        let y0 = 0, y1 = h - 1;
        const any = (y) => { for (let i = from + y * line, e = i + w; i < e; i++) if (H[i] < 0xff000000) return true; return false; };
        while (y0 < h && !any(y0)) y0++;
        if (y0 === h) return [0, 0, 0, 0];
        while (!any(y1)) y1--;
        let x0 = w, x1 = 0;
        for (let y = y0; y <= y1 && (x0 > 0 || x1 < w); y++) {
            const row = from + y * line;
            for (let x = 0; x < x0; x++) if (clear(row + x)) x0 = x;
            for (let x = w; x > x1; x--) if (clear(row + x - 1)) { x1 = x; break; }
        }
        return x0 <= 0 && y0 <= 0 && x1 >= w && y1 >= h - 1 ? null : [x0, y0, x1, y1 + 1];
    }

    const whole = [0, 0, 0, 0], open = [0, 0, 0, 0];

    // Is this a picture that hides things? Then "whole" is where it is on the screen,
    // and "open" the part of that where something behind it may be visible.
    function hides(o, d) {
        const p = d.program, a = p.ddlc;
        if (!p.ddlcPlain || !p.ddlcFlat || d.count !== 6 || d.tex.length !== 1 || !d.tex[0] || d.x0 < -1e8 || !d.blend) return false;
        const holes = d.tex[0].ddlcHoles, f = d.func;
        if (!holes || f[0] !== ONE || f[1] !== NO_ALPHA || f[2] !== ONE || f[3] !== NO_ALPHA || f[4] !== ADD || f[5] !== ADD) return false;
        if (a.coords === undefined) a.coords = gl.getAttribLocation(p, 'a_tex_coord');
        for (const s of a.list) if (s.kind === 1 && s.solid === undefined) s.solid = /^u_renpy_(alpha|over)$/.test(p.uniformArrayNamesById[s.id] || '');
        for (const s of a.list) if (s.solid && o.u[d.u + s.at] !== 1) return false;

        let P = -1, PS = 0, T = -1, TS = 0;
        for (let i = 0; i < d.at.length; i += 3) { if (d.at[i] === a.position) { P = d.at[i + 2]; PS = d.at[i + 1]; } if (d.at[i] === a.coords) { T = d.at[i + 2]; TS = d.at[i + 1]; } }
        let each = 0;
        for (let i = 1; i < d.at.length; i += 3) each += d.at[i];
        if (P < 0 || T < 0 || d.vn !== each * 4) return false;

        const m = o.u, q = d.u + a.transform, V = o.v, port = o.port;
        if (m[q + 1] || m[q + 4] || m[q + 3] || m[q + 7] || m[q + 15] !== 1) return false;
        let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9, u0 = 0, u1 = 0, v0 = 0, v1 = 0;
        for (let i = 0; i < 4; i++) {
            const x = port[0] + (m[q] * V[P + i * PS] + m[q + 12] + 1) / 2 * port[2], y = port[1] + (m[q + 5] * V[P + i * PS + 1] + m[q + 13] + 1) / 2 * port[3];
            const u = V[T + i * TS], v = V[T + i * TS + 1];
            if (x < x0) { x0 = x; u0 = u; } if (x > x1) { x1 = x; u1 = u; }
            if (y < y0) { y0 = y; v0 = v; } if (y > y1) { y1 = y; v1 = v; }
        }
        // It has to be a rectangle.
        for (let i = 0; i < 4; i++) {
            const x = port[0] + (m[q] * V[P + i * PS] + m[q + 12] + 1) / 2 * port[2], y = port[1] + (m[q + 5] * V[P + i * PS + 1] + m[q + 13] + 1) / 2 * port[3];
            if ((Math.abs(x - x0) > .01 && Math.abs(x - x1) > .01) || (Math.abs(y - y0) > .01 && Math.abs(y - y1) > .01)) return false;
            if (Math.abs(V[T + i * TS] - (Math.abs(x - x0) <= .01 ? u0 : u1)) > 1e-5 || Math.abs(V[T + i * TS + 1] - (Math.abs(y - y0) <= .01 ? v0 : v1)) > 1e-5) return false;
        }
        if (x1 - x0 < 1 || y1 - y0 < 1 || u0 === u1 || v0 === v1) return false;

        whole[0] = x0 <= .01 ? 0 : Math.ceil(x0) + 1; whole[1] = y0 <= .01 ? 0 : Math.ceil(y0) + 1;
        whole[2] = x1 >= o.w - .01 ? o.w : Math.floor(x1) - 1; whole[3] = y1 >= o.h - .01 ? o.h : Math.floor(y1) - 1;
        if (holes[2] <= holes[0]) { open[0] = open[1] = open[2] = open[3] = 0; return true; }

        // Smooth edges mix the pixels next to each other, in small versions even more of them.
        const [w, h] = d.tex[0].ddlcSize;
        const sx = (x1 - x0) / ((u1 - u0) * w), sy = (y1 - y0) / ((v1 - v0) * h);
        const mix = 2 * Math.pow(2, Math.ceil(Math.log2(Math.max(1, 1 / Math.abs(sx), 1 / Math.abs(sy)))));
        const ax = x0 + (holes[0] - u0 * w) * sx, bx = x0 + (holes[2] - u0 * w) * sx, ay = y0 + (holes[1] - v0 * h) * sy, by = y0 + (holes[3] - v0 * h) * sy;
        const mx = mix * Math.abs(sx) + 1, my = mix * Math.abs(sy) + 1;
        open[0] = Math.floor(Math.min(ax, bx) - mx); open[2] = Math.ceil(Math.max(ax, bx) + mx);
        open[1] = Math.floor(Math.min(ay, by) - my); open[3] = Math.ceil(Math.max(ay, by) + my);
        return true;
    }

    // The first thing that has to be drawn for this part of the screen.
    function bottom(o, x0, y0, x1, y1) {
        for (let k = o.n - 1; k > 0; k--) {
            const d = o.draws[k];
            if (d.x0 > x0 || d.y0 > y0 || d.x1 < x1 || d.y1 < y1 || !hides(o, d)) continue;
            if (whole[0] <= x0 && whole[1] <= y0 && whole[2] >= x1 && whole[3] >= y1 && (open[2] <= x0 || open[3] <= y0 || open[0] >= x1 || open[1] >= y1 || open[2] <= open[0])) return k;
        }
        return 0;
    }

    /***************************************************************************
     * The end of a frame.
     ***************************************************************************/

    function makeCopy(w, h) {
        if (copy && copyW === w && copyH === h) return true;
        if (copy) { gl.deleteFramebuffer(copy.f); gl.deleteTexture(copy.t); copy = null; }
        while (gl.getError()) { /* Old ones. */ if (gl.isContextLost()) return false; }
        const t = gl.createTexture(), f = gl.createFramebuffer();
        setTexture(0, t);
        gl.texStorage2D(TEXTURE, 1, gl.RGBA8, w, h);
        gl.texParameteri(TEXTURE, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(TEXTURE, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.bindFramebuffer(FB, f);
        gl.framebufferTexture2D(FB, 36064, TEXTURE, t, 0);
        const good = gl.checkFramebufferStatus(FB) === 36053 && !gl.getError();
        gl.bindFramebuffer(FB, fb);
        copy = { t, f }; copyW = w; copyH = h; copyGood = false;
        if (!good) works = false;
        return good;
    }

    let checked = false;
    function show(w, h) {
        gl.bindFramebuffer(READ_FB, copy.f);
        gl.bindFramebuffer(DRAW_FB, null);
        gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, COLOR, gl.NEAREST);
        // The first time, make sure that this browser really shows what it should.
        let good = true;
        if (!checked) {
            checked = true;
            const a = new Uint8Array(w * 4), b = new Uint8Array(w * 4);
            for (const y of [h >> 2, h >> 1, h - (h >> 2)]) {
                gl.bindFramebuffer(FB, copy.f); gl.readPixels(0, y, w, 1, 6408, 5121, a);
                gl.bindFramebuffer(FB, null); gl.readPixels(0, y, w, 1, 6408, 5121, b);
                for (let i = 0; i < a.length; i++) if (i % 4 < 3 && Math.abs(a[i] - b[i]) > 2) good = false;
            }
            if (gl.getError()) good = false;
            if (gl.isContextLost()) { good = true; checked = false; }
            if (!good) { works = copyGood = false; stats.off = 'copy'; }
        }
        gl.bindFramebuffer(FB, fb);
        return good;
    }

    // The part of the screen that's different from the last frame. null if it's all of it.
    const box = [0, 0, 0, 0], same = [];
    let moved = 0;
    function difference() {
        const a = before, b = now;
        moved = Infinity;
        if (!a.valid || a.w !== b.w || a.h !== b.h) return null;
        for (let i = 0; i < 4; i++) if (a.port[i] !== b.port[i] || a.clear[i] !== b.clear[i]) return null;

        let first = 0;
        const least = Math.min(a.n, b.n);
        while (first < least && sameDraw(a, a.draws[first], b, b.draws[first])) first++;
        if (first === a.n && first === b.n) { box[0] = box[1] = box[2] = box[3] = 0; moved = 0; return box; }
        let last = 0;
        while (last < least - first && sameDraw(a, a.draws[a.n - 1 - last], b, b.draws[b.n - 1 - last])) last++;

        box[0] = b.w; box[1] = b.h; box[2] = 0; box[3] = 0;
        const add = (d, e, next) => {
            let x0 = Math.max(0, Math.min(d.x0, e.x0)), y0 = Math.max(0, Math.min(d.y0, e.y0)), x1 = Math.min(b.w, Math.max(d.x1, e.x1)), y1 = Math.min(b.h, Math.max(d.y1, e.y1));
            // Something in front of it that's still the same may hide it.
            for (let i = next; i < b.n && x0 < x1 && y0 < y1; i++) {
                if (i < b.n - last && !same[i]) continue;
                const f = b.draws[i];
                if (f.x0 > x0 || f.y0 > y0 || f.x1 < x1 || f.y1 < y1 || !hides(b, f)) continue;
                if (whole[0] > x0 || whole[1] > y0 || whole[2] < x1 || whole[3] < y1) continue;
                x0 = Math.max(x0, open[0]); y0 = Math.max(y0, open[1]); x1 = Math.min(x1, open[2]); y1 = Math.min(y1, open[3]);
            }
            if (x0 >= x1 || y0 >= y1) return;
            box[0] = Math.min(box[0], x0); box[1] = Math.min(box[1], y0); box[2] = Math.max(box[2], x1); box[3] = Math.max(box[3], y1);
        };
        // In the middle, most of it can still be the same, if as much is drawn as before.
        const pairs = a.n === b.n;
        same.length = 0;
        if (pairs) {
            moved = 0;
            for (let i = first; i < b.n - last; i++) { same[i] = sameDraw(a, a.draws[i], b, b.draws[i]); if (!same[i]) moved = Math.max(moved, shift < 0 ? Infinity : shift); }
        }
        for (let i = first; i < b.n - last; i++) if (!same[i]) add(b.draws[i], pairs ? a.draws[i] : b.draws[i], i + 1);
        if (!pairs) for (let i = first; i < a.n - last; i++) add(a.draws[i], a.draws[i], b.n - last);
        box[0] = Math.max(0, box[0]); box[1] = Math.max(0, box[1]); box[2] = Math.min(b.w, box[2]); box[3] = Math.min(b.h, box[3]);
        if (box[2] <= box[0] || box[3] <= box[1]) box[0] = box[1] = box[2] = box[3] = 0;
        return box;
    }

    function finish() {
        if (!recording) return;
        recording = false;
        const w = now.w, h = now.h;
        findArrow();
        const time = performance.now();
        const d = dirty || document.hidden ? null : difference();
        now.valid = true;
        stats.frames++;
        stats.speed = d ? moved * 1000 / Math.max(1, time - finished) : Infinity;
        finished = time;
        skipped = false;

        if (d && d[2] === 0) {
            stats.same++;
            skipped = true;
        } else {
            const share = d ? (d[2] - d[0]) * (d[3] - d[1]) / (w * h) : 1;
            stats.share += share;
            small = share < .5 ? small + 1 : 0;

            if (works && small && copyGood) {
                drawPart(now, d);
                if (!show(w, h)) drawFull(now);
                stats.part++;
            } else if (works && small > 1 && makeCopy(w, h)) {
                gl.bindFramebuffer(FB, copy.f);
                drawFull(now);
                copyGood = true;
                stats.copied++;
                if (!show(w, h)) drawFull(now);
            } else {
                copyGood = false;
                drawFull(now);
                stats.full++;
            }
        }

        dirty = false;
        const t = before; before = now; now = t;
        settle();
        moveArrow();
    }

    /***************************************************************************
     * The little arrow at the end of a line. The engine only says that it's there.
     * It's moved from here, so the engine can sleep while somebody is reading.
     *
     * If nothing is in front of it, it even gets its own little canvas on top of the
     * game. Otherwise the browser would have to show the whole screen again each time.
     ***************************************************************************/

    const MARK = Math.fround(0.987654321); // The engine draws it with this alpha.
    let arrow = null, arrowAt = -1, arrowX = 0, arrowTimer = 0, arrowLast = 0;
    let finished = 0;

    // The same movement as in the original.
    function pose(st = (performance.now() - arrow.start) / 1000) {
        if (st >= arrow.end) return [1, 0];
        const t = st % 1.5;
        if (t < .75) { const x = 1 - Math.cos(t / .75 * Math.PI / 2), from = st >= 1.5 ? .5 : 0; return [from + (1 - from) * x, 5 * x - 5]; }
        const x = Math.cos((1 - (t - .75) / .75) * Math.PI / 2);
        return [1 - .5 * x, -5 * x];
    }

    function alphaOf(p) {
        const a = p.ddlc;
        if (a.alpha === undefined) { a.alpha = -1; for (const s of a.list) if (s.kind === 1 && p.uniformArrayNamesById[s.id] === 'u_renpy_alpha') a.alpha = s.at; }
        return a.alpha;
    }

    let paper = null, paperKey = '', paperScale = 1, onPaper = false;

    function hidePaper() {
        if (onPaper) { paper.style.visibility = 'hidden'; if (moving) moving.cancel(); moving = null; }
        onPaper = false;
    }

    window.addEventListener('resize', hidePaper);

    // Puts it onto its own canvas. False if that's not possible.
    function toPaper(o, i) {
        const d = o.draws[i], P = o.port, a = d.program.ddlc, q = d.u + a.transform, game = glue.canvas(), css = parseFloat(game.style.width);
        const x = d.x0, y = d.y0, w = d.x1 - x, h = d.y1 - y;
        if (!(css > 0) || !game.parentNode || w < 1 || h < 1 || w > 400 || h > 400 || x < 0 || y < 0 || d.x1 > o.w || d.y1 > o.h || d.tex.length !== 1 || !d.tex[0] || !d.blend) return false;
        const f = d.func;
        if (f[0] !== ONE || f[1] !== NO_ALPHA || f[2] !== ONE || f[3] !== NO_ALPHA || f[4] !== ADD || f[5] !== ADD) return false;
        const room = Math.ceil(5 * arrow.scale * P[2] / 2) + 1;
        for (let k = i + 1; k < o.n; k++) { const e = o.draws[k]; if (e.x0 < d.x1 && e.x1 > x - room && e.y0 < d.y1 && e.y1 > y) return false; }

        const part = (v) => (v - Math.floor(v)).toFixed(3);
        const t = d.tex[0];
        if (!t.ddlcId) t.ddlcId = ++papers;
        const key = [t.ddlcId, t.ddlcVersion | 0, w, h, o.u[q], o.u[q + 5], part((o.u[q + 12] + 1) / 2 * P[2] + P[0]), part((o.u[q + 13] + 1) / 2 * P[3] + P[1]), d.vn].join();

        if (!paper) {
            paper = document.createElement('canvas');
            paper.setAttribute('aria-hidden', 'true');
            paper.style.cssText = 'position:absolute;display:block;pointer-events:none;visibility:hidden;will-change:transform,opacity';
        }
        if (paper.parentNode !== game.parentNode) game.after(paper);

        if (key !== paperKey) {
            const tex = gl.createTexture(), into = gl.createFramebuffer(), data = new Uint8Array(w * h * 4);
            setTexture(0, tex);
            gl.texStorage2D(TEXTURE, 1, gl.RGBA8, w, h);
            gl.bindFramebuffer(FB, into);
            gl.framebufferTexture2D(FB, 36064, TEXTURE, tex, 0);
            setPort([P[0] - x, P[1] - y, P[2], P[3]]); setClear([0, 0, 0, 0]);
            gl.clear(COLOR);
            o.u[d.u + a.alpha] = 1;
            draw(o, null, i);
            gl.readPixels(0, 0, w, h, 6408, 5121, data);
            gl.bindFramebuffer(FB, fb);
            gl.deleteFramebuffer(into); gl.deleteTexture(tex); has.tex[0] = null;
            setTexture(0, null);

            paper.width = w; paper.height = h;
            const c = paper.getContext('2d'), image = c.createImageData(w, h);
            for (let j = 0; j < h; j++) for (let k = 0; k < w; k++) {
                const from = ((h - 1 - j) * w + k) * 4, to = (j * w + k) * 4, alpha = data[from + 3];
                for (let n = 0; n < 3; n++) image.data[to + n] = alpha ? Math.min(255, Math.round(data[from + n] * 255 / alpha)) : 0;
                image.data[to + 3] = alpha;
            }
            c.putImageData(image, 0, 0);
            paperKey = key;
        }

        // The game's canvas doesn't have it any more.
        o.u[d.u + a.alpha] = 0;
        const size = css / o.w;
        paperScale = arrow.scale * P[2] / 2 * size;
        paper.style.width = w * size + 'px'; paper.style.height = h * size + 'px';
        paper.style.left = parseFloat(game.style.left || 0) + x * size + 'px';
        paper.style.top = parseFloat(game.style.top || 0) + (o.h - d.y1) * size + 'px';
        movePaper();
        paper.style.visibility = '';
        return true;
    }

    // The browser can move it without any help. It only has to know the way once.
    let papers = 0, moving = null;
    function movePaper() {
        if (moving) moving.cancel();
        const way = [], steps = Math.round(arrow.end / .075);
        for (let i = 0; i <= steps; i++) {
            const [alpha, x] = pose(arrow.end * i / steps);
            way.push({ opacity: alpha, transform: 'translateX(' + (x * paperScale).toFixed(3) + 'px)' });
        }
        moving = paper.animate(way, { duration: arrow.end * 1000, fill: 'both' });
        moving.currentTime = performance.now() - arrow.start;
    }

    function putArrow(o) {
        const d = o.draws[arrowAt], a = d.program.ddlc, [alpha, x] = pose();
        o.u[d.u + a.alpha] = alpha;
        o.u[d.u + a.transform + 12] = arrowX + x * arrow.scale;
    }

    function findArrow() {
        const was = onPaper;
        onPaper = false;
        lookForArrow();
        if (was && !onPaper) { onPaper = true; hidePaper(); }
    }

    function lookForArrow() {
        arrowAt = -1;
        if (!arrow) return;
        for (let i = now.n - 1; i >= 0; i--) {
            const d = now.draws[i], at = alphaOf(d.program);
            if (at < 0 || now.u[d.u + at] !== MARK) continue;
            const t = d.program.ddlc.transform;
            if (t < 0 || d.x0 < -1e8) return;
            arrowAt = i;
            arrowX = now.u[d.u + t + 12];
            if (toPaper(now, i)) { onPaper = true; return; }
            // All of the places where it can be.
            d.x0 -= Math.ceil(5 * arrow.scale * now.port[2] / 2) + 1;
            putArrow(now);
            return;
        }
    }

    function moveArrow() {
        if (arrowAt < 0 || arrowTimer || arrow.done || onPaper) return;
        arrowTimer = setTimeout(() => { arrowTimer = requestAnimationFrame(arrowFrame); }, 8);
    }

    function arrowFrame(time) {
        arrowTimer = 0;
        if (off || recording || onPaper || arrowAt < 0 || !before.valid || gl !== glue.context() || gl.isContextLost()) return;
        const o = before, w = o.w, h = o.h;
        if (w !== gl.drawingBufferWidth || h !== gl.drawingBufferHeight) return;
        const ready = time - arrowLast > 13.5;
        const last = performance.now() - arrow.start >= arrow.end * 1000;
        if (!ready && !last) { arrowTimer = requestAnimationFrame(arrowFrame); return; }
        arrowLast = time;
        try {
            const d = o.draws[arrowAt];
            putArrow(o);
            if (works && copyGood) {
                const x0 = Math.max(0, d.x0), y0 = Math.max(0, d.y0), x1 = Math.min(w, d.x1), y1 = Math.min(h, d.y1);
                if (x0 < x1 && y0 < y1) { drawPart(o, [x0, y0, x1, y1]); if (!show(w, h)) drawFull(o); }
            } else if (works && makeCopy(w, h)) {
                gl.bindFramebuffer(FB, copy.f);
                drawFull(o);
                copyGood = true;
                if (!show(w, h)) drawFull(o);
            } else {
                drawFull(o);
            }
            skipped = false;
            if (last) arrow.done = true;
            stats.arrows++;
            settle();
        } catch (e) { giveUp(e); return; }
        moveArrow();
    }

    // Called by the engine: for how long it has been there, when it stops, and the size of a pixel.
    stats.arrow = (st, end, scale) => { arrow = { start: performance.now() - st * 1000, end, scale, done: false, tries: 0 }; };

    function drawPart(o, d) {
        gl.bindFramebuffer(FB, copy.f);
        gl.enable(SCISSOR);
        gl.scissor(d[0], d[1], d[2] - d[0], d[3] - d[1]);
        setPort(o.port); setClear(o.clear);
        gl.clear(COLOR);
        draw(o, d);
        gl.disable(SCISSOR);
    }

    // Something that isn't known here comes in the middle of a frame.
    function leave() {
        if (!recording) return;
        recording = false;
        copyGood = false; small = 0; skipped = false;
        drawFull(now);
        now.valid = before.valid = false;
        settle();
        retry();
    }

    // The engine loads a picture in the middle of a frame, so that ends too early, and
    // the rest of it is drawn right away.
    function stray() {
        if (skipped && before.valid) { drawFull(before); settle(); }
        skipped = false;
        before.valid = copyGood = false;
        small = 0;
        retry();
    }

    // There are no notes of this frame, so the arrow needs another one.
    function retry() {
        arrowAt = -1;
        hidePaper();
        if (!arrow || arrow.done || arrow.tries > 2) return;
        arrow.tries++;
        setTimeout(() => { if (window.ddlcRedraw) window.ddlcRedraw(); }, 30);
    }

    /***************************************************************************
     * Pictures the engine makes for itself. It draws them into a buffer, and then
     * copies that into a new texture. They can be drawn into the texture right away.
     ***************************************************************************/

    let fresh = null; // The newest empty texture.
    let aim = null, aimed = null;
    let deep = false; // Something needs the depth buffer.
    let loaded = null; // The picture that was just drawn into the buffer.
    let rowLength = 0;

    function aimAt(t) {
        if (!aim) aim = gl.createFramebuffer();
        gl.bindFramebuffer(FB, aim);
        gl.framebufferTexture2D(FB, 36064, TEXTURE, t, 0);
        aimed = t;
        if (!aim.checked) {
            aim.checked = true;
            if (gl.checkFramebufferStatus(FB) !== 36053) { deep = true; gl.bindFramebuffer(FB, fb); aimed = null; }
        }
    }

    // It's needed in the buffer after all.
    function missed() {
        if (!aimed) return;
        const [w, h] = aimed.ddlcEmpty;
        aimed = null;
        gl.bindFramebuffer(READ_FB, aim);
        gl.bindFramebuffer(DRAW_FB, fb);
        gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, COLOR, gl.NEAREST);
        gl.bindFramebuffer(FB, fb);
    }

    /***************************************************************************
     * The functions the engine calls.
     ***************************************************************************/

    const touch = () => { const t = want.tex[want.unit]; if (t) t.ddlcVersion = (t.ddlcVersion | 0) + 1; };
    const later = () => { if (recording && !off) try { finish(); } catch (e) { giveUp(e); } };

    // Something is wrong here. Then everything goes to WebGL directly again.
    let off = false;
    function giveUp(e) {
        console.warn('paint', e);
        if (off) return;
        off = true;
        stats.speed = Infinity;
        hidePaper();
        stats.off = String(e);
        try {
            const unfinished = recording;
            recording = false; aimed = null;
            gl.disable(SCISSOR);
            gl.bindVertexArray(null);
            gl.bindFramebuffer(FB, fb);
            if (unfinished) drawFull(now);
            settle();
            gl.bindBuffer(ARRAY, glue.arrayBuffer());
            attributes.forEach((t, i) => { if (t && t.on) gl.enableVertexAttribArray(i); });
        } catch (x) { console.warn('paint', x); }
        // The whole screen again, soon.
        setTimeout(() => { if (window.ddlcRedraw) window.ddlcRedraw(); }, 50);
    }
    const put = (kind, size) => (l, a, b, c, d) => {
        if (!want.program || l < 0) return;
        const s = slot(l, kind, size), w = want.program.ddlc.want;
        w[s.at] = a;
        if (size > 1) w[s.at + 1] = b;
        if (size > 2) w[s.at + 2] = c;
        if (size > 3) w[s.at + 3] = d;
    };
    const func = (a, b, c, d, e, f) => { const o = want.func; if (o[0] !== a || o[1] !== b || o[2] !== c || o[3] !== d || o[4] !== e || o[5] !== f) want.func = [a, b, c, d, e, f]; if (!recording) setBlend(want.blend, want.func); };
    const plain = () => !glue.arrayBuffer() && !glue.elementBuffer();

    const own = (old) => ({
        UseProgram(p) { p = glue.program(p); want.program = p; glue.current(p); if (!recording) setProgram(p); },
        ActiveTexture(u) { want.unit = u - 33984; if (want.unit >= UNITS) throw new Error('Too many textures'); if (!recording) setUnit(want.unit); },
        BindTexture(target, t) {
            if (target !== TEXTURE) { leave(); return old.BindTexture(target, t); }
            t = glue.texture(t); want.tex[want.unit] = t;
            if (!recording) setTexture(want.unit, t);
        },
        Uniform1i: put(0, 1), Uniform1f: put(1, 1), Uniform2f: put(2, 2), Uniform3f: put(3, 3), Uniform4f: put(4, 4),
        UniformMatrix4fv(l, count, transpose, value) {
            if (count !== 1 || transpose) throw new Error('Unknown matrix');
            if (!want.program || l < 0) return;
            const s = slot(l, 5, 16), w = want.program.ddlc.want, H = glue.f32();
            for (let i = 0, v = value >> 2; i < 16; i++) w[s.at + i] = H[v + i];
        },
        Viewport(x, y, w, h) { want.port = [x, y, w, h]; if (!recording) setPort(want.port); },
        ClearColor(r, g, b, a) { want.clear = [r, g, b, a]; if (!recording) setClear(want.clear); },
        Enable(c) { if (c === BLEND) { want.blend = true; if (!recording) setBlend(true, want.func); } else { leave(); if (c === 2929) { missed(); deep = true; } old.Enable(c); } },
        Disable(c) { if (c === BLEND) { want.blend = false; if (!recording) setBlend(false, want.func); } else { leave(); old.Disable(c); } },
        BlendFunc(a, b) { func(a, b, a, b, want.func[4], want.func[5]); },
        BlendFuncSeparate(a, b, c, d) { func(a, b, c, d, want.func[4], want.func[5]); },
        BlendEquation(e) { const f = want.func; func(f[0], f[1], f[2], f[3], e, e); },
        BlendEquationSeparate(e, g) { const f = want.func; func(f[0], f[1], f[2], f[3], e, g); },
        BindFramebuffer(target, f) { later(); missed(); old.BindFramebuffer(target, f); if (target === FB) fb = glue.framebuffer(f); },
        Clear(mask) {
            later();
            missed();
            const t = fresh, P = want.port;
            fresh = loaded = null;
            if (fb && mask === COLOR && t && !deep && t === want.tex[want.unit] && !P[0] && !P[1] && P[2] === t.ddlcEmpty[0] && P[3] === t.ddlcEmpty[1]) aimAt(t);
            if (fb || mask !== COLOR || !vao) return old.Clear(mask);
            start(now);
            now.port = want.port; now.clear = want.clear;
            now.w = gl.drawingBufferWidth; now.h = gl.drawingBufferHeight;
            recording = true;
            // At the latest, it's drawn before the browser shows the canvas.
            Promise.resolve().then(later);
        },
        VertexAttribPointer(l, size, type, normalized, stride, ptr) {
            old.VertexAttribPointer(l, size, type, normalized, stride, ptr);
            const t = attributes[l] || (attributes[l] = { on: false });
            t.size = size; t.stride = stride; t.ptr = ptr; t.good = type === FLOAT && !normalized && !(stride & 3) && !(ptr & 3) && !glue.arrayBuffer();
        },
        EnableVertexAttribArray(l) { (attributes[l] || (attributes[l] = {})).on = true; glue.client(l).enabled = true; },
        DisableVertexAttribArray(l) { (attributes[l] || (attributes[l] = {})).on = false; glue.client(l).enabled = false; },
        DrawElements(mode, count, type, indices) {
            if (!count) return;
            if (mode === TRIANGLES && type === USHORT && !(indices & 1) && plain() && attributes.every((t) => !t || !t.on || t.good)) {
                if (recording) return note(now, count, indices);
                if (!fb) stray();
                start(single); note(single, count, indices); draw(single, null); settle();
                const t = want.tex[0], P = want.port;
                loaded = fb && !aimed && want.program.ddlcLoad && t && t.ddlcHoles && !P[0] && !P[1] && P[2] === t.ddlcSize[0] && P[3] === t.ddlcSize[1] ? t : null;
                return;
            }
            leave();
            sendUniforms(want.program, about(want.program).want, 0);
            const on = attributes.map((t, i) => (t && t.on ? i : -1)).filter((i) => i >= 0);
            for (const i of on) gl.enableVertexAttribArray(i);
            old.DrawElements(mode, count, type, indices);
            for (const i of on) gl.disableVertexAttribArray(i);
        },
        TexImage2D(target, level, inner, w, h, border, format, type, pixels) {
            leave();
            const t = want.tex[want.unit];
            touch();
            if (!level && t) { t.ddlcSize = [w, h]; t.ddlcHoles = pixels && target === TEXTURE && inner === 6408 && format === 6408 && type === 5121 && !glue.unpackBuffer() ? holesOf(w, h, pixels) : null; }
            old.TexImage2D(target, level, inner, w, h, border, format, type, pixels);
            if (!level) {
                fresh = t && !pixels && target === TEXTURE && inner === 6408 && format === 6408 && type === 5121 && !(glue.unpackBuffer()) ? t : null;
                if (fresh) t.ddlcEmpty = [w, h];
            }
        },
        CopyTexImage2D(target, level, inner, x, y, w, h, border) {
            leave();
            const t = want.tex[want.unit];
            touch();
            if (!level && t) {
                t.ddlcSize = [w, h];
                // A picture that was just loaded gets its final form like this.
                t.ddlcHoles = loaded && !x && !y && w === loaded.ddlcSize[0] && h === loaded.ddlcSize[1] ? loaded.ddlcHoles : null;
            }
            loaded = null;
            if (aimed) {
                const e = aimed.ddlcEmpty;
                if (t === aimed && target === TEXTURE && !level && inner === 6408 && !x && !y && w === e[0] && h === e[1]) {
                    aimed = null;
                    gl.bindFramebuffer(FB, fb);
                    return;
                }
                missed();
            }
            old.CopyTexImage2D(target, level, inner, x, y, w, h, border);
        },
        ReadPixels(...a) {
            later();
            missed();
            // The canvas is empty if nothing was drawn right before this.
            if (!fb && skipped && before.valid) { drawFull(before); settle(); skipped = false; copyGood = false; }
            old.ReadPixels(...a);
        },
        GetFloatv(name, p) {
            if (name === 2978) { const H = glue.f32(); for (let i = 0; i < 4; i++) H[(p >> 2) + i] = want.port[i]; return; }
            leave(); old.GetFloatv(name, p);
        },
        ShaderSource(shader, ...a) {
            old.ShaderSource(shader, ...a);
            const s = glue.shader(shader), text = gl.getShaderSource(s) || '';
            // The ones that only show a picture.
            const body = (/void main\(\)\s*\{([^{}]*)\}\s*$/.exec(text) || ['', ''])[1].replace(/\s+/g, '');
            s.ddlcPlain = /^gl_FragColor=texture2D\(tex0,v_tex_coord\.xy,u_lod_bias\);(gl_FragColor=gl_FragColor\*vec4\(u_renpy_alpha,u_renpy_alpha,u_renpy_alpha,u_renpy_alpha\*u_renpy_over\);)?$/.test(body);
            s.ddlcLoad = body === 'gl_FragColor=texture2D(tex0,v_tex_coord.xy,-1.0);';
            const uses = text.match(/gl_Position/g);
            if (uses) s.ddlcFlat = uses.length === 1 && /gl_Position\s*=\s*u_transform\s*\*\s*a_position\s*;/.test(text) && !/(^|[^=!<>])\ba_position\s*(\.\w+\s*)?[-+*/]?=[^=]/.test(text);
        },
        AttachShader(p, s) {
            old.AttachShader(p, s);
            const x = glue.shader(s), y = glue.program(p);
            if (x.ddlcFlat !== undefined) y.ddlcFlat = x.ddlcFlat;
            if (x.ddlcPlain) y.ddlcPlain = true;
            if (x.ddlcLoad) y.ddlcLoad = true;
        },
        PixelStorei(name, value) { leave(); if (name === 3314) rowLength = value; old.PixelStorei(name, value); },
        LinkProgram(p) { leave(); old.LinkProgram(p); glue.program(p).ddlc = null; },
        DeleteTextures(n, list) {
            leave();
            const H = glue.i32();
            for (let i = 0; i < n; i++) { const t = glue.texture(H[(list >> 2) + i]); if (t === aimed) missed(); if (t === fresh) fresh = null; if (t) for (let u = 0; u < UNITS; u++) { if (want.tex[u] === t) want.tex[u] = null; if (has.tex[u] === t) has.tex[u] = null; } }
            old.DeleteTextures(n, list);
        },
    });

    // They don't change anything that matters here.
    const HARMLESS = /^(Get(?!Float|Integer|Boolean|Uniform[fiu])\w*|Gen(?!erateMipmap)\w*|Is\w+|CheckFramebufferStatus|CreateShader|CreateProgram|CompileShader)$/;
    const CONTENT = /^(Tex|CopyTex|CompressedTex|GenerateMipmap)/;

    for (const k in table) {
        const f = table[k];
        if (typeof f !== 'function') continue;
        if (f.name === '_eglSwapBuffers') { table[k] = (...a) => { later(); return f(...a); }; continue; }
        const m = /^_(?:emscripten_)?gl([A-Z]\w*)$/.exec(f.name);
        if (!m) continue;
        const name = m[1];
        // All of them have the same names in the original.
        const mine = own(new Proxy({}, { get: () => f }))[name];
        if (mine) {
            table[k] = function (...a) {
                if (off) return f(...a);
                try {
                    if (gl !== glue.context()) { if (!glue.context()) return f(...a); init(); }
                    return mine(...a);
                } catch (e) {
                    giveUp(e);
                    return f(...a);
                }
            };
        } else if (!HARMLESS.test(name)) {
            const changes = CONTENT.test(name);
            table[k] = function (...a) {
                if (gl && !off) { if (name === 'Finish' || name === 'Flush') later(); else { leave(); if (/^(Framebuffer|Blit|CopyTex|Renderbuffer|DeleteFramebuffers)/.test(name)) missed(); } if (changes) touch(); }
                return f(...a);
            };
        }
    }

    glue.canvas().addEventListener('webglcontextrestored', () => { gl = null; }, true);
}
