# PlanetPhase · 行星地图

PlanetPhase 源自 Tsukikage 月面地图，提供水星、金星和火星的离线交互式地图与相位模拟。

- 在相位模拟、等距圆柱、墨卡托和 3D 球面之间切换。
- 按观测时间和地点模拟从地球看到的行星盘面，查看星历与照亮比例。
- 搜索和筛选 IAU 地貌，查询坐标与高程，调整高程配色和范围，导出 PNG。

## Windows 桌面版

解压 `PlanetPhase-windows-x64-tauri.zip` 并打开 `PlanetPhase.exe`。桌面版使用 Windows 10/11 的 WebView2，Python 运行时随 EXE 提供。随包附带三颗行星的基础底图、高程和 JPL DE440s 星历。将可选的 `PlanetPhase-offline-data.zip` 原样放在 EXE 同一目录下，重启后即可使用更高分辨率的底图和高程。 [Windows 使用说明](packaging/WINDOWS.md)

## 本地运行网页版

需要 Python 3.9+。将底图和高程 GeoTIFF 放入 `kernels/`，按[数据文件清单](src/planetlib/catalog.py)命名，再在项目根目录运行：

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python tools/build_planet_cache.py
./run.sh
```

打开 [http://127.0.0.1:8770/](http://127.0.0.1:8770/)。已有地图缓存时可跳过构建步骤。也可将 `PlanetPhase-offline-data.zip` 解压到项目根目录来提供缓存。

## 构建与发布

在 Windows 上使用 Rust stable（MSVC x64 目标）、Visual Studio C++ 构建工具和 Python 构建程序。高清离线包可在任意平台生成。

```sh
python packaging/build_windows.py
python packaging/build_windows.py --data-only
```

构建结果和 SHA-256 校验文件位于 `dist/`。已有高清 ZIP 时，可用 `--data-archive` 指定为打包输入。从 macOS 交叉编译时，用 `--launcher` 指定已构建的 Windows x64 可执行文件。要在 GitHub 上重建程序，将高清包及其校验文件上传到 `map-data` Release，再运行 [Build Windows desktop](.github/workflows/windows.yml)。 [GitHub 仓库](https://github.com/10deg/PlanetPhase)

## 许可与数据来源

- **水星**使用 MESSENGER MDIS 彩色镶嵌和 665 m/px 全球 DEM，彩色底图缺测处使用降采样后的 BDR。 [USGS 彩色镶嵌](https://astrogeology.usgs.gov/search/map/mercury_messenger_mdis_global_color_mosaic_665m) · [USGS BDR](https://astrogeology.usgs.gov/search/map/mercury_messenger_mdis_global_basemap_bdr_166m) · [USGS 全球高程](https://astrogeology.usgs.gov/search/map/mercury_messenger_global_dem_665m)
- **金星**使用 Magellan C3-MIDR 彩色雷达镶嵌和 GTDR 高程，源产品均约 4.64 km/px。高程缺测可用 Magellan/Pioneer Venus PDS TOPO 补齐。 [USGS 彩色雷达镶嵌](https://astrogeology.usgs.gov/search/map/venus_magellan_global_c3_mdir_synthetic_color_mosaic_4641m) · [USGS GTDR](https://astrogeology.usgs.gov/search/map/venus_magellan_global_topography_4641m) · [NASA PDS TOPO](https://pds-geosciences.wustl.edu/missions/magellan/shadr_topo_grav/index.htm)
- **火星**使用 Viking MDIM 2.1 彩色镶嵌（232 m/px）及 USGS 发布的 HRSC/MOLA 混合 DEM v2（200 m/px）。混合 DEM 包含 MOLA（CC0）和 HRSC（CC BY-SA 3.0 IGO）数据。 [USGS Viking 镶嵌](https://astrogeology.usgs.gov/search/map/mars_viking_colorized_global_mosaic_232m) · [USGS HRSC/MOLA 高程与许可](https://astrogeology.usgs.gov/search/map/mars_mgs_mola_mex_hrsc_blended_dem_global_200m)

程序分发的是从上述源产品重采样生成的瓦片与高程网格。源代码采用 MIT 许可。 [MIT 许可](LICENSE) · [地貌目录与星历来源](packaging/WINDOWS.md#数据来源)
