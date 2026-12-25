#!/usr/bin/env python3.11
"""
Puts the changed parts of the engine (src/renpy), unrpyc (src/unrpyc) and what was
added to the games (src/game) into the archive of the player.

    python3.11 src/build.py

This has to be Python 3.11, the version that's built into the engine, because
the archive contains compiled files. After that, give the archive a new number
here, in port.js, service-worker.js, index.html and pwa_catalog.json, so that
browsers don't keep using the old one.
"""

import importlib.util
import pathlib
import py_compile
import shutil
import sys
import tempfile
import zipfile

HERE = pathlib.Path(__file__).resolve().parent
ARCHIVE = HERE.parent / "game-14.zip"

# These are compressed already.
STORED = (".png", ".jpg", ".ogg")


def main():
    if importlib.util.MAGIC_NUMBER != b"\xa7\r\r\n":
        sys.exit("Please run this with Python 3.11.")

    with tempfile.TemporaryDirectory() as tmp:
        tmp = pathlib.Path(tmp)

        with zipfile.ZipFile(ARCHIVE) as z:
            z.extractall(tmp)

        for source in sorted([HERE / "ddlc_patch.json", *(HERE / "renpy").rglob("*"), *(HERE / "unrpyc").rglob("*"), *(HERE / "game").rglob("*")]):
            if source.is_dir() or "__pycache__" in source.parts:
                continue

            name = source.relative_to(HERE)

            (tmp / name).parent.mkdir(parents=True, exist_ok=True)

            if source.suffix == ".py":
                target = tmp / name.with_suffix(".pyc")
                py_compile.compile(
                    str(source), cfile=str(target), dfile=name.as_posix(), doraise=True,
                    invalidation_mode=py_compile.PycInvalidationMode.UNCHECKED_HASH)
            else:
                target = tmp / name
                shutil.copyfile(source, target)

            print(target.relative_to(tmp))

        new = ARCHIVE.with_suffix(".new")

        with zipfile.ZipFile(new, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
            for f in sorted(tmp.rglob("*")):
                z.write(f, f.relative_to(tmp), zipfile.ZIP_STORED if f.suffix.lower() in STORED else None)

        new.replace(ARCHIVE)


if __name__ == "__main__":
    main()
