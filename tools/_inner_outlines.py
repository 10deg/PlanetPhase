"""IAU Gazetteer outlines for Mercury and Venus, excluding bounding envelopes."""

from pathlib import Path

from _marsdata import (
    ROOT, normalise_lon, page_wkt, parse_wfs, round_coordinates, simplify_geometry, wkt_to_geometry,
)

CACHE = ROOT / ".cache" / "inner-outlines"
GIS_URL = "https://planetarynames.wr.usgs.gov/GIS_Downloads"
WFS_URL = "https://planetarymaps.usgs.gov/cgi-bin/mapserv"
LINE_TYPES = {"catena", "chasma", "dorsum", "fossa", "linea", "rupes", "vallis"}


def wfs_parameters(body):
    return {
        "map": f"/maps/{body}/{body}_nomen_wfs.map",
        "service": "WFS", "request": "GetFeature", "version": "1.0.0",
        "typename": f"{body.upper()}_POLY",
    }


def usable_geometry(geometry):
    if not geometry:
        return False
    coordinates = geometry.get("coordinates") or []
    kind = geometry.get("type")
    if kind == "LineString":
        return len(coordinates) >= 2
    if kind == "MultiLineString":
        return any(len(line) >= 2 for line in coordinates)
    if kind not in ("Polygon", "MultiPolygon"):
        return False
    polygons = [coordinates] if kind == "Polygon" else coordinates
    # Gazetteer rectangles may be split at 0° or 180° into several polygons.
    return any(
        len(ring) >= 4 and (len({x for x, _ in ring}) > 2 or len({y for _, y in ring}) > 2)
        for polygon in polygons for ring in polygon
    )


def wfs_outlines(body, directory=CACHE):
    source = directory / f"{body}_poly.xml"
    if not source.is_file():
        return {}
    return {row["feature_id"]: row["geometry"] for row in parse_wfs(source.read_bytes())
            if usable_geometry(row.get("geometry"))}


def _adjust_path(points):
    """Unwrap neighbouring vertices before applying the existing line simplifier."""
    if points and isinstance(points[0][0], (int, float)):
        adjusted = [points[0]]
        for lon, lat in points[1:]:
            previous = adjusted[-1][0]
            adjusted.append([previous + normalise_lon(lon - previous), lat])
        return adjusted
    return [_adjust_path(part) for part in points]


def _normalise(points):
    if points and isinstance(points[0][0], (int, float)):
        return [[normalise_lon(lon), lat] for lon, lat in points]
    return [_normalise(part) for part in points]


def collect_outlines(body, features, directory=CACHE):
    polygons = wfs_outlines(body, directory)
    outlines = {}
    for feature in features:
        ident = str(feature["id"])
        geometry = polygons.get(ident)
        source = "USGS Gazetteer WFS"
        page = directory / f"feature_{ident}.html"
        if page.is_file():
            wkt = page_wkt(page.read_text(encoding="utf-8"))
            if wkt:
                trace = wkt_to_geometry(wkt["kind"], wkt["wkt"], wkt["coordinate_system"])
                if (not geometry or trace["type"] in ("LineString", "MultiLineString")) and usable_geometry(trace):
                    geometry = trace
                    source = "USGS Gazetteer feature page"
        if geometry:
            shape = {"type": geometry["type"], "coordinates": _adjust_path(geometry["coordinates"])}
            simple = simplify_geometry(shape, 1 if body == "mercury" else 0.55)
            simple["coordinates"] = round_coordinates(_normalise(simple["coordinates"]))
            outlines[ident] = {"outline": simple, "outline_source": source}
    return outlines
