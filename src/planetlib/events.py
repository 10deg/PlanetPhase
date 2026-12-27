"""Upper passage and nearby horizon crossings using the active atlas ephemeris."""
from datetime import timedelta
from functools import lru_cache
import math
import warnings

import numpy as np
from astropy import units as u
from astropy.coordinates import EarthLocation, HADec, get_body
from astropy.time import Time
from astropy.utils.exceptions import AstropyWarning
from erfa import ErfaWarning

from .catalog import PLANETS

# Tsukikage's standard horizon correction, applied only to rise and set.
REFRACTION_DEG = 34.341 / 60 * (1013 / 1010)
STEP = 1200


@lru_cache(maxsize=32)
def _track(planet, midnight, latitude, longitude, height, ephemeris):
    """Sample continuous coordinates, avoiding interpolation of wrapped sky angles."""
    station = EarthLocation.from_geodetic(longitude * u.deg, latitude * u.deg, height * u.m)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", ErfaWarning)
        warnings.simplefilter("ignore", AstropyWarning)
        seconds = np.arange(-2 * 86400, 3 * 86400 + STEP, STEP)
        times = Time(midnight) + seconds * u.s
        body = get_body(planet, times, station, ephemeris=ephemeris)
        sky = body.transform_to(HADec(obstime=times, location=station, pressure=0 * u.hPa))
    radius = np.arcsin(PLANETS[planet].radius_km / sky.distance.km)
    return np.stack([np.unwrap(sky.ha.rad), sky.dec.rad, radius])


def _sample(track, seconds):
    """Four-point interpolation at seconds from UTC midnight."""
    t = (np.asarray(seconds) + 2 * 86400) / STEP
    i = np.clip(np.floor(t).astype(int), 1, track.shape[1] - 3)
    f = t - i
    return (track[:, i - 1] * (-f * (f - 1) * (f - 2) / 6)
            + track[:, i] * ((f + 1) * (f - 1) * (f - 2) / 2)
            - track[:, i + 1] * ((f + 1) * f * (f - 2) / 2)
            + track[:, i + 2] * ((f + 1) * f * (f - 1) / 6))


def _crossings(func, grid, rising):
    positive = func(grid) >= 0
    indices = np.flatnonzero((positive[:-1] != positive[1:]) & (positive[1:] == rising))
    if not len(indices):
        return []
    lo, hi = grid[indices], grid[indices + 1]
    for _ in range(16):
        mid = (lo + hi) / 2
        after = (func(mid) >= 0) == rising
        lo, hi = np.where(after, lo, mid), np.where(after, mid, hi)
    return ((lo + hi) / 2).tolist()


def passage(planet, when, latitude, longitude, height, ephemeris,
            *, limb="upper_limb", transit="meridian", refraction=True):
    """Report the nearest transit and its rise/set. Times are UTC."""
    if limb not in ("center", "upper_limb") or transit not in ("meridian", "highest"):
        raise ValueError("无效的升落或中天判据")
    midnight = when.replace(hour=0, minute=0, second=0, microsecond=0)
    ref = (when - midnight).total_seconds()
    track = _track(planet, midnight, latitude, longitude, height, ephemeris)
    phi = math.radians(latitude)

    def elevation(t, horizon=False):
        ha, dec, radius = _sample(track, t)
        vertical = math.sin(phi) * np.sin(dec) + math.cos(phi) * np.cos(dec) * np.cos(ha)
        altitude = np.arcsin(np.clip(vertical, -1, 1))
        if horizon:
            if limb == "upper_limb":
                altitude = altitude + radius
            if refraction:
                altitude = altitude + math.radians(REFRACTION_DEG)
        return altitude

    def horizon(t):
        return elevation(t, True)

    def reference_plane(t):
        if transit == "highest":
            return elevation(t + 1) - elevation(t - 1)
        return -np.sin(_sample(track, t)[0])

    span = 13 * 3600
    peaks = _crossings(reference_plane, np.arange(ref - span, ref + span + 1, 240), False)
    peak = min(peaks, key=lambda t: abs(t - ref), default=None)
    pivot = ref if peak is None else peak
    grid = np.unique(np.append(np.arange(pivot - span, max(ref + 30 * 3600, pivot + span) + 240, 240),
                               [ref, pivot]))
    rises = _crossings(horizon, grid, True)
    sets = _crossings(horizon, grid, False)
    rise = next((t for t in reversed(rises) if pivot - span <= t <= pivot), None)
    setting = next((t for t in sets if pivot <= t <= pivot + span), None)
    following = next((t for t in rises if t > max(ref, rise if rise is not None else ref) + .01), None)

    def iso(t):
        return None if t is None else (midnight + timedelta(seconds=t)).isoformat()

    return {"rise_utc": iso(rise), "transit_utc": iso(peak), "set_utc": iso(setting),
            "transit_elevation_deg": None if peak is None else math.degrees(elevation(peak)),
            "next_rise_utc": iso(following)}
