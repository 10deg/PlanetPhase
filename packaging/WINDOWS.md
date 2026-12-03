# PlanetPhase for Windows

PlanetPhase 提供 Windows 10 / 11 x64 的 Tauri 便携版。程序通过系统 WebView2 打开独立窗口，地图和星历由本地进程提供。

- **程序包** `PlanetPhase-windows-x64-tauri.zip`。完整解压后双击 `PlanetPhase.exe`。三颗行星各有最高 2048×1024 的底图和 1024×512 的高程网格，JPL DE440s 星历和地貌目录也随程序提供。
- **高清离线包** `PlanetPhase-offline-data.zip`。将 ZIP 原样复制到 `PlanetPhase.exe` 所在的目录并重启。程序自动校验文件并启用更细的底图和 4096×2048 高程网格。

高清包首次使用时会解压到 `%APPDATA%\PlanetPhase\datasets`，约需 743 MiB 可用空间。后续启动复用解压缓存。移走 EXE 旁的 ZIP 并重启即可恢复内置地图或此前手动导入的离线包。也可在顶栏「离线数据」手动导入 ZIP。

Python 随 `PlanetPhase.exe` 提供。首次启动校验并解压到 `%LOCALAPPDATA%\PlanetPhase\runtime`，后续启动复用。请完整解压程序 ZIP，地图数据和界面文件仍从随包的 `resources` 读取。

## WebView2

程序启动时会检测 WebView2 Evergreen Runtime（110 或更新版本）。Windows 11 随系统提供该运行时。部分 Windows 10 设备可能需要先安装或更新。不能联网的机器可提前从微软下载 x64 Evergreen Standalone Installer，拷贝到目标电脑安装一次。 [微软 WebView2 下载](https://developer.microsoft.com/microsoft-edge/webview2/#download-section) · [微软运行时分发说明](https://learn.microsoft.com/microsoft-edge/webview2/concepts/distribution)

桌面窗口按系统显示缩放和工作区域设定初始尺寸。窗口变窄时，侧栏控件会按可用宽度重排。

## 导入数据

点击顶栏「离线数据」。选择「导入高程」后，文件会应用到当前行星。支持带 GeoTIFF 地理参考的未压缩单波段 `.tif` / `.tiff`，覆盖全球，采用北向上、东经为正的等距圆柱投影，高程像元单位为米。软件会验证范围和样本，生成显示网格并保留文件的 NoData。金星补缺用于数据包中的默认高程。

「导入星历」支持 ICRF 下含太阳、地球、水星、金星和火星所需数据段的 JPL `.bsp`。应用会显示当前星历的可用 UTC 日期范围。数据包的 DE440s 约覆盖 1849 年末至 2150 年初。导入的高程和星历会在下次启动时复用，也可分别恢复数据包的默认高程和星历。

## 数据来源

- 水星 MESSENGER MDIS 彩色镶嵌、BDR 与全球 DEM。 [USGS 水星数据](https://astrogeology.usgs.gov/search/map/mercury-messenger-global-products)
- 金星 Magellan 雷达镶嵌、GTDR 与 PDS TOPO 补缺。 [USGS 金星数据](https://astrogeology.usgs.gov/search/map/venus-magellan-global-products) · [NASA PDS TOPO](https://pds-geosciences.wustl.edu/missions/magellan/shadr_topo_grav/index.htm)
- 火星 Viking MDIM21 镶嵌与 HRSC/MOLA 混合高程。包内瓦片和高程为重采样数据。HRSC 数据采用 CC BY-SA 3.0 IGO，MOLA 数据采用 CC0。 [USGS Viking 底图](https://astrogeology.usgs.gov/search/map/mars_viking_colorized_global_mosaic_232m) · [USGS HRSC/MOLA 高程与署名](https://astrogeology.usgs.gov/search/map/mars_mgs_mola_mex_hrsc_blended_dem_global_200m)
- 行星地貌名称与轮廓来自 IAU/USGS Gazetteer。火星中文名来自 LPND。 [IAU Gazetteer](https://planetarynames.wr.usgs.gov/)
- 行星星历采用 JPL DE440s。盘面朝向使用 IAU 旋转系数，站心坐标采用 Astropy / ERFA 与随包的 IERS 数据。 [JPL NAIF 内核档案](https://naif.jpl.nasa.gov/pub/naif/generic_kernels/spk/planets/)

软件授权声明见 `resources/app/LICENSE`。Python 及其依赖的许可声明随运行时分发。地图数据来源和署名独立于源代码许可。
