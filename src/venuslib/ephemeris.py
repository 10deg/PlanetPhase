"""Geocentric Venus observing geometry for the phase page.

The page needs more than a phase percentage: it draws the textured disk with
the terminator in the right place, so this module also returns the orientation
of Venus in the ICRF (the IAU 2015 rotation model) and the screen basis the
renderer and the browser label layer share.

Astropy's builtin ephemeris (ERFA ``plan94``) is used deliberately: no SPICE
kernels, no network, and sub-arcminute positions over 1800-2200 are far better
than a 600-pixel disk needs.  The ``venuslib.ephemeris`` name mirrors the Mars
module so a future SPICE-backed replacement can keep the same response.
"""

from __future__ import annotations

import math
import os
import threading
import warnings
from datetime import datetime, timezone
from typing import Any, Dict, Optional

__all__ = [
    "VENUS_RADIUS_M",
    "available",
    "body_axes",
    "body_lonlat",
    "venus_report",
    "EphemerisUnavailable",
]

AU_M = 149_597_870_700.0
C_M_S = 299_792_458.0
ARCSEC_PER_RAD = 206_264.80624709636
VENUS_RADIUS_M = 6_051_800.0
VENUS_SEMIMAJOR_AXIS_AU = 0.723332
GM_SUN_M3_S2 = 1.32712440018e20
J2000_JD = 2_451_545.0

#: IAU 2015 Venus rotation elements (Archinal et al. 2018).
VENUS_ALPHA0_DEG = 272.76
VENUS_DELTA0_DEG = 67.16
VENUS_W0_DEG = 160.0
VENUS_W_RATE_DEG_PER_DAY = -1.4813688

