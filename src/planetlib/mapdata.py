"""Local atlas resources shared by the web service and desktop application."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from itertools import islice
import json
import math
from pathlib import Path
import re
import sys
from urllib.parse import parse_qs, urlsplit

from dataclasses import dataclass
from math import tau
from PIL import Image

from marslib.features import FeatureCatalogue, catalogue_path, read_catalogue
from marslib.pyramid import TileStore
from marslib.raster import TiffRaster
from planetlib import __version__ as VERSION
from planetlib.catalog import (DEM_WIDTHS, JUPITER_TEXTURE, MERCURY_TEXTURE_FILL_SOURCE, PLANETS,
                               SCHEMATIC_TEXTURES, TEXTURES, dem_texture_path)
from planetlib.venus_topography import topo_path
from planetlib.venus_topography import SOURCE as VENUS_TOPO_SOURCE
from planetlib.venus_topography import RESOLUTION_M, VenusTopography
from planetlib.dem import LunarDEM, PackedDEM
from planetlib.lunar_lite import LunarLite
from planetlib.moon_addon import MOON_MANIFEST

ROOT = Path(__file__).resolve().parents[2]
STATIC = ROOT / "web" / "map"
STATIC_FILES = {name: "text/javascript; charset=utf-8"
                for name in ("map.js", "geo.js", "observation.js", "labels.js", "workspace.js",
                             "map-tools.js", "preview.js", "sky-projection.js", "saturn.js",
                             "sky.js", "feature-tags.js")}
STATIC_FILES["sky.css"] = "text/css; charset=utf-8"
STATIC_FILES["preview.css"] = STATIC_FILES["feature-tags.css"] = "text/css; charset=utf-8"
STATIC_FILES["lunarmap.png"] = "image/png"
STATIC_FILES[JUPITER_TEXTURE] = "image/jpeg"
STATIC_FILES["moon-ui.css"] = STATIC_FILES["map.css"] = "text/css; charset=utf-8"
TILE = re.compile(r"tile/([0-6])/(\d{1,3})/(\d{1,3})\.jpg")
LANDMARKS = json.loads((ROOT / "data" / "landmarks.json").read_text(encoding="utf-8"))
_PROMINENCE_FILE = catalogue_path(ROOT / "data" / "prominence.json")
PROMINENCE = read_catalogue(_PROMINENCE_FILE) if _PROMINENCE_FILE.is_file() else {}


def parse_number(args, name, default, lower, upper):
    try:
        value = float(args.get(name, [default])[0])
    except (TypeError, ValueError):
        value = float("nan")
    if not lower <= value <= upper:
        raise ValueError(f"{name} 必须在 {lower} 至 {upper} 之间")
    return value


def observation_args(args, kernel):
    from planetlib.observation import EPHEMERIS

    lat = parse_number(args, "lat", 39.9, -90, 90)
    lon = parse_number(args, "lon", 116.4, -180, 180)
    height = parse_number(args, "height", 0, -12000, 100000)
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
    if kernel:
        kernel.check_date(utc)
    source = str(kernel.path) if kernel else EPHEMERIS
    return utc, lat, lon, height, source


def _mercury_fill_source(cache):
    if not cache.get("fallback_mtime_ns"):
        return None
    if not cache.get("reference"):
        return MERCURY_TEXTURE_FILL_SOURCE
    donor = "增强色" if cache["reference"] == TEXTURES["mercury"]["enhanced"][0] else "彩色"
    return f"MESSENGER MDIS {donor}与 BDR（缺测区）"


class PlanetMap:
    def __init__(self, key, kernel, data, cache, bundled_cache=None, moon_addon=None):
        self.key = key
        self.model = PLANETS[key]
        self.scores = PROMINENCE.get(key, {})
        self.lunar_base = data / "moon" if key == "moon" else None
        if key == "moon" and moon_addon:
            data = moon_addon
            self.scores = read_catalogue(moon_addon / "moon_prominence.json")
            self.lunar_base = bundled_cache or cache
            # Preserve an imported HD globe. Its static layers and labels can
            # still come from the independent lunar supplement.
            if cache == self.lunar_base or not (cache / "moon_tiles.sqlite").is_file():
                cache = moon_addon
        # A phase preview needs no feature catalogues. Both health() and
        # catalogue() call reload() under the catalogue's lock before use.
        self.features = FeatureCatalogue(data / f"{key}_features.json", lazy=True)
        self.lunar_lite = LunarLite.find(moon_addon, cache, bundled_cache, kernel) if key == "moon" else None
        # Older HD packs have no lunar files. Prefer the installed base maps,
        # then the small LROC/LOLA data distributed with the catalogue.
        if key == "moon" and not (cache / "moon_tiles.sqlite").is_file() and bundled_cache:
            cache = bundled_cache
        self.tiles = TileStore(cache / f"{key}_tiles.sqlite")
        self.textures = {"color": self.tiles}
        for variant in TEXTURES[key]:
            name = f"{key}_{variant}_tiles.sqlite"
            path = cache / name
            # Older imported HD packs predate the extra built-in textures.
            if bundled_cache and not path.is_file():
                path = bundled_cache / name
            self.textures[variant] = TileStore(path)
        self.cache = cache
        self.custom_dem = None
        self.ephemeris_kernel = None
        self.offline_pack = None
        self.offline_error = None
        self.packed_dem = None
        # LROC is compressed and only decoded during cache construction.
        self.color = None if key == "moon" else self.open_raster(kernel / self.model.color)
        self.dem = self.open_raster(kernel / self.model.dem)
        self.dem_fallback = None
        fallback = topo_path(kernel)
        if key == "venus" and fallback.is_file():
            try:
                self.dem_fallback = VenusTopography(fallback)
            except (OSError, ValueError) as error:
                print(f"{fallback.name}: {error}", file=sys.stderr)

    def open_raster(self, path):
        if not path.is_file():
            return None
        try:
            reader = LunarDEM if self.key == "moon" else TiffRaster
            return reader(path, radius_m=self.model.radius_km * 1000)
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
        path = dem_texture_path(directory, self.key, resolution, fill)
        if self.lunar_base and not self.custom_dem and resolution == "low" and not path.is_file():
            return self.lunar_base / path.name
        return path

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

    def dem_info(self, resolution, width):
        path = self.dem_path(resolution, False)
        version = self.texture_version(path)
        if version:
            # Read just the PNG header. Lite, HD and imported grids can have
            # different sampling pitches even for the same resolution key.
            with Image.open(path) as image:
                width = image.width
        return {
            "width": width, "resolution_m": round(tau * self.model.radius_km * 1000 / width, 1),
            "version": version,
            "filled_version": self.texture_version(self.dem_path(resolution, True)) if self.fill_source else None,
        }

    def health(self):
        self.features.reload()
        cache = self.tiles.info()
        cache.pop("path", None)
        if self.lunar_base and not cache["available"] and (self.lunar_base / "0.jpg").is_file():
            cache.update(available=True, max_zoom=0, tile_count=2, source=self.model.color,
                         built_at=self.texture_version(self.lunar_base / "0.jpg"))
        textures = {}
        for variant, store in self.textures.items():
            if variant == "color":
                continue
            info = store.info()
            if info["available"]:
                info.pop("path", None)
                name, resolution = TEXTURES[self.key][variant]
                textures[variant] = {"cache": info, "color": {"name": name, "resolution_m": resolution},
                                     "color_fallback": _mercury_fill_source(info) if self.key == "mercury" else None}
        if self.lunar_lite:
            textures.update(self.lunar_lite.textures())
        variants = {level: self.dem_info(level, width) for level, width in DEM_WIDTHS.items()}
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
            "color": color, "dem": dem, "textures": textures,
            "color_fallback": _mercury_fill_source(cache) if self.key == "mercury" else None,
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
        scores = self.scores
        for feature in result["features"]:
            if landmarks.get(feature["id"]) == feature["name_en"]:
                feature["priority"] = "landmark"
            # A replacement catalogue may move a feature or reuse an ID.
            entry = scores.get(feature["id"])
            if entry and abs(entry[0] - feature["lon"]) < .0001 and abs(entry[1] - feature["lat"]) < .0001:
                feature["contrast"], feature["relief"] = entry[2:]
        result["source"] = self.features.path.name
        return result

    def preview_catalogue(self):
        """On demand only. Omit polygons, aliases, source text and small secondary features."""
        self.features.reload()
        classes = {kind.id: kind for kind in self.features.classes()}
        landmarks = LANDMARKS[self.key]
        rows = self.features.features()
        if not rows and self.features.error_count():
            raise ValueError("当前天体的地貌目录不可用")
        # The catalogue is already ordered by diameter. Keep landmarks first
        # and use the atlas's default classes for the limited label budget.
        labels = [f for f in rows if landmarks.get(f.id) == f.name_en]
        others = (f for f in rows if landmarks.get(f.id) != f.name_en
                  and f.cls in classes and classes[f.cls].default)
        labels.extend(islice(others, max(0, 1800 - len(labels))))
        return {
            "classes": {key: item.label for key, item in classes.items()},
            "features": [{
                "id": f.id, "name_zh": f.name_zh, "name_en": f.name_en,
                "lon": round(f.lon, 5), "lat": round(f.lat, 5), "class": f.cls,
                "diameter_km": round(f.diameter_km, 2),
                **({"label_center": f.label_center} if f.label_center else {}),
            } for f in labels],
        }

    def grid(self, path):
        version = self.texture_version(path)
        if version is None:
            return None
        key = (path, version)
        entry = self.packed_dem
        if entry is None or entry[0] != key:
            entry = (key, PackedDEM(path, self.model.radius_km))
            self.packed_dem = entry
        return entry[1]

    def profile(self, args):
        resolution = args.get("resolution", ["high"])[0]
        fill = args.get("fill", ["0"])[0]
        if resolution not in DEM_WIDTHS or fill not in ("0", "1"):
            raise ValueError("无效的高程分辨率或补缺选项")
        start = (parse_number(args, "lon", None, -180, 180),
                 parse_number(args, "lat", None, -90, 90))
        radius = self.model.radius_km
        circle = None
        end = None
        if args.get("kind") == ["circle"]:
            circle = parse_number(args, "radius", None, 0.001, math.pi * radius)
        elif args.get("kind") == ["line"]:
            end = (parse_number(args, "lon2", None, -180, 180),
                   parse_number(args, "lat2", None, -90, 90))
        else:
            raise ValueError("无效的测量类型")
        grid = self.grid(self.dem_path(resolution, fill == "1"))
        if grid is None:
            raise ValueError("当前分辨率的高程缓存尚未生成")
        return grid.profile(start, end, radius, circle_km=circle)

    def point(self, args):
        lon = parse_number(args, "lon", None, -180, 180)
        lat = parse_number(args, "lat", None, -90, 90)
        radius = int(parse_number(args, "radius", 2, 0, 12))
        sample = None
        if self.dem and not self.custom_dem:
            sample = self.dem.elevation(lon, lat, radius)
        else:
            grid = self.grid(self.default_dem_path())
            if grid is not None:
                sample = grid.elevation(lon, lat, radius)
        if sample is None and self.fill_source:
            value = round(float(self.fill_source.sample(lon, lat)), 1)
            sample = {
                "elevation_m": value, "minimum_m": value, "maximum_m": value,
                "samples": 1, "radius_px": 0, "resolution_m": RESOLUTION_M,
                "source": VENUS_TOPO_SOURCE,
            }
        return {"lon": lon, "lat": lat, "elevation": sample}

    def preview_zoom(self):
        # A single-level pack needs no further requests when a phase card is enlarged.
        return max(0, self.tiles.max_zoom)

    def ephemeris(self, args):
        from planetlib.observation import lunar_phase, observe

        kernel = self.ephemeris_kernel
        utc, lat, lon, height, source = observation_args(args, kernel)
        report = dict(observe(self.key, utc, lat, lon, source, height_m=height))
        report["max_tile_zoom"] = self.preview_zoom()
        if kernel:
            report["ephemeris"] = kernel.name
        if self.key == "moon" and args.get("preview") != ["1"]:
            report["lunar"] = lunar_phase(utc, source, report["geocentric"]["illuminated"],
                                         kernel.start if kernel else None)
        if args.get("events") == ["1"]:
            from planetlib.events import passage
            refraction = args.get("refraction", ["1"])[0]
            if refraction not in ("0", "1"):
                raise ValueError("无效的大气折射设置")
            midnight = utc.replace(hour=0, minute=0, second=0, microsecond=0)
            if kernel and (midnight - timedelta(days=2) < kernel.start
                           or midnight + timedelta(days=3) >= kernel.end):
                report["events_error"] = "星历覆盖不足，无法计算完整升落周期"
            else:
                report["events"] = passage(
                    self.key, utc, lat, lon, height, source,
                    limb=args.get("limb", ["upper_limb"])[0],
                    transit=args.get("transit", ["meridian"])[0],
                    refraction=refraction == "1")
        return report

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

    def __init__(self, kernel, data, cache, bundled_cache=None, *, moon_addon=None):
        self.moon_preview_only = not moon_addon and ((bundled_cache or cache) / MOON_MANIFEST).is_file()
        self.planets = {key: PlanetMap(key, kernel, data, cache, bundled_cache, moon_addon) for key in PLANETS}
        self.schematics = {}
        for key, filename in SCHEMATIC_TEXTURES.items():
            for folder in (cache, bundled_cache):
                if folder and (folder / filename).is_file():
                    self.schematics[key] = folder / filename
                    break
        self.jupiter_texture = STATIC / JUPITER_TEXTURE
        if (kernel / "PIA07782.jpg").is_file():
            self.jupiter_texture = kernel / "PIA07782.jpg"
        elif (cache / JUPITER_TEXTURE).is_file():
            self.jupiter_texture = cache / JUPITER_TEXTURE
        elif bundled_cache and (bundled_cache / JUPITER_TEXTURE).is_file():
            self.jupiter_texture = bundled_cache / JUPITER_TEXTURE

    def get(self, target):
        url = urlsplit(target)
        path = url.path.rstrip("/")
        try:
            if not path or path in ("/preview", "/sky") or path[1:] in PLANETS:
                page = file_resource(STATIC / "index.html", "text/html; charset=utf-8")
                if self.moon_preview_only:
                    return Resource(page.content.replace(b"<html ", b"<html data-moon-preview ", 1), page.media_type)
                return page
            if path == "/api/sky":
                from planetlib.observation import sky_positions

                # The desktop worker installs the same ephemeris on all maps.
                kernel = self.planets["moon"].ephemeris_kernel
                utc, lat, lon, height, source = observation_args(parse_qs(url.query), kernel)
                sky = sky_positions(utc, lat, lon, source, height_m=height)
                # The ephemeris is shared by several data directories. Keep
                # map availability local to this response.
                bodies = dict(sky["bodies"])
                for key, planet in self.planets.items():
                    bodies[key] = dict(bodies[key], max_tile_zoom=planet.preview_zoom())
                sky = dict(sky, bodies=bodies)
                if self.schematics:
                    sky["textures"] = {k: "/static/" + p.name for k, p in self.schematics.items()}
                return json_resource(sky)
            if path.startswith("/static/"):
                for image in self.schematics.values():
                    if path == "/static/" + image.name:
                        return file_resource(image, "image/png")
            if path in ("/api/moon/phase", "/api/moon/map"):
                action = "ephemeris" if path.endswith("/phase") else "health"
                return self.api(self.planets["moon"], action, parse_qs(url.query))
            if path == "/favicon.svg":
                return file_resource(STATIC / "favicon.svg", "image/svg+xml")
            if path.startswith("/static/") and path[8:] in STATIC_FILES:
                asset = path[8:]
                return file_resource(self.jupiter_texture if asset == JUPITER_TEXTURE else STATIC / asset, STATIC_FILES[asset])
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
            if args.get("preview") == ["1"]:
                return json_resource(planet.preview_catalogue())
            return json_resource(planet.catalogue(args.get("reload") == ["1"]))
        if action == "profile":
            return json_resource(planet.profile(args))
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
            key = args.get("texture", ["color"])[0]
            z, x, y = map(int, match.groups())
            if planet.lunar_lite and key in planet.lunar_lite.levels:
                tile = planet.lunar_lite.tile(key, z, x, y)
                if tile:
                    return Resource(tile, "image/avif", cache_control=cache)
                return json_resource({"error": "未找到月图瓦片"}, 404)
            store = planet.textures.get(key)
            if store is None:
                return json_resource({"error": "无效的纹理来源"}, 404)
            tile = store.tile(z, x, y)
            if tile:
                webp = tile[:4] == b"RIFF" and tile[8:12] == b"WEBP"
                return Resource(tile, "image/webp" if webp else "image/jpeg", cache_control=cache)
            if planet.lunar_base and not store.available and z == y == 0 and x < 2:
                return file_resource(planet.lunar_base / f"{x}.jpg", "image/jpeg", cache)
        return json_resource({"error": "未找到请求的地图数据"}, 404)

    def close(self):
        for planet in self.planets.values():
            planet.close()
