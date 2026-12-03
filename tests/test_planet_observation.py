"""Check the atlas's station geometry against a JPL Horizons reference epoch."""

from datetime import datetime, timezone
import math
from pathlib import Path
import sys

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from planetlib.observation import observe


# JPL Horizons observer tables at 2026-12-01 00:00 UTC, 116.4E 39.9N, sea level.
# Fields 4, 10, 13, 14, 15 and 24. Longitudes below are converted to signed east,
# and the table's geodetic latitudes are converted to planetocentric in the test.
REFERENCES = [
    ("mercury", 20.186207, 0.8463647, 5.524787, 46.1480,
     (-152.646212, -1.964819), (161.233233, 0.013240), (2440.53, 2438.26)),
    ("venus", 37.237136, 0.2776527, 39.13365, 116.3995,
     (27.484158, -0.211266), (-88.935024, -1.456171), (6051.8, 6051.8)),
    ("mars", 51.374684, 0.8988411, 7.953834, 37.0915,
     (-170.457066, 22.732234), (152.129817, 12.223230), (3396.19, 3376.2)),
]


@pytest.mark.parametrize("body,alt,illum,diameter,phase,subobs,subsolar,radii", REFERENCES)
def test_station_geometry(body, alt, illum, diameter, phase, subobs, subsolar, radii):
    date = datetime(2026, 12, 1, tzinfo=timezone.utc)
    report = observe(body, date, 39.9, 116.4)
    assert report["altitude_deg"] == pytest.approx(alt, abs=.003)
    assert report["illuminated"] == pytest.approx(illum, abs=.0002)
    assert report["angular_diameter_arcsec"] == pytest.approx(diameter, abs=.004)
    assert report["phase_angle_deg"] == pytest.approx(phase, abs=.009)
    for key, (lon, lat) in [("subobserver", subobs), ("subsolar", subsolar)]:
        spherical = math.degrees(math.atan(math.tan(math.radians(lat)) * (radii[1] / radii[0])**2))
        assert report[key] == pytest.approx([lon, spherical], abs=.015)
    for key in ("basis", "horizon_basis"):
        basis = np.array([report[key][axis] for axis in ("east", "north", "up")])
        assert basis @ basis.T == pytest.approx(np.eye(3), abs=1e-12)
        assert np.linalg.det(basis) == pytest.approx(1)
        assert np.dot(basis[2], report["sun"]) == pytest.approx(2 * report["illuminated"] - 1)
