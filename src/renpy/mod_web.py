# This file is part of the web player for DDLC and its mods. It is not part of
# Ren'Py, and not part of any mod.
#
# DDLC and most of its mods were made with Ren'Py 6 and Python 2, for desktop
# computers. This gets them ready for the version in the browser (Ren'Py 8.1,
# Python 3.11). It runs once, before the scripts are read for the first time.
# After that, the page keeps the result.
#
#   1. Scripts that were only delivered translated (.rpyc) are turned back into
#      text, with unrpyc by CensoredUsername (see /unrpyc).
#   2. DDLC: the changes of this port are applied (ddlc_patch.json).
#   3. Mods: what has changed since Ren'Py 6 is adapted, and scripts of DDLC that
#      a mod relies on are added.
#   4. Mistakes that older versions of Ren'Py didn't mind are repaired while the
#      scripts are read.

from __future__ import division, absolute_import, with_statement, print_function, unicode_literals

import builtins
import hashlib
import io
import json
import os
import re
import struct
import sys
import zlib

import renpy

GAME = "/game"

# Where the page puts the scripts of DDLC when a mod is played.
BASE = "/ddlc"

is_mod = False
python2 = False


def log(*args):
    print("[prepare]", *args)


def read(path):
    with io.open(path, encoding="utf-8-sig", errors="replace", newline="") as f:
        return f.read().replace("\r\n", "\n").replace("\r", "\n")


def write(path, text):
    with io.open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


def scripts(folder, ending):
    rv = []

    for d, _dirs, files in os.walk(folder):
        for f in sorted(files):
            if f.endswith(ending):
                rv.append(os.path.join(d, f))

    return sorted(rv)


################################################################################
# 1. From .rpyc to .rpy.
################################################################################


class Decompiler(object):
    """
    unrpyc brings its own stand-in for the package "renpy", so the real one is
    put aside while it's working.
    """

    def __enter__(self):
        self.real = {k: v for k, v in sys.modules.items() if k == "renpy" or k.startswith("renpy.")}

        for k in self.real:
            del sys.modules[k]

        self.finders = list(sys.meta_path)

        try:
            import unrpyc
            from unrpyc import renpycompat
        except Exception:
            self.__exit__()
            raise

        self.unrpyc = unrpyc
        self.load = renpycompat.pickle_safe_loads

        return self

    def __exit__(self, *args):
        for k in [k for k in sys.modules if k == "renpy" or k.startswith("renpy.") or k == "unrpyc" or k.startswith("unrpyc.")]:
            del sys.modules[k]

        sys.modules.update(self.real)
        sys.meta_path[:] = self.finders

    def text(self, data):
        if data[:10] == b"RENPY RPC2":
            at = 10

            while True:
                slot, start, length = struct.unpack("<III", data[at:at + 12])

                if slot == 1:
                    data = data[start:start + length]
                    break

                if not slot:
                    raise Exception("no script in it")

                at += 12

        out = io.StringIO()
        stmts = self.load(zlib.decompress(data))[1]
        self.unrpyc.pprint(out, stmts, self.unrpyc.Options(log=[], init_offset=True))

        return out.getvalue()


def make_text(files, note="Reading the scripts"):
    """
    Makes .rpy files out of .rpyc files. The .rpyc files are deleted.
    """

    if not files:
        return

    failed = []

    texts = {}

    with Decompiler() as d:
        for i, path in enumerate(files):
            with open(path, "rb") as f:
                data = f.read()

            try:
                texts[path] = d.text(data)
            except Exception as e:
                failed.append((path, repr(e)))

    for path, text in texts.items():
        write(path[:-1], text)

    for path, e in failed:
        log("not readable:", path, e)

    for path in files:
        os.unlink(path)


################################################################################
# 2. DDLC.
################################################################################


def use_composite(text):
    """
    The characters are made of several pictures. "Composite" lets the graphics
    chip put them together: that's faster than im.Composite, and takes much less
    memory, because the parts are shared.
    """

    return re.sub(r"^(image [\w -]+= )(?:im\.Composite|LiveComposite)\(", r"\1Composite(", text, flags=re.M)


