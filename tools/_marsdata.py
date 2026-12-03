"""Shared helpers for the Mars nomenclature fetch/build tools.

The Mars map's annotation file is a single JSON document, but it is assembled
from three sources that each speak a different dialect:

``usgs``
    The IAU gazetteer's Mars search table (HTML) -- what exists, where it is,
    how big it is and whether the name is still approved.
``lpnd``
    The 月球与行星地名库 search API (JSON) -- the official Chinese name.
``wfs`` / feature pages
    The USGS nomenclature WFS (GML) and each feature page's embedded WKT --
    the outlines.

Everything here is standard library only.  The parsers are deliberately
forgiving about whitespace and strict about coordinates: a feature without a
finite position is reported rather than pinned to (0, 0).
"""

from __future__ import annotations

import binascii
import csv
import json
import math
import re
import struct
import unicodedata
import xml.etree.ElementTree as ET
from html.parser import HTMLParser
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
CACHE = ROOT / ".cache" / "marsdata"
PAGES = CACHE / "pages"

MARS_RADIUS_KM = 3396.19
KM_PER_DEG = 2.0 * math.pi * MARS_RADIUS_KM / 360.0

USGS_TARGET_URL = "https://planetarynames.wr.usgs.gov/Page/MARS/target"
USGS_SEARCH_URL = "https://planetarynames.wr.usgs.gov/SearchResults?Target=20_Mars"
USGS_FEATURE_URL = "https://planetarynames.wr.usgs.gov/Feature/{feature_id}"
LPND_URL = "https://lpnd.bao.ac.cn/web/front/search/advance"
#: The placeName?id=6 page (Mars) loads its terrain classification from here:
#: 29 IAU types with LPND's own Chinese labels, in LPND's order.
LPND_TYPES_URL = "https://lpnd.bao.ac.cn/web/front/features/Mars/Mars"
WFS_URL = "https://planetarymaps.usgs.gov/cgi-bin/mapserv"
WFS_MAP = "/maps/mars/mars_nomen_wfs.map"
WFS_LAYERS = ("MARS_POINT", "MARS_POLY")

GML = "{http://www.opengis.net/gml}"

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


def clean_text(value: Any) -> str:
    """Collapse the HTML table's newlines and runs of spaces."""
    return " ".join(str(value or "").split())


def normalise_lon(value: float) -> float:
    """East-positive longitude into -180..180, preserving 180 as -180."""
    lon = float(value)
    lon = ((lon + 180.0) % 360.0) - 180.0
    return -180.0 if lon == -180.0 else lon


def type_key(value: Any) -> str:
    """Case-, accent- and punctuation-tolerant key for an IAU type string.

    LPND writes ``Cavus, Cavi`` where USGS writes ``Cavus, cavi``, and both
    write macrons on ``rupēs`` / ``labēs`` / ``fluctūs``.  The lookup must not
    treat those as different types; the *display* name still comes from LPND.
    """
    text = unicodedata.normalize("NFKD", str(value or ""))
    text = "".join(character for character in text
                   if not unicodedata.combining(character))
    text = text.replace("，", ",").replace("、", ",")
    return " ".join(text.casefold().split())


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
    """One dict per row of the gazetteer's Mars search table."""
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
# WFS (GML)
# ---------------------------------------------------------------------------
def _decode_wkb_point(text: str) -> Optional[Dict[str, float]]:
    try:
        raw = binascii.unhexlify(str(text or "").strip())
    except (binascii.Error, ValueError):
        return None
    if len(raw) < 21:
        return None
    endian = "<" if raw[0] == 1 else ">"
    kind = struct.unpack(endian + "I", raw[1:5])[0]
    if kind % 1000 != 1:
        return None
    x, y = struct.unpack(endian + "dd", raw[5:21])
    return {"lon": x, "lat": y}


