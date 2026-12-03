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
from tempfile import NamedTemporaryFile
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from marslib.raster import TiffRaster
from planetlib.catalog import DEM_WIDTHS, PLANETS, dem_texture_path
from planetlib.dem import check_global_dem, pack_dem
from planetlib.mapdata import CustomDEM, MapData
from planetlib.spk import EphemerisKernel


class DesktopAtlas:
    def __init__(self, bundle, user_dir):
        self.atlas = MapData(bundle / "kernels", ROOT / "data", bundle / "cache")
        self.default_kernel = EphemerisKernel.open(bundle / "kernels" / "de440s.bsp")
        self.user_dir = user_dir
        self.imports = user_dir / "imports"
        self.imports.mkdir(parents=True, exist_ok=True)
        self.preferences = user_dir / "sources.json"
        self.entries = self.restore_sources()

    def entry_path(self, entry):
        asset = entry["asset"]
        if not re.fullmatch(r"[0-9a-f]{32}(?:\.bsp)?", asset):
            raise ValueError("自定义数据记录无效")
        return self.imports / asset

    def restore_sources(self):
        entries = {}
        self.set_kernel(self.default_kernel)
        if not self.preferences.is_file():
            return entries
        try:
            saved = json.loads(self.preferences.read_text(encoding="utf-8"))
            if not isinstance(saved, dict):
                raise ValueError("sources.json 必须是对象")
        except (OSError, ValueError) as error:
            print(f"无法读取自定义数据设置：{error}", file=sys.stderr)
            return entries
        for key, entry in saved.items():
            try:
                asset = self.entry_path(entry)
                if key == "spk":
                    self.set_kernel(EphemerisKernel.open(asset, entry["name"], custom=True))
                elif key in self.atlas.planets:
                    if not all(dem_texture_path(asset, key, level).is_file() for level in DEM_WIDTHS):
                        raise ValueError("高程缓存不完整")
                    self.atlas.planets[key].custom_dem = CustomDEM(asset, entry["name"], float(entry["resolution_m"]))
                else:
                    continue
                entries[key] = entry
            except (OSError, ValueError, KeyError, TypeError) as error:
                print(f"无法恢复 {key} 的自定义数据：{error}", file=sys.stderr)
        return entries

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
            path = self.entry_path(previous)
            try:
                if path.is_dir():
                    shutil.rmtree(path)
                else:
                    path.unlink(missing_ok=True)
            except OSError as error:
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
            return self.default_kernel.metadata()
        raise ValueError("无效的桌面数据操作")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", type=Path, required=True)
    parser.add_argument("--user-dir", type=Path, required=True)
    args = parser.parse_args()
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)
    desktop = DesktopAtlas(args.bundle, args.user_dir)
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
