# 行星地图 · Planets

参考 Tsukikage 月面地图的本地工作台。首页可直接切换水星、金星和火星。左栏「显示设置」首项可切换相位模拟、等距圆柱、墨卡托和 3D 球面，新打开的地图默认进入相位模拟。三张地图都可搜索和筛选 IAU 地貌，显示可用的轮廓及直径圈，查询坐标与高程，导出 PNG。标尺开关位于地貌标注的展开菜单。

## Windows 桌面版

解压 `dist/Planets-windows-x64.zip` 后打开 `Planets.exe`。软件以独立窗口运行，内置三颗行星的底图瓦片、高程、地名和 JPL DE440s 星历。可从顶栏「离线数据」为当前行星导入全球 GeoTIFF 高程，也可导入兼容的 JPL `.bsp` 并随时恢复内置数据。桌面窗口通过本机进程管道读取数据，无需浏览器和 HTTP 端口。 [Windows 使用说明](packaging/WINDOWS.md)

已有地图缓存和 DE440s 时，本地可从 macOS 或 Windows 构建 x64 ZIP。Windows 构建会实际启动一次桌面自检。

```sh
python packaging/build_windows.py --ephemeris path/to/de440s.bsp
```

省略 `--ephemeris` 时，脚本使用 `kernels/de440s.bsp`，缺失时从 JPL 下载并验证。可用 `--data-archive` 指定先前生成的离线数据 ZIP。生成文件及 SHA-256 位于 `dist/`。 [JPL NAIF 内核档案](https://naif.jpl.nasa.gov/pub/naif/generic_kernels/spk/planets/)

## 启动

需要 Python 3.9+。当前工作目录已备好栅格与缓存，可直接启动。

```sh
./run.sh
```

打开 [127.0.0.1:8770](http://127.0.0.1:8770/)。三个直达地址为 `/mercury`、`/venus` 和 `/mars`。宽屏可拖动分隔条调整两栏宽度，拖到边缘收起，向内拖动或点击分隔条展开。窄屏下用「设置」和「详情」打开两栏。旧入口 `./run_venus.sh` 使用同一套地图服务，在默认端口 8771 打开金星观测。

新环境先创建虚拟环境，再把源 GeoTIFF 放入 `kernels/` 并生成缓存。

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python tools/fetch_mercury_rasters.py
.venv/bin/python tools/build_planet_cache.py
```

`build_planet_cache.py` 接受 `mercury`、`venus`、`mars` 参数以单独构建。源文件和生成物分别位于 `kernels/` 与 `cache/`。自定义目录可传 `--kernel-dir` 和 `--cache-dir`，服务也支持这两个参数。缓存就绪后地图和星历均可离线使用。

## 相位模拟

四种投影均可输入当地日期时间、UTC 偏移和地球观测点经纬度。点击左栏的行星信息标题展开星历。相位模拟盘面可平移和缩放，默认行星北极向上，也可选天球北向上或天顶向上。默认观测点为 39.9°N、116.4°E，时区为 UTC+8。星历支持 1800–2200 年，采用 Astropy/ERFA、光行时迭代与 IAU 旋转模型。绘图使用球形盘面与无折射的站心几何，视直径以角秒显示。 [NAIF IAU 旋转模型](https://naif.jpl.nasa.gov/pipermail/spice_announce/2022-December/000153.html)

四种投影都能切换到「仅高程」，相位模拟中「相位」和「仅高程」可独立开关。开启高程后，可使用全局范围、当前视野或手动上下限，调整配色、对比度、反转与颜色偏移。色标也是偏移滑条，默认使用反转灰阶和线性分布。水星和金星在相位打开时可调整暗部地照亮度，初始为 0%。金星的可见光相位采用简化云层外观。 [NASA 金星云层](https://science.nasa.gov/asset/hubble/venus-cloud-tops/)

「高程数据」显示数据产品名称与赤道每像元距离。两档显示网格为 4096×2048 和 1024×512，直接采样各行星的源高程。下方单独列出源产品的原始物理分辨率。金星默认开启「补缺」，关闭可查看原始缺测。补齐的读数标有「约」。水星和火星在两档采样中均未发现缺测，补缺按钮不可用。

## 栅格与地名

| 行星 | 底图 | 高程 | 地名 |
| --- | --- | --- | ---: |
| 水星 | MESSENGER MDIS 665 m 彩色镶嵌，BDR 1024×512 补缺 | MESSENGER 665 m DEM | 613 |
| 金星 | Magellan 4.64 km 彩色雷达镶嵌 | Magellan 4.64 km 高程，PDS TOPO 1° 补缺 | 1,985 |
| 火星 | Viking MDIM21 232 m 彩色镶嵌 | HRSC/MOLA 200 m 混合高程 | 2,054 |

水星底图与高程来自 USGS。两份产品的经度起点分别为 180°W 和 0°，服务将查询与显示统一到东经为正的坐标系。 [MDIS 彩色镶嵌](https://astrogeology.usgs.gov/search/map/mercury_messenger_mdis_global_color_mosaic_665m) · [MESSENGER 全球高程](https://astrogeology.usgs.gov/search/map/mercury_messenger_global_dem_665m)

水星仅在彩色镶嵌的 NoData 区域使用单色 BDR，少量缺测仍可能可见。金星仅在 GTDR 缺测处插值 PDS TOPO，该格网融合了 Magellan 与 Pioneer Venus 的观测，已换算至 GTDR 的 6051 km 参考半径。可按以下命令补齐新环境的两份低分辨率数据，再重建缓存。 [水星 BDR](https://astrogeology.usgs.gov/search/map/mercury_messenger_mdis_global_basemap_bdr_166m) · [金星 PDS TOPO](https://pds-geosciences.wustl.edu/missions/magellan/shadr_topo_grav/index.htm) · [金星 GTDR](https://astrogeology.usgs.gov/search/map/venus_magellan_global_topography_4641m)

```sh
curl -fL 'https://astrogeology.usgs.gov/ckan/dataset/17ebee80-ed66-485a-9b06-5ffd10e935e3/resource/c20d3c86-97d5-4446-8c9d-397ec8fde290/download/mercury_messenger_mdis_basemap_bdr_mosaic_global_1024.jpg' -o kernels/Mercury_MESSENGER_BDR_1024.jpg
curl -fL 'https://pds-geosciences.wustl.edu/mgn/mgn-v-rss-5-gravity-l2-v1/mg_5201/topo/topo.dat' -o kernels/Venus_PDS_Topo.dat
.venv/bin/python tools/build_planet_cache.py mercury venus
```

水星和金星的名称与分类使用 IAU 原文，火星沿用已有 LPND 译名并保留英文名称。水星数据库含 581 项 USGS 多边形或线迹，金星含 8 项，逐条记录来源。地图按可见尺寸和地貌级别排版，支持名称避让、沿线排字、选中轮廓和可选直径圈。 [USGS GIS 数据](https://planetarynames.wr.usgs.gov/GIS_Downloads) · [金星数据说明](data/README_VENUS.md) · [火星数据说明](data/README.md)

标注密度可调至 300% 或 MAX，双击滑条回到 100%。`data/landmarks.json` 中的 31 处地貌享有最高自动显示优先级，仍遵循可见范围和分类开关。名单按 IAU ID 保存，参考了任务总览、全球地形图和着陆点资料。 [水星 MESSENGER 科学成果](https://science.nasa.gov/wp-content/uploads/2023/04/MESSENGER_at_Mercury_Sci_HighlightsTAGGED.pdf#page=17) · [金星地貌](https://science.nasa.gov/venus/venus-facts/) · [火星全球地形](https://science.nasa.gov/photojournal/maps-of-mars-global-topography/) · [火星着陆点](https://science.nasa.gov/planetary-science/programs/mars-exploration/mission-timeline/how-we-land-on-mars/)

从 Gazetteer 重建水星和金星数据库时，先缓存矢量源，再执行构建命令。 [IAU 水星地名](https://planetarynames.wr.usgs.gov/SearchResults?Target=14_Mercury)

```sh
.venv/bin/python tools/fetch_inner_outlines.py mercury venus
.venv/bin/python tools/build_mercury_features.py .cache/mercury_nomenclature.html
.venv/bin/python tools/build_venus_features.py
```

## 同步到 GitHub

在 GitHub 新建一个空仓库，然后从项目根目录绑定并推送 `main`。

```sh
git remote add origin https://github.com/OWNER/REPOSITORY.git
git push -u origin main
```

源码、标注目录和两条 Actions 工作流进 Git。原始栅格、星历内核、瓦片缓存和构建产物通过 `.gitignore` 排除。可在 Release 上传打包后的 Windows ZIP 与校验文件。 [GitHub 导入已有项目](https://docs.github.com/en/migrations/importing-source-code/using-the-command-line-to-import-source-code/adding-locally-hosted-code-to-github) · [GitHub Releases](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases)

要用 Actions 重建 Windows 版，可将 `Planets-offline-data.zip` 与匹配的 `.sha256` 附到 `map-data` Release，然后在 Actions 手动运行 **Build Windows desktop**。工作流会校验数据、打包、在 Windows 上启动自检，并保存 ZIP 供下载。更新地图缓存后，可重新生成离线数据包。

```sh
python packaging/build_windows.py --data-only --ephemeris path/to/de440s.bsp
```

## 验证

```sh
PYTHONPATH=src .venv/bin/python -m pytest -q
node web/test_geo.js
node web/test_venus.js
node web/test_observation.js
```

站心星历回归用同地点、同时刻的 JPL Horizons 数据，覆盖三颗行星的相位角、受照比例、角直径、高度及盘面经纬度。前端像素测试覆盖盈亏、暗部增亮与独立高程配色。 [JPL Horizons](https://ssd-api.jpl.nasa.gov/doc/horizons.html)
