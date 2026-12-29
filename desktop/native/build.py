"""Build and package the native targets from the nine verified low-resolution packs."""

import argparse
import ast
import hashlib
import json
import lzma
import plistlib
import shutil
import sqlite3
from contextlib import closing
import struct
import subprocess as sp
import sys
import zlib
import urllib.request
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile

import build_libs as lib
import numpy as np
from build_libs import base, cache, env, root
from PIL import Image

sys.path.insert(0, str(root / "src"))
from planetlib import __version__ as VERSION, lite  # noqa: E402
from planetlib.moon_addon import MOON_ARCHIVE  # noqa: E402
from planetlib.offline import VENUS_FILL  # noqa: E402
from planetlib.mapdata import MapData, STATIC_FILES, JUPITER_TEXTURE  # noqa: E402
from planetlib.spk import EphemerisKernel  # noqa: E402

release = root / "dist" / f"v{VERSION}"
common = cache / "payload"
include = [
    cache,
    lib.erfa,
    lib.zlib,
    lib.zlib / "contrib/minizip",
    lib.njson,
]


def grid(p):
    """PH01 predictor, modulo-16-bit residuals, plus the original mask plane."""

    def read(path):
        with Image.open(path) as image:
            if image.mode != "RGB":
                raise ValueError(path)
            return np.asarray(image)

    a = read(p)
    if "_filled" in p.name:
        a = np.bitwise_xor(a, read(p.with_name(p.name.replace("_filled", ""))))
    h, w, _ = a.shape
    x = a[:, :, 0].astype("i4") * 256 + a[:, :, 1]
    left = np.roll(x, 1, axis=1)
    left[:, 0] = 0
    up = np.roll(x, 1, axis=0)
    up[0] = 0
    diag = np.roll(left, 1, axis=0)
    diag[0] = 0
    predictor = np.clip(left + up - diag, np.minimum(left, up), np.maximum(left, up))
    d = (x - predictor).astype("i2").astype("i4")
    u = ((d << 1) ^ (d >> 31)).astype("<u2")
    buf = u.view("u1").reshape(-1, 2).T.tobytes() + a[:, :, 2].tobytes()
    return struct.pack("<4sII", b"PH01", w, h) + zlib.compress(buf, 6)


def notices(out):
    files = {
        "erfa.txt": lib.erfa.parent / "LICENSE",
        "json.txt": lib.njson.parent / "LICENSE.MIT",
        "zlib.txt": lib.zlib / "LICENSE",
    }
    out.mkdir()
    for name, path in files.items():
        shutil.copyfile(path, out / name)
    (out / "minizip.txt").write_bytes(
        (lib.zlib / "contrib/minizip/unzip.h").read_bytes().split(b"*/")[0] + b"*/\n"
    )
    from importlib.metadata import distribution

    package = distribution("astropy-iers-data")
    for file in package.files:
        if file.name in ("LICENSE.rst", "ReadMe.eopc04", "README.rst"):
            shutil.copyfile(package.locate_file(file), out / ("iers-" + file.name))
    shutil.copyfile(base / "DATA.md", out / "DATA.md")


def package_path(label):
    return release / f"PlanetPhase-{VERSION}-{label}.zip"


def stage_maps(temp):
    stage = temp / "stage"
    data = stage / "resources/app/data"
    data.mkdir(parents=True)
    for name in lite.FEATURES:
        source = root / "data" / name
        if source.is_file():
            shutil.copyfile(source, data / name)
        else:
            (data / name).write_bytes(lzma.decompress(source.with_suffix(".json.xz").read_bytes()))
    lite.stage_lite_packs(root / "dist/lowres", stage, temp / "supplement")
    return data, stage / "MapData"


