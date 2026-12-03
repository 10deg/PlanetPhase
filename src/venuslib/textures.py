"""Texture preparation for the Venus phase disk.

The two source products are 8192 x 4096, 4.6 km/px GeoTIFFs.  The page renders
a disk at roughly 1000 px, so it keeps a 4096 x 2048 colour texture and a
matching elevation tint; the full-resolution int16 elevation grid is kept for
point queries only.  Building the cache reads each source once, then every
server start loads small JPEGs.

No relief shading is applied: the page simulates phase, not terrain lighting.
The elevation texture is a hypsometric tint (colour by height), not a shaded
relief.
"""

from __future__ import annotations

import json
import math
import os
import threading
import time
import warnings
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

import numpy as np
from PIL import Image

from . import config

Image.MAX_IMAGE_PIXELS = None

__all__ = [
    "TextureStore", "build_textures", "texture_ready", "elevation_tint",
]

_lock = threading.RLock()

#: Hypsometric stops, metres -> RGB.  Deliberately a tint, not a hillshade.
_TINT_STOPS = [
    (-3200.0, (37, 47, 82)),
    (-1500.0, (47, 74, 115)),
    (0.0, (64, 110, 145)),
    (1500.0, (101, 145, 139)),
    (3000.0, (151, 166, 122)),
    (4500.0, (195, 169, 105)),
    (6000.0, (205, 132, 82)),
    (8000.0, (225, 194, 158)),
    (10000.0, (242, 232, 218)),
    (11500.0, (252, 250, 246)),
]


def _open_rgb(path: Path, size: Tuple[int, int]) -> Image.Image:
    with Image.open(path) as image:
        image = image.convert("RGB")
        return image.resize(size, Image.Resampling.LANCZOS)


def _elevation_array(path: Path) -> np.ndarray:
    """Read the uncompressed signed 16-bit topography GeoTIFF.

    Pillow misreads this product's one-row strips as 32-bit samples (it also
    reports a truncation the strip table does not have), so the strip table is
    read directly.  The file is little-endian, uncompressed and one band.
    """
    with Image.open(path) as image:
        tags = image.tag_v2
        width = int(tags.get(256))
        height = int(tags.get(257))
        bits = int(tags.get(258)[0] if isinstance(tags.get(258), tuple) else tags.get(258))
        sample_format = int(tags.get(339)[0] if isinstance(tags.get(339), tuple) else 1)
        samples = int(tags.get(277) or 1)
        planar = int(tags.get(284) or 1)
        rows_per_strip = int(tags.get(278) or height)
        offsets = tags.get(273)
        counts = tags.get(279)
    if bits != 16 or sample_format != 2 or samples != 1:
        with Image.open(path) as image:
            array = np.asarray(image)
        if array.size and (array.max() > 32767 or array.min() < -32768):
            raise ValueError(f"{path.name}: elevation does not fit int16")
        return array.astype(np.int16)
    if not offsets or not counts:
        raise ValueError(f"{path.name}: no strip table")
    offsets = tuple(int(value) for value in offsets)
    counts = tuple(int(value) for value in counts)
    if len(offsets) != len(counts) or len(offsets) * rows_per_strip < height:
        raise ValueError(f"{path.name}: unsupported strip table")
    with open(path, "rb") as handle:
        byteorder = "<" if handle.read(2) == b"II" else ">"
    dtype = np.dtype(byteorder + "i2")
    array = np.empty((height, width), dtype=np.int16)
    descriptor = os.open(path, os.O_RDONLY)
    try:
        row = 0
        for offset, count in zip(offsets, counts):
            if row >= height:
                break
            rows = min(rows_per_strip, height - row)
            raw = os.pread(descriptor, count, offset)
            expected = rows * width * 2
            if len(raw) < expected:
                raise ValueError(f"{path.name}: short strip at row {row}")
            block = np.frombuffer(raw[:expected], dtype=dtype).reshape(rows, width)
            array[row:row + rows] = block
            row += rows
    finally:
        os.close(descriptor)
    return array


def _downsample(array: np.ndarray, width: int, height: int) -> np.ndarray:
    """Area-average to the texture size, ignoring the nodata sentinel."""
    source_h, source_w = array.shape
    if (source_w, source_h) == (width, height):
        return array.astype(np.float32)
    data = array.astype(np.float32)
    data[array <= -32000] = np.nan
    if source_w % width == 0 and source_h % height == 0:
        fy, fx = source_h // height, source_w // width
        data = data.reshape(height, fy, width, fx)
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", category=RuntimeWarning)
            return np.nanmean(data, axis=(1, 3))
    image = Image.fromarray(data)
    image = image.resize((width, height), Image.Resampling.BILINEAR)
    return np.asarray(image, dtype=np.float32)


