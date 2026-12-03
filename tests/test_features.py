from __future__ import annotations

import csv
import json
import math
from pathlib import Path

import pytest

import sys
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from marslib.features import FeatureCatalogue  # noqa: E402

TEMPLATE = ROOT / "data" / "mars_features.json"
DEMO = ROOT / "tests" / "fixtures" / "mars_features_demo.json"


def _payload():
    catalogue = FeatureCatalogue(TEMPLATE)
    payload = catalogue.payload()
    assert payload["errors"] == []
    return payload


def _by_name(payload):
    return {row["name_en"]: row for row in payload["features"]}


def test_catalogue_is_the_mars_database():
    payload = _payload()
    assert payload["format"] == "mars-features"
    assert payload["version"] == 1
    assert payload["body"] == "Mars"
    assert payload["total"] == 2054
    assert len(payload["classes"]) == 29
    assert payload["coordinate_system"]["longitude_direction"] == "east"


def test_known_features_are_named_and_positioned():
    rows = _by_name(_payload())

    olympus = rows["Olympus Mons"]
    assert olympus["name_zh"] == "奥林波斯山"
    assert olympus["lon"] == pytest.approx(-133.8)
    assert olympus["lat"] == pytest.approx(18.65)
    assert olympus["kind"] == "Mons, montes"
    assert olympus["class"] == "mons"
    assert olympus["outline"]["type"] == "Polygon"

    valles = rows["Valles Marineris"]
    assert valles["name_zh"] == "水手谷"
    assert valles["kind"] == "Vallis, valles"
    assert valles["class"] == "vallis"
    assert valles["outline"]["type"] == "Polygon"

    gale = rows["Gale"]
    assert gale["name_zh"] == "盖尔坑"
    assert gale["kind"] == "Crater, craters"
    assert gale["aliases"] == []

    hellas = rows["Hellas Planitia"]
    assert hellas["name_zh"] == "希腊平原"
    assert hellas["kind"] == "Planitia, planitiae"
    assert hellas["class"] == "planitia"


def test_chinese_names_come_only_from_lpnd_mars():
    """Every name_zh is exactly LPND's CN_Name: no suffix stripping, no lunar fallback.

    A feature with no LPND Mars row keeps its English name, even when a
    same-named lunar feature has a Chinese name.
    """
    payload = _payload()
    rows = list(csv.DictReader(
        (ROOT / "data" / "mars_names_lpnd.csv").open(encoding="utf-8")))
    lpnd = {row["Feature ID"]: (row.get("名称") or "").strip() for row in rows}
    assert len(lpnd) == 2002

    for feature in payload["features"]:
        authority = lpnd.get(feature["id"], "")
        assert (feature.get("name_zh") or "").strip() == authority, feature["name_en"]


def test_types_come_only_from_lpnd_mars():
    payload = _payload()
    rows = list(csv.DictReader(
        (ROOT / "data" / "mars_types_lpnd.csv").open(encoding="utf-8")))
    assert len(rows) == 29
    keys = {row["Type"] for row in rows}
    labels = {row["Type"]: row["中文名"] for row in rows}
    classes = {row["id"]: row for row in payload["classes"]}
    assert len(classes) == 29

    for feature in payload["features"]:
        assert feature["kind"] in keys, feature["name_en"]
    for cls in payload["classes"]:
        assert cls["label"] in labels.values(), cls["id"]
    assert classes["crater"]["label"] == "环形坑"
    assert classes["cavus"]["label"] == "洼地"
    assert classes["chaos"]["label"] == "浑地"
    assert classes["fossa"]["label"] == "沟"
    assert classes["vallis"]["label"] == "谷"
    assert classes["mons"]["label"] == "山，山脉"


def test_line_features_have_line_outlines():
    rows = _by_name(_payload())
    for name in ("Ares Vallis", "Olympus Rupes", "Acheron Catena"):
        feature = rows[name]
        assert feature["outline"]["type"] in ("LineString", "MultiLineString"), name
    assert rows["Ares Vallis"]["outline"]["type"] == "MultiLineString"


def test_albedo_features_are_points_and_unnamed_features_fall_back():
    rows = _by_name(_payload())

    albedo = rows["Aeolis"]
    assert albedo["class"] == "albedo"
    assert albedo["kind"] == "Albedo Feature"
    assert albedo["diameter_km"] == 0
    assert albedo["outline"] is None

    # LPND had not translated this 2022 approval when the database was built.
    aarna = rows["Aarna"]
    assert aarna["name_zh"] == ""
    assert aarna["name"] == "Aarna"


