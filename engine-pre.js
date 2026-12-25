/*

Copyright 2019-2021 Sylvain Beucler
Copyright 2022 Teyut <teyut@free.fr>
Copyright 2019-2022 Tom Rothamel <pytom@bishoujo.us>

Permission is hereby granted, free of charge, to any person
obtaining a copy of this software and associated documentation files
(the "Software"), to deal in the Software without restriction,
including without limitation the rights to use, copy, modify, merge,
publish, distribute, sublicense, and/or sell copies of the Software,
and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

This is Ren'Py's renpy-pre.js, shortened and changed for this web player:
messages and progress are shown by player.js, and the menu and the file browser
are gone. It's loaded after player.js, and before the engine.
*/

Module = window.Module || {};
Module.preRun = Module.preRun || [];

(function () {

    /***************************************************************************
     * Messages, errors, and progress.
     **************************************************************************/

    let errorReported = false;

    function printMessage(s) {
        for (let i of String(s).split("\n")) {
            if (i.length > 0) {
                console.log(i);
                (window.ddlcLog = window.ddlcLog || []).push(i);
                if (window.ddlcLog.length > 400) window.ddlcLog.splice(0, 200);
            }
        }
    }

    function reportError(s, e) {
        if (e) {
            console.error(e, e.stack);
            s += "\n\n" + (e.message || e);
        }

        if (errorReported) {
            return;
        }

        errorReported = true;
        window.ddlcError(s);

        try {
            Module.addRunDependency("error");
        } catch (e) {
            window.stop();
        }
    }

    // Called while the archive is unpacked (many files), and then while the
    // script is loading.
    window.progress = (done, total) => window.ddlcProgress(total > 300 ? "unpack" : "script", done, total);

    // Called by Ren'Py when the game is about to be shown.
    window.presplashEnd = () => window.ddlcLoaded();

    Module.print = printMessage;
    Module.printErr = printMessage;

    Module.onAbort = (what) => {
        reportError("The game has crashed. It works again after loading the page once more.", what && new Error(what));
    };

    /***************************************************************************
     * Browser capability checks.
     **************************************************************************/

    if (typeof WebAssembly !== 'object' || typeof fetch !== 'function') {
        reportError("This browser is too old for the game. Please update it, or use a current version of Chrome, Edge, Firefox or Safari.");
    }

    if (location.href.startsWith('file://')) {
        reportError("The game has to be opened from a web server. Opening index.html as a file doesn't work.");
    }

    /***************************************************************************
     * Emscripten initialization.
     **************************************************************************/

    let canvas = document.getElementById('canvas');

    if (!canvas.getContext('webgl2')) {
        reportError("This browser can't show the game, because WebGL 2 is missing or switched off.");
    }

    /** Set when the webGlContext is lost. */
    window.webglContextLost = false;

    /** Set when the webGlContext is restored. Cleared by Ren'Py in core.py. */
    window.webglContextRestored = false;

    canvas.addEventListener("webglcontextlost", (e) => {
        window.webglContextRestored = false;
        window.webglContextLost = true;
        e.preventDefault();
    }, false);

    canvas.addEventListener("webglcontextrestored", (e) => {
        window.webglContextLost = false;
        window.webglContextRestored = true;
    }, false);

    canvas.addEventListener('mouseenter', () => window.focus());
    canvas.addEventListener('click', () => window.focus());

    Module.canvas = canvas;

    /**
     * Create the save directory, and connect it to the storage of the browser.
     */
    function initFs() {
        try {
            Module.addRunDependency('initFs');
            // Its own place, so that the games on this site can't delete each
            // other's save files.
            FS.mkdir(window.ddlcSaves);
            FS.mount(IDBFS, {}, window.ddlcSaves);
            FS.syncfs(true, (err) => {
                if (err) {
                    console.error("The saves could not be loaded:", err);
                }

                for (let [folder, place] of [['renpy', '/home/web_user/.renpy'], ['characters', '/characters']]) {
                    let real = window.ddlcSaves + '/' + folder;
                    FS.mkdirTree(real);
                    FS.symlink(real, place);
                }

                Module.removeRunDependency('initFs');
            });
        } catch (e) {
            reportError("The folder for the saves could not be created.", e);
        }
    }

    Module.preRun.push(initFs);

    /** The size and progress of renpy.data are only reported as text. */
    Module.setStatus = function (s) {
        let m = s.match(/([^(]+)\((\d+(\.\d+)?)\/(\d+)\)/);

        if (m) {
            window.ddlcProgress("engine", parseInt(m[2]), parseInt(m[4]));
        } else if (s) {
            console.log(s);
        }
    };

    /**
     * Download the game archive. This starts right away, while the engine is
     * still loading.
     */
    async function downloadGame() {
        let response = await fetch(window.ddlcGameZip);

        if (!response.ok) {
            throw new Error("Status " + response.status + " " + response.statusText);
        }

        let size = parseInt(response.headers.get('Content-Length'), 10) || 0;
        let data = new Uint8Array(size || 16 * 1024 * 1024);
        let done = 0;
        let reader = response.body.getReader();

        while (true) {
            let part = await reader.read();

            if (part.done) {
                break;
            }

            if (done + part.value.length > data.length) {
                let bigger = new Uint8Array(2 * data.length + part.value.length);
                bigger.set(data.subarray(0, done));
                data = bigger;
            }

            data.set(part.value, done);
            done += part.value.length;
            window.ddlcProgress("game", done, size || 14e6);
        }

        window.ddlcProgress("game", done, done);
        return data.subarray(0, done);
    }

    let game = downloadGame();
    game.catch(() => { });

    Module.preRun.push(() => {
        Module.addRunDependency('loadGameZip');

        game.then((data) => {
            FS.writeFile('/game.zip', data, { canOwn: true });
            game = null;
            Module.removeRunDependency('loadGameZip');
        }).catch((e) => reportError("The game could not be downloaded. Please check your internet connection.", e));
    });

    /***************************************************************************
     * Running Python code in the game.
     **************************************************************************/

    let cmd_queue = [];
    let cur_cmd = undefined;

    /** This functions is called by the wrapper script at the end of script execution. */
    window._renpy_cmd_callback = function (result) {
        if (cur_cmd === undefined) {
            console.error('Unexpected command result', result);
            return;
        }

        try {
            if (result.error !== undefined) {
                const e = new Error(result.error);
                e.name = result.name;
                e.traceback = result.traceback;
                cur_cmd.reject(e);
            } else {
                cur_cmd.resolve(result.data);
            }
        } finally {
            cur_cmd = undefined;
            send_next_cmd();
        }
    };

    /** Prepare and send the next command to be executed if any. */
    function send_next_cmd() {
        if (cmd_queue.length == 0) return;

        cur_cmd = cmd_queue.shift();

        // Convert script to base64 to prevent having to escape
        // the script content as a Python string
        const script_b64 = btoa(cur_cmd.py_script);
        const wrapper = 'import base64, emscripten, json, traceback;\n' +
            'try:' +
            "result = None;" +
            "exec(base64.b64decode('" + script_b64 + "').decode('utf-8'));" +
            "result = json.dumps(dict(data=result));" +
            "\n" +
            "except Exception as e:" +
            "result = json.dumps(dict(error=str(e), name=e.__class__.__name__, traceback=traceback.format_exc()));" +
            "\n" +
            "emscripten.run_script('_renpy_cmd_callback(%s)' % (result,));";

        // Write script to the global variable Ren'Py is monitoring
        window._renpy_cmd = wrapper;
    }

    /** Execute Python statements in Ren'Py Python's thread. The statements are executed
     * using the renpy.python.py_exec() function, and the value of the "result" variable
     * is passed to the resolve callback. In case of error, an Error instance is passed
     * to the reject callback, with an extra "traceback" property.
     * @param py_script The Python script to execute.
     * @return A promise which resolves with the statements result.
     */
    window.renpy_exec = function (py_script) {
        return new Promise((resolve, reject) => {
            cmd_queue.push({ py_script: py_script, resolve: resolve, reject: reject });
            if (cur_cmd === undefined) send_next_cmd();
        });
    };

    /***************************************************************************
     * Files.
     **************************************************************************/

    window.FSDownload = function (filename, mimetype) {
        let a = document.createElement('a');
        a.download = filename.replace(/.*\//, '');

        try {
            a.href = window.URL.createObjectURL(new Blob([FS.readFile(filename)], {
                type: mimetype || ''
            }));
        } catch (e) {
            console.error("Error opening " + filename, e);
            return;
        }

        document.body.appendChild(a);
        a.click();

        // delay clean-up to avoid iOS issue:
        // The operation couldn’t be completed. (WebKitBlobResource error 1.)
        setTimeout(function () {
            window.URL.revokeObjectURL(a.href);
            document.body.removeChild(a);
        }, 1000);
    };

    // DDLC uses neither of these.
    window.loadCache = () => { };
    window.inputResult = null;
    window.startInput = () => { };
    window.endInput = () => { };

})();
