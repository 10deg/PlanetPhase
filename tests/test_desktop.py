"""Check the desktop data path without a network server or GUI runtime."""

from contextlib import closing
import json
import os
import sqlite3
from types import SimpleNamespace
from zipfile import ZipFile

import numpy as np
from PIL import Image, TiffImagePlugin
import pytest

from desktop import worker
from planetlib import offline as offline_data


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


def test_separate_data_pack_survives_restart_and_failed_replacement(tmp_path, offline, monkeypatch):
    _, bundle, _ = offline
    monkeypatch.setattr(offline_data, "DEM_WIDTHS", worker.DEM_WIDTHS)
    monkeypatch.setattr(offline_data, "SPK_SHA256", offline_data.sha256(bundle / offline_data.SPK))
    (bundle / offline_data.VENUS_FILL).write_bytes(bytes(524160))
    cache = bundle / "cache"
    cache.mkdir()
    for key, planet in worker.PLANETS.items():
        with closing(sqlite3.connect(cache / f"{key}_tiles.sqlite")) as db, db:
            db.execute("CREATE TABLE metadata (key TEXT, value TEXT)")
            db.execute("INSERT INTO metadata VALUES ('max_zoom', ?)", (planet.tile_zoom,))
            db.execute("CREATE TABLE tiles (z INTEGER, x INTEGER, y INTEGER, data BLOB)")
            db.execute("INSERT INTO tiles VALUES (0, 0, 0, ?)", (b"tile",))
    for name, width in offline_data.dem_files():
        Image.new("RGBA", (width, width // 2)).save(bundle / name)
    package = tmp_path / "离线数据.zip"
    with ZipFile(package, "w") as archive:
        for name in offline_data.data_files():
            archive.write(bundle / name, name)

    bundled, user = tmp_path / "missing-data", tmp_path / "split-user"
    desktop = worker.DesktopAtlas(bundled, user)
    try:
        assert body_state(desktop)["offline_pack"] is None
        assert not body_state(desktop)["cache"]["available"]
        assert desktop.import_offline(package) == {"name": package.name}
        for key in worker.PLANETS:
            health = body_state(desktop, key)
            assert health["offline_pack"] == package.name
            assert health["cache"]["available"]
            assert health["ephemeris_kernel"]["name"] == "de440s.bsp"
        invalid = tmp_path / "broken.zip"
        with ZipFile(invalid, "w") as archive:
            archive.writestr("../invalid", "wrong package")
        with pytest.raises(ValueError, match="离线数据清单不符"):
            desktop.import_offline(invalid)
        assert body_state(desktop)["offline_pack"] == package.name
        assert len(list(desktop.imports.iterdir())) == 1
    finally:
        desktop.atlas.close()

    package.unlink()
    restored = worker.DesktopAtlas(bundled, user)
    with closing(restored.atlas):
        assert body_state(restored)["offline_pack"] == package.name
        assert restored.atlas.get("/api/map/mars/tile/0/0/0.jpg").content == b"tile"

    portable = tmp_path / offline_data.DATA_ARCHIVE
    with ZipFile(portable, "w") as archive:
        for name in offline_data.data_files():
            archive.write(bundle / name, name)
    for _ in range(2):
        restored = worker.DesktopAtlas(bundle, user, portable)
        with closing(restored.atlas):
            assert body_state(restored)["offline_pack"] == portable.name
            assert len(list(restored.imports.iterdir())) == 2
    portable.write_bytes(b"bad ZIP")
    restored = worker.DesktopAtlas(bundle, user, portable)
    with closing(restored.atlas):
        assert body_state(restored)["offline_pack"] == package.name
