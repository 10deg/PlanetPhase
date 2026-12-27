#!/usr/bin/env python3
"""Build the optional Mars and Venus surfaces from local topography and imagery."""

import argparse
from contextlib import closing
from io import BytesIO
from pathlib import Path
import sys

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
sys.path.insert(0, str(ROOT))

from marslib.pyramid import TileStore, build_band_pyramid
from marslib.raster import TiffRaster
from planetlib.catalog import PLANETS, TEXTURES
from planetlib.dem import check_global_dem
from planetlib.venus_topography import VenusTopography, topo_path
from tools.build_mercury_surface import HALO, SIZE, padded, smooth

CORE = np.s_[HALO:-HALO, HALO:-HALO]
BLOCK = 2048


def fade(x, low, high):
    t = np.clip((x - low) / (high - low), 0, 1)
    return t * t * (3 - 2 * t)


def mars_material(elevation, image, latitude, grain):
    """Rust-coloured dust, dark plains and the bright Viking polar caps."""
    z = elevation[CORE]
    fine = z - smooth(elevation, 4)[CORE]
    broad = z - smooth(elevation, 16)[CORE]
    relief = 16 * np.tanh(fine / 48) + 12 * np.tanh(broad / 165)
    # Bound pre-existing illumination, keeping Viking albedo patterns.
    regional = smooth(image, 4)[CORE]
    photo = image[CORE]
    detail = 18 * np.tanh((photo - regional) / 22)
    polar = fade(np.abs(latitude), 54, 76)
    ice = fade(regional, 138, 198) * polar
    tone = np.tanh((regional - 103) / 39)
    land = np.tanh((z + 1000) / 5200)
    texture = relief + detail + grain * (2.1 + 1.7 * np.tanh(np.abs(fine) / 55))
    # Use the same terrain on either side of the ice edge, with softer contrast on ice.
    red = 170 + 66 * tone + 4 * land
    green = 105 + 46 * tone - 4 * land
    blue = 75 + 28 * tone - 5 * land
    return np.stack([base + ice * (frost - base) + texture * (1 - .32 * ice)
                     for base, frost in ((red, 224), (green, 218), (blue, 209))], axis=2)


def venus_material(elevation, image, latitude, grain):
    """Amber simulated surface. Radar backscatter supplies detail, not optical colour."""
    z = elevation[CORE]
    fine = z - smooth(elevation, 4)[CORE]
    broad = z - smooth(elevation, 16)[CORE]
    relief = 15 * np.tanh(fine / 230) + 17 * np.tanh(broad / 530)
    region = smooth(image, 8)[CORE]
    radar = 16 * np.tanh((region - 115) / 52) + 16 * np.tanh((image[CORE] - region) / 41)
    texture = relief + (radar + 2.6 * grain) * (1 - fade(np.abs(latitude), 73, 89))
    high = np.tanh((z - 780) / 1750)
    return np.stack((166 + 49 * high + texture, 111 + 52 * high + .91 * texture,
                     66 + 41 * high + .72 * texture), axis=2)


def match_topography(primary, coarse, valid):
    """Extend the local GTDR minus PDS offset into gaps at several scales."""
    if valid.all():
        return primary
    residual = np.where(valid, primary - coarse, 0)
    correction = np.zeros_like(coarse)
    # The widest filter has support below HALO, so band boundaries agree.
    for scale in (16, 8, 4, 2):
        coverage = smooth(valid.astype('f'), scale)
        local = smooth(residual, scale) / np.maximum(coverage, 1e-6)
        correction += (local - correction) * np.minimum(coverage * 3, 1)
    return np.where(valid, primary, coarse + correction)


def venus_heights(dem, start, stop, fallback):
    rows = dem.read_rows(start, stop)
    lon = (np.arange(dem.width) + .5) * 360 / dem.width - 180
    lat = 90 - (np.arange(start, stop) + .5) * 180 / dem.height
    coarse = np.empty(rows.shape, dtype='f')
    for i in range(0, len(rows), 64):
        coarse[i:i+64] = fallback.sample(lon, lat[i:i+64, None])
    # Longitude is periodic. Match before taking height differences, or the
    # difference between the two survey levels would become a ridge.
    primary = np.pad(rows.astype('f'), ((0, 0), (HALO, HALO)), mode="wrap")
    coarse = np.pad(coarse, ((0, 0), (HALO, HALO)), mode="wrap")
    return match_topography(primary, coarse, primary != dem.nodata)[:, HALO:-HALO]


def fill_longitude(rows, nodata):
    """Interpolate missing samples across ±180° before filtering the terrain."""
    if nodata is None:
        return
    # The HRSC/MOLA grid has a missing last column over most latitudes.
    edge = (rows[:, -1] == nodata) & (rows[:, -2] != nodata) & (rows[:, 0] != nodata)
    rows[edge, -1] = np.rint((rows[edge, -2].astype('f') + rows[edge, 0]) / 2)
    missing = rows == nodata
    for y in np.flatnonzero(missing.any(axis=1)):
        good = np.flatnonzero(~missing[y])
        if not len(good):
            raise ValueError("火星高程存在整行缺测")
        gaps = np.flatnonzero(missing[y])
        rows[y, gaps] = np.rint(np.interp(gaps, good, rows[y, good], period=rows.shape[1]))


