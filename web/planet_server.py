"""Local HTTP service for the Mercury, Venus and Mars atlas."""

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


class Handler(BaseHTTPRequestHandler):
    server_version = "Planets/" + VERSION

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
            pass

    do_HEAD = do_GET

    def log_message(self, fmt, *args):
        if self.server.verbose:
            super().log_message(fmt, *args)


class MapServer(ThreadingHTTPServer):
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
    return server


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8770)
    parser.add_argument("--kernel-dir", type=Path, default=ROOT / "kernels")
    parser.add_argument("--data-dir", type=Path, default=ROOT / "data")
    parser.add_argument("--cache-dir", type=Path, default=ROOT / "cache")
    parser.add_argument("--verbose", action="store_true")
    parser.add_argument("--home-planet", choices=PLANETS, help="open the selected planet in observation mode")
    args = parser.parse_args()
    with build_server(args.host, args.port, args.kernel_dir, args.data_dir, args.cache_dir,
                      args.verbose, args.home_planet) as server:
        print(f"Planets · http://{args.host}:{server.server_port}/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