def patch_ddlc(folder):
    with io.open("/ddlc_patch.json", encoding="utf-8") as f:
        patches = json.load(f)

    for path in scripts(folder, ".rpy"):
        patch = patches.get(os.path.basename(path))

        if patch is None:
            write(path, use_composite(read(path)))
            continue

        lines = use_composite(read(path)).split("\n")

        if hashlib.md5("\n".join(i.rstrip() for i in lines).encode("utf-8")).hexdigest() != patch["for"]:
            if folder == GAME:
                log("another version of", os.path.basename(path))

            write(path, adapt(read(path)))
            continue

        for start, end, new in reversed(patch["changes"]):
            lines[start:end] = new

        write(path, "\n".join(lines))


################################################################################
# 3. Mods.
################################################################################


REPLACE = [(re.compile(a, re.M), b) for a, b in [
    # Python 2.
    (r"\.iteritems\(\)", ".items()"),
    (r"\.itervalues\(\)", ".values()"),
    (r"\.iterkeys\(\)", ".keys()"),
    (r"([\w.\[\]]+)\.has_key\(([^()]+)\)", r"(\2 in \1)"),
    (r"^(\s*except\s+[\w.]+|^\s*except\s*\([\w., ]+\))\s*,\s*(\w+)\s*:", r"\1 as \2:"),
    (r"(?<![\w\"'])ur(?=[\"'])", "r"),
    (r"\bos\.getcwdu\(\)", "os.getcwd()"),
    (r"\bstring\.(letters)\b", "string.ascii_letters"),
    (r"\.encode\((['\"])hex\1\)", ".encode().hex()"),

    # Values that are saved need "default" since Ren'Py 7.
    (r"^define persistent\.", "default persistent."),
    (r"^(init offset\s*=\s*-?\d+)[ \t]+$", r"\1"),

    # Common mistakes that older versions didn't mind.
    (r"^( *)((?:init +-?\d+ +)?screen +\w+(?: *\([^\n]*?\))?) +((?:tag|zorder|modal|layer|variant|style_prefix) [^:\n]+): *$", r"\1\2:\n\1    \3"),
    (r"^( *(?:if|elif|while) \w[\w.]*) = ((?:True|False|None|\d+|\"[^\"\n]*\"|'[^'\n]*') *:)", r"\1 == \2"),
    (r"^( *)if else:", r"\1if False:"),
    (r"\bzorder t\d+\b", "zorder 1"),
]]


def adapt(text):
    for pattern, new in REPLACE:
        text = pattern.sub(new, text)

    return use_composite(text)


def names(text):
    """
    The labels and screens that are defined in a script.
    """

    rv = set()

    for m in re.finditer(r"^[ \t]*label[ \t]+([\w.]+)|^[ \t]*(?:init[ \t]+-?\d+[ \t]+)?screen[ \t]+(\w+)", text, re.M):
        rv.add(m.group(1) or "screen " + m.group(2))

    return rv


def add_ddlc():
    """
    Mods of the old kind were put into the folder of DDLC, and replaced some of
    its scripts. The others were still there, and are needed.
    """

    own = scripts(GAME, ".rpy")
    have = {os.path.basename(i).lower() for i in own}
    defined = set()

    for i in own:
        defined |= names(read(i))

    base = [i for i in scripts(BASE, ".rpyc") if os.path.basename(i)[:-1].lower() not in have]
    make_text(base)
    patch_ddlc(BASE)

    added = []

    for i in scripts(BASE, ".rpy"):
        name = os.path.basename(i)

        if name.lower() in have:
            continue

        text = read(i)

        # In these mods, that part of the story was replaced.
        if names(text) & defined:
            continue

        write(os.path.join(GAME, name), text)
        added.append(name)

    log("from DDLC:", ", ".join(added))


def adapt_menu(text):
    """
    Buttons that some mods only show on computers, although they work everywhere.
    """

    return re.sub(
        r'^( +)if renpy\.variant\("pc"\):[ \t]*\n(?:[ \t]*\n)* +(textbutton _?\(?"Gallery"\)?[^\n]*)',
        r'\1\2\n\n\1if renpy.variant("pc"):\n', text, count=1, flags=re.M)