def mars_heights(dem, start, stop, width):
    """Resample the 106694-column DEM at global pixel centres, with filter margins."""
    scale = dem.width / width
    band = np.empty((stop - start, width), dtype='f')
    for top in range(start, stop, 128):
        bottom = min(top + 128, stop)
        a = max(0, int(top * scale) - 4)
        b = min(dem.height, int(np.ceil(bottom * scale)) + 4)
        rows = dem.read_rows(a, b)
        fill_longitude(rows, dem.nodata)
        image = Image.fromarray(rows.astype('f'))
        band[top-start:bottom-start] = np.asarray(image.resize(
            (width, bottom - top), Image.Resampling.BILINEAR,
            box=(0, top * scale - a, dem.width, bottom * scale - a)))
    return band


def photo_rows(tiles, zoom, row):
    result = np.empty((SIZE, 1024 << zoom), dtype=np.uint8)
    for col in range(2 << zoom):
        data = tiles.tile(zoom, col, row)
        if not data:
            raise ValueError(f"底图缺少瓦片 {zoom}/{col}/{row}")
        with Image.open(BytesIO(data)) as tile:
            result[:, col*SIZE:(col+1)*SIZE] = np.asarray(tile.convert("L"))
    return result


def surface_bands(key, dem, tiles, fallback):
    zoom = PLANETS[key].tile_zoom
    width = 1024 << zoom
    height = width // 2
    rng = np.random.default_rng(339619 if key == "mars" else 605180)
    images = {}
    material = mars_material if key == "mars" else venus_material
    for row in range(1 << zoom):
        top = row * SIZE
        first, last = top == 0, top + SIZE == height
        start, stop = max(0, top - HALO), min(height, top + SIZE + HALO)
        for j in range(start // SIZE, (stop - 1) // SIZE + 1):
            if j not in images:
                images[j] = photo_rows(tiles, zoom, j)
        parts = [images[row]]
        if not first:
            parts.insert(0, images.pop(row - 1)[-HALO:])
        if not last:
            parts.append(images[row + 1][:HALO])
        image = padded(np.concatenate(parts), first, last)
        z = (mars_heights(dem, start, stop, width) if key == "mars"
             else venus_heights(dem, start, stop, fallback))
        elevation = padded(z, first, last)
        del z
        lat = 90 - (np.arange(top, top + SIZE, dtype='f')[:, None] + .5) * 180 / height
        output = np.empty((SIZE, width, 3), dtype=np.uint8)
        for x in range(0, width, BLOCK):
            section = np.s_[:, x:x + BLOCK + 2 * HALO]
            noise = rng.standard_normal((SIZE, BLOCK), dtype=np.float32)
            rgb = material(elevation[section], image[section].astype('f'), lat, noise)
            output[:, x:x+BLOCK] = np.clip(np.rint(rgb), 1, 255).astype(np.uint8)
        del elevation
        yield output


def build(key, kernel, cache):
    body = PLANETS[key]
    tiles = TileStore(cache / f"{key}_tiles.sqlite")
    if tiles.info().get("source") != body.color or tiles.max_zoom != body.tile_zoom:
        raise ValueError(f"请先运行 tools/build_planet_cache.py {key} 生成完整底图")
    fallback = VenusTopography(topo_path(kernel)) if key == "venus" else None
    width = 1024 << body.tile_zoom
    metadata = {
        "source": TEXTURES[key]["synthetic"][0], "source_width": str(width),
        "source_height": str(width // 2), "image": body.color, "dem": body.dem,
        "dem_fill": fallback.path.name if fallback else "", "image_version": tiles.info()["built_at"],
    }
    destination = cache / f"{key}_synthetic_tiles.sqlite"
    with closing(TiffRaster(kernel / body.dem, radius_m=body.radius_km * 1000)) as dem:
        check_global_dem(dem)
        if abs(dem.geo.west + 180) > .01 or dem.width != 2 * dem.height or (fallback and dem.width != width):
            raise ValueError(f"{body.name}的高程网格与底图不匹配")
        return build_band_pyramid(destination, surface_bands(key, dem, tiles, fallback),
                                  metadata, body.tile_zoom, quality=90,
                                  progress=lambda _, msg: print(body.name, msg, flush=True))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("planets", nargs="*", metavar="PLANET")
    parser.add_argument("--kernel-dir", type=Path, default=ROOT / "kernels")
    parser.add_argument("--cache-dir", type=Path, default=ROOT / "cache")
    args = parser.parse_args()
    if any(key not in ("mars", "venus") for key in args.planets):
        parser.error("请选择 venus 或 mars")
    for key in args.planets or ("venus", "mars"):
        build(key, args.kernel_dir, args.cache_dir)


if __name__ == "__main__":
    main()
