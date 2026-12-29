"""The map's scripts and tiles can share an HTTP connection."""
from http.client import HTTPConnection
from pathlib import Path
import sys
import threading
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "web"))
from planet_server import build_server


def test_shared_map_connection(tmp_path):
    Image.new("RGB", (8, 4), "tan").save(tmp_path / "PIA07782.jpg")
    server = build_server(port=0, kernel=tmp_path, data=tmp_path, cache=tmp_path, home_planet="mars")
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    client = HTTPConnection(*server.server_address, timeout=5)
    try:
        client.connect()
        sock = client.sock
        for method, path, status in [
            ("GET", "/", 302), ("GET", "/mars", 200), ("HEAD", "/static/map.js", 200),
            ("GET", "/static/workspace.js", 200), ("GET", "/api/moon/map", 200),
            ("GET", "/moon", 200), ("GET", "/preview", 200), ("GET", "/sky", 200),
            ("GET", "/static/sky.js", 200), ("HEAD", "/static/sky.css", 200),
            ("GET", "/static/sky-projection.js", 200), ("GET", "/static/saturn.js", 200),
            ("GET", "/static/preview.js", 200), ("GET", "/static/feature-tags.js", 200),
            ("GET", "/static/lunar-lite.js", 404),
            ("GET", "/static/lunarmap.png", 200),
            ("GET", "/favicon.svg?v=orbit", 200),
            ("GET", "/static/jupiter-pia07782.jpg", 200),
            ("GET", "/static/labels.js", 200),
        ]:
            client.request(method, path)
            response = client.getresponse()
            content = response.read()
            assert response.status == status
            if path.startswith("/favicon.svg"):
                assert b"PlanetPhase" in content
            assert client.sock is sock
            assert len(content) == (0 if method == "HEAD" else int(response.getheader("Content-Length")))
            if path.endswith(".jpg"):
                assert content == (tmp_path / "PIA07782.jpg").read_bytes()
                assert response.getheader("Content-Type") == "image/jpeg"
                assert content.startswith(b"\xff\xd8")
    finally:
        client.close()
        server.shutdown()
        server.server_close()
        thread.join()
