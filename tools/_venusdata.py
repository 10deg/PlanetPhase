"""Shared helpers for the Venus nomenclature fetch/build tools.

The Venus database is assembled from two sources:

``usgs``
    The IAU gazetteer's Venus search table (HTML) -- what exists, where it is,
    how big it is, and whether the name is still approved.
``lpnd``
    The 月球与行星地名库 search API (JSON) -- Chinese names and the Venus
    terrain classification.

The atlas separately imports available Gazetteer vectors through
`_inner_outlines`. This module is standard library only.
"""

from __future__ import annotations

import csv
import json
import math
import unicodedata
from html.parser import HTMLParser
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
CACHE = ROOT / ".cache" / "venusdata"

#: IAU 2015 Venus reference sphere, in kilometres.
VENUS_RADIUS_KM = 6051.8
KM_PER_DEG = 2.0 * math.pi * VENUS_RADIUS_KM / 360.0

USGS_TARGET_URL = "https://planetarynames.wr.usgs.gov/Page/VENUS/target"
USGS_SEARCH_URL = "https://planetarynames.wr.usgs.gov/SearchResults?Target=15_Venus"
USGS_FEATURE_URL = "https://planetarynames.wr.usgs.gov/Feature/{feature_id}"
LPND_URL = "https://lpnd.bao.ac.cn/web/front/search/advance"
LPND_TYPES_URL = "https://lpnd.bao.ac.cn/web/front/features/Venus/Venus"
LPND_PLACE_URL = "https://lpnd.bao.ac.cn/#/placeName?id=5"

#: What the gazetteer's search table calls each column.
HEADER_FIELDS = {
    "Feature ID": "feature_id",
    "Feature Name": "feature_name",
    "Clean Feature Name": "clean_feature_name",
    "Target": "target",
    "Diameter": "diameter",
    "Center Latitude": "center_lat",
    "Center Longitude": "center_lon",
    "Northernmost Latitude": "north_lat",
    "Southernmost Latitude": "south_lat",
    "Easternmost Longitude": "east_lon",
    "Westernmost Longitude": "west_lon",
    "Coordinate System": "coord_system",
    "Continent": "continent",
    "Ethnicity": "ethnicity",
    "Feature Type": "feature_type",
    "Feature Type Code": "feature_type_code",
    "Quad": "quad",
    "Approval Status": "approval_status",
    "Approval Date": "approval_date",
    "Reference": "reference",
    "Origin": "origin",
    "Additional Info": "additional_info",
    "Last Updated": "last_updated",
}

#: The 21 IAU Venus descriptor terms, in the order LPND lists them.  ``id`` is
#: the stable key used by ``class`` in the feature database; ``zh`` is used only
#: when LPND has no Chinese label for that term.
TYPE_IDS = {
    "Chasma, chasmata": ("chasma", "Chasma"),
    "Collis, colles": ("collis", "Collis"),
    "Corona, coronae": ("corona", "Corona"),
    "Crater, craters": ("crater", "Crater"),
    "Dorsum, dorsa": ("dorsum", "Dorsum"),
    "Farrum, farra": ("farrum", "Farrum"),
    "Fluctus, fluctūs": ("fluctus", "Fluctus"),
    "Fossa, fossae": ("fossa", "Fossa"),
    "Labyrinthus, labyrinthi": ("labyrinthus", "Labyrinthus"),
    "Linea, lineae": ("linea", "Linea"),
    "Mons, montes": ("mons", "Mons"),
    "Patera, paterae": ("patera", "Patera"),
    "Planitia, planitiae": ("planitia", "Planitia"),
    "Planum, plana": ("planum", "Planum"),
    "Regio, regiones": ("regio", "Regio"),
    "Rupes, rupēs": ("rupes", "Rupes"),
    "Terra, terrae": ("terra", "Terra"),
    "Tessera, tesserae": ("tessera", "Tessera"),
    "Tholus, tholi": ("tholus", "Tholus"),
    "Unda, undae": ("unda", "Unda"),
    "Vallis, valles": ("vallis", "Vallis"),
}


def clean_text(value: Any) -> str:
    """Collapse the HTML table's newlines and runs of spaces."""
    return " ".join(str(value or "").split())


