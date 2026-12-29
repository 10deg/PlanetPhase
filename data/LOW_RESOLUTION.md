# PlanetPhase 独立数据包

每个 ZIP 包含 `MapData/` 中的对应文件和一份同名 JSON 清单。清单列出来源、尺寸、每个文件的字节数与 SHA-256。七颗行星合计约 13.91 MiB，加入月相约 30.80 MiB，再加入静态月图约 68.06 MiB。以下大小按本次构建的 ZIP 统计，不含程序、地貌目录和星历。

| 独立包 | 最高纹理尺寸 | 最高高程网格 | 内容 | 压缩大小 |
| --- | ---: | ---: | --- | ---: |
| `moon-phase.zip` | 8192 × 4096 | 4096 × 2048 | LROC 彩色纹理和 LOLA 高程 | 16.88 MiB |
| `moon-map.zip` | 21824 × 10912 | — | LunarMap Lite SLDEM / LOLA 全月晕渲 | 37.27 MiB |
| `mercury.zip` | 1024 × 512 | 1024 × 512 | MDIS 彩色、增强色、地形合成与 USGS 高程 | 1.18 MiB |
| `venus.zip` | 2048 × 1024 | 2048 × 1024 | Magellan 雷达着色、地形合成、原始与补缺高程及 PDS TOPO | 7.96 MiB |
| `mars.zip` | 2048 × 1024 | 2048 × 1024 | Viking 彩色、地形合成与 HRSC/MOLA 高程 | 4.36 MiB |
| `jupiter.zip` | 3601 × 1801 | — | Cassini PIA07782 历史云图，保留原始尺寸 | 0.40 MiB |
| `saturn.zip` | 2048 × 1024 | — | 模拟云带，环和阴影由程序绘制 | 2.92 KiB |
| `uranus.zip` | 256 × 128 | — | 天王星示意底色 | 687 B |
| `neptune.zip` | 256 × 128 | — | 海王星示意底色 | 688 B |

## 使用

在项目根目录启动本地服务。构建工具已经合并好 `dist/lowres/MapData/`，可直接使用。若只保留部分 ZIP，将它们解压到同一个新目录，合并其中的 `MapData/`，并在命令中指定该目录。请勿与高清缓存混放或使用桌面版「导入离线数据包」安装这些分包。

```sh
.venv/bin/python web/planet_server.py --map-data dist/lowres/MapData --port 8778
```

- [月相模拟](http://127.0.0.1:8778/moon#p=observe&when=2026-12-01T08%3A00&tz=8) 根据观测时刻计算太阳方向，使用未叠加晕渲的纹理和高程计算光照、阴影及地照。月相包可单独使用。未装月相包时沿用项目内置的 1024 × 512 月面预览。
- [全月晕渲](http://127.0.0.1:8778/moon#p=globe&basemap=lunar) 直接读取 LunarMap Lite 的 SLDEM / LOLA 全月图包，所有经度共用同一套瓦片。[月背示例](http://127.0.0.1:8778/moon#p=globe&glon=180&glat=0&gz=1&basemap=lunar)也使用这张全月图。需要支持 AVIF 的浏览器。
- [水星](http://127.0.0.1:8778/mercury#p=globe)、[金星](http://127.0.0.1:8778/venus#p=globe)和[火星](http://127.0.0.1:8778/mars#p=globe)可单独使用。金星地表源于雷达测绘，观测模式中的可见光云层由程序模拟。
- [天空示意图](http://127.0.0.1:8778/preview#sky=1&target=saturn&focus=body&phases=1&below=1) 使用四颗外行星的独立纹理。土星、天王星和海王星沿用原程序的示意绘制，未引入实测云图。外行星包均不含地表高程。
- 仍从项目的 `data/` 加载地名和轮廓。默认使用内置星历，如需 JPL 星历，可将 `de440s.bsp` 放入同一 `MapData/` 后重启服务。省略 `--map-data` 即恢复原有数据路径。

## 重新生成

按项目 README 生成完整缓存，包括水星增强色和三颗行星的合成纹理。木星采用 `kernels/PIA07782.jpg` 或现有的 `jupiter-pia07782.jpg`。静态月球图包只从 LunarMap Lite 的 `Lite/kernels/` 读取 `SLDEM-500m-Q80.lmap`，直接保留原文件。可用 `--lunar-lite` 指定它所在的目录。

```sh
.venv/bin/python tools/build_lowres_data.py --lunar-lite ../LunarMap_sta-lite/Lite/kernels
(cd dist/lowres && shasum -a 256 -c SHA256SUMS)
```

只生成部分包时，传入文件名去掉 `.zip` 后的名称。例如下列命令只需要水星和火星的缓存，其他天体保持原样。

```sh
.venv/bin/python tools/build_lowres_data.py mercury mars --output dist/lowres
```

月相与内行星地图的瓦片为 512 × 512 WebP，月球质量参数 86，其余为 80。高程降采样先解码米值，再在每个区域内取均值并按整米存储，优先使用实测值。缺测与补缺标志独立保留。网格间距决定地形细节，整米编码只表示存储步长。各包大小随源数据和编码库版本可能略有变化。
