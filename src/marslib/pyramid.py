"""Baked JPEG tile pyramid for the Mars colour mosaic.

The source is a 12 GB band-sequential TIFF with one scanline per strip.  A
naive tile server would read ~100 MB of scanlines for one 512 px tile, so the
map ships a single-pass builder: every source row is read once, reduced
horizontally to the zoom-6 grid, then cascaded down through the levels by 2x2
box averaging.  The result is one small SQLite database (MBTiles-shaped, but
with XYZ rows) that the HTTP server reads a tile at a time.

The source is sampled with a box filter aligned to the output grid; at zoom 6
the output is 65536 x 32768, 1.4x coarser than the 232 m mosaic, so the top level
keeps essentially all of the visible detail at a normal screen's scale.
Deeper display zoom is upscaling that level, not a second source read.
"""

from __future__ import annotations

import io
import json
import os
import sqlite3
import time
from contextlib import closing
from functools import lru_cache
from pathlib import Path
from typing import Callable, Optional

import numpy as np
from PIL import Image

from .config import MAX_ZOOM, TILE_SIZE
from .raster import TiffRaster
from .texture import MosaicFill, VERSION as FILL_VERSION

__all__ = [
    "TileStore",
    "build_band_pyramid",
    "build_tiles",
    "tile_counts",
    "source_fingerprint",
    "DB_SCHEMA_VERSION",
]

DB_SCHEMA_VERSION = 1

Progress = Callable[[float, str], None]


def _noop(_fraction: float, _message: str) -> None:
    pass


def tile_counts(zoom: int) -> tuple[int, int]:
    """Columns and rows at a zoom: z=0 is 2 x 1 tiles."""
    zoom = int(zoom)
    if zoom < 0:
        raise ValueError("zoom must be non-negative")
    return 2 ** (zoom + 1), 2 ** zoom


def source_fingerprint(source: TiffRaster) -> dict:
    stat = source.path.stat()
    return {
        "name": source.path.name,
        "path": str(source.path),
        "size": stat.st_size,
        "mtime_ns": stat.st_mtime_ns,
        "width": source.width,
        "height": source.height,
    }


def _connect(path: Path, readonly: bool = False) -> sqlite3.Connection:
    if readonly:
        db = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)
    else:
        db = sqlite3.connect(str(path))
    db.row_factory = sqlite3.Row
    return db


class TileStore:
    """Read-only access to the baked tile database, with a cheap staleness check."""

    def __init__(self, path: Path | str):
        self.path = Path(path)
        self._mtime = None
        self._meta: dict = {}
        self._available = False
        self._max_zoom = -1
        self.refresh()

    def refresh(self) -> None:
        try:
            mtime = self.path.stat().st_mtime_ns
        except OSError:
            self._mtime = None
            self._meta = {}
            self._available = False
            self._max_zoom = -1
            return
        if mtime == self._mtime:
            return
        self._mtime = mtime
        try:
            db = _connect(self.path, readonly=True)
            try:
                rows = db.execute("SELECT key, value FROM metadata").fetchall()
                self._meta = {row["key"]: row["value"] for row in rows}
            finally:
                db.close()
            self._max_zoom = int(self._meta.get("max_zoom", -1))
            self._available = self._max_zoom >= 0
        except (sqlite3.Error, OSError, ValueError):
            self._meta = {}
            self._available = False
            self._max_zoom = -1

    @property
    def available(self) -> bool:
        return self._available

    @property
    def max_zoom(self) -> int:
        return self._max_zoom

    def metadata(self) -> dict:
        self.refresh()
        return dict(self._meta)

    def info(self) -> dict:
        self.refresh()
        if not self._available:
            return {
                "available": False,
                "path": str(self.path),
                "max_zoom": -1,
                "tile_size": TILE_SIZE,
            }
        return {
            "available": True,
            "path": str(self.path),
            "max_zoom": self._max_zoom,
            "tile_size": int(self._meta.get("tile_size", TILE_SIZE)),
            "format": self._meta.get("format", "jpeg"),
            "built_at": self._meta.get("built_at"),
            "source": self._meta.get("source"),
            "source_width": int(self._meta.get("source_width", 0) or 0),
            "source_height": int(self._meta.get("source_height", 0) or 0),
            "source_size": int(self._meta.get("source_size", 0) or 0),
            "source_mtime_ns": int(self._meta.get("source_mtime_ns", 0) or 0),
            "fallback_mtime_ns": int(self._meta.get("fallback_mtime_ns", 0) or 0),
            "reference": self._meta.get("reference") or None,
            "tile_count": int(self._meta.get("tile_count", 0) or 0),
            "size_bytes": self.path.stat().st_size,
        }

    def tile(self, zoom: int, x: int, y: int) -> Optional[bytes]:
        self.refresh()
        if not self._available or zoom < 0 or zoom > self._max_zoom:
            return None
        cols, rows = tile_counts(zoom)
        if x < 0 or x >= cols or y < 0 or y >= rows:
            return None
        try:
            db = _connect(self.path, readonly=True)
            try:
                row = db.execute(
                    "SELECT data FROM tiles WHERE z=? AND x=? AND y=?",
                    (int(zoom), int(x), int(y)),
                ).fetchone()
            finally:
                db.close()
        except sqlite3.Error:
            return None
        return bytes(row["data"]) if row else None


