"""The desktop and HTTP clients use the same resources for measurement."""
import json
import math
from pathlib import Path
import sys

import numpy as np
import pytest
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from planetlib.catalog import PLANETS
from planetlib.mapdata import MapData


@pytest.fixture
def atlas(tmp_path):
    for planet in PLANETS:
        for size, offset in (("high", 1000), ("low", -2000)):
            dem = np.zeros((90, 180, 3), dtype=np.uint8)
            dem[..., 0] = (32768 + offset) >> 8
            dem[..., 1] = offset & 255
            if planet == "venus":
                dem[:, 89:92] = 0
            Image.fromarray(dem).save(tmp_path / f"{planet}_dem_{size}.png")
    data = MapData(tmp_path, tmp_path, tmp_path)
    yield data
    data.close()


@pytest.mark.parametrize("planet", PLANETS)
def test_profile_spherical_distance_and_units(atlas, planet):
    url = f"/api/map/{planet}/profile?"
    result = atlas.get(url + "kind=line&lon=179&lat=0&lon2=-179&lat2=0")
    assert result.status == 200
    body = json.loads(result.content)
    assert body["distance_km"][-1] == pytest.approx(math.radians(2) * PLANETS[planet].radius_km)
    assert body["heights_km"] == [1] * 192
    result = atlas.get(url + "kind=circle&lon=90&lat=90&radius=80&resolution=low")
    body = json.loads(result.content)
    assert body["distance_km"][-1] == 80
    assert body["heights_km"] == [-2] * 160


def test_missing_and_invalid_profiles(atlas):
    url = "/api/map/venus/profile?"
    result = atlas.get(url + "kind=line&lon=-10&lat=0&lon2=10&lat2=0")
    profile = json.loads(result.content)
    assert None in profile["heights_km"]
    assert profile["min_km"] == profile["max_km"] == 1
    for invalid in ("kind=line&lon=90&lat=0&lon2=90&lat2=0",
                    "kind=circle&lon=0&lat=0&radius=nan",
                    "kind=circle&lon=0&lat=0&radius=1",
                    "kind=circle&lon=90&lat=90&radius=999999",
                    "kind=line&lon=0&lat=0&lon2=180&lat2=0"):
        assert atlas.get(url + invalid).status == 400


def test_shared_workspace_and_height(atlas):
    for asset in ("map.js", "map-tools.js", "workspace.js", "map.css", "moon-ui.css"):
        assert atlas.get("/static/" + asset).status == 200
    url = "/api/map/mars/ephemeris?when=2026-12-01T12:00&height="
    base = json.loads(atlas.get(url + "0").content)
    high = json.loads(atlas.get(url + "3000").content)
    assert base["distance_au"] != high["distance_au"]
    assert atlas.get(url + "nan").status == 400
