from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
import sys

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from marslib.ephemeris import available, mars_report  # noqa: E402


pytestmark = pytest.mark.skipif(not available(), reason="astropy is not installed")


def test_2025_opposition_is_close():
    # 2025-01-16 was a Mars opposition; the built-in ephemeris should put the
    # disk a little under 15 arcseconds across at about 0.64 AU.
    report = mars_report(datetime(2025, 1, 16, tzinfo=timezone.utc), 39.9, 116.4)
    assert report["distance_au"] == pytest.approx(0.6436, abs=0.01)
    assert report["angular_diameter_arcsec"] == pytest.approx(14.55, abs=0.6)
    assert report["phase_angle_deg"] < 5
    assert report["illuminated"] > 0.99
    assert report["light_time_s"] == pytest.approx(
        report["distance_au"] * 499.0048, rel=0.01
    )


def test_report_has_horizontal_and_equatorial_fields():
    report = mars_report(datetime(2026, 11, 13, 13, 41, tzinfo=timezone.utc), 39.9, 116.4)
    assert -90 <= report["altitude_deg"] <= 90
    assert 0 <= report["azimuth_deg"] < 360
    assert 0 <= report["ra_deg"] < 360
    assert -90 <= report["dec_deg"] <= 90
    assert report["ephemeris"].startswith("astropy")
    assert 20 <= report["orbital_speed_km_s"] <= 26
