"""Retarded illumination and a topocentric view in the IAU body-fixed frame."""

from datetime import datetime, timedelta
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
from erfa import ErfaWarning, ecm06

from .catalog import PLANETS


iers.conf.auto_download = False
iers.conf.auto_max_age = None
iers.conf.iers_degraded_accuracy = "ignore"
LIGHT_SPEED = c.to_value(u.km / u.s)
EPHEMERIS = "builtin"

# IAU WGCCRE 2015 rotational elements as implemented by NAIF pck00011.
# Earth system arguments E1...E13 (degrees, degrees/Julian century)
# with the Moon's pole RA, declination and prime meridian coefficients.
MOON_ROTATION = (
    (125.045, -1935.5364525, -3.8787, 1.5419, 3.5610),
    (250.089, -3871.072905, -0.1204, 0.0239, 0.1208),
    (260.008, 475263.3328725, 0.0700, -0.0278, -0.0642),
    (176.625, 487269.629985, -0.0172, 0.0068, 0.0158),
    (357.529, 35999.0509575, 0, 0, 0.0252),
    (311.589, 964468.49931, 0.0072, -0.0029, -0.0066),
    (134.963, 477198.869325, 0, 0.0009, -0.0047),
    (276.617, 12006.300765, 0, 0, -0.0046),
    (34.226, 63863.5132425, 0, 0, 0.0028),
    (15.134, -5806.6093575, -0.0052, 0.0008, 0.0052),
    (119.743, 131.84064, 0, 0, 0.0040),
    (239.961, 6003.1503825, 0, 0, 0.0019),
    (25.053, 473327.79642, 0.0043, -0.0009, -0.0044),
)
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
# NAIF pck00011, Jupiter's JA...JE arguments and pole corrections.
JUPITER_POLE = (
    (99.360714, 4850.4046, .000117, .000050),
    (175.895369, 1191.9605, .000938, .000404),
    (300.323162, 262.5475, .001432, .000617),
    (114.012305, 6070.2476, .000030, -.000013),
    (49.511251, 64.3000, .002150, .000926),
)


def unit(vector):
    return vector / np.linalg.norm(vector)


def body_frame(planet, days):
    centuries = days / 36525

    def periodic(terms, interval, trig=math.sin):
        return sum(amplitude * trig(math.radians((angle + rate * interval) % 360))
                   for angle, rate, amplitude in terms)

    if planet == "moon":
        ra = 269.9949 + 0.0031 * centuries
        dec = 66.5392 + 0.0130 * centuries
        meridian = 38.3213 + 13.17635815 * days - 1.4e-12 * days**2
        for angle0, rate, x, y, z in MOON_ROTATION:
            argument = math.radians((angle0 + rate * centuries) % 360)
            ra += x * math.sin(argument)
            dec += y * math.cos(argument)
            meridian += z * math.sin(argument)
    elif planet == "mercury":
        ra = 281.0103 - 0.0328 * centuries
        dec = 61.4155 - 0.0049 * centuries
        meridian = 329.5988 + 6.1385108 * days + periodic(MERCURY_LIBRATION, days)
    elif planet == "venus":
        ra, dec, meridian = 272.76, 67.16, 160.20 - 1.4813688 * days
    elif planet == "mars":
        ra = 317.269202 - 0.10927547 * centuries + periodic(MARS_RA, centuries)
        dec = 54.432516 - 0.05827105 * centuries + periodic(MARS_DEC, centuries, math.cos)
        meridian = 176.049863 + 350.891982443297 * days + periodic(MARS_PM, centuries)
    elif planet == "jupiter":
        ra = 268.056595 - .006499 * centuries
        dec = 64.495303 + .002413 * centuries
        meridian = 284.95 + 870.536 * days
        for angle0, rate, x, y in JUPITER_POLE:
            argument = math.radians((angle0 + rate * centuries) % 360)
            ra += x * math.sin(argument)
            dec += y * math.cos(argument)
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


def north_angles_deg(right, top, pole):
    """Directions of both north poles, clockwise from zenith on the visible disc."""
    def bearing(x, y, fallback=0.):
        return math.degrees(math.atan2(x, y)) if math.hypot(x, y) >= 1e-10 else fallback

    celestial = bearing(right[2], top[2])
    return {"celestial": celestial, "pole": bearing(right @ pole, top @ pole, celestial)}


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


def _lunar_longitude_difference(moment, ephemeris):
    """Geocentric ecliptic longitude difference of date, in degrees."""
    matrix = ecm06(moment.tt.jd1, moment.tt.jd2)
    earth = get_body_barycentric("earth", moment, ephemeris=ephemeris)

    def longitude(body):
        position = get_body_barycentric(body, moment, ephemeris=ephemeris)
        return lon_lat(matrix @ (position - earth).xyz.to_value(u.km))[0]

    return (longitude("moon") - longitude("sun")) % 360


