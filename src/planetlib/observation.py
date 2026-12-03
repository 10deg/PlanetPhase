"""Retarded illumination and a topocentric view in the IAU body-fixed frame."""

from datetime import datetime
from functools import lru_cache
import math
import warnings

import numpy as np
from astropy import units as u
from astropy.constants import c
from astropy.coordinates import (
    AltAz, EarthLocation, get_body, get_body_barycentric, get_body_barycentric_posvel,
)
from astropy.time import Time
from astropy.utils import iers
from astropy.utils.exceptions import AstropyWarning
from erfa import ErfaWarning

from .catalog import PLANETS


iers.conf.auto_download = False
iers.conf.auto_max_age = None
iers.conf.iers_degraded_accuracy = "ignore"
LIGHT_SPEED = c.to_value(u.km / u.s)
EPHEMERIS = "builtin"

# IAU WGCCRE 2015 rotational elements as implemented by NAIF pck00011.
MERCURY_LIBRATION = (
    (174.7910857, 4.092335, 0.01067257),
    (349.5821714, 8.184670, -0.00112309),
    (164.3732571, 12.277005, -0.00011040),
    (339.1643429, 16.369340, -0.00002539),
    (153.9554286, 20.461675, -0.00000571),
)
MARS_RA = (
    (198.991226, 19139.4819985, 0.000068),
    (226.292679, 38280.8511281, 0.000238),
    (249.663391, 57420.7251593, 0.000052),
    (266.183510, 76560.6367950, 0.000009),
    (79.398797, 0.5042615, 0.419057),
)
MARS_DEC = (
    (122.433576, 19139.9407476, 0.000051),
    (43.058401, 38280.8753272, 0.000141),
    (57.663379, 57420.7517205, 0.000031),
    (79.476401, 76560.6495004, 0.000005),
    (166.325722, 0.5042615, 1.591274),
)
MARS_PM = (
    (129.071773, 19140.0328244, 0.000145),
    (36.352167, 38281.0473591, 0.000157),
    (56.668646, 57420.9295360, 0.000040),
    (67.364003, 76560.2552215, 0.000001),
    (104.792680, 95700.4387578, 0.000001),
    (95.391654, 0.5042615, 0.584542),
)


def unit(vector):
    return vector / np.linalg.norm(vector)


def body_frame(planet, days):
    centuries = days / 36525

    def periodic(terms, interval, trig=math.sin):
        return sum(amplitude * trig(math.radians((angle + rate * interval) % 360))
                   for angle, rate, amplitude in terms)

    if planet == "mercury":
        ra = 281.0103 - 0.0328 * centuries
        dec = 61.4155 - 0.0049 * centuries
        meridian = 329.5988 + 6.1385108 * days + periodic(MERCURY_LIBRATION, days)
    elif planet == "venus":
        ra, dec, meridian = 272.76, 67.16, 160.20 - 1.4813688 * days
    elif planet == "mars":
        ra = 317.269202 - 0.10927547 * centuries + periodic(MARS_RA, centuries)
        dec = 54.432516 - 0.05827105 * centuries + periodic(MARS_DEC, centuries, math.cos)
        meridian = 176.049863 + 350.891982443297 * days + periodic(MARS_PM, centuries)
    else:
        raise ValueError(f"unknown planet: {planet}")

    a, d, w = np.radians([ra, dec, meridian % 360])
    pole = np.array([np.cos(d) * np.cos(a), np.cos(d) * np.sin(a), np.sin(d)])
    node = np.array([-np.sin(a), np.cos(a), 0.0])
    equator = np.cross(pole, node)
    prime = np.cos(w) * node + np.sin(w) * equator
    return np.array([prime, np.cross(pole, prime), pole])


def tangent_basis(up, reference):
    north = reference - np.dot(reference, up) * up
    if np.linalg.norm(north) < 1e-12:
        # A reference on the line of sight leaves the position angle undefined.
        axis = np.eye(3)[np.argmin(np.abs(up))]
        north = axis - np.dot(axis, up) * up
    north = unit(north)
    return np.cross(north, up), north


def angle(a, b):
    return math.degrees(math.atan2(np.linalg.norm(np.cross(a, b)), np.dot(a, b)))


