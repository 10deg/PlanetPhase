"""Prepare checked C/C++ dependency sources from an offline archive or local tarballs."""

import argparse
import hashlib
import tarfile
from io import BytesIO
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory
from zipfile import ZipFile
from urllib.request import urlopen

from build_libs import base, cache, src, tools


SOURCES = {
    "erfa-2.0.1.tar.gz": "https://codeload.github.com/liberfa/erfa/tar.gz/refs/tags/v2.0.1",
    "json-3.12.0.tar.gz": "https://codeload.github.com/nlohmann/json/tar.gz/refs/tags/v3.12.0",
    "zlib-1.3.1.tar.gz": "https://zlib.net/fossils/zlib-1.3.1.tar.gz",
}


def prepare(archive, bundle=None, download=False):
    src.mkdir(parents=True, exist_ok=True)
    for line in (base / "dependencies.sha256").read_text().splitlines():
        digest, name = line.split()
        fetch = download and not (archive / name).is_file()
        if fetch:
            with urlopen(SOURCES[name], timeout=60) as response:
                data = response.read(32 * 1024 * 1024)
        elif archive.is_dir():
            data = (archive / name).read_bytes()
        else:
            with ZipFile(archive) as z:
                data = z.read(name)
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError(f"Unexpected archive contents in {name}")
        if fetch:
            (archive / name).write_bytes(data)
        if bundle is not None:
            bundle.writestr(name, data)
        top = name.removesuffix(".tar.gz")
        if (src / top).is_dir():
            continue
        with (
            TemporaryDirectory(dir=cache) as tmp,
            tarfile.open(fileobj=BytesIO(data), mode="r:gz") as tar,
        ):
            for member in tar:
                path = PurePosixPath(member.name)
                if (
                    not path.parts
                    or path.parts[0] != top
                    or ".." in path.parts
                    or not (member.isfile() or member.isdir())
                ):
                    raise ValueError(f"Unexpected source entry {path}")
                if top.startswith("json-") and not (
                    member.name.startswith(top + "/single_include/")
                    or member.name == top + "/LICENSE.MIT"
                ):
                    continue
                tar.extract(member, tmp)
            (Path(tmp) / top).rename(src / top)
        print("Verified and extracted", top)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    default = tools / "cpp"
    parser.add_argument("archive", nargs="?", type=Path, default=default)
    parser.add_argument(
        "--bundle",
        action="store_true",
        help="also package raw source tarballs alongside the tarball directory",
    )
    parser.add_argument("--download", action="store_true", help="fetch missing pinned tarballs")
    args = parser.parse_args()
    if args.download:
        args.archive.mkdir(parents=True, exist_ok=True)
    if args.bundle:
        if not args.archive.is_dir():
            parser.error("Provide the tarball directory when using --bundle")
        with TemporaryDirectory(dir=cache) as tmp:
            path = Path(tmp) / "cpp-dependencies.zip"
            with ZipFile(path, "w") as z:
                prepare(args.archive, z, args.download)
            path.replace(args.archive.parent / path.name)
    else:
        prepare(args.archive, download=args.download)
