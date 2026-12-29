"""Local HTTP service for the lunar and planetary atlas."""

from __future__ import annotations

import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import sys
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from planetlib.catalog import PLANETS
from planetlib.mapdata import MapData, VERSION
from planetlib.spk import EphemerisKernel


class Handler(BaseHTTPRequestHandler):
    server_version = "Planets/" + VERSION
    # The browser reuses connections for the many small map tiles.
    protocol_version = "HTTP/1.1"
    timeout = 30

    def do_GET(self):
        path = urlsplit(self.path).path.rstrip("/")
        if not path and self.server.home_planet:
            self.send_response(302)
            self.send_header("Location", f"/{self.server.home_planet}#p=observe")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        try:
            result = self.server.atlas.get(self.path)
            self.send_response(result.status)
            self.send_header("Content-Type", result.media_type)
            self.send_header("Content-Length", str(len(result.content)))
            self.send_header("Cache-Control", result.cache_control)
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(result.content)
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True

    do_HEAD = do_GET

    def log_message(self, fmt, *args):
        if self.server.verbose:
            super().log_message(fmt, *args)


class MapServer(ThreadingHTTPServer):
    # A cold page requests scripts, CSS, ephemeris and up to eight tiles at once.
    request_queue_size = 64

    def server_close(self):
        super().server_close()
        if hasattr(self, "atlas"):
            self.atlas.close()


def build_server(host="127.0.0.1", port=8770, kernel=ROOT / "kernels",
                 data=ROOT / "data", cache=ROOT / "cache", verbose=False, home_planet=None):
    server = MapServer((host, port), Handler)
    server.verbose = verbose
    server.home_planet = home_planet
    server.atlas = MapData(kernel, data, cache)
    spk = kernel / "de440s.bsp"
    if spk.is_file():
        try:
            ephemeris = EphemerisKernel.open(spk)
        except (OSError, ValueError) as error:
            print(f"无法读取 {spk}，使用内置星历。{error}", file=sys.stderr)
        else:
            for planet in server.atlas.planets.values():
                planet.ephemeris_kernel = ephemeris
    return server


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8770)
    parser.add_argument("--kernel-dir", type=Path, default=ROOT / "kernels")
    parser.add_argument("--data-dir", type=Path, default=ROOT / "data")
    parser.add_argument("--cache-dir", type=Path, default=ROOT / "cache")
    parser.add_argument("--map-data", type=Path, help="从独立数据包的 MapData 目录读取贴图、高程和补缺数据")
    parser.add_argument("--verbose", action="store_true")
    parser.add_argument("--home-planet", choices=PLANETS, help="open the selected planet in observation mode")
    args = parser.parse_args()
    if args.map_data:
        if not args.map_data.is_dir():
            parser.error(f"找不到独立数据目录 {args.map_data}")
        args.cache_dir = args.kernel_dir = args.map_data
    elif not any((args.cache_dir / f"{key}_tiles.sqlite").is_file() for key in PLANETS):
        print("尚未发现地图瓦片。请按 README 下载数据并运行 python tools/build_planet_cache.py，然后重启服务。", file=sys.stderr)
    with build_server(args.host, args.port, args.kernel_dir, args.data_dir, args.cache_dir,
                      args.verbose, args.home_planet) as server:
        print(f"Planets · http://{args.host}:{server.server_port}/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
