"""Check the desktop data path without a network server or GUI runtime."""

import json
import os
from types import SimpleNamespace

import numpy as np
from PIL import Image, TiffImagePlugin
import pytest

from desktop import worker


def body_state(desktop, body="venus"):
    result = desktop.atlas.get(f"/api/map/{body}/health")
    assert result.status == 200
    return json.loads(result.content)


@pytest.fixture()
def offline(tmp_path, monkeypatch):
    monkeypatch.setattr(worker, "DEM_WIDTHS", {"high": 64, "low": 16})
    bundle = tmp_path / "offline"
    kernels = bundle / "kernels"
    kernels.mkdir(parents=True)
    (kernels / "de440s.bsp").write_bytes(b"kernel")

    def inspect(path, name=None, custom=False):
        if path.read_bytes() != b"kernel":
            raise ValueError("fixture is not a kernel")
        return SimpleNamespace(path=path, metadata=lambda: {"name": name or path.name, "custom": custom})

    monkeypatch.setattr(worker.EphemerisKernel, "open", inspect)
    user = tmp_path / "user"
    desktop = worker.DesktopAtlas(bundle, user)
    yield desktop, bundle, user
    desktop.atlas.close()


def test_import_geotiff_retains_source_and_reads_without_pread(tmp_path, offline, monkeypatch):
    desktop, bundle, user = offline
    monkeypatch.delattr(os, "pread", raising=False)
    tags = TiffImagePlugin.ImageFileDirectory_v2()
    tags[33550] = (360.0 / 16, 180.0 / 8, 0.0)
    tags[33922] = (0.0, 0.0, 0.0, -180.0, 90.0, 0.0)
    custom = tmp_path / "自定义地形.tif"
    pixels = np.full((8, 16), -420, dtype=np.int32)
    Image.fromarray(pixels).save(custom, compression="raw", tiffinfo=tags)
    assert desktop.import_dem("venus", custom)["name"] == custom.name
    health = body_state(desktop)
    assert health["dem"]["custom"]
    assert health["dem_variants"]["high"]["filled_version"] is None
    assert desktop.atlas.get("/api/map/venus/dem.png?resolution=low").content.startswith(b"\x89PNG")
    result = desktop.atlas.get("/api/map/venus/point?lon=179&lat=0")
    assert json.loads(result.content)["elevation"]["elevation_m"] == -420
    bad = tmp_path / "georeference-missing.tiff"
    Image.fromarray(pixels).save(bad, compression="raw")
    with pytest.raises(ValueError, match="全球等距圆柱"):
        desktop.import_dem("venus", bad)
    restored = worker.DesktopAtlas(bundle, user)
    try:
        assert body_state(restored)["dem"]["name"] == custom.name
        restored.handle({"op": "reset-dem", "planet": "venus"})
        assert body_state(restored)["dem"] is None
    finally:
        restored.atlas.close()


def test_custom_spk_applies_to_all_bodies_and_survives_restart(tmp_path, offline):
    desktop, bundle, user = offline
    source = tmp_path / "我的星历.bsp"
    source.write_bytes(b"kernel")
    desktop.import_spk(source)
    source.unlink()
    restored = worker.DesktopAtlas(bundle, user)
    try:
        assert body_state(restored, "mercury")["ephemeris_kernel"] == {"name": source.name, "custom": True}
        restored.handle({"op": "reset-spk"})
        assert body_state(restored, "mars")["ephemeris_kernel"]["name"] == "de440s.bsp"
    finally:
        restored.atlas.close()
