#!/usr/bin/env python3
"""Fetch the four sources behind the Mars feature database.

What it downloads
-----------------
``data/mars_nomenclature.csv``
    The IAU/USGS Mars gazetteer export: every feature, its position, diameter,
    IAU type and approval status.  It is the authority for positions and
    diameters.  Names that the IAU has dropped stay in this table with
    ``Approval Status = Dropped``; the builder does not put them on the map.
``data/mars_names_lpnd.csv``
    The 月球与行星地名库 (LPND) Mars export: the official Chinese name for
    each feature, keyed by the same ``Feature ID``.  The whole Mars target is
    fetched in a few paged requests rather than one query per name.
``data/mars_types_lpnd.csv``
    LPND's Mars terrain classification (29 types) with its own Chinese labels,
    fetched from the endpoint behind the ``placeName?id=6`` page.  The builder
    uses this table as the only source of ``class`` and of type Chinese names.
``outlines``
    The USGS Mars nomenclature WFS (``MARS_POINT`` and ``MARS_POLY``) plus, for
    the line features that have no polygon in the WFS, the selected control
    net's WKT embedded in each feature page.  The raw responses are cached under
    ``.cache/marsdata/``; the builder turns them into GeoJSON.

Politeness
----------
One request in flight, a delay between requests, exponential backoff on
failure, and every response cached so an interrupted run resumes where it
stopped.  The feature-page pass only visits the features that have no polygon
in the WFS (about two hundred), not all two thousand.

Usage
-----
    ./.venv/bin/python tools/fetch_mars_data.py
    ./.venv/bin/python tools/fetch_mars_data.py --refresh
    ./.venv/bin/python tools/fetch_mars_data.py --no-pages   # quick source refresh
"""

from __future__ import annotations

import argparse
import json
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

from _marsdata import (
    CACHE,
    DATA,
    HEADER_FIELDS,
    LPND_TYPES_URL,
    LPND_URL,
    PAGES,
    USGS_SEARCH_URL,
    USGS_FEATURE_URL,
    WFS_LAYERS,
    WFS_MAP,
    WFS_URL,
    clean_text,
    page_wkt,
    parse_results_table,
    parse_wfs,
    write_csv,
)

USER_AGENT = (
    "marslib-nomenclature-fetch/0.1 "
    "(IAU/USGS Mars nomenclature and LPND names for a local map; polite sequential requests)"
)

NOMENCLATURE_FIELDS = [
    "Feature ID", "Feature Name", "Clean Feature Name", "Target", "Diameter",
    "Center Latitude", "Center Longitude", "Northernmost Latitude",
    "Southernmost Latitude", "Easternmost Longitude", "Westernmost Longitude",
    "Feature Type", "Feature Type Code", "Approval Status", "Approval Date",
    "Origin",
]
LPND_FIELDS = [
    "Feature ID", "Feature Name", "名称", "Feature Type", "Approval Status",
    "Center Latitude", "Center Longitude", "Diameter",
]
LPND_TYPES_CSV = DATA / "mars_types_lpnd.csv"
LPND_TYPE_FIELDS = ["Type", "中文名"]
#: LPND's export mangles a few Latin letters in the IAU type names (the same
#: rows the build script aliases).  The USGS table is the spelling authority,
#: but the source CSV should not carry the damage when it is easy to repair.
LPND_TYPE_FIX = {
    "Rupes, rup膿s": "Rupes, rupēs",
    "Labes, lab膿s": "Labes, labēs",
    "Fluctus, fluct奴s": "Fluctus, fluctūs",
}
NOMENCLATURE_CSV = DATA / "mars_nomenclature.csv"
LPND_CSV = DATA / "mars_names_lpnd.csv"


