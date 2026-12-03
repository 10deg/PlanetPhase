#!/usr/bin/env python3
"""Cache the public Gazetteer polygon layers and candidate linear feature pages."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import time
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from _inner_outlines import CACHE, LINE_TYPES, WFS_URL, wfs_outlines, wfs_parameters
from _marsdata import DATA, USGS_FEATURE_URL, page_wkt


def fetch(url, destination, validator=None):
    if destination.is_file():
        return
    for attempt in range(3):
        try:
            request = Request(url, headers={"User-Agent": "Planets local atlas catalogue (USGS public data)"})
            with urlopen(request, timeout=35) as response:
                data = response.read()
            if validator and not validator(data):
                raise ValueError("Gazetteer response did not contain the expected page")
            temporary = destination.with_suffix(destination.suffix + ".part")
            temporary.write_bytes(data)
            temporary.replace(destination)
            return
        except (OSError, ValueError):
            if attempt == 2:
                raise
            time.sleep(1 + attempt)


def fetch_body(body, directory):
    fetch(WFS_URL + "?" + urlencode(wfs_parameters(body)), directory / f"{body}_poly.xml",
          lambda data: b"<gml:featureMember>" in data)
    features = json.loads((DATA / f"{body}_features.json").read_text())["features"]
    polygons = wfs_outlines(body, directory)
    candidates = [
        str(feature["id"]) for feature in features
        if feature["kind"].split(",")[0].casefold() in LINE_TYPES and str(feature["id"]) not in polygons
    ]

    def fetch_feature(ident):
        destination = directory / f"feature_{ident}.html"
        if not destination.is_file():
            fetch(USGS_FEATURE_URL.format(feature_id=ident), destination,
                  lambda data: bool(page_wkt(data.decode("utf-8"))))
            time.sleep(0.4)

    with ThreadPoolExecutor(max_workers=3) as pool:
        for number, _ in enumerate(pool.map(fetch_feature, candidates), 1):
            if number % 25 == 0 or number == len(candidates):
                print(f"{body}: {number}/{len(candidates)}", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("body", nargs="+", choices=("mercury", "venus"))
    parser.add_argument("--cache-dir", type=Path, default=CACHE)
    args = parser.parse_args()
    args.cache_dir.mkdir(parents=True, exist_ok=True)
    for body in args.body:
        fetch_body(body, args.cache_dir)


if __name__ == "__main__":
    main()
