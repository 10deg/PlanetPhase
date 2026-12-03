#!/usr/bin/env python3
"""Build the Mercury catalogue from the IAU/USGS export and cached vectors."""

import argparse
import json
import math
from pathlib import Path

from _inner_outlines import CACHE, GIS_URL, WFS_URL, collect_outlines, wfs_parameters
from _marsdata import DATA, normalise_lon, parse_results_table


def build(gazetteer, outline_cache=CACHE):
    classes = {}
    features = []
    for row in parse_results_table(gazetteer):
        if row["target"] != "Mercury" or row["approval_status"] != "Approved":
            continue
        if row["coord_system"] != "Planetographic, +West, 0 - 360":
            raise ValueError(f"Unexpected coordinate system for {row['feature_name']}")
        latitude = float(row["center_lat"])
        longitude = normalise_lon(-float(row["center_lon"]))
        if not math.isfinite(latitude) or abs(latitude) > 90:
            raise ValueError(f"Invalid coordinates for {row['feature_name']}")
        code = row["feature_type_code"].lower()
        key = "albedo" if code == "al" else code
        kind = row["feature_type"]
        classes[key] = {"id": key, "label": kind, "label_en": kind}
        feature = {
            "id": row["feature_id"], "name_en": row["feature_name"],
            "lon": longitude, "lat": latitude, "class": key, "kind": kind,
            "diameter_km": float(row["diameter"] or 0),
        }
        if row["clean_feature_name"] and row["clean_feature_name"] != feature["name_en"]:
            feature["aliases"] = [row["clean_feature_name"]]
        features.append(feature)
    if not features:
        raise ValueError("The Mercury export contained no approved features")
    outlines = collect_outlines("mercury", features, outline_cache)
    for feature in features:
        feature.update(outlines.get(feature["id"], {}))
    return {
        "format": "mercury-features", "version": 1, "body": "Mercury",
        "coordinate_system": {"longitude": "east, -180..180", "latitude": "spherical, north positive"},
        "sources": {
            "gazetteer": "https://planetarynames.wr.usgs.gov/SearchResults?Target=14_Mercury",
            "gis": GIS_URL, "wfs": WFS_URL, "wfs_parameters": wfs_parameters("mercury"),
            "outline_policy": "Non-rectangular WFS geometry and linear traces from feature pages.",
        },
        "classes": list(classes.values()), "features": features,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("gazetteer", type=Path, help="saved USGS Mercury search results HTML")
    parser.add_argument("--outline-cache", type=Path, default=CACHE)
    parser.add_argument("--output", type=Path, default=DATA / "mercury_features.json")
    args = parser.parse_args()
    if not (args.outline_cache / "mercury_poly.xml").is_file():
        parser.error("Run tools/fetch_inner_outlines.py mercury first")
    catalogue = build(args.gazetteer.read_text(encoding="utf-8"), args.outline_cache)
    args.output.write_text(json.dumps(catalogue, ensure_ascii=False, separators=(",", ":")) + "\n",
                           encoding="utf-8")
    print(f"{len(catalogue['features'])} approved Mercury features, "
          f"{sum('outline' in feature for feature in catalogue['features'])} outlines")


if __name__ == "__main__":
    main()
