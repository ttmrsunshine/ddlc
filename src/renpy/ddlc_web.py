# This file is part of the DDLC web port. It is not part of Ren'Py.
#
# Everything DDLC (a Ren'Py 6 game) needs to run correctly in Ren'Py 8, and
# everything the browser needs to run it smoothly, lives here:
#
#   start()   is called at the start of renpy.main.main()
#   setup()   is called after the game's init code, before the clean copy of
#             the store is made (so nothing in here ends up in save files)
#   periodic() is called all the time while the game is waiting for something
#
# The other half of the port is port.js, in the page.

from __future__ import division, absolute_import, with_statement, print_function, unicode_literals

import gc
import json
import math
import random
import time

import renpy

if renpy.emscripten:
    import emscripten
else:
    emscripten = None

# The kind of device: "mobile" or "pc". Chosen by the player.
device = "pc"

# Is it really a phone or a tablet, whatever the player has chosen?
phone = False

# The graphics level: "low", "mid" or "high". Chosen by the player.
preset = "high"

################################################################################
# Talking to the page.
################################################################################


def js(code):
    if emscripten is not None:
        emscripten.run_script(code)


def js_string(expr):
    if emscripten is None:
        return ""

    try:
        return emscripten.run_script_string("String((%s) || '')" % expr)
    except Exception:
        return ""


def choose_variants():
    """
    Called by renpy.main.choose_variants(). Returns True if the page has told
    us what kind of device this is.
    """

    global device

    device = js_string("window.ddlcDevice")

    variants = renpy.config.variants

    if device == "pc":
        # Same screens as the PC version (Help, Quit, window/fullscreen).
        variants.insert(0, 'pc')
        variants.insert(0, 'large')
        return True

    if device == "mobile":
        # DDLC never shipped a working phone ("small") layout: its text is
        # misaligned and its main menu is empty. Phones get the tablet layout,
        # and what's in game/web_mobile.rpy.
        variants.insert(0, 'mobile')
        variants.insert(0, 'touch')
        variants.insert(0, 'medium')
        variants.insert(0, 'tablet')
        return True

    device = "pc"
    return False


def start():
    # Put the files of the game folder (characters/*.chr and so on) back into
    # the state they were in when the page was closed.
    js("window.ddlcRestoreFolder && window.ddlcRestoreFolder()")

    # The archive has been unpacked, don't keep a second copy of it in memory.
    if emscripten is not None:
        import os

        try:
            os.unlink("/game.zip")
        except Exception:
            pass


################################################################################
# Python 3 / Ren'Py 8 compatibility.
################################################################################


def fix_random():
    """
    In Python 2, a / b is an int when a and b are. In Python 3 it's a float,
    and randrange() and randint() refuse floats.
    """

    if getattr(random.Random.randrange, "_ddlc", False):
        return

    randrange = random.Random.randrange

    def compat_randrange(self, start, stop=None, step=1):

        if isinstance(start, float):
            start = int(start)

        if isinstance(stop, float):
            stop = int(stop)

        if isinstance(step, float):
            step = int(step)

        return randrange(self, start, stop, step)

    compat_randrange._ddlc = True

    random.Random.randrange = compat_randrange
    random.randrange = random._inst.randrange
    random.randint = random._inst.randint

    for name in ("randrange", "randint"):
        old = getattr(renpy.store, name, None)

        if getattr(old, "__self__", None) is random._inst:
            setattr(renpy.store, name, getattr(random._inst, name))


def fix_render():
    """
    Ren'Py 8 removed the opaque argument, which DDLC uses in Act 3.
    """

    Render = renpy.display.render.Render

    def compat_render(*args, **kwargs):
        kwargs.pop("opaque", None)
        return Render(*args, **kwargs)

    renpy.exports.Render = compat_render


################################################################################
# DDLC's screen effects.
#
# They were written for the old renderer: they read the screen back into main
# memory and cut it up there. In a browser that gives a black picture, at the
# wrong size on high resolution displays, and it's slow. These versions do the
# same thing on the graphics card.
################################################################################