def adapt_mobile(texts):
    """
    The mobile version has a bigger textbox. It uses the picture of the mod.
    """

    path = GAME + "/web_mobile.rpy"

    if not os.path.exists(path):
        return

    size = None
    box = None

    for text in texts:
        m = re.search(r"gui\.init\(\s*(\d+)\s*,\s*(\d+)", text)

        if m:
            size = (int(m.group(1)), int(m.group(2)))

        m = re.search(r"^(?:init[ \t]+-?\d+[ \t]+)?style window:[ \t]*\n((?:[ \t]+[^\n]*\n|[ \t]*\n)+)", text, re.M)

        if m and "variant" not in m.group(1):
            m = re.search(r"background[^\n]*?[\"']([^\"'\n]+\.(?:png|jpg|webp))[\"']", m.group(1))

            if m:
                box = m.group(1)

    text = read(path)

    if size and size != (1280, 720):
        # The sizes in there are for 1280x720.
        log("size", size)
        text = re.sub(r'renpy\.variant\("mobile"\)', "False", text)
        text = re.sub(r'^([ \t]*)variant "mobile"', r'\1variant "none"', text, flags=re.M)

    elif box and box != "gui/textbox.png":
        log("textbox", box)
        text = text.replace("gui/textbox.png", box)

    write(path, text)


def drop_modules():
    """
    Some mods bring parts of Python 2 along. Python 3 has its own.
    """

    folder = GAME + "/python-packages"

    for name in os.listdir(folder) if os.path.isdir(folder) else []:
        path = os.path.join(folder, name)
        module = name.partition(".")[0]

        if module == "singleton":
            continue

        files = [path] if os.path.isfile(path) else scripts(path, ".py")
        bad = module in sys.stdlib_module_names or module in MISSING

        if not bad and files:
            try:
                compile(read(files[0]), files[0], "exec")
            except Exception:
                bad = True

        if bad:
            for i in files:
                os.unlink(i)


def prepare_mod():
    drop_modules()
    make_text([i for i in scripts(GAME, ".rpyc") + scripts(GAME, ".rpymc") if not os.path.exists(i[:-1])])

    if not renpy.ddlc_web.js_string("window.ddlcComplete ? '1' : ''"):
        add_ddlc()

    texts = []

    for path in scripts(GAME, ".rpy") + scripts(GAME, ".rpym"):

        if path.endswith("/web_mobile.rpy"):
            continue

        old = read(path)
        text = adapt(old)

        if os.path.basename(path) == "screens.rpy":
            text = adapt_menu(text)

        if text != old:
            write(path, text)

        texts.append(text)

    adapt_mobile(texts)


# In Python 2, 5 / 2 is 2.


def divide(a, b):
    if type(a) is int and type(b) is int:
        return a // b

    return a / b


def fix_division():
    import ast

    python = renpy.python
    old_compile = python.py_compile
    active = [False]

    def py_compile(source, mode, filename="<none>", *args, **kwargs):
        name = getattr(source, "filename", None) or filename

        before = active[0]
        active[0] = "renpy/common" not in str(name)

        try:
            return old_compile(source, mode, filename, *args, **kwargs)
        finally:
            active[0] = before

    def visit_BinOp(self, node):
        node = self.generic_visit(node)

        if active[0] and isinstance(node.op, ast.Div):
            # Nothing to do if one of them is a float anyway.
            for i in (node.left, node.right):
                if isinstance(i, ast.Constant) and isinstance(i.value, float):
                    return node

            return ast.Call(func=ast.Name(id="_py2_divide", ctx=ast.Load()), args=[node.left, node.right], keywords=[])

        return node

    builtins._py2_divide = divide
    python.WrapNode.visit_BinOp = visit_BinOp
    python.py_compile = py_compile


def add_python2():
    """
    Names that are gone in Python 3.
    """

    for name, value in dict(unicode=str, basestring=str, long=int, unichr=chr, xrange=range, raw_input=input).items():
        if not hasattr(builtins, name):
            setattr(builtins, name, value)

    if not hasattr(builtins, "reduce"):
        import functools
        builtins.reduce = functools.reduce

    if not hasattr(builtins, "cmp"):
        builtins.cmp = lambda a, b: (a > b) - (a < b)


