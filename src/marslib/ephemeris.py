"""Mars observing data from astropy's built-in solar-system ephemeris.

This is deliberately the *generic* path: no SPICE kernels, no downloaded
ephemeris, no network.  Astropy's ``builtin`` ephemeris (ERFA ``plan94``) is
good to roughly an arcminute over 1800-2200, which is far more than a map's
readout needs; the README records that a precise SPICE-backed calculation can
replace this module later without touching the page.

Astropy's IERS auto-download is disabled before any coordinate call.  A map
must open instantly and offline, and the difference between IERS-B and a fresh
bulletin is at the arcsecond level -- invisible in these readouts.
"""

from __future__ import annotations

import math
import os
import threading
import warnings
from datetime import datetime, timezone
from typing import Optional

__all__ = ["available", "mars_report", "EphemerisUnavailable"]

AU_M = 149_597_870_700.0
C_M_S = 299_792_458.0
ARCSEC_PER_RAD = 206_264.80624709636
MARS_RADIUS_M = 3_396_190.0
GM_SUN_M3_S2 = 1.32712440018e20
MARS_SEMIMAJOR_AXIS_AU = 1.523679

_lock = threading.RLock()
_cache: dict = {}
_cache_order: list = []
_astropy = None
_astropy_error: Optional[str] = None


class EphemerisUnavailable(RuntimeError):
    pass


def _ensure():
    """Import astropy once, configured for offline operation."""
    global _astropy, _astropy_error
    with _lock:
        if _astropy is not None:
            return _astropy
        if _astropy_error is not None:
            raise EphemerisUnavailable(_astropy_error)
        try:
            # Keep astropy's cache inside the project; nothing here needs the
            # network, but this also silences a cache-permission warning when
            # the service runs under a sandboxed user.
            os.environ.setdefault(
                "XDG_CACHE_HOME",
                str(__import__("pathlib").Path(__file__).resolve().parents[2] / "cache"),
            )
            from astropy.utils import iers
            iers.conf.auto_download = False
            iers.conf.auto_max_age = None
            iers.conf.iers_degraded_accuracy = "ignore"
            warnings.filterwarnings("ignore", module=r"astropy\..*")
            from astropy.coordinates import (EarthLocation, AltAz, GCRS,
                                             get_body, get_body_barycentric,
                                             solar_system_ephemeris)
            from astropy.time import Time
            from astropy import units as u
            solar_system_ephemeris.set("builtin")
            _astropy = {
                "EarthLocation": EarthLocation,
                "AltAz": AltAz,
                "get_body": get_body,
                "get_body_barycentric": get_body_barycentric,
                "solar_system_ephemeris": solar_system_ephemeris,
                "Time": Time,
                "u": u,
            }
            return _astropy
        except Exception as error:  # pragma: no cover - depends on install
            _astropy_error = f"星历库不可用：{error}"
            raise EphemerisUnavailable(_astropy_error) from error


def available() -> bool:
    try:
        _ensure()
        return True
    except Exception:
        return False


def _vec(row) -> tuple:
    return (float(row.x.to_value("au")),
            float(row.y.to_value("au")),
            float(row.z.to_value("au")))


def _norm(v) -> float:
    return math.sqrt(sum(part * part for part in v))


def _dot(a, b) -> float:
    return sum(x * y for x, y in zip(a, b))


def _angle(a, b) -> float:
    denominator = _norm(a) * _norm(b)
    if denominator <= 0:
        return 0.0
    cosine = max(-1.0, min(1.0, _dot(a, b) / denominator))
    return math.degrees(math.acos(cosine))


