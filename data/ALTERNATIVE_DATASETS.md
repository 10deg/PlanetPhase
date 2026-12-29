# 水星、金星与火星的备选高程和纹理

三颗行星都保留原底图和高程数据，并可切换至本地生成的「地形合成」。水星还可切换至 MDIS 增强色。表中分辨率指产品标称的像元间距或水平分辨率，不能据此推断高程精度和最终屏幕细节。

## 优先试用的组合

| 行星 | 项目当前源数据 | 建议先做的小范围验证 |
| --- | --- | --- |
| 水星 | MESSENGER 彩色镶嵌与 USGS DEM，均为 665 米 | 在柯伊伯图幅对比灰度底图、低入射角底图和立体高程，检查坑缘与阴影是否吻合 |
| 金星 | Magellan 彩色雷达镶嵌与全球高程，均约 4.64 公里 | 先用 FMAP 左视雷达试做火山、冕状构造的局部放大图，保留原底图填补空白 |
| 火星 | Viking MDIM 2.1 彩色底图 232 米，HRSC/MOLA 混合 DEM 200 米 | 在有 HRSC 分幅的区域比较立体地形与 CTX 影像，检查山缘、峡谷和环形坑的配准 |

现用文件名、行星半径和瓦片级别见 [catalog.py](../src/planetlib/catalog.py)。

## 水星

