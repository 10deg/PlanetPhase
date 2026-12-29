"""Generate shared map packs and the clipped ephemeris for desktop builds."""

from calendar import monthrange
from contextlib import closing
from datetime import date
import io
import json
from pathlib import Path
import shutil
import sqlite3
from zipfile import ZIP_DEFLATED, ZipFile

from .catalog import PLANETS, SCHEMATIC_TEXTURES
from .lunar_lite import LITE_MAPS, LunarLite
from .moon_addon import MOON_DIRECTORY, MOON_FILES, MOON_MANIFEST
from .offline import (
    JUPITER_FILE, LITE_DEM_WIDTH, LITE_DIRECTORY, LITE_TILE_ZOOM,
    SPK, SPK_SHA256, TEXTURE_FILES, data_files, lite_present, sha256,
)

ROOT = Path(__file__).resolve().parents[2]
FEATURES = [f"{key}_features.json" for key in PLANETS] + ["landmarks.json", "prominence.json"]


def lite_dem(source, target, width=LITE_DEM_WIDTH):
    """Reduce metre samples, never RGB bytes. Prefer measured heights over infill."""
    import numpy as np
    from PIL import Image
    from planetlib.dem import PackedDEM

    grid = PackedDEM(source, radius_km=1)
    if grid.width != 2 * grid.height or grid.width % width:
        raise ValueError(f"{source.name} 高程尺寸不匹配")
    step = grid.width // width
    shape = (width // 2, step, width, step)
    values = grid.values.reshape(shape)
    valid = values != 0
    measured = valid & ~grid.estimated.reshape(shape)
    use = np.where(measured.any(axis=(1, 3), keepdims=True), measured, valid)
    count = use.sum(axis=(1, 3))
    total = (values * use).sum(axis=(1, 3))
    height = np.rint(total / np.maximum(count, 1)).astype(np.uint16)
    filled = (count > 0) & ~measured.any(axis=(1, 3))
    pixels = np.stack((height >> 8, height & 255, filled), axis=-1).astype(np.uint8)
    Image.fromarray(pixels).save(target, optimize=True)


def lite_tiles(source, target, zoom=LITE_TILE_ZOOM, quality=74):
    """Re-encode only the requested pyramid levels in a new, read-only-at-runtime DB."""
    from PIL import Image

    if source.is_dir():
        # A legacy data ZIP may predate the lunar map. Use the same small
        # LROC mosaic as the web app, stored alongside the other textures.
        metadata = {"max_zoom": "0", "tile_size": "512", "source": PLANETS["moon"].color}
        rows = [(0, x, 0, (source / f"{x}.jpg").read_bytes()) for x in range(2)]
    else:
        with closing(sqlite3.connect(source.resolve().as_uri() + "?mode=ro", uri=True)) as src:
            metadata = dict(src.execute("SELECT key,value FROM metadata"))
            rows = src.execute("SELECT z,x,y,data FROM tiles WHERE z<=?", (zoom,)).fetchall()
    zoom = min(zoom, int(metadata["max_zoom"]))
    with closing(sqlite3.connect(target)) as db, db:
        db.execute("PRAGMA page_size=1024")
        db.execute("CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        db.execute("CREATE TABLE tiles (z INTEGER, x INTEGER, y INTEGER, data BLOB NOT NULL, "
                   "PRIMARY KEY(z,x,y)) WITHOUT ROWID")
        for z, x, y, blob in rows:
            out = io.BytesIO()
            with Image.open(io.BytesIO(blob)) as tile:
                if tile.size != (512, 512) or not (0 <= z <= zoom and 0 <= x < (2 << z) and 0 <= y < (1 << z)):
                    raise ValueError(f"{source.name} 瓦片尺寸或坐标错误")
                tile.save(out, "WEBP", quality=quality, method=5)
            db.execute("INSERT INTO tiles VALUES (?,?,?,?)", (z, x, y, out.getvalue()))
        count, = db.execute("SELECT COUNT(*) FROM tiles").fetchone()
        if zoom < 0 or count != sum(2 * 4**z for z in range(zoom + 1)):
            raise ValueError(f"{source.name} 轻量版瓦片不完整")
        metadata.update(max_zoom=str(zoom), tile_count=str(count), quality=str(quality), format="webp",
                        built_at=f"{metadata.get('built_at', '')}-lite-{zoom}-{quality}")
        db.executemany("INSERT INTO metadata VALUES (?,?)", metadata.items())


def lite_dates(center):
    """Inclusive UTC dates, using 28 February for a leap-day anniversary."""
    def anniversary(year):
        return date(year, center.month, min(center.day, monthrange(year, center.month)[1]))

    return anniversary(center.year - 50), anniversary(center.year + 50)


def stage_lite_ephemeris(source, destination, center):
    """Copy the original DE440s polynomial records for all bodies, including the sky view."""
    import numpy as np
    from jplephem.calendar import compute_julian_date
    from jplephem.excerpter import write_excerpt
    from jplephem.spk import SPK as Kernel
    from planetlib.spk import EphemerisKernel, MARGIN_DAYS, OUTER_MARGIN_DAYS

    if sha256(source) != SPK_SHA256:
        raise ValueError("裁切前需要完整的 DE440s，源文件 SHA-256 不匹配")
    first, last = lite_dates(center)
    start = compute_julian_date(first.year, first.month, first.day) - OUTER_MARGIN_DAYS
    end = compute_julian_date(last.year, last.month, last.day) + 1 + MARGIN_DAYS
    target = destination / Path(SPK).name
    with Kernel.open(str(source)) as original:
        if any(s.start_jd > start or s.end_jd < end for s in original.segments):
            raise ValueError("所选日期前后 50 年超出 DE440s 的覆盖范围")
        with target.open("x+b") as output:
            write_excerpt(original, output, start, end, original.daf.summaries())
        with Kernel.open(str(target)) as clipped:
            if clipped.pairs.keys() != original.pairs.keys():
                raise ValueError("裁切后的星历缺少天体")
            # Use two-part Julian dates as Astropy does. A single float loses
            # sub-second precision when the epoch of the first record changes.
            dates = np.linspace(start, end, 101)
            days = np.rint(dates)
            fractions = dates - days
            for pair in original.pairs:
                if not np.array_equal(original[pair].compute_and_differentiate(days, fractions),
                                      clipped[pair].compute_and_differentiate(days, fractions)):
                    raise ValueError(f"裁切后位置或速度不一致 {pair}")
    kernel = EphemerisKernel.open(target)
    if kernel.start.date() != first or kernel.last_date != last:
        raise ValueError("裁切后的星历可用日期不符合预期")
    print(f"DE440s · {first} 至 {last} UTC · {target.stat().st_size / 1024**2:.2f} MiB", flush=True)


def stage_moon_preview(source, target):
    """Keep the two existing 512px WebP tiles without a second lossy encode."""
    shutil.copyfile(source, target)
    with closing(sqlite3.connect(target)) as db:
        with db:
            db.execute("DELETE FROM tiles WHERE z != 0")
            if db.execute("SELECT x,y FROM tiles ORDER BY x").fetchall() != [(0, 0), (1, 0)]:
                raise ValueError("缺少完整的月相总览底图")
            db.execute("UPDATE metadata SET value='0' WHERE key='max_zoom'")
            db.execute("UPDATE metadata SET value='2' WHERE key='tile_count'")
            db.execute("UPDATE metadata SET value=value || '-preview' WHERE key='built_at'")
        db.execute("VACUUM")


def stage_lite_packs(packs, install, supplement):
    """Split the nine verified map packs into an overview and an optional full Moon."""
    from planetlib.mapdata import PlanetMap

    maps = install / LITE_DIRECTORY
    maps.mkdir()
    lunar = supplement / MOON_DIRECTORY
    lunar.mkdir(parents=True)
    required = {Path(name).name for name in [*data_files(), *TEXTURE_FILES, JUPITER_FILE]
                if name not in (SPK, "cache/mercury_dem_high.png")}
    required.update((*LITE_MAPS, *SCHEMATIC_TEXTURES.values()))
    checks = {name: digest for digest, name in
              (line.split() for line in (packs / "SHA256SUMS").read_text().splitlines() if line)}
    groups = ("moon-phase", "moon-map", "mercury", "venus", "mars", "jupiter", *SCHEMATIC_TEXTURES)
    for group in groups:
        path = packs / (group + ".zip")
        if sha256(path) != checks.get(path.name):
            raise ValueError(f"{path.name} 的 SHA-256 不匹配")
        with ZipFile(path) as archive:
            info = json.loads(archive.read(group + ".json"))
            for name, meta in info["files"].items():
                if name not in required:
                    raise ValueError(f"{path.name} 中存在重复或未知文件 {name}")
                required.remove(name)
                output = (lunar if name in MOON_FILES else maps) / name
                with archive.open("MapData/" + name) as source, output.open("wb") as target:
                    shutil.copyfileobj(source, target)
                if output.stat().st_size != meta["bytes"] or sha256(output) != meta["sha256"]:
                    raise ValueError(f"{name} 与分包清单不符")
            if group == "moon-map":
                for name in ("LICENSE", "ACKNOWLEDGEMENTS.md"):
                    member = "LunarMap-Lite/" + name
                    (supplement / member).parent.mkdir(exist_ok=True)
                    (supplement / member).write_bytes(archive.read(member))
    if required:
        raise ValueError(f"独立数据包缺少 {sorted(required)}")
    LunarLite(lunar)
    stage_moon_preview(lunar / "moon_tiles.sqlite", maps / "moon_tiles.sqlite")
    if not lite_present(maps):
        raise ValueError("轻量版地图不完整")

    # The low-resolution DEM is shared. Keep only the overview labels in the
    # main program and move outlines and detailed ranking to the supplement.
    data = install / "resources/app/data"
    with closing(PlanetMap("moon", maps, data, maps)) as moon:
        preview = moon.preview_catalogue()
    catalogue = data / "moon_features.json"
    catalogue.replace(lunar / catalogue.name)
    raw = json.loads((lunar / catalogue.name).read_text(encoding="utf-8"))
    raw["features"] = preview["features"]
    scores = json.loads((data / "prominence.json").read_text(encoding="utf-8"))
    for file, content in [(catalogue, raw), (lunar / "moon_prominence.json", scores.pop("moon")),
                          (data / "prominence.json", scores)]:
        file.write_text(json.dumps(content, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    manifest = {name: {"bytes": (lunar / name).stat().st_size, "sha256": sha256(lunar / name)}
                for name in MOON_FILES}
    (maps / MOON_MANIFEST).write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    shutil.copyfile(ROOT / "packaging/WINDOWS-MOON.md", supplement / "README-Moon.zh-CN.md")


def package_tree(root, destination, prefix=None):
    temporary = destination.with_suffix(".zip.tmp")
    try:
        with ZipFile(temporary, "w", ZIP_DEFLATED, compresslevel=5) as archive:
            for file in sorted(root.rglob("*")):
                if file.is_file():
                    name = file.relative_to(root).as_posix()
                    archive.write(file, f"{prefix}/{name}" if prefix else name)
        with ZipFile(temporary) as archive:
            broken = archive.testzip()
            if broken:
                raise RuntimeError(f"ZIP 校验失败：{broken}")
        temporary.replace(destination)
    finally:
        temporary.unlink(missing_ok=True)
    checksum = sha256(destination)
    destination.with_suffix(".zip.sha256").write_text(f"{checksum}  {destination.name}\n", encoding="ascii")
    print(f"{destination} · {destination.stat().st_size / 1024**2:.1f} MiB · SHA-256 {checksum}", flush=True)
