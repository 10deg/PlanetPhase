"""Local HTTP service for the Mars map.

Run from the Planets checkout::

    ./.venv/bin/python web/map_server.py --port 8770

Only the Python standard library, numpy and Pillow are on the request path.
Astropy is imported lazily by ``/api/map/ephemeris`` so a missing or slow
astronomy stack never stops the map itself from opening.
"""

from __future__ import annotations

import argparse
import json
import math
import mimetypes
import re
import sys
import threading
from datetime import datetime, timedelta, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, Optional
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "src"
if str(SRC) not in sys.path:
    sys.path.insert(0, str(SRC))

from marslib import VERSION  # noqa: E402
from marslib.config import (TILE_SIZE, features_path, kernel_dir,  # noqa: E402
                            tile_db_path, web_dir)
from marslib.ephemeris import EphemerisUnavailable, mars_report  # noqa: E402
from marslib.features import FeatureCatalogue  # noqa: E402
from marslib.pyramid import TileStore  # noqa: E402
from marslib.raster import TiffRaster, find_sources  # noqa: E402

__all__ = ["MapService", "build_server", "main"]

MAX_DISPLAY_ZOOM = 8
_TILE_PATH = re.compile(r"^/api/map/tile/(\d+)/(\d+)/(\d+)\.(?:jpg|jpeg|png)$")


def _json_bytes(payload: Any) -> bytes:
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def _finite(value: Any, default: float = float("nan")) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return default
    return number if math.isfinite(number) else default


class MapService:
    """Owns the rasters, the tile database and the annotation catalogue."""

    def __init__(self, kernel: Optional[Path | str] = None,
                 tile_db: Optional[Path | str] = None,
                 features_file: Optional[Path | str] = None):
        self.kernel_dir = Path(kernel) if kernel else kernel_dir()
        self.tile_db = Path(tile_db) if tile_db else tile_db_path()
        self.features_file = Path(features_file) if features_file else features_path()
        self._lock = threading.RLock()

        dem_path, color_path = find_sources(self.kernel_dir)
        self.dem_path = dem_path
        self.color_path = color_path
        self.dem: Optional[TiffRaster] = None
        self.color: Optional[TiffRaster] = None
        if dem_path:
            try:
                self.dem = TiffRaster(dem_path)
            except Exception:
                self.dem = None
        if color_path:
            try:
                self.color = TiffRaster(color_path)
            except Exception:
                self.color = None
        self.tiles = TileStore(self.tile_db)
        self.features = FeatureCatalogue(self.features_file)

    # -- metadata -------------------------------------------------------
    def health(self) -> Dict[str, Any]:
        cache = self.tiles.info()
        return {
            "ok": True,
            "service": "mars-map",
            "version": VERSION,
            "projection": "equirectangular",
            "tile_size": TILE_SIZE,
            "min_zoom": 0,
            "max_zoom": cache.get("max_zoom", -1) if cache.get("available") else -1,
            "display_max_zoom": MAX_DISPLAY_ZOOM,
            "tile_grid": "z=0 is 2 x 1 tiles; each zoom doubles",
            "mars_radius_m": 3_396_190.0,
            "dem": self.dem.describe() if self.dem else None,
            "color": self.color.describe() if self.color else None,
            "cache": cache,
            "feature_count": len(self.features.features()),
            "feature_classes": [row.id for row in self.features.classes()],
            "feature_errors": self.features.error_count(),
            "features_source": str(self.features_file),
        }

    def features_payload(self, reload: bool = False) -> Dict[str, Any]:
        self.features.reload(force=reload)
        payload = self.features.payload()
        payload["version_label"] = VERSION
        return payload

    # -- data -----------------------------------------------------------
    def point(self, lon: float, lat: float, radius: int = 2) -> Dict[str, Any]:
        if self.dem is None:
            raise LookupError("没有可用的高程数据")
        if not -90.0 <= lat <= 90.0:
            raise ValueError("纬度必须在 -90..90 之间")
        sample = self.dem.elevation(lon, lat, radius=max(0, min(12, int(radius))))
        return {
            "lon": round(float(lon), 6),
            "lat": round(float(lat), 6),
            "source": self.dem.name,
            "resolution_m": round(self.dem.resolution_m, 1),
            "elevation": sample,
        }

    def ephemeris(self, when: Optional[str], tz_hours: float,
                 lat: float, lon: float) -> Dict[str, Any]:
        if not -90.0 <= lat <= 90.0:
            raise ValueError("纬度必须在 -90..90 之间")
        if not -180.0 <= lon <= 180.0:
            raise ValueError("经度必须在 -180..180 之间")
        if not -14.0 <= tz_hours <= 14.0:
            raise ValueError("时区必须在 -14..14 小时之间")
        offset = timezone(timedelta(hours=tz_hours))
        if when:
            text = str(when).strip().replace("Z", "+00:00")
            try:
                moment = datetime.fromisoformat(text)
            except ValueError as error:
                raise ValueError(f"日期时间格式无效：{when}") from error
            if moment.tzinfo is None:
                moment = moment.replace(tzinfo=offset)
        else:
            moment = datetime.now(offset)
        try:
            report = mars_report(moment, lat, lon)
        except EphemerisUnavailable as error:
            raise LookupError(str(error)) from error
        except Exception as error:
            raise RuntimeError(f"星历计算失败：{error}") from error
        report["timezone_hours"] = tz_hours
        report["when_local"] = moment.isoformat()
        return report

    # -- tile -----------------------------------------------------------
    def tile(self, zoom: int, x: int, y: int) -> Optional[bytes]:
        return self.tiles.tile(zoom, x, y)

    def close(self) -> None:
        for raster in (self.dem, self.color):
            if raster is not None:
                raster.close()


