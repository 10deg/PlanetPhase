from __future__ import annotations

import math
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from venuslib import render, textures  # noqa: E402


def _texture(width=256, height=128):
    """A smooth, bright texture so the illumination test is about lighting."""
    x = np.linspace(0, 255, width, dtype=np.float32)
    y = np.linspace(40, 220, height, dtype=np.float32)
    red = np.tile(x[None, :], (height, 1))
    green = np.tile(y[:, None], (1, width))
    blue = np.full((height, width), 150.0, dtype=np.float32)
    return np.dstack([red, green, blue]).astype(np.uint8)


def _report(phase_deg: float):
    angle = math.radians(phase_deg)
    sun = [math.cos(angle), math.sin(angle), 0.0]
    return {
        "body_axes": [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
        "screen": {"right": [0, 1, 0], "up": [0, 0, 1], "view": [1, 0, 0]},
        "sun": sun,
        "subsolar": {"lon": 0, "lat": 0},
        "view": [1, 0, 0],
    }


def test_disk_alpha_and_edges():
    rgba = render.render_disk(_report(0.0), _texture(), width=200)
    assert rgba.shape == (200, 200, 4)
    assert rgba[100, 100, 3] == 255
    assert rgba[0, 0, 3] == 0
    assert rgba[0, 100, 3] == 0
    # The disk radius is 92% of the square.
    assert rgba[5, 100, 3] == 0
    assert rgba[20, 100, 3] > 0


def test_phase_controls_the_lit_fraction():
    texture = _texture()
    for phase, expected in ((0.0, 1.0), (60.0, 0.75), (90.0, 0.5), (150.0, 0.067)):
        rgba = render.render_disk(_report(phase), texture, width=240)
        rgb = rgba[..., :3].astype(np.float32)
        alpha = rgba[..., 3] > 8
        bright = rgb.mean(axis=2) > 8
        fraction = (bright & alpha).sum() / alpha.sum()
        assert fraction == pytest.approx(expected, abs=0.08), phase


def test_new_phase_is_dark_but_the_disk_keeps_its_alpha():
    rgba = render.render_disk(_report(180.0), _texture(), width=160)
    center = rgba[80, 80]
    assert center[3] == 255
    assert center[:3].mean() < 12
    # The limb is still fully opaque, so labels can still be hit-tested.
    assert rgba[80, 3, 3] == 0  # outside the 0.92 disk


def test_render_size_is_clamped():
    small = render.render_disk(_report(0.0), _texture(), width=10)
    assert small.shape[:2] == (64, 64)
    big = render.render_disk(_report(0.0), _texture(), width=4000)
    assert big.shape[:2] == (1600, 1600)


def test_elevation_tint_handles_nodata_and_extremes():
    values = np.array([[-32768.0, -3000.0], [0.0, 11500.0],
                       [np.nan, 4000.0]], dtype=np.float32)
    tint = textures.elevation_tint(values)
    assert tint.shape == (3, 2, 3)
    assert tint.dtype == np.uint8
    assert tint[0, 0].mean() > 0  # no black scratch for nodata
    assert not np.isnan(tint).any()
    assert tint[1, 1].mean() > tint[0, 0].mean()


def test_ambient_brightens_the_unlit_hemisphere():
    dark = render.render_disk(_report(180.0), _texture(), width=160)
    dim = dark[80, 80, :3].mean()
    bright = render.render_disk(_report(180.0), _texture(), width=160, ambient=0.24)
    assert bright[80, 80, :3].mean() > dim + 20
    assert bright[80, 80, 3] == 255
    # Ambient 0 is allowed and still keeps the disk opaque.
    black = render.render_disk(_report(180.0), _texture(), width=160, ambient=0.0)
    assert black[80, 80, 3] == 255


def test_brightness_scales_the_texture():
    normal = render.render_disk(_report(0.0), _texture(), width=160)
    bright = render.render_disk(_report(0.0), _texture(), width=160, brightness=1.6)
    dark = render.render_disk(_report(0.0), _texture(), width=160, brightness=0.4)
    assert bright[80, 80, :3].mean() > normal[80, 80, :3].mean()
    assert dark[80, 80, :3].mean() < normal[80, 80, :3].mean()
    assert bright[80, 80, 3] == 255


def test_png_output_has_a_png_header():
    png = render.render_png(_report(60.0), _texture(), width=180)
    assert png.startswith(b"\x89PNG\r\n\x1a\n")
    assert len(png) > 1000
