#!/usr/bin/env python3
"""Build the common map tiles and observation DEM textures from source GeoTIFFs."""

import argparse
from contextlib import closing, nullcontext
import json
import os
import shutil
import sys
from pathlib import Path
from tempfile import NamedTemporaryFile

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from marslib.pyramid import TileStore, build_band_pyramid, build_tiles
from marslib.raster import TiffRaster
from marslib.texture import VERSION as FILL_VERSION
from planetlib.catalog import DEM_WIDTHS, MERCURY_TEXTURE_FILL, MERCURY_PRODUCTS, PLANETS, dem_texture_path
from planetlib.dem import LunarDEM, pack_dem
from planetlib.venus_topography import VenusTopography, topo_path


def build_dem(key, kernel, cache, source_dem, force):
    stat = source_dem.stat()
    base = {"format": 2, "name": source_dem.name, "size": stat.st_size, "mtime": stat.st_mtime_ns}
    supplement = topo_path(kernel)
    fallback = VenusTopography(supplement) if key == "venus" and supplement.is_file() else None
    raster = LunarDEM if key == "moon" else TiffRaster
    with closing(raster(source_dem, radius_m=PLANETS[key].radius_km * 1000)) as source:
        for resolution, width in DEM_WIDTHS.items():
            for fill in (False, True):
                texture = dem_texture_path(cache, key, resolution, fill)
                metadata = texture.with_suffix(".json")
                if fill and fallback is None:
                    continue
                signature = {**base, "width": width}
                if fill:
                    signature["fallback_mtime"] = supplement.stat().st_mtime_ns
                if not force and texture.is_file() and metadata.is_file() and json.loads(metadata.read_text()) == signature:
                    continue
                with NamedTemporaryFile(dir=cache, delete=False) as temp:
                    temporary = Path(temp.name)
                try:
                    filled = pack_dem(source, temporary, width, fallback if fill else None)
                    os.replace(temporary, texture)
                finally:
                    temporary.unlink(missing_ok=True)
                metadata.write_text(json.dumps(signature) + "\n")
                suffix = f"，补齐 {filled:,} 个缺测像素" if filled else ""
                print(f"{key}: {texture.name}{suffix}", flush=True)


def build_lroc(source_path, database, target):
    """Pillow decodes the LZW sRGB mosaic to RGB8. Both SVS maps start at 180°W."""
    stat = source_path.stat()
    width = 1024 << target
    with Image.open(source_path) as source:
        if source.mode != "RGB" or source.width != 2 * source.height:
            raise ValueError("LROC 需为 2:1 全球彩色镶嵌图")
        info = {"source": source_path.name, "source_mtime_ns": str(stat.st_mtime_ns),
                "source_size": str(stat.st_size), "source_width": str(source.width),
                "source_height": str(source.height)}

        def bands():
            height = source.height / (1 << target)
            for y in range(1 << target):
                box = (0, y * height, source.width, (y + 1) * height)
                yield np.asarray(source.resize((width, 512), Image.Resampling.LANCZOS, box=box))

        build_band_pyramid(database, bands(), info, target)


def build_texture(body, source_path, database, target, force, fallback=None, reference=None):
    fallback_mtime = fallback.stat().st_mtime_ns if fallback else 0
    if not fallback or not reference or not reference.is_file():
        reference = None
    store = TileStore(database)
    meta = store.info()
    if fallback:
        signature = store.metadata()
        if (signature.get("fill_version") != str(FILL_VERSION)
                or signature.get("reference") != (reference.name if reference else "")
                or signature.get("reference_mtime_ns") != str(reference.stat().st_mtime_ns if reference else 0)):
            force = True
    if (force or not meta["available"] or meta["max_zoom"] < target
            or meta["source"] != source_path.name
            or meta["source_mtime_ns"] != source_path.stat().st_mtime_ns
            or meta["fallback_mtime_ns"] != fallback_mtime):
        if body == PLANETS["moon"]:
            build_lroc(source_path, database, target)
            print(database.name, flush=True)
            return
        with closing(TiffRaster(source_path, radius_m=body.radius_km * 1000)) as source:
            geo = source.geo
            if (abs(geo.west + 180) > 0.1 or abs(geo.north - 90) > 0.1
                    or abs(geo.scale_x * source.width - 360) > 0.1
                    or abs(geo.scale_y * source.height - 180) > 0.1):
                raise ValueError(f"{source.name}: expected full world in −180…180°E")
            with (closing(TiffRaster(reference, radius_m=body.radius_km * 1000)) if reference else nullcontext()) as other:
                build_tiles(source, database, max_zoom=target, fallback=fallback, reference=other,
                            enhanced=source_path.name == MERCURY_PRODUCTS["enhanced"][0])
    print(database.name, flush=True)


def build_body(key, kernel, cache, max_zoom, force):
    body = PLANETS[key]
    cache.mkdir(parents=True, exist_ok=True)
    source_color = kernel / body.color
    source_dem = kernel / body.dem
    problems = []
    target = body.tile_zoom if max_zoom is None else min(max_zoom, body.tile_zoom)
    fallback = reference = None
    if key == "mercury":
        # The grayscale mosaic is a build input only. Never publish its own tiles.
        fallback = next((kernel / name for name in (MERCURY_PRODUCTS["bdr"][0], MERCURY_TEXTURE_FILL)
                         if (kernel / name).is_file()), None)
        reference = kernel / MERCURY_PRODUCTS["enhanced"][0]
        if reference.is_file():
            build_texture(body, reference, cache / "mercury_enhanced_tiles.sqlite", target, force,
                          fallback, source_color)

    if source_color.is_file():
        build_texture(body, source_color, cache / f"{key}_tiles.sqlite", target, force, fallback, reference)
    else:
        problems.append(source_color.name)

    if not source_dem.is_file():
        problems.append(source_dem.name)
    elif body.relief_range_m is not None:
        build_dem(key, kernel, cache, source_dem, force)
    for name in problems:
        print(f"缺少源数据 {name}", file=sys.stderr)
    return not problems


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("planets", nargs="*", metavar="PLANET")
    parser.add_argument("--kernel-dir", type=Path, default=ROOT / "kernels")
    parser.add_argument("--cache-dir", type=Path, default=ROOT / "cache")
    parser.add_argument("--max-zoom", type=int, choices=range(7))
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--lunar-base", action="store_true",
                        help="also export the two z=0 lunar tiles and low DEM to data/moon")
    args = parser.parse_args()
    selected = args.planets or list(PLANETS)
    if not args.planets and not args.lunar_base and not any(
            (args.kernel_dir / source).exists() for source in (PLANETS["moon"].color, PLANETS["moon"].dem)):
        selected.remove("moon")  # Allow a local build with only the planetary sources.
    if args.lunar_base and "moon" not in selected:
        parser.error("--lunar-base requires moon")
    if any(key not in PLANETS for key in selected):
        parser.error("PLANET must be one of " + ", ".join(PLANETS))
    results = [build_body(key, args.kernel_dir, args.cache_dir, args.max_zoom, args.force)
               for key in selected]
    if args.lunar_base and results[selected.index("moon")]:
        directory = ROOT / "data" / "moon"
        directory.mkdir(exist_ok=True)
        store = TileStore(args.cache_dir / "moon_tiles.sqlite")
        for x in range(2):
            (directory / f"{x}.jpg").write_bytes(store.tile(0, x, 0))
        shutil.copyfile(args.cache_dir / "moon_dem_low.png", directory / "moon_dem_low.png")
    return 0 if all(results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
