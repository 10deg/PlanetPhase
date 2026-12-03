#!/usr/bin/env python3
"""Build the cached Venus textures used by the phase page.

Reads the two Venus GeoTIFFs once and writes a 4096 x 2048 colour JPEG, a
matching hypsometric elevation tint, and the full-resolution int16 elevation
grid for point queries.  The server builds these lazily too; this script is for
warming the cache ahead of time or forcing a rebuild after replacing a source.

    ./.venv/bin/python tools/build_venus_textures.py
    ./.venv/bin/python tools/build_venus_textures.py --force
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from venuslib import config, textures  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--kernel-dir", default=None)
    parser.add_argument("--cache-dir", default=None)
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()

    if args.cache_dir:
        config.CACHE_DIR = Path(args.cache_dir)
        config.CACHE_DIR.mkdir(parents=True, exist_ok=True)
    colour, topography = config.find_sources(args.kernel_dir)
    if colour is None or topography is None:
        print("需要 kernels/ 下的 Venus 彩色镶嵌图和 Venus 地形 GeoTIFF",
              file=sys.stderr)
        return 1
    meta = textures.build_textures(colour, topography, force=args.force)
    print(f"colour    {meta.get('sources', {}).get('colour')}")
    print(f"topography {meta.get('sources', {}).get('topography')}")
    print(f"texture   {meta.get('texture_width')} x {meta.get('texture_height')}")
    print(f"elevation {meta.get('elevation_width')} x {meta.get('elevation_height')} "
          f"({meta.get('elevation_min_m')}..{meta.get('elevation_max_m')} m)")
    print(f"cache     {config.cache_dir()}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