_lock = threading.RLock()
_cache: Dict[Any, Dict[str, Any]] = {}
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
            os.environ.setdefault(
                "XDG_CACHE_HOME",
                str(__import__("pathlib").Path(__file__).resolve().parents[2] / "cache"),
            )
            from astropy.utils import iers
            iers.conf.auto_download = False
            iers.conf.auto_max_age = None
            iers.conf.iers_degraded_accuracy = "ignore"
            warnings.filterwarnings("ignore", module=r"astropy\..*")
            from astropy.coordinates import get_body_barycentric, solar_system_ephemeris
            from astropy.time import Time
            from astropy import units as u
            solar_system_ephemeris.set("builtin")
            _astropy = {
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


def _sub(a, b):
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def _norm(v) -> float:
    return math.sqrt(sum(part * part for part in v))


def _unit(v):
    length = _norm(v)
    if length <= 0:
        return (0.0, 0.0, 0.0)
    return (v[0] / length, v[1] / length, v[2] / length)


def _dot(a, b) -> float:
    return sum(x * y for x, y in zip(a, b))


def _cross(a, b):
    return (
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    )


def _angle(a, b) -> float:
    denominator = _norm(a) * _norm(b)
    if denominator <= 0:
        return 0.0
    cosine = max(-1.0, min(1.0, _dot(a, b) / denominator))
    return math.degrees(math.acos(cosine))


def body_axes(jd_tdb: float):
    """IAU 2015 Venus body axes as columns in the ICRF.

    ``bz`` is the north pole, ``bx`` the prime meridian and ``by`` 90 degrees
    east of it.  The matrix is body-fixed -> ICRF, which is the direction the
    renderer and the label layer both need.
    """
    days = float(jd_tdb) - J2000_JD
    alpha = math.radians(VENUS_ALPHA0_DEG)
    delta = math.radians(VENUS_DELTA0_DEG)
    W = math.radians(VENUS_W0_DEG + VENUS_W_RATE_DEG_PER_DAY * days)
    north = (math.cos(delta) * math.cos(alpha),
             math.cos(delta) * math.sin(alpha),
             math.sin(delta))
    node = (-math.sin(alpha), math.cos(alpha), 0.0)
    east = _cross(north, node)
    bx = tuple(math.cos(W) * node[i] + math.sin(W) * east[i] for i in range(3))
    by = tuple(-math.sin(W) * node[i] + math.cos(W) * east[i] for i in range(3))
    return (bx, by, north)


def body_lonlat(direction, axes) -> Dict[str, float]:
    """Planetocentric east longitude and latitude of an ICRF direction."""
    bx, by, bz = axes
    x = _dot(direction, bx)
    y = _dot(direction, by)
    z = max(-1.0, min(1.0, _dot(direction, bz)))
    lon = math.degrees(math.atan2(y, x))
    lon = ((lon + 180.0) % 360.0) - 180.0
    if lon == -180.0:
        lon = 180.0
    return {"lon": lon, "lat": math.degrees(math.asin(z))}


def _screen_basis(view, axes):
    """Screen right/up with the body's north pole projected upwards.

    The disk is therefore a globe view with Venus north up; the phase itself is
    a rotation of the same geometry and is not changed by this choice.
    """
    north = axes[2]
    up = _sub(north, tuple(_dot(north, view) * view[i] for i in range(3)))
    if _norm(up) < 1e-9:
        up = (0.0, 0.0, 1.0)
    up = _unit(up)
    right = _unit(_cross(up, view))
    return right, up, view


def _phase_angle_limit(when_utc: datetime) -> None:
    year = when_utc.year
    if year < 1800 or year > 2199:
        raise ValueError("日期超出内置星历范围（1800–2199）")


def venus_report(when_utc: datetime) -> Dict[str, Any]:
    """All numbers and geometry the phase page needs for one instant.

    The observer is geocentric.  From anywhere on Earth the phase angle differs
    by well under an arcminute, so an observer location would add controls
    without changing the picture.
    """
    if when_utc.tzinfo is None:
        when_utc = when_utc.replace(tzinfo=timezone.utc)
    when_utc = when_utc.astimezone(timezone.utc)
    _phase_angle_limit(when_utc)
    key = when_utc.replace(second=0, microsecond=0)
    with _lock:
        cached = _cache.get(key)
        if cached is not None:
            copy = dict(cached)
            copy["when_utc"] = when_utc.isoformat()
            return copy

    astro = _ensure()
    Time = astro["Time"]
    u = astro["u"]
    get_body_barycentric = astro["get_body_barycentric"]
    solar_system_ephemeris = astro["solar_system_ephemeris"]

    moment = Time(when_utc, scale="utc")
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        with solar_system_ephemeris.set("builtin"):
            earth = _vec(get_body_barycentric("earth", moment))
            venus = _vec(get_body_barycentric("venus", moment))
            sun = _vec(get_body_barycentric("sun", moment))

    to_earth = _sub(earth, venus)
    to_sun = _sub(sun, venus)
    earth_to_venus = _sub(venus, earth)
    earth_to_sun = _sub(sun, earth)
    view = _unit(to_earth)
    sun_dir = _unit(to_sun)
    distance_m = _norm(to_earth) * AU_M
    heliocentric = _norm(_sub(venus, sun))
    phase = _angle(to_sun, to_earth)
    illuminated = 0.5 * (1.0 + math.cos(math.radians(phase)))
    angular_diameter = 2.0 * VENUS_RADIUS_M / distance_m * ARCSEC_PER_RAD
    elongation = _angle(earth_to_sun, earth_to_venus)
    magnitude = (-4.384 + 5.0 * math.log10(max(1e-9, heliocentric * _norm(to_earth)))
                 + 0.0009 * phase + 0.000239 * phase * phase
                 - 0.00000065 * phase ** 3)
    orbital_speed = math.sqrt(max(0.0, GM_SUN_M3_S2 * (
        2.0 / (heliocentric * AU_M) - 1.0 / (VENUS_SEMIMAJOR_AXIS_AU * AU_M)
    ))) / 1000.0

    axes = body_axes(float(moment.tdb.jd))
    subsolar = body_lonlat(sun_dir, axes)
    subobserver = body_lonlat(view, axes)
    right, up, screen_view = _screen_basis(view, axes)

    # East/west elongation from the geocentric right ascension difference is
    # enough to say whether Venus is the evening or morning star.
    venus_ra = math.atan2(earth_to_venus[1], earth_to_venus[0])
    sun_ra = math.atan2(earth_to_sun[1], earth_to_sun[0])
    delta_ra = math.degrees((venus_ra - sun_ra + math.pi) % (2 * math.pi) - math.pi)
    if elongation < 3.0:
        apparition = "合"
    elif delta_ra > 0:
        apparition = "昏星"
    else:
        apparition = "晨星"

    report = {
        "available": True,
        "ephemeris": "astropy builtin (ERFA plan94)",
        "when_utc": when_utc.isoformat(),
        "distance_au": round(_norm(to_earth), 8),
        "distance_km": round(distance_m / 1000.0, 1),
        "heliocentric_au": round(heliocentric, 8),
        "orbital_speed_km_s": round(orbital_speed, 3),
        "light_time_s": round(distance_m / C_M_S, 3),
        "angular_diameter_arcsec": round(angular_diameter, 3),
        "phase_angle_deg": round(phase, 4),
        "illuminated": round(illuminated, 6),
        "magnitude": round(magnitude, 2),
        "elongation_deg": round(elongation, 3),
        "apparition": apparition,
        "subsolar": {k: round(v, 4) for k, v in subsolar.items()},
        "subobserver": {k: round(v, 4) for k, v in subobserver.items()},
        "body_axes": [[round(component, 9) for component in axis] for axis in axes],
        "screen": {
            "right": [round(component, 9) for component in right],
            "up": [round(component, 9) for component in up],
            "view": [round(component, 9) for component in screen_view],
        },
        "sun": [round(component, 9) for component in sun_dir],
        "view": [round(component, 9) for component in view],
        "radius_m": VENUS_RADIUS_M,
    }
    with _lock:
        _cache[key] = report
        _cache_order.append(key)
        while len(_cache_order) > 96:
            old = _cache_order.pop(0)
            _cache.pop(old, None)
    return dict(report)


def _self_check() -> None:  # pragma: no cover - convenience for the CLI
    import json
    when = datetime.now(timezone.utc)
    print(json.dumps(venus_report(when), ensure_ascii=False, indent=2))


if __name__ == "__main__":  # pragma: no cover
    _self_check()
