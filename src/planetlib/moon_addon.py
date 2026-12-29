"""Optional detailed Moon in the lightweight desktop packages."""
import json
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from .lunar_lite import LITE_MAPS, LunarLite
from .offline import sha256

MOON_ARCHIVE = "PlanetPhase-moon-map.zip"
MOON_DIRECTORY = "MoonData"
MOON_MANIFEST = "moon-addon.json"
MOON_FILES = (*LITE_MAPS, "moon_tiles.sqlite", "moon_dem_high.png",
              "moon_features.json", "moon_prominence.json")


def find_moon_addon(bundle, user_dir):
    """Only an adjacent ZIP or unpacked MoonData folder activates the map."""
    manifest = bundle / MOON_MANIFEST
    archive = bundle.parent / MOON_ARCHIVE
    local = bundle.parent / MOON_DIRECTORY
    if not manifest.is_file() or not (local.is_dir() or archive.is_file()):
        return None
    expected = json.loads(manifest.read_text(encoding="utf-8"))
    if set(expected) != set(MOON_FILES):
        raise ValueError("月面补充包清单无效")

    def complete(directory):
        return all((directory / name).is_file()
                   and (directory / name).stat().st_size == expected[name]["bytes"]
                   and sha256(directory / name) == expected[name]["sha256"] for name in MOON_FILES)

    if local.is_dir() and complete(local):
        LunarLite(local)
        return local
    if not archive.is_file():
        raise ValueError("MoonData 目录缺少配套的月面数据")

    # Unpack only the known data files. A partial or incompatible download
    # must leave both the installed preview and previously verified data intact.
    target = user_dir / "moon" / sha256(archive)
    if not complete(target):
        target.parent.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(dir=target.parent) as folder, ZipFile(archive) as source:
            staged = Path(folder)
            for name in MOON_FILES:
                entry = source.getinfo(f"{MOON_DIRECTORY}/{name}")
                if entry.file_size != expected[name]["bytes"]:
                    raise ValueError("月面补充包与主程序不匹配")
                with source.open(entry) as data, (staged / name).open("wb") as output:
                    shutil.copyfileobj(data, output)
            if not complete(staged):
                raise ValueError("月面补充包校验失败")
            LunarLite(staged)
            target.mkdir(exist_ok=True)
            for name in MOON_FILES:
                (staged / name).replace(target / name)
    return target
