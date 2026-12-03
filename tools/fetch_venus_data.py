#!/usr/bin/env python3
"""Fetch the three sources behind the Venus feature database.

What it downloads
-----------------
``data/venus_nomenclature.csv``
    The IAU/USGS Venus gazetteer export: every feature, its position, diameter,
    IAU type and approval status.  It is the authority for positions and
    diameters.  Names the IAU has dropped stay in this table with
    ``Approval Status = Dropped``; the builder does not put them on the page.
``data/venus_names_lpnd.csv``
    The 月球与行星地名库 (LPND) Venus export, keyed by the same ``Feature ID``.
    LPND currently has no Chinese name for any Venus feature, so the column is
    kept (rather than inventing translations) and the page falls back to the
    IAU English name.
``data/venus_types_lpnd.csv``
    LPND's Venus terrain classification (the 21 IAU descriptor terms) with its
    own Chinese labels where it has them.

Politeness
----------
One request in flight, a delay between requests, exponential backoff on
failure, and every response cached so an interrupted run resumes where it
stopped.

Usage
-----
    ./.venv/bin/python tools/fetch_venus_data.py
    ./.venv/bin/python tools/fetch_venus_data.py --refresh
"""

from __future__ import annotations

import argparse
import json
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

from _venusdata import (
    CACHE,
    DATA,
    HEADER_FIELDS,
    LPND_TYPES_URL,
    LPND_URL,
    USGS_SEARCH_URL,
    clean_text,
    parse_results_table,
    write_csv,
)

USER_AGENT = (
    "venuslib-nomenclature-fetch/0.1 "
    "(IAU/USGS Venus nomenclature and LPND names for a local phase page; "
    "polite sequential requests)"
)

NOMENCLATURE_FIELDS = [
    "Feature ID", "Feature Name", "Clean Feature Name", "Target", "Diameter",
    "Center Latitude", "Center Longitude", "Northernmost Latitude",
    "Southernmost Latitude", "Easternmost Longitude", "Westernmost Longitude",
    "Coordinate System", "Continent", "Ethnicity", "Feature Type",
    "Feature Type Code", "Quad", "Approval Status", "Approval Date",
    "Reference", "Origin", "Additional Info", "Last Updated",
]
LPND_FIELDS = [
    "Feature ID", "Feature Name", "名称", "Feature Type", "Approval Status",
    "Center Latitude", "Center Longitude", "Diameter",
]
LPND_TYPE_FIELDS = ["Type", "中文名"]
NOMENCLATURE_CSV = DATA / "venus_nomenclature.csv"
LPND_CSV = DATA / "venus_names_lpnd.csv"
LPND_TYPES_CSV = DATA / "venus_types_lpnd.csv"


class PoliteFetcher:
    """Sequential HTTP with a delay, retries and a disk cache."""

    def __init__(self, delay: float = 1.0, timeout: float = 180.0,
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

    def _read(self, url: str, cache_path: Path, *, data: Optional[bytes] = None,
              content_type: Optional[str] = None) -> bytes:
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
                with urllib.request.urlopen(request, timeout=self.timeout) as response:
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

    def get(self, url: str, cache_path: Path) -> bytes:
        return self._read(url, cache_path)

    def post_json(self, url: str, payload: Dict[str, Any], cache_path: Path) -> Dict[str, Any]:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        raw = self._read(url, cache_path, data=body, content_type="application/json")
        return json.loads(raw.decode("utf-8"))


def fetch_nomenclature(fetcher: PoliteFetcher) -> List[Dict[str, str]]:
    print(f"[1/3] IAU/USGS Venus gazetteer  {USGS_SEARCH_URL}")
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
            "queryValue": "Venus",
            "queryWordFrequency": "NINE",
        }],
        "rangeConditions": [],
    }


def fetch_lpnd(fetcher: PoliteFetcher) -> List[Dict[str, Any]]:
    print(f"[2/3] LPND Venus names  {LPND_URL}")
    combined_path = CACHE / "lpnd_venus.json"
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
    rows = [row for row in rows if str(row.get("Target") or "") == "Venus"]
    csv_rows = [{
        "Feature ID": clean_text(row.get("Feature_ID")),
        "Feature Name": clean_text(row.get("Feature_Name")),
        "名称": clean_text(row.get("CN_Name")),
        "Feature Type": clean_text(row.get("Feature_Type")),
        "Approval Status": clean_text(row.get("Approval_Status")),
        "Center Latitude": clean_text(row.get("Center_Latitude")),
        "Center Longitude": clean_text(row.get("Center_Longitude")),
        "Diameter": clean_text(row.get("Diameter")),
    } for row in rows if row.get("Feature_ID")]
    write_csv(LPND_CSV, LPND_FIELDS, csv_rows)
    named = sum(1 for row in csv_rows if row["名称"])
    print(f"      {len(csv_rows)} Venus rows, {named} with a Chinese name")
    print(f"      wrote {LPND_CSV.relative_to(DATA.parent)}")
    return rows


def fetch_lpnd_types(fetcher: PoliteFetcher) -> List[Dict[str, str]]:
    """The 21-type Venus classification behind LPND's target page."""
    print(f"[3/3] LPND Venus terrain classification  {LPND_TYPES_URL}")
    raw = fetcher.get(LPND_TYPES_URL, CACHE / "lpnd_types.json")
    payload = json.loads(raw.decode("utf-8"))
    rows = payload.get("result")
    if not isinstance(rows, list) or not rows:
        raise SystemExit("LPND returned no Venus terrain classification")
    by_key: Dict[str, Dict[str, str]] = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        key = clean_text(row.get("key"))
        name = clean_text(row.get("name"))
        if not key:
            continue
        if key not in by_key:
            by_key[key] = {"Type": key, "中文名": name}
        elif name and not by_key[key]["中文名"]:
            by_key[key]["中文名"] = name
    csv_rows = list(by_key.values())
    if not csv_rows:
        raise SystemExit("LPND returned no usable type rows")
    write_csv(LPND_TYPES_CSV, LPND_TYPE_FIELDS, csv_rows)
    print(f"      {len(csv_rows)} types -> {LPND_TYPES_CSV.relative_to(DATA.parent)}")
    return csv_rows


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--refresh", action="store_true",
                        help="ignore every cached response and download again")
    parser.add_argument("--delay", type=float, default=1.0,
                        help="seconds between requests (default 1.0)")
    args = parser.parse_args(argv)

    CACHE.mkdir(parents=True, exist_ok=True)
    fetcher = PoliteFetcher(delay=args.delay, refresh=args.refresh)
    started = datetime.now(timezone.utc)

    fetch_nomenclature(fetcher)
    fetch_lpnd(fetcher)
    types = fetch_lpnd_types(fetcher)

    meta = {
        "fetched_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "elapsed_seconds": round((datetime.now(timezone.utc) - started).total_seconds(), 1),
        "requests": fetcher.requests,
        "sources": {
            "iau": USGS_SEARCH_URL,
            "iau_target": "https://planetarynames.wr.usgs.gov/Page/VENUS/target",
            "lpnd": LPND_URL,
            "lpnd_types": LPND_TYPES_URL,
        },
        "counts": {"lpnd_types": len(types)},
    }
    (CACHE / "fetch_meta.json").write_text(
        json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"done in {meta['elapsed_seconds']}s, {meta['requests']} requests")
    print("next: ./.venv/bin/python tools/build_venus_features.py")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