def _horizontal_reduce(block: np.ndarray, target_width: int) -> np.ndarray:
    """Box-filter a (rows, width, samples) block to ``target_width`` columns."""
    rows, width, samples = block.shape
    if target_width == width:
        return block
    if target_width <= width:
        starts = (np.arange(target_width, dtype=np.int64) * width) // target_width
        counts = np.diff(np.r_[starts, width]).astype(np.float32)
        sums = np.add.reduceat(block, starts, axis=1)
        reduced = sums.astype(np.float32) / counts[None, :, None]
        return np.clip(reduced + 0.5, 0, 255).astype(np.uint8)
    image = Image.fromarray(np.ascontiguousarray(block))
    scaled = image.resize((int(target_width), rows), Image.BILINEAR)
    return np.asarray(scaled, dtype=np.uint8)


def _gray_strip(source, rows, y0, width):
    """Interpolate across the longitude seam before averaging a grayscale strip."""
    filled = 0
    if source.nodata is not None:
        missing = rows == source.nodata
        for line in np.flatnonzero(missing.any(axis=1)):
            good = np.flatnonzero(~missing[line])
            if not good.size:
                raise ValueError(f"{source.name}: empty scanline {y0 + line}")
            gaps = np.flatnonzero(missing[line])
            rows[line, gaps] = np.rint(np.interp(gaps, good, rows[line, good], period=source.width))
            filled += gaps.size
    return Image.fromarray(rows).resize((width, 1), Image.BOX), filled


