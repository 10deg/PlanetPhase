"""Minimal reader for the global Mars GeoTIFFs.

The supplied products are uncompressed, one scanline per strip, and the Viking
colour mosaic is band-sequential (``PlanarConfiguration = 2``).  Pillow can read
them, but its crop path touches whole scanline sets and is far too slow for a
map server; the map needs a 512 x 512 window from a 12 GB file in milliseconds.
This module reads the strip table once and only reads the scanlines requested
by a caller.

Only what the map uses is supported: unsigned/signed 8/16/32-bit integer and
32/64-bit float samples, chunky or planar, uncompressed.  The two shipped files
are 8-bit RGB and 16-bit signed integer elevation in metres.
"""

from __future__ import annotations

import math
import os
from dataclasses import dataclass
from pathlib import Path
from threading import Lock
from typing import Optional, Tuple

import numpy as np
from PIL import Image

Image.MAX_IMAGE_PIXELS = None

__all__ = [
    "TiffRaster",
    "MarsSources",
    "find_sources",
    "open_source",
    "describe_source",
]

#: Tags we need.  The values are read from Pillow's IFD, but pixel data never is.
_TAG_WIDTH = 256
_TAG_HEIGHT = 257
_TAG_BITS = 258
_TAG_COMPRESSION = 259
_TAG_STRIP_OFFSETS = 273
_TAG_SAMPLES = 277
_TAG_ROWS_PER_STRIP = 278
_TAG_STRIP_BYTES = 279
_TAG_PLANAR = 284
_TAG_PREDICTOR = 317
_TAG_SAMPLE_FORMAT = 339
_TAG_PIXEL_SCALE = 33550
_TAG_TIEPOINT = 33922
_TAG_NODATA = 42113


def _as_tuple(value) -> tuple:
    if value is None:
        return ()
    if isinstance(value, (tuple, list)):
        return tuple(value)
    return (value,)


def _first(value, default=None):
    values = _as_tuple(value)
    return values[0] if values else default


def _sample_format(tags) -> int:
    """TIFF SampleFormat: 1 unsigned, 2 signed, 3 float.  Default is unsigned."""
    values = _as_tuple(tags.get(_TAG_SAMPLE_FORMAT))
    return int(values[0]) if values else 1


def _dtype(bits: int, sample_format: int, byteorder: str) -> np.dtype:
    prefix = "<" if byteorder == "II" else ">"
    if bits == 8:
        return np.dtype("u1")
    if bits == 16:
        return np.dtype(prefix + ("i2" if sample_format == 2 else "u2"))
    if bits == 32:
        if sample_format == 3:
            return np.dtype(prefix + "f4")
        return np.dtype(prefix + ("i4" if sample_format == 2 else "u4"))
    if bits == 64 and sample_format == 3:
        return np.dtype(prefix + "f8")
    raise ValueError(f"unsupported TIFF sample: {bits} bits, format {sample_format}")


@dataclass
class _Geo:
    west: float
    north: float
    scale_x: float
    scale_y: float
    explicit: bool = False

    def pixel_center(self, col: float, row: float) -> Tuple[float, float]:
        return (
            self.west + (col + 0.5) * self.scale_x,
            self.north - (row + 0.5) * self.scale_y,
        )

    def pixel_of(self, lon: float, lat: float) -> Tuple[float, float]:
        return ((lon - self.west) / self.scale_x - 0.5,
                (self.north - lat) / self.scale_y - 0.5)


