"""Loopback-only static directory, with the same subpath as project Pages."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit

root = Path(__file__).resolve().parents[1] / "dist/PlanetPhase-Pages"
prefix = "/PlanetPhase/"


class Pages(SimpleHTTPRequestHandler):
    def send_head(self):
        path = urlsplit(self.path).path
        if path in ("/", prefix.rstrip("/")):
            self.send_response(302)
            self.send_header("Location", prefix)
            self.end_headers()
            return
        name = path[len(prefix):]
        if not path.startswith(prefix) or not re.fullmatch(
                r'(?:index\.html|sw\.js|icon-(?:192|512)\.png|manifest\.webmanifest|'
                r'PlanetPhase-moon-map\.zip|[a-z0-9]+-[0-9a-f]{16}\.bin)?',name):
            self.send_error(404)
            return
        target = root/(name or 'index.html')
        if target.is_symlink() or not target.is_file():
            self.send_error(404)
            return
        self.path = "/" + (name or 'index.html')
        return super().send_head()

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, fmt, *args):
        if len(args) > 1 and str(args[1]).startswith("5"):
            super().log_message(fmt, *args)


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv)>1 else 8788
    with ThreadingHTTPServer(("127.0.0.1",port),partial(Pages,directory=str(root))) as server:
        print(f"http://127.0.0.1:{server.server_port}{prefix}",flush=True)
        server.serve_forever()
