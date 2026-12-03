"""Create Windows x64 application, data or combined portable packages."""

from __future__ import annotations

import argparse
from contextlib import closing
import gzip
import os
from pathlib import Path
import shutil
import sqlite3
import struct
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory
from urllib.request import urlopen
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
from planetlib.catalog import PLANETS
from planetlib.offline import (
    BASE_TILE_ZOOM, DATA_ARCHIVE, SPK, SPK_SHA256, check_bundle, data_files, extract_bundle, sha256,
)

PYTHON = "3.12.10"
PYTHON_ARCHIVE = f"python-{PYTHON}-embed-amd64.zip"
PYTHON_SHA256 = "4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3"
FEATURES = [f"{key}_features.json" for key in PLANETS] + ["landmarks.json"]
PRODUCT = "PlanetPhase"
TARGET = "x86_64-pc-windows-msvc"
APP_ARCHIVE = f"{PRODUCT}-windows-x64-tauri.zip"
FULL_ARCHIVE = f"{PRODUCT}-windows-x64-tauri-full.zip"
PYTHON_PAYLOAD_TAG = b"PPPYBIN1"


def download(directory, name, checksum, *urls):
    path = directory / name
    if path.is_file() and sha256(path) == checksum:
        return path
    temporary = path.with_name(path.name + ".download")
    for url in urls:
        print(f"Downloading {name} · {url}", flush=True)
        try:
            with urlopen(url, timeout=25) as source, temporary.open("wb") as output:
                shutil.copyfileobj(source, output, length=1024 * 1024)
            if sha256(temporary) != checksum:
                raise ValueError("SHA-256 mismatch")
            temporary.replace(path)
            return path
        except (OSError, ValueError) as error:
            print(f"{name}: {error}", file=sys.stderr)
        finally:
            temporary.unlink(missing_ok=True)
    raise RuntimeError(f"Could not download a verified {name}")


def stage_data(destination, args):
    if args.data_archive:
        extract_bundle(args.data_archive, destination)
        return
    kernel = args.ephemeris or ROOT / SPK
    if not kernel.is_file() and args.ephemeris is None:
        kernel = download(args.download_dir, "de440s.bsp", SPK_SHA256,
                          "https://naif.jpl.nasa.gov/pub/naif/generic_kernels/spk/planets/de440s.bsp")
    for name in data_files():
        source = kernel if name == SPK else ROOT / name
        if not source.is_file():
            raise FileNotFoundError(f"缺少 {source}，请先生成离线地图缓存")
        target = destination / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
    check_bundle(destination)


