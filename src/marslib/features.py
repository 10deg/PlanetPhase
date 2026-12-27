"""Planetary surface-feature catalogues stored as plain or XZ-compressed JSON.

The loader is forgiving about key spelling (a future catalogue may come from a
Gazetteer export) and strict about coordinates: a feature without a finite
lon/lat is skipped and reported, rather than silently pinned to (0, 0).
"""

from __future__ import annotations

import json
import lzma
import math
import re
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional

__all__ = [
    "Feature",
    "FeatureClass",
    "FeatureCatalogue",
    "CLASS_PALETTE",
    "normalise_lon",
]

CLASS_PALETTE: Tuple[str, ...] = (
    "#e07a4f",
    "#e6b566",
    "#86c5a6",
    "#7fb2ff",
    "#c39bea",
    "#ef8fa8",
    "#9fc4d8",
    "#c7d18a",
    "#d89a6a",
    "#8f9bb3",
    "#b8a1ff",
    "#f0c674",
)

_SLUG = re.compile(r"[^0-9A-Za-z_\-\u4e00-\u9fff]+")


def normalise_lon(value: Any) -> float:
    lon = float(value)
    if not math.isfinite(lon):
        raise ValueError("longitude is not finite")
    return ((lon + 180.0) % 360.0) - 180.0


def _number(value: Any, default: Optional[float] = None) -> Optional[float]:
    if value is None or value == "":
        return default
    try:
        number = float(value)
    except (TypeError, ValueError):
        return default
    return number if math.isfinite(number) else default


def _text(value: Any) -> str:
    return "" if value is None else str(value).strip()


def _slug(value: str, fallback: str) -> str:
    value = _SLUG.sub("-", _text(value)).strip("-")
    return value or fallback


@dataclass
class FeatureClass:
    id: str
    label: str
    label_en: str
    colour: str
    default: bool = True
    count: int = 0
    description: str = ""

    def as_dict(self) -> dict:
        return {
            "id": self.id,
            "label": self.label,
            "label_en": self.label_en,
            "colour": self.colour,
            "default": self.default,
            "count": self.count,
            "description": self.description,
        }


@dataclass
class Feature:
    id: str
    name_zh: str
    name_en: str
    lon: float
    lat: float
    kind: str
    cls: str
    diameter_km: float = 0.0
    note: str = ""
    aliases: List[str] = field(default_factory=list)
    elevation_m: Optional[float] = None
    outline: Any = None
    outline_source: str = ""
    label_center: Optional[dict] = None
    origin: str = ""

    @property
    def name(self) -> str:
        return self.name_zh or self.name_en

    def as_dict(self) -> dict:
        return {
            "id": self.id,
            "name": self.name,
            "name_zh": self.name_zh,
            "name_en": self.name_en,
            "lon": round(float(self.lon), 6),
            "lat": round(float(self.lat), 6),
            "kind": self.kind,
            "class": self.cls,
            "layer": self.cls,
            "diameter_km": round(max(0.0, float(self.diameter_km)), 3),
            "note": self.note,
            "aliases": list(self.aliases),
            "elevation_m": self.elevation_m,
            "outline": self.outline,
            "outline_source": self.outline_source,
            **({"label_center": self.label_center} if self.label_center else {}),
            **({"origin": self.origin} if self.origin else {}),
        }


def _class_from_dict(raw: dict, index: int, declared: bool) -> FeatureClass:
    ident = _text(raw.get("id") or raw.get("name") or raw.get("key"))
    if not ident:
        ident = f"class-{index + 1}"
    label = _text(raw.get("name_zh") or raw.get("label") or raw.get("name") or ident)
    label_en = _text(raw.get("name_en") or raw.get("label_en") or ident)
    colour = _text(raw.get("colour") or raw.get("color"))
    if not re.fullmatch(r"#[0-9a-fA-F]{3,8}", colour):
        colour = CLASS_PALETTE[index % len(CLASS_PALETTE)]
    default = raw.get("default", True)
    return FeatureClass(
        id=ident,
        label=label,
        label_en=label_en,
        colour=colour,
        default=bool(default) if declared else True,
        description=_text(raw.get("description") or raw.get("note")),
    )


def catalogue_path(path):
    path = Path(path)
    packed = path.with_suffix(path.suffix + ".xz")
    return packed if not path.is_file() and packed.is_file() else path


def read_catalogue(path):
    opener = lzma.open if path.suffix == ".xz" else open
    with opener(path, "rt", encoding="utf-8") as handle:
        return json.load(handle)