def nothing():
    return None


class ScreenGrab(object):
    """
    A picture of what's on the screen right now.
    """

    def __init__(self):
        self.texture = None

        tree = renpy.display.interface.surftree

        if tree is not None:
            self.texture = renpy.display.draw.render_to_texture(tree)

    def __reduce__(self):
        # DDLC keeps one of these in a variable, but it can't be saved.
        return (nothing, ())


def screenshot_srf():
    return ScreenGrab()


def draw_grab(rv, grab, rect=None, pos=(0, 0)):
    texture = getattr(grab, "texture", None)

    if texture is None:
        return

    if rect is not None:
        texture = texture.subsurface(rect)

    rv.blit(texture, pos, focus=False, main=False)


def tear_init(self, number, offtimeMult, ontimeMult, offsetMin, offsetMax, srf=None):
    super(renpy.store.Tear, self).__init__()

    self.width = renpy.config.screen_width
    self.height = renpy.config.screen_height

    self.number = number
    self.srf = srf or screenshot_srf()

    points = [ 0, self.height ]

    for _i in range(number):
        points.append(random.randint(10, self.height - 10))

    points.sort()

    self.pieces = [
        renpy.store.TearPiece(points[i], points[i + 1], offtimeMult, ontimeMult, offsetMin, offsetMax)
        for i in range(number + 1) ]


def tear_render(self, width, height, st, at):
    rv = renpy.display.render.Render(self.width, self.height)

    draw_grab(rv, self.srf)

    for piece in self.pieces:
        piece.update(st)

        h = piece.endY - piece.startY

        if h > 0:
            draw_grab(rv, self.srf, (0, max(0, piece.startY - 1), self.width, h), (piece.offset, piece.startY))

    renpy.display.render.redraw(self, 0)

    return rv


def invert_init(self, delay=0.0, screenshot_delay=0.0):
    super(renpy.store.Invert, self).__init__()

    self.width = renpy.config.screen_width
    self.height = renpy.config.screen_height

    self.srf = screenshot_srf()
    self.delay = delay


def invert_render(self, width, height, st, at):
    rv = renpy.display.render.Render(self.width, self.height)

    if st < self.delay:
        renpy.display.render.redraw(self, self.delay - st)
        return rv

    inside = renpy.display.render.Render(self.width, self.height)
    draw_grab(inside, self.srf)

    inside.add_shader("renpy.matrixcolor")
    inside.add_uniform("u_renpy_matrixcolor", renpy.display.matrix.Matrix([
        -1, 0, 0, 1,
        0, -1, 0, 1,
        0, 0, -1, 1,
        0, 0, 0, 1, ]))

    rv.blit(inside, (0, 0), focus=False, main=False)

    return rv


def make_mask_render(old_render):

    def mask_render(self, width, height, st, at):
        """
        The moving clouds behind the windows of Monika's room.
        """

        rv = old_render(self, width, height, st, at)

        ramp = max(self.op, 1)
        start = -1.0
        end = ramp / 256.0

        rv.mesh = True
        rv.add_shader("renpy.imagedissolve")
        rv.add_uniform("u_renpy_dissolve_offset", start + (end - start) * rv.operation_complete)
        rv.add_uniform("u_renpy_dissolve_multiplier", 256.0 / ramp)
        rv.add_property("mipmap", False)

        return rv

    return mask_render


def fix_effects():
    store = renpy.store

    if hasattr(store, "screenshot_srf"):
        store.screenshot_srf = screenshot_srf

    if hasattr(store, "Tear"):
        store.Tear.__init__ = tear_init
        store.Tear.render = tear_render

    if hasattr(store, "Invert"):
        store.Invert.__init__ = invert_init
        store.Invert.render = invert_render

    if hasattr(store, "AnimatedMask") and not getattr(store.AnimatedMask, "_ddlc", False):
        store.AnimatedMask._ddlc = True
        store.AnimatedMask.render = make_mask_render(store.AnimatedMask.render)


################################################################################
# Memory and quality.
################################################################################