def _gml_pairs(elem: ET.Element) -> List[Tuple[float, float]]:
    """Return (latitude, longitude) from the Gazetteer's two WFS versions."""
    pairs: List[Tuple[float, float]] = []
    for pl in elem.iter(GML + "posList"):
        numbers = [float(value) for value in (pl.text or "").split()]
        pairs.extend((numbers[i], numbers[i + 1]) for i in range(0, len(numbers) - 1, 2))
    for pos in elem.iter(GML + "pos"):
        numbers = [float(value) for value in (pos.text or "").split()]
        if len(numbers) >= 2:
            pairs.append((numbers[0], numbers[1]))
    # WFS 1.0 serializes EPSG:4326 as longitude,latitude in gml:coordinates.
    for coordinates in elem.iter(GML + "coordinates"):
        for pair in (coordinates.text or "").split():
            lon, lat, *_ = pair.split(",")
            pairs.append((float(lat), float(lon)))
    return pairs


def _lonlat(pairs: Iterable[Tuple[float, float]]) -> List[List[float]]:
    """GML (latitude, longitude) -> GeoJSON [longitude, latitude]."""
    return [[normalise_lon(lon), lat] for lat, lon in pairs]


def geometry_from_gml(elem: ET.Element) -> Dict[str, Any]:
    polygons: List[List[List[List[float]]]] = []
    for poly in elem.iter(GML + "Polygon"):
        rings: List[List[List[float]]] = []
        for ring in poly.iter(GML + "LinearRing"):
            points = _lonlat(_gml_pairs(ring))
            if len(points) >= 3:
                rings.append(points)
        if rings:
            polygons.append(rings)
    lines: List[List[List[float]]] = []
    for line in elem.iter(GML + "LineString"):
        points = _lonlat(_gml_pairs(line))
        if len(points) >= 2:
            lines.append(points)
    if polygons:
        if len(polygons) == 1:
            return {"type": "Polygon", "coordinates": polygons[0]}
        return {"type": "MultiPolygon", "coordinates": polygons}
    if lines:
        if len(lines) == 1:
            return {"type": "LineString", "coordinates": lines[0]}
        return {"type": "MultiLineString", "coordinates": lines}
    points = _lonlat(_gml_pairs(elem))
    if len(points) == 1:
        return {"type": "Point", "coordinates": points[0]}
    return {"type": None, "coordinates": None}


def parse_wfs(body: bytes) -> List[Dict[str, Any]]:
    """Features from a Gazetteer POINT or POLY response."""
    root = ET.fromstring(body)
    records: List[Dict[str, Any]] = []
    for member in root.iter(GML + "featureMember"):
        children = list(member)
        if not children:
            continue
        feature = children[0]
        record: Dict[str, Any] = {}
        for child in feature:
            tag = child.tag.split("}", 1)[-1]
            if tag == "boundedBy":
                continue
            if tag == "msGeometry":
                record["geometry"] = geometry_from_gml(child)
            elif tag == "center_point":
                center = _decode_wkb_point(child.text or "")
                if center:
                    record["center"] = center
            else:
                record[tag] = clean_text(child.text or "")
        feature_id = str(record.get("feature_id") or "")
        if feature_id:
            record["feature_id"] = feature_id
            records.append(record)
    return records


# ---------------------------------------------------------------------------
# Feature pages: the selected control net's WKT
# ---------------------------------------------------------------------------
_WKT_ROW = re.compile(
    r'<tr class="wkt wkt-(?P<id>\d+)"[^>]*>.*?'
    r'<td class="wkt_string[^"]*">(?P<cell>.*?)</td>',
    re.S,
)
_CONTROL_NET = re.compile(
    r'<select[^>]*id="selected_control_net"[^>]*>(?P<body>.*?)</select>',
    re.S,
)
_OPTION = re.compile(r'<option[^>]*value="(?P<id>\d+)"[^>]*>', re.S)
_COORD_SYSTEM = re.compile(
    r'id="coordinate_system_name"[^>]*>(?P<name>[^<]+)</span>', re.S
)


def _wkt_cell(cell: str) -> Optional[Tuple[str, str]]:
    """(kind, parenthesised body) from one WKT table cell."""
    text = clean_text(cell)
    match = re.match(r"(?P<kind>[A-Z]+)\s*(?P<body>.*)", text, re.S)
    if not match:
        return None
    body = match.group("body")
    start = body.find("(")
    end = body.rfind(")")
    if start < 0 or end <= start:
        return None
    return match.group("kind"), body[start:end + 1]


