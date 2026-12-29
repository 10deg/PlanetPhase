"""Produce the static Pages directory and portable HTML from one copy of the UI."""
import argparse
from base64 import b64encode
from datetime import date, timedelta
import gzip
from hashlib import sha256
import html
from io import BytesIO
import json
from pathlib import Path
import re
import shutil
import struct

from PIL import Image
from compile import BUILD, HERE, ROOT, compile_core

UI = ROOT / "web/map"
DIST = ROOT / "dist"
WEB = DIST / "PlanetPhase-Pages"
PORTABLE = DIST / "PlanetPhase-offline.html"
PAGES_VERSION = "1.1.3"
MOON = "PlanetPhase-moon-map.zip"
MOON_RELEASE = DIST / "v1.1.0"
MAC = DIST / "PlanetPhase-macos-arm64-cpp"
SCRIPTS = re.compile(r'<script src="/static/([^"]+\.js)"></script>')


def encode(b):
    return b64encode(b).decode("ascii")


def packed(data):
    return gzip.compress(data, 6, mtime=0)


def digest(data):
    return sha256(data).hexdigest()[:16]


def check_moon_package():
    # Local desktop builds emit a per-file digest. The published release
    # provides the same digest in the combined SHA256SUMS file.
    path = MOON_RELEASE / MOON
    checksums = MOON_RELEASE / (MOON + ".sha256")
    if not checksums.is_file():
        checksums = MOON_RELEASE / "SHA256SUMS"
    expected = [fields[0] for line in checksums.read_text(encoding="utf-8").splitlines()
                if len(fields := line.split()) == 2 and fields[1].lstrip("*") == MOON]
    if expected != [sha256(path.read_bytes()).hexdigest()]:
        raise ValueError("Unexpected lunar package")
    return path


def resources(source):
    items = [source / "Interface/metadata.json"]
    for folder in ("MapData", "Tiles"):
        items.extend(sorted(p for p in (source / folder).iterdir()
                            if p.is_file() and p.suffix in (".webp", ".json", ".bsp", ".bin", ".phz", ".png", ".jpg")))
    if not all((source / p).is_file() for p in ("MapData/de440s.bsp", "MapData/moon-addon.json",
                                                 "MapData/eop.bin", "Tiles/moon-0-1-0.webp")):
        raise ValueError("Pass the directory containing the lightweight desktop resources")
    if any("wac" in p.name.lower() or "near" in p.name.lower() or "far" in p.name.lower() for p in items):
        raise ValueError("Only include the continuous lunar map")
    return {p.relative_to(source).as_posix(): p for p in items}


def bundle(items):
    index = json.dumps([(name, p.stat().st_size) for name,p in items.items()],
                       separators=(",", ":")).encode()
    return struct.pack("<I",len(index)) + index + b"".join(p.read_bytes() for p in items.values())


