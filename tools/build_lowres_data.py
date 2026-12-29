"""Generate separate PlanetPhase data packs, leaving full-resolution caches untouched."""
from __future__ import annotations

import argparse
from contextlib import closing
import json
from pathlib import Path
import shutil
import sqlite3
import sys
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
from planetlib.lite import lite_dem, lite_tiles
from planetlib.catalog import JUPITER_TEXTURE, SCHEMATIC_TEXTURES, TEXTURES
from planetlib.lunar_lite import LITE_MAPS, LunarLite
from planetlib.offline import VENUS_FILL, sha256


# Maximum WebP tile level, DEM width, WebP quality. All heights stay in metres.
GRIDS = {"moon-phase": (3, 4096, 86), "mercury": (0, 1024, 80),
         "venus": (1, 2048, 80), "mars": (1, 2048, 80)}
NOTES = {
    "moon-phase": "LROC 彩色反照率 + LOLA 高程，按太阳方向计算月相、坡面光照和阴影。",
    "moon-map": "LunarMap Lite 原版全月晕渲 21824 × 10912。"
                "SLDEM2015 / LOLA，NASA、GSFC、MIT、JAXA。仅用于静态地图。",
    "mercury": "MESSENGER MDIS 彩色、增强色、地形合成与 USGS 高程。BDR 用于填补影像缺测。",
    "venus": "Magellan 雷达着色、地形合成、GTDR 实测及补缺高程、PDS TOPO。仅表示地表，云层另行模拟。",
    "mars": "Viking MDIM 2.1 彩色、地形合成与 HRSC/MOLA 高程。HRSC © ESA/DLR/FU Berlin，"
            "CC BY-SA 3.0 IGO，MOLA 为 CC0。已降采样。",
    "jupiter": "Cassini PIA07782 历史云图，NASA/JPL/Space Science Institute。保留 3601 × 1801。",
    "saturn": "沿用 PlanetPhase 的示意云带。环和投影阴影仍实时绘制。无实测云图或高程。",
    "uranus": "沿用 PlanetPhase 的天王星示意底色，受光实时计算。无实测云图或高程。",
    "neptune": "沿用 PlanetPhase 的海王星示意底色，受光实时计算。无实测云图或高程。",
}


def build_grids(group, root, target):
    zoom, width, quality = GRIDS[group]
    body = group.split("-")[0]
    for variant in ("", *TEXTURES[body]):
        name = body + ("_" + variant if variant else "") + "_tiles.sqlite"
        source = root / "cache" / name
        with closing(sqlite3.connect(source.resolve().as_uri() + "?mode=ro", uri=True)) as db:
            if int(dict(db.execute("SELECT key,value FROM metadata"))["max_zoom"]) < zoom:
                raise ValueError(f"{name} 缺少 z{zoom}")
        lite_tiles(source, target / name, zoom, quality)
        # The HD databases may contain build-machine paths in nested fingerprints.
        with closing(sqlite3.connect(target / name)) as db, db:
            db.execute("DELETE FROM metadata WHERE key LIKE '%fingerprint%'")
    for suffix in (["", "_filled"] if body == "venus" else [""]):
        high = f"{body}_dem_high{suffix}.png"
        low = f"{body}_dem_low{suffix}.png"
        source = root / "cache" / high
        with Image.open(source) as image:
            if image.size != (4096, 2048):
                raise ValueError(f"{high} 需要 4096 × 2048 网格")
        if width == 4096:
            shutil.copyfile(source, target / high)
        else:
            lite_dem(source, target / (low if width == 1024 else high), width)
        if width > 1024:
            with Image.open(root / "cache" / low) as image:
                if image.size != (1024, 512):
                    raise ValueError(f"{low} 需要 1024 × 512 网格")
            shutil.copyfile(root / "cache" / low, target / low)
    if body == "venus":
        shutil.copyfile(root / VENUS_FILL, target / Path(VENUS_FILL).name)


