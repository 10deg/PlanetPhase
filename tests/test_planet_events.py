"""Check local transit conventions and observer settings across the atlas."""
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from planetlib.catalog import PLANETS
from planetlib.mapdata import MapData
from planetlib.observation import observe
from planetlib.events import passage

DATE = datetime(2026, 12, 1, tzinfo=timezone.utc)


@pytest.mark.parametrize("planet", PLANETS)
def test_events_match_station_position(planet):
    events = passage(planet, DATE, 39.9, 116.4, 500, "builtin", limb="center", refraction=False)
    rise, transit, setting, following = (datetime.fromisoformat(events[key + "_utc"])
                                          for key in ("rise", "transit", "set", "next_rise"))
    assert rise < transit < setting < following
    for when in (rise, setting, following):
        report = observe(planet, when, 39.9, 116.4, height_m=500)
        assert report["altitude_deg"] == pytest.approx(0, abs=.0001)
    report = observe(planet, transit, 39.9, 116.4, height_m=500)
    assert report["azimuth_deg"] == pytest.approx(180, abs=.0005)
    assert report["altitude_deg"] == pytest.approx(events["transit_elevation_deg"], abs=.0001)
    apparent = passage(planet, DATE, 39.9, 116.4, 500, "builtin")
    assert apparent["rise_utc"] < events["rise_utc"]
    assert apparent["set_utc"] > events["set_utc"]


def test_highest_and_polar_passages():
    e = passage("venus", DATE, -22, -50, 0, "builtin", transit="highest")
    peak = datetime.fromisoformat(e["transit_utc"])
    for offset in (-60, 60):
        assert observe("venus", peak + timedelta(seconds=offset), -22, -50)["altitude_deg"] < e["transit_elevation_deg"]
    polar = passage("mars", DATE, 89.9, 0, 0, "builtin")
    assert polar["rise_utc"] is polar["set_utc"] is polar["next_rise_utc"] is None
    assert polar["transit_utc"] is not None


def test_origins_and_event_settings(tmp_path):
    atlas = MapData(tmp_path, tmp_path, tmp_path)
    try:
        url = "/api/map/mars/ephemeris?when=2026-12-01T08:00&tz=8"
        a = json.loads(atlas.get(url + "&events=1&transit=highest&limb=center&refraction=0").content)
        b = json.loads(atlas.get(url + "&lat=-30").content)
        assert a["geocentric"] == b["geocentric"]
        assert a["distance_au"] != b["distance_au"]
        assert "events" not in b
        assert a["events"] == passage("mars", DATE, 39.9, 116.4, 0, "builtin",
                                      transit="highest", limb="center", refraction=False)
        for bad in ("refraction=9", "limb=bad", "transit=bad"):
            assert atlas.get(url + "&events=1&" + bad).status == 400
    finally:
        atlas.close()
