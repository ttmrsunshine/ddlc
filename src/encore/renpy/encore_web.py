# This file is part of the web player for Doki Doki Encore. It is not part of
# Ren'Py, and not part of the mod.
#
# The mod was written for Python 2. Most of what it needs is in ddlc_web.py,
# this is the rest.

from __future__ import division, absolute_import, with_statement, print_function, unicode_literals

import io
import os
import re

import renpy


def fix_files():
    """
    In Python 2, a line of a text file is a string. The mod reads its lists of
    words like that.
    """

    open_file = renpy.exports.open_file

    def file(fn, encoding=None): # @ReservedAssignment

        if encoding is None and fn.endswith(".txt"):
            encoding = "utf-8"

        return open_file(fn, encoding=encoding)

    renpy.exports.file = file


################################################################################
# Typos.
#
# A few conditions in the scripts of the mod have typos. The game would stop with
# an error there. They're corrected before the scripts are read.
################################################################################


TYPOS = [
    (r'(== *"(?:Sayori|Natsuki|Yuri|Monika)):[ \t]*$', r'\1":'),
    (r'^( *if .*\bhangout[123]) +("(?:Sayori|Natsuki|Yuri|Monika)":)', r'\1 == \2'),
    (r'^( *)if else:', r'\1if False:'),
    (r'\bYuri_hangout\b', r'yuri_hangout'),
    (r'^( *if \w+) = ((?:True|False|"\w+"):)', r'\1 == \2'),
    (r'\bzorder t\d+', r'zorder 1'),
    (r'\[HANGOUT1\]', r'[hangout1!u]'),
]


def fix_typos():

    folder = renpy.config.gamedir or "/game"

    for name in os.listdir(folder):

        if not (name.lower().startswith("encore") and name.endswith(".rpy")):
            continue

        path = os.path.join(folder, name)

        with io.open(path, "r", encoding="utf-8", newline="") as f:
            old = f.read()

        new = old.replace("\r\n", "\n")

        for pattern, replacement in TYPOS:
            new = re.sub(pattern, replacement, new, flags=re.M)

        if new != old:
            with io.open(path, "w", encoding="utf-8", newline="") as f:
                f.write(new)


def fix_start():

    port = renpy.ddlc_web
    old_start = port.start

    def start():
        old_start()
        fix_typos()

    port.start = start


if renpy.emscripten:
    fix_files()
    fix_start()
