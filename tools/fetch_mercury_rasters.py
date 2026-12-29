#!/usr/bin/env python3
"""Download the public USGS MESSENGER GeoTIFFs with resumable byte ranges."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import shutil
import sys
import time
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
from planetlib.catalog import MERCURY_PRODUCTS, PLANETS

MIRROR = "https://asc-pds-services.s3.us-west-2.amazonaws.com/mosaic/"
FILES = {"dem": PLANETS["mercury"].dem, "color": PLANETS["mercury"].color,
         **{key: name for key, (name, _) in MERCURY_PRODUCTS.items()}}
CHUNK = 16 * 1024 * 1024


def download_part(url, folder, start, end, size):
    path = folder / f"{start:012d}.bin"
    count = end - start + 1
    if path.is_file() and path.stat().st_size == count:
        return path
    temporary = path.with_suffix(".part")
    expected = f"bytes {start}-{end}/{size}"
    for attempt in range(3):
        try:
            request = Request(url, headers={"Range": f"bytes={start}-{end}"})
            with urlopen(request, timeout=60) as response:
                if response.headers.get("Content-Range") != expected:
                    raise OSError(f"Unexpected Content-Range for {expected}")
                with temporary.open("wb") as output:
                    shutil.copyfileobj(response, output)
            if temporary.stat().st_size != count:
                raise OSError(f"Incomplete download for {expected}")
            temporary.replace(path)
            return path
        except OSError:
            if attempt == 2:
                raise
            time.sleep(2 ** attempt)


def download(name, output_dir, threads):
    url = MIRROR + name
    output_dir.mkdir(parents=True, exist_ok=True)
    output = output_dir / name
    with urlopen(Request(url, method="HEAD"), timeout=60) as response:
        size = int(response.headers["Content-Length"])
    if output.is_file() and output.stat().st_size == size:
        print(f"已存在 {name}", flush=True)
        return
    folder = output_dir / (name + ".parts")
    folder.mkdir(exist_ok=True)
    print(f"下载 {name} ({size / 1024**2:.0f} MiB)", flush=True)
    with ThreadPoolExecutor(max_workers=threads) as pool:
        tasks = [pool.submit(download_part, url, folder, start, min(size, start + CHUNK) - 1, size)
                 for start in range(0, size, CHUNK)]
        temporary = folder / "complete.tif"
        with temporary.open("wb") as merged:
            for task in tasks:
                with task.result().open("rb") as part:
                    shutil.copyfileobj(part, merged)
        os.replace(temporary, output)
    shutil.rmtree(folder)
    print(f"已保存 {name}", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--kernel-dir", type=Path, default=ROOT / "kernels")
    parser.add_argument("--connections", type=int, choices=range(1, 9), default=6)
    parser.add_argument("--products", nargs="+", choices=FILES, default=["dem", "color"])
    args = parser.parse_args()
    for key in args.products:
        download(FILES[key], args.kernel_dir, args.connections)


if __name__ == "__main__":
    main()
