# Planets for Windows

将 ZIP 完整解压到一个文件夹后，双击 `Planets.exe`。这是 Windows 10 / 11 x64 的便携版。三颗行星的底图瓦片、高程网格、地貌和 DE440s 星历随软件提供。浏览地图、计算星历和导入数据均可离线完成。

## 导入数据

点击顶栏「离线数据」。选择「导入高程」后，文件会应用到当前行星。支持带 GeoTIFF 地理参考的未压缩单波段 `.tif` / `.tiff`，覆盖全球，采用北向上、东经为正的等距圆柱投影，高程像元单位为米。软件会验证范围和样本，生成显示网格并保留文件的 NoData。内置金星补缺仅用于对应的内置高程。

「导入星历」支持 ICRF 下含太阳、地球、水星、金星和火星所需数据段的 JPL `.bsp`。应用会显示当前星历的可用 UTC 日期范围。内置 DE440s 约覆盖 1849 年末至 2150 年初。导入的高程显示网格、星历文件和选择状态保存在 `%APPDATA%\Planets\datasets`。重新打开软件仍会使用所选数据。可分别恢复内置高程和星历。

## 数据来源

- 水星 MESSENGER MDIS 彩色镶嵌、BDR 与全球 DEM。 [USGS 水星数据](https://astrogeology.usgs.gov/search/map/mercury-messenger-global-products)
- 金星 Magellan 雷达镶嵌、GTDR 与 PDS TOPO 补缺。 [USGS 金星数据](https://astrogeology.usgs.gov/search/map/venus-magellan-global-products) · [NASA PDS TOPO](https://pds-geosciences.wustl.edu/missions/magellan/shadr_topo_grav/index.htm)
- 火星 Viking MDIM21 镶嵌与 HRSC/MOLA 混合高程。 [USGS 火星数据](https://fdp.astrogeology.usgs.gov/fdp/mars/)
- 行星地貌名称与轮廓来自 IAU/USGS Gazetteer。火星中文名来自 LPND。 [IAU Gazetteer](https://planetarynames.wr.usgs.gov/)
- 行星星历采用 JPL DE440s。盘面朝向使用 IAU 旋转系数，站心坐标采用 Astropy / ERFA 与随包的 IERS 数据。 [JPL NAIF 内核档案](https://naif.jpl.nasa.gov/pub/naif/generic_kernels/spk/planets/)

软件授权声明见 `resources/app/LICENSE`。Electron、Python 及其依赖的许可声明随各自运行时分发。地图数据来源和署名独立于源代码许可。