def prepare():
    from astropy.utils import iers

    release.mkdir(parents=True, exist_ok=True)
    table = iers.IERS_B.open()
    arr = np.array(
        [np.asarray(table[name]) * s for name, s in [("PM_x", 1e6), ("PM_y", 1e6), ("UT1_UTC", 1e7)]]
    ).T
    if np.max(np.abs(arr - np.rint(arr))) > 0.001 or not np.all(np.diff(np.asarray(table["MJD"])) == 1):
        raise ValueError("IERS table format")
    with TemporaryDirectory(dir=cache) as tmp:
        temp = Path(tmp)
        data, original_maps = stage_maps(temp)
        lite.package_tree(temp / "supplement", release / MOON_ARCHIVE)
        payload = temp / "payload"
        maps = payload / "MapData"
        maps.mkdir(parents=True)
        for p in original_maps.iterdir():
            if p.name == Path(VENUS_FILL).name:
                # This table was already applied when generating the filled grids.
                continue
            if "_dem_" in p.name and p.suffix == ".png":
                (maps / p.with_suffix(".phz").name).write_bytes(grid(p))
            else:
                shutil.copyfile(p, maps / p.name)
        for f in data.iterdir():
            shutil.copyfile(f, maps / f.name)
        kernel = root / "kernels/de440s.bsp"
        if not kernel.exists():
            kernel = root / ".cache/desktop-build/de440s.bsp"
        lite.stage_lite_ephemeris(kernel, maps, date(2026, 12, 27))
        (maps / "eop.bin").write_bytes(
            struct.pack("<i", int(table["MJD"].value[0])) + np.rint(arr).astype("<i4").tobytes()
        )
        shutil.copyfile(root / "desktop/tauri/icons/icon.png", maps / "logo.png")
        shutil.copyfile(root / "LICENSE", payload / "LICENSE")
        notices(payload / "notices")
        if common.exists():
            common.rename(temp / "previous")
        payload.rename(common)


def rotation_terms():
    code = "// Generated from the shared IAU rotation series in planetlib/observation.py\n"
    for stmt in ast.parse((root / "src/planetlib/observation.py").read_text(encoding="utf-8")).body:
        if (
            isinstance(stmt, ast.Assign)
            and isinstance(stmt.targets[0], ast.Name)
            and stmt.targets[0].id
            in ("MOON_ROTATION", "MERCURY_LIBRATION", "MARS_RA", "MARS_DEC", "MARS_PM", "JUPITER_POLE")
        ):
            a = ast.literal_eval(stmt.value)
            code += (
                "constexpr double "
                + stmt.targets[0].id
                + "[]["
                + str(len(a[0]))
                + "]="
                + json.dumps(a).replace("[", "{").replace("]", "}")
                + ";\n"
            )
    (cache / "terms.hpp").write_text(code)


def run(*args, cwd=cache):
    sp.run(args, cwd=cwd, env=env, check=True)


here = base / "src"
sdk = cache / "webview2"
work = cache / "app"
work.mkdir(exist_ok=True)
builtin = work / "Builtin"
source = root / "web/map"
WEBVIEW2_VERSION = "1.0.3537.50"


def sdk_files():
    sdk.mkdir(exist_ok=True)
    path = lib.tools / "cpp" / ("Microsoft.Web.WebView2." + WEBVIEW2_VERSION + ".nupkg")
    path.parent.mkdir(parents=True, exist_ok=True)
    if not path.is_file():
        urllib.request.urlretrieve(
            "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/"
            + WEBVIEW2_VERSION
            + "/microsoft.web.webview2."
            + WEBVIEW2_VERSION
            + ".nupkg",
            path,
        )
    if (
        hashlib.sha256(path.read_bytes()).hexdigest()
        != "5ea526bbd728adda0da4d31219267e96460494a427e4894c4e09d9f320f4b9aa"
    ):
        raise ValueError("Unexpected WebView2 SDK")
    with ZipFile(path) as z:
        for name in (
            "build/native/include/WebView2.h",
            "build/native/x64/WebView2LoaderStatic.lib",
            "NOTICE.txt",
            "LICENSE.txt",
        ):
            z.extract(name, sdk)


