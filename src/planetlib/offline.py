"""Read and verify the shared offline map bundle."""

from contextlib import closing
import hashlib
from pathlib import Path
import shutil
import sqlite3
import struct
from zipfile import BadZipFile, ZipFile

from .catalog import DEM_WIDTHS, JUPITER_TEXTURE, TEXTURES, PLANETS, dem_texture_path


DATA_ARCHIVE = "PlanetPhase-offline-data.zip"
BASE_TILE_ZOOM = 2
LITE_DIRECTORY = "MapData"
LITE_TILE_ZOOM = 1
LITE_DEM_WIDTH = 512
SPK = "kernels/de440s.bsp"
SPK_SHA256 = "c1c7feeab882263fc493a9d5a5b2ddd71b54826cdf65d8d17a76126b260a49f2"
VENUS_FILL = "kernels/Venus_PDS_Topo.dat"
JUPITER_FILE = f"cache/{JUPITER_TEXTURE}"
TEXTURE_FILES = {f"cache/{key}_{variant}_tiles.sqlite": (key, variant)
                 for key, variants in TEXTURES.items() for variant in variants}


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


def data_files(base=False, directory=None):
    extras = [name for name in (*TEXTURE_FILES, JUPITER_FILE) if directory and (directory / name).is_file()]
    names = [SPK, VENUS_FILL, *(f"cache/{key}_tiles.sqlite" for key in PLANETS),
             *(name for name, _ in dem_files(base)), *extras]
    if directory is not None:
        return _legacy_manifest(names, (name for name in names if (directory / name).is_file()))
    return names


def _legacy_manifest(names, present):
    """Only permit a completely absent lunar set, never a partial upgrade."""
    if not any(name.startswith("cache/moon_") for name in present):
        return [name for name in names if not name.startswith("cache/moon_")]
    return names


def bundle_present(directory, base=False):
    return all((directory / name).is_file() for name in data_files(base, directory))


def require_complete_maps(directory):
    """An application without fallback rasters needs the current four-body set."""
    if not all((directory / name).is_file() for name in [*data_files(), *TEXTURE_FILES, JUPITER_FILE]):
        raise ValueError(f"数据包缺少地图文件，请下载最新版 {DATA_ARCHIVE}")
    with (directory / JUPITER_FILE).open("rb") as image:
        if image.read(3) != b"\xff\xd8\xff":
            raise ValueError("木星云图格式无效，请重新下载离线数据包")


def lite_present(directory):
    """Lite has a flat map directory and uses the built-in ephemeris by default."""
    required = [Path(VENUS_FILL).name, *(f"{key}_tiles.sqlite" for key in PLANETS),
                *(Path(name).name for name, _ in dem_files(base=True))]
    return all((directory / name).is_file() for name in required)


def check_bundle(directory, base=False):
    if sha256(directory / SPK) != SPK_SHA256:
        raise ValueError("de440s.bsp 的 SHA-256 不匹配")
    if (directory / VENUS_FILL).stat().st_size != 524160:
        raise ValueError("金星 PDS 补缺文件不完整")
    names = set(data_files(base, directory))
    databases = {f"cache/{key}_tiles.sqlite": planet for key, planet in PLANETS.items()
                 if f"cache/{key}_tiles.sqlite" in names}
    databases.update({name: PLANETS[key] for name, (key, _) in TEXTURE_FILES.items() if name in names})
    for name, planet in databases.items():
        tile_db = directory / name
        try:
            with closing(sqlite3.connect(tile_db.resolve().as_uri() + "?mode=ro", uri=True)) as db:
                zoom = db.execute("SELECT value FROM metadata WHERE key = 'max_zoom'").fetchone()
                tile = db.execute("SELECT 1 FROM tiles WHERE z=0 LIMIT 1").fetchone()
                expected_zoom = min(BASE_TILE_ZOOM, planet.tile_zoom) if base else planet.tile_zoom
                if zoom is None or int(zoom[0]) != expected_zoom or tile is None:
                    raise ValueError(f"{planet.name}的瓦片层级不完整")
                if name in TEXTURE_FILES:
                    key, variant = TEXTURE_FILES[name]
                    product = db.execute("SELECT value FROM metadata WHERE key='source'").fetchone()
                    if product != (TEXTURES[key][variant][0],):
                        raise ValueError(f"{name} 纹理来源不匹配")
                    for z in range(expected_zoom + 1):
                        count, = db.execute(
                            "SELECT count(*) FROM tiles WHERE z=? AND x>=0 AND x<? AND y>=0 AND y<? "
                            "AND length(data)>0", (z, 2 << z, 1 << z)).fetchone()
                        if count != 2 * 4**z:
                            raise ValueError(f"{name} 第 {z} 层纹理瓦片不完整")
        except sqlite3.Error as error:
            raise ValueError(f"{planet.name}的瓦片数据库无效") from error
    for filename, width in dem_files(base):
        if filename not in names:
            continue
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
            present = source.namelist()
            # Accept old bundles without installing the retired grayscale layer.
            if "cache/mercury_bdr_tiles.sqlite" in present:
                present.remove("cache/mercury_bdr_tiles.sqlite")
            names = _legacy_manifest(names, present)
            # The original single-colour offline archive remains valid.
            names.extend(name for name in (*TEXTURE_FILES, JUPITER_FILE) if name in present)
            if sorted(present) != sorted(names):
                raise ValueError(f"压缩包内容与离线数据清单不符，请选择 {DATA_ARCHIVE}")
            if sum(source.getinfo(name).file_size for name in names) > shutil.disk_usage(destination).free:
                raise ValueError("本机可用空间不足以解压离线数据包")
            for name in names:
                target = destination / name
                target.parent.mkdir(parents=True, exist_ok=True)
                with source.open(name) as data, target.open("wb") as output:
                    shutil.copyfileobj(data, output, length=1024 * 1024)
    except BadZipFile as error:
        raise ValueError("离线数据 ZIP 已损坏或尚未下载完整") from error
    check_bundle(destination)
