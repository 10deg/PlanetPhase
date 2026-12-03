#!/usr/bin/env python3
"""Build the Venus catalogue from the IAU/USGS export and cached vectors."""

from __future__ import annotations

import argparse
import json
import math
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

from _inner_outlines import CACHE, GIS_URL, WFS_URL, collect_outlines, wfs_parameters
from _venusdata import (
    DATA,
    TYPE_IDS,
    VENUS_RADIUS_KM,
    clean_text,
    normalise_lon,
    read_csv,
    type_key,
    write_json,
)

FEATURES = DATA / "venus_features.json"
PROVENANCE = DATA / "venus_features.provenance.json"
NOMENCLATURE = DATA / "venus_nomenclature.csv"

#: One stable colour per Venus descriptor term.  The page uses the same values
#: for the class chips, the label dots and the selected feature.
COLOURS = {
    "chasma": "#2fb7c4",
    "collis": "#a3b64a",
    "corona": "#e6a23c",
    "crater": "#b47cdb",
    "dorsum": "#5bc8e8",
    "farrum": "#b58a62",
    "fluctus": "#6fa8ff",
    "fossa": "#8bd06b",
    "labyrinthus": "#8f7be8",
    "linea": "#d8d36a",
    "mons": "#e46a6a",
    "patera": "#d977c8",
    "planitia": "#7a9ab5",
    "planum": "#94a9c9",
    "regio": "#9a7fe0",
    "rupes": "#e89670",
    "terra": "#d9b34e",
    "tessera": "#5c8fd6",
    "tholus": "#d9a15c",
    "unda": "#c9a96e",
    "vallis": "#67c18a",
}



def _float(value: Any) -> Optional[float]:
    try:
        number = float(str(value).strip())
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def build(outline_cache=CACHE) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    types = {type_key(kind): (kind, class_id) for kind, (class_id, _) in TYPE_IDS.items()}
    classes = [{
        "id": class_id, "label": kind, "name_en": kind, "colour": COLOURS[class_id],
        "kind": kind, "default": True,
    } for kind, (class_id, _) in TYPE_IDS.items()]

    rows = read_csv(NOMENCLATURE)
    features: List[Dict[str, Any]] = []
    dropped: List[str] = []
    unmatched_types: Counter = Counter()
    seen: set = set()
    for row in rows:
        feature_id = clean_text(row.get("Feature ID"))
        if not feature_id or feature_id in seen:
            continue
        seen.add(feature_id)
        status = clean_text(row.get("Approval Status"))
        if status != "Approved":
            dropped.append(feature_id)
            continue
        name_en = clean_text(row.get("Feature Name"))
        clean_name = clean_text(row.get("Clean Feature Name"))
        iau_type = clean_text(row.get("Feature Type"))
        descriptor = types.get(type_key(iau_type))
        if not descriptor:
            unmatched_types[iau_type] += 1
            continue
        kind, class_id = descriptor
        lon = _float(row.get("Center Longitude"))
        lat = _float(row.get("Center Latitude"))
        if lon is None or lat is None or not -90.0 <= lat <= 90.0:
            continue
        diameter = _float(row.get("Diameter")) or 0.0
        feature = {
            "id": feature_id,
            "name_zh": "",
            "name_en": name_en,
            "lon": round(normalise_lon(lon), 5),
            "lat": round(lat, 5),
            "kind": kind,
            "class": class_id,
            "diameter_km": round(max(0.0, diameter), 3),
        }
        if clean_name and clean_name != name_en:
            feature["aliases"] = [clean_name]
        features.append(feature)

    if unmatched_types:
        raise SystemExit(
            "features use types absent from the Venus class table: "
            + ", ".join(sorted(unmatched_types)))

    outlines = collect_outlines("venus", features, outline_cache)
    for feature in features:
        feature.update(outlines.get(feature["id"], {}))
    features.sort(key=lambda item: (-item["diameter_km"], item["name_en"]))
    counts = Counter(item["class"] for item in features)
    class_payload = []
    for item in classes:
        row = dict(item)
        row["count"] = counts.get(item["id"], 0)
        class_payload.append(row)
    unused = [item["id"] for item in class_payload if not item["count"]]

    fetch_meta: Dict[str, Any] = {}
    meta_path = DATA.parent / ".cache" / "venusdata" / "fetch_meta.json"
    if meta_path.is_file():
        try:
            fetch_meta = json.loads(meta_path.read_text(encoding="utf-8"))
        except ValueError:
            fetch_meta = {}

    database = {
        "format": "venus-features",
        "version": 1,
        "body": "Venus",
        "coordinate_system": {
            "frame": "IAU Venus 2015",
            "latitude_type": "planetocentric",
            "longitude_direction": "east",
            "longitude_range": [-180, 180],
            "angle_unit": "degree",
            "reference_radius_m": int(round(VENUS_RADIUS_KM * 1000.0)),
        },
        "source": {
            "catalogue": "IAU/USGS Gazetteer of Planetary Nomenclature, Target=15_Venus",
            "catalogue_url": "https://planetarynames.wr.usgs.gov/SearchResults?Target=15_Venus",
            "target_page": "https://planetarynames.wr.usgs.gov/Page/VENUS/target",
            "translation_policy": "地名与分类采用 IAU 原文。",
            "gis": GIS_URL, "wfs": WFS_URL, "wfs_parameters": wfs_parameters("venus"),
            "outline_policy": "采用 WFS 中的非矩形轮廓，以及地貌页控制网提供的矢量路径。",
            "fetched_utc": fetch_meta.get("fetched_utc"),
        },
        "classes": class_payload,
        "features": features,
    }
    provenance = {
        "format": "venus-features-provenance",
        "version": 1,
        "generated_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "sources": database["source"],
        "counts": {
            "source_rows": len(rows),
            "approved": len(features),
            "dropped": len(dropped),
            "with_chinese_name": 0,
            "without_chinese_name": len(features),
            "outlines": len(outlines),
            "classes": len(class_payload),
            "unused_classes": unused,
        },
        "class_counts": dict(sorted(counts.items())),
        "dropped_ids": sorted(dropped, key=int),

    }
    return database, provenance