class PoliteFetcher:
    """Sequential HTTP with a delay, retries and a disk cache."""

    def __init__(self, delay: float = 1.2, timeout: float = 120.0,
                 retries: int = 4, refresh: bool = False) -> None:
        self.delay = delay
        self.timeout = timeout
        self.retries = retries
        self.refresh = refresh
        self._last: Optional[float] = None
        self.requests = 0

    def _wait(self) -> None:
        if self._last is not None:
            remaining = self.delay - (time.monotonic() - self._last)
            if remaining > 0:
                time.sleep(remaining)

    def _read(self, url: str, cache_path: Path,
              *, data: Optional[bytes] = None,
              content_type: Optional[str] = None,
              timeout: Optional[float] = None) -> bytes:
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        if cache_path.is_file() and not self.refresh:
            return cache_path.read_bytes()
        headers = {
            "User-Agent": USER_AGENT,
            "Accept": "application/json, text/html, application/xml, */*",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        }
        if content_type:
            headers["Content-Type"] = content_type
        for attempt in range(self.retries + 1):
            self._wait()
            request = urllib.request.Request(url, data=data, headers=headers)
            try:
                with urllib.request.urlopen(
                        request, timeout=self.timeout if timeout is None else timeout) as response:
                    body = response.read()
                self.requests += 1
                self._last = time.monotonic()
                cache_path.write_bytes(body)
                return body
            except urllib.error.HTTPError as error:
                if error.code in (429, 503) or error.code >= 500:
                    wait = 5.0 * 2 ** attempt
                    print(f"  HTTP {error.code}; retrying in {wait:.0f}s", file=sys.stderr)
                    time.sleep(wait)
                    continue
                raise SystemExit(f"HTTP {error.code} for {url}") from error
            except (urllib.error.URLError, TimeoutError, OSError) as error:
                if attempt == self.retries:
                    raise SystemExit(f"cannot fetch {url}: {error}") from error
                wait = 5.0 * 2 ** attempt
                print(f"  {type(error).__name__}: {error}; retrying in {wait:.0f}s",
                      file=sys.stderr)
                time.sleep(wait)
        raise AssertionError("unreachable")

    def get(self, url: str, cache_path: Path, **kwargs: Any) -> bytes:
        return self._read(url, cache_path, **kwargs)

    def post_json(self, url: str, payload: Dict[str, Any], cache_path: Path) -> Dict[str, Any]:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        raw = self._read(url, cache_path, data=body, content_type="application/json")
        return json.loads(raw.decode("utf-8"))


# ---------------------------------------------------------------------------
# sources
# ---------------------------------------------------------------------------
def fetch_nomenclature(fetcher: PoliteFetcher) -> List[Dict[str, str]]:
    print(f"[1/5] IAU/USGS Mars gazetteer  {USGS_SEARCH_URL}")
    html = fetcher.get(USGS_SEARCH_URL, CACHE / "usgs_search.html").decode(
        "utf-8", "replace")
    rows = parse_results_table(html)
    if not rows:
        raise SystemExit("the USGS table parsed to zero rows; the page layout changed")
    keys = {field: HEADER_FIELDS[field] for field in NOMENCLATURE_FIELDS
            if field in HEADER_FIELDS}
    csv_rows = [{field: row.get(keys.get(field, ""), "") for field in NOMENCLATURE_FIELDS}
                for row in rows]
    write_csv(NOMENCLATURE_CSV, NOMENCLATURE_FIELDS, csv_rows)
    approved = sum(1 for row in rows if row.get("approval_status") == "Approved")
    dropped = sum(1 for row in rows if row.get("approval_status") == "Dropped")
    print(f"      {len(rows)} rows, {approved} approved, {dropped} dropped")
    print(f"      wrote {NOMENCLATURE_CSV.relative_to(DATA.parent)}")
    return rows


def _lpnd_payload(page: int, limit: int) -> Dict[str, Any]:
    return {
        "page": page,
        "limit": limit,
        "types": "155",
        "keywords": [],
        "queryConditions": [{
            "fields": ["835"],
            "queryIncludeEnum": "MUST",
            "queryOperator": "AND",
            "queryTypeEnum": "TERM",
            "queryValue": "Mars",
            "queryWordFrequency": "NINE",
        }],
        "rangeConditions": [],
    }