def _selected_control_net(html: str) -> Optional[str]:
    match = _CONTROL_NET.search(html)
    if not match:
        return None
    fallback: Optional[str] = None
    for option in _OPTION.finditer(match.group("body")):
        fallback = fallback or option.group("id")
        if re.search(r"\bselected\b", option.group(0)):
            return option.group("id")
    return fallback


def page_wkt(html: str) -> Optional[Dict[str, str]]:
    """The geometry the feature page's own map draws.

    A Mars feature page normally has two control networks: the older MDIM 2.0
    row is often a bounding polygon, and the selected MDIM 2.1 row is the line
    trace.  Taking the selected row is what the page itself draws.
    """
    rows: Dict[str, Tuple[str, str]] = {}
    for match in _WKT_ROW.finditer(html):
        parsed = _wkt_cell(match.group("cell"))
        if parsed:
            rows[match.group("id")] = parsed
    if not rows:
        return None
    selected = _selected_control_net(html)
    chosen = rows.get(selected or "") or next(iter(rows.values()))
    coordinate = _COORD_SYSTEM.search(html)
    return {
        "control_net": selected or "",
        "kind": chosen[0],
        "wkt": chosen[1],
        "coordinate_system": clean_text(coordinate.group("name")) if coordinate else "",
    }


# ---------------------------------------------------------------------------
# WKT -> GeoJSON
# ---------------------------------------------------------------------------
def _groups(text: str) -> List[str]:
    groups: List[str] = []
    depth = 0
    start: Optional[int] = None
    for index, character in enumerate(text):
        if character == "(":
            if depth == 0:
                start = index + 1
            depth += 1
        elif character == ")":
            depth -= 1
            if depth == 0 and start is not None:
                groups.append(text[start:index])
                start = None
    return groups


def _coords(text: str, west: bool) -> List[List[float]]:
    points: List[List[float]] = []
    for pair in text.strip().strip("()").split(","):
        numbers = pair.split()
        if len(numbers) < 2:
            continue
        lon = float(numbers[0])
        lat = float(numbers[1])
        if west:
            lon = 360.0 - lon
        points.append([normalise_lon(lon), lat])
    return points


def wkt_to_geometry(kind: str, body: str, coordinate_system: str = "") -> Dict[str, Any]:
    """WKT (longitude first) -> GeoJSON-style geometry."""
    west = "+West" in coordinate_system or "west" in coordinate_system.lower()
    inner = body.strip()
    if inner.startswith("(") and inner.endswith(")"):
        inner = inner[1:-1]
    if kind == "POINT":
        points = _coords(inner, west)
        return ({"type": "Point", "coordinates": points[0]} if points
                else {"type": None, "coordinates": None})
    if kind == "LINESTRING":
        return {"type": "LineString", "coordinates": _coords(inner, west)}
    if kind == "MULTILINESTRING":
        return {"type": "MultiLineString",
                "coordinates": [_coords(group, west) for group in _groups(inner)]}
    if kind == "POLYGON":
        return {"type": "Polygon",
                "coordinates": [_coords(group, west) for group in _groups(inner)]}
    if kind == "MULTIPOLYGON":
        return {"type": "MultiPolygon",
                "coordinates": [[_coords(ring, west) for ring in _groups(polygon)]
                                for polygon in _groups(inner)]}
    return {"type": None, "coordinates": None}


# ---------------------------------------------------------------------------
# Geometry simplification / inspection
# ---------------------------------------------------------------------------
def _simplify(points: Sequence[Sequence[float]], tolerance: float) -> List[List[float]]:
    """Douglas-Peucker in a local equirectangular frame; tolerance in degrees."""
    if tolerance <= 0 or len(points) < 3:
        return [list(point) for point in points]
    lat0 = sum(point[1] for point in points) / len(points)
    scale = max(0.05, math.cos(math.radians(lat0)))
    planar = [(point[0] * scale, point[1]) for point in points]
    keep = [False] * len(planar)
    keep[0] = keep[-1] = True
    stack = [(0, len(planar) - 1)]
    while stack:
        first, last = stack.pop()
        if last <= first + 1:
            continue
        ax, ay = planar[first]
        bx, by = planar[last]
        dx, dy = bx - ax, by - ay
        norm = math.hypot(dx, dy)
        best = -1.0
        index = -1
        for position in range(first + 1, last):
            px, py = planar[position]
            distance = (math.hypot(px - ax, py - ay) if norm == 0
                        else abs(dy * px - dx * py + bx * ay - by * ax) / norm)
            if distance > best:
                best, index = distance, position
        if best > tolerance:
            keep[index] = True
            stack.append((first, index))
            stack.append((index, last))
    return [list(point) for point, flag in zip(points, keep) if flag]


