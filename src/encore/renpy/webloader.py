# Copyright 2004-2023 Tom Rothamel <pytom@bishoujo.us>
#
# Permission is hereby granted, free of charge, to any person
# obtaining a copy of this software and associated documentation files
# (the "Software"), to deal in the Software without restriction,
# including without limitation the rights to use, copy, modify, merge,
# publish, distribute, sublicense, and/or sell copies of the Software,
# and to permit persons to whom the Software is furnished to do so,
# subject to the following conditions:
#
# The above copyright notice and this permission notice shall be
# included in all copies or substantial portions of the Software.
#
# THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
# EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
# MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
# NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
# LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
# OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
# WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

# Trigger remote resource download, following a DownloadNeeded
# exception, and place it in the game/ in-memory filesystem when done.
# For sounds, short silence is used by the engine meanwhile, and is replaced
# on completion. The DDLC web port has its own way to handle images, see
# "Pictures" below.

from __future__ import print_function
import renpy
import json
import os
import re
import renpy.display
import threading
import time
import unicodedata

# A list of downloads, in-progress or waiting to be processed.
queue = [ ]

# A list of downloaded files to free later
to_unlink = { }

# A lock that must be held when updating the queue.
queue_lock = threading.RLock()

if renpy.emscripten:
    import emscripten # type: ignore

    # Space-efficient, copy-less download share
    # Note: could be reimplement with pyodide's jsproxy, but let's keep things small
    emscripten.run_script(r"""RenPyWeb = {
    xhr_id: 0,
    xhrs: {},

    dl_new: function(path) {
        // The player knows where the files are, and keeps them.
        if (window.ddlcFile) {
            var job = { readyState: 1, status: 0, statusText: "" };
            window.ddlcFile(path).then(function (data) {
                FS.mkdirTree(path.slice(0, path.lastIndexOf('/')));
                try { FS.unlink(path); } catch(error) {}
                FS.writeFile(path, data, {canOwn:true});
                job.status = 200;
            }).catch(function (e) {
                console.log("Download error", path, e);
                job.statusText = String(e);
            }).then(function () { job.readyState = 4; });
            RenPyWeb.xhrs[RenPyWeb.xhr_id] = job;
            return RenPyWeb.xhr_id++;
        }

        var xhr = new XMLHttpRequest();
        xhr.responseType = 'arraybuffer';
        xhr.onerror = function() {
            console.log("Network error", xhr);
        };
        xhr.onload = function() {
            if (xhr.status == 200 || xhr.status == 304 || xhr.status == 206 || (xhr.status == 0 && xhr.response)) {
                // Create file reusing XHR's buffer (no-copy)
                try { FS.unlink(path); } catch(error) {}
                FS.writeFile(path, new Uint8Array(xhr.response), {canOwn:true});
            } else {
                console.log("Download error", xhr);
            }
        };
        xhr.open('GET', path);
        xhr.send();
        RenPyWeb.xhrs[RenPyWeb.xhr_id] = xhr;
        var ret = RenPyWeb.xhr_id;
        RenPyWeb.xhr_id++;
        return ret;
    },

    dl_get: function(xhr_id) {
        return RenPyWeb.xhrs[xhr_id];
    },

    dl_free: function(xhr_id) {
        delete RenPyWeb.xhrs[xhr_id];
        // Note: xhr.response kept alive until file is unlinked
    },
};
""")

    class XMLHttpRequest(object): # type: ignore
        def __init__(self, filename):
            url = 'game/' + filename
            self.id = emscripten.run_script_int(
                r'''RenPyWeb.dl_new({})'''.format(json.dumps(url)))

        def __del__(self):
            emscripten.run_script(r'''RenPyWeb.dl_free({});'''.format(self.id))

        @property
        def readyState(self):
            return emscripten.run_script_int(r'''RenPyWeb.dl_get({}).readyState'''.format(self.id))

        @property
        def status(self):
            return emscripten.run_script_int(r'''RenPyWeb.dl_get({}).status'''.format(self.id))

        @property
        def statusText(self):
            return emscripten.run_script_string(r'''RenPyWeb.dl_get({}).statusText'''.format(self.id))

elif os.environ.get('RENPY_SIMULATE_DOWNLOAD', False):
    # simulate
    # Ex: rm -rf odrdtest-simu && unzip -d odrdtest-simu/ odrdtest-1.0-dists/odrdtest-1.0-web/game.zip && RENPY_SIMULATE_DOWNLOAD=1 ./renpy.sh odrdtest-simu

    import urllib, urllib.parse, random, requests
    class XMLHttpRequest(object):
        def __init__(self, filename):
            self.done = False
            self.error = None
            url = 'http://127.0.0.1:8042/game/' + urllib.parse.quote(filename)
            def thread_main():
                try:
                    time.sleep(random.random() * 0.5)
                    r = requests.get(url)
                    fullpath = os.path.join(renpy.config.gamedir, filename)
                    with queue_lock:
                        with open(fullpath, 'wb') as f:
                            f.write(r.content)
                except requests.RequestException as e:
                    self.error = repr(e)
                except Exception as e:
                    self.error = 'Error: ' + str(e)
                self.done = True
            threading.Thread(target=thread_main, name="XMLHttpRequest").start()

        @property
        def readyState(self):
            if self.done:
                return 4
            else:
                return 0

        @property
        def status(self):
            if self.error:
                return 0
            return 200

        @property
        def statusText(self):
            return self.error or 'OK'