# How many megabytes of images may stay on the graphics card.
CACHE_MB = { "low" : 160, "mid" : 256, "high" : 400 }

# The same for devices with little memory, like most iPads.
CACHE_MB_LITTLE = { "low" : 128, "mid" : 176, "high" : 224 }

# How far to look ahead for images to load. DDLC uses 50.
PREDICT = { "low" : 24, "mid" : 36, "high" : 50 }

# How often the arrow at the end of a line moves, in seconds. (None: never.)
ARROW = { "low" : None, "mid" : 1.0 / 20, "high" : 1.0 / 30 }

# When the arrow was drawn the last time.
arrow_time = 0


def arrow(trans, st, at):
    """
    The little arrow at the end of each line redraws the whole screen for as
    long as somebody is reading. It looks the same with fewer frames, and that
    saves a lot of battery.
    """

    global arrow_time

    delay = ARROW[preset]

    if delay and (phone or device == "mobile"):
        delay = max(delay, 1.0 / 15)

    if delay is None:
        trans.alpha = 0.85
        trans.xoffset = -2
        return None

    # Whoever takes longer than this is thinking, or has put the phone away. The
    # arrow stops where it's completely visible, and nothing is drawn any more.
    if st >= (3.75 if phone or device == "mobile" else 15.75):
        trans.alpha = 1.0
        trans.xoffset = 0
        return None

    arrow_time = time.time()

    t = st % 1.5

    if t < 0.75:
        done = 1.0 - math.cos(t / 0.75 * math.pi / 2)
        start = 0.5 if st >= 1.5 else 0.0
        trans.alpha = start + (1.0 - start) * done
        trans.xoffset = -5.0 + 5.0 * done
    else:
        done = math.cos((1.0 - (t - 0.75) / 0.75) * math.pi / 2)
        trans.alpha = 1.0 - 0.5 * done
        trans.xoffset = -5.0 * done

    if preset == "high" and device == "pc" and not phone:
        return 0

    return delay


def is_reading():
    """
    Returns true if nothing is moving but the arrow. This is a good time to
    load the pictures of the next lines. Ren'Py only does that when nothing is
    moving at all, so it did it when they were needed: after the next click.
    """

    return time.time() - arrow_time < 0.12


def whole_window(width, height):
    return width, height


def quality():
    global preset
    global phone

    preset = js_string("window.ddlcPreset")
    phone = bool(js_string("window.ddlcPhone ? 1 : ''"))

    if preset not in PREDICT:
        preset = "high"

    if js_string("window.ddlcLittleMemory ? 1 : ''"):
        size = CACHE_MB_LITTLE[preset]
    else:
        size = CACHE_MB[preset]

    # Ren'Py draws each change five times, for graphics drivers that show an old
    # frame otherwise. A browser keeps showing the last one.
    renpy.config.fast_redraw_frames = 0

    # The canvas in the page always has the shape of the game.
    renpy.config.adjust_view_size = whole_window

    renpy.config.image_cache_size = None
    renpy.config.image_cache_size_mb = size
    renpy.config.predict_statements = PREDICT[preset]

    # Pictures that stay in memory. The others are dropped a while after they
    # were used, and come back from the storage of the browser.
    renpy.webloader.keep_prefixes = tuple(json.loads(js_string("window.ddlcKeep") or '[""]'))

    if ('ctc',) in renpy.display.image.images:
        if device == "mobile":
            place = dict(xalign=0.955, yalign=0.968, zoom=1.9)
        else:
            place = dict(xalign=0.81, yalign=0.98)

        renpy.display.image.images[('ctc',)] = renpy.display.transform.Transform(
            "gui/ctc.png", function=arrow, xoffset=-5, subpixel=True, **place)

    # Text that hasn't been read yet can be skipped, too.
    renpy.game.preferences.skip_unseen = True

    # This may be left over from the last time. The engine would try to put the
    # canvas alone into fullscreen mode, without the buttons of the page.
    renpy.game.preferences.fullscreen = False
    renpy.game.preferences.maximized = False


