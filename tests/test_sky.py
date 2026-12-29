"""The sky and the small discs share a topocentric station and time."""
from contextlib import closing
from datetime import datetime, timedelta
import json
import math
from pathlib import Path
import sys

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
from planetlib.mapdata import MapData
from planetlib import observation

WHEN = "?when=2026-12-26T18:26&lat=39.9&lon=116.4&height=0&tz=8"


def test_station_sky(tmp_path, monkeypatch):
    with closing(MapData(tmp_path, ROOT / "data", tmp_path)) as atlas:
        for planet in atlas.planets.values():
            monkeypatch.setattr(planet.features, "_read", lambda: pytest.fail("sky requested features"))
        result = json.loads(atlas.get("/api/sky" + WHEN).content)
        assert result["when_utc"] == "2026-12-26T10:26:00+00:00"
        bodies = result["bodies"]
        assert set(bodies) == set(atlas.planets) | {"sun", "jupiter", "saturn", "uranus", "neptune"}
        for key, size in {"sun": 1951, "moon": 1980, "jupiter": 42.19, "saturn": 17.88,
                          "uranus": 3.79, "neptune": 2.28}.items():
            assert bodies[key]["angular_diameter_arcsec"] == pytest.approx(size, rel=.003)
        assert all(body["distance_km"] > 0 for body in bodies.values())
        for key, body in bodies.items():
            if key == "sun":
                continue
            angles = body["north_angles_deg"]
            assert -180 <= angles["pole"] <= 180
            # The celestial pole is due north at the observer's latitude
            # (allow for precession between J2000 and the observing date).
            lat, az, h = map(math.radians, (39.9, body["azimuth_deg"], body["altitude_deg"]))
            x = -math.cos(lat) * math.sin(az)
            y = math.sin(lat) * math.cos(h) - math.cos(lat) * math.sin(h) * math.cos(az)
            assert angles["celestial"] == pytest.approx(math.degrees(math.atan2(x, y)), abs=.3)
            if "horizon_basis" in body:
                basis = body["horizon_basis"]
                pole = math.atan2(basis["east"][2], basis["north"][2])
                assert angles["pole"] == pytest.approx(math.degrees(pole))
        # Independent DE440s sight lines for the same UTC and station.
        for name, alt, az in [("sun", -16.7631, 253.2696), ("jupiter", -25.7289, 42.3021),
                              ("saturn", 51.0489, 179.0092), ("uranus", 41.392, 97.3532),
                              ("neptune", 49.1544, 188.8297)]:
            assert bodies[name]["altitude_deg"] == pytest.approx(alt, abs=.02)
            assert bodies[name]["azimuth_deg"] == pytest.approx(az, abs=.02)
            if name != "sun":
                assert .98 < bodies[name]["illuminated"] <= 1
        for key in atlas.planets:
            report = json.loads(atlas.get(f"/api/map/{key}/ephemeris" + WHEN + "&preview=1").content)
            assert all(report[name] == value for name, value in bodies[key].items())
            # The zenith-up arrow should point along the great circle to the
            # Sun, independently of the body's rotation and texture.
            h = math.radians(report["altitude_deg"])
            sh = math.radians(bodies["sun"]["altitude_deg"])
            da = math.radians(bodies["sun"]["azimuth_deg"] - report["azimuth_deg"])
            separation = math.acos(math.sin(h) * math.sin(sh) + math.cos(h) * math.cos(sh) * math.cos(da))
            assert bodies[key]["elongation_deg"] == pytest.approx(math.degrees(separation), abs=.002)
            assert bodies[key]["magnitude"] == pytest.approx({
                "moon": -11.96, "mercury": -1.05, "venus": -4.63, "mars": -.01,
            }[key], abs=.03)
            east = math.cos(sh) * math.sin(da)
            up = math.cos(h) * math.sin(sh) - math.sin(h) * math.cos(sh) * math.cos(da)
            basis = report["horizon_basis"]
            right, top = (sum(a * b for a, b in zip(report["sun"], basis[k])) for k in ("east", "north"))
            assert math.atan2(right, top) == pytest.approx(math.atan2(east, up), abs=math.radians(.02))
        assert atlas.get("/api/sky?lat=91").status == 400
        assert atlas.get("/api/sky?when=invalid").status == 400
        assert atlas.get("/api/sky?tz=24").status == 400