def stage_basemaps(source, destination):
    """Keep the lowest texture levels and coarse DEM grids for all three bodies."""
    for name in data_files(base=True):
        target = destination / name
        target.parent.mkdir(parents=True, exist_ok=True)
        if target.suffix != ".sqlite":
            shutil.copyfile(source / name, target)
            continue
        with closing(sqlite3.connect(target, uri=True)) as db, db:
            db.execute("ATTACH DATABASE ? AS source", ((source / name).as_uri() + "?mode=ro",))
            db.execute("CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            db.execute("CREATE TABLE tiles (z INTEGER, x INTEGER, y INTEGER, data BLOB NOT NULL, "
                       "PRIMARY KEY(z,x,y)) WITHOUT ROWID")
            db.execute("INSERT INTO metadata SELECT * FROM source.metadata")
            zoom = db.execute("SELECT CAST(value AS INTEGER) FROM metadata WHERE key='max_zoom'").fetchone()[0]
            zoom = min(BASE_TILE_ZOOM, zoom)
            db.execute("INSERT INTO tiles SELECT * FROM source.tiles WHERE z <= ?", (zoom,))
            db.execute("UPDATE metadata SET value = ? WHERE key = 'max_zoom'", (str(zoom),))
            db.execute("UPDATE metadata SET value = (SELECT COUNT(*) FROM tiles) WHERE key = 'tile_count'")
    check_bundle(destination, base=True)


def package_tree(root, destination, prefix=None):
    temporary = destination.with_suffix(".zip.tmp")
    try:
        with ZipFile(temporary, "w", ZIP_DEFLATED, compresslevel=5) as archive:
            for file in sorted(root.rglob("*")):
                if file.is_file():
                    name = file.relative_to(root).as_posix()
                    archive.write(file, f"{prefix}/{name}" if prefix else name)
        with ZipFile(temporary) as archive:
            broken = archive.testzip()
            if broken:
                raise RuntimeError(f"ZIP 校验失败：{broken}")
        temporary.replace(destination)
    finally:
        temporary.unlink(missing_ok=True)
    checksum = sha256(destination)
    destination.with_suffix(".zip.sha256").write_text(f"{checksum}  {destination.name}\n", encoding="ascii")
    print(f"{destination} · {destination.stat().st_size / 1024**2:.1f} MiB · SHA-256 {checksum}", flush=True)


def check_windows_exe(path):
    with path.open("rb") as file:
        header = file.read(64)
        if header[:2] != b"MZ":
            raise ValueError(f"{path.name} 不是 Windows 可执行文件")
        file.seek(struct.unpack_from("<I", header, 60)[0])
        if file.read(6) != b"PE\x00\x00\x64\x86":
            raise ValueError(f"{path.name} 不是 Windows x64 可执行文件")


def stage_launcher(destination, args):
    source = args.launcher
    if source is None:
        if sys.platform != "win32":
            raise RuntimeError("请先交叉编译 Windows 目标，再通过 --launcher 提供 planetphase.exe")
        target_dir = args.download_dir / "tauri-target"
        subprocess.run(["cargo", "build", "--locked", "--release", "--target", TARGET,
                        "--target-dir", str(target_dir),
                        "--manifest-path", str(ROOT / "desktop" / "tauri" / "Cargo.toml")], check=True)
        source = target_dir / TARGET / "release" / "planetphase.exe"
    check_windows_exe(source)
    shutil.copyfile(source, destination / f"{PRODUCT}.exe")


def stage_runtime(runtime, args):
    python = download(args.download_dir, PYTHON_ARCHIVE, PYTHON_SHA256,
                      f"https://www.python.org/ftp/python/{PYTHON}/{PYTHON_ARCHIVE}")
    runtime.mkdir(parents=True, exist_ok=True)
    with ZipFile(python) as archive:
        archive.extractall(runtime)
    (runtime / "python312._pth").write_text("python312.zip\n.\nLib/site-packages\nimport site\n", encoding="ascii")
    wheels = args.download_dir / "wheels"
    requirements = ROOT / "packaging" / "windows-requirements.txt"
    flags = ["--only-binary=:all:", "--no-deps", "--platform", "win_amd64", "--implementation", "cp",
             "--python-version", "3.12", "--abi", "cp312", "--require-hashes", "-r", str(requirements)]
    pip = [sys.executable, "-m", "pip", "--disable-pip-version-check"]
    if not args.cached:
        subprocess.run([*pip, "download", "--dest", str(wheels), *flags], check=True)
    subprocess.run([*pip, "install", "--target", str(runtime / "Lib" / "site-packages"), "--no-compile",
                    "--no-index", "--find-links", str(wheels), *flags], check=True)
    check_windows_exe(runtime / "python.exe")


def embed_runtime(executable, runtime, payload):
    with payload.open("wb") as stream, gzip.GzipFile(
        fileobj=stream, filename="", mode="wb", compresslevel=5, mtime=0
    ) as compressed:
        with tarfile.open(fileobj=compressed, mode="w") as archive:
            for file in sorted(runtime.rglob("*")):
                if file.is_file():
                    info = archive.gettarinfo(str(file), file.relative_to(runtime).as_posix())
                    info.mtime = 0
                    info.uid = info.gid = 0
                    info.uname = info.gname = ""
                    with file.open("rb") as data:
                        archive.addfile(info, data)
    footer = struct.pack("<Q32s8s", payload.stat().st_size, bytes.fromhex(sha256(payload)), PYTHON_PAYLOAD_TAG)
    with executable.open("ab") as output, payload.open("rb") as source:
        shutil.copyfileobj(source, output, length=1024 * 1024)
        output.write(footer)


def stage_application(destination):
    folder = destination / "resources" / "app"
    folder.mkdir()
    for name in ("src", "web/map"):
        shutil.copytree(ROOT / name, folder / name, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
    (folder / "desktop").mkdir()
    shutil.copyfile(ROOT / "desktop" / "worker.py", folder / "desktop" / "worker.py")
    (folder / "data").mkdir()
    for name in FEATURES:
        shutil.copyfile(ROOT / "data" / name, folder / "data" / name)
    shutil.copyfile(ROOT / "LICENSE", folder / "LICENSE")
    shutil.copyfile(ROOT / "packaging" / "WINDOWS.md", destination / "README.zh-CN.md")


def verify_application(install, stage, archive, full):
    profile = stage / "test-settings"
    report = stage / "test-result.txt"
    launcher = [str(install / f"{PRODUCT}.exe"), "--smoke-test"]

    def smoke(level, viewport):
        report.unlink(missing_ok=True)
        env = {**os.environ, "PLANETS_DEV_USER_DATA": str(profile),
               "PLANETS_TEST_REPORT": str(report), "PLANETS_TEST_DATA_LEVEL": level,
               "PLANETS_TEST_VIEWPORT": viewport}
        try:
            result = subprocess.run(launcher, timeout=300, env=env)
        except subprocess.TimeoutExpired as error:
            raise RuntimeError(f"WebView2 自检超时（{level}，{viewport}）") from error
        summary = report.read_text(encoding="utf-8") if report.is_file() else "未收到 WebView2 自检报告"
        if result.returncode or not summary.startswith("PlanetPhase WebView2 smoke test passed"):
            raise RuntimeError(summary)
        print(summary, flush=True)

    smoke("full" if full else "base", "1920x1080")
    if not full and archive:
        smoke("base", "1536x864")
        portable = install / DATA_ARCHIVE
        shutil.copyfile(archive, portable)
        try:
            smoke("portable", "1536x864")
            smoke("portable", "1024x720")
        finally:
            portable.unlink()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "dist")
    parser.add_argument("--download-dir", type=Path, default=ROOT / ".cache" / "desktop-build")
    parser.add_argument("--ephemeris", type=Path, help="use this verified local DE440s kernel")
    parser.add_argument("--data-archive", type=Path, help="use a generated offline data ZIP for bundling or testing")
    parser.add_argument("--launcher", type=Path, help="use a prebuilt Windows x64 Tauri executable")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--data-only", action="store_true", help="create the reusable data ZIP only")
    mode.add_argument("--full", action="store_true", help="bundle the higher-resolution data in the application ZIP")
    parser.add_argument("--cached", action="store_true", help="use Windows wheels already in --download-dir")
    args = parser.parse_args()
    args.output = args.output.resolve()
    args.download_dir = args.download_dir.resolve()
    args.output.mkdir(parents=True, exist_ok=True)
    args.download_dir.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix="planets-windows-", dir=args.output) as directory:
        stage = Path(directory).resolve()
        if args.data_only:
            stage_data(stage, args)
            package_tree(stage, args.output / DATA_ARCHIVE)
            return
        install = stage / PRODUCT
        install.mkdir()
        stage_launcher(install, args)
        offline = install / "resources" / "offline"
        if args.full:
            stage_data(offline, args)
        else:
            source = stage / "map-source"
            stage_data(source, args)
            stage_basemaps(source, offline)
        runtime = stage / "python"
        stage_runtime(runtime, args)
        embed_runtime(install / f"{PRODUCT}.exe", runtime, stage / "python.tar.gz")
        stage_application(install)
        if sys.platform == "win32":
            verify_application(install, stage, args.data_archive, args.full)
        package_tree(install, args.output / (FULL_ARCHIVE if args.full else APP_ARCHIVE), PRODUCT)


if __name__ == "__main__":
    main()
