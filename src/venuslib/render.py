"""Software renderer for the Venus phase disk.

The disk is an orthographic view of a sphere: texture lookup by body-fixed
longitude/latitude, Lambertian illumination by the Sun direction, and a smooth
one-pixel limb.  There is deliberately no relief shading -- the source
topography is used for the hypsometric alternate texture and point elevation,
not for lighting the surface.
"""

from __future__ import annotations

import io
import math
from typing import Any, Dict, Optional

import numpy as np
from PIL import Image

__all__ = ["render_disk", "render_png", "disk_radius_fraction"]

#: The disk occupies 92% of the square frame.
disk_radius_fraction = 0.46


def _sample(texture: np.ndarray, lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
    height, width = texture.shape[:2]
    u = ((lon + 180.0) / 360.0 * width - 0.5) % width
    v = np.clip((90.0 - lat) / 180.0 * height - 0.5, 0.0, height - 1.0)
    x0 = np.floor(u).astype(np.int32)
    y0 = np.floor(v).astype(np.int32)
    x1 = (x0 + 1) % width
    y1 = np.minimum(y0 + 1, height - 1)
    fx = (u - x0).astype(np.float32)
    fy = (v - y0).astype(np.float32)
    top = (texture[y0, x0].astype(np.float32) * (1.0 - fx)[..., None]
           + texture[y0, x1].astype(np.float32) * fx[..., None])
    bottom = (texture[y1, x0].astype(np.float32) * (1.0 - fx)[..., None]
              + texture[y1, x1].astype(np.float32) * fx[..., None])
    return top * (1.0 - fy)[..., None] + bottom * fy[..., None]


def render_disk(report: Dict[str, Any], texture: np.ndarray, width: int = 1000,
                *, ambient: float = 0.012,
                brightness: float = 1.0) -> np.ndarray:
    """Render one RGBA disk at ``width`` x ``width`` pixels.

    ``ambient`` raises the unlit hemisphere (a viewing aid, not a physical
    earthshine model); 0 leaves it black apart from the limb haze.
    """
    width = max(64, min(1600, int(width)))
    ambient = max(0.0, min(0.5, float(ambient)))
    brightness = max(0.2, min(2.0, float(brightness)))
    height = width
    radius = width * disk_radius_fraction
    screen = report["screen"]
    right = np.asarray(screen["right"], dtype=np.float32)
    up = np.asarray(screen["up"], dtype=np.float32)
    view = np.asarray(screen["view"], dtype=np.float32)
    sun = np.asarray(report["sun"], dtype=np.float32)
    axes = np.asarray(report["body_axes"], dtype=np.float32)
    bx, by, bz = axes[0], axes[1], axes[2]

    xs = ((np.arange(width, dtype=np.float32) + 0.5) - width * 0.5) / radius
    ys = ((np.arange(height, dtype=np.float32) + 0.5) - height * 0.5) / radius
    xx = xs[None, :]
    yy = ys[:, None]
    rho2 = xx * xx + yy * yy
    inside = rho2 <= 1.0
    z = np.sqrt(np.clip(1.0 - rho2, 0.0, 1.0)).astype(np.float32)

    # ICRF direction of every disk pixel, then body-fixed longitude/latitude.
    rx = xx * right[0] - yy * up[0] + z * view[0]
    ry = xx * right[1] - yy * up[1] + z * view[1]
    rz = xx * right[2] - yy * up[2] + z * view[2]
    bfx = rx * bx[0] + ry * bx[1] + rz * bx[2]
    bfy = rx * by[0] + ry * by[1] + rz * by[2]
    bfz = rx * bz[0] + ry * bz[1] + rz * bz[2]
    lon = np.degrees(np.arctan2(bfy, bfx))
    lat = np.degrees(np.arcsin(np.clip(bfz, -1.0, 1.0)))
    color = _sample(texture, lon, lat)

    # Lambertian terminator; the small offset keeps the limb from going pure
    # black and the exponent is a light Venus-cloud lift, not terrain shading.
    cosine = rx * sun[0] + ry * sun[1] + rz * sun[2]
    lit = np.clip((cosine + 0.012) / 1.012, 0.0, 1.0) ** 0.86
    shade = ambient + (1.0 - ambient) * lit

    # A thin atmospheric rim on the lit limb.
    rim = np.clip((0.10 - z) / 0.10, 0.0, 1.0) ** 2
    edge = (rim * (0.05 + 0.22 * lit))[..., None]
    haze = np.asarray([255.0, 232.0, 205.0], dtype=np.float32)
    rgb = color * (shade * brightness)[..., None]
    rgb = rgb * (1.0 - edge) + haze * edge

    alpha = np.clip((1.0 - np.sqrt(rho2)) * radius + 0.5, 0.0, 1.0)
    alpha = np.where(inside, alpha, 0.0)
    rgba = np.empty((height, width, 4), dtype=np.uint8)
    rgba[..., :3] = np.clip(rgb, 0.0, 255.0).astype(np.uint8)
    rgba[..., 3] = (alpha * 255.0 + 0.5).astype(np.uint8)
    rgba[~inside, :3] = 0
    return rgba


def render_png(report: Dict[str, Any], texture: np.ndarray, width: int = 1000,
               *, ambient: float = 0.012, brightness: float = 1.0) -> bytes:
    array = render_disk(report, texture, width=width, ambient=ambient,
                        brightness=brightness)
    image = Image.fromarray(array)
    buffer = io.BytesIO()
    image.save(buffer, format="PNG", optimize=True)
    return buffer.getvalue()
