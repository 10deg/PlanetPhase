"""Registration, gap filling and publication of the optional Venus/Mars maps."""

from types import SimpleNamespace

import numpy as np
import pytest

from tools.build_planet_surfaces import (
    HALO, build_band_pyramid, fill_longitude, mars_heights, mars_material,
    match_topography, padded, venus_material,
)


def test_mars_longitude_gaps():
    missing = -32768
    rows = np.array([[10, 20, 30, missing], [missing, 70, 10, missing],
                     [10, missing, 40, 30]], dtype=np.int16)
    fill_longitude(rows, missing)
    assert rows.tolist() == [[10, 20, 30, 20], [50, 70, 10, 30], [10, 25, 40, 30]]
    with pytest.raises(ValueError, match="整行缺测"):
        fill_longitude(np.full((1, 10), missing), missing)


def test_mars_pixel_centres_are_independent_of_band_edges():
    # Non-integer ratio, like HRSC/MOLA to the highest level of the Viking map.
    grid = np.arange(418, dtype=np.int16)[:, None] + np.arange(836, dtype=np.int16)
    dem = SimpleNamespace(width=836, height=418, nodata=-32768,
                          read_rows=lambda a, b: grid[a:b].copy())
    whole = mars_heights(dem, 0, 256, 512)
    assert np.allclose(mars_heights(dem, 64, 192, 512), whole[64:192], atol=.001)
    assert np.isclose(whole[128, 256], (128.5 + 256.5) * 836 / 512 - 1, atol=.2)


def test_venus_local_offset_and_large_gaps():
    coarse = np.full((256, 256), 500, dtype='f')
    valid = np.ones_like(coarse, dtype=bool)
    valid[30:220, 30:220] = False
    valid[8:10, 10:12] = False
    measured = np.where(valid, coarse + 70, -32768)
    out = match_topography(measured, coarse, valid)
    assert np.array_equal(measured[valid], out[valid])
    assert out[9, 11] == pytest.approx(570)
    assert out[31, 100] > 555
    assert out[125, 125] == 500


@pytest.mark.parametrize("material", [mars_material, venus_material])
def test_no_filter_boundaries_in_the_surface(material):
    rng = np.random.default_rng(5)
    z = rng.normal(0, 200, (256, 512)).astype('f')
    photo = rng.uniform(40, 180, z.shape).astype('f')
    lat = np.linspace(90, -90, 256, dtype='f')[:, None]

    def render(y, x, h, w):
        block = np.s_[y:y+h+2*HALO, x:x+w+2*HALO]
        return material(padded(z, True, True)[block], padded(photo, True, True)[block],
                        lat[y:y+h], np.zeros((h, w), dtype='f'))

    whole = render(0, 0, 256, 512)
    assert np.array_equal(whole[64:192, 128:384], render(64, 128, 128, 256))
    assert np.isfinite(whole).all()


def test_mars_bright_polar_ice_is_less_red_than_dust():
    ground = np.zeros((128, 256), dtype='f')
    z = padded(ground, True, True)
    image = np.full_like(z, 210)
    lat = np.linspace(90, -90, 128, dtype='f')[:, None]
    rgb = mars_material(z, image, lat, ground)
    redness = rgb[:, 0, 0] - rgb[:, 0, 2]
    assert redness[0] == redness[-1] < redness[64]


def test_partial_pyramid_preserves_existing_cache(tmp_path):
    target = tmp_path / "mars_synthetic_tiles.sqlite"
    target.write_bytes(b"existing")
    with pytest.raises(RuntimeError, match="1 of 2 bands"):
        build_band_pyramid(target, [np.zeros((512, 2048, 3), dtype=np.uint8)], {}, 1)
    assert target.read_bytes() == b"existing"
    assert list(tmp_path.iterdir()) == [target]
