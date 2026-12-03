from collections import Counter
import json
from pathlib import Path


def test_mercury_catalogue_preserves_iau_descriptors_and_imports_two_vector_sources():
    data = Path(__file__).resolve().parents[1] / "data" / "mercury_features.json"
    payload = json.loads(data.read_text(encoding="utf-8"))
    classes = {row["id"]: row for row in payload["classes"]}
    features = {row["name_en"]: row for row in payload["features"]}
    assert len(features) == 613
    assert all(row["label_en"] == row["label"] for row in classes.values())
    assert all(classes[row["class"]]["label_en"] == row["kind"] for row in features.values())
    assert Counter(row["outline_source"] for row in features.values() if "outline" in row) == {
        "USGS Gazetteer WFS": 504,
        "USGS Gazetteer feature page": 77,
    }
    plain = features["Caloris Planitia"]["outline"]
    assert plain["type"] in ("Polygon", "MultiPolygon")
    rupes = features["Altair Rupes"]
    assert rupes["outline"]["type"] == "MultiLineString"
    assert any(abs(((lon - rupes["lon"] + 180) % 360) - 180) < 4 and abs(lat - rupes["lat"]) < 4
               for part in rupes["outline"]["coordinates"] for lon, lat in part)
