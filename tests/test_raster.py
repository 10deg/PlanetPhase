from __future__ import annotations

import io
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

import sys
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from marslib.pyramid import TileStore, build_tiles, tile_counts  # noqa: E402
from marslib.raster import TiffRaster, find_sources  # noqa: E402


def _rgb_tiff(path: Path, width=1024, height=512) -> Path:
    y, x = np.mgrid[0:height, 0:width]
    array = np.empty((height, width, 3), dtype=np.uint8)
    array[..., 0] = (x * 255 // max(1, width - 1))
    array[..., 1] = (y * 255 // max(1, height - 1))
    array[..., 2] = ((x + y) * 127 // max(1, width + height - 2))
    Image.fromarray(array).save(path, format="TIFF", compression="raw")
    return path


def _dem_tiff(path: Path, width=128, height=64) -> Path:
    y, x = np.mgrid[0:height, 0:width]
    array = ((x * 3 + y * 5) % 4000 - 2000).astype(np.int16)
    Image.fromarray(array).save(path, format="TIFF", compression="raw")
    return path


def test_read_rgb_rows_and_window(tmp_path):
    source = TiffRaster(_rgb_tiff(tmp_path / "color.tif"))
    try:
        assert (source.width, source.height, source.samples) == (1024, 512, 3)
        row = source.read_row(10)
        assert row.shape == (1024, 3)
        assert list(row[0]) == [0, 4, 0]
        block = source.read_window(100, 20, 140, 50)
        assert block.shape == (30, 40, 3)
        assert block[0, 0, 0] == 24
    finally:
        source.close()


def test_find_sources_prefers_names(tmp_path):
    _rgb_tiff(tmp_path / "Mars_ClrMosaic.tif")
    _dem_tiff(tmp_path / "Mars_DEM.tif")
    dem, color = find_sources(tmp_path)
    assert dem and dem.name == "Mars_DEM.tif"
    assert color and color.name == "Mars_ClrMosaic.tif"


def test_elevation_wraps_longitude(tmp_path):
    raster = TiffRaster(_dem_tiff(tmp_path / "dem.tif"))
    try:
        east = raster.elevation(170.0, 0.0)
        west = raster.elevation(-190.0, 0.0)
        assert east is not None and west is not None
        assert east["elevation_m"] == pytest.approx(west["elevation_m"])
    finally:
        raster.close()


def test_build_pyramid_and_read_tiles(tmp_path):
    color = TiffRaster(_rgb_tiff(tmp_path / "color.tif"))
    db = tmp_path / "tiles.sqlite"
    try:
        info = build_tiles(color, db, max_zoom=1, quality=80)
    finally:
        color.close()
    assert info["tiles"] == 10
    store = TileStore(db)
    assert store.available and store.max_zoom == 1
    assert store.info()["tile_count"] == 10
    for z in (0, 1):
        cols, rows = tile_counts(z)
        for x in range(cols):
            for y in range(rows):
                data = store.tile(z, x, y)
                assert data and data[:2] == b"\xff\xd8"
                image = Image.open(io.BytesIO(data))
                assert image.size == (512, 512)
    assert store.tile(0, 2, 0) is None
    assert store.tile(2, 0, 0) is None


def test_missing_cache_is_empty(tmp_path):
    store = TileStore(tmp_path / "missing.sqlite")
    assert not store.available
    assert store.max_zoom == -1
    assert store.tile(0, 0, 0) is None
