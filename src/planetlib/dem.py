"""Build and query the equirectangular elevation grids shared by the atlas."""

import math

import numpy as np
from PIL import Image


def check_global_dem(source):
    geo = source.geo
    if source.samples != 1:
        raise ValueError("请选用单波段 GeoTIFF 高程文件")
    if (not geo.explicit or abs(geo.north - 90) > 0.1
            or abs(geo.scale_x * source.width - 360) > 0.1
            or abs(geo.scale_y * source.height - 180) > 0.1):
        raise ValueError("高程需为北向上、东经为正的全球等距圆柱 GeoTIFF，像元值单位为米")


def pack_dem(source, file, width, fallback=None):
    """Write metres as signed 16-bit samples in PNG R/G; zero is missing data."""
    height = width // 2
    longitude = -180 + (np.arange(width) + .5) * 360 / width
    latitude = 90 - (np.arange(height) + .5) * 180 / height
    cols = np.rint((longitude - source.geo.west) / source.geo.scale_x - .5).astype(int) % source.width
    rows = np.rint((source.geo.north - latitude) / source.geo.scale_y - .5).astype(int)
    pixels = np.zeros((height, width, 3), dtype=np.uint8)
    filled = 0
    measured = 0
    for j, row in enumerate(rows):
        values = source.read_row(row)[cols] if 0 <= row < source.height else np.full(width, np.nan)
        valid = np.isfinite(values) & (values >= -32767) & (values <= 32767)
        if source.nodata is not None:
            valid &= values != source.nodata
        measured += int(valid.sum())
        packed = np.zeros(width, dtype=np.uint16)
        packed[valid] = np.rint(values[valid]).astype(np.int32) + 32768
        if fallback is not None and not valid.all():
            missing = ~valid
            packed[missing] = np.rint(fallback.sample(longitude[missing], latitude[j])).astype(np.int32) + 32768
            pixels[j, missing, 2] = 1
            filled += int(missing.sum())
        pixels[j, :, 0] = packed >> 8
        pixels[j, :, 1] = packed & 255
    if not measured:
        raise ValueError("高程文件在显示栅格上没有可用的米制高程样本")
    Image.fromarray(pixels).save(file, format="PNG")
    return filled


class PackedDEM:
    """Read the same signed-metre grid used by the desktop renderer."""

    def __init__(self, path, radius_km):
        with Image.open(path) as image:
            pixels = np.asarray(image.convert("RGB"))
        self.height, self.width = pixels.shape[:2]
        self.values = (pixels[..., 0].astype(np.uint16) << 8) + pixels[..., 1]
        self.estimated = pixels[..., 2] == 1
        self.resolution_m = math.tau * radius_km * 1000 / self.width

    def elevation(self, lon, lat, radius):
        x = int((lon + 180) % 360 / 360 * self.width)
        y = min(self.height - 1, int((90 - lat) / 180 * self.height))
        cols = np.arange(x - radius, x + radius + 1) % self.width
        rows = np.arange(max(0, y - radius), min(self.height, y + radius + 1))
        indices = np.ix_(rows, cols)
        raw = self.values[indices]
        present = raw != 0
        if not present.any():
            return None
        values = raw[present].astype(np.int32) - 32768
        result = {"elevation_m": round(float(values.mean()), 1), "minimum_m": int(values.min()),
                  "maximum_m": int(values.max()), "samples": int(values.size), "radius_px": radius,
                  "resolution_m": round(self.resolution_m, 1)}
        if self.estimated[indices][present].any():
            result["source"] = "补缺高程"
        return result
