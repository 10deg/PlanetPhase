"""Local acceptance tests. Only temporary browser profiles are used."""
import argparse
from contextlib import contextmanager
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright
from package import PAGES_VERSION

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
PACK = ROOT / "dist/PlanetPhase-Pages/PlanetPhase-moon-map.zip"
SINGLE = (ROOT / "dist/PlanetPhase-offline.html").as_uri()
DATE = "#/preview?when=2026-12-17T18%3A00&tz=8&observer-lat=39.9&observer-lon=116.4"


@contextmanager
def static_server():
    proc = subprocess.Popen([sys.executable, "-B", str(HERE/"serve.py"), "0"], stdout=subprocess.PIPE,
                            text=True)
    try:
        url = proc.stdout.readline().strip()
        assert url.startswith("http://127.0.0.1:"), url
        yield url
    finally:
        proc.terminate()
        proc.wait(timeout=6)


def tab(context):
    p = context.new_page()
    errors = []
    p.on("pageerror", lambda e: errors.append(str(e)))
    p.set_default_timeout(20000)
    return p, errors


def overview(p, moon, version=PAGES_VERSION):
    p.wait_for_function("""enabled => window.PlanetMap?.moon.enabled===enabled &&
        document.querySelectorAll('.phase-card:not([aria-busy]) .phase-map[href]').length===(enabled?4:3)
        && [...document.querySelectorAll('.phase-percent')].every(e=>e.textContent.endsWith('%'))""",
                        arg=moon)
    assert p.locator("#map-version").inner_text() == version
    assert p.locator("#moon-entry").get_attribute("aria-disabled") == (None if moon else "true")
    assert p.locator(".phase-percent").count() == 4


def check_disc_focus(p):
    for body in ("moon", "mercury", "venus", "mars"):
        card = p.locator("[data-preview-body=" + body + "]")
        canvas = card.locator(".phase-disc canvas")
        color = card.evaluate("c => getComputedStyle(c).borderTopColor")
        canvas.click()
        assert card.evaluate("c => getComputedStyle(c).borderTopColor") == color
        assert canvas.evaluate("c => c === document.activeElement && getComputedStyle(c).outlineStyle === 'none'")
    p.keyboard.press("Tab")
    p.keyboard.press("Shift+Tab")
    assert canvas.evaluate("c => c === document.activeElement && getComputedStyle(c).outlineStyle !== 'none'")
    canvas.click()
    assert canvas.evaluate("c => getComputedStyle(c).outlineStyle === 'none'")


def wait_map(p, planet, version=PAGES_VERSION):
    p.wait_for_function("""name => {
      const s = window.PlanetMap?.state;
      return s?.planet===name && s.health?.body===name && s.features.length &&
          !s.featuresRequest && s.observation.report?.events && !s.tileFailed.size &&
          !s.observation.request && !s.source.pending && !s.changingSource;
    }""", arg=planet)
    assert p.locator("#map-version").inner_text() == version
    assert p.locator("#data-service").text_content().split()[-1] == version


def check_phone_time(p):
    p.wait_for_selector("#when-display")
    assert p.locator("#when-display").inner_text() == p.input_value("#when").replace("T"," ")
    assert p.evaluate("""() => {
        const box = s => document.querySelector(s).getBoundingClientRect();
        const date = box('#when'), zone = box('#tz'), nudges = box('#light-nudges');
        const close = (a,b) => Math.abs(a-b) < 1;
        const buttons = [...document.querySelectorAll('#light-nudges button')];
        return close(date.top,zone.top) && close(date.bottom,zone.bottom) &&
            close(zone.left,box('#observer-height').left) &&
            close(date.right,box('#observer-lon').right) &&
            date.right < zone.left && zone.bottom < nudges.top &&
            document.elementFromPoint(date.x+4,date.y+8).id === 'when' &&
            buttons.every(b => {
                const r = b.getBoundingClientRect();
                return r.width >= 32 && r.height >= 32 && b.scrollWidth <= b.clientWidth+1 &&
                    b.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2));
            });
    }""")


