"""Test the C++ data service, both packages and the original UI in isolated temporary directories."""

import io
import plistlib
import struct
from hashlib import sha256
import numpy as np
from PIL import Image
import build
import base64
import json
import sys
import subprocess
import shutil
import tempfile
from pathlib import Path
from zipfile import ZipFile
from contextlib import contextmanager
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]

ADD = build.release / build.MOON_ARCHIVE
WORK = ROOT / ".cache/native/app"
WINDOWS_ZIP = build.package_path("windows-x64")
ORIGIN = "https://atlas.localhost"


@contextmanager
def desktop(install):
    profile = install.parent / "用户信息"
    worker = install / "resources/app/desktop/worker.py"
    proc = subprocess.Popen(
        [
            sys.executable,
            "-I",
            "-B",
            str(worker),
            "--bundle",
            str(install / "MapData"),
            "--user-dir",
            str(profile),
            "--portable-package",
            str(install / "PlanetPhase-offline-data.zip"),
        ],
        cwd=install,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        encoding="utf-8",
    )

    def get(path):
        proc.stdin.write(json.dumps({"op": "get", "target": path, "id": 1}) + "\n")
        proc.stdin.flush()
        line = proc.stdout.readline()
        assert line, path
        raw = json.loads(line)
        assert "result" in raw, raw
        result = raw["result"]
        return result["status"], result["media_type"], base64.b64decode(result["body"])

    try:
        yield get
    finally:
        proc.stdin.close()
        proc.wait(8)
        assert proc.returncode == 0


@contextmanager
def local(install):
    proc = subprocess.Popen(
        [WORK / "test", "--pipe-test"], cwd=install, stdin=subprocess.PIPE, stdout=subprocess.PIPE
    )

    def get(path):
        proc.stdin.write((path + "\n").encode())
        proc.stdin.flush()
        line = proc.stdout.readline().decode().rstrip()
        assert line, path
        code, mime, length = line.split("\t")
        data = proc.stdout.read(int(length))
        assert len(data) == int(length)
        return int(code), mime, data

    try:
        yield get
    finally:
        proc.stdin.close()
        assert proc.wait(8) == 0


def call(get, action, body="mars", path=None, success=True):
    arg = {"operation": action, "planet": body}
    if path:
        arg["file"] = str(path)
    status, mime, data = get(json.dumps(arg))
    r = json.loads(data)
    assert (status == 200) == success, (action, r)
    return r