################################################################################
# Buttons in the page, fullscreen, and leaving the game.
################################################################################

# From the buttons in the page to the screens of the game.
SCREENS = { "history" : "history", "save" : "save", "load" : "load", "settings" : "preferences" }


def buttons():
    """
    The buttons in the page queue an event called ddlc_<name>. This is what
    makes the game react to it, exactly like to the button of its quick menu.
    """

    store = renpy.store
    keymap = { }

    for name, screen in SCREENS.items():
        renpy.config.keymap["ddlc_" + name] = [ ]
        keymap["ddlc_" + name] = store.ShowMenu(screen)

    renpy.config.keymap["ddlc_auto"] = [ ]
    keymap["ddlc_auto"] = store.Preference("auto-forward", "toggle")

    # The page does this, because browsers only allow it there.
    renpy.config.keymap["toggle_fullscreen"] = [ ]

    renpy.config.window_title = js_string("window.ddlcTitle") or "Doki Doki Literature Club! (fan-made web port)"

    # These are for developers, or didn't exist in DDLC's version of Ren'Py.
    for name in ("reload_game", "accessibility", "bubble_editor", "choose_renderer", "launch_editor"):
        renpy.config.keymap[name] = [ ]

    renpy.display.behavior.clear_keymap_cache()

    if not isinstance(renpy.config.underlay, list):
        renpy.config.underlay = list(renpy.config.underlay)

    renpy.config.underlay.append(renpy.display.behavior.Keymap(**keymap))


def button(name):
    """
    Called by the page when one of its buttons is pressed.
    """

    if name != "dismiss":
        name = "ddlc_" + name

    renpy.display.behavior.queue_event(name)

    return True


def skip(fast=False):
    """
    Skips, also where the game doesn't offer it.
    """

    if renpy.config.skipping:
        renpy.config.skipping = None
    else:
        if renpy.store.persistent.playthrough == 3:
            # Act 3 never ends by itself, so there is no next choice.
            fast = False

        renpy.game.preferences.skip_unseen = True
        renpy.config.skipping = "fast" if fast else "slow"

    renpy.exports.restart_interaction()

    return renpy.config.skipping or ""


class MobileMenu(object):
    """
    The state of the menu for phones and tablets. See game/web_mobile.rpy.
    """

    def __init__(self):
        self.open = False
        self.skipped_at = 0

        # Has the story started? The buttons don't belong to the logos and the
        # warnings before the main menu.
        self.story = False

    def is_shown(self):
        store = renpy.store

        if store.main_menu:
            self.story = False
            self.open = False
            return False

        if not store.quick_menu:
            return False

        if not self.story:
            get_screen = renpy.exports.get_screen
            self.story = bool(get_screen("say") or get_screen("choice") or get_screen("quick_menu"))

        return self.story

    def is_skipping(self):
        return bool(renpy.config.skipping)

    def skip(self):
        # Touching the screen has stopped skipping already, before the button
        # knows about it. Don't start again.
        if renpy.config.skipping or time.time() - self.skipped_at > 0.7:
            skip()
        else:
            renpy.exports.restart_interaction()


mobile = MobileMenu()


def open_menu(name):
    """
    Opens one of the menus of the game. The buttons are put away first, so that
    they're not on the picture in the save file.
    """

    mobile.open = False
    button(name)
    renpy.exports.restart_interaction()


def in_menu():
    """
    Is this one of the screens of the game menu (save, settings, ...)?
    """

    return bool(getattr(renpy.game.context().info, "_menu", False))


def back():
    """
    The back button of Android opens the menu, or closes what's open.
    """

    if device == "mobile" and mobile.story and renpy.store.quick_menu and not in_menu():
        mobile.open = not mobile.open
        renpy.exports.restart_interaction()
    else:
        renpy.display.behavior.queue_event("game_menu")

    return True


# Is the page in fullscreen mode? The engine doesn't know about it, and thinks
# that it's drawing to a window of a certain size.
fullscreen = False