def test_no_feature_is_missing_position_or_outline_unexpectedly():
    payload = _payload()
    for feature in payload["features"]:
        assert math.isfinite(feature["lon"])
        assert -180.0 <= feature["lon"] <= 180.0
        assert -90.0 <= feature["lat"] <= 90.0
        if feature["class"] == "albedo":
            assert feature["outline"] is None
        else:
            assert feature["outline"] is not None, feature["name_en"]


def test_outline_coordinates_are_in_range():
    payload = _payload()

    def points(coordinates):
        if (isinstance(coordinates, list) and coordinates
                and isinstance(coordinates[0], (int, float))):
            yield coordinates
        else:
            for item in coordinates or []:
                yield from points(item)

    count = 0
    for feature in payload["features"]:
        outline = feature.get("outline")
        if not outline:
            continue
        for lon, lat in points(outline.get("coordinates")):
            count += 1
            assert math.isfinite(lon) and -180.0 <= lon <= 180.0
            assert math.isfinite(lat) and -90.0 <= lat <= 90.0
    assert count > 50000


def test_classes_are_unique_and_coloured():
    payload = _payload()
    ids = [row["id"] for row in payload["classes"]]
    assert len(ids) == len(set(ids))
    for row in payload["classes"]:
        assert row["colour"].startswith("#") and len(row["colour"]) == 7
        assert row["label"]
    counts = {row["id"]: row["count"] for row in payload["classes"]}
    assert counts["crater"] == 1242
    assert counts["albedo"] == 126
    assert counts["vallis"] == 157
    assert all(count > 0 for count in counts.values())
    assert "other" not in counts


def test_dropped_iau_names_are_not_on_the_map():
    names = {row["name_en"] for row in _payload()["features"]}
    assert "[Nepenthes Patera]" not in names
    assert "Nepenthes Patera" not in names


def test_demo_catalogue_normalises_coordinates():
    catalogue = FeatureCatalogue(DEMO)
    payload = catalogue.payload()
    assert payload["total"] == 5
    olympus = next(row for row in payload["features"] if row["id"] == "olympus-mons")
    assert olympus["lon"] == pytest.approx(-133.8)
    assert olympus["lat"] == pytest.approx(18.65)
    assert olympus["class"] == "volcano"
    classes = {row["id"]: row for row in payload["classes"]}
    assert classes["volcano"]["count"] == 1
    assert classes["crater"]["count"] == 1


def test_missing_file_is_an_empty_catalogue(tmp_path):
    catalogue = FeatureCatalogue(tmp_path / "absent.json")
    payload = catalogue.payload()
    assert payload["total"] == 0
    assert payload["errors"]


def test_bad_rows_are_skipped(tmp_path):
    path = tmp_path / "features.json"
    path.write_text(json.dumps({
        "format": "mars-features",
        "features": [
            {"name_zh": "有效", "lon": 10, "lat": 20},
            {"name_zh": "缺经度", "lat": 20},
            {"name_zh": "纬度越界", "lon": 10, "lat": 100},
            {"lon": 10, "lat": 20},
        ],
    }, ensure_ascii=False), encoding="utf-8")
    catalogue = FeatureCatalogue(path)
    payload = catalogue.payload()
    assert payload["total"] == 1
    assert len(payload["errors"]) == 3
    assert payload["features"][0]["name_zh"] == "有效"
    assert payload["classes"][0]["id"] == "other"


def test_reload_after_mtime_change(tmp_path):
    path = tmp_path / "features.json"
    path.write_text(json.dumps({"features": [
        {"name_zh": "甲", "lon": 1, "lat": 2},
    ]}, ensure_ascii=False), encoding="utf-8")
    catalogue = FeatureCatalogue(path)
    assert catalogue.payload()["total"] == 1
    import time
    time.sleep(0.01)
    path.write_text(json.dumps({"features": [
        {"name_zh": "甲", "lon": 1, "lat": 2},
        {"name_zh": "乙", "lon": 3, "lat": 4},
    ]}, ensure_ascii=False), encoding="utf-8")
    catalogue.reload()
    assert catalogue.payload()["total"] == 2