def _ring(points: Sequence[Sequence[float]], tolerance: float) -> List[List[float]]:
    simplified = _simplify(points, tolerance)
    if len(simplified) < 4:
        simplified = [list(point) for point in points]
    if simplified and simplified[0] != simplified[-1]:
        simplified.append(list(simplified[0]))
    return simplified


def simplify_geometry(geometry: Dict[str, Any], tolerance_km: float) -> Dict[str, Any]:
    """Simplify outlines; rings keep closure, lines keep at least two points."""
    kind = geometry.get("type")
    coordinates = geometry.get("coordinates")
    if not kind or not coordinates or tolerance_km <= 0:
        return geometry
    tolerance = tolerance_km / KM_PER_DEG
    if kind == "LineString":
        simplified = _simplify(coordinates, tolerance)
        return {"type": kind, "coordinates": simplified if len(simplified) >= 2 else coordinates}
    if kind == "MultiLineString":
        parts = []
        for line in coordinates:
            simplified = _simplify(line, tolerance)
            parts.append(simplified if len(simplified) >= 2 else line)
        return {"type": kind, "coordinates": parts}
    if kind == "Polygon":
        return {"type": kind, "coordinates": [_ring(ring, tolerance) for ring in coordinates]}
    if kind == "MultiPolygon":
        return {"type": kind,
                "coordinates": [[_ring(ring, tolerance) for ring in polygon]
                                for polygon in coordinates]}
    return geometry


def _iter_points(coordinates: Any):
    if isinstance(coordinates, list) and coordinates and isinstance(coordinates[0], (int, float)):
        yield coordinates
    else:
        for item in coordinates or []:
            yield from _iter_points(item)


def geometry_span_km(geometry: Dict[str, Any]) -> float:
    """Longest bounding-box side of an outline, in km."""
    points = list(_iter_points((geometry or {}).get("coordinates")))
    if not points:
        return 0.0
    lats = [float(point[1]) for point in points]
    lons = [float(point[0]) for point in points]
    lat_span = max(lats) - min(lats)
    lon_span = max(lons) - min(lons)
    if lon_span > 180.0:
        lon_span = 360.0 - lon_span
    mean_lat = (max(lats) + min(lats)) / 2.0
    width = lon_span * KM_PER_DEG * max(0.05, math.cos(math.radians(mean_lat)))
    height = lat_span * KM_PER_DEG
    return max(width, height)


def circle_geometry(lon: float, lat: float, diameter_km: float,
                    points: int = 72) -> Dict[str, Any]:
    """A closed polygon approximating a crater's official diameter."""
    radius = max(0.0, float(diameter_km)) / 2.0
    if radius <= 0:
        return {"type": None, "coordinates": None}
    lat_radius = radius / KM_PER_DEG
    lon_radius = radius / (KM_PER_DEG * max(0.05, math.cos(math.radians(lat))))
    ring: List[List[float]] = []
    for index in range(points):
        angle = 2.0 * math.pi * index / points
        ring.append([normalise_lon(lon + lon_radius * math.cos(angle)),
                     max(-90.0, min(90.0, lat + lat_radius * math.sin(angle)))])
    ring.append(list(ring[0]))
    return {"type": "Polygon", "coordinates": [ring]}


def round_coordinates(coordinates: Any, digits: int = 5) -> Any:
    if (isinstance(coordinates, list) and coordinates
            and isinstance(coordinates[0], (int, float))):
        return [round(float(coordinates[0]), digits), round(float(coordinates[1]), digits)]
    return [round_coordinates(item, digits) for item in coordinates]


def count_vertices(coordinates: Any) -> int:
    return sum(1 for _ in _iter_points(coordinates))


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


def read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))
