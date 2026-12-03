#!/usr/bin/env python3
"""Build ``data/mars_features.json`` from the fetched Mars sources.

The database is one JSON document in the format the map already speaks:
``classes`` for the switches and ``features`` for the names, positions and
outlines.  It is assembled -- never guessed -- from:

``data/mars_nomenclature.csv``
    IAU/USGS positions, diameters, types and approval status.  Only
    ``Approved`` rows become map features; dropped names stay in the source
    table and in the provenance report.
``data/mars_names_lpnd.csv``
    The official Chinese name for each feature, joined by ``Feature ID``.  A
    feature LPND has not translated yet keeps its English name and is listed in
    the provenance report.
``data/mars_types_lpnd.csv``
    LPND's own 29-type Mars classification and its Chinese type labels, fetched
    from the endpoint behind the ``placeName?id=6`` page.  This table is the only
    source of ``class`` and of the type names; there is no semantic regrouping.
``.cache/marsdata/MARS_POLY.xml`` and ``page_wkt.json``
    Outlines.  The WFS polygon is used when it exists; otherwise the selected
    control net's WKT from the feature page is used.  A crater with neither gets
    a circle from its official diameter.  Albedo features have no outline and
    stay point labels.

Usage
-----
    ./.venv/bin/python tools/build_mars_features.py
    ./.venv/bin/python tools/build_mars_features.py --check
"""

from __future__ import annotations

import argparse
import colorsys
import json
import math
import re
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

from _marsdata import (
    CACHE,
    DATA,
    LPND_TYPES_URL,
    MARS_RADIUS_KM,
    circle_geometry,
    count_vertices,
    geometry_span_km,
    normalise_lon,
    parse_wfs,
    read_csv,
    round_coordinates,
    simplify_geometry,
    type_key,
    wkt_to_geometry,
)

TARGET = DATA / "mars_features.json"
PROVENANCE = DATA / "mars_features.provenance.json"
NOMENCLATURE = DATA / "mars_nomenclature.csv"
LPND = DATA / "mars_names_lpnd.csv"
TYPES = DATA / "mars_types_lpnd.csv"

#: Polygons are simplified to this fraction of their official diameter; the
#: floor keeps a small crater's rim from turning into a triangle.
POLYGON_SIMPLIFY_RATIO = 500.0
POLYGON_SIMPLIFY_FLOOR_KM = 0.1

#: Line traces (rilles, scarps, crater chains) get a fixed, finer tolerance.
LINE_SIMPLIFY_KM = 0.25

DIGITS = 5


def _float(value: Any, default: float = 0.0) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return default
    return number if math.isfinite(number) else default


def _approved(rows: Iterable[Dict[str, str]]) -> List[Dict[str, str]]:
    return [row for row in rows if (row.get("Approval Status") or "") == "Approved"]


def _lpnd_names(rows: Iterable[Dict[str, str]]) -> Dict[str, str]:
    names: Dict[str, str] = {}
    for row in rows:
        feature_id = (row.get("Feature ID") or "").strip()
        name = " ".join((row.get("名称") or "").split())
        if feature_id and name:
            names[feature_id] = name
    return names


# ---------------------------------------------------------------------------
# LPND's 29-type Mars classification
# ---------------------------------------------------------------------------
def _class_id(type_name: str) -> str:
    """Stable class key from LPND's type key (``Crater, craters`` -> ``crater``)."""
    word = type_name.split(",", 1)[0].strip()
    if word.casefold() == "albedo feature":
        word = "albedo"
    slug = re.sub(r"[^a-z0-9]+", "-", word.casefold()).strip("-")
    return slug or "type"


def _class_label_en(type_name: str) -> str:
    word = type_name.split(",", 1)[0].strip()
    return "Albedo" if word.casefold() == "albedo feature" else word