def check_phone(pw, url):
    with TemporaryDirectory() as profile:
        ctx = pw.chromium.launch_persistent_context(
            profile, headless=True, is_mobile=True, has_touch=True, device_scale_factor=2,
            viewport={"width":390,"height":844}, args=["--enable-unsafe-swiftshader"])
        try:
            p, errors = tab(ctx)
            p.goto(url + DATE)
            overview(p, False)
            length = p.evaluate("history.length")
            p.tap('[data-nudge="+60"]')
            p.select_option("#preview-orientation", "zenith")
            assert p.url == url and p.evaluate("history.length") == length
            p.reload()
            overview(p, False)
            assert p.input_value("#when") == "2026-12-17T19:00"
            assert p.input_value("#preview-orientation") == "zenith"
            p.fill("#tz", "+05:30")
            p.fill("#when", "2026-12-31T23:59")
            p.tap('[data-nudge="+1"]')
            assert p.locator("#when-display").inner_text() == "2027-01-01 00:00"
            for width, height in [(320,568), (360,740), (375,667), (390,844), (430,932)]:
                p.set_viewport_size({"width":width,"height":height})
                toggle = p.locator("#preview-observer")
                if toggle.is_visible() and toggle.get_attribute("aria-expanded") == "false":
                    toggle.tap()
                p.wait_for_function("""() => {
                    const box = s => document.querySelector(s).getBoundingClientRect();
                    return box('#map-observer').bottom <= box('.preview-head').top &&
                        box('.preview-head').bottom <= box('#preview-grid').top &&
                        ['.planet-nav','#map-observer','#light-nudges','.preview-head'].every(s => {
                            const el = document.querySelector(s);
                            return el.scrollWidth <= el.clientWidth + 1;
                        });
                }""")
                check_phone_time(p)
                if toggle.is_visible():
                    toggle.tap()
            p.tap("[data-preview-body=mars] .phase-map")
            wait_map(p, "mars")
            p.tap("#time-summary")
            check_phone_time(p)
            p.tap('[data-nudge="-60"]')
            assert p.locator("#time-summary").inner_text() == "2026-12-31 23:00"
            p.tap("#map-left-divider")
            p.tap("#zoom-in")
            p.tap("#zoom-out")
            assert p.url == url + "#/mars" and p.evaluate("history.length") == length + 1
            p.tap("#map-header-grip")
            assert not p.is_visible("#map-header")
            for width, height in [(844,390), (375,667)]:
                p.set_viewport_size({"width":width,"height":height})
                p.wait_for_selector("body > .planet-nav #preview-entry")
                assert p.locator(".planet-nav").count() == 1
            p.tap("[data-planet=venus]")
            wait_map(p, "venus")
            p.tap("#preview-entry")
            overview(p, False)
            assert p.url == url
            p.go_back()
            wait_map(p, "venus")
            assert not errors, errors
        finally:
            ctx.close()
    print("Phone controls, map navigation, short URLs and reload passed", flush=True)


def choose(p, selector, file):
    with p.expect_file_chooser() as dialog:
        p.click(selector)
    dialog.value.set_files(file)


def download(p, selector):
    with p.expect_download(timeout=36000) as event:
        p.click(selector)
    item = event.value
    assert not item.failure(), item.failure()
    payload = item.path().read_bytes()
    if selector == "#tag-export":
        assert json.loads(payload)["version"] == 4
        return item.path()
    assert payload.startswith(b"\x89PNG\r\n\x1a\n") and len(payload)>2000


