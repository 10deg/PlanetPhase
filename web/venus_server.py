"""Local HTTP service for the Venus phase page.

Run from the Planets checkout::

    ./.venv/bin/python web/venus_server.py --port 8771

The request path uses only the standard library, numpy and Pillow.  Astropy is
imported lazily by the ephemeris module, so a missing astronomy stack cannot
stop the page shell from loading.
"""

from __future__ import annotations

import argparse
import base64
import json
import math
import mimetypes
import re
import sys
import threading
from collections import OrderedDict
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, Optional
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "src"
if str(SRC) not in sys.path:
    sys.path.insert(0, str(SRC))

from marslib.features import FeatureCatalogue  # noqa: E402
from venuslib import VERSION  # noqa: E402
from venuslib.config import (MAX_RENDER_WIDTH, features_path,  # noqa: E402
                             find_sources, kernel_dir, web_dir)
from venuslib.ephemeris import EphemerisUnavailable, venus_report  # noqa: E402
from venuslib.render import disk_radius_fraction, render_png  # noqa: E402
from venuslib.textures import TextureStore  # noqa: E402

__all__ = ["VenusService", "build_server", "main"]

_STATIC = re.compile(r"^/static/([A-Za-z0-9._-]+)$")


def _json_bytes(payload: Any) -> bytes:
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def _number(value: Any, default: float) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return default
    return number if math.isfinite(number) else default


def _parse_when(value: Optional[str]) -> datetime:
    if not value:
        return datetime.now(timezone.utc).replace(microsecond=0)
    text = str(value).strip().replace(" ", "+")
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        moment = datetime.fromisoformat(text)
    except ValueError as error:
        raise ValueError(f"无法解析时间：{value}") from error
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment.astimezone(timezone.utc).replace(microsecond=0)


class VenusService:
    """Owns the textures, the annotation catalogue and the render cache."""

    def __init__(self, kernel: Optional[Path | str] = None,
                 features_file: Optional[Path | str] = None,
                 cache_dir: Optional[Path | str] = None,
                 web: Optional[Path | str] = None):
        self.kernel_dir = Path(kernel) if kernel else kernel_dir()
        self.features_file = Path(features_file) if features_file else features_path()
        self.web_dir = Path(web) if web else web_dir()
        self._lock = threading.RLock()
        self._render_cache: OrderedDict = OrderedDict()
        self._render_limit = 24

        if cache_dir:
            from venuslib import config
            config.CACHE_DIR = Path(cache_dir)
            config.CACHE_DIR.mkdir(parents=True, exist_ok=True)

        color, topography = find_sources(self.kernel_dir)
        self.color_path = color
        self.topography_path = topography
        self.textures = TextureStore(color, topography)
        self.features = FeatureCatalogue(self.features_file)
        self._warm = threading.Thread(target=self._warm_textures, daemon=True)
        self._warm.start()

    def _warm_textures(self) -> None:
        try:
            self.textures.ensure()
            self.textures.texture("color")
            self.textures.texture("elevation")
        except Exception as error:  # pragma: no cover - logged for the operator
            print(f"texture warm-up failed: {error}", file=sys.stderr)

    # -- readouts -------------------------------------------------------
    def health(self) -> Dict[str, Any]:
        features = self.features.payload()
        return {
            "ok": True,
            "service": "venus-phase",
            "version": VERSION,
            "ephemeris": "astropy builtin (ERFA plan94)",
            "radius_m": 6_051_800.0,
            "kernel_dir": str(self.kernel_dir),
            "colour_source": str(self.color_path) if self.color_path else None,
            "topography_source": str(self.topography_path) if self.topography_path else None,
            "textures": self.textures.describe(),
            "feature_count": features["total"],
            "feature_classes": [row["id"] for row in features["classes"]],
            "feature_errors": features["errors"],
            "features_source": str(self.features_file),
        }

    def features_payload(self, reload: bool = False) -> Dict[str, Any]:
        self.features.reload(force=reload)
        payload = self.features.payload()
        payload["version_label"] = VERSION
        return payload

    def point(self, lon: float, lat: float) -> Dict[str, Any]:
        if not -90.0 <= lat <= 90.0:
            raise ValueError("纬度必须在 -90..90 之间")
        sample = self.textures.elevation(lon, lat)
        if sample is None:
            raise LookupError("该点没有高程数据")
        return {
            "lon": round(float(lon), 5),
            "lat": round(float(lat), 5),
            **sample,
        }

    def _cached_png(self, when: datetime, width: int, kind: str,
                    ambient: float, brightness: float) -> bytes:
        key = (when.replace(second=0, microsecond=0), width, kind,
               round(float(ambient), 4), round(float(brightness), 3))
        with self._lock:
            cached = self._render_cache.get(key)
            if cached is not None:
                self._render_cache.move_to_end(key)
                return cached
        report = venus_report(when)
        texture = self.textures.texture(kind)
        png = render_png(report, texture, width=width, ambient=ambient,
                         brightness=brightness)
        with self._lock:
            self._render_cache[key] = png
            self._render_cache.move_to_end(key)
            while len(self._render_cache) > self._render_limit:
                self._render_cache.popitem(last=False)
        return png

    def view(self, when: Optional[str], width: int = 960,
             kind: str = "color", ambient: float = 0.012,
             brightness: float = 1.0) -> Dict[str, Any]:
        moment = _parse_when(when)
        width = max(320, min(MAX_RENDER_WIDTH, int(width)))
        kind = "elevation" if kind == "elevation" else "color"
        ambient = max(0.0, min(0.35, float(ambient)))
        brightness = max(0.2, min(2.0, float(brightness)))
        report = venus_report(moment)
        png = self._cached_png(moment, width, kind, ambient, brightness)
        return {
            "report": report,
            "width": width,
            "height": width,
            "radius_fraction": disk_radius_fraction,
            "texture": kind,
            "ambient": round(ambient, 4),
            "brightness": round(brightness, 3),
            "image": "data:image/png;base64," + base64.b64encode(png).decode("ascii"),
            "version": VERSION,
        }