class Nothing(object):
    """
    Stands in for something that a web page can't do.
    """

    def __init__(self, name):
        self.__dict__["_name"] = name

    def __getattr__(self, name):
        if name.startswith("__") and name.endswith("__"):
            raise AttributeError(name)

        if name.endswith(("Error", "Exception", "Timeout", "Warning", "InvalidID", "InvalidPipe")):
            rv = type(str(name), (Exception,), {})
        elif name[:1].isupper() and name.isupper():
            rv = 0
        else:
            rv = Nothing(self._name + "." + name)

        self.__dict__[name] = rv
        return rv

    def __call__(self, *args, **kwargs):
        raise OSError("%s isn't available in a browser." % self._name)


# Modules that talk to the internet, to other programs, or to Windows.
MISSING = (
    "requests", "urllib3", "certifi", "chardet", "idna", "pypresence", "discord_rpc", "discordrpc", "psutil",
    "win32api", "win32gui", "win32con", "win32com", "pywintypes", "winreg", "_winreg", "wmi", "winsound",
    "tkinter", "Tkinter", "tkMessageBox", "tkFileDialog", "plyer", "notify2", "pyttsx3", "socketio", "websocket",
)

RENAMED = {
    "Queue": "queue", "StringIO": "io", "cStringIO": "io", "cPickle": "pickle", "ConfigParser": "configparser",
    "__builtin__": "builtins", "urllib2": "urllib", "urlparse": "urllib.parse", "httplib": "http", "HTMLParser": "html",
    "thread": "_thread", "Enum": "enum", "copy_reg": "copyreg", "sets": "collections",
}


def add_modules():
    import collections
    import collections.abc
    import importlib
    import threading

    # They have moved in Python 3.10.
    for name in collections.abc.__all__:
        if not hasattr(collections, name):
            setattr(collections, name, getattr(collections.abc, name))

    for name in MISSING:
        sys.modules[name] = Nothing(name)

    for old, new in RENAMED.items():
        if old not in sys.modules:
            try:
                sys.modules[old] = importlib.import_module(new)
            except Exception:
                sys.modules[old] = Nothing(old)

    # There's only one thread in the browser. Mods use others for updates,
    # Discord and the like.
    def start(self):
        log("no thread for", getattr(self, "_target", None))
        self._started.set()
        self._is_stopped = True

    threading.Thread.start = start


################################################################################
# 4. Mistakes in the scripts.
################################################################################


def fix_parser():
    """
    A script with a mistake would stop everything. The lines with mistakes are
    left out instead, which is usually what older versions of Ren'Py did.
    """

    parser = renpy.parser
    old_parse = parser.parse

    def parse(fn, filedata=None, linenumber=1):

        rv = old_parse(fn, filedata, linenumber)

        if rv is not None or filedata is not None or not fn.startswith(GAME + "/"):
            return rv

        for _i in range(30):
            mistakes = parser.parse_errors[:]
            lines = read(fn).split("\n")
            changed = False

            for message in mistakes:
                m = re.search(r'line (\d+)', str(message))
                n = int(m.group(1)) - 1 if m else -1

                if not 0 <= n < len(lines):
                    continue

                old = lines[n]
                indent = old[:len(old) - len(old.lstrip())]
                before = n - 1

                while before >= 0 and not lines[before].strip():
                    before -= 1

                if "indented" in str(message) and "block" in str(message) and before >= 0:
                    # It's too far to the right, together with what follows.
                    new = lines[before][:len(lines[before]) - len(lines[before].lstrip())]

                    if len(new) < len(indent):
                        k = n

                        while k < len(lines) and (not lines[k].strip() or len(lines[k]) - len(lines[k].lstrip()) >= len(indent)):
                            lines[k] = new + lines[k][len(indent):] if lines[k].strip() else ""
                            k += 1

                        log("moved:", fn, n + 1, old.strip()[:100])
                        changed = True
                        continue

                new = indent + ("if False:" if old.rstrip().endswith(":") else "pass")

                if old == new:
                    new = ""

                log("left out:", fn, n + 1, old.strip()[:100], "|", str(message).split("\n")[0][:140])
                lines[n] = new
                changed = True

            if not changed:
                return None

            write(fn, "\n".join(lines))

            del parser.parse_errors[:]
            parser.deferred_parse_errors.clear()

            rv = old_parse(fn, filedata, linenumber)

            if rv is not None:
                return rv

        return rv

    parser.parse = parse


