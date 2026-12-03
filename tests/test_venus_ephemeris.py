from __future__ import annotations

import math
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from venuslib import ephemeris  # noqa: E402

pytestmark = pytest.mark.skipif(
    not ephemeris.available(),
    reason="astropy builtin ephemeris is not installed",
)


def _when(text: str) -> datetime:
    return datetime.fromisoformat(text.replace("Z", "+00:00"))


def _dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def test_greatest_elongation_january_2025():
    report = ephemeris.venus_report(_when("2025-01-10T00:00:00Z"))
    assert report["available"] is True
    assert report["illuminated"] == pytest.approx(0.51, abs=0.02)
    assert report["phase_angle_deg"] == pytest.approx(88.8, abs=0.5)
    assert report["elongation_deg"] == pytest.approx(47.2, abs=0.5)
    assert report["apparition"] == "昏星"
    assert 24.0 < report["angular_diameter_arcsec"] < 25.0
    assert -4.6 < report["magnitude"] < -4.2


def test_phases_are_consistent_with_the_angle():
    for text in ("2025-01-10T00:00:00Z", "2026-06-01T00:00:00Z",
                 "2026-11-23T00:00:00Z"):
        report = ephemeris.venus_report(_when(text))
        phase = report["phase_angle_deg"]
        expected = 0.5 * (1.0 + math.cos(math.radians(phase)))
        assert report["illuminated"] == pytest.approx(expected, abs=1e-5)
        assert 0.0 <= report["illuminated"] <= 1.0
        assert 0.0 <= report["phase_angle_deg"] <= 180.0
        assert 0.0 <= report["elongation_deg"] <= 180.0
        assert report["distance_au"] > 0.0
        assert report["heliocentric_au"] > 0.0
        assert report["light_time_s"] > 0.0


def test_gibbous_and_crescent_seasons():
    gibbous = ephemeris.venus_report(_when("2026-06-01T00:00:00Z"))
    assert gibbous["phase_angle_deg"] == pytest.approx(53.8, abs=0.3)
    assert gibbous["illuminated"] == pytest.approx(0.795, abs=0.005)
    assert gibbous["apparition"] == "昏星"

    crescent = ephemeris.venus_report(_when("2026-11-23T00:00:00Z"))
    assert crescent["phase_angle_deg"] == pytest.approx(125.7, abs=0.3)
    assert crescent["illuminated"] == pytest.approx(0.208, abs=0.005)
    assert crescent["apparition"] == "晨星"


def test_body_axes_are_an_iau_frame():
    axes = ephemeris.body_axes(2_451_545.0)
    for first in range(3):
        for second in range(3):
            assert _dot(axes[first], axes[second]) == pytest.approx(
                1.0 if first == second else 0.0, abs=1e-12)
    pole = axes[2]
    ra = math.degrees(math.atan2(pole[1], pole[0])) % 360.0
    dec = math.degrees(math.asin(pole[2]))
    assert ra == pytest.approx(ephemeris.VENUS_ALPHA0_DEG, abs=1e-9)
    assert dec == pytest.approx(ephemeris.VENUS_DELTA0_DEG, abs=1e-9)


def test_body_longitude_increases_at_the_retrograde_rate():
    axes_a = ephemeris.body_axes(2_451_545.0)
    axes_b = ephemeris.body_axes(2_451_546.0)
    node = (-math.sin(math.radians(ephemeris.VENUS_ALPHA0_DEG)),
            math.cos(math.radians(ephemeris.VENUS_ALPHA0_DEG)), 0.0)
    lon_a = ephemeris.body_lonlat(node, axes_a)["lon"]
    lon_b = ephemeris.body_lonlat(node, axes_b)["lon"]
    delta = (lon_b - lon_a + 180.0) % 360.0 - 180.0
    assert delta == pytest.approx(1.4813688, abs=1e-9)


def test_subsolar_latitude_stays_near_the_equator():
    for year in (2025, 2026, 2027):
        report = ephemeris.venus_report(datetime(year, 3, 1, tzinfo=timezone.utc))
        assert abs(report["subsolar"]["lat"]) < 2.8
        assert -180.0 <= report["subsolar"]["lon"] <= 180.0
        assert -90.0 <= report["subobserver"]["lat"] <= 90.0


def test_report_geometry_is_normalised():
    report = ephemeris.venus_report(_when("2026-06-01T00:00:00Z"))
    for key in ("right", "up", "view", "sun"):
        vector = report["screen"][key] if key in report["screen"] else report[key]
        assert math.sqrt(_dot(vector, vector)) == pytest.approx(1.0, abs=1e-6)
    assert _dot(report["screen"]["right"], report["screen"]["up"]) == pytest.approx(0.0, abs=1e-6)
    assert _dot(report["screen"]["right"], report["screen"]["view"]) == pytest.approx(0.0, abs=1e-6)
    assert _dot(report["screen"]["up"], report["screen"]["view"]) == pytest.approx(0.0, abs=1e-6)


def test_cache_returns_independent_dicts():
    moment = _when("2026-06-01T00:00:00Z")
    first = ephemeris.venus_report(moment)
    first["illuminated"] = -1.0
    second = ephemeris.venus_report(moment)
    assert second["illuminated"] > 0.0


def test_out_of_range_date_is_rejected():
    with pytest.raises(ValueError):
        ephemeris.venus_report(datetime(1700, 1, 1, tzinfo=timezone.utc))


def test_minute_cache_reports_the_requested_instant():
    base = _when("2026-06-01T00:00:00Z")
    a = ephemeris.venus_report(base)
    later = base + timedelta(seconds=20)
    b = ephemeris.venus_report(later)
    assert b["when_utc"] == later.isoformat()
    assert a["illuminated"] == b["illuminated"]
