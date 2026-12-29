"""Small test rasters that do not need the externally distributed maps."""

from PIL import Image
import pytest


@pytest.fixture
def lunar_base(tmp_path):
    moon = tmp_path / "data" / "moon"
    moon.mkdir(parents=True)
    for x in (0, 1):
        Image.new("RGB", (512, 512), "gray").save(moon / f"{x}.jpg")
    # A constant -700 m, stored as two bytes of elevation plus the fill marker.
    Image.new("RGB", (1024, 512), (125, 68, 0)).save(moon / "moon_dem_low.png")
    return moon
