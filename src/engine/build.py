#!/usr/bin/env python3
"""
Puts paint.js and gamepads.js into the engine of both players: python3 src/engine/build.py
"""

import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent.parent
START = "/* paint.js */\n"
END = "/* end of paint.js */\n"
BEFORE = "var asm = createWasm();\n"

GLUE = """ddlcGamepads(asmLibraryArg);
ddlcPaint(asmLibraryArg, {
    context: () => GLctx,
    canvas: () => Module["canvas"],
    program: (i) => GL.programs[i] || null,
    texture: (i) => GL.textures[i] || null,
    shader: (i) => GL.shaders[i],
    framebuffer: (i) => GL.framebuffers[i] || null,
    current: (p) => { GLctx.currentProgram = p; },
    location: (i) => webglGetUniformLocation(i),
    client: (i) => GL.currentContext.clientBuffers[i],
    arrayBuffer: () => GL.buffers[GLctx.currentArrayBufferBinding] || null,
    elementBuffer: () => GL.buffers[GLctx.currentElementArrayBufferBinding] || null,
    unpackBuffer: () => GLctx.currentPixelUnpackBufferBinding,
    f32: () => HEAPF32, u16: () => HEAPU16, i32: () => HEAP32, u32: () => HEAPU32
});
"""


def main():
    paint = (ROOT / "src" / "engine" / "paint.js").read_text(encoding="utf-8")
    pads = (ROOT / "src" / "engine" / "gamepads.js").read_text(encoding="utf-8")
    engines = [*ROOT.glob("renpy-*.js"), *ROOT.glob("afterstory/engine-*.js")]
    engines = [i for i in engines if re.search(r"-\d+\.js$", i.name)]

    if len(engines) != 2:
        sys.exit("Expected one engine for each player.")

    for engine in engines:
        code = engine.read_text(encoding="utf-8")
        if START in code:
            code = code[:code.index(START)] + code[code.index(END) + len(END):]
        assert code.count(BEFORE) == 1
        code = code.replace(BEFORE, START + paint + pads + GLUE + END + BEFORE)
        engine.write_text(code, encoding="utf-8", newline="\n")
        print(engine.relative_to(ROOT))


main()