def check_sources(test_pack=None):
    with tempfile.TemporaryDirectory(dir=WORK, prefix="地形 导入 ") as tmp:
        here = Path(tmp)
        (here / "MapData").symlink_to(build.common / "MapData")
        (here / "Interface").symlink_to(WORK / "Interface")
        (here / ADD.name).symlink_to(ADD)
        bsp = ROOT / ".cache/desktop-build/de440s.bsp"
        if not bsp.exists():
            bsp = ROOT / "kernels/de440s.bsp"
        tif = ROOT / "kernels/Venus_Magellan_Topography_Global_4641m_v02.tif"
        bad = here / "损坏.tif"
        bad.write_bytes(b"bad")

        def health(k):
            return json.loads(get("/api/map/" + k + "/health")[2])

        with local(here) as get:
            assert health("moon")["feature_count"] == 10612
            assert health("mars")["ephemeris_kernel"]["start"] == "1976-12-27"
            assert get("/api/map/mars/ephemeris?when=1950-01-01T12:00Z")[0] == 400
            assert get("/api/map/mars/ephemeris?when=2076-12-27T23:59:59Z")[0] == 200
            assert get("/api/map/mercury/ephemeris?when=1976-12-27T00:00Z")[0] == 200
            assert call(get, "import-dem")["canceled"]
            call(get, "import-dem", path=bad, success=False)
            custom = call(get, "import-spk", path=bsp)
            assert custom["custom"] and custom["start"] < "1900"
            assert get("/api/map/moon/ephemeris?when=1950-03-19T12:00Z&events=1")[0] == 200
            assert get("/api/sky?when=2026-12-01T00:00Z")[0] == 200
            missing = here / "错误.bsp"
            missing.write_bytes(b"bad")
            call(get, "import-spk", path=missing, success=False)
            assert health("mars")["ephemeris_kernel"] == custom
            call(get, "import-dem", "venus", tif)
            h = health("venus")
            assert h["dem"]["custom"] and not h["dem_fallback"]
            from planetlib.dem import pack_dem
            from marslib.raster import TiffRaster

            source = TiffRaster(tif, radius_m=6051800)
            try:
                for res, w in [("low", 1024), ("high", 4096)]:
                    r = get("/api/map/venus/dem.png?resolution=" + res)
                    assert r[0] == 200
                    pack_dem(source, here / "reference.png", w)
                    assert np.array_equal(
                        np.asarray(Image.open(io.BytesIO(r[2]))),
                        np.asarray(Image.open(here / "reference.png")),
                    )
            finally:
                source.close()
            call(get, "import-dem", "venus", bad, False)
            assert health("venus")["dem"] == h["dem"]
            print(
                "Global GeoTIFF, NoData mask, both grids, SPK date coverage and rollback passed",
                flush=True,
            )
            if test_pack:
                call(get, "import-offline", path=test_pack)
                assert health("mars")["cache"]["max_zoom"] == 6 and health("venus")["dem"]["custom"]
                assert health("moon")["ephemeris_kernel"]["custom"]
                assert get("/api/map/mars/tile/6/12/10.jpg")[0] == 200
                assert get("/api/map/moon/tile/5/31/23.jpg?texture=lunar")[0] == 200
                broken = here / "无效.zip"
                with ZipFile(broken, "w") as z:
                    z.writestr("../bad.txt", b"x")
                call(get, "import-offline", path=broken, success=False)
                assert health("mars")["offline_pack"] == test_pack.name
        with local(here) as get:
            assert health("mars")["ephemeris_kernel"] == custom and health("venus")["dem"] == h["dem"]
            if test_pack:
                assert health("mars")["cache"]["max_zoom"] == 6
            call(get, "reset-dem", "venus")
            assert not health("venus")["dem"].get("custom") and health("venus")["dem_fallback"]
            assert not call(get, "reset-spk")["custom"]
            for k in ["moon", "mercury", "venus", "mars"]:
                base = "/api/map/" + k + "/"
                assert get(base + "point?lon=0&lat=0")[0] == 200
                assert get(base + "features?preview=1")[0] == 200
                assert get(base + "tile/0/0/0.jpg")[0] == 200
            for kind, data, expected in [
                ("png", b"\x89PNG\r\n\x1a\n", "planet-map.png"),
                (
                    "tags",
                    b'{"version":4,"body":"Mars","features":[],"tags":[]}',
                    "mars-feature-tags.json",
                ),
            ]:
                status, _, name = get(json.dumps({"export": kind, "bytes": list(data)}))
                assert status == 200 and name.decode() == expected
                assert get(json.dumps({"export": kind, "bytes": [1, 2, 3]}))[0] == 400
        if test_pack:
            (here / "PlanetPhase-offline-data.zip").symlink_to(test_pack)
            with local(here) as get:
                assert health("mars")["offline_pack"] == "PlanetPhase-offline-data.zip"
            with local(here) as get:
                assert health("mars")["cache"]["max_zoom"] == 6
        print("Reset, persistence, all map routes, exports and offline data passed", flush=True)


