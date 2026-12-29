"""Compile the C dependencies for the native desktop app with Clang and the Windows SDK."""

import os
import subprocess as sp
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

base = Path(__file__).resolve().parent
root = base.parents[1]
cache = root / ".cache/native"
cache.mkdir(exist_ok=True, parents=True)
tools = Path(os.environ.get("PLANETPHASE_TOOLCHAIN", root / ".cache/planetphase-toolchain")).resolve()
win = tools / "xwin/xwin"
env = os.environ.copy()
env["PATH"] = str(tools / "llvm/bin") + os.pathsep + env["PATH"]
MACOS_MIN = "13.0"
if sys.platform == "darwin":
    env["MACOSX_DEPLOYMENT_TARGET"] = MACOS_MIN
if sys.platform != "win32":
    env["INCLUDE"] = ";".join(
        str(win / p)
        for p in (
            "crt/include",
            "sdk/include/ucrt",
            "sdk/include/shared",
            "sdk/include/um",
            "sdk/include/winrt",
        )
    )
    env["LIB"] = ";".join(
        str(win / p) for p in ("crt/lib/x86_64", "sdk/lib/ucrt/x86_64", "sdk/lib/um/x86_64")
    )
src = cache / "src"
erfa = src / "erfa-2.0.1/src"
zlib = src / "zlib-1.3.1"
njson = src / "json-3.12.0/single_include"
flags = [
    "clang",
    "--driver-mode=cl",
    "--target=x86_64-pc-windows-msvc",
    "/nologo",
    "/O1",
    "/Gy",
    "/Gw",
    "/MT",
    "/utf-8",
    "/DNDEBUG",
    "/D_CRT_SECURE_NO_WARNINGS",
    "/c",
]


def libraries(platform):
    if not all(p.is_dir() for p in (zlib, njson, erfa)):
        raise RuntimeError("Prepare native sources with desktop/native/dependencies.py first")
    out = cache / platform
    out.mkdir(exist_ok=True)
    iswin = platform == "win"
    jobs = []

    def add(group, files, includes=(), defs=()):
        for file in files:
            opt = [*["-I" + str(p) for p in includes], *["-D" + d for d in defs]]
            jobs.append((group, file, opt))

    add(
        "erfa",
        [
            p
            for p in erfa.glob("*.c")
            if p.name not in ("erfaversion.c", "t_erfa_c.c", "t_erfa_c_extra.c")
        ],
        [erfa],
    )
    add(
        "z",
        [
            zlib / (s + ".c")
            for s in ["adler32", "crc32", "inflate", "inffast", "inftrees", "zutil", "uncompr"]
        ]
        + [
            zlib / "contrib/minizip" / s
            for s in (["ioapi.c", "unzip.c", "iowin32.c"] if iswin else ["ioapi.c", "unzip.c"])
        ],
        [zlib],
        ["NOUNCRYPT"] + ([] if iswin else ["Z_HAVE_UNISTD_H"]),
    )

    def compile_one(job):
        group, file, opt = job
        target = out / (group + "_" + file.stem + (".obj" if iswin else ".o"))
        if target.exists() and target.stat().st_mtime > max(
            file.stat().st_mtime, Path(__file__).stat().st_mtime
        ):
            return target
        cmd = (
            (flags + ["/w", "/std:c11", *opt, "/Fo" + str(target), "--", str(file)])
            if iswin
            else [
                "clang",
                "-c",
                "-w",
                "-Os",
                "-DNDEBUG",
                "-std=gnu11",
                *opt,
                str(file),
                "-o",
                str(target),
            ]
        )
        p = sp.run(cmd, env=env, capture_output=True, text=True)
        if p.returncode:
            return (str(file), p.stderr[:2600])
        return target

    with ThreadPoolExecutor(max_workers=6) as t:
        result = list(t.map(compile_one, jobs))
    errors = [r for r in result if isinstance(r, tuple)]
    if errors:
        (out / "errors.txt").write_text("\n".join(x + "\n" + y for x, y in errors))
        print(len(errors), "errors", errors[0], flush=True)
        return False
    lib = out / ("planet.lib" if iswin else "libplanet.a")
    cmd = ["llvm-lib", "/out:" + str(lib)] if iswin else ["libtool", "-static", "-o", str(lib)]
    # Short relative object names keep llvm-lib below the Windows command line limit.
    sp.run([*cmd, *sorted(file.name for file in result)], cwd=out, env=env, check=True)
    print(platform, len(result), "objects in", lib, flush=True)
    return True


if __name__ == "__main__":
    ok = [libraries(s) for s in sys.argv[1:] or ["win", "mac"]]
    sys.exit(0 if all(ok) else 1)