class DownloadNeeded(Exception):
    def __init__(self, relpath, rtype, size):
        self.relpath = relpath
        self.rtype = rtype
        self.size = size


class ReloadRequest:
    def __init__(self, relpath, rtype, data):
        self.relpath = relpath
        self.rtype = rtype
        self.data = data
        self.gc_gen = 0
        self.xhr = XMLHttpRequest(self.relpath)

    def download_completed(self):
        return self.xhr.readyState == 4

    def __repr__(self):
        return u"<ReloadRequest {} '{}' {}>".format(self.rtype, self.relpath, self.download_completed())


def enqueue(relpath, rtype, data):
    global queue

    with queue_lock:
        voice_count = 0
        for rr in queue:
            if rr.rtype == rtype == 'music' and rr.relpath == relpath:
                return
            elif rr.rtype == rtype == 'voice':
                if rr.relpath == relpath:
                    return
                voice_count += 1

        if voice_count > renpy.config.predict_statements:
            # don't stack skipped dialogs
            return

        queue.append(ReloadRequest(relpath, rtype, data))


def process_downloaded_resources():
    global queue

    if renpy.emscripten:
        process_pictures()

    if not queue and not to_unlink:
        return

    with queue_lock:

        todo = queue[:]
        postponed = []

        try:
            while todo:
                rr = todo.pop()

                if not rr.download_completed():
                    postponed.append(rr)
                    continue

                if rr.rtype == 'music':
                    # - just wait for the 0.5s placeholder to finish,
                    #   will be reloaded on sound loop
                    # - no unlink
                    pass

                elif rr.rtype == 'voice':
                    # mark for deletion as it's a one-time usage (a bit delayed)
                    fullpath = os.path.join(renpy.config.gamedir,rr.relpath)
                    to_unlink[fullpath] = time.time() + 120

                # TODO: videos (when web support is implemented)

        # make sure the queue doesn't contain a corrupt file so we
        # don't rethrow an exception while in Ren'Py's error handler
        finally:
            queue = postponed + todo

    # Free files from memory once they are loaded
    # Due to search-path dups and derived images (including image-based animations)
    # files can't be removed right after actual load
    ttl = 60  # remove after 1mn - if your animation is longer than that, use a video
    current_time = time.time()
    for fullpath, value in tuple(to_unlink.items()):
        # Get the number of seconds that passed since the item was pushed into the to_unlink
        delta = current_time - value
        if delta > ttl:
            os.unlink(fullpath)
            del to_unlink[fullpath]


################################################################################
# Pictures (DDLC web port).
#
# Ren'Py shows a tiny version of a picture, blown up to the full size, until
# the real one has been downloaded. When a player skips through the story, that
# was all there was to see. The port never does that: it finds out which
# pictures the screen needs before drawing it, and waits for them.
#
# The downloading is done by port.js (see "Pictures" there). It also fetches
# most of them ahead of time, so there is hardly ever something to wait for.
#
# The engine can only sleep between two frames, but not while it's rendering
# one. A picture that's only discovered then is drawn as a stand-in, and that
# frame isn't shown. See Interface.draw_screen().
################################################################################

# Pictures under these prefixes stay in memory. The others are dropped after a
# while, and come back from the storage of the browser. (Set by ddlc_web.py.)
keep_prefixes = ()

# How long the others stay after they were used, in seconds.
KEEP_TIME = 60

# How long to wait for a picture, in seconds. That's enough for a very slow
# connection. If even that wasn't enough, don't hold up the game again and
# again: wait for a moment only, until a picture has arrived in time.
PATIENCE = 30
SHORT_PATIENCE = 2

# From the name of an image file to its place in the game folder. (None: it
# isn't downloaded, it's part of the archive.)
picture_paths = { }

# The pictures that are drawn as a stand-in, with their place in the game folder.
stand_ins = { }

# Files it's no use waiting for: there's no connection, or it's too slow.
# port.js keeps trying to get them.
given_up = set()

# When the pictures that don't stay in memory were used last.
last_used = { }

# When a picture that will be needed soon was asked for.
asked_for = { }

patience = PATIENCE
next_cleanup = 0


def picture_path(filename):
    """
    Returns the place of the image file `filename` in the game folder if it
    has to be downloaded, and None if it hasn't.
    """

    try:
        return picture_paths[filename]
    except KeyError:
        pass

    loader = renpy.loader
    rv = None

    for prefix in loader.get_prefixes(directory="images"):
        name = prefix + re.sub(r'/+', '/', filename).lstrip('/')
        name = loader.lower_map.get(unicodedata.normalize('NFC', name.lower()), name)

        if name in loader.remote_files:
            rv = name
            break

        if loader.loadable_core(name):
            break

    picture_paths[filename] = rv

    return rv


