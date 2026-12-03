"""The source products and coordinate conventions used by the map."""

from dataclasses import dataclass
from typing import Optional

MERCURY_TEXTURE_FILL = "Mercury_MESSENGER_BDR_1024.jpg"
MERCURY_TEXTURE_FILL_SOURCE = "MESSENGER MDIS BDR（缺测区，1024×512）"
DEM_WIDTHS = {"high": 4096, "low": 1024}


def dem_texture_path(cache, planet, resolution, filled=False):
    suffix = "_filled" if filled else ""
    return cache / f"{planet}_dem_{resolution}{suffix}.png"


@dataclass(frozen=True)
class Planet:
    name: str
    radius_km: float
    color: str
    dem: str
    tile_zoom: int
    dem_label: str
    color_resolution_m: float
    dem_resolution_m: float
    relief_range_m: Optional[tuple] = None
    darkside: bool = False


PLANETS = {
    "mercury": Planet("水星", 2439.4, "Mercury_MESSENGER_ClrMosaic_global_665m_v3.tif",
                      "Mercury_Messenger_USGS_DEM_Global_665m_v2.tif", 4,
                      "MESSENGER MDIS", 665, 665, (-6000, 5000), True),
    "venus": Planet("金星", 6051.8, "Venus_Magellan_C3-MDIR_Colorized_Global_Mosaic_4641m.tif",
                    "Venus_Magellan_Topography_Global_4641m_v02.tif", 3,
                    "Magellan GTDR", 4641, 4641, (-3500, 11500), True),
    "mars": Planet("火星", 3396.19, "Mars_Viking_MDIM21_ClrMosaic_global_232m.tif",
                   "Mars_HRSC_MOLA_BlendDEM_Global_200mp_v2.tif", 6,
                   "HRSC/MOLA", 232, 200, (-9000, 22000)),
}
