"""Serve the desktop window through pipes and manage its local data imports."""

from __future__ import annotations

import argparse
import base64
from contextlib import closing
import json
from pathlib import Path
import re
import shutil
import sys
from tempfile import NamedTemporaryFile, TemporaryDirectory
from uuid import uuid4
from zipfile import BadZipFile
from zlib import error as ZlibError

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from marslib.raster import TiffRaster
from planetlib.catalog import DEM_WIDTHS, PLANETS, dem_texture_path
from planetlib.dem import check_global_dem, pack_dem
from planetlib.mapdata import CustomDEM, MapData
from planetlib.moon_addon import find_moon_addon
from planetlib.offline import DATA_ARCHIVE, LITE_DIRECTORY, SPK, bundle_present, extract_bundle, lite_present
from planetlib.spk import EphemerisKernel


class DesktopAtlas:
    def __init__(self, bundle, user_dir, portable_package=None):
        lite = bundle.name == LITE_DIRECTORY
        self.bundled_cache = bundle if lite else bundle / "cache"
        self.user_dir = user_dir
        self.imports = user_dir / "imports"
        self.imports.mkdir(parents=True, exist_ok=True)
        self.moon_addon = None
        self.moon_error = None
        if lite:
            try:
                self.moon_addon = find_moon_addon(bundle, user_dir)
            except (OSError, ValueError, TypeError, KeyError, RuntimeError, BadZipFile, EOFError, ZlibError) as error:
                self.moon_error = "月面补充包校验失败，已保留月相总览。请重新下载匹配的补充包。"
                print(self.moon_error, error, file=sys.stderr)
        self.preferences = user_dir / "sources.json"
        saved = self.read_sources()
        name = None
        if lite and lite_present(bundle):
            name = "内置轻量地图"
        elif bundle_present(bundle, base=True):
            name = "内置高清数据" if bundle_present(bundle) else "内置基础地图"
        self.atlas, self.default_kernel, self.entries = self.load_bundle(bundle, name, saved, lite=lite)
        self.entries.update({key: saved[key] for key in ("offline", "portable") if key in saved})
        portable_error = None
        if portable_package and portable_package.is_file():
            try:
                stat = portable_package.stat()
                signature = [str(portable_package.resolve()), stat.st_size, stat.st_mtime_ns]
                entry = self.entries.get("portable")
                if (isinstance(entry, dict) and entry.get("archive") == signature
                        and bundle_present(self.entry_path(entry))):
                    self.restore_bundle(entry)
                else:
                    self.import_offline(portable_package, "portable", signature)
                return
            except (OSError, ValueError, KeyError, TypeError, RuntimeError) as error:
                portable_error = f"高清离线数据包未启用。{error}"
        if self.entries.get("offline"):
            try:
                self.restore_bundle(self.entries["offline"])
            except (OSError, ValueError, KeyError, TypeError) as error:
                print(f"无法恢复离线数据包：{error}", file=sys.stderr)
        for planet in self.atlas.planets.values():
            planet.offline_error = portable_error or self.moon_error

    def restore_bundle(self, entry):
        directory = self.entry_path(entry)
        if not bundle_present(directory):
            raise ValueError("已解压的离线数据包不完整")
        atlas, kernel, _ = self.load_bundle(directory, entry["name"], self.entries)
        self.atlas.close()
        self.atlas, self.default_kernel = atlas, kernel

    def entry_path(self, entry):
        asset = entry["asset"]
        if not re.fullmatch(r"[0-9a-f]{32}(?:\.bsp)?", asset):
            raise ValueError("自定义数据记录无效")
        return self.imports / asset

    def read_sources(self):
        if not self.preferences.is_file():
            return {}
        try:
            saved = json.loads(self.preferences.read_text(encoding="utf-8"))
            if not isinstance(saved, dict):
                raise ValueError("sources.json 必须是对象")
        except (OSError, ValueError) as error:
            print(f"无法读取自定义数据设置：{error}", file=sys.stderr)
            return {}
        return saved

    def load_bundle(self, bundle, name, saved, *, lite=False):
        kernels = bundle if lite else bundle / "kernels"
        path = kernels / Path(SPK).name
        default_kernel = EphemerisKernel.open(path) if path.is_file() else None
        atlas = MapData(kernels, ROOT / "data", bundle if lite else bundle / "cache", self.bundled_cache,
                        moon_addon=self.moon_addon)
        for planet in atlas.planets.values():
            planet.offline_pack = name
            planet.offline_error = self.moon_error
            planet.ephemeris_kernel = default_kernel
        entries = {}
        for key, entry in saved.items():
            if key != "spk" and key not in atlas.planets:
                continue
            try:
                asset = self.entry_path(entry)
                if key == "spk":
                    kernel = EphemerisKernel.open(asset, entry["name"], custom=True)
                    for planet in atlas.planets.values():
                        planet.ephemeris_kernel = kernel
                else:
                    if not all(dem_texture_path(asset, key, level).is_file() for level in DEM_WIDTHS):
                        raise ValueError("高程缓存不完整")
                    atlas.planets[key].custom_dem = CustomDEM(asset, entry["name"], float(entry["resolution_m"]))
                entries[key] = entry
            except (OSError, ValueError, KeyError, TypeError) as error:
                print(f"无法恢复 {key} 的自定义数据：{error}", file=sys.stderr)
        return atlas, default_kernel, entries

    def set_kernel(self, kernel):
        for planet in self.atlas.planets.values():
            planet.ephemeris_kernel = kernel

    def commit_source(self, key, entry=None):
        entries = dict(self.entries)
        previous = entries.pop(key, None)
        if entry:
            entries[key] = entry
        with NamedTemporaryFile(dir=self.user_dir, delete=False) as handle:
            temporary = Path(handle.name)
        try:
            temporary.write_text(json.dumps(entries, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            temporary.replace(self.preferences)
        finally:
            temporary.unlink(missing_ok=True)
        self.entries = entries
        if previous:
            try:
                path = self.entry_path(previous)
                if path.is_dir():
                    shutil.rmtree(path)
                else:
                    path.unlink(missing_ok=True)
            except (OSError, ValueError, KeyError, TypeError) as error:
                print(f"无法清理旧导入文件：{error}", file=sys.stderr)

    def import_dem(self, planet, path):
        if path.suffix.lower() not in (".tif", ".tiff"):
            raise ValueError("请选择兼容的 GeoTIFF 高程文件")
        if planet not in self.atlas.planets:
            raise ValueError("请选择要替换高程的行星")
        asset = self.imports / uuid4().hex
        try:
            with closing(TiffRaster(path, radius_m=PLANETS[planet].radius_km * 1000)) as raster:
                check_global_dem(raster)
                asset.mkdir()
                for level, width in DEM_WIDTHS.items():
                    pack_dem(raster, dem_texture_path(asset, planet, level), width)
                resolution = round(raster.resolution_m, 1)
            self.commit_source(planet, {"asset": asset.name, "name": path.name, "resolution_m": resolution})
        except Exception:
            shutil.rmtree(asset, ignore_errors=True)
            raise
        target = self.atlas.planets[planet]
        target.custom_dem = CustomDEM(asset, path.name, resolution)
        target.packed_dem = None
        return {"name": path.name}

    def import_spk(self, path):
        kernel = EphemerisKernel.open(path, custom=True)
        asset = self.imports / (uuid4().hex + ".bsp")
        try:
            shutil.copyfile(kernel.path, asset)
            kernel = EphemerisKernel.open(asset, path.name, custom=True)
            self.commit_source("spk", {"asset": asset.name, "name": path.name})
        except Exception:
            asset.unlink(missing_ok=True)
            raise
        self.set_kernel(kernel)
        return kernel.metadata()

    def import_offline(self, path, key="offline", signature=None):
        if path.suffix.lower() != ".zip":
            raise ValueError(f"请选择 {DATA_ARCHIVE}")
        asset = self.imports / uuid4().hex
        atlas = None
        try:
            with TemporaryDirectory(dir=self.imports) as temporary:
                staged = Path(temporary) / "data"
                extract_bundle(path, staged)
                staged.rename(asset)
            atlas, kernel, _ = self.load_bundle(asset, path.name, self.entries)
            entry = {"asset": asset.name, "name": path.name}
            if signature is not None:
                entry["archive"] = signature
            self.commit_source(key, entry)
        except Exception:
            if atlas is not None:
                atlas.close()
            shutil.rmtree(asset, ignore_errors=True)
            raise
        self.atlas.close()
        self.atlas, self.default_kernel = atlas, kernel
        return {"name": path.name}

    def handle(self, request):
        op = request.get("op")
        if op == "get":
            result = self.atlas.get(request["target"])
            return {"body": base64.b64encode(result.content).decode("ascii"), "status": result.status,
                    "media_type": result.media_type, "cache_control": result.cache_control}
        if op == "import-dem":
            return self.import_dem(request.get("planet"), Path(request["file"]))
        if op == "import-spk":
            return self.import_spk(Path(request["file"]))
        if op == "import-offline":
            return self.import_offline(Path(request["file"]))
        if op == "reset-dem" and request.get("planet") in self.atlas.planets:
            key = request["planet"]
            self.commit_source(key)
            planet = self.atlas.planets[key]
            planet.custom_dem = None
            planet.packed_dem = None
            return {}
        if op == "reset-spk":
            self.commit_source("spk")
            self.set_kernel(self.default_kernel)
            return self.default_kernel.metadata() if self.default_kernel else {}
        raise ValueError("无效的桌面数据操作")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", type=Path, required=True)
    parser.add_argument("--user-dir", type=Path, required=True)
    parser.add_argument("--portable-package", type=Path)
    args = parser.parse_args()
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)
    sys.stderr.reconfigure(encoding="utf-8")
    desktop = DesktopAtlas(args.bundle, args.user_dir, args.portable_package)
    try:
        for line in sys.stdin:
            ident = None
            try:
                request = json.loads(line)
                ident = request["id"]
                payload = {"result": desktop.handle(request)}
            except (ValueError, OSError, KeyError, RuntimeError, OverflowError) as error:
                payload = {"error": str(error)}
            print(json.dumps({"id": ident, **payload}, ensure_ascii=False, separators=(",", ":")))
    finally:
        desktop.atlas.close()


if __name__ == "__main__":
    main()