def check_packages():
    with ZipFile(ADD) as z:
        assert not z.testzip() and not any("wac" in name.lower() for name in z.namelist())
    hashes = []
    for os in ("windows-x64", "macos-arm64"):
        path = build.package_path(os)
        assert (
            sha256(path.read_bytes()).hexdigest()
            == path.with_suffix(".zip.sha256").read_text().split()[0]
        )
        with ZipFile(path) as z:
            assert not z.testzip()
            assert all(
                "wac" not in k.lower()
                and "/MoonData/" not in k
                and not k.endswith((".dll", ".lmap", ".py"))
                for k in z.namelist()
            )
            hashes.append(
                {
                    k: sha256(z.read(k)).digest()
                    for k in z.namelist()
                    if "/MapData/" in k or "/Interface/" in k
                }
            )
            for key, digest in json.loads((WORK / "resource-hashes.json").read_text()).items():
                assert hashes[-1]["PlanetPhase/Interface/" + key].hex() == digest
            meta = json.loads(z.read("PlanetPhase/Interface/metadata.json"))
            assert all(m["health"]["version"] == build.VERSION for m in meta.values())
            assert f'id="map-version">{build.VERSION}</span>' in z.read("PlanetPhase/Interface/index.html").decode()
            if os == "windows-x64":
                exe = z.read("PlanetPhase/PlanetPhase.exe")
                major, minor, patch = map(int, build.VERSION.split("."))
                fixed = struct.pack("<II", (major << 16) | minor, patch << 16)
                assert struct.pack("<II", 0xFEEF04BD, 0x10000) + fixed * 2 in exe
                assert exe.count((build.VERSION + "\0").encode("utf-16le")) >= 2
                assert z.read("PlanetPhase/PlanetPhase.exe") == (WORK / "PlanetPhase.exe").read_bytes()
                info = subprocess.check_output(
                    ["llvm-readobj", "--file-headers", "--coff-imports", WORK / "PlanetPhase.exe"],
                    env=build.env,
                    text=True,
                )
                assert "IMAGE_FILE_MACHINE_AMD64" in info and "python" not in info.lower()
                assert "PlanetPhase/notices/webview2-LICENSE.txt" in z.namelist()
        print(os, path.stat().st_size, flush=True)
    assert hashes[0] == hashes[1] and len(hashes[0]) == 51
    with tempfile.TemporaryDirectory(dir=WORK, prefix="月球 地图 ") as tmp:
        subprocess.run(["ditto", "-x", "-k", path, tmp], check=True)
        folder = Path(tmp) / "PlanetPhase"
        app = folder / "PlanetPhase.app"
        info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
        assert info["CFBundleVersion"] == info["CFBundleShortVersionString"] == build.VERSION
        assert info["LSMinimumSystemVersion"] == build.lib.MACOS_MIN
        binary = app / "Contents/MacOS/PlanetPhase"
        assert subprocess.check_output(["lipo", "-archs", binary], text=True).strip() == "arm64"
        subprocess.run(["codesign", "--verify", "--strict", app], check=True)

        def run(args, count):
            r = subprocess.run(args, cwd=folder, timeout=70, stderr=subprocess.PIPE, text=True)
            assert (
                r.returncode == 0
                and r.stderr.count(" OK") == count
                and "HTTP 4" not in r.stderr
                and "HTTP 5" not in r.stderr
            ), r.stderr[-1300:]
            print(count, "WKWebView checks passed", flush=True)

        exe = app / "Contents/MacOS/PlanetPhase"
        run([exe, "--smoke-test"], 7)
        (folder / ADD.name).write_bytes(b"bad")
        with local(folder) as get:
            assert b"data-moon-preview" in get("/preview")[2]
            assert json.loads(get("/api/map/mars/health")[2])["offline_error"]
        (folder / ADD.name).unlink()
        (folder / ADD.name).symlink_to(ADD)
        run([exe, "--smoke-test"], 9)
        run([WORK / "test", "--verify-exports"], 9)
        assert json.loads((folder / "mars-feature-tags.json").read_text())["version"] == 4
        with Image.open(next(folder.glob("mars-map-*.png"))) as img:
            assert img.width > 640 and img.height > 540
            img.load()
            assert max(x - y for y, x in img.convert("RGB").getextrema()) > 100
            print("Decoded exported window map", img.size, flush=True)


