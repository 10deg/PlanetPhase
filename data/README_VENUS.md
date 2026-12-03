# 金星地名

地图收录 1,985 个 IAU 已批准地名，按 21 种 IAU 地貌类型分类。名称与分类均使用 Gazetteer 原文，保留重音、连字符和撇号。搜索也识别 Gazetteer 的简化拼写。原始 CSV 保留了 61 条已撤销地名以供查阅。 [IAU 金星名录](https://planetarynames.wr.usgs.gov/Page/VENUS/target)

## 轮廓

数据库含 8 项矢量，共 3 项多边形地貌和 5 项线状地貌。三项多边形是 Annabelle、Jyestha Tesserae 和 Istustaya Tesserae。其余五项采用 Gazetteer 要素页控制网发布的线迹。轮廓记录采用东经为正、行星中心纬度，来源记在 `outline_source`。仅以矩形记录范围的要素仍使用其中心和官方直径。 [USGS GIS 数据](https://planetarynames.wr.usgs.gov/GIS_Downloads)

## 文件

| 文件 | 用途 |
| --- | --- |
| `venus_features.json` | 三行星服务读取的地名、分类、位置、直径和轮廓 |
| `venus_features.provenance.json` | 构建和来源统计 |
| `venus_nomenclature.csv` | Gazetteer 源表 |

从项目根目录运行以下命令重建。

```sh
.venv/bin/python tools/fetch_inner_outlines.py venus
.venv/bin/python tools/build_venus_features.py
.venv/bin/python tools/build_venus_features.py --check
```