def fix_texts():
    """
    "[Player]" instead of "[player]", or a word in brackets that isn't a variable
    at all. Without this, the game would stop at such a text.
    """

    Formatter = renpy.substitutions.Formatter
    old_get_field = Formatter.get_field

    def get_field(self, field_name, args, kwargs):
        try:
            return old_get_field(self, field_name, args, kwargs)
        except (KeyError, NameError, IndexError):
            store = renpy.store.__dict__

            for name in store:
                if name.lower() == field_name.lower() and isinstance(store[name], (str, int, float)):
                    return (store[name], kwargs), field_name

            log("no variable:", field_name)
            return ("[" + field_name + "]", kwargs), field_name

    Formatter.get_field = get_field


def fix_names():
    """
    The save files refer to the statements of the scripts by a name that contains
    the time they were read at. It has to be the same on all devices, and also
    after DDLC or a mod has been added a second time.
    """

    Script = renpy.script.Script
    old = Script.assign_names

    def assign_names(self, stmts, fn):
        clock = renpy.script.time

        class Clock(object):
            time = staticmethod(lambda: 1577836800)

        renpy.script.time = Clock

        try:
            return old(self, stmts, fn)
        finally:
            renpy.script.time = clock

    Script.assign_names = assign_names


################################################################################
# Things that work differently in a browser.
################################################################################


def fix_files():
    """
    In Python 2, a line of a text file is a string. The games read their lists of
    words like that.
    """

    open_file = renpy.exports.open_file

    def file(fn, encoding=None): # @ReservedAssignment

        if encoding is None and fn.endswith(".txt"):
            encoding = "utf-8"

        return open_file(fn, encoding=encoding)

    renpy.exports.file = file


def fix_pictures():
    """
    If a picture is missing, the rest of the game still works.
    """

    Image = renpy.display.im.Image
    old_load = Image.load

    def load(self, *args, **kwargs):
        try:
            return old_load(self, *args, **kwargs)
        except EnvironmentError as e:
            if "find file" not in str(e):
                raise

            log("no picture:", self.filename)
            return renpy.display.pgrender.surface((16, 16), True)

    Image.load = load

    Dynamic = renpy.display.image.DynamicImage
    old_find = Dynamic.find_target

    def find_target(self, *args, **kwargs):
        try:
            return old_find(self, *args, **kwargs)
        except Exception as e:
            if "could not find image" not in str(e):
                raise

            log("no picture:", self.name)
            self.raw_target = self.target = renpy.display.layout.Null()
            return True

    Dynamic.find_target = find_target


def movie_cutscene(filename, delay=None, loops=0, stop_music=True):
    """
    The engine can't play videos in a browser, but the browser can. The page
    shows it on top of the game (see "Videos" in player.js), and the game waits.
    """

    port = renpy.ddlc_web

    if renpy.config.skipping:
        return True

    if stop_music:
        renpy.audio.audio.set_force_stop("music", True)

    port.js("window.ddlcMovie(%s)" % json.dumps(filename))

    try:
        while not port.js_string("window.ddlcMovieDone ? '1' : ''"):
            renpy.ui.pausebehavior(0.1, False)
            renpy.ui.interact(suppress_overlay=True, roll_forward=None)
    finally:
        port.js("window.ddlcMovieEnd()")

        if stop_music:
            renpy.audio.audio.set_force_stop("music", False)

    return False


################################################################################
# The beginning.
################################################################################


def prepare():
    global is_mod, python2

    port = renpy.ddlc_web

    is_mod = bool(port.js_string("window.ddlcMod ? '1' : ''"))
    python2 = is_mod and not port.js_string("window.ddlcPython3 ? '1' : ''")

    fix_names()

    if is_mod:
        renpy.exports.movie_cutscene = movie_cutscene
        fix_files()
        fix_pictures()
        add_python2()
        add_modules()
        fix_parser()
        fix_texts()

        if python2:
            fix_division()

    # Is it done already?
    if port.js_string("window.ddlcPrepared ? '1' : ''"):
        return

    if is_mod:
        prepare_mod()
    else:
        make_text(scripts(GAME, ".rpyc"))
        patch_ddlc(GAME)


def fix_start():
    port = renpy.ddlc_web
    old_start = port.start

    def start():
        old_start()
        prepare()

    port.start = start


if renpy.emscripten:
    fix_start()