def set_fullscreen(value):
    """
    Called by the page when the browser has entered or left fullscreen mode.
    """

    global fullscreen

    fullscreen = bool(value)
    renpy.game.preferences.fullscreen = fullscreen
    renpy.exports.restart_interaction()

    return fullscreen


def check_fullscreen():
    """
    Called before each frame. If the player has picked window or fullscreen in
    the settings of the game, asks the page to do that.
    """

    global fullscreen

    value = bool(renpy.game.preferences.fullscreen)

    if value != fullscreen:
        fullscreen = value
        js("window.ddlcSetFullscreen && window.ddlcSetFullscreen(%s)" % ("true" if value else "false"))


def after_resize():
    """
    Called when the engine has adapted to another size of the canvas. That
    changes the preference.
    """

    renpy.game.preferences.fullscreen = fullscreen


def set_physical_size(size):
    # The size of the canvas is decided by the page.
    renpy.game.preferences.fullscreen = False


def get_physical_size():
    # So that "Window" is shown as selected in the settings.
    size = (renpy.config.screen_width, renpy.config.screen_height)
    limit = renpy.exports.get_renderer_info().get("max_window_size", size)

    return limit if size[0] > limit[0] else size


def utter_restart(keep_renderer=False):
    """
    DDLC restarts the whole program when save data is deleted. For a web page,
    that means loading it again.
    """

    # This does nothing when DDLC has just deleted the data.
    renpy.persistent.update(True)

    js("window.ddlcReload ? window.ddlcReload() : location.reload()")

    while True:
        emscripten.sleep(1000)


def help_page(help=None): # @ReservedAssignment
    js("window.ddlcAbout && window.ddlcAbout()")


def fix_exits():

    if emscripten is None:
        return

    renpy.exports.utter_restart = utter_restart
    renpy.exports.set_physical_size = set_physical_size
    renpy.exports.get_physical_size = get_physical_size
    renpy.store._help = help_page


################################################################################
# State.
################################################################################

last_state = None
next_state = 0
last_preferences = None
next_preferences = 0


def periodic():
    """
    Tells the page what the game is doing, so it can show the right buttons.
    """

    global last_state
    global next_state
    global next_preferences

    now = time.time()

    if now < next_state:
        return

    next_state = now + 0.05
    store = renpy.store

    try:
        state = 0

        if store.main_menu:
            state |= 1

        if in_menu():
            state |= 2

        if getattr(store, "quick_menu", False) and not store.suppress_overlay:
            if device == "pc" or mobile.story:
                state |= 4

        if renpy.config.skipping:
            state |= 8
            mobile.skipped_at = now

        if renpy.game.preferences.afm_enable:
            state |= 16

        if renpy.config.allow_skipping:
            state |= 32

        if mobile.open and (state & 4) and not (state & 3):
            state |= 64

    except Exception:
        return

    if state != last_state:
        last_state = state
        js("window.ddlcState && window.ddlcState(%d)" % state)

    if now > next_preferences:
        next_preferences = now + 3
        save_preferences()


def save_preferences():
    """
    The PC version saves the settings (text speed, volume, ...) when it's
    closed. A web page isn't told in time, so save them after each change.
    """

    global last_preferences

    try:
        current = repr(sorted(
            (k, sorted(v.items()) if isinstance(v, dict) else v)
            for k, v in vars(renpy.game.preferences).items()
            if isinstance(v, (bool, int, float, str, dict)) and k not in ("fullscreen", "physical_size", "maximized")))
    except Exception:
        return

    if last_preferences is None:
        last_preferences = current

    elif current != last_preferences:
        last_preferences = current
        renpy.persistent.update(True)


################################################################################
# Setup.
################################################################################


def setup():
    fix_random()
    fix_render()
    fix_effects()

    if renpy.emscripten:
        fix_exits()
        quality()
        buttons()


def after_init():
    """
    Called when everything has been loaded.
    """

    if renpy.emscripten:
        # What's here now stays until the page is closed. There's no point in
        # going through all of it again whenever the garbage is collected.
        gc.freeze()
