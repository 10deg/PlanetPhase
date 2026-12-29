"""Optional LunarMap Lite assets and the separate PlanetPhase data bundles."""
from contextlib import closing
import hashlib
import json
import sqlite3
import struct
from zipfile import ZipFile

from PIL import Image

from tools.build_lowres_data import build
from desktop.worker import DesktopAtlas
from planetlib.catalog import SCHEMATIC_TEXTURES
from planetlib.lite import stage_moon_preview
from planetlib.lunar_lite import ATLAS
from planetlib.mapdata import MapData
from planetlib.moon_addon import MOON_ARCHIVE, MOON_DIRECTORY, MOON_FILES, MOON_MANIFEST


def stub_tile(level, index):
    # Stub AVIF headers let the reader test byte ranges without an AVIF codec.
    return struct.pack(">I8sHH", 16, b"ftypavif", level, index)


def write_lunar_maps(path):
    with ZipFile(path / ATLAS, "w") as archive:
        for z in range(6):
            count = 2 * 4**z
            start = 16 + 8 * (count + 1)
            header = struct.pack("<4sIII", b"LMN1", 2 << z, 1 << z, 341 if z == 5 else 256)
            offsets = b"".join(struct.pack("<Q", start + i * 16) for i in range(count + 1))
            tiles = b"".join(stub_tile(z, i) for i in range(count))
            archive.writestr(f"z{z}.atlas", header + offsets + tiles)


def test_lunar_static_tiles_do_not_replace_phase(tmp_path, lunar_base):
    write_lunar_maps(tmp_path)
    route = "/api/map/moon/tile/"
    with closing(MapData(tmp_path, lunar_base.parent, tmp_path)) as atlas:
        health = json.loads(atlas.get("/api/moon/map").content)
        assert health["cache"]["max_zoom"] == 0
        assert health["textures"]["lunar"]["cache"]["tile_count"] == 2730
        assert set(health["textures"]) == {"lunar"}
        assert atlas.get(route + "0/0/0.jpg").content == (lunar_base / "0.jpg").read_bytes()
        assert atlas.get(route + "0/0/0.jpg?texture=lunar").content == stub_tile(0, 0)
        tile = atlas.get(route + "5/63/31.jpg?texture=lunar")
        assert tile.media_type == "image/avif" and tile.content == stub_tile(5, 2047)
        for invalid in ("5/64/31", "5/63/32", "6/0/0"):
            assert atlas.get(route + invalid + ".jpg?texture=lunar").status == 404
        for retired in ("wac", "near", "far"):
            assert atlas.get(route + "0/0/0.jpg?texture=" + retired).status == 404

    (tmp_path / ATLAS).write_bytes(b"damaged atlas")
    with closing(MapData(tmp_path, lunar_base.parent, tmp_path)) as atlas:
        assert not json.loads(atlas.get("/api/moon/map").content)["textures"]
        assert atlas.get(route + "0/0/0.jpg").status == 200


def test_moon_map_pack_keeps_only_the_global_atlas(tmp_path):
    write_lunar_maps(tmp_path)
    for side in ("near", "far"):
        (tmp_path / f"LROC-{side}-64P-Q70.lroc").write_bytes(b"legacy")
    out = tmp_path / "output"
    build(["moon-map"], out, tmp_path, tmp_path)
    with ZipFile(out / "moon-map.zip") as bundle:
        meta = json.loads(bundle.read("moon-map.json"))
        assert set(meta["files"]) == {ATLAS} and "orthographic_plates" not in meta
        assert not any(name.endswith(".lroc") for name in bundle.namelist())
        assert bundle.read("MapData/" + ATLAS) == (tmp_path / ATLAS).read_bytes()
    assert not any(name.endswith(".lroc") for name in MOON_FILES)
    with closing(MapData(tmp_path, tmp_path, tmp_path)) as atlas:
        assert set(json.loads(atlas.get("/api/moon/map").content)["textures"]) == {"lunar"}
        assert atlas.get("/api/map/moon/tile/0/0/0.jpg?texture=near").status == 404