def _georeference(tags, width, height, radius_m) -> _Geo:
    scale = _as_tuple(tags.get(_TAG_PIXEL_SCALE))
    tie = _as_tuple(tags.get(_TAG_TIEPOINT))
    if len(scale) >= 2 and len(tie) >= 6:
        sx = float(scale[0])
        sy = float(scale[1])
        # Tiepoint is (raster i, raster j, k, map x, map y, map z).  Both
        # products use (0, 0) -> the upper-left corner of a north-up grid.
        west = float(tie[3]) - float(tie[0]) * sx
        north = float(tie[4]) + float(tie[1]) * sy
        if sx > 0 and sy > 0 and math.isfinite(west) and math.isfinite(north):
            keys = _as_tuple(tags.get(34735))
            entries = list(zip(keys[4::4], keys[5::4], keys[6::4], keys[7::4]))
            model = next((value for key, location, count, value in entries
                          if key == 1024 and location == 0 and count == 1), None)
            # The DEM is tagged in degrees; the Viking mosaic is in a
            # SimpleCylindrical CRS whose coordinates are metres on the
            # planetary sphere. Untyped rasters with metre-sized extents have
            # to be converted as well, including legacy exported mosaics.
            if model == 1 or (model != 2 and (sx * width > 720 or abs(west) > 720)):
                doubles = tags.get(34736, ())
                projected = {
                    key: doubles[offset]
                    for key, location, count, offset in entries
                    if location == 34736 and count == 1 and offset < len(doubles)
                }
                radius = projected.get(2057, radius_m)
                west = math.degrees(west / radius) + projected.get(3088, 0.0)
                north = math.degrees(north / radius) + projected.get(3089, 0.0)
                sx = math.degrees(sx / radius)
                sy = math.degrees(sy / radius)
            return _Geo(west=west, north=north, scale_x=sx, scale_y=sy, explicit=True)
    return _Geo(west=-180.0, north=90.0, scale_x=360.0 / width, scale_y=180.0 / height)


