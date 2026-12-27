<img src="web/map/lunarmap.png" align="right" width="100" height="100" alt="PlanetPhase · 掠月星群">

# PlanetPhase · 行星地图 1.0.0

在本地浏览器中比较月球、水星、金星和火星的相位，查看太阳、月亮和七颗行星相对地平线的位置，或进入单个天体的地图搜索地貌、测量距离和导出图片。

本仓库提供完整的网页版源码和经过校准的地貌标注。地图影像、高程、木星云图和星历从下方的公开来源下载。首次构建完成后可离线运行。

## 快速开始

使用 Python 3.9–3.12。在含 `requirements.txt` 的项目根目录创建虚拟环境并安装依赖。

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
mkdir -p kernels
```

从[数据下载表](#数据下载)选择需要的文件，**保留原文件名，全部放入项目根目录的 `kernels/` 文件夹**。若想先试一张地图，金星的三个文件合计约 161 MiB。下载后运行以下命令，打开 [金星地图](http://127.0.0.1:8770/venus)。

```sh
.venv/bin/python tools/build_planet_cache.py venus
.venv/bin/python web/planet_server.py
```

完整的四张地图需要各自的影像和高程。下载全部文件后，在服务停止时依次生成基础地图和地形合成纹理，再启动服务。

```sh
.venv/bin/python tools/build_planet_cache.py moon mercury venus mars
.venv/bin/python tools/build_mercury_surface.py
.venv/bin/python tools/build_planet_surfaces.py venus mars
.venv/bin/python web/planet_server.py
```

打开 [PlanetPhase 总览](http://127.0.0.1:8770/)。首次构建生成的瓦片和高程网格保存在 `cache/` 中，以后只需运行最后一条命令，或在 macOS、Linux 上运行 `./run.sh`。按 Ctrl+C 停止服务。

使用 PowerShell 时，用 `py` 代替 `python3`，用 `.venv\Scripts\python.exe` 代替 `.venv/bin/python`。如果 `kernels` 目录不存在，可用 `New-Item -ItemType Directory kernels` 创建。

## 数据下载

下表给出 13 个原始文件的直链。合计约 **32.02 GiB**，其中火星两份原始数据约占 22.47 GiB。请另外预留生成缓存和临时文件的空间。只浏览特定天体时可按需下载。

| 天体 | 内容 | 下载文件 | 大小 |
| --- | --- | --- | ---: |
| 月球 | LROC 彩色影像 | [lroc_color_16bit_srgb.tif](https://assets.science.nasa.gov/content/dam/science/cds/svs/a000000/a004700/a004720/lroc_color_16bit_srgb.tif) | 2.44 GiB |
| 月球 | LOLA 高程 | [ldem_64.tif](https://assets.science.nasa.gov/content/dam/science/cds/svs/a000000/a004700/a004720/ldem_64.tif) | 1012.59 MiB |
| 水星 | MDIS 彩色影像 | [Mercury_MESSENGER_ClrMosaic_global_665m_v3.tif](https://asc-pds-services.s3.us-west-2.amazonaws.com/mosaic/Mercury_MESSENGER_ClrMosaic_global_665m_v3.tif) | 760.56 MiB |
| 水星 | USGS 高程 | [Mercury_Messenger_USGS_DEM_Global_665m_v2.tif](https://asc-pds-services.s3.us-west-2.amazonaws.com/mosaic/Mercury_Messenger_USGS_DEM_Global_665m_v2.tif) | 506.34 MiB |
| 水星 | MDIS 增强色 | [Mercury_MESSENGER_MDIS_Basemap_EnhancedColor_Mosaic_Global_665m.tif](https://asc-pds-services.s3.us-west-2.amazonaws.com/mosaic/Mercury_MESSENGER_MDIS_Basemap_EnhancedColor_Mosaic_Global_665m.tif) | 759.64 MiB |
| 水星 | BDR 影像补缺 | [Mercury_MESSENGER_MDIS_Basemap_BDR_Mosaic_Global_166m.tif](https://asc-pds-services.s3.us-west-2.amazonaws.com/mosaic/Mercury_MESSENGER_MDIS_Basemap_BDR_Mosaic_Global_166m.tif) | 3.96 GiB |
| 金星 | Magellan 彩色雷达影像 | [Venus_Magellan_C3-MDIR_Colorized_Global_Mosaic_4641m.tif](https://asc-pds-services.s3.us-west-2.amazonaws.com/mosaic/Venus_Magellan_C3-MDIR_Colorized_Global_Mosaic_4641m.tif) | 96.09 MiB |
| 金星 | GTDR 高程 | [Venus_Magellan_Topography_Global_4641m_v02.tif](https://asc-pds-services.s3.us-west-2.amazonaws.com/mosaic/Venus_Magellan_Topography_Global_4641m_v02.tif) | 64.03 MiB |
| 金星 | PDS 地形补缺 | [topo.dat](https://pds-geosciences.wustl.edu/mgn/mgn-v-rss-5-gravity-l2-v1/mg_5201/topo/topo.dat) | 0.50 MiB |
| 火星 | Viking MDIM 2.1 彩色影像 | [Mars_Viking_MDIM21_ClrMosaic_global_232m.tif](https://asc-pds-services.s3.us-west-2.amazonaws.com/mosaic/Mars_Viking_MDIM21_ClrMosaic_global_232m.tif) | 11.87 GiB |
| 火星 | HRSC / MOLA 高程 | [Mars_HRSC_MOLA_BlendDEM_Global_200mp_v2.tif](https://asc-pds-services.s3.us-west-2.amazonaws.com/mosaic/Mars/HRSC_MOLA_Blend/Mars_HRSC_MOLA_BlendDEM_Global_200mp_v2.tif) | 10.60 GiB |
| 木星 | Cassini 全球云图 | [PIA07782.jpg](https://assets.science.nasa.gov/content/dam/science/psd/photojournal/pia/pia07/pia07782/PIA07782.jpg) | 0.42 MiB |
| 星历 | JPL DE440s | [de440s.bsp](https://naif.jpl.nasa.gov/pub/naif/generic_kernels/spk/planets/de440s.bsp) | 31.21 MiB |

- 水星增强色可选。BDR 用于补齐彩色影像的缺测区域，金星的 `topo.dat` 用于高程补缺和地形合成。
- 木星云图和 DE440s 在启动时直接读取，无需生成瓦片。未提供 DE440s 时使用 Astropy / ERFA 内置星历。
- 地形合成由工具在本地生成。只使用基础影像时可跳过两条合成命令。按需更新地图时，可单独运行 `tools/build_planet_cache.py moon` 等命令。
- `data/` 保留地貌中文名、名称来源、轮廓、月面标注位置和优先级。程序直接读取 `.json.xz` 压缩文件，无需解压。编辑时可将其解压成同名 `.json`，程序优先使用未压缩文件。

## 浏览地图

- **总览**默认打开相位预览。可以单独缩放和旋转天体、打开地貌标注，或切换到真实视直径比例。点天体名旁的地图图标进入对应地图。
- **天空示意图**默认使用地平全景。可切换东西半圆地平和两种方位投影。点两侧缩略图展开与天体位置相连的相位小窗，点空白处取消选择。
- **单体地图**提供相位模拟、等距圆柱、墨卡托和球面视图。可以搜索地貌、调整光照、测量距离、查看高程、保存地貌标签和导出 PNG。

## 许可与数据来源

- **月球**使用 [NASA SVS CGI Moon Kit](https://svs.gsfc.nasa.gov/4720) 的 LROC 影像和 LOLA 高程。月面目录、坑缘校准、柏拉图坑图标和相位预览的共用工具图标来自 [Tsukikage](https://github.com/10deg/tsukikage)（MIT，© 2026 10deg）。
- **水星**使用 MESSENGER MDIS 彩色镶嵌、用于补缺的 BDR、[增强色](https://astrogeology.usgs.gov/search/map/mercury_messenger_mdis_basemap_enhanced_color_global_mosaic_665m)和 665 m/px 全球 DEM。 [USGS 彩色镶嵌](https://astrogeology.usgs.gov/search/map/mercury_messenger_mdis_global_color_mosaic_665m) · [USGS BDR](https://astrogeology.usgs.gov/search/map/mercury_messenger_mdis_global_basemap_bdr_166m) · [USGS 全球高程](https://astrogeology.usgs.gov/search/map/mercury_messenger_global_dem_665m)
- **金星**使用 Magellan C3-MIDR 彩色雷达镶嵌和 GTDR 高程，源产品均约 4.64 km/px。高程缺测可用 Magellan/Pioneer Venus PDS TOPO 补齐。 [USGS 彩色雷达镶嵌](https://astrogeology.usgs.gov/search/map/venus_magellan_global_c3_mdir_synthetic_color_mosaic_4641m) · [USGS GTDR](https://astrogeology.usgs.gov/search/map/venus_magellan_global_topography_4641m) · [NASA PDS TOPO](https://pds-geosciences.wustl.edu/missions/magellan/shadr_topo_grav/index.htm)
- **火星**使用 Viking MDIM 2.1 彩色镶嵌（232 m/px）及 USGS 发布的 HRSC/MOLA 混合 DEM v2（200 m/px）。混合 DEM 包含 MOLA（CC0）和 HRSC（CC BY-SA 3.0 IGO）数据。 [USGS Viking 镶嵌](https://astrogeology.usgs.gov/search/map/mars_viking_colorized_global_mosaic_232m) · [USGS HRSC/MOLA 高程与许可](https://astrogeology.usgs.gov/search/map/mars_mgs_mola_mex_hrsc_blended_dem_global_200m)
- **木星**使用卡西尼号 2000 年 12 月拍摄的[全球云图 PIA07782](https://science.nasa.gov/photojournal/cassinis-best-maps-of-jupiter-cylindrical-map/)，影像署名 NASA/JPL/Space Science Institute。
- **地貌名称和轮廓**来自 [IAU/USGS Gazetteer](https://planetarynames.wr.usgs.gov/)，中文地名参考 [LPND](https://lpnd.bao.ac.cn/)。月面名录及环形坑标注校准来自 [Tsukikage](https://github.com/10deg/tsukikage)，包含 Lunar 100 等条目。
- **星历**来自 [JPL NAIF](https://naif.jpl.nasa.gov/pub/naif/generic_kernels/spk/planets/)。站心坐标使用 Astropy、ERFA 和 IERS 数据。

源代码采用 [MIT 许可](LICENSE)。外部数据的来源、署名和许可分别见上方说明。