def is_there(path):
    return os.path.exists(os.path.join(renpy.config.gamedir, path))


def used(filename):
    """
    Called when an image file has been read.
    """

    path = picture_path(filename)

    if path is not None and not path.startswith(keep_prefixes):
        last_used[path] = time.time()


def missing(im):
    """
    Returns the files that have to be downloaded before the image manipulator
    `im` can be loaded.
    """

    rv = [ ]

    for filename in im.predict_files():
        path = picture_path(filename)

        if path is not None and not is_there(path):
            rv.append(path)

    return rv


def request(paths):
    """
    Downloads files that are needed right now.
    """

    now = time.time()

    for i in paths:
        if not i.startswith(keep_prefixes):
            last_used[i] = now

    emscripten.run_script("ddlcPictures(%s, false)" % json.dumps(paths))


def request_soon(im):
    """
    Downloads the files of an image manipulator that's going to be shown soon.
    Returns true if there are any.
    """

    paths = missing(im)

    if not paths:
        return False

    now = time.time()
    new = [ i for i in paths if now - asked_for.get(i, 0) > 10 ]

    if new:
        for i in new:
            asked_for[i] = now

            if not i.startswith(keep_prefixes):
                last_used[i] = now

        emscripten.run_script("ddlcPictures(%s, true)" % json.dumps(new))

    return True


def look_ahead():
    """
    A generator that asks for the pictures of the next statements.
    """

    predict = renpy.display.predict
    cache = renpy.display.im.cache

    def image(im):
        if isinstance(im, renpy.display.im.ImageBase) and im not in cache.cache:
            request_soon(im)

    old_image = predict.image
    old_predicted = set(predict.predicted)
    old_screens = list(predict.screens)

    steps = renpy.game.context().predict()

    try:
        while True:

            predict.image = image
            predict.predicting = True

            try:
                if not next(steps, False):
                    break
            finally:
                predict.image = old_image
                predict.predicting = False

            yield True

    finally:
        predict.predicted.clear()
        predict.predicted.update(old_predicted)
        predict.screens[:] = old_screens


def wait_for(paths, ahead=False):
    """
    Waits until these files have been downloaded, or until it's no use to wait
    any longer. This must not be called while rendering.

    `ahead`
        If true, the time is used to ask for the pictures that come next.
    """

    global patience

    paths = [ i for i in paths if i not in given_up ]

    if not paths:
        return

    request(paths)

    give_up = time.time() + patience
    steps = look_ahead() if ahead else None

    try:

        while True:
            paths = [ i for i in paths if not is_there(i) ]

            if not paths:
                patience = PATIENCE
                return

            if time.time() > give_up:
                patience = SHORT_PATIENCE
                given_up.update(paths)
                return

            if emscripten.run_script_int("ddlcFailed(%s)" % json.dumps(paths)):
                given_up.update(paths)
                return

            if steps is not None:
                end = time.time() + .005

                try:
                    while time.time() < end:
                        if not next(steps, False):
                            steps = None
                            break
                except Exception:
                    steps = None

            # port.js ends this early when a file has arrived.
            emscripten.sleep(20)
            renpy.display.interface.web_tick()

    finally:

        if steps is not None:
            steps.close()

        renpy.execution.not_infinite_loop(60)


def load_scene(widgets):
    """
    Loads the pictures of everything that's about to be shown. Waits for them
    if they aren't there yet.
    """

    predict = renpy.display.predict
    cache = renpy.display.im.cache

    paths = [ ]
    images = [ ]

    def image(im):
        if im not in cache.cache:
            files = missing(im)

            if files:
                paths.extend(i for i in files if i not in paths)
                images.append(im)
                return

        cache.get_texture(im)

    predict.image = image

    try:
        for w in widgets:
            try:
                predict.displayable(w)
            except Exception:
                pass
    finally:
        predict.image = cache.get_texture

    if not images:
        return

    wait_for(paths, True)

    for im in images:
        try:
            cache.get_texture(im)
        except Exception:
            pass


def replace_stand_ins():
    """
    Called when the screen has been rendered, and before it's shown. If there
    are stand-ins on it, waits for the real pictures. Returns true if the
    screen has to be rendered again.
    """

    wait_for(list(stand_ins.values()))

    rv = False

    for filename, path in list(stand_ins.items()):
        if is_there(path):
            del stand_ins[filename]
            renpy.display.im.cache.flush_file(filename)
            rv = True

    return rv


def process_pictures():
    """
    Called all the time.
    """

    global next_cleanup

    now = time.time()

    if stand_ins:
        for i in stand_ins.values():
            if is_there(i):
                renpy.display.interface.force_redraw = True
                break

    if now < next_cleanup:
        return

    next_cleanup = now + 5

    for i in list(given_up):
        if is_there(i):
            given_up.discard(i)

    # Drop what hasn't been used for a while.
    for path, t in list(last_used.items()):
        if now - t > KEEP_TIME:
            del last_used[path]

            try:
                os.unlink(os.path.join(renpy.config.gamedir, path))
            except OSError:
                pass
