"""Configuration and source discovery for the Mars map."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

from planetlib import __version__ as VERSION

__all__ = [
    "ROOT",
    "KERNEL_DIR",
    "CACHE_DIR",
    "DATA_DIR",
    "WEB_DIR",
    "TILE_SIZE",
    "MAX_ZOOM",
    "MARS_RADIUS_M",
    "VERSION",
    "MarsSources",
    "kernel_dir",
    "cache_dir",
    "data_dir",
    "web_dir",
    "tile_db_path",
    "features_path",
]


def _env_path(name: str, default: Path) -> Path:
    value = os.environ.get(name)
    return Path(value).expanduser() if value else default


#: The Planets checkout.  ``src/marslib/config.py`` -> ``src`` -> root.
ROOT = Path(__file__).resolve().parents[2]

KERNEL_DIR = _env_path("MARSLIB_KERNEL_DIR", ROOT / "kernels")
CACHE_DIR = _env_path("MARSLIB_CACHE_DIR", ROOT / "cache")
DATA_DIR = _env_path("MARSLIB_DATA_DIR", ROOT / "data")
WEB_DIR = _env_path("MARSLIB_WEB_DIR", ROOT / "web")

#: Web tiles are 512 px square.  With 2x1 tiles at zoom 0 the whole planet is
#: 1024 x 512, and zoom 6 is 65536 x 32768 -- 1.4x coarser than the 232 m
#: Viking mosaic, which is where the baked pyramid stops.
TILE_SIZE = 512
MAX_ZOOM = 6

#: Mars reference sphere used by both source products (IAU 2000 sphere).
MARS_RADIUS_M = 3_396_190.0


def kernel_dir() -> Path:
    return KERNEL_DIR


def cache_dir() -> Path:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    return CACHE_DIR


def data_dir() -> Path:
    return DATA_DIR


def web_dir() -> Path:
    return WEB_DIR


def tile_db_path() -> Path:
    return cache_dir() / "mars_tiles.sqlite"


def features_path() -> Path:
    return DATA_DIR / "mars_features.json"


@dataclass(frozen=True)
class MarsSources:
    """The two global rasters backing the map."""

    dem: Optional[Path]
    color: Optional[Path]

    def as_dict(self) -> dict:
        return {
            "dem": str(self.dem) if self.dem else None,
            "color": str(self.color) if self.color else None,
        }