def elevation_tint(elevation: np.ndarray) -> np.ndarray:
    """Map metres to the page's hypsometric RGB texture."""
    values = np.asarray(elevation, dtype=np.float32)
    finite = np.isfinite(values) & (values > -32000.0)
    if not finite.any():
        return np.zeros(values.shape + (3,), dtype=np.uint8)
    positions = [point[0] for point in _TINT_STOPS]
    safe = np.where(finite, values, 0.0)
    output = np.empty(values.shape + (3,), dtype=np.uint8)
    for channel in range(3):
        colours = [point[1][channel] for point in _TINT_STOPS]
        mapped = np.interp(safe, positions, colours, left=colours[0], right=colours[-1])
        output[..., channel] = np.clip(mapped, 0, 255).astype(np.uint8)
    # The source has narrow no-data seams and polar caps.  A filled 0 m blue
    # reads as terrain instead of a black scratch across the disk.
    output[~finite] = (64, 110, 145)
    return output


def _save_jpeg(array: np.ndarray, path: Path, quality: int = 91) -> None:
    temporary = path.with_suffix(path.suffix + ".part")
    Image.fromarray(array).save(
        temporary, format="JPEG", quality=quality, optimize=True)
    temporary.replace(path)


def build_textures(color_path: Path, topo_path: Path, *, force: bool = False) -> Dict[str, Any]:
    """Read both GeoTIFFs and write the cached textures atomically."""
    with _lock:
        paths = config.texture_paths()
        meta_path = paths["meta"]
        source_mtimes = {
            "color": color_path.stat().st_mtime,
            "topography": topo_path.stat().st_mtime,
        }
        if not force and meta_path.is_file():
            try:
                old = json.loads(meta_path.read_text(encoding="utf-8"))
            except ValueError:
                old = {}
            same = (
                old.get("source_mtimes") == source_mtimes
                and paths["color"].is_file()
                and paths["tint"].is_file()
                and paths["elevation"].is_file()
            )
            if same:
                return old

        started = time.monotonic()
        config.cache_dir()
        print(f"building Venus textures from {color_path.name} and {topo_path.name}")
        color = _open_rgb(color_path, (config.TEXTURE_WIDTH, config.TEXTURE_HEIGHT))
        color_array = np.asarray(color, dtype=np.uint8)
        _save_jpeg(color_array, paths["color"], quality=91)
        del color, color_array
        print(f"  colour texture {config.TEXTURE_WIDTH}x{config.TEXTURE_HEIGHT}")

        topo = _elevation_array(topo_path)
        np.save(paths["elevation"], topo)
        reduced = _downsample(topo, config.TEXTURE_WIDTH, config.TEXTURE_HEIGHT)
        tint = elevation_tint(reduced)
        _save_jpeg(tint, paths["tint"], quality=91)
        valid = reduced[np.isfinite(reduced)]
        meta = {
            "built_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "elapsed_s": round(time.monotonic() - started, 2),
            "texture_width": config.TEXTURE_WIDTH,
            "texture_height": config.TEXTURE_HEIGHT,
            "elevation_width": int(topo.shape[1]),
            "elevation_height": int(topo.shape[0]),
            "elevation_min_m": round(float(valid.min()), 1) if valid.size else None,
            "elevation_max_m": round(float(valid.max()), 1) if valid.size else None,
            "elevation_nodata": -32768,
            "source_mtimes": source_mtimes,
            "sources": {"colour": str(color_path), "topography": str(topo_path)},
            "colour_bytes": paths["color"].stat().st_size,
            "tint_bytes": paths["tint"].stat().st_size,
            "elevation_bytes": paths["elevation"].stat().st_size,
        }
        meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n",
                             encoding="utf-8")
        print(f"  textures cached in {config.cache_dir()} ({meta['elapsed_s']}s)")
        return meta


def texture_ready() -> bool:
    paths = config.texture_paths()
    return paths["color"].is_file() and paths["tint"].is_file() and paths["elevation"].is_file()


