"""Registration and material invariants for the optional synthetic Mercury layer."""

from types import SimpleNamespace

import numpy as np
import pytest

from tools.build_mercury_surface import HALO, dem_band, material, padded
from tools.fetch_mercury_rasters import FILES


def test_dem_starts_at_zero_longitude():
    rows = np.tile(np.arange(16, dtype=np.int16), (8, 1))
    dem = SimpleNamespace(width=16, geo=SimpleNamespace(west=0, scale_x=22.5),
                          read_rows=lambda a, b: rows[a:b], nodata=-32768)
    result = dem_band(dem, 2, 6, 16)
    assert np.array_equal(result, np.roll(rows[2:6], 8, axis=1))
    rows[2, 5] = dem.nodata
    with pytest.raises(ValueError, match="缺测"):
        dem_band(dem, 2, 6, 16)
    assert "synthetic" not in FILES


def test_geometry_and_polar_photo_rejection():
    z = np.zeros((128, 256), dtype='f')
    z[64, 100] = 1000
    z[64, 140] = -1000
    height = padded(z, True, True)
    photo = np.full_like(height, 119)
    lat = np.full((128, 1), 86, dtype='f')
    out = material(height, photo, lat, z * 0)
    assert out[64, 100, 1] > out[64, 120, 1] > out[64, 140, 1]
    assert np.array_equal(out, material(height, photo * 0, lat, z * 0 + 1))
    equator = material(height, photo, lat * 0, z * 0)
    assert not np.array_equal(equator, material(height, photo * 0, lat * 0, z * 0))
    assert np.array_equal(equator, material(height, photo, lat * 0 + 60, z * 0))
    assert np.ptp(out[..., 1]) > np.ptp(equator[..., 1])
    assert np.all(out > 0)


def test_material_wraps_longitude_and_overlapping_strips_match():
    random = np.random.default_rng(11)
    z = random.normal(0, 200, (256, 512)).astype('f')
    photo = random.uniform(40, 180, z.shape).astype('f')
    grain = random.standard_normal(z.shape, dtype=np.float32)
    lat = np.linspace(90, -90, 256, dtype='f')[:, None]
    def render(a, b, offset=0):
        i, j = max(0, a - HALO), min(len(z), b + HALO)
        def field(data):
            return padded(np.roll(data[i:j], offset, axis=1), a == 0, b == len(z))
        return material(field(z), field(photo), lat[a:b], np.roll(grain[a:b], offset, axis=1))
    whole = render(0, 256)
    assert np.array_equal(np.roll(whole, 128, axis=1), render(0, 256, 128))
    assert np.array_equal(whole, np.vstack([render(0, 128), render(128, 256)]))