def base_maps():
    """Package only the already encoded tiles, not a writable SQLite database."""
    tiles = builtin / "Tiles"
    tiles.mkdir()
    maps = builtin / "MapData"
    maps.mkdir()
    for path in sorted((common / "MapData").iterdir()):
        if path.name == "logo.png":
            continue  # converted into each platform's application icon
        if path.suffix != ".sqlite":
            shutil.copyfile(path, maps / path.name)
            continue
        key = path.name.removesuffix("_tiles.sqlite")
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
            for z, x, y, data in db.execute("SELECT z,x,y,data FROM tiles"):
                if data[:4] != b"RIFF" or data[8:12] != b"WEBP":
                    raise ValueError(f"Expected WebP in {path.name}")
                (tiles / f"{key}-{z}-{x}-{y}.webp").write_bytes(data)


def assets():
    # Derive metadata from the same original grids, zoom levels and classes at build time.
    # The app needs no Python and reads all actual terrain, names and positions in C++.
    if f'id="map-version">{VERSION}</span>' not in (source / "index.html").read_text(encoding="utf-8"):
        raise ValueError("Page version does not match planetlib")
    if builtin.exists():
        shutil.rmtree(builtin)
    builtin.mkdir()
    base_maps()
    ui = builtin / "Interface"
    ui.mkdir()
    resources = {}
    for f in [*STATIC_FILES, "index.html", "favicon.svg", "bridge.js"]:
        if f == JUPITER_TEXTURE:
            continue
        original = source / f if f != "bridge.js" else root / "desktop/tauri/src/bridge.js"
        shutil.copyfile(original, ui / f)
        resources[f] = hashlib.sha256(original.read_bytes()).hexdigest()
    assert all((ui / f).read_bytes() == (source / f).read_bytes() for f in resources if f != "bridge.js")
    (work / "resource-hashes.json").write_text(json.dumps(resources, indent=2))
    meta = {}
    with TemporaryDirectory(dir=cache) as tmp:
        temp = Path(tmp)
        data, maps = stage_maps(temp)
        kernel = EphemerisKernel.open(common / "MapData/de440s.bsp")
        for full in [False, True]:
            atlas = MapData(
                maps, data, maps, maps, moon_addon=temp / "supplement/MoonData" if full else None
            )
            try:
                for key, planet in atlas.planets.items():
                    if full and key != "moon":
                        continue
                    planet.ephemeris_kernel = kernel
                    planet.offline_pack = "内置轻量地图"
                    h = planet.health()
                    cat = planet.catalogue()
                    raw = json.loads(
                        (
                            (temp / "supplement/MoonData" if full else data) / (key + "_features.json")
                        ).read_text(encoding="utf-8")
                    )
                    assert len(raw["features"]) == len(cat["features"])
                    meta["detailed" if full else key] = {
                        "health": h,
                        "classes": cat["classes"],
                        "mtime": cat["mtime"],
                    }
            finally:
                atlas.close()
    (ui / "metadata.json").write_text(
        json.dumps(meta, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
    )
    print("UI resources", len(resources), sum(p.stat().st_size for p in ui.iterdir()))


def mac(test=False):
    out = work / ("test" if test else "PlanetPhase")
    run(
        "clang++",
        "-std=c++17",
        "-fobjc-arc",
        "-Os",
        "-Wl,-dead_strip",
        *["-I" + str(p) for p in include],
        *(["-DINTERFACE_TEST"] if test else []),
        here / "mac.mm",
        cache / "mac/libplanet.a",
        "-lsqlite3",
        "-framework",
        "Cocoa",
        "-framework",
        "WebKit",
        "-framework",
        "UniformTypeIdentifiers",
        "-o",
        out,
    )
    return out


def windows_resources(out):
    # IDs are local to this executable. Keep names in one UTF-8 index,
    # so no resources are looked up relative to the current working directory.
    files = sorted(p for p in builtin.rglob("*") if p.is_file())
    ids = {p.relative_to(builtin).as_posix(): i for i, p in enumerate(files, 101)}
    if len(ids) >= 65535 - 100:
        raise ValueError("Too many Windows resources")
    (out / "index.json").write_text(json.dumps(ids, sort_keys=True), encoding="ascii")
    entries = ['100 RCDATA "index.json"']
    for name, ident in ids.items():
        entries.append(f'{ident} RCDATA "../app/Builtin/{name}"')
    return "\n".join(entries) + "\n"


def win():
    out = cache / "win"
    shutil.copyfile(root / "desktop/tauri/icons/icon.ico", out / "PlanetPhase.ico")
    numeric = VERSION.replace(".", ",") + ",0"
    rc = (here / "version.rc.in").read_text(encoding="ascii") + "\n" + windows_resources(out)
    (out / "logo.rc").write_text(
        rc.replace("@NUMERIC@", numeric).replace("@VERSION@", VERSION), encoding="ascii"
    )
    run("llvm-rc", "/no-preprocess", "/fo", "logo.res", "logo.rc", cwd=out)
    sdk_files()
    run(
        *lib.flags,
        "/std:c++17",
        "/EHsc",
        "/permissive-",
        *["/I" + str(p) for p in include + [sdk / "build/native/include"]],
        "/Fo" + str(work / "interface.obj"),
        "--",
        here / "windows.cpp",
    )
    run(
        "lld-link",
        "/subsystem:windows",
        "/opt:ref,icf",
        "/incremental:no",
        "/timestamp:0",
        "/out:PlanetPhase.exe",
        "interface.obj",
        cache / "win/logo.res",
        cache / "win/planet.lib",
        sdk / "build/native/x64/WebView2LoaderStatic.lib",
        "kernel32.lib",
        "user32.lib",
        "gdi32.lib",
        "ole32.lib",
        "oleaut32.lib",
        "advapi32.lib",
        "version.lib",
        "winsqlite3.lib",
        "uuid.lib",
        "shlwapi.lib",
        "bcrypt.lib",
        "comdlg32.lib",
        "shell32.lib",
        "userenv.lib",
        cwd=work,
    )
    return work / "PlanetPhase.exe"


def user_files(directory, platform):
    data = directory / "Data"
    data.mkdir(parents=True)
    shutil.copyfile(base / "USAGE.md", data / "README.md")
    # Keep original notices together and accessible without launching the app.
    notices = [(p.name, p) for p in sorted((common / "notices").iterdir())]
    if platform == "win":
        notices.extend(("webview2-" + name, sdk / name) for name in ("LICENSE.txt", "NOTICE.txt"))
    with (data / "NOTICE.txt").open("wb") as output:
        for name, path in [("PlanetPhase LICENSE", common / "LICENSE"), *notices]:
            output.write(f"=== {name} ===\n\n".encode())
            output.write(path.read_bytes())
            output.write(b"\n\n")


def distribute(exe, platform):
    manifest = builtin / "MapData/moon-addon.json"
    if not manifest.is_file() or len(json.loads(manifest.read_bytes())) != 5:
        raise ValueError("Prepare data and assets before packaging")
    with TemporaryDirectory(dir=cache) as tmp:
        directory = Path(tmp) / "PlanetPhase"
        user_files(directory, platform)
        if platform == "win":
            shutil.copyfile(exe, directory / "PlanetPhase.exe")
            label = "windows-x64"
        else:
            app = directory / "PlanetPhase.app/Contents"
            (app / "MacOS").mkdir(parents=True)
            shutil.copyfile(exe, app / "MacOS/PlanetPhase")
            (app / "MacOS/PlanetPhase").chmod(0o755)
            shutil.copytree(builtin, app / "Resources")
            logo = (common / "MapData/logo.png").read_bytes()
            with Image.open(common / "MapData/logo.png") as image:
                icon_type = {128: b"ic07", 256: b"ic08", 512: b"ic09", 1024: b"ic10"}[image.width]
            (app / "Resources/PlanetPhase.icns").write_bytes(
                struct.pack(">4sI4sI", b"icns", 16 + len(logo), icon_type, 8 + len(logo)) + logo
            )
            (app / "Info.plist").write_bytes(
                plistlib.dumps(
                    dict(
                        CFBundleName="PlanetPhase",
                        CFBundleExecutable="PlanetPhase",
                        CFBundleIdentifier="org.planetphase.desktop",
                        CFBundleIconFile="PlanetPhase.icns",
                        CFBundlePackageType="APPL",
                        CFBundleShortVersionString=VERSION,
                        CFBundleVersion=VERSION,
                        LSMinimumSystemVersion=lib.MACOS_MIN,
                        NSHighResolutionCapable=True,
                    )
                )
            )
            run("codesign", "--force", "--sign", "-", app.parent)
            label = "macos-arm64"
        release.mkdir(parents=True, exist_ok=True)
        dest = package_path(label)
        packaged = Path(tmp) / dest.name
        with ZipFile(packaged, "w", compression=ZIP_DEFLATED, compresslevel=5) as z:
            for f in sorted(directory.rglob("*")):
                if f.is_file():
                    z.write(f, f.relative_to(tmp))
        with ZipFile(packaged) as z:
            if z.testzip():
                raise ValueError("CRC")
            assert not any(
                "wac" in f.lower()
                or "/MoonData/" in f
                or f.endswith((".py", ".dll", ".lmap"))
                or (f.endswith(".js") and "/Contents/Resources/Interface/" not in f)
                for f in z.namelist()
            )
            program = "PlanetPhase.exe" if platform == "win" else "PlanetPhase.app"
            assert {f.split("/")[1] for f in z.namelist()} == {"Data", program}
            assert {f for f in z.namelist() if f.startswith("PlanetPhase/Data/")} == {
                "PlanetPhase/Data/README.md", "PlanetPhase/Data/NOTICE.txt"
            }
            print(
                dest.name,
                packaged.stat().st_size,
                "bytes",
                sum(f.file_size for f in z.infolist()),
                "expanded",
            )
        packaged.replace(dest)
        dest.with_suffix(".zip.sha256").write_text(
            hashlib.sha256(dest.read_bytes()).hexdigest() + "  " + dest.name + "\n"
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("actions", nargs="*", help="libs, data, assets, test, mac, win, package")
    allowed = "libs data assets test mac win package".split()
    defaults = ["libs", "data", "assets", "win", "package"] if sys.platform == "win32" else allowed
    actions = parser.parse_args().actions or defaults
    if set(actions) - set(allowed) or (
        "package" in actions and not {"win", "mac"}.intersection(actions)
    ):
        parser.error("Specify build actions such as data assets test mac win package")
    if "mac" in actions or "test" in actions:
        import platform as host
        if sys.platform != "darwin" or host.machine() != "arm64":
            parser.error("The macOS package requires Apple silicon and a native arm64 Python.")
    if set(actions).intersection(("mac", "win", "test")):
        rotation_terms()
    if "libs" in actions:
        platforms = [p for p in ("mac", "win") if p in actions or (p == "mac" and "test" in actions)]
        for platform in platforms or (["win"] if sys.platform == "win32" else ["mac", "win"]):
            if not lib.libraries(platform):
                raise SystemExit(1)
    if "data" in actions:
        prepare()
    if "assets" in actions:
        assets()
    if "test" in actions:
        mac(True)
    for platform, fn in (("mac", mac), ("win", win)):
        if platform in actions:
            exe = fn()
            if "package" in actions:
                distribute(exe, platform)