@lru_cache(maxsize=256)
def lunar_phase(when, ephemeris, illuminated, start=None):
    """Use the preceding conjunction, not a constant fraction of a mean month."""
    moment = Time(when)
    difference = _lunar_longitude_difference(moment, ephemeris)
    # A user-supplied SPK may start after the previous conjunction.
    age = difference * 29.53059 / 360
    for _ in range(7):
        if start and when - timedelta(days=age) < start:
            age = None
            break
        candidate = moment - age * u.day
        error = (_lunar_longitude_difference(candidate, ephemeris) + 180) % 360 - 180
        if abs(error) < 0.0001:
            break
        age += error * 29.53059 / 360
    # Tsukikage age bands, with the same near-new/full illumination override.
    # Only use a mean-month estimate for naming if conjunction is out of range.
    days = difference * 29.53059 / 360 if age is None else age
    bands = ((1, "新月"), (6.5, "蛾眉月"), (8.5, "上弦月"), (13.5, "盈凸月"),
             (15.5, "满月"), (20.5, "亏凸月"), (22.5, "下弦月"), (28.5, "残月"))
    name = next((name for limit, name in bands if days < limit), "新月")
    if illuminated >= .99 or illuminated <= .01:
        name = "满月" if illuminated >= .99 else "新月"
    return {"phase_name": name, "elongation_ecliptic_deg": difference,
            "age_days": None if age is None else max(0.0, age)}


def apparent_magnitude(planet, phase_deg, distance_km, heliocentric_au):
    """Approximate whole-disk visual magnitude above the atmosphere."""
    a = phase_deg
    if planet == "moon":
        # Allen (1976), as used by Tsukikage. Poor near new Moon.
        return -12.73 + .026 * a + 4e-9 * a**4 + 5 * math.log10(distance_km / 384400)

    # Mallama & Hilton (2018), eqs. 2–4 and 6, https://arxiv.org/abs/1808.01973
    # Use the observer's distance, omitting Mars's rotation and seasonal terms.
    if planet == "mercury":
        v = (-.613 + .063280 * a - .0016336 * a**2 + 3.3644e-5 * a**3
             - 3.4265e-7 * a**4 + 1.6893e-9 * a**5 - 3.0334e-12 * a**6)
    elif planet == "venus":
        if a <= 163.7:
            v = -4.384 - .001044 * a + .0003687 * a**2 - 2.814e-6 * a**3 + 8.938e-9 * a**4
        else:
            v = 236.05828 - 2.81914 * a + .00839034 * a**2
    elif planet == "mars":
        v = -1.601 + .02267 * a - .0001302 * a**2
    else:
        raise ValueError(f"No magnitude model for {planet}")
    return v + 5 * math.log10(heliocentric_au * distance_km * u.km.to(u.au))


@lru_cache(maxsize=256)
def observe(planet: str, when: datetime, latitude: float, longitude: float, ephemeris=EPHEMERIS, *, height_m=0):
    """East-positive observer coordinates in degrees, geometric (airless) altitude."""
    model = PLANETS[planet]
    moment = Time(when, scale="utc")
    station = EarthLocation.from_geodetic(longitude * u.deg, latitude * u.deg, height_m * u.m)
    above_station = EarthLocation.from_geodetic(longitude * u.deg, latitude * u.deg, (height_m + 1000) * u.m)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", ErfaWarning)
        warnings.filterwarnings("ignore", message="Tried to get polar motions", category=AstropyWarning)
        position, _ = station.get_gcrs_posvel(moment)
        above_position, _ = above_station.get_gcrs_posvel(moment)
        zenith = (above_position - position).xyz.to_value(u.km)
        earth = get_body_barycentric("earth", moment, ephemeris=ephemeris).xyz.to_value(u.km)
        observer = earth + position.xyz.to_value(u.km)
        geo_emission = _at_retarded_time(planet, moment, earth, ephemeris)
        geo_center = get_body_barycentric(planet, geo_emission, ephemeris=ephemeris).xyz.to_value(u.km)
        geo_light = _at_retarded_time("sun", geo_emission, geo_center, ephemeris)
        geo_sun = get_body_barycentric("sun", geo_light, ephemeris=ephemeris).xyz.to_value(u.km)
        geo_distance = float(np.linalg.norm(earth - geo_center))
        geo_up = unit(earth - geo_center)
        geo_phase = angle(geo_up, unit(geo_sun - geo_center))
        geo_days = (geo_emission.tdb.jd1 - 2451545.0) + geo_emission.tdb.jd2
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
    heliocentric_au = float(np.linalg.norm(solar_vector)) * u.km.to(u.au)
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
        "geocentric": {
            "distance_km": geo_distance,
            "angular_diameter_arcsec": math.degrees(2 * math.asin(model.radius_km / geo_distance)) * 3600,
            "distance_au": geo_distance * u.km.to(u.au),
            "phase_angle_deg": geo_phase,
            "illuminated": (1 + math.cos(math.radians(geo_phase))) / 2,
            "subobserver": lon_lat(body_frame(planet, geo_days) @ geo_up),
        },
        "ephemeris": "Astropy / ERFA",
        "distance_km": distance,
        "distance_au": distance * u.km.to(u.au),
        "heliocentric_au": heliocentric_au,
        "magnitude": apparent_magnitude(planet, phase, distance, heliocentric_au),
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
        "north_angles_deg": north_angles_deg(horizon_right, horizon_up, frame[2]),
        "basis": {"up": (frame @ up).tolist(), "east": (frame @ right).tolist(),
                  "north": (frame @ north).tolist()},
        "horizon_basis": {"up": (frame @ up).tolist(), "east": (frame @ horizon_right).tolist(),
                          "north": (frame @ horizon_up).tolist()},
    }