class TiffRaster:
    """A windowed reader for one global equirectangular TIFF."""

    def __init__(self, path: Path | str, *, radius_m: float = 3_396_190.0):
        self.radius_m = radius_m
        self.path = Path(path).resolve()
        with open(self.path, "rb") as handle:
            head = handle.read(2)
        self.byteorder = "II" if head == b"II" else "MM" if head == b"MM" else "II"
        image = Image.open(self.path)
        try:
            tags = image.tag_v2
            self.width = int(tags[_TAG_WIDTH])
            self.height = int(tags[_TAG_HEIGHT])
            bits = int(_first(tags.get(_TAG_BITS), 8))
            self.samples = int(_first(tags.get(_TAG_SAMPLES), 1))
            self.planar = int(_first(tags.get(_TAG_PLANAR), 1))
            self.rows_per_strip = int(_first(tags.get(_TAG_ROWS_PER_STRIP), self.height))
            self.offsets = tuple(int(v) for v in _as_tuple(tags.get(_TAG_STRIP_OFFSETS)))
            self.byte_counts = tuple(int(v) for v in _as_tuple(tags.get(_TAG_STRIP_BYTES)))
            compression = int(_first(tags.get(_TAG_COMPRESSION), 1))
            predictor = int(_first(tags.get(_TAG_PREDICTOR), 1))
            self.sample_format = _sample_format(tags)
            self.dtype = _dtype(bits, self.sample_format, self.byteorder)
            self.bits = bits
            self.geo = _georeference(tags, self.width, self.height, self.radius_m)
            nodata = tags.get(_TAG_NODATA)
            self.nodata = None
            if nodata is not None:
                try:
                    self.nodata = float(str(_first(nodata)).strip())
                except (TypeError, ValueError):
                    self.nodata = None
        finally:
            image.close()

        if compression != 1 or predictor != 1:
            raise ValueError(
                f"{self.path.name}: compressed TIFF is not supported by marslib"
            )
        if not self.offsets or not self.byte_counts:
            raise ValueError(f"{self.path.name}: no strip table")
        if len(self.offsets) != len(self.byte_counts):
            raise ValueError(f"{self.path.name}: ragged strip table")
        self.bytes_per_sample = max(1, self.bits // 8)
        self.plane_row_bytes = self.width * self.bytes_per_sample
        self.row_bytes = (
            self.plane_row_bytes * self.samples if self.planar == 1
            else self.plane_row_bytes
        )
        self.strips_per_band = (
            len(self.offsets) // self.samples if self.planar == 2 else len(self.offsets)
        )
        if self.planar == 2 and len(self.offsets) != self.strips_per_band * self.samples:
            raise ValueError(f"{self.path.name}: planar strip table does not divide")
        self.fd = os.open(self.path, os.O_RDONLY | getattr(os, "O_BINARY", 0))
        self._read_lock = None if hasattr(os, "pread") else Lock()
        self._closed = False

    # -- metadata -------------------------------------------------------
    @property
    def name(self) -> str:
        return self.path.name

    @property
    def resolution_m(self) -> float:
        """Ground sample distance at the equator, in metres."""
        return math.radians(self.geo.scale_x) * self.radius_m

    @property
    def is_color(self) -> bool:
        return self.samples >= 3

    def describe(self) -> dict:
        return {
            "name": self.name,
            "path": str(self.path),
            "width": self.width,
            "height": self.height,
            "samples": self.samples,
            "bits": self.bits,
            "planar": "band" if self.planar == 2 else "pixel",
            "resolution_m": round(self.resolution_m, 3),
            "size_bytes": self.path.stat().st_size,
        }

    # -- pixel access ---------------------------------------------------
    def _read_at(self, length: int, offset: int) -> bytes:
        if self._read_lock is None:
            return os.pread(self.fd, length, offset)
        with self._read_lock:
            os.lseek(self.fd, offset, os.SEEK_SET)
            return os.read(self.fd, length)

    def _strip_for(self, band: int, row: int) -> int:
        strip_in_band = row // self.rows_per_strip
        if self.planar == 2:
            return band * self.strips_per_band + strip_in_band
        return strip_in_band

    def _read_row_band(self, row: int, band: int) -> np.ndarray:
        strip = self._strip_for(band, row)
        if strip < 0 or strip >= len(self.offsets):
            raise IndexError(f"row {row} is outside {self.path.name}")
        offset = self.offsets[strip] + (row % self.rows_per_strip) * self.plane_row_bytes
        count = self.byte_counts[strip]
        available = max(
            0,
            min(self.plane_row_bytes,
                count - (row % self.rows_per_strip) * self.plane_row_bytes),
        )
        data = self._read_at(available, offset)
        if available < self.plane_row_bytes:
            data = data + b"\0" * (self.plane_row_bytes - available)
        values = np.frombuffer(data, dtype=self.dtype, count=self.width)
        return values

    def read_row(self, row: int) -> np.ndarray:
        """One raster row, shape ``(width, samples)`` or ``(width,)``."""
        row = int(row)
        if row < 0 or row >= self.height:
            raise IndexError(f"row {row} is outside {self.path.name}")
        if self.samples == 1:
            values = self._read_row_band(row, 0)
            return values.astype(np.float32, copy=False) if self.sample_format == 3 else values
        if self.planar == 1:
            strip = row // self.rows_per_strip
            offset = (self.offsets[strip]
                      + (row % self.rows_per_strip) * self.row_bytes)
            count = self.byte_counts[strip]
            start = (row % self.rows_per_strip) * self.row_bytes
            available = max(0, min(self.row_bytes, count - start))
            data = self._read_at(available, offset)
            if available < self.row_bytes:
                data = data + b"\0" * (self.row_bytes - available)
            values = np.frombuffer(data, dtype=self.dtype,
                                   count=self.width * self.samples)
            return values.reshape(self.width, self.samples)
        bands = [self._read_row_band(row, band) for band in range(self.samples)]
        return np.stack(bands, axis=1)

    def read_rows(self, start: int, stop: int) -> np.ndarray:
        """Rows ``[start, stop)`` as ``(n, width, samples)`` or ``(n, width)``."""
        start = max(0, int(start))
        stop = min(self.height, int(stop))
        if stop <= start:
            shape = (0, self.width, self.samples) if self.samples > 1 else (0, self.width)
            return np.empty(shape, dtype=self.dtype)
        rows = [self.read_row(row) for row in range(start, stop)]
        return np.stack(rows, axis=0)

    def read_window(self, col0: int, row0: int, col1: int, row1: int) -> np.ndarray:
        row0 = max(0, int(row0))
        row1 = min(self.height, int(row1))
        col0 = max(0, int(col0))
        col1 = min(self.width, int(col1))
        block = self.read_rows(row0, row1)
        if self.samples > 1:
            return block[:, col0:col1, :]
        return block[:, col0:col1]

    def point_window(self, lon: float, lat: float, radius: int = 3):
        """A small window around a lon/lat, clipped at the dateline."""
        lon = ((float(lon) + 180.0) % 360.0) - 180.0
        col, row = self.geo.pixel_of(lon, lat)
        col = int(round(col)) % self.width
        row = max(0, min(self.height - 1, int(round(row))))
        radius = max(0, int(radius))
        # The dateline is a real seam for the source raster; read each part and
        # merge horizontally.  Six calls at most, and only for a point query.
        if col - radius < 0:
            left = self.read_window(0, row - radius, col + radius + 1, row + radius + 1)
            right = self.read_window(self.width - (radius - col),
                                     row - radius, self.width, row + radius + 1)
            return np.concatenate([right, left], axis=1)
        if col + radius >= self.width:
            left = self.read_window(col - radius, row - radius, self.width,
                                    row + radius + 1)
            right = self.read_window(0, row - radius,
                                     col + radius + 1 - self.width, row + radius + 1)
            return np.concatenate([left, right], axis=1)
        return self.read_window(col - radius, row - radius,
                                col + radius + 1, row + radius + 1)

    def elevation(self, lon: float, lat: float, radius: int = 2) -> Optional[dict]:
        """Mean elevation in metres around a point, ignoring the nodata sentinel."""
        window = self.point_window(lon, lat, radius=radius)
        values = np.asarray(window, dtype=np.float64)
        if values.size == 0:
            return None
        if self.nodata is not None:
            values = values[values != self.nodata]
        values = values[np.isfinite(values)]
        if values.size == 0:
            return None
        return {
            "elevation_m": round(float(np.mean(values)), 1),
            "minimum_m": round(float(np.min(values)), 1),
            "maximum_m": round(float(np.max(values)), 1),
            "samples": int(values.size),
            "radius_px": int(radius),
            "resolution_m": round(self.resolution_m, 1),
        }

    def close(self) -> None:
        if getattr(self, "_closed", True):
            return
        self._closed = True
        fd, self.fd = self.fd, -1
        try:
            os.close(fd)
        except OSError:
            pass

    def __del__(self):  # pragma: no cover - best effort
        self.close()


def _looks_color(path: Path) -> Optional[bool]:
    try:
        raster = TiffRaster(path)
        try:
            return raster.samples >= 3
        finally:
            raster.close()
    except Exception:
        return None


def find_sources(directory: Path | str) -> Tuple[Optional[Path], Optional[Path]]:
    """Return ``(dem, color)`` from a directory of Mars GeoTIFFs.

    Names are used first (the shipped products say ``ClrMosaic``/``DEM``), and
    the band count is the fallback for renamed copies.  A larger raster wins
    when several are present.
    """
    directory = Path(directory)
    dems = []
    colors = []
    for path in sorted(directory.glob("*.tif*")):
        name = path.name.lower()
        is_color = ("clr" in name or "color" in name or "colour" in name
                    or "mosaic" in name or "mdim" in name or "viking" in name)
        is_dem = ("dem" in name or "mola" in name or "hrsc" in name
                  or "elevation" in name or "topo" in name)
        if not is_color and not is_dem:
            probe = _looks_color(path)
            if probe is None:
                continue
            is_color, is_dem = probe, not probe
        if is_color:
            colors.append(path)
        elif is_dem:
            dems.append(path)

    def largest(paths):
        best = None
        best_width = -1
        for path in paths:
            try:
                with Image.open(path) as image:
                    width = int(image.size[0])
            except Exception:
                continue
            if width > best_width:
                best, best_width = path, width
        return best

    return largest(dems), largest(colors)


def open_source(path: Path | str) -> TiffRaster:
    return TiffRaster(path)


def describe_source(path: Path | str) -> dict:
    raster = TiffRaster(path)
    try:
        return raster.describe()
    finally:
        raster.close()
