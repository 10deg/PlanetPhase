#!/usr/bin/env python3
"""Print the discovered Mars rasters and a few sample elevations."""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "src"
if str(SRC) not in sys.path:
    sys.path.insert(0, str(SRC))

from marslib.config import kernel_dir, tile_db_path  # noqa: E402
from marslib.pyramid import TileStore  # noqa: E402
from marslib.raster import TiffRaster, find_sources  # noqa: E402


def main() -> int:
    dem_path, color_path = find_sources(kernel_dir())
    print(f"kernels: {kernel_dir()}")
    for label, path in (("DEM", dem_path), ("COLOR", color_path)):
        if not path:
            print(f"{label}: 未找到")
            continue
        raster = TiffRaster(path)
        try:
            info = raster.describe()
            print(f"{label}: {info['name']}")
            print(f"  {info['width']} x {info['height']} · {info['samples']} 波段 · "
                  f"{info['bits']} bit · {info['resolution_m']:.1f} m/px")
            if raster.samples == 1:
                for lon, lat in ((226.2, 18.65), (70.5, -42.4), (0.0, 0.0)):
                    sample = raster.elevation(lon, lat)
                    if sample:
                        print(f"  ({lon:8.2f}, {lat:6.2f})  {sample['elevation_m']:+.0f} m")
        finally:
            raster.close()
    store = TileStore(tile_db_path())
    print(f"tiles: {tile_db_path()}")
    print(f"  {store.info()}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
