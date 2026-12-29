"""Lunar phase parity, coordinates, and the built-in offline atlas."""
from contextlib import closing
from datetime import datetime, timedelta, timezone
from io import BytesIO
import json
from pathlib import Path
import shutil
import sys

import numpy as np
from PIL import Image
import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
from marslib.features import catalogue_path
from planetlib.dem import LunarDEM, PackedDEM, pack_dem
from planetlib.mapdata import MapData
from planetlib.observation import lunar_phase


def test_preview_does_not_read_catalogues_or_include_moon_age(tmp_path, monkeypatch):
    with closing(MapData(tmp_path, ROOT / "data", tmp_path)) as atlas:
        url = "?when=2026-12-01T08:00&tz=8&lat=39.9&lon=116.4"
        for body in atlas.planets.values():
            monkeypatch.setattr(body.features, "_read", lambda: pytest.fail("unexpected catalogue read"))
        report = json.loads(atlas.get("/api/map/moon/ephemeris" + url + "&preview=1").content)
        assert "events" not in report and "lunar" not in report
        full = json.loads(atlas.get("/api/moon/phase" + url).content)
        # Tsukikage DE440s for the same station and UTC. Allow for the ERFA
        # ephemeris and IAU rotation series used by the standalone web server.
        assert full.pop("lunar") == {
            "age_days": pytest.approx(21.706, abs=.002), "phase_name": "下弦月",
            "elongation_ecliptic_deg": pytest.approx(266.78, abs=.02),
        }
        assert report == full
        assert report["illuminated"] == pytest.approx(.530651, abs=.0001)
        assert report["geocentric"]["illuminated"] == pytest.approx(.529327, abs=.0001)
        assert report["altitude_deg"] == pytest.approx(48.54, abs=.02)
        assert report["subobserver"] == pytest.approx([6.50, 1.96], abs=.03)
        assert report["geocentric"]["subobserver"] == pytest.approx([6.67, 1.35], abs=.03)
        assert report["distance_km"] < report["geocentric"]["distance_km"]


def test_age_missing_near_start_of_kernel():
    date = datetime(2026, 12, 1, tzinfo=timezone.utc)
    result = lunar_phase(date, "builtin", .5293, date - timedelta(days=5))
    assert result["age_days"] is None
    assert result["phase_name"] == "下弦月"


def test_lunar_base_and_calibrated_labels_without_external_files(tmp_path, lunar_base):
    catalogue = catalogue_path(ROOT / "data/moon_features.json")
    shutil.copyfile(catalogue, lunar_base.parent / catalogue.name)
    with closing(MapData(tmp_path, lunar_base.parent, tmp_path)) as atlas:
        health = json.loads(atlas.get("/api/moon/map").content)
        assert health["cache"]["available"] and health["cache"]["max_zoom"] == 0
        assert health["dem_variants"]["low"]["version"] and not health["dem_variants"]["high"]["version"]
        for x in range(2):
            data = atlas.get(f"/api/map/moon/tile/0/{x}/0.jpg")
            with Image.open(BytesIO(data.content)) as tile:
                assert tile.size == (512, 512) and tile.format == "JPEG"
        assert atlas.get("/api/map/moon/tile/1/1/0.jpg").status == 404
        assert atlas.get("/api/map/moon/dem.png?resolution=low").content.startswith(b"\x89PNG")
        point = json.loads(atlas.get("/api/map/moon/point?lon=0&lat=0").content)["elevation"]
        assert point["elevation_m"] == -700
        catalogue = json.loads(atlas.get("/api/map/moon/features").content)
        features = catalogue["features"]
        assert health["feature_errors"] == 0 and len(features) == health["feature_count"] == 10612
        assert sum(bool(f.get("label_center")) for f in features) == 6261
        crater = next(f for f in features if f["id"] == "1296")
        assert crater["name_en"] == "Copernicus" and crater["priority"] == "landmark"
        assert (crater["lon"], crater["lat"]) == pytest.approx((-20.08, 9.62))
        assert crater["label_center"] == pytest.approx({"lon": -20.091376, "lat": 9.651009})
        assert crater["outline"]["radius_km"] == pytest.approx(48.035)


def test_lunar_float_kilometres_are_metres_in_queries_and_grids(tmp_path):
    source = tmp_path / "ldem_64.tif"
    image = np.full((16, 32), -1.25, dtype=np.float32)
    image[:, 16:] = 2.5
    Image.fromarray(image).save(source, compression="raw")
    grid = tmp_path / "moon_dem_low.png"
    with closing(LunarDEM(source, radius_m=1737400)) as raster:
        assert raster.elevation(-90, 0, 0)["elevation_m"] == -1250
        pack_dem(raster, grid, 32)
    packed = PackedDEM(grid, 1737.4)
    assert packed.elevation(-90, 0, 0)["elevation_m"] == -1250
    assert packed.elevation(90, 0, 0)["elevation_m"] == 2500
