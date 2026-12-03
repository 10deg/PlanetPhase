#!/usr/bin/env python3
"""Build the common map tiles and observation DEM textures from source GeoTIFFs."""

import argparse
from contextlib import closing
import json
import os
import sys
from pathlib import Path
from tempfile import NamedTemporaryFile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from marslib.pyramid import TileStore, build_tiles
from marslib.raster import TiffRaster
from planetlib.catalog import DEM_WIDTHS, MERCURY_TEXTURE_FILL, PLANETS, dem_texture_path
from planetlib.dem import pack_dem
from planetlib.venus_topography import FILENAME as VENUS_TOPO_FILENAME, VenusTopography


def build_dem(key, kernel, cache, source_dem, force):
    stat = source_dem.stat()
    base = {"format": 2, "name": source_dem.name, "size": stat.st_size, "mtime": stat.st_mtime_ns}
    supplement = kernel / VENUS_TOPO_FILENAME
    fallback = VenusTopography(supplement) if key == "venus" and supplement.is_file() else None
    with closing(TiffRaster(source_dem, radius_m=PLANETS[key].radius_km * 1000)) as source:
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


def build_body(key, kernel, cache, max_zoom, force):
    body = PLANETS[key]
    cache.mkdir(parents=True, exist_ok=True)
    source_color = kernel / body.color
    source_dem = kernel / body.dem
    database = cache / f"{key}_tiles.sqlite"
    problems = []

    if source_color.is_file():
        with closing(TiffRaster(source_color, radius_m=body.radius_km * 1000)) as source:
            browse = kernel / MERCURY_TEXTURE_FILL
            fallback = browse if key == "mercury" and browse.is_file() else None
            fallback_mtime = fallback.stat().st_mtime_ns if fallback else 0
            meta = TileStore(database).info()
            target = body.tile_zoom if max_zoom is None else min(max_zoom, body.tile_zoom)
            if (force or not meta.get("available") or meta["max_zoom"] < target
                    or meta["source"] != source.name
                    or meta["source_mtime_ns"] != source.path.stat().st_mtime_ns
                    or meta["fallback_mtime_ns"] != fallback_mtime):
                # All declared mosaics are global, north-up, 2:1, centred at 0°E.
                # Refuse a differently aligned product instead of misplacing labels.
                geo = source.geo
                if abs(geo.west + 180) > 0.1 or abs(geo.north - 90) > 0.1 \
                        or abs(geo.scale_x * source.width - 360) > 0.1 \
                        or abs(geo.scale_y * source.height - 180) > 0.1:
                    raise ValueError(f"{source.name}: expected full world in −180…180°E")
                build_tiles(source, database, max_zoom=target, fallback=fallback)
            print(f"{key}: {database.name}", flush=True)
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
    args = parser.parse_args()
    selected = args.planets or list(PLANETS)
    if any(key not in PLANETS for key in selected):
        parser.error("PLANET must be mercury, venus, or mars")
    results = [build_body(key, args.kernel_dir, args.cache_dir, args.max_zoom, args.force)
               for key in selected]
    return 0 if all(results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
