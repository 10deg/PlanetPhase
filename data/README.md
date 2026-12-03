# 火星地貌标注格式与数据

地图上的名字、点位、分类与轮廓全部来自 `data/mars_features.json`。服务在每次读取标注时
检查文件修改时间，保存后刷新页面（或点右侧「刷新标注」）即可，不需要重启服务。

当前数据库：

| 项目 | 数量 |
|---|---|
| IAU 已批准要素 | 2054 |
| 有 LPND 中文名 | 1956 |
| 暂用英文名 | 98 |
| LPND 火星类型 | 29 |
| 有矢量轮廓 | 1722（WFS 面）+ 203（要素页线）+ 3（按直径画的坑） |
| 无轮廓（反照率特征） | 126 |

## 文件

| 文件 | 作用 |
|---|---|
| `mars_features.json` | 地图读取的数据库：分类、名称、坐标、直径、轮廓 |
| `mars_nomenclature.csv` | IAU/USGS 源表，含 46 个已撤销名称（`Approval Status = Dropped`） |
| `mars_names_lpnd.csv` | LPND 地物中文名源表，按 `Feature ID` 与 IAU 表对应 |
| `mars_types_lpnd.csv` | LPND 火星类型表（29 个类型及其中文名） |
| `mars_features.provenance.json` | 构建统计、类型计数、未译名与已撤销名称清单 |

`tests/fixtures/mars_features_demo.json` 是几条示例，只供测试比对，不会被服务加载。

## 顶层字段

| 字段 | 类型 | 说明 |
|---|---|---|
| `format` | string | 固定为 `"mars-features"` |
| `version` | number | 格式版本，当前为 `1` |
| `body` | string | `"Mars"` |
| `coordinate_system` | object | 坐标约定；仅作文档，页面按火星东经、行星中心纬度处理 |
| `source` | object | 数据来源、分类口径与抓取时间；页面不显示 |
| `classes` | array | 分类开关，逐条对应 LPND 火星类型 |
| `features` | array | 地貌列表 |

## 分类对象

分类**不做语义归并**：LPND 火星类型表里的 29 个类型就是 29 个分类，`kind` 保留 LPND
的类型键，`class` 是它的稳定 id，`name_zh` 逐字取 LPND 的中文名。

```json
{
  "id": "crater",
  "name_zh": "环形坑",
  "name_en": "Crater",
  "colour": "#ba71d6",
  "default": true,
  "description": "LPND 火星类型：Crater, craters"
}
```

`id` 是特征 `class` 字段引用的键。`colour` 缺省时按分类顺序取内置色板。
`default: false` 的分类第一次打开时默认不勾选（当前只有反照率特征）。
`description` 只进入接口，不显示在页面上。

| class | 中文（LPND） | 英文 | 数量 |
|---|---|---|---:|
| `albedo` | 反照率特征 | Albedo | 126 |
| `catena` | 坑链 | Catena | 16 |
| `cavus` | 洼地 | Cavus | 29 |
| `chaos` | 浑地 | Chaos | 30 |
| `chasma` | 峡谷 | Chasma | 25 |
| `collis` | 丘陵 | Collis | 22 |
| `crater` | 环形坑 | Crater | 1242 |
| `dorsum` | 山脊 | Dorsum | 37 |
| `fluctus` | 流地 | Fluctus | 3 |
| `fossa` | 沟 | Fossa | 61 |
| `labes` | 滑坡 | Labes | 7 |
| `labyrinthus` | 迷宫 | Labyrinthus | 6 |
| `lingula` | 高原舌 | Lingula | 5 |
| `macula` | 暗斑 | Macula | 1 |
| `mensa` | 方山 | Mensa | 38 |
| `mons` | 山，山脉 | Mons | 62 |
| `palus` | 沼泽 | Palus | 6 |
| `patera` | 碟形坑 | Patera | 30 |
| `planitia` | 平原 | Planitia | 10 |
| `planum` | 高原 | Planum | 35 |
| `rupes` | 峭壁 | Rupes | 27 |
| `scopulus` | 陡崖 | Scopulus | 13 |
| `serpens` | 蛇曲 | Serpens | 5 |
| `sulcus` | 沟垄 | Sulcus | 14 |
| `terra` | 高地 | Terra | 11 |
| `tholus` | 穹丘 | Tholus | 29 |
| `unda` | 沙波 | Unda | 6 |
| `vallis` | 谷 | Vallis | 157 |
| `vastitas` | 荒原 | Vastitas | 1 |

`kind` 是 LPND 的完整类型键，保留 LPND 自己的大小写，例如 `Crater, craters`、
`Cavus, Cavi`、`Mons, montes`、`Albedo Feature`；`class` 是上表的稳定 id。构建时如果
USGS 出现 LPND 类型表没有的类型，构建会直接失败，不会塞进自拟的「其他」类。

## 地貌对象