class _Handler(BaseHTTPRequestHandler):
    server_version = f"VenusPhase/{VERSION}"
    service: VenusService

    def log_message(self, fmt: str, *args: Any) -> None:  # quieter default log
        if args and str(args[0]).startswith(("4", "5")):
            print(f"{self.address_string()} {fmt % args}", file=sys.stderr)

    # -- helpers --------------------------------------------------------
    def _send(self, status: int, body: bytes, content_type: str,
              cache: str = "no-store") -> None:
        try:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", cache)
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)
        except (ConnectionResetError, BrokenPipeError):
            # The page aborts a view request whenever the time changes again;
            # a closed socket is normal, not a server error.
            self.close_connection = True

    def _json(self, payload: Any, status: int = 200) -> None:
        self._send(status, _json_bytes(payload), "application/json; charset=utf-8")

    def _error(self, status: int, message: str) -> None:
        self._json({"ok": False, "error": message}, status)

    def _static(self, name: str) -> None:
        folder = Path(self.service.web_dir).resolve()
        path = (folder / name).resolve()
        if folder not in path.parents or not path.is_file():
            self._error(HTTPStatus.NOT_FOUND, "not found")
            return
        suffix = path.suffix.lower()
        content_type = {
            ".html": "text/html; charset=utf-8",
            ".js": "text/javascript; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".svg": "image/svg+xml",
            ".png": "image/png",
            ".jpg": "image/jpeg",
            ".webp": "image/webp",
            ".ico": "image/x-icon",
        }.get(suffix) or mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        self._send(HTTPStatus.OK, path.read_bytes(), content_type, cache="no-cache")

    # -- routes ---------------------------------------------------------
    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        route = parsed.path.rstrip("/") or "/"
        query = parse_qs(parsed.query)
        try:
            if route in ("/", "/index.html"):
                self._static("index.html")
                return
            if route == "/favicon.svg":
                self._static("favicon.svg")
                return
            match = _STATIC.match(parsed.path)
            if match:
                self._static(match.group(1))
                return
            if route == "/api/health":
                self._json(self.service.health())
                return
            if route == "/api/features":
                refresh = (query.get("refresh") or ["0"])[0] not in ("0", "", "false")
                self._json(self.service.features_payload(reload=refresh))
                return
            if route == "/api/view":
                when = (query.get("when") or [None])[0]
                width = int(_number((query.get("width") or ["960"])[0], 960))
                kind = (query.get("texture") or ["color"])[0]
                ambient = _number((query.get("ambient") or ["0.012"])[0], 0.012)
                brightness = _number((query.get("brightness") or ["1"])[0], 1.0)
                self._json(self.service.view(when, width, kind, ambient, brightness))
                return
            if route == "/api/point":
                lon = _number((query.get("lon") or ["0"])[0], float("nan"))
                lat = _number((query.get("lat") or ["0"])[0], float("nan"))
                if not (math.isfinite(lon) and math.isfinite(lat)):
                    raise ValueError("需要有效的 lon 和 lat")
                self._json(self.service.point(lon, lat))
                return
            self._error(HTTPStatus.NOT_FOUND, "not found")
        except EphemerisUnavailable as error:
            self._error(HTTPStatus.SERVICE_UNAVAILABLE, str(error))
        except ValueError as error:
            self._error(HTTPStatus.BAD_REQUEST, str(error))
        except FileNotFoundError as error:
            self._error(HTTPStatus.SERVICE_UNAVAILABLE, str(error))
        except (ConnectionResetError, BrokenPipeError):
            self.close_connection = True
        except Exception as error:  # pragma: no cover - last-resort response
            print(f"unhandled: {type(error).__name__}: {error}", file=sys.stderr)
            self._error(HTTPStatus.INTERNAL_SERVER_ERROR, f"{type(error).__name__}: {error}")

    def do_HEAD(self) -> None:  # noqa: N802
        self.do_GET()


def build_server(service: VenusService, host: str = "127.0.0.1",
                 port: int = 8771) -> ThreadingHTTPServer:
    handler = type("BoundVenusHandler", (_Handler,), {"service": service})
    server = ThreadingHTTPServer((host, port), handler)
    server.daemon_threads = True
    return server


def main(argv: Optional[list] = None) -> int:
    parser = argparse.ArgumentParser(description="本地金星相位模拟网页")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8771)
    parser.add_argument("--kernel-dir", default=None)
    parser.add_argument("--features", default=None)
    parser.add_argument("--cache-dir", default=None)
    parser.add_argument("--web-dir", default=None)
    args = parser.parse_args(argv)

    service = VenusService(kernel=args.kernel_dir, features_file=args.features,
                           cache_dir=args.cache_dir, web=args.web_dir)
    server = build_server(service, args.host, args.port)
    color, topography = find_sources(service.kernel_dir)
    print(f"Venus phase  {VERSION}")
    print(f"  sources  {color.name if color else '—'}  /  "
          f"{topography.name if topography else '—'}")
    print(f"  features {len(service.features.features())}")
    print(f"  http://{args.host}:{args.port}/")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    from planet_server import main as run_atlas

    sys.argv[1:1] = ["--port", "8771", "--home-planet", "venus"]
    run_atlas()