@lru_cache(maxsize=1)
def _gray_fallback(path, mtime_ns, radius_m, width):
    """Share the reduced guide between both colour builds, keyed by source revision."""
    with closing(TiffRaster(path, radius_m=radius_m)) as source:
        geo = source.geo
        if (source.samples != 1 or source.dtype != np.uint8
                or abs(geo.west + 180) > .1 or abs(geo.north - 90) > .1
                or abs(geo.scale_x * source.width - 360) > .1 or abs(geo.scale_y * source.height - 180) > .1):
            raise ValueError(f"{source.name}: expected global grayscale mosaic")
        height = width // 2
        guide = Image.new("L", (width, height))
        for y in range(height):
            start = y * source.height // height
            stop = max(start + 1, (y + 1) * source.height // height)
            strip, _ = _gray_strip(source, source.read_rows(start, stop), start, width)
            guide.paste(strip, (0, y))
        return guide


def _resize_half(block: np.ndarray) -> np.ndarray:
    rows, width, _samples = block.shape
    image = Image.fromarray(np.ascontiguousarray(block))
    scaled = image.resize((max(1, width // 2), max(1, rows // 2)), Image.BOX)
    return np.asarray(scaled, dtype=np.uint8)


def _encode_tile(tile: np.ndarray, quality: int) -> bytes:
    buffer = io.BytesIO()
    Image.fromarray(np.ascontiguousarray(tile)).save(
        buffer, format="JPEG", quality=int(quality), optimize=False, subsampling=1
    )
    return buffer.getvalue()


def _insert_level_band(db: sqlite3.Connection, zoom: int, ty: int,
                       band: np.ndarray, quality: int) -> int:
    cols, rows = tile_counts(zoom)
    if not (0 <= ty < rows) or band.shape[0] != TILE_SIZE:
        raise ValueError(f"bad band for z{zoom} y{ty}: shape {band.shape}")
    if band.shape[1] != cols * TILE_SIZE:
        raise ValueError(f"bad band width for z{zoom}: {band.shape[1]}")
    values = []
    for tx in range(cols):
        tile = band[:, tx * TILE_SIZE:(tx + 1) * TILE_SIZE]
        values.append((zoom, tx, ty, _encode_tile(tile, quality)))
    db.executemany("INSERT OR REPLACE INTO tiles(z,x,y,data) VALUES(?,?,?,?)", values)
    return len(values)


def build_tiles(source: TiffRaster, db_path: Path | str, max_zoom: int = MAX_ZOOM,
                quality: int = 88, progress: Optional[Progress] = None,
                tile_size: int = TILE_SIZE, fallback: Optional[Path] = None,
                reference: Optional[TiffRaster] = None, enhanced: bool = False) -> dict:
    """Prepare any missing samples, then stream the whole pyramid in one pass.

    ``max_zoom`` may be 0..6.  Zoom 6 has 8192 tiles; the lower levels add 2730
    more.  The output is written to ``<db>.tmp`` and renamed only after a
    complete, committed build.
    """
    progress = progress or _noop
    if tile_size != TILE_SIZE:
        raise ValueError(f"tile size is fixed at {TILE_SIZE}")
    max_zoom = int(max_zoom)
    if max_zoom < 0 or max_zoom > MAX_ZOOM:
        raise ValueError(f"max_zoom must be 0..{MAX_ZOOM}")
    quality = max(40, min(95, int(quality)))
    mono = source.samples == 1 and source.dtype == np.uint8
    if source.samples < 3 and not mono:
        raise ValueError("the tile pyramid needs RGB or 8-bit grayscale")
    target_width = TILE_SIZE * 2 ** (max_zoom + 1)
    target_height = TILE_SIZE * 2 ** max_zoom
    fallback_mtime = 0
    fill_map = None
    if reference is not None and fallback is None:
        raise ValueError("a colour reference requires a fallback for shared gaps")
    if fallback is not None:
        if source.samples != 3 or source.dtype != np.uint8 or source.nodata is None:
            raise ValueError("a fallback texture requires an 8-bit RGB source with NoData")
        fallback_mtime = fallback.stat().st_mtime_ns
        guide = fallback
        if fallback.suffix.lower() in (".tif", ".tiff"):
            guide = _gray_fallback(fallback.resolve(), fallback_mtime, source.radius_m, target_width)
        fill_map = MosaicFill(source, reference, guide, enhanced)

    source_info = {
        "source": source.name,
        "source_width": str(source.width),
        "source_height": str(source.height),
        "source_size": str(source.path.stat().st_size),
        "source_mtime_ns": str(source.path.stat().st_mtime_ns),
        "fallback_mtime_ns": str(fallback_mtime),
        "fill_version": str(FILL_VERSION if fallback else 0),
        "reference": reference.name if reference else "",
        "reference_mtime_ns": str(reference.path.stat().st_mtime_ns if reference else 0),
        "source_fingerprint": json.dumps(source_fingerprint(source), ensure_ascii=False),
    }

    def raster_bands():
        filled_pixels = 0
        band = np.empty((TILE_SIZE, target_width, 3), dtype=np.uint8)
        band_row = 0
        for y in range(target_height):
            y0 = (y * source.height) // target_height
            y1 = ((y + 1) * source.height) // target_height
            if y1 <= y0:
                y1 = min(source.height, y0 + 1)
            rows = source.read_rows(y0, y1)
            if mono:
                strip, filled = _gray_strip(source, rows, y0, target_width)
                filled_pixels += filled
                rows = np.asarray(strip)[:, :, None]
            if rows.shape[2] > 3:
                rows = rows[:, :, :3]
            if fill_map is not None:
                filled_pixels += fill_map.apply(rows, y0)
            reduced = _horizontal_reduce(rows, target_width)
            average = reduced.astype(np.float32).mean(axis=0)
            band[band_row] = np.clip(average + 0.5, 0, 255).astype(np.uint8)
            band_row += 1

            if band_row == TILE_SIZE:
                yield band
                band_row = 0
        source_info["filled_pixels"] = str(filled_pixels)

    return build_band_pyramid(db_path, raster_bands(), source_info, max_zoom, quality, progress)


def build_band_pyramid(db_path, bands, source_info, max_zoom, quality=90, progress=_noop):
    """Stream full-width RGB bands into all zoom levels. Publish only a complete pyramid."""
    if not 0 <= max_zoom <= MAX_ZOOM:
        raise ValueError(f"max_zoom must be 0..{MAX_ZOOM}")
    target_width = TILE_SIZE * 2 ** (max_zoom + 1)
    target_height = TILE_SIZE * 2 ** max_zoom
    db_path = Path(db_path)
    db_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = db_path.with_suffix(db_path.suffix + ".tmp")
    for path in (tmp_path, Path(str(tmp_path) + "-journal")):
        try:
            path.unlink()
        except OSError:
            pass

    started = time.time()
    progress(0.0, "准备栅格")
    total_bands = target_height // TILE_SIZE
    accumulator = {}
    fill = {}
    tile_row = {}
    for zoom in range(max_zoom):
        width = TILE_SIZE * 2 ** (zoom + 1)
        accumulator[zoom] = np.empty((TILE_SIZE, width, 3), dtype=np.uint8)
        fill[zoom] = 0
        tile_row[zoom] = 0

    db = sqlite3.connect(str(tmp_path))
    try:
        db.execute("PRAGMA journal_mode=OFF")
        db.execute("PRAGMA synchronous=OFF")
        db.execute("PRAGMA temp_store=MEMORY")
        db.execute("PRAGMA cache_size=-131072")
        db.execute(
            "CREATE TABLE tiles (z INTEGER NOT NULL, x INTEGER NOT NULL, "
            "y INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY(z,x,y)) WITHOUT ROWID"
        )
        db.execute("CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        band_index = 0
        tile_count = 0
        for band in bands:
            if band.shape != (TILE_SIZE, target_width, 3) or band.dtype != np.uint8:
                raise ValueError(f"bad RGB band {band_index}: {band.shape}, {band.dtype}")
            tile_count += _insert_level_band(
                db, max_zoom, band_index, band, quality
            )
            db.commit()
            current = band
            for zoom in range(max_zoom - 1, -1, -1):
                current = _resize_half(current)
                rows_here = current.shape[0]
                offset = fill[zoom]
                target = accumulator[zoom]
                target[offset:offset + rows_here] = current
                fill[zoom] = offset + rows_here
                if fill[zoom] == TILE_SIZE:
                    tile_count += _insert_level_band(
                        db, zoom, tile_row[zoom], target, quality
                    )
                    tile_row[zoom] += 1
                    fill[zoom] = 0
            band_index += 1
            elapsed = time.time() - started
            progress(
                band_index / total_bands,
                f"z{max_zoom} {band_index}/{total_bands} 行带 · {tile_count} 块 · {elapsed:.0f}s",
            )

        if band_index != total_bands:
            raise RuntimeError(f"received {band_index} of {total_bands} bands")
        for zoom, count in tile_row.items():
            expected_rows = 2 ** zoom
            if count != expected_rows:
                raise RuntimeError(
                    f"z{zoom} produced {count} tile rows, expected {expected_rows}"
                )
        metadata = {
            "schema_version": str(DB_SCHEMA_VERSION),
            "format": "jpeg",
            "tile_size": str(TILE_SIZE),
            "max_zoom": str(max_zoom),
            "quality": str(quality),
            "built_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "builder": "marslib.pyramid",
            **source_info,
            "tile_count": str(tile_count),
        }
        db.executemany(
            "INSERT OR REPLACE INTO metadata(key,value) VALUES(?,?)",
            list(metadata.items()),
        )
        db.commit()
    except Exception:
        db.close()
        for path in (tmp_path, Path(str(tmp_path) + "-journal")):
            try:
                path.unlink()
            except OSError:
                pass
        raise
    else:
        db.close()
        os.replace(tmp_path, db_path)

    elapsed = time.time() - started
    info = {
        "path": str(db_path),
        "tiles": tile_count,
        "max_zoom": max_zoom,
        "seconds": round(elapsed, 1),
        "size_bytes": db_path.stat().st_size,
    }
    progress(1.0, f"完成 · {tile_count} 块 · {elapsed:.0f}s")
    return info