def capture(pw, cpp, full, root):
    out = root / ("cpp" if cpp else "original") / ("full" if full else "basic")
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=WORK) as tmp:
        install = Path(tmp) / "PlanetPhase"
        if cpp:
            with ZipFile(WINDOWS_ZIP) as z:
                z.extractall(tmp)
        else:
            app = install / "resources/app"
            (app / "desktop").mkdir(parents=True)
            shutil.copyfile(ROOT / "desktop/worker.py", app / "desktop/worker.py")
            (app / "src").symlink_to(ROOT / "src")
            (app / "web").symlink_to(ROOT / "web")
            _, grids = build.stage_maps(Path(tmp))
            staged = Path(tmp) / "stage"
            (staged / "resources/app/data").rename(app / "data")
            grids.rename(install / "MapData")
            shutil.copyfile(build.common / "MapData/de440s.bsp", install / "MapData/de440s.bsp")
        if full:
            shutil.copyfile(ADD, install / ADD.name)
        with (local if cpp else desktop)(install) as get:
            if cpp:
                check_workflow(pw, get, full)
            if full:
                for key in ("moon", "mercury", "venus", "mars"):
                    for mode in ("", "?preview=1"):
                        name = key + ("-preview" if mode else "") + ".catalogue"
                        (out / name).write_bytes(get("/api/map/" + key + "/features" + mode)[2])
                (out / "sky.data").write_bytes(
                    get("/api/sky?when=2026-12-01T00:00Z&lat=39.9&lon=116.4")[2]
                )
            record(pw, get, out, cpp, full)


def check_workflow(pw, get, full):
    """Run the unchanged original desktop smoke suite against the C++ bridge."""
    browser = pw.chromium.launch(headless=True, args=["--enable-unsafe-swiftshader"])
    try:
        page = browser.new_page(viewport={"width": 1344, "height": 850})
        level = "lite-lowres-moon-de440s" if full else "lite-lowres-de440s"
        script = (ROOT / "desktop/tauri/src/smoke.js").read_text()
        page.add_init_script(script=script + f"\nverifyPlanetPhase('{level}');")
        report = {}

        def route_request(route):
            request = route.request
            u = urlsplit(request.url)
            if u.netloc != "atlas.localhost":
                route.abort()
                return
            target = u.path + ("?" + u.query if u.query else "")
            if request.method == "POST":
                assert request.headers["x-planetphase"] == "1"
                payload = request.post_data_buffer
                if u.path == "/_desktop/smoke":
                    report.update(json.loads(payload))
                    route.fulfill(status=200, body="{}")
                    return
                if u.path == "/_desktop/source":
                    target = payload.decode()
                else:
                    assert u.path in ("/_desktop/png", "/_desktop/tags")
                    target = json.dumps(
                        {"export": u.path.split("/")[-1], "name": u.query, "bytes": list(payload)}
                    )
            status, mime, data = get(target)
            route.fulfill(
                status=status, content_type=mime, body=b"" if request.method == "HEAD" else data
            )

        page.route("**/*", route_request)
        with page.expect_response(lambda response: "/_desktop/smoke" in response.url, timeout=95000):
            page.goto(ORIGIN + "/preview")
        assert report.get("ok"), report
        print("Original desktop workflow passed", level, flush=True)
    finally:
        browser.close()