def fetch_lpnd(fetcher: PoliteFetcher) -> List[Dict[str, Any]]:
    print(f"[2/5] LPND Chinese names  {LPND_URL}")
    combined_path = CACHE / "lpnd_mars.json"
    if combined_path.is_file() and not fetcher.refresh:
        rows = json.loads(combined_path.read_text(encoding="utf-8"))
        print(f"      {len(rows)} rows from cache")
    else:
        limit = 1000
        first = fetcher.post_json(LPND_URL, _lpnd_payload(1, limit),
                                  CACHE / "lpnd_page_001.json")
        rows = list(first.get("result") or [])
        total = int((first.get("paginator") or {}).get("totalCount") or len(rows))
        page = 1
        while len(rows) < total:
            page += 1
            payload = fetcher.post_json(LPND_URL, _lpnd_payload(page, limit),
                                        CACHE / f"lpnd_page_{page:03d}.json")
            batch = list(payload.get("result") or [])
            if not batch:
                break
            rows.extend(batch)
        combined_path.write_text(json.dumps(rows, ensure_ascii=False), encoding="utf-8")
        print(f"      {len(rows)} rows (site reported {total})")
    rows = [row for row in rows if str(row.get("Target") or "") == "Mars"]
    csv_rows = [{
        "Feature ID": clean_text(row.get("Feature_ID")),
        "Feature Name": clean_text(row.get("Feature_Name")),
        "名称": clean_text(row.get("CN_Name")),
        "Feature Type": LPND_TYPE_FIX.get(clean_text(row.get("Feature_Type")),
                                          clean_text(row.get("Feature_Type"))),
        "Approval Status": clean_text(row.get("Approval_Status")),
        "Center Latitude": clean_text(row.get("Center_Latitude")),
        "Center Longitude": clean_text(row.get("Center_Longitude")),
        "Diameter": clean_text(row.get("Diameter")),
    } for row in rows if row.get("Feature_ID")]
    write_csv(LPND_CSV, LPND_FIELDS, csv_rows)
    named = sum(1 for row in csv_rows if row["名称"])
    print(f"      {len(csv_rows)} Mars rows, {named} with a Chinese name")
    print(f"      wrote {LPND_CSV.relative_to(DATA.parent)}")
    return rows


def fetch_lpnd_types(fetcher: PoliteFetcher) -> List[Dict[str, Any]]:
    """The 29-type Mars classification behind LPND's placeName?id=6 page."""
    print(f"[3/5] LPND Mars terrain classification  {LPND_TYPES_URL}")
    raw = fetcher.get(LPND_TYPES_URL, CACHE / "lpnd_types.json")
    payload = json.loads(raw.decode("utf-8"))
    rows = payload.get("result")
    if not isinstance(rows, list) or not rows:
        raise SystemExit("LPND returned no Mars terrain classification")
    csv_rows = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        key = clean_text(row.get("key"))
        name = clean_text(row.get("name"))
        if key and name:
            csv_rows.append({"Type": key, "中文名": name})
    if not csv_rows:
        raise SystemExit("LPND returned no usable type rows")
    write_csv(LPND_TYPES_CSV, LPND_TYPE_FIELDS, csv_rows)
    print(f"      {len(csv_rows)} types -> {LPND_TYPES_CSV.relative_to(DATA.parent)}")
    return csv_rows


def _wfs_url(layer: str) -> str:
    query = {
        "map": WFS_MAP,
        "SERVICE": "WFS",
        "VERSION": "1.1.0",
        "REQUEST": "GetFeature",
        "TYPENAME": layer,
        "MAXFEATURES": "5000",
    }
    return WFS_URL + "?" + urllib.parse.urlencode(query)