def lon_lat(vector):
    x, y, z = vector
    return [math.degrees(math.atan2(y, x)), math.degrees(math.atan2(z, math.hypot(x, y)))]


def _at_retarded_time(name, reception, origin, ephemeris):
    emission = reception
    for _ in range(4):
        position = get_body_barycentric(name, emission, ephemeris=ephemeris).xyz.to_value(u.km)
        delay = np.linalg.norm(position - origin) / LIGHT_SPEED
        emission = reception - delay * u.s
    return emission


@lru_cache(maxsize=256)
def observe(planet: str, when: datetime, latitude: float, longitude: float, ephemeris=EPHEMERIS):
    """East-positive observer coordinates in degrees, geometric (airless) altitude."""
    model = PLANETS[planet]
    moment = Time(when, scale="utc")
    station = EarthLocation.from_geodetic(longitude * u.deg, latitude * u.deg)
    above_station = EarthLocation.from_geodetic(longitude * u.deg, latitude * u.deg, 1000 * u.m)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", ErfaWarning)
        warnings.filterwarnings("ignore", message="Tried to get polar motions", category=AstropyWarning)
        position, _ = station.get_gcrs_posvel(moment)
        above_position, _ = above_station.get_gcrs_posvel(moment)
        zenith = (above_position - position).xyz.to_value(u.km)
        earth = get_body_barycentric("earth", moment, ephemeris=ephemeris).xyz.to_value(u.km)
        observer = earth + position.xyz.to_value(u.km)
        emission = _at_retarded_time(planet, moment, observer, ephemeris)
        center, velocity = get_body_barycentric_posvel(planet, emission, ephemeris=ephemeris)
        center = center.xyz.to_value(u.km)
        solar_time = _at_retarded_time("sun", emission, center, ephemeris)
        sun, solar_velocity = get_body_barycentric_posvel("sun", solar_time, ephemeris=ephemeris)
        solar_vector = sun.xyz.to_value(u.km) - center
        apparent = get_body(planet, moment, station, ephemeris=ephemeris)
        apparent_sun = get_body("sun", moment, station, ephemeris=ephemeris)
        horizontal = apparent.transform_to(AltAz(obstime=moment, location=station, pressure=0 * u.hPa))

    sightline = observer - center
    distance = float(np.linalg.norm(sightline))
    up = unit(sightline)
    sun_direction = unit(solar_vector)
    phase = angle(up, sun_direction)
    days = (emission.tdb.jd1 - 2451545.0) + emission.tdb.jd2
    frame = body_frame(planet, days)
    right, north = tangent_basis(up, np.array([0., 0., 1.]))
    horizon_right, horizon_up = tangent_basis(up, unit(zenith))
    subobserver = lon_lat(frame @ up)
    subsolar = lon_lat(frame @ sun_direction)
    return {
        "when_utc": when.isoformat(),
        "ephemeris": "Astropy / ERFA",
        "distance_au": distance * u.km.to(u.au),
        "heliocentric_au": float(np.linalg.norm(solar_vector)) * u.km.to(u.au),
        "orbital_speed_km_s": float(np.linalg.norm((velocity - solar_velocity).xyz.to_value(u.km / u.s))),
        "light_time_s": distance / LIGHT_SPEED,
        "angular_diameter_arcsec": math.degrees(2 * math.asin(model.radius_km / distance)) * 3600,
        "phase_angle_deg": phase,
        "illuminated": (1 + float(np.dot(up, sun_direction))) / 2,
        "elongation_deg": float(apparent.separation(apparent_sun).deg),
        "ra_deg": float(apparent.ra.deg),
        "dec_deg": float(apparent.dec.deg),
        "altitude_deg": float(horizontal.alt.deg),
        "azimuth_deg": float(horizontal.az.deg),
        "subobserver": subobserver,
        "subsolar": subsolar,
        "sun": (frame @ sun_direction).tolist(),
        "basis": {"up": (frame @ up).tolist(), "east": (frame @ right).tolist(),
                  "north": (frame @ north).tolist()},
        "horizon_basis": {"up": (frame @ up).tolist(), "east": (frame @ horizon_right).tolist(),
                          "north": (frame @ horizon_up).tolist()},
    }