def mars_report(when_utc: datetime, lat_deg: float, lon_deg: float) -> dict:
    """Return the Mars readout for one instant and one terrestrial observer.

    ``when_utc`` must be timezone-aware (or naive, interpreted as UTC);
    ``lon_deg`` is east-positive.
    """
    if when_utc.tzinfo is None:
        when_utc = when_utc.replace(tzinfo=timezone.utc)
    when_utc = when_utc.astimezone(timezone.utc)
    key = (when_utc.replace(second=0, microsecond=0),
           round(float(lat_deg), 2), round(float(lon_deg), 2))
    with _lock:
        cached = _cache.get(key)
        if cached is not None:
            return dict(cached)

    astro = _ensure()
    Time = astro["Time"]
    u = astro["u"]
    EarthLocation = astro["EarthLocation"]
    get_body = astro["get_body"]
    get_body_barycentric = astro["get_body_barycentric"]
    solar_system_ephemeris = astro["solar_system_ephemeris"]
    AltAz = astro["AltAz"]

    moment = Time(when_utc, scale="utc")
    location = EarthLocation.from_geodetic(
        float(lon_deg) * u.deg, float(lat_deg) * u.deg, 0.0 * u.m
    )
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        with solar_system_ephemeris.set("builtin"):
            mars = get_body("mars", moment, location=location)
            sun = get_body("sun", moment, location=location)
            mars_b = get_body_barycentric("mars", moment)
            earth_b = get_body_barycentric("earth", moment)
            sun_b = get_body_barycentric("sun", moment)
            horizontal = mars.transform_to(
                AltAz(obstime=moment, location=location)
            )

    mars_vec = _vec(mars_b)
    earth_vec = _vec(earth_b)
    sun_vec = _vec(sun_b)
    from_mars_sun = tuple(sun_vec[i] - mars_vec[i] for i in range(3))
    from_mars_earth = tuple(earth_vec[i] - mars_vec[i] for i in range(3))
    from_sun_mars = tuple(mars_vec[i] - sun_vec[i] for i in range(3))

    heliocentric = _norm(from_sun_mars)
    geocentric = _norm(from_mars_earth)
    phase = _angle(from_mars_sun, from_mars_earth)
    illuminated = 0.5 * (1.0 + math.cos(math.radians(phase)))
    distance_m = geocentric * AU_M
    angular_diameter = 2.0 * MARS_RADIUS_M / distance_m * ARCSEC_PER_RAD
    magnitude = -1.601 + 5.0 * math.log10(max(1e-9, heliocentric * geocentric)) \
        + 0.016 * phase
    # Vis-viva on Mars' mean orbit: a useful orbital figure that does not need
    # a second ephemeris lookup, and changes little over a season.
    orbital_speed = math.sqrt(max(0.0, GM_SUN_M3_S2 * (
        2.0 / (heliocentric * AU_M) - 1.0 / (MARS_SEMIMAJOR_AXIS_AU * AU_M)
    ))) / 1000.0
    try:
        elongation = float(mars.separation(sun).deg)
    except Exception:
        elongation = None
    try:
        constellation = str(mars.get_constellation())
    except Exception:
        constellation = ""

    report = {
        "available": True,
        "ephemeris": "astropy builtin (ERFA plan94)",
        "when_utc": when_utc.isoformat(),
        "observer": {"lat": float(lat_deg), "lon": float(lon_deg)},
        "distance_au": round(float(mars.distance.to_value(u.au)), 6),
        "distance_km": round(distance_m / 1000.0, 1),
        "heliocentric_au": round(heliocentric, 6),
        "orbital_speed_km_s": round(orbital_speed, 3),
        "light_time_s": round(distance_m / C_M_S, 3),
        "angular_diameter_arcsec": round(angular_diameter, 3),
        "phase_angle_deg": round(phase, 3),
        "illuminated": round(illuminated, 5),
        "magnitude": round(magnitude, 2),
        "elongation_deg": None if elongation is None else round(elongation, 2),
        "ra_deg": round(float(mars.ra.deg), 4),
        "dec_deg": round(float(mars.dec.deg), 4),
        "altitude_deg": round(float(horizontal.alt.deg), 2),
        "azimuth_deg": round(float(horizontal.az.deg), 2),
        "above_horizon": bool(horizontal.alt.deg > 0),
        "constellation": constellation,
    }
    with _lock:
        _cache[key] = report
        _cache_order.append(key)
        while len(_cache_order) > 96:
            old = _cache_order.pop(0)
            _cache.pop(old, None)
    return dict(report)
