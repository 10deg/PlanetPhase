"""Read and verify the shared offline map bundle."""

from contextlib import closing
import hashlib
from pathlib import Path
import shutil
import sqlite3
import struct
from zipfile import BadZipFile, ZipFile

from .catalog import DEM_WIDTHS, PLANETS, dem_texture_path


DATA_ARCHIVE = "PlanetPhase-offline-data.zip"
BASE_TILE_ZOOM = 2
SPK = "kernels/de440s.bsp"
SPK_SHA256 = "c1c7feeab882263fc493a9d5a5b2ddd71b54826cdf65d8d17a76126b260a49f2"
VENUS_FILL = "kernels/Venus_PDS_Topo.dat"


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def dem_files(base=False):
    for key in PLANETS:
        for level, width in DEM_WIDTHS.items():
            if base and level != "low":
                continue
            yield dem_texture_path(Path("cache"), key, level).as_posix(), width
            if key == "venus":
                yield dem_texture_path(Path("cache"), key, level, True).as_posix(), width


def data_files(base=False):
    return [SPK, VENUS_FILL, *(f"cache/{key}_tiles.sqlite" for key in PLANETS),
            *(name for name, _ in dem_files(base))]


def bundle_present(directory, base=False):
    return all((directory / name).is_file() for name in data_files(base))


def check_bundle(directory, base=False):
    if sha256(directory / SPK) != SPK_SHA256:
        raise ValueError("de440s.bsp 的 SHA-256 不匹配")
    if (directory / VENUS_FILL).stat().st_size != 524160:
        raise ValueError("金星 PDS 补缺文件不完整")
    for key, planet in PLANETS.items():
        tile_db = directory / "cache" / f"{key}_tiles.sqlite"
        try:
            with closing(sqlite3.connect(tile_db.resolve().as_uri() + "?mode=ro", uri=True)) as db:
                zoom = db.execute("SELECT value FROM metadata WHERE key = 'max_zoom'").fetchone()
                tile = db.execute("SELECT 1 FROM tiles WHERE z=0 LIMIT 1").fetchone()
                expected_zoom = min(BASE_TILE_ZOOM, planet.tile_zoom) if base else planet.tile_zoom
                if zoom is None or int(zoom[0]) != expected_zoom or tile is None:
                    raise ValueError(f"{planet.name}的瓦片层级不完整")
        except sqlite3.Error as error:
            raise ValueError(f"{planet.name}的瓦片数据库无效") from error
    for filename, width in dem_files(base):
        file = directory / filename
        with file.open("rb") as handle:
            header = handle.read(24)
        expected = b"\x89PNG\r\n\x1a\n" + struct.pack(">I4sII", 13, b"IHDR", width, width // 2)
        if header != expected:
            raise ValueError(f"{file.name} 的高程格式或尺寸无效")


def extract_bundle(archive, destination):
    names = data_files()
    destination.mkdir(parents=True, exist_ok=True)
    try:
        with ZipFile(archive) as source:
            if sorted(source.namelist()) != sorted(names):
                raise ValueError(f"压缩包内容与离线数据清单不符，请选择 {DATA_ARCHIVE}")
            if sum(item.file_size for item in source.infolist()) > shutil.disk_usage(destination).free:
                raise ValueError("本机可用空间不足以解压离线数据包")
            for name in names:
                target = destination / name
                target.parent.mkdir(parents=True, exist_ok=True)
                with source.open(name) as data, target.open("wb") as output:
                    shutil.copyfileobj(data, output, length=1024 * 1024)
    except BadZipFile as error:
        raise ValueError("离线数据 ZIP 已损坏或尚未下载完整") from error
    check_bundle(destination)
