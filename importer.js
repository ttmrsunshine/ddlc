/*
 * Reads the ZIP files that players choose, and keeps what's inside in the
 * storage of the browser. Nothing is uploaded, and nothing of it is part of
 * this site.
 *
 *   ddlcImport.add(file, progress)          DDLC from ddlc.moe, or a mod of it
 *   ddlcImport.base()                       is DDLC there?
 *   ddlcImport.mods()                       the mods on this device
 *
 * This file is the same in every folder of this site that has a player.
 */
(function () {
    'use strict';

    // The page can be in the folder of the site, or in a folder inside it.
    const SITE = new URL(document.currentScript.dataset.site || './', location.href).href;
    const GAME = SITE + 'game/';
    const MODS = SITE + 'player/mods/';

    // The pictures and the music of DDLC, one by one, and everything else that
    // belongs to it in one file.
    const DDLC = 'ddlc-web-v9';
    const PACK = GAME + '_pack';
    const LIST = 'mod-list';

    const encode = (f) => f.split('/').map(encodeURIComponent).join('/');
    const text = (b) => new TextDecoder().decode(b);
    const base = (n) => n.slice(n.lastIndexOf('/') + 1);

    class Problem extends Error { }

    /***************************************************************************
     * ZIP.
     ***************************************************************************/

    const view = async (file, from, to) => new DataView(await file.slice(from, to).arrayBuffer());

    async function readZip(file) {
        const first = await view(file, 0, 8);
        const magic = first.byteLength >= 4 ? first.getUint32(0) : 0;
        if (magic === 0x52617221) throw new Problem('This is a RAR file. Please unpack it, and pack the folder as a ZIP file.');
        if (magic === 0x377abcaf) throw new Problem('This is a 7z file. Please unpack it, and pack the folder as a ZIP file.');

        const start = Math.max(0, file.size - 65557);
        const tail = await view(file, start, file.size);
        let at = tail.byteLength - 22;
        while (at >= 0 && tail.getUint32(at, true) !== 0x06054b50) at--;
        if (at < 0) throw new Problem('This isn\'t a ZIP file, or it\'s damaged. Please download it again.');

        let size = tail.getUint32(at + 12, true), offset = tail.getUint32(at + 16, true);
        const big = (v, p) => Number(v.getBigUint64(p, true));

        // Files of more than 4 GB, or made by programs that always write these.
        if ((size === 0xffffffff || offset === 0xffffffff) && at >= 20 && tail.getUint32(at - 20, true) === 0x07064b50) {
            const where = big(tail, at - 12);
            const end = await view(file, where, where + 56);
            size = big(end, 40);
            offset = big(end, 48);
        }

        const dir = await view(file, offset, offset + size);
        const entries = [];

        for (let p = 0; p + 46 <= dir.byteLength && dir.getUint32(p, true) === 0x02014b50;) {
            const n = dir.getUint16(p + 28, true), extra = dir.getUint16(p + 30, true);
            const x = {
                name: text(new Uint8Array(dir.buffer, p + 46, n)).replace(/\\/g, '/'),
                locked: dir.getUint16(p + 8, true) & 1,
                method: dir.getUint16(p + 10, true), crc: dir.getUint32(p + 16, true),
                packed: dir.getUint32(p + 20, true), size: dir.getUint32(p + 24, true), at: dir.getUint32(p + 42, true),
            };
            for (let q = p + 46 + n, end = q + extra; q + 4 <= end;) {
                const len = dir.getUint16(q + 2, true);
                if (dir.getUint16(q, true) === 1) {
                    let r = q + 4;
                    for (const k of ['size', 'packed', 'at']) if (x[k] === 0xffffffff) { x[k] = big(dir, r); r += 8; }
                }
                q += 4 + len;
            }
            if (!x.name.endsWith('/')) entries.push(x);
            p += 46 + n + extra + dir.getUint16(p + 32, true);
        }

        if (!entries.length) throw new Problem('This ZIP file is empty.');
        if (entries.some((x) => x.locked)) throw new Problem('This ZIP file has a password. Please unpack it, and pack it again without one.');

        // The Android version of a mod is a ZIP file, too. All names have an "x-" there.
        if (entries.some((x) => x.name === 'AndroidManifest.xml')) {
            const inside = entries.filter((x) => x.name.startsWith('assets/x-'));
            if (!inside.length) throw new Problem('This Android app isn\'t a mod of DDLC that can be read here. Please use the version for PC.');
            for (const x of inside) x.name = x.name.slice(7).split('/').map((n) => n.replace(/^x-/, '')).join('/');
            return inside;
        }
        return entries;
    }

    // What's inside of an entry, piece by piece. The files can be bigger than the
    // memory of a phone.
    async function stream(file, x) {
        const head = await view(file, x.at, x.at + 30);
        const from = x.at + 30 + head.getUint16(26, true) + head.getUint16(28, true);
        const part = file.slice(from, from + x.packed);
        if (x.method === 0) return part.stream();
        if (x.method !== 8) throw new Problem('This ZIP file is packed in a way that browsers can\'t read. Please unpack it, and pack it again as a normal ZIP file.');
        return part.stream().pipeThrough(new DecompressionStream('deflate-raw'));
    }

    async function unpack(file, x) {
        const data = await new Response(await stream(file, x)).arrayBuffer().catch(() => null);
        if (!data || data.byteLength !== x.size) throw new Problem('The ZIP file is damaged. Please download it again.');
        return new Uint8Array(data);
    }

    const inflate = async (data, how) => new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream(how || 'deflate'))).arrayBuffer());

    /***************************************************************************
     * RPA: the archives of Ren'Py.
     ***************************************************************************/

    // Python's way to write down lists. Only what's needed for the index.
    function unpickle(b) {
        const v = new DataView(b.buffer, b.byteOffset, b.length), utf = new TextDecoder(), MARK = {};
        let p = 0;
        const s = [], memo = [];
        const str = (n) => { const t = utf.decode(b.subarray(p, p + n)); p += n; return t; };
        const raw = (n) => { const t = b.slice(p, p + n); p += n; return t; };
        // Bytes of Python 2 can be a name or the beginning of a file.
        const old = (n) => { const t = raw(n); t.toString = () => utf.decode(t); return t; };
        const u8 = () => b[p++], u16 = () => { p += 2; return v.getUint16(p - 2, true); }, u32 = () => { p += 4; return v.getUint32(p - 4, true); };
        const line = () => { const e = b.indexOf(10, p), t = utf.decode(b.subarray(p, e)); p = e + 1; return t; };
        const cut = () => { const i = s.lastIndexOf(MARK), r = s.slice(i + 1); s.length = i; return r; };
        const long = (n) => { let r = 0n; for (let i = 0; i < n; i++) r |= BigInt(b[p + i]) << BigInt(8 * i); if (n && b[p + n - 1] > 127) r -= 1n << BigInt(8 * n); p += n; return r; };
        const last = () => s[s.length - 1];
        for (;;) {
            const o = String.fromCharCode(u8());
            switch (o) {
                case '\x80': p++; break;
                case '\x95': p += 8; break;
                case '}': s.push(new Map()); break;
                case ']': case ')': s.push([]); break;
                case '(': s.push(MARK); break;
                case 'q': memo[u8()] = last(); break;
                case 'r': memo[u32()] = last(); break;
                case '\x94': memo.push(last()); break;
                case 'h': s.push(memo[u8()]); break;
                case 'j': s.push(memo[u32()]); break;
                case 'X': s.push(str(u32())); break;
                case '\x8c': s.push(str(u8())); break;
                case 'U': s.push(old(u8())); break;
                case 'T': s.push(old(u32())); break;
                case 'C': s.push(raw(u8())); break;
                case 'B': s.push(raw(u32())); break;
                case 'J': p += 4; s.push(BigInt(v.getInt32(p - 4, true))); break;
                case 'K': s.push(BigInt(u8())); break;
                case 'M': s.push(BigInt(u16())); break;
                case '\x8a': s.push(long(u8())); break;
                case 'N': s.push(null); break;
                case '\x85': s.push([s.pop()]); break;
                case '\x86': s.push(s.splice(-2)); break;
                case '\x87': s.push(s.splice(-3)); break;
                case 't': s.push(cut()); break;
                case 'l': s.push(cut()); break;
                case 'a': { const x = s.pop(); last().push(x); break; }
                case 'e': { const x = cut(); for (const y of x) last().push(y); break; }
                case 's': { const [k, x] = s.splice(-2); last().set(k, x); break; }
                case 'u': { const x = cut(); for (let i = 0; i < x.length; i += 2) last().set(x[i], x[i + 1]); break; }
                case 'c': line(); line(); s.push('call'); break;
                // (That's how Python 3 writes bytes for Python 2.)
                case 'R': { const x = s.pop(); s.pop(); s.push(x.length ? Uint8Array.from(String(x[0]), (c) => c.charCodeAt(0)) : new Uint8Array()); break; }
                case '.': return s.pop();
                default: throw new Problem('An archive (.rpa) in this ZIP file has an unknown format.');
            }
        }
    }

    // Reads through a file from the beginning to the end, and hands out the parts
    // that are wanted. `ranges` is sorted: [from, to, what].
    async function pick(readable, ranges, found) {
        const reader = readable.getReader();
        let at = 0, i = 0, open = [];

        while (i < ranges.length || open.length) {
            const { done, value } = await reader.read();
            if (done) break;
            const end = at + value.length;

            while (i < ranges.length && ranges[i][0] < end) open.push({ r: ranges[i++], pieces: [] });
            for (const o of open) {
                const from = Math.max(o.r[0], at), to = Math.min(o.r[1], end);
                if (to > from) o.pieces.push(value.slice(from - at, to - at));
            }
            const ready = open.filter((o) => o.r[1] <= end);
            open = open.filter((o) => o.r[1] > end);
            at = end;
            for (const o of ready) await found(o.r[2], o.pieces);
        }

        await reader.cancel().catch(() => { });
        if (i < ranges.length || open.length) throw new Problem('An archive (.rpa) in this ZIP file is damaged. Please download it again.');
    }

    // The files in an archive: [{ path, size, from, to, start }], in their order.
    async function readRpa(file, x) {
        let head = '';
        await pick(await stream(file, x), [[0, Math.min(60, x.size), 0]], (w, p) => { head = text(new Uint8Array(p.flatMap((q) => [...q]))); });
        const words = head.split('\n')[0].trim().split(/\s+/);
        if (!/^RPA-[23]\.\d/.test(words[0])) throw new Problem('\u201c' + base(x.name) + '\u201d has a format that this player can\'t read.');

        const offset = parseInt(words[1], 16);
        let key = 0n;
        for (const w of words.slice(words[0] === 'RPA-3.2' ? 3 : 2)) if (/^[0-9a-f]+$/i.test(w)) key ^= BigInt('0x' + w);

        const packed = [];
        await pick(await stream(file, x), [[offset, x.size, 0]], (w, p) => { packed.push(...p); });

        const list = [];
        for (const [name, parts] of unpickle(await inflate(new Blob(packed)))) {
            if (parts.length !== 1) continue;
            const [o, n, start] = parts[0];
            const from = Number(BigInt(o) ^ key), size = Number(BigInt(n) ^ key);
            const first = !start || !start.length ? null : typeof start === 'string' ? Uint8Array.from(start, (c) => c.charCodeAt(0)) : start;
            list.push({ path: String(name).replace(/\\/g, '/').replace(/^\/+/, ''), size, from, to: from + size - (first ? first.length : 0), start: first });
        }
        return list.filter((e) => e.size).sort((a, b) => a.from - b.from);
    }

    /***************************************************************************
     * What's stored.
     ***************************************************************************/

    const put = async (cache, where, data) => {
        try { await cache.put(where, new Response(data)); } catch (e) {
            console.error(e);
            throw new Problem('The files couldn\'t be stored. Usually this means that there isn\'t enough free space on this device. Please free some space and try again.');
        }
    };

    async function enoughSpace(size) {
        try { await navigator.storage.persist(); } catch (e) { /* ignore */ }
        try {
            const { quota, usage } = await navigator.storage.estimate();
            if (quota && quota - usage < size * 1.05) throw new Problem('There isn\'t enough free space on this device. This needs about ' + Math.ceil(size / 1e6) + ' MB.');
        } catch (e) { if (e instanceof Problem) throw e; }
    }

    // Many small files in one: their names and sizes, and then all of them.
    function pack(files) {
        const list = [...files];
        const head = new TextEncoder().encode(JSON.stringify(list.map(([p, d]) => [p, d.length])));
        const size = new DataView(new ArrayBuffer(4));
        size.setUint32(0, head.length);
        return new Blob([size.buffer, head, ...list.map((x) => x[1])]);
    }

    function unpackAll(data) {
        const all = new Uint8Array(data);
        const size = new DataView(all.buffer).getUint32(0);
        const files = new Map();
        let at = 4 + size;
        for (const [path, length] of JSON.parse(text(all.subarray(4, at)))) {
            files.set(path, all.slice(at, at + length));
            at += length;
        }
        return files;
    }

    const isPicture = (p) => /\.(png|jpe?g|webp)$/i.test(p);
    const isSound = (p) => /\.(ogg|mp3|wav|opus|flac)$/i.test(p);
    const isVideo = (p) => /\.(webm|mp4|m4v|ogv|mpe?g|avi|mkv)$/i.test(p);
    const isScript = (p) => /\.(rpyc?|rpymc?)$/i.test(p) || /_ren\.py$/i.test(p);

    async function pictureSize(data) {
        const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
        if (v.byteLength > 24 && v.getUint32(0) === 0x89504e47) return [v.getUint32(16), v.getUint32(20)];
        try {
            const b = await createImageBitmap(new Blob([data]));
            const rv = [b.width, b.height];
            b.close();
            return rv;
        } catch (e) { return [1280, 720]; } // Damaged. The game doesn't need the size to be right.
    }

    /***************************************************************************
     * DDLC.
     ***************************************************************************/

    const ddlcFiles = () => fetch(SITE + 'pwa_catalog.json').then((r) => r.json()).then((c) => c.files.filter((f) => f.startsWith('game/')).map((f) => f.slice(5)));

    let knownBase = false;

    async function hasBase() {
        if (!knownBase) {
            try { knownBase = !!await caches.match(PACK) || await moveOldBase(); } catch (e) { return false; }
        }
        return knownBase;
    }

    const basePack = async () => { const hit = await caches.match(PACK); return hit ? unpackAll(await hit.arrayBuffer()) : null; };

    // Up to version 18, the page has downloaded the game by itself. Whoever has all
    // of it on the device doesn't have to choose anything.
    async function moveOldBase() {
        if (!await caches.has(DDLC)) return false;
        const cache = await caches.open(DDLC);
        const old = await cache.match(SITE + 'game-12.zip');
        if (!old) return false;

        const have = new Set((await cache.keys()).map((r) => r.url));
        if (!(await ddlcFiles()).every((f) => have.has(GAME + encode(f)))) return false;

        const zip = await old.blob();
        const files = new Map();
        for (const x of await readZip(zip)) {
            const p = x.name.replace(/^game\//, '');
            if (p === x.name || /^(web_mobile|gui\/mobile\/|python-packages\/|renpyweb_remote_files|script_version|firstrun)/.test(p)) continue;
            files.set(p, await unpack(zip, x));
        }
        files.set('_ready', new TextEncoder().encode('12')); // The scripts are translated already.
        await put(cache, PACK, pack(files));
        await cache.delete(SITE + 'game-12.zip');
        return true;
    }

    // Is all of DDLC in this ZIP file? Returns its archives.
    function findDDLC(entries) {
        for (const x of entries) {
            if (base(x.name) !== 'images.rpa') continue;
            const dir = x.name.slice(0, -'images.rpa'.length);
            const all = ['images', 'audio', 'fonts', 'scripts'].map((n) => entries.find((y) => y.name === dir + n + '.rpa'));
            if (all.every(Boolean)) return { dir, all };
        }
        return null;
    }

    // The archives of the version from ddlc.moe (1.1.1).
    const ORIGINAL = { 'audio.rpa': 65683283, 'fonts.rpa': 1831581, 'images.rpa': 137750644, 'scripts.rpa': 2708885 };

    async function addDDLC(file, progress, entries) {
        const found = findDDLC(entries);
        if (!found) throw new Problem('This isn\'t the ZIP file of DDLC. Please use the one for Windows or Mac from teamsalvato.itch.io/ddlc (not DDLC Plus).');

        const wanted = new Set(await ddlcFiles());
        const lists = [];
        for (const x of found.all) lists.push([x, await readRpa(file, x)]);

        const inside = new Set(lists.flatMap(([, l]) => l.map((e) => e.path)));
        const missing = [...wanted].filter((f) => !inside.has(f));
        if (missing.length) throw new Problem('This is a changed or a different version of DDLC (' + missing.length + ' files are missing). Please use the one from teamsalvato.itch.io/ddlc (not DDLC Plus).');

        const total = lists.reduce((a, [, l]) => a + l.reduce((b, e) => b + e.size, 0), 0);
        await enoughSpace(total);

        const cache = await caches.open(DDLC);
        const files = new Map();
        let done = 0;

        for (const [x, list] of lists) {
            await pick(await stream(file, x), list.map((e) => [e.from, e.to, e]), async (e, pieces) => {
                const data = e.start ? [e.start, ...pieces] : pieces;
                if (wanted.has(e.path)) await put(cache, GAME + encode(e.path), new Blob(data));
                else files.set(e.path, new Uint8Array(await new Blob(data).arrayBuffer()));
                done += e.size;
                progress('Saving DDLC on this device\u2026 ' + Math.floor(100 * done / total) + '%');
            });
        }

        // The last step: now it's complete.
        await put(cache, PACK, pack(files));
        await cache.delete(SITE + 'game-12.zip');
        knownBase = true;
    }

    /***************************************************************************
     * What this player doesn't play: mods with sexual scenes. The characters are
     * students at a high school.
     ***************************************************************************/

    // How sexual scenes are recognised. No single word is enough, wherever it is:
    // changing clothes, a joke, or a talk about a serious topic is fine. It has to
    // come together in one place: the act itself, and undressing or touching.
    const SCENES = {
        act: /\b(?:orgasm\w*|ma(?:ke|king|de) love|had sex|having sex|have sex with|(?:lost|lose|take) (?:my|our|her) virginity|condoms?|blow ?jobs?|(?:both|completely|fully) naked|naked bod(?:y|ies))\b/gi,
        touch: /\b(?:between her legs|her (?:bare|naked) (?:breasts?|chest|body)|nipples?|under(?:neath)? (?:her|my) (?:\w+ )?(?:bra|panties|underwear)|(?:in|down)(?:to|side)? (?:her|my) (?:pants|panties|underwear)|underneath (?:her|my) pants)\b/gi,
        undress: /\b(?:unbutton|unhook|unclasp|unzip|slid|slip|pull|tak|took|remov)\w* (?:off )?(?:of )?(?:her|my) (?:own )?(?:\w+ )?(?:bra|panties|underwear|shorts|skirt|shirt|pants|clothes|blouse|boxers)\b/gi,
    };
    const NEAR = 250; // Require signals to occur in the same short passage to reduce unrelated matches.

    // Some mods say it themselves.
    const SAYS_SO = /\b(?:contains?|includes?|features?) (?:(?!no\b|not\b|without\b)[\w-]+,? ){0,5}(?:sexual(?:ly explicit)? (?:content|scenes?)|sex scenes?|nsfw (?:content|scenes?))\b/i;

    // Undressing somebody else, or down to the underwear. This isn't changing
    // clothes, so a few of these are enough wherever they are.
    const INTIMATE = /\b(?:(?:unbutton|unhook|unclasp|unzip)\w* (?:off )?her|(?:slid|slip|pull|tak|took|remov)\w* (?:off )?(?:her|my) (?:own )?(?:\w+ )?(?:bra|panties|underwear|boxers))\b/gi;

    // Counts screening signals per script without exposing matched dialogue.
    function screeningStats(scripts) {
        const count = (t, pattern) => (t.match(new RegExp(pattern.source, pattern.flags)) || []).length;
        const all = scripts.map(([path, t]) => ({
            file: base(path),
            act: count(t, SCENES.act),
            touch: count(t, SCENES.touch),
            // These are detector-internal clothing/action matches, not proof of
            // sexual content. Keep them out of user-facing diagnostic totals.
            undress: count(t, SCENES.undress),
            intimate: count(t, INTIMATE),
        }));
        return {
            scripts: scripts.length,
            act: all.reduce((n, x) => n + x.act, 0),
            touch: all.reduce((n, x) => n + x.touch, 0),
            // Only report the two contextual evidence categories. Clothing
            // vocabulary is too ambiguous to present as a content classification.
            byScript: all.filter(x => x.act || x.touch)
              .map(({file, act, touch}) => ({file, act, touch}))
              .sort((a, b) => (b.act * 3 + b.touch * 2) - (a.act * 3 + a.touch * 2))
              .slice(0, 8),
        };
    }

    // Returns why it can't be played, or null.
    function tooSexual(scripts) {
        for (const [path, t] of scripts) {
            if (/(^|\/)(options|splash|screens|script)\.rpyc?$/.test(path) && SAYS_SO.test(t)) return 'the mod says so itself, in ' + base(path);

            const hits = [];
            for (const kind in SCENES) for (const m of t.matchAll(SCENES[kind])) hits.push([m.index, kind, m[0].toLowerCase()]);
            // Intimate-apparel references are supporting evidence, but an
            // undressing match must not be counted a second time as touching.
            // Otherwise one phrase can satisfy two independent signal categories.
            const undressRanges = [...t.matchAll(SCENES.undress)]
                .map(m => [m.index, m.index + m[0].length]);
            for (const m of t.matchAll(INTIMATE)) {
                const end = m.index + m[0].length;
                const duplicatesUndress = undressRanges.some(([start, stop]) => m.index < stop && end > start);
                if (!duplicatesUndress) hits.push([m.index, 'touch', m[0].toLowerCase()]);
            }
            hits.sort((a, b) => a[0] - b[0]);

            for (let i = 0; i < hits.length; i++) {
                const words = { act: new Set(), touch: new Set(), undress: new Set() };
                for (let k = i; k < hits.length && hits[k][0] - hits[i][0] < NEAR; k++) words[hits[k][1]].add(hits[k][2]);
                const act = words.act.size, touch = words.touch.size, undress = words.undress.size;
                // A scene needs an act signal plus both a touch signal and a separate undressing signal. This avoids blocking scripts merely because several explicit terms appear in unrelated dialogue.
                if (act >= 1 && touch >= 1 && undress >= 1 && act * 2 + touch * 2 + undress >= 4) return 'scene rule in ' + base(path) + ' (act=' + act + ', touch=' + touch + ', undress=' + undress + ')';
            }
        }
        return null;
    }

    // The text in a script. Those that have been translated by Ren'Py are packed.
    async function scriptText(data) {
        if (text(data.subarray(0, 10)) !== 'RENPY RPC2') {
            if (data[0] === 0x78) { try { return text(await inflate(data)); } catch (e) { /* It's plain text. */ } }
            return text(data);
        }
        const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
        for (let p = 10; p + 12 <= data.length; p += 12) {
            const slot = v.getUint32(p, true), from = v.getUint32(p + 4, true), n = v.getUint32(p + 8, true);
            if (!slot) break;
            if (slot === 1) { try { return text(await inflate(data.subarray(from, from + n))); } catch (e) { return ''; } }
        }
        return '';
    }

    /***************************************************************************
     * Mods.
     ***************************************************************************/

    // Finds the game folder of the mod. In some ZIP files it's called "game", in
    // others, its files are at the top or in a folder with the name of the mod.
    function findGame(entries) {
        const score = new Map();
        const add = (dir, n) => score.set(dir, (score.get(dir) || 0) + n);
        for (const x of entries) {
            if (/(^|\/)(__MACOSX|renpy|lib|update)\//.test(x.name)) continue;
            const cut = x.name.lastIndexOf('/') + 1;
            const dir = x.name.slice(0, cut), n = x.name.slice(cut);
            if (/\.rpa$/i.test(n)) add(dir, 6);
            else if (/^(script|options|screens|splash|definitions|gui)\.rpyc?$/i.test(n)) add(dir, 5);
            else if (/\.rpyc?$/i.test(n)) add(dir, 1);
            const m = /^(.*?)(mod_assets|gui|images|python-packages)\//.exec(x.name);
            if (m) add(m[1], 0.01);
        }
        let best = null;
        for (const [dir, n] of score) if (n >= 1 && (best === null || n + (/(^|\/)game\/$/.test(dir) ? 3 : 0) > best[1])) best = [dir, n + (/(^|\/)game\/$/.test(dir) ? 3 : 0)];
        if (!best) return null;
        // Some mods have most of their scripts in a folder inside the game folder.
        for (const dir of [...score.keys()].sort((a, b) => a.length - b.length)) if (best[0].startsWith(dir) && score.get(dir) >= 5) return dir;
        return best[0];
    }

    // The name and the logo, as far as they can be found.
    const tidy = (s) => s.replace(/\\(.)/g, '$1').replace(/\{[^}]*\}|\[[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();

    function findName(scripts, file) {
        for (const [path, t] of scripts) {
            if (!/(^|\/)options\.rpyc?$/.test(path)) continue;
            const plain = /config\.(?:name|window_title)\s*=\s*_?\(?\s*u?(["'])(.+?)\1/.exec(t);
            if (plain && tidy(plain[2])) return tidy(plain[2]);
            // In a translated script, it's the first text.
            for (const m of t.matchAll(/_?\(?(["'])([^"'\n\x00-\x1f]{3,60})\1\)?/g)) if (/[A-Za-z]{3}/.test(m[2]) && !/[/\\=]|\.\w{2,4}$/.test(m[2])) return tidy(m[2]);
        }
        return tidy(file.name.replace(/\.zip$/i, '').replace(/[_-]+/g, ' ').replace(/\s*\(\d+\)$/, '').replace(/\bv?\d+(\.\d+)+\b/g, '')) || 'Mod';
    }

    function logoScore(path, scripts) {
        if (!/\.(png|jpe?g|webp)$/i.test(path)) return 0;
        const n = path.toLowerCase();
        let s = /(^|\/)[^/]*logo[^/]*$/.test(n) ? 10 : /window_icon|(^|\/)icon[^/]*$/.test(n) ? 4 : 0;
        if (!s) return 0;
        if (/team|salvato|splash|credit|glitch|discord|reddit|twitter|kofi|renpy|\bbg\b/.test(n)) s -= 7;
        if (n.startsWith('mod_assets/')) s += 3;
        if (scripts.some(([, t]) => new RegExp('menu_logo[\\s\\S]{0,400}' + path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(t))) s += 8;
        return s;
    }

    async function icon(data) {
        const size = 288;
        const b = await createImageBitmap(new Blob([data]));
        const c = document.createElement('canvas');
        c.width = c.height = size;
        const z = Math.min(size / b.width, size / b.height);
        const g = c.getContext('2d');
        g.imageSmoothingQuality = 'high';
        g.drawImage(b, (size - b.width * z) / 2, (size - b.height * z) / 2, b.width * z, b.height * z);
        b.close();
        return new Promise((resolve) => c.toBlob(resolve, 'image/png'));
    }

    // (The first mod that could be added had its own page. It stays where it is.)
    const placeOf = (id) => (id === 'fallenangel' ? SITE + 'fallenangel/mod/' : MODS + id + '/');
    const filesOf = (id) => (id === 'fallenangel' ? 'fallenangel-files' : 'mod-' + id + '-files');
    const savesOf = (id) => '/home/web_user/' + (id === 'fallenangel' ? id : 'mod-' + id);

    async function addMod(file, progress, entries) {

        const root = findGame(entries);
        if (root === null) throw new Problem('No mod was found in this file. Please choose the ZIP file of a DDLC mod for PC.');

        // Some come with all of DDLC.
        const full = findDDLC(entries);
        const isOriginal = (x) => ORIGINAL[base(x.name)] === x.size;
        if (full && full.all.every(isOriginal) && !await hasBase()) {
            try { await addDDLC(file, progress, entries); } catch (e) { console.warn('base', e); }
        }

        const SKIP = /^(cache|saves|old-game)\/|(^|\/)(\.|__MACOSX\/|thumbs\.db|desktop\.ini)|(^|\/)script_version\.|\.(rpyb|bak|psd|exe|bat|sh|dll|so|py[co]|save|log|md|pdf)$/i;
        const found = new Map(); // path -> where it is

        const archives = entries.filter((x) => x.name.startsWith(root) && !x.name.slice(root.length).includes('/') && /\.rpa$/i.test(x.name)).sort((a, b) => (a.name < b.name ? -1 : 1));
        const ownScripts = [];

        // DDLC's own files are here already.
        const pack0 = await basePack() || new Map();
        const known = new Set(await ddlcFiles());

        for (const x of archives) {
            for (const e of await readRpa(file, x)) if (!SKIP.test(e.path)) found.set(e.path, { path: e.path, size: e.size, rpa: x, e });
        }
        for (const x of entries) {
            const path = x.name.slice(root.length);
            if (x.name.startsWith(root) && !/\.rpa$/i.test(path) && !SKIP.test(path)) found.set(path, { path, size: x.size, x });
        }
        // The folder next to the game folder.
        if (/(^|\/)game\/$/.test(root)) {
            const up = root.slice(0, -5) + 'characters/';
            for (const x of entries) if (x.name.startsWith(up) && !SKIP.test(x.name)) found.set('../characters/' + base(x.name), { path: '../characters/' + base(x.name), size: x.size, x });
        }

        const sameArchive = new Set(pack0.size ? archives.filter(isOriginal) : []);

        // ---- The scripts come first: is it a mod that can be played here? ----

        const scripts = [...found.values()].filter((f) => isScript(f.path));
        const data = new Map();
        await readAll(file, scripts, (f, d) => { data.set(f.path, d); });
        const texts = [];
        const textsToCheck = [];
        const baseCache = await caches.open(DDLC);
        for (const [p, d] of data) {
            // Of a script and its translation, one is enough.
            if (/c$/.test(p) && data.has(p.slice(0, -1))) { data.delete(p); found.delete(p); continue; }
            const script = await scriptText(d);
            texts.push([p, script]);

            // A bundled mod can include untouched DDLC scripts. Compare actual file
            // contents with the installed game, rather than relying on archive sizes.
            const original = await baseCache.match(GAME + encode(p));
            const bytes = original ? new Uint8Array(await original.arrayBuffer()) : pack0.get(p);
            const unchanged = !!bytes && bytes.length === d.length && bytes.every((value, i) => value === d[i]);
            if (!unchanged) textsToCheck.push([p, script]);
        }
        if (!texts.length) throw new Problem('There are no scripts in this ZIP file. Please choose the ZIP file of a DDLC mod for PC.');

        const name = findName(texts, file);
        const why = tooSexual(textsToCheck);
        if (why) {
            const stats = screeningStats(textsToCheck);
            const files = stats.byScript.length
                ? stats.byScript.map((x, i) => (i + 1) + ') ' + x.file + ' (act ' + x.act + ', touch ' + x.touch + ')').join('; ')
                : 'none';
            const details = '\n\nSCREENING DIAGNOSTICS: ' + stats.scripts + ' scripts checked; ' +
                stats.act + ' act matches; ' + stats.touch + ' touch matches. ' +
                'FILES WITH MATCHES: ' + files + '.';
            throw new Problem('This mod can\'t be played here, because it contains sexual scenes (' + why + '). The characters are high school students, so this player doesn\'t support that. ' + details + ' Is this a mistake? Write to @mrsunshine_original on TikTok.');
        }

        // ---- Then everything else ----

        const files = [];
        for (const f of found.values()) {
            if (isScript(f.path)) { if (data.has(f.path)) files.push(f); continue; }
            if (f.rpa && sameArchive.has(f.rpa) && (known.has(f.path) || pack0.has(f.path))) continue;
            if (/\.py$/i.test(f.path) ? /^python-packages\//.test(f.path) && base(f.path) !== 'singleton.py' : isPicture(f.path) || isSound(f.path) || isVideo(f.path) || f.size < 8e6) files.push(f);
        }

        const total = files.reduce((a, f) => a + f.size, 0);
        await enoughSpace(total);

        const id = Date.now().toString(36);
        const cache = await caches.open(filesOf(id));
        const index = { id, core: {}, remote: {}, lines: [], python3: entries.some((x) => /(^|\/)lib\/py3-|bytecode-3\d*\.rpyb$/.test(x.name)) };
        const mod = placeOf(id);
        const where = (p) => mod + encode(p.replace(/^\.\.\//, '__up/'));

        const best = files.map((f) => [logoScore(f.path, texts), f]).filter((x) => x[0] > 0).sort((a, b) => b[0] - a[0])[0];
        let logo = null;
        let done = 0;

        try {
            const keep = async (f, d) => {
                done += f.size;
                progress('Saving the mod on this device\u2026 ' + Math.floor(100 * done / total) + '%');
                if (d === null) { index.remote[f.path] = [f.size, 0]; return; } // A video, it's there already.
                if (best && best[1] === f) { try { logo = await icon(d); } catch (e) { /* Not a picture. */ } }

                // The pictures of the menus are there from the start.
                if (isPicture(f.path) && !f.path.startsWith('gui/')) {
                    index.lines.push([f.path, 'image ' + (await pictureSize(d)).join(',')]);
                    index.remote[f.path] = [f.size, 0];
                } else if (isSound(f.path) && f.size > 300000) {
                    index.lines.push([f.path, 'music ' + f.size]);
                    index.remote[f.path] = [f.size, 0];
                } else index.core[f.path] = f.size;
                await put(cache, where(f.path), d);
            };

            for (const f of files.filter((f) => isScript(f.path))) await keep(f, data.get(f.path));
            await readAll(file, files.filter((f) => !isScript(f.path)), keep, async (f, s) => { await put(cache, where(f.path), s); await keep(f, null); });

            // Mods of the old kind are put into the folder of DDLC, and use some of
            // its scripts.
            index.complete = archives.some((x) => !sameArchive.has(x) && /script/i.test(x.name));
            await put(cache, mod + '_index.json', JSON.stringify(index));
        } catch (e) {
            await caches.delete(filesOf(id));
            throw e;
        }

        await change(id, { id, name: name.slice(0, 60), size: total, added: Date.now() }, logo);
        return id;
    }

    // Finds out what's in a file. Returns { ddlc: true } or { id }.
    async function add(file, progress, depth) {
        progress('Reading the file\u2026');
        const entries = await readZip(file);

        // Some ZIP files only have another one inside.
        const root = findGame(entries);
        if (root === null) {
            const inner = entries.filter((x) => /\.(zip|apk)$/i.test(x.name)).sort((a, b) => b.size - a.size)[0];
            if (!inner || depth > 2) {
                const other = entries.some((x) => /\.(rar|7z)$/i.test(x.name));
                throw new Problem(other ? 'There\'s a RAR or 7z file inside of this ZIP file. Please unpack it, and pack the folder as a ZIP file.'
                    : 'No game was found in this file. Please choose the ZIP file of DDLC, or of a DDLC mod.');
            }
            progress('Unpacking\u2026');
            const blob = await new Response(await stream(file, inner)).blob();
            return add(new File([blob], base(inner.name)), progress, (depth || 0) + 1);
        }

        // DDLC itself: nothing but its own archives.
        const full = findDDLC(entries);
        if (full && full.dir === root) {
            const more = entries.some((x) => x.name.startsWith(root) && /\.(rpa|rpyc?)$/i.test(x.name) && !full.all.includes(x));
            const scripts = full.all[3];
            let ddlc = !more && scripts.size === ORIGINAL['scripts.rpa'];
            if (!more && !ddlc) {
                // Another version of DDLC, or a mod with the same names?
                const list = (await readRpa(file, scripts)).filter((e) => /(^|\/)options\.rpyc?$/.test(e.path)).map((e) => ({ path: e.path, size: e.size, rpa: scripts, e }));
                const texts = [];
                await readAll(file, list, async (f, d) => { texts.push([f.path, await scriptText(d)]); });
                ddlc = texts.length > 0 && findName(texts, file) === 'Doki Doki Literature Club!';
            }
            if (ddlc) { await addDDLC(file, progress, entries); return { ddlc: true }; }
        }

        return { id: await addMod(file, progress, entries) };
    }

    // Reads files from the ZIP file, each archive only once.
    async function readAll(file, files, found, video) {
        const archives = new Map();
        for (const f of files) {
            if (f.rpa) {
                if (!archives.has(f.rpa)) archives.set(f.rpa, []);
                archives.get(f.rpa).push(f);
            } else if (video && isVideo(f.path)) await video(f, await stream(file, f.x));
            else await found(f, await unpack(file, f.x));
        }
        for (const [x, list] of archives) {
            list.sort((a, b) => a.e.from - b.e.from);
            await pick(await stream(file, x), list.map((f) => [f.e.from, f.e.to, f]), async (f, pieces) => {
                const blob = new Blob(f.e.start ? [f.e.start, ...pieces] : pieces);
                if (video && isVideo(f.path)) await video(f, blob);
                else await found(f, new Uint8Array(await blob.arrayBuffer()));
            });
        }
    }

    // ---- The list of the mods on this device ----

    async function mods() {
        try {
            const cache = await caches.open(LIST);
            const list = [];
            for (const r of await cache.keys()) if (r.url.endsWith('/_mod.json')) list.push(await (await cache.match(r)).json());
            if (await caches.has('fallenangel-files') && !list.some((m) => m.id === 'fallenangel') && await caches.match(placeOf('fallenangel') + '_index.json')) {
                list.push({ id: 'fallenangel', name: 'Doki Doki Fallen Angel', added: 0 });
            }
            return list.sort((a, b) => a.added - b.added);
        } catch (e) { return []; }
    }

    async function change(id, info, picture) {
        const cache = await caches.open(LIST);
        if (info) await put(cache, MODS + id + '/_mod.json', JSON.stringify(info));
        if (picture) await put(cache, MODS + id + '/_icon.png', picture);
    }

    async function iconOf(id) {
        try {
            const hit = await caches.match(MODS + id + '/_icon.png') || (id === 'fallenangel' && await caches.match(placeOf(id) + 'mod_assets/Logo.png'));
            return hit ? URL.createObjectURL(await hit.blob()) : '';
        } catch (e) { return ''; }
    }

    async function remove(id) {
        await caches.delete(filesOf(id));
        const cache = await caches.open(LIST);
        for (const f of ['_mod.json', '_icon.png']) await cache.delete(MODS + id + '/' + f);
    }

    async function removeBase() {
        const cache = await caches.open(DDLC);
        for (const r of await cache.keys()) if (r.url.startsWith(GAME) || r.url.endsWith('/game-12.zip')) await cache.delete(r);
        knownBase = false;
    }

    window.ddlcImport = {
        removeBase,
        base: hasBase, basePack, add, mods, change, iconOf, icon, remove, filesOf, savesOf, placeOf, pack, unpackAll,
        MODS, PACK, DDLC,
        saveBase: async (files) => put(await caches.open(DDLC), PACK, pack(files)),
        why: (e) => (e instanceof Problem ? e.message : e && e.name === 'QuotaExceededError' ? 'There isn\'t enough free space on this device.' : 'Something went wrong: ' + ((e && e.message) || e)),
        _test: { tooSexual, screeningStats, readZip, readRpa, readAll, scriptText, findName, findGame, unpack },
    };
})();
