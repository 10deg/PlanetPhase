"""Create the portable Windows x64 atlas, including its offline datasets."""

from __future__ import annotations

import argparse
from contextlib import closing
import hashlib
import os
from pathlib import Path
import shutil
import sqlite3
import struct
import subprocess
import sys
from tempfile import TemporaryDirectory
from urllib.request import urlopen
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
from planetlib.catalog import DEM_WIDTHS, PLANETS, dem_texture_path

ELECTRON = "45.6.0"
ELECTRON_ARCHIVE = f"electron-v{ELECTRON}-win32-x64.zip"
ELECTRON_SHA256 = "db3d574a51ccedc5b113002b364a9f5d89def2764dc42f9c3bbcf4fb49759ce9"
PYTHON = "3.12.10"
PYTHON_ARCHIVE = f"python-{PYTHON}-embed-amd64.zip"
PYTHON_SHA256 = "4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3"
SPK_SHA256 = "c1c7feeab882263fc493a9d5a5b2ddd71b54826cdf65d8d17a76126b260a49f2"
SPK = "kernels/de440s.bsp"
VENUS_FILL = "kernels/Venus_PDS_Topo.dat"
FEATURES = [f"{key}_features.json" for key in PLANETS] + ["landmarks.json"]
DATA_ARCHIVE = "Planets-offline-data.zip"


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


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


def data_files():
    files = [SPK, VENUS_FILL]
    for key in PLANETS:
        files.append(f"cache/{key}_tiles.sqlite")
        for level in DEM_WIDTHS:
            files.append(dem_texture_path(Path("cache"), key, level).as_posix())
            if key == "venus":
                files.append(dem_texture_path(Path("cache"), key, level, True).as_posix())
    return files


def stage_data(destination, args):
    names = data_files()
    if args.data_archive:
        with ZipFile(args.data_archive) as source:
            if sorted(source.namelist()) != sorted(names):
                raise ValueError("离线数据压缩包内容与打包清单不符")
            for name in names:
                target = destination / name
                target.parent.mkdir(parents=True, exist_ok=True)
                with source.open(name) as data, target.open("wb") as output:
                    shutil.copyfileobj(data, output, length=1024 * 1024)
    else:
        kernel = args.ephemeris or ROOT / SPK
        if not kernel.is_file() and args.ephemeris is None:
            kernel = download(args.download_dir, "de440s.bsp", SPK_SHA256,
                              "https://naif.jpl.nasa.gov/pub/naif/generic_kernels/spk/planets/de440s.bsp")
        for name in names:
            source = kernel if name == SPK else ROOT / name
            if not source.is_file():
                raise FileNotFoundError(f"缺少 {source}，请先生成离线地图缓存")
            target = destination / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, target)
    if sha256(destination / SPK) != SPK_SHA256:
        raise ValueError("内置 de440s.bsp 的 SHA-256 不匹配")
    if (destination / VENUS_FILL).stat().st_size != 524160:
        raise ValueError("金星 PDS 补缺文件不完整")
    for key in PLANETS:
        path = destination / "cache" / f"{key}_tiles.sqlite"
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
            zoom = int(db.execute("SELECT value FROM metadata WHERE key = 'max_zoom'").fetchone()[0])
            if zoom != PLANETS[key].tile_zoom or db.execute("SELECT 1 FROM tiles WHERE z=0 LIMIT 1").fetchone() is None:
                raise ValueError(f"{key} 的瓦片层级不完整")
        for level, width in DEM_WIDTHS.items():
            for fill in ((False, True) if key == "venus" else (False,)):
                path = dem_texture_path(destination / "cache", key, level, fill)
                with path.open("rb") as handle:
                    header = handle.read(24)
                expected = b"\x89PNG\r\n\x1a\n" + struct.pack(">I4sII", 13, b"IHDR", width, width // 2)
                if header != expected:
                    raise ValueError(f"{path.name} 的高程格式或尺寸无效")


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


def stage_runtime(destination, args):
    electron = download(args.download_dir, ELECTRON_ARCHIVE, ELECTRON_SHA256,
                        f"https://github.com/electron/electron/releases/download/v{ELECTRON}/{ELECTRON_ARCHIVE}",
                        f"https://cdn.npmmirror.com/binaries/electron/v{ELECTRON}/{ELECTRON_ARCHIVE}")
    python = download(args.download_dir, PYTHON_ARCHIVE, PYTHON_SHA256,
                      f"https://www.python.org/ftp/python/{PYTHON}/{PYTHON_ARCHIVE}")
    with ZipFile(electron) as archive:
        archive.extractall(destination)
    (destination / "electron.exe").rename(destination / "Planets.exe")
    (destination / "resources" / "default_app.asar").unlink(missing_ok=True)
    runtime = destination / "resources" / "python"
    runtime.mkdir()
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
    check_windows_exe(destination / "Planets.exe")
    check_windows_exe(runtime / "python.exe")


def stage_application(destination):
    folder = destination / "resources" / "app"
    folder.mkdir()
    for name in ("desktop", "src", "web/map"):
        shutil.copytree(ROOT / name, folder / name, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
    (folder / "data").mkdir()
    for name in FEATURES:
        shutil.copyfile(ROOT / "data" / name, folder / "data" / name)
    for name in ("package.json", "LICENSE"):
        shutil.copyfile(ROOT / name, folder / name)
    shutil.copyfile(ROOT / "packaging" / "WINDOWS.md", destination / "README.zh-CN.md")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "dist")
    parser.add_argument("--download-dir", type=Path, default=ROOT / ".cache" / "desktop-build")
    parser.add_argument("--ephemeris", type=Path, help="use this verified local DE440s kernel")
    parser.add_argument("--data-archive", type=Path, help="use a generated offline data ZIP")
    parser.add_argument("--data-only", action="store_true", help="create the reusable data ZIP only")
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
        install = stage / "Planets"
        install.mkdir()
        stage_runtime(install, args)
        stage_application(install)
        stage_data(install / "resources" / "offline", args)
        if sys.platform == "win32":
            subprocess.run([str(install / "Planets.exe"), "--smoke-test"], check=True, timeout=90,
                           env={**os.environ, "PLANETS_DEV_USER_DATA": str(stage / "test-settings")})
        package_tree(install, args.output / "Planets-windows-x64.zip", "Planets")


if __name__ == "__main__":
    main()