class Handler(BaseHTTPRequestHandler):
    server_version = "MarsMap/0.1"
    protocol_version = "HTTP/1.1"
    service: MapService

    def log_message(self, fmt, *args):  # noqa: A003
        # A local map should not fill the terminal with one line per tile.
        return

    # -- response helpers ----------------------------------------------
    def _send(self, status: int, body: bytes, content_type: str,
              cache: str = "no-store") -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        if self.command != "HEAD":
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass

    def _json(self, status: int, payload: Any) -> None:
        self._send(status, _json_bytes(payload), "application/json; charset=utf-8")

    def _error(self, status: int, message: str) -> None:
        self._json(status, {"ok": False, "error": message})

    def _static(self, path: Path, content_type: Optional[str] = None) -> None:
        try:
            body = path.read_bytes()
        except OSError:
            self._error(HTTPStatus.NOT_FOUND, "文件不存在")
            return
        mime = content_type or mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        if mime.startswith("text/") or mime in ("application/javascript", "image/svg+xml"):
            mime += "; charset=utf-8"
        self._send(200, body, mime,
                   cache="no-cache" if path.suffix in (".html", ".js", ".css")
                   else "public, max-age=86400")

    # -- routes ---------------------------------------------------------
    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        path = parsed.path
        try:
            if path in ("/", "/index.html", "/map"):
                self._static(web_dir() / "map" / "index.html")
                return
            if path == "/static/map.css":
                self._static(web_dir() / "map" / "map.css")
                return
            if path == "/static/map.js":
                self._static(web_dir() / "map" / "map.js")
                return
            if path == "/static/geo.js":
                self._static(web_dir() / "map" / "geo.js")
                return
            if path == "/favicon.svg":
                self._static(web_dir() / "map" / "favicon.svg", "image/svg+xml")
                return
            if path == "/api/map/health":
                self._json(200, self.service.health())
                return
            if path == "/api/map/features":
                query = parse_qs(parsed.query)
                reload = query.get("reload", ["0"])[0] in ("1", "true", "yes")
                self._json(200, self.service.features_payload(reload=reload))
                return
            if path == "/api/map/point":
                query = parse_qs(parsed.query)
                lon = _finite(query.get("lon", [""])[0])
                lat = _finite(query.get("lat", [""])[0])
                radius = int(_finite(query.get("radius", ["2"])[0], 2.0))
                if not math.isfinite(lon) or not math.isfinite(lat):
                    self._error(HTTPStatus.BAD_REQUEST, "缺少有效的 lon/lat")
                    return
                self._json(200, self.service.point(lon, lat, radius))
                return
            if path == "/api/map/ephemeris":
                query = parse_qs(parsed.query)
                when = query.get("when", [None])[0]
                tz_hours = _finite(query.get("tz", ["8"])[0], 8.0)
                lat = _finite(query.get("lat", ["0"])[0], 0.0)
                lon = _finite(query.get("lon", ["0"])[0], 0.0)
                self._json(200, self.service.ephemeris(when, tz_hours, lat, lon))
                return
            match = _TILE_PATH.match(path)
            if match:
                zoom, x, y = (int(part) for part in match.groups())
                tile = self.service.tile(zoom, x, y)
                if tile is None:
                    self._error(HTTPStatus.NOT_FOUND, "瓦片不存在")
                    return
                self._send(200, tile, "image/jpeg",
                           cache="public, max-age=31536000, immutable")
                return
            self._error(HTTPStatus.NOT_FOUND, "路径不存在")
        except LookupError as error:
            self._error(HTTPStatus.SERVICE_UNAVAILABLE, str(error))
        except ValueError as error:
            self._error(HTTPStatus.BAD_REQUEST, str(error))
        except Exception as error:  # pragma: no cover - defensive
            self._error(HTTPStatus.INTERNAL_SERVER_ERROR, f"{type(error).__name__}: {error}")

    def do_HEAD(self) -> None:  # noqa: N802
        self.do_GET()


def build_server(host: str, port: int, service: MapService) -> ThreadingHTTPServer:
    handler = type("MarsMapHandler", (Handler,), {"service": service})
    server = ThreadingHTTPServer((host, int(port)), handler)
    server.daemon_threads = True
    return server


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Local Mars map service")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8770)
    parser.add_argument("--kernel-dir", default=None)
    parser.add_argument("--tile-db", default=None)
    parser.add_argument("--features", default=None)
    args = parser.parse_args(argv)

    service = MapService(kernel=args.kernel_dir, tile_db=args.tile_db,
                         features_file=args.features)
    server = build_server(args.host, args.port, service)
    url = f"http://{args.host}:{args.port}/"
    print(f"Mars map: {url}")
    print(f"  kernels: {service.kernel_dir}")
    print(f"  tiles:   {service.tile_db} ({'ready' if service.tiles.available else 'not built'})")
    print(f"  labels:  {service.features_file} ({len(service.features.features())} features)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped")
    finally:
        server.server_close()
        service.close()
    return 0


if __name__ == "__main__":
    from planet_server import main as run_atlas

    run_atlas()