def schematic(body, target):
    # Export the existing sky renderer's base colours, never a fictitious DEM.
    if body == "saturn":
        width = 2048
        lat = np.sin((.5 - (np.arange(width // 2) + .5) / (width // 2)) * np.pi)
        lat /= np.sqrt(1 + ((60268 / 54364)**2 - 1) * lat**2)
        gain = 1.07 - .15 * lat**2 + .033 * np.cos(22 * lat) + .014 * np.sin(55 * lat)
        rgb = np.clip(np.rint(gain[:, None] * [239, 210, 158]), 0, 255).astype(np.uint8)
        image = Image.fromarray(np.repeat(rgb[:, None, :], width, axis=1))
    else:
        image = Image.new("RGB", (256, 128), {"uranus": "#98d9de", "neptune": "#89acff"}[body])
    image.save(target / SCHEMATIC_TEXTURES[body], optimize=True)


def generate(group, target, root, lunar):
    if group in GRIDS:
        build_grids(group, root, target)
    elif group == "moon-map":
        for name in LITE_MAPS:
            shutil.copyfile(lunar / name, target / name)
        reader = LunarLite(target)
        for key, levels in reader.levels.items():
            for z, (cols, rows, _) in enumerate(levels):
                reader.tile(key, z, 0, 0)
                reader.tile(key, z, cols - 1, rows - 1)
    elif group == "jupiter":
        candidates = (root / "kernels" / "PIA07782.jpg", root / "cache" / JUPITER_TEXTURE,
                      root / "web/map" / JUPITER_TEXTURE)
        with Image.open(next((p for p in candidates if p.exists()), candidates[0])) as image:
            if image.size != (3601, 1801):
                raise ValueError("木星需要原尺寸 PIA07782.jpg")
            image.save(target / JUPITER_TEXTURE, quality=78, optimize=True)
    else:
        schematic(group, target)


def build(groups, output, root, lunar):
    if (output / "MapData").resolve() in ((root / "cache").resolve(), (root / "kernels").resolve()):
        raise ValueError("请使用独立的输出目录")
    output.mkdir(parents=True, exist_ok=True)
    destination = output / "MapData"
    destination.mkdir(exist_ok=True)
    with TemporaryDirectory(dir=output) as folder:
        stage = Path(folder)
        for group in groups:
            target = stage / group
            target.mkdir()
            generate(group, target, root, lunar)
            files = sorted(target.iterdir())
            info = {"body": group.split("-")[0], "group": group, "description": NOTES[group],
                    "files": {f.name: {"bytes": f.stat().st_size, "sha256": sha256(f)} for f in files}}
            if group in GRIDS:
                z, width, q = GRIDS[group]
                info.update(texture=[1024 << z, 512 << z], webp_quality=q,
                            dem=[width, width // 2], elevation_step_m=1)
            elif group == "moon-map":
                info.update(atlas=[21824, 10912], format="avif", static_only=True)
            else:
                with Image.open(files[0]) as texture:
                    info.update(texture=list(texture.size), format=texture.format.lower(),
                                schematic=group in SCHEMATIC_TEXTURES, dem=None)
            archive = stage / f"{group}.zip"
            with ZipFile(archive, "w", ZIP_DEFLATED, compresslevel=5) as bundle:
                for file in files:
                    bundle.write(file, "MapData/" + file.name)
                bundle.writestr(group + ".json", json.dumps(info, ensure_ascii=False, indent=2))
                if group == "moon-map":
                    for path in [lunar.parent.parent / "LICENSE", lunar.parent / "src/ACKNOWLEDGEMENTS.md"]:
                        if path.is_file():
                            bundle.write(path, "LunarMap-Lite/" + path.name)
            with ZipFile(archive) as bundle:
                if bundle.testzip():
                    raise ValueError(f"{group} ZIP 校验失败")
            print(f"{archive.name}  {archive.stat().st_size / 2**20:.3f} MiB", flush=True)
        # Publish only completed sets. Other bodies already in this directory stay untouched.
        for group in groups:
            for file in (stage / group).iterdir():
                file.replace(destination / file.name)
            (stage / f"{group}.zip").replace(output / f"{group}.zip")
        archives = [output / f"{name}.zip" for name in NOTES if (output / f"{name}.zip").is_file()]
        (output / "SHA256SUMS").write_text("".join(f"{sha256(p)}  {p.name}\n" for p in archives))
        shutil.copyfile(ROOT / "data/LOW_RESOLUTION.md", output / "PlanetPhase-LowRes.md")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("groups", metavar="GROUP", nargs="*", help=", ".join(NOTES))
    parser.add_argument("--lunar-lite", type=Path, default=ROOT.parent / "LunarMap_sta-lite/Lite/kernels")
    parser.add_argument("--output", type=Path, default=ROOT / "dist/lowres")
    args = parser.parse_args()
    if set(args.groups) - NOTES.keys():
        parser.error("可选数据包为 " + ", ".join(NOTES))
    build(list(dict.fromkeys(args.groups)) or list(NOTES), args.output, ROOT, args.lunar_lite)