def _class_colour(index: int, total: int) -> str:
    """Deterministic, well-separated pastels for the class switches."""
    hue = (index * 0.618033988749895 + 0.08) % 1.0
    saturation = 0.55 + 0.10 * (index % 2)
    lightness = 0.64 + 0.06 * ((index // 2) % 3)
    red, green, blue = colorsys.hls_to_rgb(hue, lightness, saturation)
    return "#%02x%02x%02x" % (round(red * 255), round(green * 255), round(blue * 255))


def _read_types() -> List[Dict[str, str]]:
    """LPND's classification table, in LPND's order, with unique keys/ids."""
    if not TYPES.is_file():
        raise SystemExit(f"缺少 {TYPES}；先运行 tools/fetch_mars_data.py。")
    types: List[Dict[str, str]] = []
    seen_keys: Dict[str, str] = {}
    seen_ids: Dict[str, str] = {}
    for row in read_csv(TYPES):
        key = " ".join((row.get("Type") or "").split())
        name = " ".join((row.get("中文名") or "").split())
        if not key or not name:
            continue
        norm = type_key(key)
        ident = _class_id(key)
        if norm in seen_keys:
            raise SystemExit(f"LPND 类型表里有规范化后重复的类型: {key!r} / {seen_keys[norm]!r}")
        if ident in seen_ids:
            raise SystemExit(f"LPND 类型表里有重复的 class id: {ident!r}")
        seen_keys[norm] = key
        seen_ids[ident] = key
        types.append({"key": key, "name": name, "norm": norm, "id": ident})
    if not types:
        raise SystemExit(f"{TYPES} 没有可用类型；检查 LPND 类型表。")
    return types


def _build_classes(types: Sequence[Dict[str, str]]) -> List[Dict[str, Any]]:
    classes: List[Dict[str, Any]] = []
    for index, item in enumerate(types):
        classes.append({
            "id": item["id"],
            "name_zh": item["name"],
            "name_en": _class_label_en(item["key"]),
            "colour": _class_colour(index, len(types)),
            "default": item["id"] != "albedo",
            "description": f"LPND 火星类型：{item['key']}",
        })
    return classes


# ---------------------------------------------------------------------------
# outlines
# ---------------------------------------------------------------------------
def _load_wfs() -> Dict[str, Dict[str, Dict[str, Any]]]:
    result: Dict[str, Dict[str, Dict[str, Any]]] = {}
    for layer in ("MARS_POINT", "MARS_POLY"):
        path = CACHE / f"{layer}.xml"
        if not path.is_file():
            raise SystemExit(
                f"缺少 {path}；先运行 tools/fetch_mars_data.py 下载火星数据。")
        records = parse_wfs(path.read_bytes())
        result[layer] = {record["feature_id"]: record for record in records
                         if record.get("feature_id")}
        if not result[layer]:
            raise SystemExit(f"{path} 解析出 0 个要素；缓存可能损坏，请 --refresh 重抓。")
    return result


def _load_pages() -> Dict[str, Dict[str, str]]:
    path = CACHE / "page_wkt.json"
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


def _load_meta() -> Dict[str, Any]:
    path = CACHE / "fetch_meta.json"
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


def _polygon_tolerance(diameter_km: float) -> float:
    return max(POLYGON_SIMPLIFY_FLOOR_KM,
               max(0.0, diameter_km) / POLYGON_SIMPLIFY_RATIO)


def _outline_for(
    feature_id: str,
    class_id: str,
    diameter_km: float,
    wfs_polygons: Dict[str, Dict[str, Any]],
    page_table: Dict[str, Dict[str, str]],
) -> Tuple[Optional[Dict[str, Any]], str]:
    """(outline, source) for one feature, in preference order."""
    polygon = wfs_polygons.get(feature_id)
    if polygon:
        geometry = polygon.get("geometry") or {}
        if geometry.get("type") in ("Polygon", "MultiPolygon"):
            simplified = simplify_geometry(geometry, _polygon_tolerance(diameter_km))
            if simplified.get("coordinates"):
                return simplified, "wfs-polygon"

    page = page_table.get(feature_id)
    if page:
        geometry = wkt_to_geometry(page.get("kind", ""), page.get("wkt", ""),
                                   page.get("coordinate_system", ""))
        kind = geometry.get("type")
        if kind in ("Polygon", "MultiPolygon"):
            simplified = simplify_geometry(geometry, _polygon_tolerance(diameter_km))
            if simplified.get("coordinates"):
                return simplified, "page-wkt-polygon"
        elif kind in ("LineString", "MultiLineString"):
            simplified = simplify_geometry(geometry, LINE_SIMPLIFY_KM)
            if simplified.get("coordinates"):
                return simplified, "page-wkt-line"

    # A crater with no vector geometry is still a circle of known diameter.
    if class_id == "crater" and diameter_km > 0:
        # The caller fills the centre; this branch is completed there, because
        # the centre is a property of the row rather than of the outline.
        return None, "circle-needed"
    return None, "none"


# ---------------------------------------------------------------------------
# one feature
# ---------------------------------------------------------------------------
def build_feature(
    row: Dict[str, str],
    names: Dict[str, str],
    types_by_norm: Dict[str, Dict[str, str]],
    wfs_polygons: Dict[str, Dict[str, Any]],
    page_table: Dict[str, Dict[str, str]],
    report: Dict[str, Any],
) -> Optional[Dict[str, Any]]:
    feature_id = (row.get("Feature ID") or "").strip()
    name_en = " ".join((row.get("Feature Name") or "").split())
    feature_type = " ".join((row.get("Feature Type") or "").split())
    if not feature_id or not name_en or not feature_type:
        report["skipped"].append({"id": feature_id, "name": name_en,
                                  "reason": "missing id/name/type"})
        return None
    lpnd_type = types_by_norm.get(type_key(feature_type))
    if lpnd_type is None:
        report["unmatched_types"][feature_type] += 1
        report["skipped"].append({"id": feature_id, "name": name_en,
                                  "reason": "type not in LPND table"})
        return None
    lat = _float(row.get("Center Latitude"), float("nan"))
    lon = _float(row.get("Center Longitude"), float("nan"))
    if not (math.isfinite(lat) and math.isfinite(lon)) or not -90.0 <= lat <= 90.0:
        report["skipped"].append({"id": feature_id, "name": name_en,
                                  "reason": "invalid position"})
        return None
    lon = normalise_lon(lon)
    diameter = max(0.0, _float(row.get("Diameter")))
    class_id = lpnd_type["id"]

    outline, source = _outline_for(feature_id, class_id, diameter,
                                   wfs_polygons, page_table)
    if source == "circle-needed":
        outline = circle_geometry(lon, lat, diameter)
        source = "circle" if outline.get("coordinates") else "none"
    if outline:
        span = geometry_span_km(outline)
        if diameter <= 0.0 and span > 0.0:
            diameter = span
            report["derived_diameters"].append(
                {"id": feature_id, "name": name_en, "diameter_km": round(span, 3),
                 "source": "outline"})
        outline = {
            "type": outline.get("type"),
            "coordinates": round_coordinates(outline.get("coordinates"), DIGITS),
        }
    else:
        outline = None

    # Exactly LPND's CN_Name: no suffix stripping, no alternative spelling and
    # no fallback to a lunar or other catalogue's translation.
    name_zh = names.get(feature_id, "")

    report["outline_sources"][source] = report["outline_sources"].get(source, 0) + 1
    report["classes"][class_id] = report["classes"].get(class_id, 0) + 1
    report["types"][lpnd_type["key"]] = report["types"].get(lpnd_type["key"], 0) + 1
    if not name_zh:
        report["unnamed"].append(name_en)
    if outline:
        report["vertices"] += count_vertices(outline.get("coordinates"))

    return {
        "id": feature_id,
        "name_zh": name_zh,
        "name_en": name_en,
        "lon": round(lon, 6),
        "lat": round(lat, 6),
        "kind": lpnd_type["key"],
        "class": class_id,
        "diameter_km": round(diameter, 3),
        "outline": outline,
    }


# ---------------------------------------------------------------------------
# document
# ---------------------------------------------------------------------------
def build_document() -> Tuple[Dict[str, Any], Dict[str, Any]]:
    if not NOMENCLATURE.is_file():
        raise SystemExit(f"缺少 {NOMENCLATURE}；先运行 tools/fetch_mars_data.py。")
    if not LPND.is_file():
        raise SystemExit(f"缺少 {LPND}；先运行 tools/fetch_mars_data.py。")
    types = _read_types()
    types_by_norm = {item["norm"]: item for item in types}
    rows = read_csv(NOMENCLATURE)
    approved = _approved(rows)
    dropped = [row for row in rows if (row.get("Approval Status") or "") == "Dropped"]
    lpnd_rows = read_csv(LPND)
    names = _lpnd_names(lpnd_rows)
    wfs = _load_wfs()
    pages = _load_pages()
    meta = _load_meta()

    report: Dict[str, Any] = {
        "skipped": [],
        "unnamed": [],
        "unmatched_types": Counter(),
        "outline_sources": {},
        "classes": {},
        "types": {},
        "derived_diameters": [],
        "vertices": 0,
    }
    features: List[Dict[str, Any]] = []
    for row in approved:
        feature = build_feature(row, names, types_by_norm,
                                wfs["MARS_POLY"], pages, report)
        if feature:
            features.append(feature)

    if report["unmatched_types"]:
        detail = ", ".join(f"{key!r} ×{count}"
                           for key, count in report["unmatched_types"].items())
        raise SystemExit(
            "以下 IAU 类型在 LPND 火星类型表中找不到对应项，不能按 LPND 分类："
            + detail)
    if len(features) != len(approved):
        raise SystemExit(f"只生成了 {len(features)} / {len(approved)} 个要素；"
                         "检查 skipped 列表。")
    features.sort(key=lambda item: (item["name_en"].casefold(), item["id"]))

    classes = _build_classes(types)
    class_counts = Counter(feature["class"] for feature in features)
    document: Dict[str, Any] = {
        "format": "mars-features",
        "version": 1,
        "body": "Mars",
        "coordinate_system": {
            "frame": "IAU Mars 2000",
            "latitude_type": "planetocentric",
            "longitude_direction": "east",
            "longitude_range": [-180, 180],
            "angle_unit": "degree",
            "reference_radius_m": int(MARS_RADIUS_KM * 1000.0),
            "prime_meridian": "IAU 2000",
        },
        "source": {
            "catalogue": "IAU/USGS Gazetteer of Planetary Nomenclature, Target=20_Mars",
            "catalogue_url": "https://planetarynames.wr.usgs.gov/SearchResults?Target=20_Mars",
            "names": "LPND 月球与行星地名库（中国科学院国家天文台）",
            "names_url": (
                "https://lpnd.bao.ac.cn/#/placeName?id=6"
            ),
            "translation_policy": (
                "中文名逐字取 LPND 火星数据的 CN_Name，不删改；"
                "未收录者保留英文，不使用月面译名或其他来源补缺。"
            ),
            "types": "LPND 火星地貌类型表（placeName?id=6）",
            "types_url": LPND_TYPES_URL,
            "classification_policy": (
                "class 与类型中文名逐条取 LPND 火星类型表，不做语义归并；"
                "kind 保留 LPND 的类型键。"
            ),
            "outlines": "USGS Mars nomenclature WFS (MARS_POLY) + feature-page selected WKT",
            "outlines_url": "https://planetarymaps.usgs.gov/cgi-bin/mapserv?map=/maps/mars/mars_nomen_wfs.map",
            "retrieved": meta.get("fetched_utc") or "",
            "approved_features": len(approved),
            "named_features": sum(1 for feature in features if feature["name_zh"]),
        },
        "classes": classes,
        "features": features,
    }
    report["counts"] = {
        "source_rows": len(rows),
        "approved": len(approved),
        "dropped_excluded": len(dropped),
        "features": len(features),
        "named": sum(1 for feature in features if feature["name_zh"]),
        "unnamed": len(report["unnamed"]),
        "vertices": report["vertices"],
    }
    report["translation"] = {
        "source": "LPND 月球与行星地名库，Mars 目标",
        "endpoint": "https://lpnd.bao.ac.cn/web/front/search/advance",
        "target_filter": "Mars（字段 835）",
        "joined_by": "USGS Feature ID",
        "lpnd_rows": len(lpnd_rows),
        "lpnd_named_rows": len(names),
        "named_approved": sum(1 for feature in features if feature["name_zh"]),
        "fallback_english": sum(1 for feature in features if not feature["name_zh"]),
        "lunar_translations_used": 0,
        "rule": "中文名逐字取 LPND CN_Name，不删改。",
    }
    report["classification"] = {
        "source": "LPND 火星地貌类型表（placeName?id=6）",
        "endpoint": LPND_TYPES_URL,
        "type_count": len(types),
        "types": [{
            "id": item["id"],
            "key": item["key"],
            "name_zh": item["name"],
            "count": report["types"].get(item["key"], 0),
        } for item in types],
        "unmatched": dict(report["unmatched_types"]),
        "rule": "class、kind 与类型中文名逐条取 LPND 火星类型表；不做语义归并。",
    }
    report["dropped"] = [row.get("Feature Name", "") for row in dropped]
    report["sources"] = {
        "nomenclature": str(NOMENCLATURE.relative_to(DATA.parent)),
        "names": str(LPND.relative_to(DATA.parent)),
        "types": str(TYPES.relative_to(DATA.parent)),
        "wfs": "USGS Mars nomenclature WFS",
        "page_wkt": str((CACHE / "page_wkt.json").relative_to(DATA.parent)),
        "fetched_utc": meta.get("fetched_utc") or "",
    }
    report["class_counts"] = {item["id"]: class_counts.get(item["id"], 0)
                              for item in classes}
    report["generated_utc"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    report["regenerate"] = (
        "./.venv/bin/python tools/fetch_mars_data.py && "
        "./.venv/bin/python tools/build_mars_features.py"
    )
    return document, report


def _write_json(path: Path, payload: Any, compact: bool = False) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".part")
    if compact:
        text = json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n"
    else:
        text = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    temporary.write_text(text, encoding="utf-8")
    temporary.replace(path)
    return path.stat().st_size


def check(path: Path = TARGET) -> int:
    if not path.is_file():
        print(f"找不到 {path}", file=sys.stderr)
        return 1
    payload = json.loads(path.read_text(encoding="utf-8"))
    features = payload.get("features") or []
    classes = payload.get("classes") or []
    named = sum(1 for row in features if row.get("name_zh"))
    print(f"{path}: {len(features)} features, {named} with a Chinese name")
    print(f"classes: {len(classes)}")
    counts = Counter(row.get("class") for row in features)
    for cls in classes:
        print(f"  {cls['id']:<12s} {cls['name_zh']:<6s} {counts.get(cls['id'], 0)}")
    outline_counts = Counter(
        "none" if not row.get("outline") else row["outline"].get("type")
        for row in features)
    print("outlines:", dict(outline_counts))
    return 0


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true",
                        help="validate the existing JSON and print counts")
    args = parser.parse_args(argv)
    if args.check:
        return check()

    document, report = build_document()
    size = _write_json(TARGET, document, compact=True)
    _write_json(PROVENANCE, report, compact=False)
    counts = report["counts"]
    print(f"features    : {counts['features']} ({counts['named']} with a Chinese name)")
    print(f"classes     : {len(document['classes'])} (LPND Mars types)")
    print(f"outlines    : {dict(report['outline_sources'])}")
    print(f"vertices    : {counts['vertices']}")
    print(f"written     : {TARGET} ({size / 1e6:.2f} MB)")
    print(f"provenance  : {PROVENANCE}")
    if report["unnamed"]:
        print(f"no Chinese  : {len(report['unnamed'])} features keep their English name "
              f"(example: {', '.join(report['unnamed'][:4])})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