def record(pw, get, out, cpp, full):
    browser = pw.chromium.launch(headless=True, args=["--enable-unsafe-swiftshader"])
    page = browser.new_page(viewport={"width": 1344, "height": 850})
    page.set_default_timeout(12500)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    if not cpp:
        page.add_init_script(path=str(ROOT / "desktop/tauri/src/bridge.js"))

    def respond(route):
        u = urlsplit(route.request.url)
        if u.netloc != "atlas.localhost":
            route.abort()
            return
        req = u.path + ("?" + u.query if u.query else "")
        status, mime, b = get(req)
        if status >= 400:
            errors.append((req, status, b[:120].decode("utf8", errors="replace")))
        route.fulfill(status=status, content_type=mime, body=b)

    page.route("**/*", respond)

    def shot(name):
        if name.endswith("-observe"):
            page.wait_for_function(
                "PlanetMap.state.observation.report && document.getElementById('fact-elevation').textContent!=='—'"
            )
        if name == "moon-globe":
            page.wait_for_function(
                "PlanetMap.state.basemap==='lunar' && !!PlanetMap.state.source.pixels && !PlanetMap.state.source.pending"
            )
        if name.endswith("-mercator"):
            page.wait_for_function(
                "PlanetMap.state.projection==='mercator' && PlanetMap.state.projected.canvas != null"
            )
            rect = page.locator("#map-canvas").bounding_box()
            assert rect and rect["width"] > rect["height"] * 1.25
        page.wait_for_timeout(1100 if name in {"sky-focus", "sky-pair"} else 480)
        if name == "overview":
            assert page.locator("#moon-entry").get_attribute("aria-disabled") == (
                None if full else "true"
            )
            assert bool(page.locator("#moon-entry").get_attribute("href")) == full
        page.screenshot(path=out / (name + ".png"))
        elements = page.evaluate(
            """() => [...document.querySelectorAll('button, input, select, output, a, canvas, [role=button], [id],.sky-thumb, .phase-card')].filter(e=>e.checkVisibility()&&e.getBoundingClientRect().width&&e.getBoundingClientRect().height).map(e=>{let b=e.getBoundingClientRect();return {id:e.id||e.dataset.action||e.dataset.planet||e.className,label:e.getAttribute('aria-label')||e.title||e.innerText?.slice(0,26)||'',value:e.value,active:e.getAttribute('aria-pressed'),expanded:e.getAttribute('aria-expanded'),selected:e.getAttribute('aria-selected'),checked:e.checked,disabled:!!e.disabled||e.getAttribute('aria-disabled')==='true',box:[b.x,b.y,b.width,b.height].map(Math.round)}})"""
        )
        (out / (name + ".json")).write_text(json.dumps(elements, ensure_ascii=False, indent=1))
        print(out.name, name, len(elements), flush=True)

    date = "when=2026-12-01T08%3A00&tz=8"

    def go(path):
        page.goto(ORIGIN + path + date)
        page.wait_for_timeout(880)
        page.wait_for_function("!!window.planetsDesktop")
        if "preview#" in path:
            page.wait_for_function(
                "document.querySelectorAll('.phase-card:not([aria-busy]) .phase-map[href]').length>=3"
            )

    go("/preview#")
    shot("overview")
    if not full:
        browser.close()
        assert not errors, errors[:4]
        return
    page.click("#preview-sky")
    page.wait_for_selector("[data-sky-thumb=moon]")
    assert page.input_value("#sky-mini-orientation") == "zenith"
    shot("sky")
    page.click("[data-sky-thumb=moon]")
    shot("sky-card")
    page.click("#sky-focus")
    shot("sky-focus")
    page.click("#sky-pair")
    shot("sky-pair")
    for body in ["moon", "mercury", "venus", "mars"]:
        go("/" + body + "#p=observe&")
        shot(body + "-observe")
        if body == "moon":
            page.click("#planet-info-toggle")
            shot("extra")
            page.click("#planet-info-toggle")
            page.click("#tab-settings")
            shot("settings")
            page.click("#tab-selection")
        page.select_option("#projection", "globe")
        shot(body + "-globe")
        if body == "mars":
            for selector, name in [
                ("#map-label-options-toggle", "annotations"),
                ("#measure-options", "measure"),
                ("#tag-open", "tags"),
            ]:
                page.click(selector)
                shot(name)
                page.click(selector)
            page.click("#map-measure")
            area = page.locator("#map-canvas").bounding_box()
            x, y = area["x"] + area["width"] / 2, area["y"] + area["height"] / 2
            for circle in (False, True):
                if circle:
                    # Clear the line so its endpoint is not grabbed when starting the circle.
                    page.click("#map-measure")
                    page.click("#map-measure")
                    page.keyboard.down("Shift")
                page.mouse.move(x - 40, y - 18)
                with page.expect_response(lambda r: "/profile?" in r.url) as pending:
                    page.mouse.down()
                    page.mouse.move(x + 86, y + 62, steps=5)
                    page.mouse.up()
                if circle:
                    page.keyboard.up("Shift")
                profile = pending.value.json()
                assert profile["kind"] == ("circle" if circle else "line") and len(
                    profile["heights_km"]
                ) == (160 if circle else 192)
                (out / ("profile-" + profile["kind"] + ".data")).write_text(json.dumps(profile))
                page.wait_for_function("!document.getElementById('profile-save').disabled")
                shot("profile-" + profile["kind"])
            page.click("#map-measure")
        page.set_viewport_size({"width": 1600, "height": 820})
        page.select_option("#projection", "mercator")
        shot(body + "-mercator")
        page.set_viewport_size({"width": 1344, "height": 850})
        if body == "mars":
            go("/mars#p=globe&glon=-133.8&glat=18.65&sel=4453&gz=3&")
            shot("selected")
    browser.close()
    assert not errors, errors[:4]


