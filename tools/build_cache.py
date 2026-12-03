#!/usr/bin/env python3
"""Build the JPEG tile pyramid used by the Mars map.

The two source files are huge but the work is a single streaming pass.  Build
the default z0-z6 cache with::

    ./.venv/bin/python tools/build_cache.py

A quick low-resolution cache (useful while checking the page) is::

    ./.venv/bin/python tools/build_cache.py --max-zoom 3 --force

The cache is written atomically to ``cache/mars_tiles.sqlite`` and is ignored by
git.  Re-run with ``--force`` after replacing the source mosaic.
"""

from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "src"
if str(SRC) not in sys.path:
    sys.path.insert(0, str(SRC))

from marslib.config import MAX_ZOOM, TILE_SIZE, cache_dir, kernel_dir, tile_db_path  # noqa: E402
from marslib.pyramid import TileStore, build_tiles, source_fingerprint  # noqa: E402
from marslib.raster import TiffRaster, find_sources  # noqa: E402


def human_size(value: int) -> str:
    size = float(value)
    for unit in ("B", "KB", "MB", "GB"):
        if size < 1024 or unit == "GB":
            return f"{size:.1f} {unit}"
        size /= 1024
    return f"{size:.1f} GB"


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Build Mars map tiles")
    parser.add_argument("--kernel-dir", default=None,
                        help="directory holding the GeoTIFFs (default: kernels/)")
    parser.add_argument("--source", default=None,
                        help="explicit RGB GeoTIFF; otherwise discover the mosaic")
    parser.add_argument("--db", default=None, help="output SQLite path")
    parser.add_argument("--max-zoom", type=int, default=MAX_ZOOM,
                        help=f"highest baked zoom, 0..{MAX_ZOOM} (default {MAX_ZOOM})")
    parser.add_argument("--quality", type=int, default=88, help="JPEG quality 40..95")
    parser.add_argument("--force", action="store_true", help="rebuild even if a cache exists")
    args = parser.parse_args(argv)

    kernel = Path(args.kernel_dir) if args.kernel_dir else kernel_dir()
    db_path = Path(args.db) if args.db else tile_db_path()
    if args.source:
        source_path = Path(args.source)
    else:
        _, source_path = find_sources(kernel)
    if not source_path:
        print(f"找不到 RGB 火星底图：{kernel}", file=sys.stderr)
        return 2

    source = TiffRaster(source_path)
    if source.samples < 3:
        print(f"{source.name} 不是 RGB 底图", file=sys.stderr)
        source.close()
        return 2
    if args.max_zoom > MAX_ZOOM:
        print(f"max-zoom 最大为 {MAX_ZOOM}", file=sys.stderr)
        source.close()
        return 2

    if db_path.exists() and not args.force:
        current = TileStore(db_path)
        info = current.info()
        if (info.get("available") and info.get("max_zoom", -1) >= args.max_zoom
                and info.get("source") == source.name
                and info.get("source_mtime_ns") == source.path.stat().st_mtime_ns):
            print(f"已有缓存：{db_path} · z0-z{info['max_zoom']} · "
                  f"{info.get('tile_count', 0)} 块 · {human_size(info.get('size_bytes', 0))}")
            print("需要重建时加 --force")
            source.close()
            return 0
        print(f"现有缓存不匹配（{db_path}），重建", file=sys.stderr)

    print(f"源：{source.name}  {source.width} x {source.height}  "
          f"{source.resolution_m:.1f} m/px  {human_size(source.path.stat().st_size)}")
    print(f"输出：{db_path}  z0-z{args.max_zoom}  瓦片 {TILE_SIZE}px")
    print(f"指纹：{source_fingerprint(source)['mtime_ns']}")

    started = time.time()
    last = [-1.0]

    def progress(fraction: float, message: str) -> None:
        percent = int(fraction * 100)
        # One line per few percent keeps a long build readable without turning
        # a non-interactive terminal into thousands of carriage returns.
        if percent >= last[0] + 2 or fraction >= 1.0:
            last[0] = percent
            print(f"[{percent:3d}%] {message}", flush=True)

    try:
        info = build_tiles(source, db_path, max_zoom=args.max_zoom,
                           quality=args.quality, progress=progress)
    finally:
        source.close()

    print(f"完成：{info['tiles']} 块 · {human_size(info['size_bytes'])} · "
          f"{info['seconds']:.0f}s")
    print(f"缓存：{info['path']}")
    print(f"用时：{time.time() - started:.0f}s")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