def split_kernel(path):
    """Copy entire Chebyshev records. Neighbouring periods overlap for moon age and rise/set."""
    from jplephem.calendar import compute_julian_date
    from jplephem.excerpter import write_excerpt
    from jplephem.spk import SPK
    chunks = {}
    with SPK.open(str(path)) as original:
        start = max(s.start_jd for s in original.segments)
        end = min(s.end_jd for s in original.segments)
        # Match the outer-planet and trailing UTC margins in Ephemeris.
        epoch = date(2000, 1, 1)
        first = epoch + timedelta(days=round(start - 2451544.5 + .25))
        last = epoch + timedelta(days=round(end - 2451544.5 - .05) - 1)
        for year in range(first.year // 5 * 5, last.year + 1, 5):
            lo = max(start, compute_julian_date(year,1,1) - 42)
            hi = min(end, compute_julian_date(year+5,1,1) + 6)
            out = BytesIO()
            write_excerpt(original, out, lo, hi, original.daf.summaries())
            chunks['spk'+str(year)] = packed(out.getvalue())
    return chunks, dict(start=first.isoformat(), end=last.isoformat(), periods=list(chunks))


def group(name):
    if name.endswith(('-schematic.png', 'jupiter-pia07782.jpg')):
        return 'sky'
    if name.startswith('Interface/') or name in (
            'MapData/moon-addon.json', 'MapData/eop.bin', 'MapData/landmarks.json',
            'MapData/venus_dem_low.phz', 'MapData/venus_dem_low_filled.phz',
            'MapData/moon_dem_low.phz', 'MapData/mars_dem_low.phz'):
        return 'phase'
    if re.fullmatch(r'Tiles/(moon|mercury|mars_synthetic)-0-[01]-0\.webp', name):
        return 'phase'
    if name == 'MapData/prominence.json':
        return 'labels'
    return re.split('[_-]',Path(name).name)[0]


def describe(content):
    return {k:dict(name=k+'-'+digest(data)+'.bin', size=len(data), sha=sha256(data).hexdigest())
            for k,data in content.items()}


def assemble(content, notices, spk, standalone):
    shell = (UI / "index.html").read_text()
    shell, count = re.subn(r'(id="map-version">)[^<]+(</span>)',
                           lambda m: m[1] + PAGES_VERSION + m[2], shell)
    if count != 1:
        raise ValueError("Expected one version label in the shared UI")
    icon = 'data:image/svg+xml;base64,' + encode((UI / "favicon.svg").read_bytes())
    shell = shell.replace('/favicon.svg?v=orbit', icon)
    shell = re.sub(r'<link rel="stylesheet" href="/static/([^"]+\.css)">',
                   lambda m: '<style>\n' + (UI / m[1]).read_text() + '\n</style>', shell)
    if not standalone:
        shell = shell.replace('</head>', '<link rel="manifest" href="./manifest.webmanifest">\n'
                              '<meta name="theme-color" content="#080808"></head>')
    shell = shell.replace('<body>', '<body class="pp-starting">')
    shell = shell.replace('<h2>离线数据</h2>',
                          '<h2>离线数据<button id="pp-manage" class="mini" type="button">月面地图补充包</button></h2>')
    js = '\n;\n'.join((UI / name).read_text() for name in SCRIPTS.findall(shell))
    assert 'window.PlanetMap =' in js and 'id="pp-manage"' in shell
    shell = SCRIPTS.sub('',shell)
    worker = (BUILD / 'core.js').read_text() + '\n;\n' + (HERE / 'worker.js').read_text()
    bridge = (HERE / 'assets.js').read_text() + '\n' + (HERE / 'bridge.js').read_text()
    config = json.dumps(dict(files=describe(content), version=PAGES_VERSION, spk=spk,
                             moonSize=(MOON_RELEASE / MOON).stat().st_size))
    scripts = [
        (HERE / 'extension.html').read_text(),
        '<template id="pp-notices"><pre>' + html.escape(notices) + '</pre></template>',
        '<script id="pp-worker" type="text/plain">' + worker + '</script>',
    ]
    if standalone:
        for key, data in content.items():
            scripts.append('<script id="pp-' + key + '" type="application/octet-stream">' +
                           encode(data) + '</script>')
    # All shared scripts keep their native scopes. Restrict URL and fetch
    # adaptation to the application instead of overriding window globals.
    assert '</script' not in (worker+bridge+js).lower()
    scripts.append('<script>\n' + bridge + '\nlaunchPages(function(fetch,location,history){\n' +
                   js + '\n},' + config + ');\n</script>')
    return shell.replace('</body>', '\n'.join(scripts) + '\n</body>').encode()


def build(source, notice, portable=True):
    moon = check_moon_package()
    readme = (HERE / 'README.md').read_bytes()
    if readme.splitlines()[0] != ('# PlanetPhase Pages ' + PAGES_VERSION).encode():
        raise ValueError("Pages README and build version do not match")
    WEB.mkdir(parents=True, exist_ok=True)
    notices = (notice.read_text() + '\n\nPicoSHA2\n' + (BUILD/'picosha2.h').read_text().split('*/')[0]
               + '\n\nstb_image\n' + (BUILD/'stb_image.h').read_text().split('ALTERNATIVE A')[-1]
               + '\n\nSQLite 3.50.4 · Public domain\n')
    items = resources(source)
    kernel = items.pop('MapData/de440s.bsp')
    periods, spk = split_kernel(kernel)
    spk['moonZoom'] = json.loads(items['Interface/metadata.json'].read_text())['detailed']['health']['cache']['max_zoom']
    groups = {}
    for name,path in items.items():
        groups.setdefault(group(name), {})[name] = path
    assert set(groups) == {'phase','moon','mercury','mars','venus','sky','labels'}
    common = {'wasm':packed((BUILD/'core.wasm').read_bytes())}
    common.update({k:packed(bundle(v)) for k,v in groups.items()})
    content = {**common, **periods}
    assets = {f['name']:content[k] for k,f in describe(content).items()}
    assets['index.html'] = assemble(content, notices, spk, False)
    icons = []
    with Image.open(ROOT / 'desktop/tauri/icons/icon.png') as icon:
        for size in (192,512):
            out = BytesIO()
            icon.resize((size,size),Image.Resampling.LANCZOS).save(out,format="PNG")
            name = 'icon-%d.png'%size
            assets[name] = out.getvalue()
            icons.append({'src':'./'+name,'sizes':'%dx%d'%(size,size),'type':'image/png'})
    assets['manifest.webmanifest'] = json.dumps({
        'name':'PlanetPhase · 行星地图', 'short_name':'PlanetPhase','lang':'zh-CN',
        'start_url':'./', 'scope':'./', 'display':'standalone','theme_color':'#080808',
        'background_color':'#080808','icons':icons}, ensure_ascii=False, indent=2).encode()
    version = PAGES_VERSION + '-' + digest(b''.join(assets.values()))
    hashes = {k:sha256(v).hexdigest() for k,v in assets.items()}
    sw = (HERE/'sw.js').read_text().replace('__VERSION__',version).replace('__FILES__',json.dumps(hashes))
    assets['sw.js'] = sw.encode()
    assets['.nojekyll'] = b''
    for name,b in assets.items():
        (WEB/name).write_bytes(b)
    for path in WEB.glob('*.bin'):
        if re.fullmatch(r'(data|spk\d{4}|wasm|phase|moon|mercury|mars|venus|labels|sky)-[a-f0-9]{16}\.bin',
                        path.name) and path.name not in assets:
            path.unlink()
    # GitHub renders the usage guide on the deployment branch. It is not
    # part of the application shell and needs no offline download.
    (WEB/'README.md').write_bytes(readme)
    if not (WEB / MOON).exists() or sha256((WEB/MOON).read_bytes()).digest() != sha256(moon.read_bytes()).digest():
        shutil.copyfile(moon,WEB/MOON)
    print('Pages',WEB,'version',version)
    print('Base %.2f MiB, gzip %.2f MiB, moon +%.2f MiB' % (
        sum(map(len,assets.values()))/2**20,
        sum(len(b) if k.endswith('.bin') else len(packed(b)) for k,b in assets.items())/2**20,
        moon.stat().st_size/2**20))
    if portable:
        single = {**common, 'spk':packed(kernel.read_bytes())}
        PORTABLE.write_bytes(assemble(single, notices, dict(spk, periods=['spk']), True))
        print(PORTABLE, '%.2f MiB' % (PORTABLE.stat().st_size/2**20))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--resources',type=Path,default=MAC/'PlanetPhase.app/Contents/Resources')
    parser.add_argument('--notice',type=Path,default=MAC/'Data/NOTICE.txt')
    parser.add_argument('--reuse-core',action='store_true')
    parser.add_argument('--site-only',action='store_true')
    args = parser.parse_args()
    if not args.reuse_core:
        compile_core()
    build(args.resources,args.notice,not args.site_only)