class TextureStore:
    """Lazily loaded textures and point elevation for one server process."""

    def __init__(self, color: Optional[Path | str] = None,
                 topography: Optional[Path | str] = None,
                 *, auto_build: bool = True):
        self.color_path = Path(color) if color else None
        self.topo_path = Path(topography) if topography else None
        self.auto_build = auto_build
        self._color: Optional[np.ndarray] = None
        self._tint: Optional[np.ndarray] = None
        self._elevation: Optional[np.ndarray] = None
        self._meta: Optional[Dict[str, Any]] = None
        self._lock = threading.RLock()

    def _sources(self) -> Tuple[Path, Path]:
        if self.color_path is None or self.topo_path is None:
            colour, topo = config.find_sources()
            self.color_path = self.color_path or colour
            self.topo_path = self.topo_path or topo
        if self.color_path is None or self.topo_path is None:
            raise FileNotFoundError(
                "kernels/ 下需要一幅 Venus 彩色镶嵌图和一幅 Venus 地形 GeoTIFF")
        return self.color_path, self.topo_path

    def ensure(self) -> None:
        with self._lock:
            paths = config.texture_paths()
            if texture_ready() and self._meta is None:
                try:
                    self._meta = json.loads(paths["meta"].read_text(encoding="utf-8"))
                except ValueError:
                    self._meta = {}
            if texture_ready() and self._meta:
                color, topo = self._sources()
                mtimes = {"color": color.stat().st_mtime,
                          "topography": topo.stat().st_mtime}
                if self._meta.get("source_mtimes") == mtimes:
                    return
            if not texture_ready() and not self.auto_build:
                raise FileNotFoundError("Venus texture cache is not built")
            color, topo = self._sources()
            self._meta = build_textures(color, topo, force=True)

    @property
    def meta(self) -> Dict[str, Any]:
        self.ensure()
        return dict(self._meta or {})

    def _load(self) -> Tuple[np.ndarray, np.ndarray]:
        self.ensure()
        with self._lock:
            if self._color is None:
                paths = config.texture_paths()
                with Image.open(paths["color"]) as image:
                    self._color = np.asarray(image.convert("RGB"), dtype=np.uint8)
                with Image.open(paths["tint"]) as image:
                    self._tint = np.asarray(image.convert("RGB"), dtype=np.uint8)
            return self._color, self._tint

    def texture(self, kind: str = "color") -> np.ndarray:
        color, tint = self._load()
        return tint if kind == "elevation" else color

    def elevation(self, lon: float, lat: float) -> Optional[Dict[str, Any]]:
        """Bilinear elevation at a planetocentric lon/lat, from the source grid."""
        with self._lock:
            if self._elevation is None:
                self.ensure()
                paths = config.texture_paths()
                self._elevation = np.load(paths["elevation"], mmap_mode="r")
            grid = self._elevation
        height, width = grid.shape
        lon = ((float(lon) + 180.0) % 360.0) - 180.0
        x = (lon + 180.0) / 360.0 * width - 0.5
        y = (90.0 - float(lat)) / 180.0 * height - 0.5
        if not (0.0 <= x < width and 0.0 <= y < height):
            return None
        x0 = int(math.floor(x))
        y0 = int(math.floor(y))
        fx = x - x0
        fy = y - y0
        samples = []
        for dy, wy in ((0, 1.0 - fy), (1, fy)):
            for dx, wx in ((0, 1.0 - fx), (1, fx)):
                yy = min(height - 1, max(0, y0 + dy))
                xx = (x0 + dx) % width
                value = int(grid[yy, xx])
                if value <= -32000:
                    continue
                samples.append((value, wx * wy))
        if not samples:
            return None
        total = sum(weight for _, weight in samples)
        value = sum(sample * weight for sample, weight in samples) / total
        resolution_km = 2.0 * math.pi * 6051.8 / 360.0 * (360.0 / width)
        return {
            "elevation_m": round(value, 1),
            "resolution_km": round(resolution_km, 2),
            "width": width,
            "height": height,
        }

    def describe(self) -> Dict[str, Any]:
        meta = self.meta
        return {
            "ready": texture_ready(),
            "texture_width": meta.get("texture_width"),
            "texture_height": meta.get("texture_height"),
            "elevation_width": meta.get("elevation_width"),
            "elevation_height": meta.get("elevation_height"),
            "elevation_min_m": meta.get("elevation_min_m"),
            "elevation_max_m": meta.get("elevation_max_m"),
            "sources": meta.get("sources"),
            "built_utc": meta.get("built_utc"),
        }
