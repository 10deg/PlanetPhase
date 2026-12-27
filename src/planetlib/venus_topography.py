"""NASA PDS Magellan/Pioneer Venus global topography used in GTDR gaps."""

import numpy as np


FILENAME = "Venus_PDS_Topo.dat"
SOURCE = "Magellan / Pioneer Venus PDS TOPO (1°)"
RESOLUTION_M = 105623.8


def topo_path(kernel):
    """Accept both the local archive name and the original PDS filename."""
    local = kernel / FILENAME
    return local if local.is_file() else kernel / "topo.dat"


class VenusTopography:
    def __init__(self, path):
        self.path = path
        grid = np.fromfile(path, dtype=">f8", offset=5760).reshape(180, 360)
        if not np.isfinite(grid).all() or grid.min() < -15 or grid.max() > 20:
            raise ValueError(f"{path.name}: invalid TOPO elevations")
        # PDS elevations are km above 6051.848 km; GTDR uses 6051.000 km.
        self.metres = grid * 1000 + 848

    def sample(self, lon, lat):
        x = (np.asarray(lon) + 119.5) % 360
        y = np.clip(89.5 - np.asarray(lat), 0, 179)
        col, row = x.astype(int), y.astype(int)
        east, south = (col + 1) % 360, np.minimum(row + 1, 179)
        dx, dy = x - col, y - row
        top = self.metres[row, col] * (1 - dx) + self.metres[row, east] * dx
        bottom = self.metres[south, col] * (1 - dx) + self.metres[south, east] * dx
        return top * (1 - dy) + bottom * dy
