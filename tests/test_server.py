from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request
from pathlib import Path
import sys

import numpy as np
from PIL import Image
import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
sys.path.insert(0, str(ROOT / "web"))

from marslib.pyramid import build_tiles  # noqa: E402
from marslib.raster import TiffRaster  # noqa: E402
from map_server import MapService, build_server  # noqa: E402


def _write_sources(directory: Path) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    height, width = 512, 1024
    y, x = np.mgrid[0:height, 0:width]
    rgb = np.empty((height, width, 3), dtype=np.uint8)
    rgb[..., 0] = (x * 255 // (width - 1))
    rgb[..., 1] = (y * 255 // (height - 1))
    rgb[..., 2] = ((x + y) * 127 // (width + height - 2))
    Image.fromarray(rgb).save(directory / "Mars_ClrMosaic_test.tif",
                              format="TIFF", compression="raw")
    dem = ((x * 3 + y * 5) % 5000 - 2500).astype(np.int16)
    Image.fromarray(dem).save(directory / "Mars_DEM_test.tif",
                              format="TIFF", compression="raw")


@pytest.fixture()
def service(tmp_path):
    kernels = tmp_path / "kernels"
    _write_sources(kernels)
    db = tmp_path / "tiles.sqlite"
    source = TiffRaster(kernels / "Mars_ClrMosaic_test.tif")
    try:
        build_tiles(source, db, max_zoom=0, quality=80)
    finally:
        source.close()
    features = tmp_path / "features.json"
    features.write_text(
        json.dumps({"format": "mars-features", "classes": [], "features": [
            {"id": "a", "name_zh": "甲", "lon": 10, "lat": 20, "class": "other"},
            {"id": "b", "name_zh": "乙", "lon": 30, "lat": -10, "class": "other"},
        ]}, ensure_ascii=False), encoding="utf-8")
    instance = MapService(kernel=kernels, tile_db=db, features_file=features)
    yield instance
    instance.close()


def test_service_health_and_data(service):
    health = service.health()
    assert health["ok"] and health["service"] == "mars-map"
    assert health["cache"]["available"]
    assert health["cache"]["max_zoom"] == 0
    assert health["color"]["width"] == 1024
    assert health["dem"]["width"] == 1024  # the fixture DEM is also 1024 wide
    assert health["feature_count"] == 2
    payload = service.features_payload()
    assert payload["total"] == 2
    sample = service.point(0.0, 0.0)
    assert sample["elevation"] is not None
    assert sample["source"].endswith("Mars_DEM_test.tif")
    assert service.tile(0, 0, 0).startswith(b"\xff\xd8")


def test_http_routes(service):
    server = build_server("127.0.0.1", 0, service)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    port = server.server_address[1]
    base = f"http://127.0.0.1:{port}"
    try:
        with urllib.request.urlopen(base + "/api/map/health") as response:
            health = json.loads(response.read())
        assert health["service"] == "mars-map"
        with urllib.request.urlopen(base + "/api/map/features") as response:
            features = json.loads(response.read())
        assert features["total"] == 2
        with urllib.request.urlopen(base + "/api/map/tile/0/0/0.jpg") as response:
            body = response.read()
            assert response.headers["Content-Type"] == "image/jpeg"
        assert body.startswith(b"\xff\xd8")
        with urllib.request.urlopen(base + "/api/map/point?lon=0&lat=0") as response:
            point = json.loads(response.read())
        assert point["elevation"]["samples"] > 0
        with pytest.raises(urllib.error.HTTPError) as error:
            urllib.request.urlopen(base + "/api/map/tile/9/0/0.jpg")
        assert error.value.code == 404
    finally:
        server.shutdown()
        server.server_close()