```json
{
  "id": "4453",
  "name_zh": "奥林波斯山",
  "name_en": "Olympus Mons",
  "lon": -133.8,
  "lat": 18.65,
  "kind": "Mons, montes",
  "class": "mons",
  "diameter_km": 610.13,
  "outline": {
    "type": "Polygon",
    "coordinates": [[[-133.9, 18.2], [-133.7, 18.4], "…"]]
  }
}
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | 是 | IAU 要素编号（与 USGS `Feature/{id}` 一致），唯一 |
| `name_zh` / `name_en` | 至少一个 | 显示名；LPND 暂未收录时 `name_zh` 为空，页面回落英文 |
| `lon` | 是 | 东经为正，`-180..180`；源表的 `0..360` 已折算 |
| `lat` | 是 | 行星中心纬度，`-90..90` |
| `kind` | 是 | LPND 的完整类型键，如 `Crater, craters`、`Mons, montes` |
| `class` | 是 | LPND 类型 id，见上表 |
| `diameter_km` | 是 | 官方直径；官方为 0 但有轮廓时按轮廓最长跨度补算（当前 2 项） |
| `aliases` | 否 | 搜索别名；当前数据库不写入，中文名不改写，无需别名 |
| `note` | 否 | 选中面板说明；当前为空 |
| `elevation_m` | 否 | 高程；缺省时页面按坐标向服务查询 DEM |
| `outline` | 否 | GeoJSON `LineString` / `MultiLineString` / `Polygon` / `MultiPolygon`，或 `null` |

坐标统一按 **东经为正、行星中心纬度** 写入；轮廓坐标同为 `[经度, 纬度]`，
已折算到 `-180..180`。跨 180° 的轮廓按源顺序保留，页面在接缝处断开绘制。

### 轮廓来源与简化

| 来源 | 数量 | 说明 |
|---|---:|---|
| USGS WFS `MARS_POLY` | 1722 | 面要素，抽稀后写入 |
| 要素页所选控制网 WKT | 203 | WFS 没有面轮廓的线状地物（谷、峭壁、坑链、山脊等） |
| 官方直径画圆 | 3 | 既无面轮廓、也无 WKT 线的撞击坑 |
| 无 | 126 | 反照率特征，只有中心点 |

面轮廓按官方直径自适应抽稀（容差 `max(0.1 km, 直径/500)`），线轮廓固定 `0.25 km`；
坐标保留 5 位小数。抽稀只影响绘图，不改变 `lon` / `lat` / `diameter_km`。

## 名称

**中文名逐字取 LPND 火星数据的 `CN_Name`，不删改、不补译；不使用月面译名、其它火星
译名表或机器翻译。** 每条中文名都按 USGS `Feature ID` 与 LPND 行一一对应；LPND 没有
收录的批准名称保留英文，也不拿月面或其它来源的名字补缺。

- 例如 LPND 写 `盖尔坑`，数据库就写 `盖尔坑`，不删掉「坑」；`Patera` 的「碟形坑」
  同样原样保留。
- 1956 个已批准名称有中文名；98 个 LPND 尚未收录的批准名称保留英文，
  清单见 `provenance.json` 的 `unnamed`。
- 46 个 IAU 已撤销名称保留在 `mars_nomenclature.csv`，但不进入地图，
  清单见 `provenance.json` 的 `dropped`。
- 有些火星坑与月面坑以同一人物命名（如亨利、伽利略、卡西尼），LPND 对同一人名给出相同
  译法，因此字面重合；这些行仍然逐条取自 LPND 火星数据，不是从月面表复制。
- `tests/test_features.py` 逐条核对：每个 `name_zh` 必须与 LPND 行逐字相同；每个
  `kind` 必须是 LPND 类型表的键；每个分类中文名必须是 LPND 类型表的名称。

## 数据来源

| 来源 | 用途 | 链接 |
|---|---|---|
| IAU/USGS Gazetteer of Planetary Nomenclature | 位置、直径、类型、批准状态 | <https://planetarynames.wr.usgs.gov/SearchResults?Target=20_Mars> |
| LPND 月球与行星地名库 · 火星 | 地物中文名 | <https://lpnd.bao.ac.cn/#/placeName?id=6> |
| LPND 火星类型表 | 29 个类型与类型中文名 | <https://lpnd.bao.ac.cn/web/front/features/Mars/Mars> |
| USGS Mars nomenclature WFS | 面轮廓 | <https://planetarymaps.usgs.gov/cgi-bin/mapserv?map=/maps/mars/mars_nomen_wfs.map> |
| USGS 要素页内嵌 WKT | 线状地物轮廓 | `https://planetarynames.wr.usgs.gov/Feature/{id}` |

IAU/USGS 数据是美国联邦政府作品，属公有领域；LPND 译名使用时请注明来源。

## 重新构建

```bash
./.venv/bin/python tools/fetch_mars_data.py   # 下载并缓存源数据
./.venv/bin/python tools/build_mars_features.py
```

`fetch_mars_data.py` 是串行、限速、可断点续跑的：原始响应缓存在
`.cache/marsdata/`，重复运行不会再次请求已完成的页面。只想重建 JSON、不联网时，
直接运行 `build_mars_features.py`。构建脚本会同时写出 `provenance`，记录数量、
LPND 类型计数、未译名和已撤销名称。

`build_mars_features.py --check` 只读取现有 JSON 并打印分类与轮廓统计，不写文件。