def check_detail(p):
    p.click("#moon-entry")
    wait_map(p, "moon")
    assert p.evaluate("PlanetMap.state.features.length") == 10612
    p.wait_for_function("PlanetMap.state.elevation.dem?.width===4096")
    p.fill("#search-input", "柏拉图")
    assert "柏拉图" in p.locator(".search-result").first.inner_text()
    p.fill("#search-input", "Copernicus")
    p.locator(".search-result").first.click()
    p.wait_for_function("PlanetMap.state.selected?.id==='1296' && !PlanetMap.state.interacting")
    p.click("#selection-info .tag-editor > button")
    p.click("#tag-open")
    p.fill("#tag-group-name", "下弦月")
    p.click("#tag-save")
    path = download(p, "#tag-export")
    assert "下弦月" in path.read_text()
    p.set_input_files("#tag-file", path)
    p.click("#tag-merge")
    p.click("#tag-open")
    p.select_option("#projection", "globe")
    p.wait_for_function("""PlanetMap.state.basemap==='lunar' && PlanetMap.state.source.pixels &&
                          !PlanetMap.state.source.pending && !PlanetMap.state.tileFailed.size""")
    p.click("#preview-entry")
    overview(p, True)
    p.go_back()
    p.wait_for_function("PlanetMap.state.projection==='globe' && location.hash==='#/moon'")
    p.go_forward()
    overview(p, True)
    print("Lunar DEM, continuous atlas, search, tags and history passed", flush=True)


def maps_and_tools(p):
    p.click("#preview-sky")
    p.wait_for_selector("[data-sky-thumb=moon]")
    assert p.input_value("#sky-mini-orientation") == "zenith"
    p.click("[data-sky-thumb=mars]")
    p.click("#sky-callout .phase-map")
    wait_map(p,"mars")
    for body in ("mercury", "venus", "moon", "mars"):
        p.click("[data-planet="+body+"]")
        wait_map(p,body)
        for projection in ("equirect","globe","mercator"):
            p.select_option("#projection",projection)
            p.wait_for_function("v=>PlanetMap.state.projection===v",arg=projection)
        bounds = p.locator("#map-canvas").bounding_box()
        assert bounds["width"] > bounds["height"] * 1.25, bounds
    p.select_option("#projection","globe")
    p.wait_for_function("PlanetMap.state.source.pixels && !PlanetMap.state.source.pending")
    p.click("#map-measure")
    for circle in (False,True):
        bounds = p.locator("#map-canvas").bounding_box()
        x, y = (bounds[a]+bounds[b]/2 for a,b in [("x","width"),("y","height")])
        if circle:
            p.click("#map-measure")
            p.click("#map-measure")
            p.keyboard.down("Shift")
        p.mouse.move(x-42,y-17)
        p.mouse.down()
        p.mouse.move(x+85,y+61,steps=5)
        p.mouse.up()
        if circle:
            p.keyboard.up("Shift")
        p.wait_for_function("!document.getElementById('profile-save').disabled")
        p.click("#measure-options")
        download(p,"#profile-save")
        p.keyboard.press("Escape")
    p.click("#map-measure")
    download(p,"#export-map")
    print("Sky, four maps, projections, line/circle and PNG exports passed",flush=True)


def test_dates(p):
    for date in ("1976-12-27T00:00:00Z","2076-12-27T23:59:59Z"):
        count = p.workers[0].evaluate("""async date=>{
          const r=await getResource('/api/sky?when='+date);
          if (r.status!==200) throw Error(new TextDecoder().decode(r.bytes));
          return Object.keys(JSON.parse(new TextDecoder().decode(r.bytes)).bodies).length;
        }""",date)
        assert count==9