| 数据与来源 | 适用范围 | 实施建议 |
| --- | --- | --- |
| [NASA PGDA 北极高程](https://pgda.gsfc.nasa.gov/products/87) | 北纬 65° 至 90°，250 米／像素 | 适合极区坑底和坑壁。先重投影，检查与现有 DEM 的参考半径、接边高差和极点缺值 |
| [DLR H06 柯伊伯立体 DEM](https://ode.rsl.wustl.edu/mars0/pagehelp/Content/Missions_Instruments/MESSENGER/MDIS/MDIS-WACNAC/DEM.htm) · [PDS 档案](https://pds.nasa.gov/ds-view/pds/viewProfile.jsp?dsid=MESS-H-MDIS-5-DEM-ELEVATION-V1.0) | 222 米／像素，南纬 22.5° 至北纬 22.5°、东经 288° 至 360° | 可对照北极以外的地形。注意跨零度经线和经度表示方式 |
| [MDIS BDR](https://astrogeology.usgs.gov/search/map/mercury_messenger_mdis_global_basemap_bdr_166m) · [MDIS LOI](https://astrogeology.usgs.gov/search/map/mercury_messenger_mdis_basemap_loi_global_mosaic_166m) | 两套全球灰度镶嵌，均为 166 米／像素 | BDR 选取接近 74° 入射角的影像，适合辨认起伏。项目仅用 BDR 为两套彩色纹理补缺。LOI 太阳入射角较小，可对照原始阴影差异 |
| [MDIS 增强色](https://astrogeology.usgs.gov/search/map/mercury_messenger_mdis_basemap_enhanced_color_global_mosaic_665m) | 全球，665 米／像素 | 可作为独立的增强色图层，突出光谱差异。切换时应标明增强色 |

### 水星缺测区

构建程序先将另一套 MDIS 彩色原图按像元中心映射至目标网格，根据窗口内的共同地貌估算平移，再从共同覆盖区估算色彩和亮度差异。两套均缺测时用 BDR 提供纹理细节。窗口经度循环、相邻窗口加权重叠，跨越 180° 经线和瓦片边界的缺口一起处理。

水星两极附近的彩色数据有过曝和明显条纹。在南北纬 85° 至 88°，缺测像素逐渐过渡到以极点为中心、在正投影平面上匹配过颜色的 BDR 影像。更靠近极点的缺测像素完全使用这套结果。原始影像的过曝、阴影和不同观测角度仍会影响显示，补缺结果不适合光谱分析。

### 地形合成

[合成工具](../tools/build_mercury_surface.py)把原始 USGS 高程的 0° 至 360° 经度网格对齐到彩色地图，以两种尺度的相对高程表现地形。MDIS 提供区域亮度和部分高频细节，南北纬 60° 至 80° 逐渐减弱影像和程序颗粒，纬度更高的区域仅根据高程着色。输出 16384 × 8192 像素，色调取暖灰色，亮区偏冷。大范围照明在渲染时计算，影像中仍可能保留拍摄时的局部阴影。

### SpaceEngine 观感参考

[SpaceEngine Mercury HD 数据说明](https://store.steampowered.com/app/1083280/SpaceEngine_Mercury_HD/)列出了 MESSENGER 低入射角镶嵌与 FarGetaNik 的配色。[官方许可](https://spaceengine.org/manual/license)将 Solar System HD 贴图包的使用限制在 SpaceEngine 内。项目没有打包该软件的资产。水星的「柔和模拟」是根据项目自身数据设置的低饱和度、轻微暖色调显示预设。BDR 与 LOI 的拍摄光照不同，调色无法移除原始地貌阴影。

## 金星

[合成工具](../tools/build_planet_surfaces.py)在 Magellan GTDR 缺测处采样 PDS TOPO，按周边重叠区域的高差调整衔接。地表用高程和局部起伏生成琥珀色调，保留部分雷达纹理，向两极逐渐降低雷达细节。输出 8192 × 4096 像素，色彩仅用于区分起伏。

相位模拟单独显示云顶。[云层生成程序](../web/map/observation.js)将多尺度噪声沿纬度弯曲，经度方向首尾连续。云纹固定，观测时间影响照明和朝向，不提供实时天气或云团运动。

| 数据与来源 | 适用范围 | 实施建议 |
| --- | --- | --- |
| [Magellan 立体测高产品说明](https://sites.google.com/alaska.edu/robertherrick/resources/stereo-derived-topography-for-venus) · [NASA PDS 数据](https://pds-geosciences.wustl.edu/missions/magellan/stereo_topography.htm) | 约覆盖 20%，水平分辨率约 1 至 2 公里，垂直分辨率约 100 米 | 优先用于有立体覆盖的区域。其余区域保留全球高程，接缝处核对高程基准并保存来源掩膜 |
| [Magellan FMAP 左视雷达](https://astrogeology.usgs.gov/search/map/venus_magellan_sar_fmap_left_look_global_mosaic_75m) | 75 米／像素，覆盖约 92% | 推荐按区域下载。雷达亮暗受观测方向和表面散射影响，避免把亮度直接当作高程，或把不同视向的阴影直接拼接 |
| [Magellan C3-MDIR](https://astrogeology.usgs.gov/search/map/venus_magellan_global_c3_mdir_mosaic_2025m) | 全球镶嵌，约 2.025 公里／像素 | 适合体积有限的离线版，可先作为中等缩放级别的雷达底图 |

## 火星

[合成工具](../tools/build_planet_surfaces.py)将 HRSC/MOLA 高程按像元中心对齐到 65536 × 32768 的 Viking 瓦片网格，按经度循环插值补齐缺测。地表以 Viking 亮度为基础，结合两种尺度的地形起伏着色。高纬亮区逐步转为浅色，极冠范围来自底图，不随模拟季节变化。相位模式叠加坡面受光，影像中仍可能保留拍摄时的明暗。

| 数据与来源 | 适用范围 | 实施建议 |
| --- | --- | --- |
| [MGS MOLA DEM](https://astrogeology.usgs.gov/search/map/mars_mgs_mola_dem_463m) | 全球，463 米／像素 | 比当前混合 DEM 粗，适合对照激光测高与混合地形的差异。两者共享 MOLA 数据 |
| [DLR HRSC HMC30 区域数据](https://hrscteam.dlr.de/public/data/regionaldtms.php) · [分幅与文件命名](https://hrscteam.dlr.de/public/data/HMC30/HMC30_tiling_scheme_and_file_naming.pdf#page=3) | 已发布图幅可用 50 米地形，另有配套影像 | 先确认图幅和高程参考面。相对球面和相对火星重力等位面的高程不能直接混用 |
| [THEMIS 白昼红外 v12](https://astrogeology.usgs.gov/search/map/mars_odyssey_themis_ir_day_global_mosaic_100m_v12) | 全球镶嵌，100 米／像素 | 适合地表结构对比，单列为红外模式。需要自然色外观时保留原彩色底图 |
| [Caltech Murray Lab CTX](https://murray-lab.caltech.edu/CTX/) | 5 米／像素，范围南北纬 88° 之间，覆盖火星约 99.5%，约 5.7 万亿像素 | 按 4° 图块制作局部高清包。优先试验重点山体、峡谷或着陆区，全量不宜放入便携包 |
| [DLR HRSC 全球彩色镶嵌](https://hrscteam.dlr.de/public/data/globalcolor.php) | 2 公里／像素，GeoTIFF | 可试作低缩放时的整盘彩色外观，放大时切换高分辨率影像 |

## 接入前需要处理的限制

1. **高程导入**。桌面端接受全球、北向上、东经为正的等距圆柱投影、未压缩单波段米制 GeoTIFF。区域图幅需要先统一参考面、经纬度约定、单位与 NoData，再与全球数据融合。详见 [桌面版数据导入说明](../desktop/native/USAGE.md)。
2. **实际显示精度**。高程显示网格为 1024×512 或 4096×2048。按赤道周长除以 4096 估算，高清网格的水星、金星、火星采样间距分别约为 3.74、9.28、5.21 公里。要看到区域 DEM 的细节，需要增加分块高程或按视窗取样。仅放大现有网格无法恢复原始细节。
3. **纹理切换**。当前纹理由 [瓦片构建程序](../src/marslib/pyramid.py) 生成 SQLite 缓存，桌面端没有任意纹理导入入口。现有每级全球宽度为 1024 × 2ᶻ 像素，三颗行星高清包的最高级分别为 4、3、6。按赤道像元估算，水星 BDR、金星 FMAP 和火星 THEMIS 分别需要约 7、9、8 级。需要同步调整请求路径的级别限制、渲染器、缓存校验和离线清单，保留低级别瓦片回退。
4. **标注优先级**。[评分生成工具](../tools/build_prominence.py) 以第 2 级底图亮度和 4096×2048 高程计算地貌相对周边的对比度与起伏。当前随程序发布固定评分，导入高程不会自动重算。如更换默认源，需重新生成评分并抽查拼接缝、雷达阴影和缺测区。若只是增加可选图层，建议默认保留原评分，避免切换时大量地名跳动。
