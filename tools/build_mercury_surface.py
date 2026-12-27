#!/usr/bin/env python3
"""Build an optional, sun-independent Mercury surface for observation previews."""

import argparse
from contextlib import closing
from io import BytesIO
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from marslib.pyramid import TileStore, build_tiles
from marslib.raster import TiffRaster
from planetlib.catalog import MERCURY_TEXTURES, PLANETS
from planetlib.dem import check_global_dem

BODY = PLANETS["mercury"]
SIZE = 512
HALO = 64


def smooth(field, scale):
    """Low-pass a padded grid on a fixed global lattice, in floating point."""
    h, w = field.shape
    image = Image.fromarray(field)
    reduced = image.resize((w // scale, h // scale), Image.Resampling.BILINEAR)
    return np.asarray(reduced.resize((w, h), Image.Resampling.BILINEAR))


def material(elevation, lightness, latitude, grain):
    """Compute a display colour without assuming a direction of sunlight.

    Local elevation relative to its neighbourhood distinguishes a raised rim
    from a hollow even at identical absolute elevation. The coefficients are
    visual choices, not calibrated reflectance or mineral abundance.
    """
    core = np.s_[HALO:-HALO, HALO:-HALO]
    z = elevation[core]
    fine = z - smooth(elevation, 4)[core]
    broad = z - smooth(elevation, 16)[core]
    relief = 14 * np.tanh(fine / 110) + 9 * np.tanh(broad / 380)
    # Polar photographs frequently clip in both directions. Transition to
    # relief alone and suppress longitudinal grain where meridians converge.
    confidence = np.clip((80 - np.abs(latitude)) / 20, 0, 1)
    confidence = confidence * confidence * (3 - 2 * confidence)
    # Replace some of the lost photo contrast with bounded local relief.
    # Avoid extra east-west sharpening, which amplifies polar DEM striping.
    relief *= 1 + .65 * (1 - confidence)
    albedo = smooth(lightness, 4)[core]
    region = 52 * np.tanh((albedo - 119) / 52) * confidence
    # Preserve fine ejecta and small craters, bounding hard photographic shadows.
    detail = 27 * np.tanh((lightness[core] - albedo) / 33) * confidence
    level = 141 + region + detail + relief + 6 * np.tanh(z / 2200)
    level += grain * confidence * (3 + 2 * np.tanh(np.abs(fine) / 100))
    # Warm lowlands, cooler high-reflectance ejecta. Keep chroma subtle.
    warmth = 4 - .13 * region - .12 * relief
    rgb = np.stack((level + warmth, level, level - 1.35 * warmth), axis=2)
    return np.clip(np.rint(rgb), 1, 255).astype(np.uint8)


def dem_band(dem, start, stop, width):
    """Align the 0..360 degree DEM with the -180..180 degree colour grid."""
    scale = dem.width / width
    a, b = round(start * scale), round(stop * scale)
    if abs(a - start * scale) > 1e-5 or abs(b - stop * scale) > 1e-5:
        raise ValueError("水星高程网格与分带边界不对齐")
    rows = dem.read_rows(a, b)
    if dem.nodata is not None and np.any(rows == dem.nodata):
        raise ValueError("水星高程含缺测像素，停止合成以避免人为坑缘")
    offset = round((-180 - dem.geo.west) / dem.geo.scale_x)
    data = np.roll(rows, -offset, axis=1).astype('f')
    return np.asarray(Image.fromarray(data).resize((width, stop - start), Image.Resampling.BILINEAR))


def padded(field, top, bottom):
    # Across either pole the reflected latitude belongs to the opposite meridian.
    if top:
        field = np.concatenate((np.roll(field[:HALO][::-1], field.shape[1] // 2, axis=1), field))
    if bottom:
        field = np.concatenate((field, np.roll(field[-HALO:][::-1], field.shape[1] // 2, axis=1)))
    return np.pad(field, ((0, 0), (HALO, HALO)), mode="wrap")


def generate(dem, tiles, path):
    check_global_dem(dem)
    if dem.width != 2 * dem.height or tiles.info().get("source") != BODY.color or tiles.max_zoom != BODY.tile_zoom:
        raise ValueError("请先生成水星完整的 MDIS 彩色缓存并检查全球高程")
    width = 1024 << tiles.max_zoom
    height = width // 2
    photo = Image.new("L", (width, height))
    for j in range(height // SIZE):
        for i in range(width // SIZE):
            data = tiles.tile(tiles.max_zoom, i, j)
            if not data:
                raise ValueError(f"MDIS 底图缺少瓦片 {i}, {j}")
            with Image.open(BytesIO(data)) as tile:
                photo.paste(tile.convert("L"), (i * SIZE, j * SIZE))

    result = Image.new("RGB", (width, height))
    rng = np.random.default_rng(24394)
    for y in range(0, height, SIZE):
        start, stop = max(0, y - HALO), min(height, y + SIZE + HALO)
        edges = y == 0, y + SIZE == height
        elevation = padded(dem_band(dem, start, stop, width), *edges)
        lightness = padded(np.asarray(photo.crop((0, start, width, stop)), dtype='f'), *edges)
        latitude = 90 - (np.arange(y, y + SIZE, dtype='f')[:, None] + .5) * 180 / height
        grain = rng.standard_normal((SIZE, width), dtype=np.float32)
        pixels = material(elevation, lightness, latitude, grain)
        result.paste(Image.fromarray(pixels), (0, y))
    result.save(path, compression="raw", tiffinfo={
        33550: (360 / width, 180 / height, 0.), 33922: (0., 0., 0., -180., 90., 0.),
        270: "Synthetic Mercury display texture from MDIS and USGS DEM. Not calibrated imagery.",
    })


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--kernel-dir", type=Path, default=ROOT / "kernels")
    parser.add_argument("--cache-dir", type=Path, default=ROOT / "cache")
    args = parser.parse_args()
    cache = args.cache_dir
    tiles = TileStore(cache / "mercury_tiles.sqlite")
    if not tiles.available:
        parser.error("请先运行 tools/build_planet_cache.py mercury")
    destination = cache / "mercury_synthetic_tiles.sqlite"
    with TemporaryDirectory(dir=cache) as tmp:
        path = Path(tmp) / MERCURY_TEXTURES["synthetic"][0]
        with closing(TiffRaster(args.kernel_dir / BODY.dem, radius_m=BODY.radius_km * 1000)) as dem:
            generate(dem, tiles, path)
        with closing(TiffRaster(path, radius_m=BODY.radius_km * 1000)) as source:
            build_tiles(source, destination, max_zoom=BODY.tile_zoom, quality=92)
    print(destination)


if __name__ == "__main__":
    main()