def test_visual_magnitude_phase_and_distance():
    mag = observation.apparent_magnitude
    au = 149597870.7
    assert mag("moon", 0, 384400, 1) == pytest.approx(-12.73)
    assert mag("moon", 90, 384400, 1) == pytest.approx(-10.13, abs=.01)
    for body, full in [("mercury", -.613), ("venus", -4.384), ("mars", -1.601)]:
        assert mag(body, 0, au, 1) == pytest.approx(full)
        assert mag(body, 0, au * 2, .5) == pytest.approx(full)
        assert mag(body, 0, au * 2, 1) == pytest.approx(full + 5 * math.log10(2))
    # Forward scattering reverses the trend for a very thin Venus crescent.
    assert mag("venus", 168, au, 1) < mag("venus", 164, au, 1)


def test_jupiter_orientation():
    when = datetime.fromisoformat("2026-12-26T12:00:00+00:00")
    meridians = []
    for hour in (0, 1):
        sky = observation.sky_positions(when + timedelta(hours=hour), 39.9, 116.4)
        jupiter = sky["bodies"]["jupiter"]
        basis = jupiter["horizon_basis"]
        for axis in basis.values():
            assert math.hypot(*axis) == pytest.approx(1)
        east, north, up = (basis[k] for k in ("east", "north", "up"))
        for a, b in ((east, north), (north, up), (up, east)):
            assert sum(x * y for x, y in zip(a, b)) == pytest.approx(0, abs=1e-12)
        phase_cosine = sum(x * y for x, y in zip(jupiter["sun"], up))
        assert phase_cosine == pytest.approx(2 * jupiter["illuminated"] - 1)
        meridians.append(observation.lon_lat(up)[0])
    # East longitude decreases as the System III prime meridian rotates past us.
    assert meridians[1] - meridians[0] == pytest.approx(-870.536 / 24, abs=.05)


@pytest.mark.parametrize("time, angle", [("2017-10-16", 27), ("2025-03-23", 0), ("2026-12-26", -6.25)])
def test_ring_orientation(time, angle):
    utc = datetime.fromisoformat(time + "T10:54:00+00:00")
    saturn = observation.sky_positions(utc, 39.9, 116.4)["bodies"]["saturn"]
    ring = saturn["ring"]
    assert saturn["north_angles_deg"]["pole"] == pytest.approx(
        math.degrees(math.atan2(*ring["pole"][:2])))
    assert math.hypot(*ring["pole"]) == pytest.approx(1.)
    assert ring["opening_deg"] == pytest.approx(angle, abs=.1)
    assert math.degrees(math.asin(ring["pole"][2])) == pytest.approx(ring["opening_deg"])


def test_partial_sky_ephemeris(monkeypatch):
    # Imported SPKs may cover every map but omit some outer planets.
    original = observation.get_body
    observe = observation.observe

    def get_body(name, moment, station, *, ephemeris):
        if ephemeris == "partial.bsp" and name in {"jupiter", "neptune"}:
            raise KeyError(name)
        return original(name, moment, station, ephemeris=observation.EPHEMERIS)

    monkeypatch.setattr(observation, "get_body", get_body)
    monkeypatch.setattr(observation, "observe", lambda key, moment, lat, lon, source, **kwargs:
                        observe(key, moment, lat, lon, **kwargs))
    when = datetime.fromisoformat("2026-12-26T10:26:00+00:00")
    sky = observation.sky_positions(when, 39.9, 116.4, "partial.bsp")
    assert sky["fallback"] == ["jupiter", "neptune"]
    assert "horizon_basis" in sky["bodies"]["jupiter"]
    assert len(sky["bodies"]) == 9


def test_small_preview_catalogues(tmp_path):
    with closing(MapData(tmp_path, ROOT / "data", tmp_path)) as atlas:
        for key in atlas.planets:
            res = atlas.get(f"/api/map/{key}/features?preview=1")
            assert len(res.content) < 350_000
            payload = json.loads(res.content)
            assert 0 < len(payload["features"]) <= 1800
            assert all(f["class"] in payload["classes"] and "outline" not in f
                       for f in payload["features"])
            if key == "moon":
                crater = next(f for f in payload["features"] if f["id"] == "1296")
                assert crater["name_en"] == "Copernicus"
                assert crater["label_center"]["lat"] == pytest.approx(9.651, abs=.001)
