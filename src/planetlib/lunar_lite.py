"""Serve the continuous SLDEM / LOLA atlas from LunarMap Lite."""

import struct
from pathlib import Path
from zipfile import BadZipFile, ZIP_STORED, ZipFile


ATLAS = "SLDEM-500m-Q80.lmap"
LITE_MAPS = (ATLAS,)


def _offsets(values, start, end, count):
    if (len(values) != count + 1 or values[0] != start or values[-1] != end
            or any(type(n) is not int for n in values)
            or any(not 12 <= b - a <= 4_194_304 for a, b in zip(values, values[1:]))):
        raise ValueError("月图瓦片索引无效")
    return values


def _atlas(path):
    levels = []
    with path.open("rb") as raw, ZipFile(raw) as archive:
        for z in range(6):
            entry = archive.getinfo(f"z{z}.atlas")
            if entry.compress_type != ZIP_STORED or entry.compress_size != entry.file_size:
                raise ValueError("需要原版 LunarMap Lite 全月图包")
            with archive.open(entry) as handle:
                # The ZIP header has been consumed. Stored entries can be
                # indexed directly, avoiding a linear ZIP seek for each tile.
                base = raw.tell()
                magic, cols, rows, pixels = struct.unpack("<4sIII", handle.read(16))
                if (magic, cols, rows, pixels) != (b"LMN1", 2 << z, 1 << z, 341 if z == 5 else 256):
                    raise ValueError("全月图网格与 500 m 版本不符")
                count = cols * rows
                ptrs = struct.unpack(f"<{count + 1}Q", handle.read(8 * (count + 1)))
                _offsets(ptrs, handle.tell(), entry.file_size, count)
                levels.append((cols, rows, [base + n for n in ptrs]))
    return levels


class LunarLite:
    """Small immutable indices. Each HTTP request owns its own file handle."""

    def __init__(self, directory: Path):
        self.path = directory / ATLAS
        self.levels = {"lunar": _atlas(self.path)}

    @classmethod
    def find(cls, *directories):
        for directory in directories:
            if directory and (directory / ATLAS).is_file():
                try:
                    return cls(directory)
                except (OSError, BadZipFile, ValueError, RuntimeError, TypeError, KeyError, IndexError, struct.error):
                    # The separate phase layer remains usable with a damaged optional set.
                    continue
        return None

    def textures(self):
        name = "LunarMap Lite · SLDEM / LOLA 全月晕渲"
        stat = self.path.stat()
        levels = self.levels["lunar"]
        info = {"available": True, "format": "avif", "tile_size": 341, "max_zoom": len(levels) - 1,
                "tile_count": sum(x * y for x, y, _ in levels), "built_at": str(stat.st_mtime_ns),
                "size_bytes": stat.st_size, "source": name}
        return {"lunar": {"cache": info, "color": {"name": name, "resolution_m": 500},
                          "color_fallback": None}}

    def tile(self, key, z, x, y):
        if key not in self.levels or not 0 <= z < 6:
            return None
        cols, rows, indices = self.levels[key][z]
        if not (0 <= x < cols and 0 <= y < rows):
            return None
        i = y * cols + x
        start, end = indices[i:i + 2]
        with self.path.open("rb") as file:
            file.seek(start)
            data = file.read(end - start)
        if len(data) != end - start or data[4:12] != b"ftypavif":
            raise ValueError("月图瓦片损坏")
        return data