def normalise_lon(value: float) -> float:
    """East-positive longitude into -180..180, preserving 180 as -180."""
    lon = float(value)
    lon = ((lon + 180.0) % 360.0) - 180.0
    return -180.0 if lon == -180.0 else lon


def type_key(value: Any) -> str:
    """Case-, accent- and punctuation-tolerant key for an IAU type string."""
    text = unicodedata.normalize("NFKD", str(value or ""))
    text = "".join(character for character in text
                   if not unicodedata.combining(character))
    text = text.replace("，", ",").replace("、", ",")
    return " ".join(text.casefold().split())


def type_id(value: Any) -> str:
    """Stable class id for one IAU Venus descriptor term."""
    return TYPE_IDS.get(str(value or "").strip(), ("", ""))[0]


def type_name_en(value: Any) -> str:
    return TYPE_IDS.get(str(value or "").strip(), ("", str(value or "")))[1]


def _float(value: Any, default: Optional[float] = None) -> Optional[float]:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return default
    return number if math.isfinite(number) else default


# ---------------------------------------------------------------------------
# USGS search table
# ---------------------------------------------------------------------------
class _ResultsParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.in_table = False
        self.in_thead = False
        self.in_tbody = False
        self.headers: List[str] = []
        self.rows: List[List[str]] = []
        self._row: Optional[List[str]] = None
        self._cell: Optional[List[str]] = None

    def handle_starttag(self, tag: str, attrs: List[Tuple[str, Optional[str]]]) -> None:
        values = dict(attrs)
        classes = (values.get("class") or "").split()
        if tag == "table" and "search_results" in classes:
            self.in_table = True
        elif self.in_table and tag == "thead":
            self.in_thead = True
        elif self.in_table and tag == "tbody" and values.get("id") == "results_body":
            self.in_tbody = True
        elif self.in_thead and tag == "th":
            self._cell = []
        elif self.in_tbody and tag == "tr":
            self._row = []
        elif self.in_tbody and tag == "td" and self._row is not None:
            self._cell = []

    def handle_data(self, data: str) -> None:
        if self._cell is not None:
            self._cell.append(data)

    def handle_endtag(self, tag: str) -> None:
        if tag == "th" and self._cell is not None:
            self.headers.append(clean_text("".join(self._cell)))
            self._cell = None
        elif tag == "td" and self._cell is not None and self._row is not None:
            self._row.append(clean_text("".join(self._cell)))
            self._cell = None
        elif tag == "tr" and self.in_tbody and self._row is not None:
            if self._row:
                self.rows.append(self._row)
            self._row = None
        elif tag == "tbody":
            self.in_tbody = False
        elif tag == "thead":
            self.in_thead = False
        elif tag == "table" and self.in_table:
            self.in_table = False


def parse_results_table(html: str) -> List[Dict[str, str]]:
    """One dict per row of the Venus search table."""
    parser = _ResultsParser()
    parser.feed(html)
    fields = [HEADER_FIELDS.get(header, "") for header in parser.headers]
    if not fields or "feature_id" not in fields:
        raise ValueError("USGS search table: expected Feature ID column not found")
    rows: List[Dict[str, str]] = []
    for cells in parser.rows:
        record: Dict[str, str] = {}
        for index, value in enumerate(cells):
            key = fields[index] if index < len(fields) else ""
            if key:
                record[key] = value
        if record.get("feature_id"):
            rows.append(record)
    return rows


# ---------------------------------------------------------------------------
# CSV helpers
# ---------------------------------------------------------------------------
def read_csv(path: Path) -> List[Dict[str, str]]:
    with path.open("r", encoding="utf-8-sig", newline="") as handle:
        return list(csv.DictReader(handle))


def write_csv(path: Path, fields: Sequence[str], rows: Sequence[Dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".part")
    with temporary.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(fields), extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)
    temporary.replace(path)


def write_json(path: Path, value: Any, *, compact: bool = False) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".part")
    if compact:
        text = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    else:
        text = json.dumps(value, ensure_ascii=False, indent=2)
    temporary.write_text(text + "\n", encoding="utf-8")
    temporary.replace(path)


def read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))
