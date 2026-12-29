"""Build the desktop data service as an Emscripten worker module."""
import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from urllib.request import urlopen
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
BUILD = ROOT / ".cache/pages-build"
NATIVE = ROOT / "desktop/native"
EXTRA = {
    "sqlite.zip": ("https://www.sqlite.org/2025/sqlite-amalgamation-3500400.zip",
                   "1d3049dd0f830a025a53105fc79fd2ab9431aea99e137809d064d8ee8356b032"),
    "picosha2.h": ("https://raw.githubusercontent.com/okdshin/PicoSHA2/v1.0.1/picosha2.h",
                   "b13c180161ffac8d0adc81e033e493c409457c4d1258ab9781ac80579ba3bdd8"),
    "stb_image.h": ("https://raw.githubusercontent.com/nothings/stb/f0569113c93ad095470c54bf34a17b36646bbbb5/stb_image.h",
                    "594c2fe35d49488b4382dbfaec8f98366defca819d916ac95becf3e75f4200b3"),
}


def dependencies():
    BUILD.mkdir(exist_ok=True, parents=True)
    sys.path.insert(0, str(NATIVE))
    import dependencies as native
    native.prepare(native.tools / "cpp", download=True)
    for name, (url, expected) in EXTRA.items():
        path = BUILD / name
        if not path.exists():
            with urlopen(url, timeout=90) as stream:
                data = stream.read(8 << 20)
        else:
            data = path.read_bytes()
        if hashlib.sha256(data).hexdigest() != expected:
            raise ValueError("Unexpected download: " + name)
        if not path.exists():
            path.write_bytes(data)
    with ZipFile(BUILD / "sqlite.zip") as z:
        for name in ("sqlite3.h", "sqlite3.c"):
            path = BUILD / name
            data = z.read("sqlite-amalgamation-3500400/" + name)
            if not path.exists() or data != path.read_bytes():
                path.write_bytes(data)


def compile_core():
    dependencies()
    import build_libs as lib
    from build import rotation_terms
    rotation_terms()
    shutil.copyfile(lib.cache / "terms.hpp", BUILD / "terms.hpp")
    env = os.environ.copy()
    # A normal activated emsdk works directly. A relocatable SDK in the
    # project's cache avoids altering the user's own compiler configuration.
    tools = BUILD / "install"
    if (tools / "emscripten/emcc").exists():
        cfg = BUILD / "em-config"
        cfg.write_text("BINARYEN_ROOT = %r\nLLVM_ROOT = %r\nNODE_JS = %r\n" %
                       (str(tools), str(tools / "bin"), shutil.which("node")))
        env["EM_CONFIG"] = str(cfg)
        env["PATH"] = str(tools / "emscripten") + os.pathsep + env["PATH"]
    if not shutil.which("emcc", path=env["PATH"]):
        raise RuntimeError("Activate Emscripten SDK 4.0.15 before building")
    env["EMCC_CORES"] = "4"

    def run(*args):
        subprocess.run(args, cwd=BUILD, env=env, check=True)

    # Only ERFA routines reachable from the desktop astronomy header.
    deps = {}

    def add(source):
        for func in re.findall(r"\bera([A-Z]\w*)\s*\(", re.sub(r"/\*[\s\S]*?\*/", "", source)):
            name = "erfadatextra" if func in ("Datini", "SetLeapSeconds", "GetLeapSeconds") else func.lower()
            if name not in deps:
                deps[name] = lib.erfa / (name + ".c")
                add(deps[name].read_text())

    add((NATIVE / "src/astronomy.hpp").read_text())
    combo = BUILD / "erfa.c"
    combo.write_text("".join('#include "' + path.name + '"\n' for path in deps.values()))
    includes = ["-I" + str(d) for d in [BUILD, NATIVE / "src", lib.erfa, lib.zlib,
                                         lib.zlib / "contrib/minizip", lib.njson]]
    flags = ["-O2", "-DNDEBUG", "-fwasm-exceptions", "-ffp-contract=off"]
    objects = []
    for source, opts in [
        (combo, []),
        (BUILD / "sqlite3.c", ["-DSQLITE_THREADSAFE=0", "-DSQLITE_OMIT_LOAD_EXTENSION",
                                "-DSQLITE_TEMP_STORE=3", "-DSQLITE_DEFAULT_MEMSTATUS=0",
                                "-DSQLITE_OMIT_WAL", "-DSQLITE_OMIT_DEPRECATED"]),
    ] + [(lib.zlib / (n + ".c"), ["-DNOUNCRYPT", "-DZ_HAVE_UNISTD_H"]) for n in
         ("adler32", "crc32", "inflate", "inffast", "inftrees", "zutil", "uncompr",
          "contrib/minizip/ioapi", "contrib/minizip/unzip")]:
        out = BUILD / (source.stem + ".o")
        if not out.exists() or out.stat().st_mtime < max(source.stat().st_mtime, Path(__file__).stat().st_mtime):
            run("emcc", *flags, *includes, *opts, "-c", str(source), "-o", str(out))
        objects.append(str(out))
    run("em++", "-std=c++17", *flags, *includes, str(HERE / "browser.cpp"), *objects,
        "--no-entry", "-lworkerfs.js", "-sALLOW_MEMORY_GROWTH=1", "-sSTACK_SIZE=1048576",
        "-sMODULARIZE=1", "-sEXPORT_NAME=PlanetCore", "-sENVIRONMENT=worker", "-sNO_EXIT_RUNTIME=1",
        "-sEXPORTED_RUNTIME_METHODS=FS,WORKERFS,ccall,UTF8ToString,HEAPU8",
        "-sINCOMING_MODULE_JS_API=wasmBinary,printErr", "-o", "core.js")


if __name__ == "__main__":
    compile_core()