def check_ui():
    with tempfile.TemporaryDirectory(dir=WORK) as tmp:
        folder = Path(tmp)
        with sync_playwright() as pw:
            for cpp in (True, False):
                for full in (False, True):
                    capture(pw, cpp, full, folder)
        old = folder / "original/full"
        current = folder / "cpp/full"
        catalogs = list(old.glob("*.catalogue"))
        assert len(catalogs) == 8
        for src in catalogs:
            a, b = [json.loads(p.read_bytes()) for p in (src, current / src.name)]
            for obj in (a, b):
                obj.pop("mtime", None)
            assert a == b, src.name
        sky, other = [json.loads((p / "sky.data").read_bytes())["bodies"] for p in (old, current)]
        assert len(sky) == 9 and sky.keys() == other.keys()
        for body, row in sky.items():
            for field in (
                "distance_km",
                "altitude_deg",
                "azimuth_deg",
                "angular_diameter_arcsec",
                "illuminated",
            ):
                if field in row:
                    np.testing.assert_allclose(
                        row[field],
                        other[body][field],
                        rtol=0,
                        atol=1e-4 if field == "distance_km" else 1e-7,
                    )
        print("Full and preview catalogues plus nine sky positions passed", flush=True)
        count, elements = 0, 0
        for fp in sorted((folder / "original").rglob("*.json")):
            out = folder / "cpp" / fp.relative_to(folder / "original")
            a, b = [json.loads(f.read_text()) for f in [fp, out]]
            count += 1
            elements += len(a)
            assert len(a) == len(b), fp.name
            for x, y in zip(a, b):
                for key in (
                    "id",
                    "active",
                    "checked",
                    "selected",
                    "disabled",
                    "expanded",
                    "value",
                    "box",
                ):
                    assert x.get(key) == y.get(key), (fp.name, key, x["id"], x.get(key), y.get(key))
                if x["id"].startswith("mi-"):
                    assert x["label"] == y["label"], (fp.name, x, y)
            if fp.stem.endswith("-mercator"):
                canvas = next(row for row in b if row["id"] == "map-canvas")
                assert canvas["box"][2:] == [1068, 784]
        assert count == 26
        for kind in ("line", "circle"):
            a, b = [
                json.loads((folder / name / "full" / ("profile-" + kind + ".data")).read_text())
                for name in ("original", "cpp")
            ]
            for k in ("distance_km", "heights_km"):
                np.testing.assert_allclose(a[k], b[k], atol=1e-5)
        print("UI passed", count, "states", elements, "visible elements, both profiles", flush=True)


if __name__ == "__main__":
    check_packages()
    check_sources(ROOT / "dist/PlanetPhase-offline-data.zip" if "--hd" in sys.argv else None)
    check_ui()
