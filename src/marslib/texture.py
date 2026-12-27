"""Match overlapping, north-up global mosaics before building the tile pyramid."""

from __future__ import annotations

import numpy as np
from PIL import Image, ImageFilter


# Windows overlap by half in both axes. Keep memory bounded to a pair of
# latitude strips and the sparse set of missing samples, even at the poles.
STEP = 256
VERSION = 1


def _shift(rgb, guide, valid):
    """Estimate a local translation from common midtones, never from NoData."""
    y, x = np.nonzero(valid[12:-12:9, 12:-12:9])
    if len(y) < 80:
        return 0, 0
    y, x = y * 9 + 12, x * 9 + 12
    target = rgb[y, x, 1].astype('f')

    def score(dy, dx):
        ref = guide[y + dy, x + dx, 1].astype('f')
        keep = (ref > 1) & (ref < 254) & (target > 1) & (target < 254)
        if keep.sum() < max(64, len(y) // 3):
            return -1.
        a, b = target[keep], ref[keep]
        a -= a.mean()
        b -= b.mean()
        return float(a @ b) / max(1., float(np.sqrt((a @ a) * (b @ b))))

    best, iy, ix = score(0, 0), 0, 0
    initial = best
    for step, radius in [(4, 8), (2, 2), (1, 1)]:
        cy, cx = iy, ix
        for dy in range(cy - radius, cy + radius + 1, step):
            for dx in range(cx - radius, cx + radius + 1, step):
                value = score(dy, dx)
                if value > best:
                    best, iy, ix = value, dy, dx
    return (iy, ix) if best > max(.35, initial + .025) else (0, 0)


def _extend(residual, known, y, x):
    """Interpolate RGB differences from nearby overlap at successive scales.

    Normalizing by the valid area keeps missing (black) pixels out of the
    estimate. Fine scales anchor the seam; coarse ones reach across wide gaps.
    """
    weights = known.astype('f')
    values = residual * weights[..., None]
    result = np.zeros((len(y), 3), dtype='f')
    remaining = np.ones(len(y), dtype='f')
    for level in range(1, len(weights).bit_length()):
        weights = (weights[::2, ::2] + weights[::2, 1::2] +
                   weights[1::2, ::2] + weights[1::2, 1::2]) * .25
        values = (values[::2, ::2] + values[::2, 1::2] +
                  values[1::2, ::2] + values[1::2, 1::2]) * .25
        # Bilinear interpolation of sums and counts, limited to the gap.
        v = np.clip((y + .5) / (1 << level) - .5, 0, weights.shape[0] - 1)
        u = np.clip((x + .5) / (1 << level) - .5, 0, weights.shape[1] - 1)
        i, j = v.astype(int), u.astype(int)
        dy, dx = v - i, u - j
        den = np.zeros(len(y), dtype='f')
        num = np.zeros_like(result)
        for row, wy in [(i, 1 - dy), (np.minimum(i + 1, len(weights) - 1), dy)]:
            for col, wx in [(j, 1 - dx), (np.minimum(j + 1, weights.shape[1] - 1), dx)]:
                factor = wy * wx
                den += weights[row, col] * factor
                num += values[row, col] * factor[:, None]
        alpha = np.minimum(1., den * 3)
        result += num * (remaining * alpha / np.maximum(den, 1e-6))[:, None]
        remaining *= 1 - alpha
        if remaining.max() < .005:
            break
    return result


def _match(rgb, guide, known, y, x, enhanced):
    """Transfer contrast and colour from common ground, retaining donor detail."""
    mono = guide.ndim == 2
    guide = (guide[..., None] if mono else guide).astype('f')
    sample = known[::3, ::3]
    if sample.sum() < 32:
        return guide[y, x]
    src = rgb[::3, ::3][sample].astype('f')
    ref = guide[::3, ::3][sample]
    mean = src.mean(0)
    ref_mean = ref.mean(0)
    src -= mean
    ref -= ref_mean
    if not enhanced and not mono:
        # Enhanced MDIS clips bright ejecta in individual bands. Fit all
        # three channels locally, regularizing towards the common green band.
        penalty = np.eye(3) * len(src) * 100
        prior = np.zeros((3, 3))
        prior[1] = .5
        transform = np.linalg.solve(ref.T @ ref + penalty, ref.T @ src + penalty @ prior).astype('f')
        guide = (guide - ref_mean) @ transform
        ref = ref @ transform
    else:
        guide -= ref_mean
    gain = np.clip((src.std(0) + 3.) / (ref.std(0) + 3.), .25, 2.5)
    base = guide * gain + mean
    return base[y, x] + _extend(rgb - base, known, y, x)


def _replacement(patch, valid, guide, mono, cols, height, y, x, enhanced):
    if guide is None:
        return _match(patch, mono[:, cols], valid, y, x, enhanced)
    dy, dx = _shift(patch, guide[:, cols], valid)
    iy = np.clip(np.arange(len(patch)) + dy, 0, height - 1)
    ref = guide[iy[:, None], (cols + dx) % guide.shape[1]]
    ok = np.any(ref != 0, axis=2)
    colour = ok[y, x]
    if not colour.any():
        return _match(patch, mono[:, cols], valid, y, x, enhanced)
    cy, cx = y[colour], x[colour]
    out = np.empty((len(y), 3), dtype='f')
    out[colour] = _match(patch, ref, valid & ok, cy, cx, enhanced)
    if not colour.all():
        # Anchor the last-resort relief to both sides of its boundary:
        # untouched primary samples and the already matched colour donor.
        target = patch.copy()
        target[cy, cx] = np.clip(np.rint(out[colour]), 1, 255)
        known = valid.copy()
        known[cy, cx] = True
        out[~colour] = _match(target, mono[:, cols], known, y[~colour], x[~colour], enhanced)
    return out


def _reference(other, start, end, width, height):
    # Sample at pixel centres. The MDIS global grids differ by 14 columns.
    y = ((2 * np.arange(start, end) + 1) * other.height) // (2 * height)
    x = ((2 * np.arange(width) + 1) * other.width) // (2 * width)
    rows = other.read_rows(int(y[0]), int(y[-1]) + 1)
    return rows[(y - y[0])[:, None], x]


def _polar_cap(source, grey, north, radius):
    """Match BDR in a polar plane, where all longitudes meet at a single point."""
    # At 89 degrees a 512-column longitude window covers only ~9 physical
    # pixels. A colour fit per such window would create spokes at the pole.
    v, u = np.ogrid[:2 * radius, :2 * radius]
    u, v = u + .5 - radius, radius - v - .5
    angle = np.arctan2(u, v) / (2 * np.pi) + .5
    distance = np.hypot(u, v)
    fraction = np.arcsin(distance * np.pi / source.height) / np.pi

    def project(width, height, read):
        rows = (fraction * height).astype(int)
        count = int(rows.max()) + 1
        data = read(0, count) if north else read(height - count, height)[::-1]
        return data[rows, (angle * width).astype(int) % width]

    rgb = project(source.width, source.height, source.read_rows)
    mono = project(grey.width, grey.height, lambda a, b: np.asarray(grey.crop((0, a, grey.width, b))))
    # Match the lower spatial bandwidth of the colour mosaic at the pole.
    mono = np.asarray(Image.fromarray(mono).filter(ImageFilter.GaussianBlur(1.3)))
    valid = rgb.any(axis=2)
    y, x = np.nonzero(~valid & (distance < radius))
    if y.size:
        values = _match(rgb, mono, valid & (distance < radius), y, x, True)
        rgb[y, x] = np.clip(np.rint(values), 1, 255)
    return rgb


class MosaicFill:
    """Prepare sparse replacements using only the unfilled original rasters."""

    def __init__(self, source, other, fallback, enhanced):
        self.rows = {}
        if other and (other.samples != 3 or other.nodata != 0 or not other.geo.explicit
                      or abs(other.geo.west + 180) > .1 or abs(other.geo.north - 90) > .1
                      or abs(other.geo.scale_x * other.width - 360) > .1
                      or abs(other.geo.scale_y * other.height - 180) > .1):
            raise ValueError("Expected a matching global colour reference")
        if isinstance(fallback, Image.Image):
            grey = fallback
        else:
            with Image.open(fallback) as im:
                grey = im.convert("L")
        if grey.width != 2 * grey.height or grey.mode != "L":
            raise ValueError("Expected a global 2:1 grayscale fallback")

        height, width = source.height, source.width
        if min(width, height) < 2:
            raise ValueError("Expected at least two rows and columns for colour matching")
        step = min(STEP, 1 << (min(width, height).bit_length() - 2))
        # Even spacing at the longitude seam as well as within the map.
        starts = np.linspace(0, width, (width + step - 1) // step, endpoint=False, dtype=int)
        axis = np.arange(2 * step)
        ramp = np.minimum(axis + .5, 2 * step - axis - .5) / step
        prev = None
        for top in range(0, height, step):
            end = min(top + step, height)
            rows = source.read_rows(top, end)
            hole = np.all(rows == source.nodata, axis=2)
            for j in np.flatnonzero(hole.any(axis=1)):
                cols = np.flatnonzero(hole[j])
                self.rows[top + j] = (cols, np.zeros((len(cols), 4), dtype='f'))
            if prev is not None and (prev[1].any() or hole.any()):
                start = top - step
                rgb = np.concatenate((prev[0], rows))
                mask = np.concatenate((prev[1], hole))
                guide = _reference(other, start, end, width, height) if other else None
                mono = np.asarray(grey.resize((width, end - start), Image.Resampling.BILINEAR,
                                  box=(0, start * grey.height / height, grey.width, end * grey.height / height)))
                # The last latitude strip can be short. Its padding is never
                # used for registration or accumulated into output pixels.
                indices = np.minimum(axis, end - start - 1)
                if len(rgb) < len(axis):
                    mono = mono[indices]
                    if guide is not None:
                        guide = guide[indices]
                for left in starts:
                    cols = (left + axis) % width
                    gaps = mask[:, cols]
                    if not gaps.any():
                        continue
                    y, x = np.nonzero(gaps)
                    valid = ~gaps[indices]
                    valid[len(rgb):] = False
                    patch = rgb[indices[:, None], cols]
                    out = _replacement(patch, valid, guide, mono,
                                       cols, len(rgb), y, x, enhanced)
                    self._accumulate(start, cols[x], y, out, ramp[y] * ramp[x])
            prev = rows, hole

        # Use the polar fit in the innermost two degrees, fading back into
        # the colour reference by five degrees. Only NoData is ever blended.
        if source.nodata == 0 and height >= 2048:
            for north in (True, False):
                self._blend_pole(source, grey, north)

    def _blend_pole(self, source, grey, north):
        radius = 1 << (source.height // 24).bit_length()
        cap = None
        for row, (cols, sums) in self.rows.items():
            degrees = (row + .5 if north else source.height - row - .5) * 180 / source.height
            if degrees >= 5:
                continue
            if cap is None:
                cap = _polar_cap(source, grey, north, radius)
            angle = ((cols + .5) / source.width - .5) * (2 * np.pi)
            r = np.sin(np.radians(degrees)) * source.height / np.pi
            x = radius - .5 + r * np.sin(angle)
            y = radius - .5 - r * np.cos(angle)
            i, j = y.astype(int), x.astype(int)
            dy, dx = (y - i)[:, None], (x - j)[:, None]
            rgb = ((cap[i, j] * (1 - dx) + cap[i, j+1] * dx) * (1 - dy)
                   + (cap[i+1, j] * (1 - dx) + cap[i+1, j+1] * dx) * dy)
            weight = min(1., (5 - degrees) / 3)
            sums[:, :3] += weight * (rgb * sums[:, 3:] - sums[:, :3])

    def _accumulate(self, start, cols, y, out, weights):
        edges = np.flatnonzero(np.diff(y)) + 1
        for a, b in zip(np.r_[0, edges], np.r_[edges, len(y)]):
            locations, sums = self.rows[start + y[a]]
            k = np.searchsorted(locations, cols[a:b])
            sums[k, :3] += out[a:b] * weights[a:b, None]
            sums[k, 3] += weights[a:b]

    def apply(self, rows, start):
        count = 0
        for i, row in enumerate(rows):
            if start + i in self.rows:
                cols, sums = self.rows[start + i]
                row[cols] = np.clip(np.rint(sums[:, :3] / sums[:, 3:]), 1, 255).astype('uint8')
                count += len(cols)
        return count
