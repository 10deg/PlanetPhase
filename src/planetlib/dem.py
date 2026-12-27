"""Build and query the equirectangular elevation grids shared by the atlas."""

import math

import numpy as np
from PIL import Image
from marslib.raster import TiffRaster


class LunarDEM(TiffRaster):
    """CGI Moon Kit LDEM is centred on 0° and stores float heights in km."""

    def read_row(self, row):
        samples = super().read_row(row)
        if self.sample_format != 3:
            raise ValueError("CGI Moon Kit 的 ldem_64.tif 需为浮点千米高程")
        return samples * 1000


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

    def profile(self, start, end, radius_km, *, circle_km=None):
        """Great-circle transect or concentric ring means on the displayed DEM."""
        def vector(point):
            lon, lat = np.deg2rad(point)
            return np.array([math.cos(lon) * math.cos(lat), math.sin(lon) * math.cos(lat),
                             math.sin(lat)])

        center = vector(start)
        if circle_km is None:
            target = vector(end)
            cosine = np.dot(center, target)
            tangent = target - cosine * center
            sine = np.linalg.norm(tangent)
            if sine < 1e-12:
                raise ValueError("请选取两个不同且不对跖的测量点")
            arc = math.atan2(sine, cosine)
            distance = np.linspace(0, arc * radius_km, 192)
            directions = (tangent / sine)[None, :]
        else:
            east = np.cross([0, 0, 1], center)
            norm = np.linalg.norm(east)
            east = east / norm if norm > 1e-10 else np.array([1., 0., 0.])
            north = np.cross(center, east)
            angles = np.linspace(0, math.tau, 72, endpoint=False)[:, None]
            directions = np.cos(angles) * north + np.sin(angles) * east
            distance = np.linspace(0, circle_km, 160)
        turn = distance[:, None, None] / radius_km
        points = np.cos(turn) * center + np.sin(turn) * directions
        lon = np.arctan2(points[..., 1], points[..., 0])
        lat = np.arcsin(np.clip(points[..., 2], -1, 1))
        cols = ((lon / math.tau + .5) * self.width).astype(int) % self.width
        rows = np.minimum(self.height - 1, ((.5 - lat / math.pi) * self.height).astype(int))
        raw = self.values[rows, cols]
        # Missing pixels are neither sea level nor part of a ring's mean.
        values = np.ma.masked_equal(raw.astype(float), 0)
        heights = (values.mean(axis=1) - 32768) / 1000
        if heights.count() < 2:
            raise ValueError("测量区域高程缺测")
        return {
            "kind": "circle" if circle_km is not None else "line",
            "distance_km": distance.round(6).tolist(),
            "heights_km": heights.round(5).tolist(),
            "min_km": float(heights.min()), "max_km": float(heights.max()),
            "estimated": bool(self.estimated[rows, cols].any()),
            "resolution_m": self.resolution_m,
        }
