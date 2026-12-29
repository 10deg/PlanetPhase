<img src="web/map/lunarmap.png" align="right" width="100" height="100" alt="PlanetPhase · 掠月星群">

# PlanetPhase · 行星地图

在手机或电脑上比较月球、水星、金星和火星的相位，查看太阳、月亮和七颗行星相对地平线的位置，或进入单个天体的地图搜索地貌、测量距离和导出图片。

**[打开 Pages 1.1.3](https://10deg.github.io/PlanetPhase/)** · [下载桌面版 1.1.0](https://github.com/10deg/PlanetPhase/releases/tag/v1.1.0) · [月面地图补充包](https://10deg.github.io/PlanetPhase/PlanetPhase-moon-map.zip) · [更新记录](CHANGELOG.md)

## Pages 离线网页版 1.1.3

直接用浏览器打开[总览](https://10deg.github.io/PlanetPhase/)，无需安装程序或启动本地服务。观测计算和地图绘制在本机完成。内置百年 DE440s 星历，覆盖 1976 年 12 月 27 日至 2076 年 12 月 27 日 UTC。

1. **准备离线使用**　首次联网打开时，四个盘面出现后即可操作。其余地图和星历在后台缓存，基础文件共约 22.73 MiB。手机看屏幕顶部的进度条，电脑看版本号旁的百分比。等待进度消失后，用同一浏览器离线打开原网址。下载中断可点「重试缓存」。
2. **调整时间与地点**　在「观测信息」设置经纬度、海拔、当地时间和 UTC 偏移量。手机点日期即可打开系统选择器，点时钟回到此刻。窄屏下时间加减按钮分成两行，同一列步长相同。
3. **从总览进入地图**　点盘面标题旁的地图图标，或直接打开[水星](https://10deg.github.io/PlanetPhase/#/mercury)、[金星](https://10deg.github.io/PlanetPhase/#/venus)、[火星](https://10deg.github.io/PlanetPhase/#/mars)。手机上点顶栏「‹ 总览」返回，收起地图工具后仍能切换天体。点地图右下角的时间可重新设置观测条件。
4. **添加月面地图**　总览已包含低分辨率月相和地形光照。需要详细月图时，点灰色「月球」选择「下载并启用」，另需约 54.26 MiB。已有桌面版月图 ZIP 可直接选「导入本地 ZIP」，无需解压。
5. **保存与分享**　调时间、缩放、拖动或切换朝向时，地址栏保持简短，在当前标签页刷新可恢复视图。要分享观测条件和视角，请使用地图右栏的「复制视图链接」。完整链接会包含观测地点。

从 1.1.2 升级时，联网打开原网址，等待后台更新后刷新即可。请保留现有站点数据，已缓存的地图、星历和月图补充包可继续使用。换浏览器或清理存储前请先导出标签。

[Pages 操作与排查](pages/README.md) · [构建 Pages 和单文件 HTML](pages/BUILD.md) · [静态部署分支](https://github.com/10deg/PlanetPhase/tree/gh-pages) · [本地 Python 服务](#网页版快速开始)

## 轻量桌面版

当前桌面版本为 **1.1.0**。[桌面使用手册](desktop/native/USAGE.md) · [编译 C++ 桌面版](desktop/native/README.md)

基础包可离线使用，内置七颗行星的轻量数据、月相总览和覆盖 1976 年 12 月 27 日至 2076 年 12 月 27 日 UTC 的 DE440s 星历。只使用桌面版时，下载平台对应的基础 ZIP 即可。详细月图可单独安装。

### 下载和安装

| 电脑 | 下载文件 | 启动程序 |
| --- | --- | --- |
| Windows 10（1703 起）或 Windows 11 x64 | `PlanetPhase-1.1.0-windows-x64.zip` | `PlanetPhase.exe`，需要 Microsoft Edge WebView2 Runtime |
| Apple 芯片 Mac，macOS 13 或更高版本 | `PlanetPhase-1.1.0-macos-arm64.zip` | `PlanetPhase.app`，使用系统 WKWebView |

Windows 程序未签名，Mac 程序采用本地签名，未经 Apple 公证。可按[校验说明](desktop/native/USAGE.md#安装和升级)核对发布页的 `SHA256SUMS`。完整解压基础包，打开 `PlanetPhase` 文件夹，双击对应程序。

```text
PlanetPhase/
├── PlanetPhase.exe         Mac 上为 PlanetPhase.app
└── Data/
    ├── README.md           离线使用说明
    └── NOTICE.txt          数据来源和许可
```

程序可单独运行。补充包与自备数据统一放进 `Data`。升级时请先退出程序并备份标签，将新版本解压到空文件夹，复制所需的补充包和自备文件即可。旧版的 `Interface`、`MapData` 和 `notices` 目录无需迁移。

### 从设置地点到导出地图

1. **设定观测站。** 打开左栏「观测信息」，填入纬度、经度、海拔、当地时间和 UTC 时区。北纬、东经为正，南纬、西经为负。例如北京可填 `39.9`、`116.4`、`+8`，海拔按观测点实际米数填写。时钟按钮回到此刻，旁边的按钮按分钟、小时、天或周调整。
2. **比较相位。** 在「总览 → 相位预览」中用「相同直径」比较盘面细节，用「真实大小」比较视直径。滚轮缩放，拖动平移，双击复位。详见[快速预览](#快速预览)。
3. **确定天空位置。** 切到「天空示意图」，点两侧缩略图查看盘面。默认天顶向上，切换投影时盘面朝向保持一致。可按需开启地平线下天体和网格。详见[天空示意图](#天空示意图)。
4. **进入地图。** 点天体名称旁的地图图标，搜索地名并点结果定位。右栏「选中对象」给出坐标和尺寸。切换球面或平面投影，打开标注或「仅高程」。详见[地图操作](#地图操作)。
5. **测量和留存。** 打开「测量」拖动绘制测线，按住 Shift 拖动绘制圆。通过测量按钮旁的菜单导出剖面 PNG，用「导出地图」保存当前图面。要长期记录观测目标，请将地貌加入[标签组](#地貌标签)，再导出 JSON 备份。

### 安装月图与更换数据

| 需要的功能 | 文件和操作 |
| --- | --- |
| 完整月面地图 | 将 `PlanetPhase-moon-map.zip` 原样放入 `Data` 并重启。点「月球」，搜索 `Plato` 测试定位。移走该包后重启，恢复月相总览 |
| 高清离线地图 | 将 `PlanetPhase-offline-data.zip` 放入 `Data` 并重启。需要长期导入时，用右栏「数据设置 → 离线数据 → 导入离线数据包」选择完整包 |
| 替换单个天体的高程 | 进入对应天体的地图，在「数据设置」里点「导入高程」，选择未压缩、单波段、全球等距圆柱投影的米制 GeoTIFF。点「恢复默认高程」还原 |
| 替换全局星历 | 在「数据设置」里点「导入星历」，选择 JPL SPK 文件 `.bsp`。点「恢复默认星历」还原 |

只有配套的月图和高清 ZIP 会自动识别。自备高程和星历需手动导入，导入后会在当前用户目录保存副本。两个平台共用月图补充包，程序也能识别旧版放在应用旁的文件。未安装月图包时，「月球」入口为灰色，仍可在总览查看月相。

[月图安装步骤](packaging/WINDOWS-MOON.md) · [数据格式及优先级](desktop/native/USAGE.md#补充或更换数据) · [启动和数据排查](desktop/native/USAGE.md#常见问题)

## 源码目录

`main` 保存 Pages、桌面版、本地 Python 服务的源文件以及构建和测试脚本。`gh-pages` 保存浏览器直接使用的网页、离线分包和可选月图。构建桌面版时，界面和基础数据会打进 Windows 可执行文件或 Mac 应用包。

| 目录 | 内容 |
| --- | --- |
| [pages](pages) | Pages 的 WebAssembly 接口、后台计算、浏览器存储、离线缓存、打包和回归测试 |
| [desktop/native](desktop/native) | C++17 数据服务、Windows 与 macOS 窗口、构建和验证脚本 |
| [web/map](web/map) | 网页和桌面版共用的界面、投影、光照与交互 |
| [src](src) 和 [tools](tools) | Python 数据服务、星历处理、影像及高程转换 |
| [data](data) 和 [tests](tests) | 地貌标注、独立数据包说明和回归测试 |

## 网页版快速开始

以下步骤用于在本机运行 Python 数据服务、处理原始高程和纹理。直接观测请打开 [Pages](https://10deg.github.io/PlanetPhase/)。后文的 `127.0.0.1:8770` 示例链接需要本地服务。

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

## 按天体加载小体积数据

将需要的独立 ZIP 解压到同一个新目录并合并各包的 `MapData/`。保留原有 `cache/` 和 `kernels/`，避免不同分辨率的文件混用。已在本地生成数据时，直接运行下列命令。

```sh
.venv/bin/python web/planet_server.py --map-data dist/lowres/MapData --port 8778
```

打开[月相模拟](http://127.0.0.1:8778/moon#p=observe)、[静态月图](http://127.0.0.1:8778/moon#p=globe&basemap=lunar)或[总览](http://127.0.0.1:8778/preview)。月相包和 LunarMap Lite 静态图包可分别使用，七颗行星各有一个 ZIP。各包的尺寸、数据来源和生成命令见[独立数据包说明](data/LOW_RESOLUTION.md)。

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
- `data/` 保留地貌中文名、名称来源、轮廓、月面标注位置和优先级。程序支持直接读取 `.json.xz` 压缩文件，无需解压。编辑时可将其解压成同名 `.json`，程序优先使用未压缩文件。

## 快速预览

访问本地服务根地址，默认打开「总览」中的「相位预览」。点击顶栏的「天空示意图」或在子标签上按左右方向键可以切换视图。两个视图共用观测地点和时刻，各自占满可用空间。直接打开已保存的地图或天空示意图链接仍会恢复对应视图。

[相位预览](http://127.0.0.1:8770/preview) 同屏显示四个初始直径相同的盘面。首帧和拖动时使用 288 × 288 的画布，操作停下后按窗口尺寸和屏幕像素密度补画。左栏「天体数据」按观测地点和时刻列出照亮比例、视星等、视直径、日距角、高度和方位角。小屏点顶栏的表格图标查看数据，点天体名称旁的加号展开单个盘面，点减号返回四个盘面。

视星等表示天体的估算亮度，数值越小越亮。行星采用 [Mallama 与 Hilton 的相位曲线](https://arxiv.org/abs/1808.01973)，火星省略了自转和季节修正。月球沿用 Tsukikage 的 Allen 近似公式，接近新月时误差较大。估算未计大气消光和月食。日距角为从观测点看天体与太阳的角距离。

- 在盘面上移动指针或轻点可查看经纬度。拖动平移，用滚轮、双指或加减按钮缩放。双击恢复居中和原始倍率。键盘聚焦盘面后也可用方向键和加减键操作。
- 将「相同直径」切换为「真实大小」，可按同一角尺度比较四个天体。初始以月球为基准，四个窗口联动缩放，平移互相独立。点任一天体名称旁的四角图标「适合窗口」，即可按该天体重新定标。较大的天体可能只显示局部，较小的天体用十字线定位。切回「相同直径」可恢复各窗口的独立视角。
- 顶栏设置默认朝向。每个窗口右下角的指南针图标可单独选择天体北极向上、天球北向上或天顶向上。预览始终显示黄色太阳方向箭头，方向随朝向和镜像变化。完整地图在「地貌标注 → 标注设置」里勾选「太阳方向」。
- 右上角的太阳图标调节盘面亮度。月球的弯月加号图标调节地照，水星和金星的弯月图标调节暗部亮度。点按图标后拖动滑杆即可调整。点击别处或按 Esc 收起滑杆。这些显示设置不会改变视星等。右下角的工具栏可切换水平或垂直镜像、调整朝向和缩放。改变观测时间会保留各自视角和显示设置。点回转箭头复位单个窗口。「全部复位」恢复四个窗口。
- 「地貌标注」默认关闭，点右上角的山形图标开启。首次开启时只加载该天体的精简目录，优先显示重点地标和较大的地貌，每个天体最多收录 1800 项。点名称或圆点可查看地貌类型、经纬度和直径或长度。
- 点天体名称旁的地图图标，将当前视角、倍率、显示设置和选中的地貌带入对应的完整相位模拟。点原来的天体标签则回到之前的地图投影和视角，并带回调整后的观测条件。已载入的地貌目录、底图和高程可以直接复用。

「总览」与各地图共用默认显示设置。月球用 LROC 彩色底图，水星用 MDIS 彩色，水星暗部亮度为 0%。金星用反转灰度高程，暗部亮度为 20%，底图亮度为 120%，对比度为 1.2。火星优先用地形合成，旧离线包缺少该纹理时回退到 Viking 彩色。

「总览」先用低分辨率数据绘制盘面。选择「真实大小」或单独放大到两倍以上时，盘面超过约 326 个设备像素的天体会按需加载下一层贴图。金星直接使用 1024 × 512 的高程网格。月球和使用地形合成的火星在后台读取同尺寸的高程网格，加载后补上地形光照。改变观测时刻或切换到天空示意图时复用影像和网格。完整地貌目录、更高分辨率的高程和升落时刻在进入地图后加载。

## 天空示意图

切换到 [天空示意图](http://127.0.0.1:8770/preview#sky=1) 子标签，默认以 1×「地平全景」显示太阳、月球和其余七颗行星相对地平线的位置。带有 `sky=1` 的预览链接和原有的 `/sky` 链接会直接打开这个子标签。链接中指定的投影和目标视野会保留。

- 顶栏前四个图标依次选择地平全景、方位等距、方位等积和半圆地平。后面六个图标分别控制图中的小相位图标、两侧缩略图、缩略图朝向、盘面光照、地平线下天体和网格。鼠标悬停、键盘聚焦或触屏点按图标可查看说明。
- 「半圆地平」以正东或正西的地平点为投影中心，金色直线上的方位角均匀分布。图内左上角可切换[朝东](http://127.0.0.1:8770/preview#sky=1&projection=horizon&heading=east)（左北右南）和[朝西](http://127.0.0.1:8770/preview#sky=1&projection=horizon&heading=west)（左南右北）。加减按钮以可见的地平线为中心缩放，滚轮或双指可指定缩放位置。开启「地平线下」可向上拖动查看更低的天体。点另一侧天空的天体缩略图会自动转向。
- 中央图面默认按实际视直径绘制天体，十字线标出微小天体的位置。「盘面相位」控制实际大小盘面的光照。
- 打开[「相位图标」](http://127.0.0.1:8770/preview#sky=1&icons=1)可用小相位图替代十字标。全景下，行星图标直径最多 4 像素，日月约 8 像素，窄屏分别为 3 和 6 像素。天体靠近时只缩小行星图标，保留各自中心位置。点击图标可选中天体，放大到盘面足够大时会恢复实际视直径。图标开关独立于两侧缩略图和「盘面相位」。
- 「微缩相位」默认开启。点击左右两侧的月球或行星，会就地展开相位小窗，曲线指向该天体在图中的位置。月球、水星、金星和火星共用相位预览的操作和地图入口。太阳只选中。再次点缩略图或点空白处可收起小窗。关闭「地平线下」会同步隐藏两侧位于地平线下的天体。
- 点「微缩相位」右侧的罗盘，统一设置两侧缩略图和放大小窗的朝向。中央星图的盘面、两侧缩略图和放大小窗默认均为「天顶向上」，按当前观测时间和地点显示实际朝向。切换天空投影只改变天体在图中的位置。罗盘也可将缩略图和放大小窗切换为「跟随天空投影」「天体北极向上」或「天球北向上」。「相位预览」的朝向独立设置。天空示意图链接会保留这项选择。
- 初始「地平全景」按方位角从 0° 到 360° 展开。「方位等距」和「方位等积」初始以天顶为中心，北上东左。金色线是地平线，网格和地平线下天体可独立开关。方位角从正北向东计，高度未计大气折射。
- 拖动时，天体、地平线和网格在同一投影上一起平移。用滚轮、双击、双指或加减按钮缩放。左下角的角度尺随倍率变化。大视场下投影有变形，精确角距请参考图下方的读数。「复位」或 Home 键恢复全景。
- 天空示意图默认不选中天体。点天体、名称、缩略图或位置列表可选中目标。点图中空白处、在下拉框选「未选择」或在图面按 Esc 即可取消选择，保留当前视野。「查看近邻」将所选天体和角距最近的天体一起放入视野，可试用 [木星与土星接近时的视野](http://127.0.0.1:8770/preview#sky=1&target=saturn&focus=pair&phases=1&projection=equal-area&when=2020-12-22T01%3A00&tz=%2B8&observer-lat=39.9&observer-lon=116.4)。
- 「放大目标」自动打开相位模拟，将视野对准目标。改变时刻时会跟踪目标，手动拖动或缩放可退出跟踪。
- [放大木星](http://127.0.0.1:8770/preview#sky=1&target=jupiter&focus=body&phases=1&below=1&when=2026-12-26T20%3A00&tz=%2B8&observer-lat=39.9&observer-lon=116.4) 可查看明暗相间的云带和大红斑。木星盘面按观测时刻和地点模拟自转、朝向与光照。云图取自历史影像，未模拟云系漂移，不能用来预报大红斑的位置。
- [放大土星](http://127.0.0.1:8770/preview#sky=1&target=saturn&focus=body&phases=1) 可查看 A、B、C 环、卡西尼缝和环与本体之间的遮挡、阴影。土星视直径指赤道直径，不包括环。环的亮度与土星云带为示意效果，天王星和海王星只模拟受光面。
- 天体半径、木星自转参数和外行星极轴采用 [JPL NAIF 行星常数](https://naif.jpl.nasa.gov/pub/naif/generic_kernels/pck/pck00011.tpc)，主环边界参考 [PDS 土星环数据表](https://pds-rings.seti.org/saturn/saturn_tables.html)。两个子标签共用底图缓存，切回「相位预览」时可复用相同观测条件下的星历。若导入的星历缺少某颗外行星，列表下方会标出使用内置星历的天体。

## 观测与显示

- 右栏列出离观测时刻最近的一次中天、这次中天前后的升落，以及下次升起。时刻按观测时区显示，跨日会标出日期。用标题栏的设置按钮选择天体上缘或中心、标准地平折射、过子午线或最高点。上缘使用当时的视半径，中天高度为几何高度。极区没有相应事件时显示「—」。
- 点击带「站」或「地」的数值，在站心和地心之间同步切换视直径、相位角、照亮比例、距离和观测中心。盘面与升落始终按实际观测站计算。
- 相位模拟右上角，缩放按钮左侧可切换水平或垂直镜像，再点一次还原。镜像同时作用于盘面、坐标拾取、标记和导出，地名保持正向可读。
- [月球地图](http://127.0.0.1:8770/moon) 显示月相、月龄、天平动和月出月落，距离以千米计，视直径以角分计。月龄从上一次地心日月黄经相合算起，星历未覆盖该次朔时显示「—」。月相名称采用 Tsukikage 的月龄区间与接近满月、新月时的照明率判据。
- 月球朝向使用 IAU 自转级数。月相模拟参考 Tsukikage 的 Lunar-Lambert 模型，按地形坡度、太阳方向和观测方向计算亮度。太阳低时沿光线检查最远约 220 公里内的地形遮挡，阴影处保留可调的地照。预览和完整地图共用光照模型，山脊与坑缘的细节受高程网格分辨率限制。程序未加载 Tsukikage 独立模拟器的高精度姿态内核。
- 月相模拟可拖动盘面，滚轮围绕指针缩放，范围为 0.1× 至 10×。月相和地形光照使用 NASA SVS 全球彩色纹理与 LOLA 高程。安装 LunarMap Lite 静态图包后，关闭光照的地图默认显示连续的 SLDEM / LOLA「全月晕渲」，也可切换到「全月彩色」。放大后按视野读取瓦片。普通月面影像优先使用 WebGL 2 绘制，不支持时自动切换到 Canvas 并限制像素数。

## 地图操作

- 拖动窗口标题可将面板移出侧栏，拖回侧栏重新停靠。用顶栏的「恢复默认工作区布局」归位。窄屏可点击左右分隔条打开侧栏。
- 在等距圆柱、墨卡托和 3D 球面下可查看地形光照，或用固定方向的低角度光观察起伏。相位模拟按观测时间、经纬度和海拔计算盘面。
- 等距圆柱投影复位时按高度铺满。墨卡托投影按地图区长边等比铺满，宽屏可上下拖动查看高纬度，竖屏可左右拖动查看其他经度。双击顶栏或右栏的倍率，以当前底图的原始像素比例显示。球面以盘心为准，墨卡托以水平方向为准。底图亮度按行星和纹理分别记忆，鼠标双击滑杆或触屏点「复位」恢复默认值。
- 四张地图分别记住本次会话中的显示设置。月球和水星默认开启相位、天体底图和表面纹理，水星使用 MDIS 彩色。金星默认开启相位和仅高程，使用反转的 gray 配色，暗部亮度 20%，底图亮度 120%，对比度 1.2。火星默认开启相位和表面纹理，优先使用地形合成，缺少缓存时回退到 Viking 彩色。
- 天体底图始终带表面纹理。月面相位也始终带纹理，选择「仅高程」会退出月相光照。月面左上角「地貌标注」右侧的弯月按钮开关地照，点旁边的下拉箭头调整地照亮度。
- 「行星显示 → 纹理来源」可切换底图。金星退出「仅高程」后可选云层，关闭相位即可查看地表。水星默认使用 MDIS 彩色，暗部亮度为 0%，还可选择 MDIS 增强色和地形合成。地形合成使用模拟色，饱和度降至 0% 即为灰度。
- 「柔和模拟」应用一组低饱和度、略暖的显示参数。「复位调色」恢复当前纹理的五项默认值。颜色调节在绘制标注前生效，跳过纯高程和金星云层。当前纹理及调色值可随视图链接恢复。
- 水星、金星和火星可在「地貌标注 → 标注设置 → 地貌名称」选择名称格式。默认「智能简化」在 2× 以下优先显示专名，2× 起附类型简称，5× 起空间足够时显示全名。也可固定为「完整名称」「类型简写」或「仅专名」。同名地貌会保留类型以示区别。月球和火星支持中文、英文和中英双行，水星和金星使用英文地名。
- 长名称可自动折为两行，狭长地貌可按轮廓走向排字，大片区域可适当加宽字距。三项均可单独关闭。点击地貌查看资料，切换目标时「命名与来源」保持上次的展开状态。选中默认展开全名，可关闭「选中时显示全名」。
- 水星、金星和火星默认启用「标注设置 → 地貌轮廓 → 缩小时隐藏大范围轮廓」。总览会收起部分重叠边界，悬停或选中名称可单独查看。金星仅有两个端点的范围线以虚线表示。官方轮廓与中心明显不符时，地图保留名称和点位，选中详情会说明隐藏原因。
- 月面标注采用 Tsukikage 光照模拟的整盘地标顺序、自动字号和密度曲线。月海默认居中，使用圆形轮廓。点「卫星坑」旁的 A/a 按钮切换全名和字母。「环形坑仅显示名字」控制中文名末尾的「坑」字。「字号强调」设置主坑和卫星坑的字号差。搜索和详情始终保留目录原名。
- 标注密度随缩放自动调整，手动拖动后固定。双击密度滑杆或使用标注设置的「复位」恢复自动调节。平移时名称尽量保持原位，仅露出部分轮廓的地貌也能标注。
- 水星、金星和火星的标注拥挤时，优先显示与周边明暗反差大或局部起伏明显的地貌。高程模式更重视局部高差。评分来自随附的底图和高程数据，切换自定义高程文件不会重新计算。选中对象、重点地标和手动强调的分类仍然优先。
- 搜索结果在视野内优先显示，即使隐藏全部标注或关闭相应分类也能临时查看。取消选择或改选其他地貌后恢复原来的显示规则。
- 开启「测量」后，拖动绘制测线，按住 Shift 拖动画圆。剖面图分别显示沿线高程和各半径的环向平均高程。通过测量按钮旁的三角菜单导出剖面 PNG。
- 关闭测量后，按住 Shift 点击地图添加标记，拖动文字时圆点保持相对位置，双击圆点或文字可编辑字体和描边，描边宽度设为 0 即关闭。标记按行星分别保留，刷新页面后清除。
- 在「球面 / 3D」中，月球默认「北极向上」，横向拖动改变经度，纵向拖动改变纬度，缩放范围为 0.45× 至 512×。在「球面拖动」中选择「自由旋转」后，就能像其他三颗行星一样抓住地貌拖动并连续越过两极。滚轮、双击和双指缩放都保持盘心与朝向不变。视图链接记录球体朝向，「视角复位」恢复初始朝向和倍率。
- 其他投影下，触屏单指拖动平移，双指围绕中点缩放和平移。轻点地貌高亮，再点一次或长按打开详情。窄屏可以拖动、固定或折叠详情栏，轻点右下摘要展开相应侧栏。
- 触屏连续轻点测量按钮可依次切换直线、圆规和关闭，测量过程中双指操作保留原图形。全屏时可点「退出全屏」，也可按 Esc 或双击地图退出。

## 地貌标签

1. 在地貌详情中选择「观测计划」或新建标签组，点「加入标签」。同一地貌可加入多个组。
2. 点工具栏的标签图标，可在关闭、高亮和仅显示标签地貌之间切换。用旁边的下拉箭头管理分组、显隐、颜色、标记形状和排序。可以拖动行首手柄，也可选中手柄后用上下方向键排序。点组内地名即可定位。
3. 标签按天体保存在本机浏览器或桌面应用中。用 JSON 导出备份，导入时可合并或覆盖当前天体的标签。月面支持读取 Tsukikage 地貌标签 v1–v4，导出使用 v4。合并保留已有同名组的样式。

## 数据重建与开发

自行准备的原始文件也可按[数据文件清单](src/planetlib/catalog.py)命名。月面名录随源码提供。底图和高程按上表下载后，可进一步生成[九份独立地图数据](data/LOW_RESOLUTION.md)，再按[桌面版构建说明](desktop/native/README.md)打包。

### 水星增强色与影像补缺

已有默认彩色和高程源文件时，可补充 MDIS 增强色和用于填补缺测区的 BDR 原始影像。两幅原图合计约 4.7 GiB，分块下载和合并还需临时空间。

```sh
.venv/bin/python tools/fetch_mercury_rasters.py --products enhanced bdr
.venv/bin/python tools/build_planet_cache.py mercury
```

两套彩色图优先用对方的原始影像补缺，按局部地貌对齐，利用周边重叠区域匹配亮度、反差和颜色。两套都缺测时以及极点附近使用 BDR 灰度影像，旧版 BDR 缩略图也可作为后备。BDR 只在构建时读取，不再单独生成瓦片。补缺发生在生成各级瓦片之前，仅替换原图缺测像素，保留原始 GeoTIFF。补缺区的颜色仅供显示参考。更新缓存后请刷新页面。

### 水星地形合成（实验）

先生成完整的水星彩色缓存，保留原始 USGS 高程文件。运行 `.venv/bin/python tools/build_mercury_surface.py` 后刷新地图，在「纹理来源」选择「地形合成」。更新源高程或彩色瓦片后可重新运行该命令。生成过程使用临时 GeoTIFF，最终只新增 `cache/mercury_synthetic_tiles.sqlite`。移除这份可选缓存并刷新即可隐藏该选项。

程序按实测起伏合成坑缘与凹地的明暗，从 MDIS 获取大范围亮度和部分细节，加入可重复的微小颗粒。高纬度逐渐降低对照片的依赖。相位模拟使用当前高程网格和太阳方向估算坡面受光，高程尚未就绪时先显示球面光照。此图用于观测预览，颜色和颗粒没有测量含义，也未模拟远处地形遮挡。

### 金星与火星地形合成

使用本地完整底图缓存和原始高程 GeoTIFF，金星另需 `kernels/Venus_PDS_Topo.dat`。可同时构建，也可只传一个行星名。

```sh
.venv/bin/python tools/build_planet_surfaces.py venus mars
```

刷新页面后可切换纹理。新文件为 `cache/venus_synthetic_tiles.sqlite`（约 10 MiB）和 `cache/mars_synthetic_tiles.sqlite`（约 684 MiB）。更新源数据后重新生成即可。金星的「合成云层」使用本地程序生成的静态云层，火星相位模式按当前太阳方向估算坡面受光。详见[合成方法与数据来源](data/ALTERNATIVE_DATASETS.md)。

分享链接中的 `basemap=synthetic` 会恢复合成选项。若接收端缺少对应缓存，地图会自动切回默认底图。

## 回归测试

Pages 构建完成后运行 `python -B pages/verify.py`，验证手机触屏布局、视图链接、月图补充包、离线重启与单文件模式。依赖和可选测试见 [Pages 构建与测试](pages/BUILD.md)。

在项目根目录运行 `.venv/bin/python -m pytest -q`、`node web/test_geo.js`、`node web/test_observation.js`、`node web/test_feature_tags.js` 和 `node web/test_sky.js`。如需验证浏览器交互，准备四个天体的缓存并启动本地服务，在装有 Playwright 和 Chromium 的 Node.js 环境运行 `node tests/map_ui.cjs 8770`。可通过 `CHROMIUM_PATH` 指定浏览器可执行文件。

## 许可与数据来源

- **月球**使用 [NASA SVS CGI Moon Kit](https://svs.gsfc.nasa.gov/4720) 的 LROC 影像和 LOLA 高程。月面目录、坑缘校准、柏拉图坑图标和相位预览的共用工具图标来自 [Tsukikage](https://github.com/10deg/tsukikage)（MIT，© 2026 10deg）。
- **水星**使用 MESSENGER MDIS 彩色镶嵌、用于补缺的 BDR、[增强色](https://astrogeology.usgs.gov/search/map/mercury_messenger_mdis_basemap_enhanced_color_global_mosaic_665m)和 665 m/px 全球 DEM。 [USGS 彩色镶嵌](https://astrogeology.usgs.gov/search/map/mercury_messenger_mdis_global_color_mosaic_665m) · [USGS BDR](https://astrogeology.usgs.gov/search/map/mercury_messenger_mdis_global_basemap_bdr_166m) · [USGS 全球高程](https://astrogeology.usgs.gov/search/map/mercury_messenger_global_dem_665m)
- **金星**使用 Magellan C3-MIDR 彩色雷达镶嵌和 GTDR 高程，源产品均约 4.64 km/px。高程缺测可用 Magellan/Pioneer Venus PDS TOPO 补齐。 [USGS 彩色雷达镶嵌](https://astrogeology.usgs.gov/search/map/venus_magellan_global_c3_mdir_synthetic_color_mosaic_4641m) · [USGS GTDR](https://astrogeology.usgs.gov/search/map/venus_magellan_global_topography_4641m) · [NASA PDS TOPO](https://pds-geosciences.wustl.edu/missions/magellan/shadr_topo_grav/index.htm)
- **火星**使用 Viking MDIM 2.1 彩色镶嵌（232 m/px）及 USGS 发布的 HRSC/MOLA 混合 DEM v2（200 m/px）。混合 DEM 包含 MOLA（CC0）和 HRSC（CC BY-SA 3.0 IGO）数据。 [USGS Viking 镶嵌](https://astrogeology.usgs.gov/search/map/mars_viking_colorized_global_mosaic_232m) · [USGS HRSC/MOLA 高程与许可](https://astrogeology.usgs.gov/search/map/mars_mgs_mola_mex_hrsc_blended_dem_global_200m)
- **木星**使用卡西尼号 2000 年 12 月拍摄的[全球云图 PIA07782](https://science.nasa.gov/photojournal/cassinis-best-maps-of-jupiter-cylindrical-map/)，影像署名 NASA/JPL/Space Science Institute。
- **地貌名称和轮廓**来自 [IAU/USGS Gazetteer](https://planetarynames.wr.usgs.gov/)，中文地名参考 [LPND](https://lpnd.bao.ac.cn/)。月面名录及环形坑标注校准来自 [Tsukikage](https://github.com/10deg/tsukikage)，包含 Lunar 100 等条目。
- **星历**来自 [JPL NAIF](https://naif.jpl.nasa.gov/pub/naif/generic_kernels/spk/planets/)。站心坐标使用 Astropy、ERFA 和 IERS 数据。

源代码采用 [MIT 许可](LICENSE)。外部数据的来源、署名和许可分别见上方说明。
