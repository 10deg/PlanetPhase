"""Paths and constants for the Venus phase page."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Optional, Tuple

__all__ = [
    "ROOT", "KERNEL_DIR", "CACHE_DIR", "DATA_DIR", "WEB_DIR", "VERSION",
    "TEXTURE_WIDTH", "TEXTURE_HEIGHT", "MAX_RENDER_WIDTH",
    "kernel_dir", "cache_dir", "data_dir", "web_dir", "features_path",
    "find_sources", "texture_paths",
]

ROOT = Path(__file__).resolve().parents[2]
KERNEL_DIR = Path(os.environ.get("VENUSLIB_KERNEL_DIR", ROOT / "kernels")).expanduser()
CACHE_DIR = Path(os.environ.get("VENUSLIB_CACHE_DIR", ROOT / "cache" / "venus")).expanduser()
DATA_DIR = Path(os.environ.get("VENUSLIB_DATA_DIR", ROOT / "data")).expanduser()
WEB_DIR = Path(os.environ.get("VENUSLIB_WEB_DIR", ROOT / "web" / "venus")).expanduser()

VERSION = "0.1.0"
TEXTURE_WIDTH = 4096
TEXTURE_HEIGHT = 2048
MAX_RENDER_WIDTH = 1400


def kernel_dir() -> Path:
    return KERNEL_DIR


def cache_dir() -> Path:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    return CACHE_DIR


def data_dir() -> Path:
    return DATA_DIR


def web_dir() -> Path:
    return WEB_DIR


def features_path() -> Path:
    return DATA_DIR / "venus_features.json"


def find_sources(directory: Optional[Path | str] = None) -> Tuple[Optional[Path], Optional[Path]]:
    """Return ``(colour, topography)`` Venus GeoTIFFs in a directory.

    The two shipped products are the Magellan colourised mosaic and the
    Magellan topography grid.  Names are matched loosely so a re-download with a
    version suffix still works, but a non-Venus file is never picked up.
    """
    folder = Path(directory) if directory else kernel_dir()
    if not folder.is_dir():
        return None, None
    files = sorted(
        path for path in folder.iterdir()
        if path.is_file() and path.suffix.lower() in (".tif", ".tiff")
        and "venus" in path.name.lower()
    )
    colour = None
    topography = None
    for path in files:
        name = path.name.lower()
        if colour is None and ("color" in name or "colour" in name or "mosaic" in name):
            colour = path
        if topography is None and ("topo" in name or "dem" in name or "elev" in name):
            topography = path
    if colour is None and files:
        colour = files[0]
    if topography is None:
        topography = next((path for path in files if path != colour), None)
    return colour, topography


def texture_paths() -> dict:
    base = cache_dir()
    return {
        "color": base / "color.jpg",
        "tint": base / "elevation_tint.jpg",
        "elevation": base / "elevation.npy",
        "meta": base / "textures.json",
    }
