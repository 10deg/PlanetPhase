from __future__ import annotations

import csv
import json
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

DATA = ROOT / "data"
FEATURES = DATA / "venus_features.json"
PROVENANCE = DATA / "venus_features.provenance.json"
LPND = DATA / "venus_names_lpnd.csv"
NOMENCLATURE = DATA / "venus_nomenclature.csv"


def _json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def _payload():
    return _json(FEATURES)


def test_database_shape():
    payload = _payload()
    assert payload["format"] == "venus-features"
    assert payload["version"] == 1
    assert payload["body"] == "Venus"
    assert len(payload["features"]) == 1985
    assert len(payload["classes"]) == 21
    assert payload["coordinate_system"]["longitude_direction"] == "east"
    assert payload["coordinate_system"]["latitude_type"] == "planetocentric"
    assert payload["source"]["target_page"].endswith("/Page/VENUS/target")


def test_every_feature_has_a_known_class_and_position():
    payload = _payload()
    classes = {item["id"]: item for item in payload["classes"]}
    kinds = {item["kind"]: item for item in payload["classes"]}
    seen = set()
    for feature in payload["features"]:
        assert feature["id"] not in seen
        seen.add(feature["id"])
        assert feature["class"] in classes
        assert feature["kind"] in kinds
        assert feature["kind"] == classes[feature["class"]]["kind"]
        assert -180.0 <= feature["lon"] <= 180.0
        assert -90.0 <= feature["lat"] <= 90.0
        assert feature["name_en"]
        assert feature["diameter_km"] >= 0.0
        if "outline" in feature:
            assert feature["outline_source"].startswith("USGS Gazetteer ")
            assert feature["outline"]["type"] in ("Polygon", "MultiPolygon", "LineString", "MultiLineString")


def test_known_features():
    rows = {row["name_en"]: row for row in _payload()["features"]}
    maxwell = rows["Maxwell Montes"]
    assert maxwell["lon"] == 3.3
    assert maxwell["lat"] == 65.2
    assert maxwell["diameter_km"] == 797.0
    assert maxwell["class"] == "mons"
    assert maxwell["kind"] == "Mons, montes"
    assert maxwell["name_zh"] == ""

    aphrodite = rows["Aphrodite Terra"]
    assert aphrodite["class"] == "terra"
    assert aphrodite["diameter_km"] == 10000.0

    artemis = rows["Artemis Corona"]
    assert artemis["class"] == "corona"
    assert artemis["lon"] == 135.0


def test_chinese_names_are_only_lpnd_rows():
    """LPND's Venus table has no CN_Name yet, so every name_zh is empty."""
    payload = _payload()
    lpnd = {
        row["Feature ID"]: (row.get("名称") or "").strip()
        for row in csv.DictReader(LPND.open(encoding="utf-8"))
    }
    assert len(lpnd) == 2034
    assert not any(lpnd.values())
    for feature in payload["features"]:
        assert feature["name_zh"] == lpnd.get(feature["id"], "")


def test_dropped_names_are_not_in_the_page():
    payload = _payload()
    ids = {feature["id"] for feature in payload["features"]}
    dropped = {
        row["Feature ID"] for row in csv.DictReader(NOMENCLATURE.open(encoding="utf-8"))
        if row.get("Approval Status") == "Dropped"
    }
    assert len(dropped) == 61
    assert not (ids & dropped)


def test_class_labels_and_counts():
    payload = _payload()
    by_id = {item["id"]: item for item in payload["classes"]}
    assert by_id["crater"]["name_en"] == "Crater, craters"
    assert by_id["chasma"]["name_en"] == "Chasma, chasmata"
    assert by_id["tessera"]["name_en"] == "Tessera, tesserae"
    assert by_id["corona"]["name_en"] == "Corona, coronae"
    counts = Counter(feature["class"] for feature in payload["features"])
    for item in payload["classes"]:
        assert item["count"] == counts[item["id"]]
        assert item["colour"].startswith("#")


def test_provenance_matches_the_database():
    payload = _payload()
    provenance = _json(PROVENANCE)
    assert provenance["counts"]["approved"] == len(payload["features"])
    assert provenance["counts"]["classes"] == len(payload["classes"])
    assert provenance["counts"]["with_chinese_name"] == 0
    assert provenance["counts"]["without_chinese_name"] == len(payload["features"])
    assert provenance["counts"]["dropped"] == 61
    assert provenance["class_counts"] == dict(
        Counter(feature["class"] for feature in payload["features"]))
    assert provenance["counts"]["outlines"] == 8
    by_name = {row["name_en"]: row for row in payload["features"]}
    assert by_name["Jyestha Tesserae"]["outline"]["type"] == "MultiPolygon"
    assert by_name["Thaukhud Linea"]["outline"]["type"] == "MultiLineString"
    assert "outline" not in by_name["Ishtar Terra"]
    assert by_name["Bécuma Mons"]["aliases"] == ["Becuma Mons"]