class FeatureCatalogue:
    """A reloadable catalogue backed by one JSON file."""

    def __init__(self, path: Path | str, *, lazy=False):
        self.path = catalogue_path(path)
        self._lock = threading.RLock()
        self._mtime = -1  # None specifically represents a missing file.
        self._features: List[Feature] = []
        self._classes: List[FeatureClass] = []
        self._errors: List[str] = []
        self._body = "Mars"
        self._crs = {}
        self._format = "mars-features"
        self._version = 1
        if not lazy:
            self.reload(force=True)

    # -- loading --------------------------------------------------------
    def _read(self) -> Tuple[dict, List[Feature]]:
        try:
            stat = self.path.stat()
        except OSError:
            return {}, []
        try:
            raw = read_catalogue(self.path)
        except Exception as error:
            raise ValueError(f"{self.path.name}: {error}") from error
        self._mtime = stat.st_mtime_ns
        if isinstance(raw, list):
            return {"features": raw}, []
        if not isinstance(raw, dict):
            raise ValueError(f"{self.path.name}: root must be an object or a list")
        features = raw.get("features")
        if features is None:
            features = raw.get("items") or []
        if not isinstance(features, list):
            raise ValueError(f"{self.path.name}: features must be a list")
        classes = raw.get("classes") or raw.get("feature_classes") or []
        return raw, classes if isinstance(classes, list) else []

    def reload(self, force: bool = False) -> None:
        with self._lock:
            try:
                stat = self.path.stat()
                mtime = stat.st_mtime_ns
            except OSError:
                mtime = None
            if not force and mtime == self._mtime:
                return
            self._mtime = mtime
            self._features = []
            self._classes = []
            self._errors = []
            if mtime is None:
                self._errors.append(f"缺少标注文件：{self.path.name}")
                return
            try:
                root, raw_classes = self._read()
            except Exception as error:
                self._errors.append(str(error))
                return

            self._format = _text(root.get("format")) or "mars-features"
            self._version = int(_number(root.get("version"), 1) or 1)
            self._body = _text(root.get("body")) or "Mars"
            crs = root.get("coordinate_system") or root.get("crs") or {}
            self._crs = crs if isinstance(crs, dict) else {}

            declared = {}
            for index, item in enumerate(raw_classes):
                if isinstance(item, str):
                    item = {"id": item}
                if not isinstance(item, dict):
                    continue
                cls = _class_from_dict(item, index, declared=True)
                if cls.id in declared:
                    continue
                declared[cls.id] = cls
                self._classes.append(cls)

            seen_ids = set()
            extra_classes: Dict[str, FeatureClass] = {}
            for index, item in enumerate(root.get("features") or []):
                if not isinstance(item, dict):
                    self._errors.append(f"第 {index + 1} 条不是对象")
                    continue
                lon = _number(item.get("lon", item.get("longitude", item.get("center_lon", item.get("lon_deg")))))
                lat = _number(item.get("lat", item.get("latitude", item.get("center_lat", item.get("lat_deg")))))
                if lon is None or lat is None:
                    self._errors.append(f"第 {index + 1} 条缺少经纬度")
                    continue
                try:
                    lon = normalise_lon(lon)
                except ValueError:
                    self._errors.append(f"第 {index + 1} 条经度无效")
                    continue
                if not -90.0 <= lat <= 90.0:
                    self._errors.append(f"第 {index + 1} 条纬度越界")
                    continue

                name_zh = _text(item.get("name_zh"))
                name_en = _text(item.get("name_en") or item.get("english"))
                if not name_zh and not name_en:
                    name_zh = _text(item.get("name"))
                if not name_zh and not name_en:
                    self._errors.append(f"第 {index + 1} 条缺少名称")
                    continue

                cls_id = _text(item.get("class") or item.get("layer") or "other")
                if cls_id not in declared and cls_id not in extra_classes:
                    auto = FeatureClass(
                        id=cls_id,
                        label='其他' if cls_id == 'other' else cls_id,
                        label_en='Other' if cls_id == 'other' else cls_id,
                        colour=CLASS_PALETTE[(len(self._classes) + len(extra_classes))
                                             % len(CLASS_PALETTE)],
                    )
                    extra_classes[cls_id] = auto
                    self._classes.append(auto)

                base = name_en or name_zh or f"feature-{index + 1}"
                ident = _text(item.get("id")) or _slug(base, f"f{index + 1}")
                if ident in seen_ids:
                    ident = f"{ident}-{index + 1}"
                seen_ids.add(ident)
                diameter = _number(
                    item.get("diameter_km", item.get("diameter", item.get("size_km"))),
                    0.0,
                ) or 0.0
                aliases = item.get("aliases") or []
                if isinstance(aliases, str):
                    aliases = [aliases]
                aliases = [_text(alias) for alias in aliases if _text(alias)]
                center = item.get("label_center")
                display = None
                if isinstance(center, dict):
                    x, y = _number(center.get("lon")), _number(center.get("lat"))
                    if x is not None and y is not None and -90 <= y <= 90:
                        display = {"lon": normalise_lon(x), "lat": y}
                self._features.append(Feature(
                    id=ident,
                    name_zh=name_zh,
                    name_en=name_en or name_zh,
                    lon=lon,
                    lat=float(lat),
                    kind=_text(item.get("kind") or item.get("type") or cls_id),
                    cls=cls_id,
                    diameter_km=max(0.0, float(diameter)),
                    note=_text(item.get("note") or item.get("description")),
                    aliases=aliases,
                    elevation_m=_number(item.get("elevation_m")),
                    outline=item.get("outline"),
                    outline_source=_text(item.get("outline_source")),
                    label_center=display,
                    origin=_text(item.get("origin")),
                ))

            counts = {}
            for feature in self._features:
                counts[feature.cls] = counts.get(feature.cls, 0) + 1
            for cls in self._classes:
                cls.count = counts.get(cls.id, 0)

            self._features.sort(key=lambda row: row.diameter_km, reverse=True)

    def list_if_changed(self) -> None:
        self.reload(force=False)

    # -- access ---------------------------------------------------------
    def features(self) -> List[Feature]:
        with self._lock:
            return list(self._features)

    def classes(self) -> List[FeatureClass]:
        with self._lock:
            return list(self._classes)

    def by_id(self, ident: str) -> Optional[Feature]:
        with self._lock:
            for feature in self._features:
                if feature.id == ident:
                    return feature
        return None

    def payload(self) -> dict:
        with self._lock:
            return {
                "format": self._format,
                "version": self._version,
                "body": self._body,
                "coordinate_system": self._crs,
                "total": len(self._features),
                "features": [row.as_dict() for row in self._features],
                "classes": [row.as_dict() for row in self._classes],
                "errors": list(self._errors[:20]),
                "source": str(self.path),
                "mtime": self._mtime,
            }

    def error_count(self) -> int:
        with self._lock:
            return len(self._errors)
