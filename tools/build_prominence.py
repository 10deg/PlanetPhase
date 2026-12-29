#!/usr/bin/env python3
"""Measure local image contrast and relief for stable, offline label ranking."""

import io
import json
import math
from pathlib import Path
import sys

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from marslib.features import catalogue_path, read_catalogue
from marslib.pyramid import TileStore, tile_counts
from planetlib.catalog import PLANETS, dem_texture_path
from planetlib.dem import PackedDEM

CACHE = ROOT / "cache"
DATA = ROOT / "data"


def luminance(path):
    """Use the same 4096 × 2048 world grid as the high-resolution display DEM."""
    tiles = TileStore(path)
    nx, ny = tile_counts(2)
    grid = np.empty((ny * 512, nx * 512), dtype=np.float32)
    for y in range(ny):
        for x in range(nx):
            raw = tiles.tile(2, x, y)
            if not raw:
                raise ValueError(f"Missing tile {path}: 2/{x}/{y}")
            with Image.open(io.BytesIO(raw)) as tile:
                grid[y*512:(y+1)*512, x*512:(x+1)*512] = np.asarray(tile.convert("L"))
    return grid


def sample_indices(feature, shape, radius_km):
    # Equal angular distances along great circles, including at the poles.
    height, width = shape
    lon, lat = np.radians([feature["lon"], feature["lat"]])
    pixel = math.tau / width
    radius = np.clip(feature["diameter_km"] / (2 * radius_km), 2 * pixel, math.radians(9))
    arc = radius * np.array([.1, .25, .45, .65, .85, 1, 1.3, 1.6, 2])[:, None]
    bearing = np.arange(32) * math.tau / 32
    sin_y = math.sin(lat)*np.cos(arc) + math.cos(lat)*np.sin(arc)*np.cos(bearing)
    y = np.arcsin(np.clip(sin_y, -1, 1))
    x = lon + np.arctan2(np.sin(bearing)*np.sin(arc)*math.cos(lat),
                         np.cos(arc) - math.sin(lat)*np.sin(y))
    return (np.clip(((math.pi / 2 - y) / pixel).astype(int), 0, height - 1),
            ((x + math.pi) % math.tau / pixel).astype(int) % width)


def local_difference(samples):
    """Contrast with surroundings plus internal structure above background noise."""
    inside, outside = samples[:6], samples[6:]
    if np.isfinite(inside).mean() < .65 or np.isfinite(outside).mean() < .65:
        return 0.
    low, middle, high = np.nanpercentile(inside, [10, 50, 90])
    base, reference, top = np.nanpercentile(outside, [10, 50, 90])
    centre = abs(middle - reference)
    structure = max(0., high - low - .55 * (top - base))
    return max(centre, structure) + .25 * min(centre, structure)


def sample_sites(feature):
    """A long valley may bend around a summit far from its named centre."""
    outline = feature.get("outline") or {}
    if outline.get("type") not in ("LineString", "MultiLineString"):
        return [feature]
    points = np.asarray(outline["coordinates"] if outline["type"] == "LineString"
                        else [point for line in outline["coordinates"] for point in line])
    if len(points) < 3:
        return [feature]
    # Measure several sections of the actual trace at a narrower scale.
    indices = np.linspace(0, len(points) - 1, min(9, len(points)), dtype=int)
    return [{"lon": x, "lat": y, "diameter_km": feature["diameter_km"] / 6}
            for x, y in points[indices]]


def build_scores(body):
    model = PLANETS[body]
    image = luminance(CACHE / f"{body}_tiles.sqlite")
    image[image <= 2] = np.nan
    dem = PackedDEM(dem_texture_path(CACHE, body, "high"), model.radius_km)
    heights = dem.values.astype(np.float32) - 32768
    heights[(dem.values == 0) | dem.estimated] = np.nan
    if heights.shape != image.shape:
        raise ValueError("Expected the standard 4096 × 2048 elevation and image grids")
    features = read_catalogue(catalogue_path(DATA / f"{body}_features.json"))["features"]
    measures = []
    for feature in features:
        local = []
        for site in sample_sites(feature):
            indices = sample_indices(site, heights.shape, model.radius_km)
            local.append([local_difference(layer[indices]) for layer in (image, heights)])
        measures.append(local[0] if len(local) == 1 else np.percentile(local, 70, axis=0))
    # Normalise independently: radar and optical textures have different ranges.
    values = np.array(measures)
    scale = np.maximum(np.percentile(values, 95, axis=0), 1.)
    scores = np.rint(100 * np.clip(values / scale, 0, 1)).astype(int)
    return {f["id"]: [round(f["lon"], 4), round(f["lat"], 4), *score.tolist()]
            for f, score in zip(features, scores)}


if __name__ == "__main__":
    scores = {body: build_scores(body) for body in PLANETS}
    (DATA / "prominence.json").write_text(json.dumps(scores, separators=(",", ":")) + "\n",
                                           encoding="utf-8")
