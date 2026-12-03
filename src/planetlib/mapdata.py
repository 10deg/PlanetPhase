"""Local atlas resources shared by the web service and desktop application."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import re
import sys
from urllib.parse import parse_qs, urlsplit

from dataclasses import dataclass
from math import tau

from marslib.features import FeatureCatalogue
from marslib.pyramid import TileStore
from marslib.raster import TiffRaster
from planetlib.catalog import DEM_WIDTHS, MERCURY_TEXTURE_FILL_SOURCE, PLANETS, dem_texture_path
from planetlib.venus_topography import FILENAME as VENUS_TOPO_FILENAME
from planetlib.venus_topography import SOURCE as VENUS_TOPO_SOURCE
from planetlib.venus_topography import RESOLUTION_M, VenusTopography
from planetlib.dem import PackedDEM

ROOT = Path(__file__).resolve().parents[2]
VERSION = "0.3.0"
STATIC = ROOT / "web" / "map"
STATIC_FILES = {name: "text/javascript; charset=utf-8"
                for name in ("map.js", "geo.js", "observation.js", "labels.js")}
STATIC_FILES["map.css"] = "text/css; charset=utf-8"
TILE = re.compile(r"tile/([0-6])/(\d{1,3})/(\d{1,3})\.jpg")
LANDMARKS = json.loads((ROOT / "data" / "landmarks.json").read_text(encoding="utf-8"))


def parse_number(args, name, default, lower, upper):
    try:
        value = float(args.get(name, [default])[0])
    except (TypeError, ValueError):
        value = float("nan")
    if not lower <= value <= upper:
        raise ValueError(f"{name} 必须在 {lower} 至 {upper} 之间")
    return value


class PlanetMap:
    def __init__(self, key, kernel, data, cache):
        self.key = key
        self.model = PLANETS[key]
        self.features = FeatureCatalogue(data / f"{key}_features.json")
        self.tiles = TileStore(cache / f"{key}_tiles.sqlite")
        self.cache = cache
        self.custom_dem = None
        self.ephemeris_kernel = None
        self.offline_pack = None
        self.offline_error = None
        self.packed_dem = None
        self.color = self.open_raster(kernel / self.model.color)
        self.dem = self.open_raster(kernel / self.model.dem)
        self.dem_fallback = None
        fallback = kernel / VENUS_TOPO_FILENAME
        if key == "venus" and fallback.is_file():
            try:
                self.dem_fallback = VenusTopography(fallback)
            except (OSError, ValueError) as error:
                print(f"{fallback.name}: {error}", file=sys.stderr)

    def open_raster(self, path):
        if not path.is_file():
            return None
        try:
            return TiffRaster(path, radius_m=self.model.radius_km * 1000)
        except (OSError, ValueError) as error:
            print(f"{path.name}: {error}", file=sys.stderr)
            return None

    @staticmethod
    def describe(raster):
        if raster is None:
            return None
        return {"name": raster.name, "resolution_m": round(raster.resolution_m, 1)}

    @staticmethod
    def texture_version(path):
        try:
            return str(path.stat().st_mtime_ns)
        except FileNotFoundError:
            return None

    def dem_path(self, resolution, fill):
        directory = self.custom_dem.directory if self.custom_dem else self.cache
        return dem_texture_path(directory, self.key, resolution, fill)

    @property
    def fill_source(self):
        return self.dem_fallback if not self.custom_dem else None

    def default_dem_path(self):
        if self.fill_source and self.dem_path("high", True).is_file():
            return self.dem_path("high", True)
        high = self.dem_path("high", False)
        if high.is_file():
            return high
        fill = bool(self.fill_source and self.dem_path("low", True).is_file())
        low = self.dem_path("low", fill)
        return low if low.is_file() else self.cache / f"{self.key}_dem.png"

    def health(self):
        self.features.reload()
        cache = self.tiles.info()
        cache.pop("path", None)
        variants = {
            resolution: {
                "width": width, "resolution_m": round(tau * self.model.radius_km * 1000 / width, 1),
                "version": self.texture_version(self.dem_path(resolution, False)),
                "filled_version": self.texture_version(self.dem_path(resolution, True)) if self.fill_source else None,
            }
            for resolution, width in DEM_WIDTHS.items()
        }
        color = self.describe(self.color)
        if not color and cache["available"]:
            color = {"name": self.model.color, "resolution_m": self.model.color_resolution_m}
        dem = self.describe(self.dem)
        if self.custom_dem:
            dem = {"name": self.custom_dem.name, "label": self.custom_dem.name,
                   "resolution_m": self.custom_dem.resolution_m, "custom": True}
        elif dem or variants["high"]["version"] or self.texture_version(self.default_dem_path()):
            dem = dem or {"name": self.model.dem, "resolution_m": self.model.dem_resolution_m}
            dem["label"] = self.model.dem_label
        return {
            "body": self.key, "name": self.model.name, "version": VERSION,
            "service": "planets", "radius_km": self.model.radius_km, "cache": cache,
            "color": color, "dem": dem,
            "color_fallback": MERCURY_TEXTURE_FILL_SOURCE if self.key == "mercury" and cache.get("fallback_mtime_ns") else None,
            "dem_fallback": VENUS_TOPO_SOURCE if self.fill_source else None,
            "dem_texture": self.texture_version(self.default_dem_path()), "dem_variants": variants,
            "relief_range_m": self.model.relief_range_m,
            "darkside": self.model.darkside, "feature_count": len(self.features.features()),
            "feature_errors": self.features.error_count(),
            "ephemeris_kernel": self.ephemeris_kernel.metadata() if self.ephemeris_kernel else None,
            "offline_pack": self.offline_pack,
            "offline_error": self.offline_error,
        }

    def catalogue(self, reload=False):
        self.features.reload(force=reload)
        result = self.features.payload()
        landmarks = LANDMARKS[self.key]
        for feature in result["features"]:
            if landmarks.get(feature["id"]) == feature["name_en"]:
                feature["priority"] = "landmark"
        result["source"] = self.features.path.name
        return result

    def point(self, args):
        lon = parse_number(args, "lon", None, -180, 180)
        lat = parse_number(args, "lat", None, -90, 90)
        radius = int(parse_number(args, "radius", 2, 0, 12))
        sample = None
        if self.dem and not self.custom_dem:
            sample = self.dem.elevation(lon, lat, radius)
        else:
            path = self.default_dem_path()
            version = self.texture_version(path)
            key = (path, version)
            if version is not None:
                entry = self.packed_dem
                if entry is None or entry[0] != key:
                    entry = (key, PackedDEM(path, self.model.radius_km))
                    self.packed_dem = entry
                sample = entry[1].elevation(lon, lat, radius)
        if sample is None and self.fill_source:
            value = round(float(self.fill_source.sample(lon, lat)), 1)
            sample = {
                "elevation_m": value, "minimum_m": value, "maximum_m": value,
                "samples": 1, "radius_px": 0, "resolution_m": RESOLUTION_M,
                "source": VENUS_TOPO_SOURCE,
            }
        return {"lon": lon, "lat": lat, "elevation": sample}

    def ephemeris(self, args):
        from planetlib.observation import observe

        lat = parse_number(args, "lat", 39.9, -90, 90)
        lon = parse_number(args, "lon", 116.4, -180, 180)
        offset = timezone(timedelta(hours=parse_number(args, "tz", 8, -14, 14)))
        when = args.get("when", [""])[0]
        try:
            local = datetime.fromisoformat(when.replace("Z", "+00:00")) if when else datetime.now(offset)
        except ValueError as error:
            raise ValueError("无效的观测日期时间") from error
        if local.tzinfo is None:
            local = local.replace(tzinfo=offset)
        if not 1800 <= local.year <= 2200:
            raise ValueError("观测年份须在 1800 至 2200 之间")
        utc = local.astimezone(timezone.utc)
        kernel = self.ephemeris_kernel
        if kernel:
            kernel.check_date(utc)
            report = observe(self.key, utc, lat, lon, str(kernel.path))
            return {**report, "ephemeris": kernel.name}
        return observe(self.key, utc, lat, lon)

    def close(self):
        for raster in (self.color, self.dem):
            if raster:
                raster.close()


@dataclass(frozen=True)
class CustomDEM:
    directory: Path
    name: str
    resolution_m: float


@dataclass(frozen=True)
class Resource:
    content: bytes
    media_type: str
    status: int = 200
    cache_control: str = "no-cache"


def json_resource(payload, status=200):
    content = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    return Resource(content.encode("utf-8"), "application/json; charset=utf-8", status)


def file_resource(path, media_type, cache_control="no-cache"):
    if not path.is_file():
        return json_resource({"error": "数据文件尚未生成"}, 404)
    return Resource(path.read_bytes(), media_type, cache_control=cache_control)


class MapData:
    """Resolve atlas URLs without depending on a network transport."""

    def __init__(self, kernel, data, cache):
        self.planets = {key: PlanetMap(key, kernel, data, cache) for key in PLANETS}

    def get(self, target):
        url = urlsplit(target)
        path = url.path.rstrip("/")
        try:
            if not path or path[1:] in PLANETS:
                return file_resource(STATIC / "index.html", "text/html; charset=utf-8")
            if path == "/favicon.svg":
                return file_resource(STATIC / "favicon.svg", "image/svg+xml")
            if path.startswith("/static/") and path[8:] in STATIC_FILES:
                return file_resource(STATIC / path[8:], STATIC_FILES[path[8:]])
            parts = path.split("/", 4)
            if len(parts) == 5 and parts[1:3] == ["api", "map"] and parts[3] in self.planets:
                return self.api(self.planets[parts[3]], parts[4], parse_qs(url.query))
            return json_resource({"error": "未找到请求的资源"}, 404)
        except ValueError as error:
            return json_resource({"error": str(error)}, 400)
        except (OSError, RuntimeError, ImportError) as error:
            print(error, file=sys.stderr)
            return json_resource({"error": "暂时无法读取行星数据"}, 503)

    def api(self, planet, action, args):
        if action == "health":
            return json_resource(planet.health())
        if action == "features":
            return json_resource(planet.catalogue(args.get("reload") == ["1"]))
        if action == "point":
            return json_resource(planet.point(args))
        if action == "ephemeris":
            return json_resource(planet.ephemeris(args))
        cache = "public, max-age=31536000, immutable" if "v" in args else "no-cache"
        if action == "dem.png":
            resolution = args.get("resolution", [None])[0]
            fill = args.get("fill", ["0"])[0]
            if resolution is None:
                path = planet.default_dem_path()
            else:
                if resolution not in DEM_WIDTHS or fill not in ("0", "1"):
                    raise ValueError("无效的高程分辨率或补缺选项")
                if fill == "1" and not planet.fill_source:
                    return json_resource({"error": "该行星没有高程补缺数据"}, 404)
                path = planet.dem_path(resolution, fill == "1")
            return file_resource(path, "image/png", cache)
        match = TILE.fullmatch(action)
        if match:
            tile = planet.tiles.tile(*(int(part) for part in match.groups()))
            if tile:
                return Resource(tile, "image/jpeg", cache_control=cache)
        return json_resource({"error": "未找到请求的地图数据"}, 404)

    def close(self):
        for planet in self.planets.values():
            planet.close()