# Equatorial radii (km) and outer planet north poles from NAIF pck00011.
# https://naif.jpl.nasa.gov/pub/naif/generic_kernels/pck/pck00011.tpc
SKY_RADII = {"sun": 695700, "jupiter": 71492, "saturn": 60268, "uranus": 25559, "neptune": 24764}


def outer_pole(planet, days):
    """Only the pole is needed for bodies without a longitude-dependent texture."""
    t = days / 36525
    if planet == "saturn":
        ra, dec = 40.589 - .036 * t, 83.537 - .004 * t
    elif planet == "uranus":
        ra, dec = 257.311, -15.175
    elif planet == "neptune":
        n = math.radians(357.85 + 52.316 * t)
        ra, dec = 299.36 + .70 * math.sin(n), 43.46 - .51 * math.cos(n)
    else:
        raise ValueError(f"unknown pole: {planet}")
    ra, dec = np.radians([ra, dec])
    return np.array([math.cos(ra) * math.cos(dec), math.sin(ra) * math.cos(dec), math.sin(dec)])


def saturn_ring(pole, right, top, observer, light):
    """Saturn's spin axis in the same right/up/towards-observer frame as the disc."""
    return {
        "pole": [float(axis @ pole) for axis in (right, top, observer)],
        "opening_deg": math.degrees(math.asin(float(observer @ pole))),
        "solar_opening_deg": math.degrees(math.asin(float(light @ pole))),
    }


@lru_cache(maxsize=32)
def sky_positions(when, latitude, longitude, ephemeris=EPHEMERIS, *, height_m=0):
    """Airless topocentric directions and frames for textured or ringed bodies."""
    bodies = {}
    for key in PLANETS:
        report = observe(key, when, latitude, longitude, ephemeris, height_m=height_m)
        bodies[key] = {k: report[k] for k in (
            "altitude_deg", "azimuth_deg", "illuminated", "sun", "horizon_basis",
            "basis", "north_angles_deg", "angular_diameter_arcsec", "distance_km", "magnitude", "elongation_deg")}

    moment = Time(when, scale="utc")
    station = EarthLocation.from_geodetic(longitude * u.deg, latitude * u.deg, height_m * u.m)
    horizontal = AltAz(obstime=moment, location=station, pressure=0 * u.hPa)
    fallback = []
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", ErfaWarning)
        warnings.filterwarnings("ignore", message="Tried to get polar motions", category=AstropyWarning)
        sun = get_body("sun", moment, station, ephemeris=ephemeris)
        above = EarthLocation.from_geodetic(station.lon, station.lat, station.height + 1000 * u.m)
        zenith = unit((above.get_gcrs_posvel(moment)[0] - station.get_gcrs_posvel(moment)[0]).xyz.value)
        for key, radius in SKY_RADII.items():
            try:
                target = sun if key == "sun" else get_body(key, moment, station, ephemeris=ephemeris)
            except (KeyError, ValueError):
                # Imported SPKs are required to cover only the four maps.
                if ephemeris == EPHEMERIS:
                    raise
                target = get_body(key, moment, station, ephemeris=EPHEMERIS)
                fallback.append(key)
            altaz = target.transform_to(horizontal)
            distance = float(target.distance.to_value(u.km))
            row = {"altitude_deg": float(altaz.alt.deg), "azimuth_deg": float(altaz.az.deg),
                   "distance_km": distance,
                   "angular_diameter_arcsec": 7200 * math.degrees(math.asin(radius / distance))}
            if key != "sun":
                # The apparent geocentric axes are shared by both sight lines.
                # Resolve the phase at the planet, not the elongation on Earth.
                p = target.cartesian.xyz.to_value(u.au)
                s = sun.cartesian.xyz.to_value(u.au)
                observer, light = unit(-p), unit(s - p)
                row["illuminated"] = (1 + float(np.clip(observer @ light, -1, 1))) / 2
                right, top = tangent_basis(observer, zenith)
                days = (moment - target.distance / c).tdb.jd - 2451545.0
                if key == "jupiter":
                    frame = body_frame(key, days)
                    pole = frame[2]
                    row["horizon_basis"] = {"east": (frame @ right).tolist(),
                                            "north": (frame @ top).tolist(),
                                            "up": (frame @ observer).tolist()}
                    row["sun"] = (frame @ light).tolist()
                else:
                    pole = outer_pole(key, days)
                    if key == "saturn":
                        row["ring"] = saturn_ring(pole, right, top, observer, light)
                row["north_angles_deg"] = north_angles_deg(right, top, pole)
            bodies[key] = row
    return {"when_utc": when.isoformat(), "bodies": bodies, "fallback": fallback}