def fetch_wfs(fetcher: PoliteFetcher) -> Dict[str, List[Dict[str, Any]]]:
    print(f"[4/5] USGS Mars nomenclature WFS  {WFS_URL}")
    parsed: Dict[str, List[Dict[str, Any]]] = {}
    for layer in WFS_LAYERS:
        body = fetcher.get(_wfs_url(layer), CACHE / f"{layer}.xml", timeout=300)
        records = parse_wfs(body)
        parsed[layer] = records
        print(f"      {layer}: {len(records)} features")
    if not parsed.get("MARS_POINT") or not parsed.get("MARS_POLY"):
        raise SystemExit("one of the WFS layers parsed to zero features")
    return parsed


def fetch_pages(fetcher: PoliteFetcher, feature_ids: Sequence[str]) -> Dict[str, Dict[str, str]]:
    """Read the selected WKT from each feature page that has no WFS polygon."""
    print(f"[5/5] feature-page WKT for {len(feature_ids)} features without a polygon")
    target = CACHE / "page_wkt.json"
    table: Dict[str, Dict[str, str]] = {}
    if target.is_file() and not fetcher.refresh:
        try:
            table = json.loads(target.read_text(encoding="utf-8"))
        except ValueError:
            table = {}
    pending = [feature_id for feature_id in feature_ids if feature_id not in table]
    for number, feature_id in enumerate(pending, 1):
        cache_path = PAGES / f"{feature_id}.html"
        try:
            html = fetcher.get(
                USGS_FEATURE_URL.format(feature_id=feature_id),
                cache_path).decode("utf-8", "replace")
        except SystemExit as error:
            print(f"      {feature_id}: {error}", file=sys.stderr)
            continue
        found = page_wkt(html)
        if found:
            table[feature_id] = {
                "control_net": found["control_net"],
                "kind": found["kind"],
                "wkt": found["wkt"],
                "coordinate_system": found["coordinate_system"],
                "url": f"https://planetarynames.wr.usgs.gov/Feature/{feature_id}",
            }
        if number % 20 == 0 or number == len(pending):
            print(f"      {number}/{len(pending)}")
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(table, ensure_ascii=False), encoding="utf-8")
    print(f"      {len(table)} WKT records -> {target.relative_to(DATA.parent)}")
    return table


# ---------------------------------------------------------------------------
# command line
# ---------------------------------------------------------------------------
def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--refresh", action="store_true",
                        help="ignore every cached response and download again")
    parser.add_argument("--delay", type=float, default=1.2,
                        help="seconds between requests (default 1.2)")
    parser.add_argument("--no-pages", action="store_true",
                        help="skip the per-feature page WKT pass")
    args = parser.parse_args(argv)

    CACHE.mkdir(parents=True, exist_ok=True)
    fetcher = PoliteFetcher(delay=args.delay, refresh=args.refresh)
    started = datetime.now(timezone.utc)

    fetch_nomenclature(fetcher)
    fetch_lpnd(fetcher)
    types = fetch_lpnd_types(fetcher)
    wfs = fetch_wfs(fetcher)

    polygon_ids = {record["feature_id"] for record in wfs["MARS_POLY"]}
    point_ids = [record["feature_id"] for record in wfs["MARS_POINT"]]
    missing = [feature_id for feature_id in point_ids if feature_id not in polygon_ids]
    if args.no_pages:
        print(f"[5/5] skipped {len(missing)} feature-page lookups (--no-pages)")
    else:
        fetch_pages(fetcher, missing)

    meta = {
        "fetched_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "elapsed_seconds": round((datetime.now(timezone.utc) - started).total_seconds(), 1),
        "requests": fetcher.requests,
        "sources": {
            "iau": USGS_SEARCH_URL,
            "lpnd": LPND_URL,
            "lpnd_types": LPND_TYPES_URL,
            "wfs": WFS_URL + "?map=" + WFS_MAP,
        },
        "counts": {
            "lpnd_types": len(types),
            "points": len(point_ids),
            "polygons": len(polygon_ids),
            "missing_polygons": len(missing),
        },
    }
    (CACHE / "fetch_meta.json").write_text(
        json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"done in {meta['elapsed_seconds']}s, {meta['requests']} requests")
    print("next: ./.venv/bin/python tools/build_mars_features.py")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