def check() -> int:
    if not FEATURES.is_file():
        print(f"{FEATURES} does not exist; run without --check first")
        return 1
    payload = json.loads(FEATURES.read_text(encoding="utf-8"))
    features = payload.get("features") or []
    classes = {item["id"]: item for item in payload.get("classes") or []}
    counts = Counter(item.get("class") for item in features)
    print(f"format      {payload.get('format')} v{payload.get('version')}")
    print(f"body        {payload.get('body')}")
    print(f"features    {len(features)}")
    print(f"classes     {len(classes)}")
    print(f"with zh     {sum(1 for item in features if item.get('name_zh'))}")
    print(f"outlines    {sum(1 for item in features if item.get('outline'))}")
    print("class counts:")
    for class_id, item in classes.items():
        print(f"  {class_id:<12} {counts.get(class_id, 0):4d}  {item.get('name_en')}")
    missing = [item["id"] for item in features if item.get("class") not in classes]
    if missing:
        print(f"ERROR: {len(missing)} features reference unknown classes")
        return 1
    return 0


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true",
                        help="read the existing JSON and print statistics")
    parser.add_argument("--outline-cache", type=Path, default=CACHE)
    args = parser.parse_args(argv)
    if args.check:
        return check()
    if not (args.outline_cache / "venus_poly.xml").is_file():
        parser.error("Run tools/fetch_inner_outlines.py venus first")
    database, provenance = build(args.outline_cache)
    write_json(FEATURES, database, compact=True)
    write_json(PROVENANCE, provenance)
    print(f"{len(database['features'])} approved features, "
          f"{len(database['classes'])} classes")
    print(f"wrote {FEATURES.relative_to(DATA.parent)} "
          f"({FEATURES.stat().st_size / 1024:.0f} KiB)")
    print(f"wrote {PROVENANCE.relative_to(DATA.parent)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