def test_sources(p,hd):
    def change(kind, path):
        choose(p,"#desktop-"+kind+"-import",path)
        p.wait_for_function("!PlanetMap.state.changingSource",timeout=180000)
        message = p.inner_text("#desktop-data-status")
        assert "已导入" in message, message
    p.click("[data-planet=venus]")
    wait_map(p,"venus")
    p.click("#tab-settings")
    kernel = ROOT / "kernels/de440s.bsp"
    change("spk",kernel if kernel.is_file() else ROOT/".cache/desktop-build/de440s.bsp")
    change("dem",ROOT/"kernels/Venus_Magellan_Topography_Global_4641m_v02.tif")
    p.reload()
    wait_map(p,"venus")
    assert p.evaluate("PlanetMap.state.health.ephemeris_kernel.custom && PlanetMap.state.health.dem.custom")
    p.click("#tab-settings")
    for op in ["spk","dem"]:
        p.click("#desktop-"+op+"-reset")
        p.wait_for_function("!PlanetMap.state.changingSource")
    if hd:
        change("pack",hd.resolve())
        p.reload()
        wait_map(p,"venus")
        assert p.evaluate("PlanetMap.state.health.cache.max_zoom===3")
        assert p.workers[0].evaluate("api('get','/api/map/mars/tile/6/12/10.jpg').status===200")
    print("Custom data import, persistence and resets passed",flush=True)


def run(pw, sources, hd):
    options = dict(headless=True, viewport={"width":1600,"height":820},
                   args=["--enable-unsafe-swiftshader"],accept_downloads=True)
    with TemporaryDirectory() as profile:
        with static_server() as url:
            check_phone(pw, url)
            ctx = pw.chromium.launch_persistent_context(profile,**options)
            p,errors = tab(ctx)
            network = []
            ctx.on("request",lambda req:network.append(urlsplit(req.url).path) if req.url.startswith("http") else None)
            p.goto(url+DATE)
            overview(p,False)
            check_disc_focus(p)
            assert not any(name.endswith(".zip") for name in network)
            p.wait_for_function("!!navigator.serviceWorker.controller")
            p.wait_for_function("document.getElementById('map-version').title==='基础数据已缓存，可离线打开'")
            assert p.locator(".phase-percent").first.inner_text()=="51.8%"
            test_dates(p)
            p.click("#moon-entry")
            with p.expect_navigation(wait_until="domcontentloaded",timeout=35000):
                p.click("#pp-download")
            overview(p,True)
            assert any(name.endswith(".zip") for name in network)
            assert not errors, errors
            ctx.close()
        # The HTTP server is no longer running. Use a freshly opened browser.
        ctx = pw.chromium.launch_persistent_context(profile,offline=True,**options)
        p,errors = tab(ctx)
        response = p.goto(url+DATE)
        assert response.from_service_worker and not p.evaluate("navigator.onLine")
        overview(p,True)
        check_detail(p)
        maps_and_tools(p)
        if sources or hd:
            test_sources(p,hd)
        p.click("#tab-settings")
        p.click("#pp-manage")
        with p.expect_navigation(wait_until="domcontentloaded"):
            p.click("#pp-remove")
        p.click("#preview-entry")
        overview(p,False)
        assert not errors,errors
        ctx.close()
        print("Cold offline startup and lunar pack removal passed",flush=True)
    with TemporaryDirectory() as profile:
        ctx = pw.chromium.launch_persistent_context(profile, offline=True, **options)
        p,errors = tab(ctx)
        p.goto(SINGLE+DATE)
        overview(p,False)
        assert p.locator("#map-version").get_attribute("title") == "单文件离线版"
        check_disc_focus(p)
        p.click("#moon-entry")
        choose(p,"#pp-import",{"name":PACK.name,"buffer":b"not a ZIP","mimeType":"application/zip"})
        p.wait_for_function("document.getElementById('pp-message').innerText.includes('未更改')")
        with p.expect_navigation(wait_until="domcontentloaded"):
            choose(p,"#pp-import",PACK)
        overview(p,True)
        p.click("#moon-entry")
        wait_map(p,"moon")
        p.reload()
        wait_map(p,"moon")
        assert not errors,errors
        ctx.close()
        print("Portable HTML, invalid ZIP, local lunar import and reopen passed",flush=True)


if __name__=="__main__":
    options = argparse.ArgumentParser()
    options.add_argument("--sources",action="store_true")
    options.add_argument("--hd",type=Path)
    args = options.parse_args()
    with sync_playwright() as pw:
        run(pw,args.sources,args.hd)
