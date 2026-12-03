from __future__ import annotations

import base64
import json
import threading
import urllib.error
import urllib.request
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[1]
import sys
sys.path.insert(0, str(ROOT / "src"))

pytest.importorskip("marslib")
from marslib.features import FeatureCatalogue  # noqa: E402
from venuslib.config import features_path, web_dir  # noqa: E402
from venuslib.render import disk_radius_fraction  # noqa: E402

sys.path.insert(0, str(ROOT / "web"))
from venus_server import VenusService, build_server  # noqa: E402


class FakeTextures:
    def __init__(self):
        x = np.linspace(0, 255, 128, dtype=np.float32)
        y = np.linspace(40, 220, 64, dtype=np.float32)
        self._texture = np.dstack([
            np.tile(x[None, :], (64, 1)),
            np.tile(y[:, None], (1, 128)),
            np.full((64, 128), 140.0, dtype=np.float32),
        ]).astype(np.uint8)

    def texture(self, kind="color"):
        return self._texture

    def elevation(self, lon, lat):
        return {"elevation_m": 1000.0, "resolution_km": 4.64,
                "width": 8192, "height": 4096}

    def describe(self):
        return {"ready": True, "texture_width": 128, "texture_height": 64,
                "elevation_width": 8192, "elevation_height": 4096,
                "sources": {"colour": "fake", "topography": "fake"}}

    def ensure(self):
        return None


def _service():
    service = VenusService.__new__(VenusService)
    service._lock = threading.RLock()
    service._render_cache = __import__("collections").OrderedDict()
    service._render_limit = 4
    service.features = FeatureCatalogue(features_path())
    service.textures = FakeTextures()
    service.color_path = Path("fake_color.tif")
    service.topography_path = Path("fake_topography.tif")
    service.features_file = features_path()
    service.web_dir = web_dir()
    service.kernel_dir = ROOT / "kernels"
    return service


def _get(url):
    with urllib.request.urlopen(url, timeout=20) as response:
        return response.status, response.headers.get("Content-Type"), response.read()


@pytest.fixture()
def live_server():
    service = _service()
    server = build_server(service, "127.0.0.1", 0)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield service, f"http://127.0.0.1:{server.server_address[1]}"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


def test_health_and_features(live_server):
    _, base = live_server
    status, content_type, body = _get(base + "/api/health")
    assert status == 200
    assert "application/json" in content_type
    health = json.loads(body)
    assert health["ok"] is True
    assert health["service"] == "venus-phase"
    assert health["feature_count"] == 1985
    assert len(health["feature_classes"]) == 21

    status, _, body = _get(base + "/api/features")
    payload = json.loads(body)
    assert status == 200
    assert payload["total"] == 1985
    assert payload["body"] == "Venus"
    assert payload["errors"] == []


def test_view_returns_a_disk_and_geometry(live_server):
    _, base = live_server
    status, _, body = _get(
        base + "/api/view?when=2026-06-01T04:00:00Z&width=320&texture=color")
    assert status == 200
    payload = json.loads(body)
    assert payload["width"] == 320
    assert payload["height"] == 320
    assert payload["radius_fraction"] == disk_radius_fraction
    assert payload["report"]["illuminated"] == pytest.approx(0.795, abs=0.005)
    assert payload["ambient"] == pytest.approx(0.012)
    assert payload["brightness"] == pytest.approx(1.0)
    assert payload["report"]["subsolar"]["lat"] == pytest.approx(-2.6, abs=0.2)
    assert payload["image"].startswith("data:image/png;base64,")
    png = base64.b64decode(payload["image"].split(",", 1)[1])
    assert png.startswith(b"\x89PNG\r\n\x1a\n")
    assert len(png) > 1000
    assert len(payload["report"]["body_axes"]) == 3


def test_ambient_changes_the_png(live_server):
    _, base = live_server
    low = json.loads(_get(base + "/api/view?when=2026-06-01T04:00:00Z"
                          "&width=320&texture=color&ambient=0")[2])
    high = json.loads(_get(base + "/api/view?when=2026-06-01T04:00:00Z"
                           "&width=320&texture=color&ambient=0.24")[2])
    assert low["ambient"] == 0.0
    assert high["ambient"] == 0.24
    assert low["image"] != high["image"]


def test_brightness_changes_the_png(live_server):
    _, base = live_server
    normal = json.loads(_get(base + "/api/view?when=2026-06-01T04:00:00Z"
                             "&width=320&texture=color&brightness=1")[2])
    bright = json.loads(_get(base + "/api/view?when=2026-06-01T04:00:00Z"
                             "&width=320&texture=color&brightness=1.5")[2])
    assert normal["brightness"] == 1.0
    assert bright["brightness"] == 1.5
    assert normal["image"] != bright["image"]


def test_elevation_texture_and_point(live_server):
    service, base = live_server
    status, _, body = _get(
        base + "/api/view?when=2026-06-01T04:00:00Z&width=320&texture=elevation")
    assert status == 200
    assert json.loads(body)["texture"] == "elevation"

    status, _, body = _get(base + "/api/point?lon=3.3&lat=65.2")
    assert status == 200
    point = json.loads(body)
    assert point["elevation_m"] == 1000.0
    assert point["resolution_km"] == 4.64
    assert service.textures is not None


def test_static_page_and_errors(live_server):
    _, base = live_server
    status, content_type, body = _get(base + "/")
    assert status == 200
    assert "text/html" in content_type
    assert b"\xe9\x87\x91\xe6\x98\x9f\xe7\x9b\xb8\xe4\xbd\x8d" in body  # 金星相位

    status, _, body = _get(base + "/static/venus.js")
    assert status == 200
    assert b"VenusProjection" in body

    with pytest.raises(urllib.error.HTTPError) as error:
        _get(base + "/api/view?when=not-a-date")
    assert error.value.code == 400

    with pytest.raises(urllib.error.HTTPError) as error:
        _get(base + "/api/nope")
    assert error.value.code == 404


def test_view_cache_returns_identical_png(live_server):
    _, base = live_server
    url = base + "/api/view?when=2026-06-01T04:00:00Z&width=320&texture=color"
    first = json.loads(_get(url)[2])["image"]
    second = json.loads(_get(url)[2])["image"]
    assert first == second