def test_independent_outer_planet_packs(tmp_path):
    out = tmp_path / "output"
    build(["saturn"], out, tmp_path, tmp_path)
    build(["uranus", "neptune"], out, tmp_path, tmp_path)
    checksums = (out / "SHA256SUMS").read_text().splitlines()
    assert len(checksums) == 3
    installed = out / "MapData"
    for body, filename in SCHEMATIC_TEXTURES.items():
        archive = out / (body + ".zip")
        assert f"{hashlib.sha256(archive.read_bytes()).hexdigest()}  {archive.name}" in checksums
        with ZipFile(archive) as bundle:
            assert set(bundle.namelist()) == {body + ".json", "MapData/" + filename}
            meta = json.loads(bundle.read(body + ".json"))
            image = bundle.read("MapData/" + filename)
            assert image == (installed / filename).read_bytes()
            assert meta["files"][filename]["sha256"] == hashlib.sha256(image).hexdigest()
            assert meta["schematic"] is True and meta["dem"] is None
            with Image.open(installed / filename) as texture:
                assert list(texture.size) == meta["texture"] == ([2048, 1024] if body == "saturn" else [256, 128])
    query = "/api/sky?when=2026-12-26T18:26&tz=8"
    with closing(MapData(installed, tmp_path, installed)) as atlas:
        textures = json.loads(atlas.get(query).content)["textures"]
        for body, filename in SCHEMATIC_TEXTURES.items():
            assert atlas.get(textures[body]).content == (installed / filename).read_bytes()
    with closing(MapData(tmp_path, tmp_path, tmp_path)) as atlas:
        assert "textures" not in json.loads(atlas.get(query).content)


def test_desktop_moon_addon_keeps_basic_preview_and_survives_bad_download(tmp_path):
    install = tmp_path / "轻量版"
    maps = install / "MapData"
    maps.mkdir(parents=True)
    user = tmp_path / "profile"
    extra = tmp_path / "source"
    extra.mkdir()
    write_lunar_maps(extra)
    (extra / "moon_features.json").write_text('{"features":[]}')
    (extra / "moon_prominence.json").write_text("{}")
    Image.new("RGB", (64, 32)).save(extra / "moon_dem_high.png")
    Image.new("RGB", (16, 8)).save(maps / "moon_dem_low.png")
    with closing(sqlite3.connect(extra / "moon_tiles.sqlite")) as db, db:
        db.execute("CREATE TABLE metadata (key TEXT, value TEXT)")
        db.executemany("INSERT INTO metadata VALUES (?,?)",
                       [("max_zoom", "1"), ("tile_count", "3"), ("built_at", "1")])
        db.execute("CREATE TABLE tiles (z INTEGER, x INTEGER, y INTEGER, data BLOB)")
        db.executemany("INSERT INTO tiles VALUES (?,?,?,?)",
                       [(0, 0, 0, b"west"), (0, 1, 0, b"east"), (1, 0, 0, b"detail")])
    stage_moon_preview(extra / "moon_tiles.sqlite", maps / "moon_tiles.sqlite")
    manifest = {name: {"bytes": (extra / name).stat().st_size,
                       "sha256": hashlib.sha256((extra / name).read_bytes()).hexdigest()} for name in MOON_FILES}
    (maps / MOON_MANIFEST).write_text(json.dumps(manifest))
    archive = install / MOON_ARCHIVE

    def verify(enabled, error=False):
        desktop = DesktopAtlas(maps, user)
        with closing(desktop.atlas) as atlas:
            assert (b"data-moon-preview" in atlas.get("/").content) != enabled
            assert bool(desktop.moon_error) == error
            assert atlas.get("/api/map/moon/tile/0/0/0.jpg").content == b"west"
            assert atlas.get("/api/map/moon/dem.png?resolution=low").content == (maps / "moon_dem_low.png").read_bytes()
            assert atlas.get("/api/map/moon/tile/1/0/0.jpg").status == (200 if enabled else 404)
            assert atlas.get("/api/map/moon/dem.png?resolution=high").status == (200 if enabled else 404)
            assert atlas.get("/api/map/moon/tile/0/1/0.jpg?texture=lunar").status == (200 if enabled else 404)
            assert atlas.planets["moon"].preview_zoom() == int(enabled)

    verify(False)
    archive.write_bytes(b"partial download")
    verify(False, True)
    for corrupt in (True, False):
        with ZipFile(archive, "w") as z:
            for name in MOON_FILES:
                content = (extra / name).read_bytes()
                if corrupt and name == "moon_features.json":
                    content = b"!" * len(content)
                z.writestr(f"{MOON_DIRECTORY}/{name}", content)
        verify(not corrupt, corrupt)
    verify(True)
    archive.rename(tmp_path / "removed.zip")
    verify(False)
    extra.rename(install / MOON_DIRECTORY)
    verify(True)
