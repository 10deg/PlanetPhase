# 构建与测试 PlanetPhase Pages

[使用说明](README.md) · [在线版](https://10deg.github.io/PlanetPhase/) · [部署文件](https://github.com/10deg/PlanetPhase/tree/gh-pages)

## 直接试用静态站点

在仓库根目录执行下面的命令，把已部署的静态文件检出到一个空目录。这个方法只需要 Git 和 Python，会同时取回月面地图 ZIP。用浏览器访问正式站点时，月图仍为可选下载。

```sh
git clone --depth 1 --single-branch --branch gh-pages https://github.com/10deg/PlanetPhase.git dist/PlanetPhase-Pages
python3 -B pages/serve.py
```

在浏览器打开 [http://127.0.0.1:8788/PlanetPhase/](http://127.0.0.1:8788/PlanetPhase/)。Mac 上也可以双击 [启动本地测试.command](启动本地测试.command)。按 Ctrl+C 停止服务。测试离线访问时，先等基础数据缓存完成，再停止服务并刷新同一网址。使用其他端口会建立另一份站点存储。

## 从 main 源码构建

使用干净的 `main` 工作目录。打包会更新 `dist/PlanetPhase-Pages/` 下的站点文件，并清理不再引用的旧数据分包。若要保留上一步下载的部署副本，请将其移到其他目录。

### 1. 准备工具

使用 Python 3.9–3.12、Node.js 和已激活的 Emscripten SDK 4.0.15。确认 `emcc`、`em++`、`node` 都能在当前终端中执行。以下命令从仓库根目录运行。

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
python -m pip install playwright
python -m playwright install chromium
```

首次编译需要联网。[compile.py](compile.py) 下载并校验 SQLite、PicoSHA2 和 stb_image。ERFA、zlib、minizip 及 nlohmann/json 使用[桌面构建依赖](../desktop/native/dependencies.py)。生成的编译文件保存在 `.cache/` 中。

### 2. 准备地图、星历和许可

可直接使用 [桌面版 v1.1.0 的发布文件](https://github.com/10deg/PlanetPhase/releases/tag/v1.1.0) 作为数据源，无需运行 Mac 应用或下载原始高分辨率影像。将以下三个文件放在 `dist/v1.1.0/`。

- [PlanetPhase-1.1.0-macos-arm64.zip](https://github.com/10deg/PlanetPhase/releases/download/v1.1.0/PlanetPhase-1.1.0-macos-arm64.zip) 提供内置轻量地图、IERS、百年 DE440s、元数据和许可。
- [PlanetPhase-moon-map.zip](https://github.com/10deg/PlanetPhase/releases/download/v1.1.0/PlanetPhase-moon-map.zip) 作为网站的可选月图下载文件，保留 ZIP。
- [SHA256SUMS](https://github.com/10deg/PlanetPhase/releases/download/v1.1.0/SHA256SUMS) 用于核对两个文件。本地桌面构建生成的同名 ZIP 校验文件 `.sha256` 也可以使用。

以下命令核对文件并解压 Mac 包。请使用空的 `dist/pages-input/` 目录。

```sh
python - <<'PY'
from hashlib import sha256
from pathlib import Path
from zipfile import ZipFile

base = Path("dist/v1.1.0")
mac = "PlanetPhase-1.1.0-macos-arm64.zip"
expected = {name: digest for digest, name in
            (line.split() for line in (base / "SHA256SUMS").read_text().splitlines() if line.strip())}
for name in (mac, "PlanetPhase-moon-map.zip"):
    if sha256((base / name).read_bytes()).hexdigest() != expected[name]:
        raise SystemExit(f"{name} 校验失败")
with ZipFile(base / mac) as package:
    package.extractall("dist/pages-input")
PY
```

### 3. 编译和打包

```sh
python -B pages/package.py \
  --resources dist/pages-input/PlanetPhase/PlanetPhase.app/Contents/Resources \
  --notice dist/pages-input/PlanetPhase/Data/NOTICE.txt
python -B pages/serve.py
```

已在仓库内完成 [Mac 桌面构建](../desktop/native/README.md) 时可以省略两个路径参数。默认从 `dist/PlanetPhase-macos-arm64-cpp/` 读取应用和许可。只改前端且已有本机编译缓存时，可加 `--reuse-core`。改动 C++、自转系数或编译选项后请重新编译。

| 构建产物 | 用途 |
| --- | --- |
| `dist/PlanetPhase-Pages/` | 部署到 `gh-pages` 的静态文件，包含使用说明和可选月图 ZIP。通过 HTTPS 或本机回环地址提供服务 |
| `dist/PlanetPhase-offline.html` | 单文件离线版，内嵌界面、计算模块和完整基础数据。首次打开即可断网使用，详细月图通过灰色「月球」入口导入本地 ZIP |

加 `--site-only` 可跳过单文件版。部分浏览器会限制本地 HTML 保存数据，此时可用上面的本地站点。打包命令不会上传 GitHub。

## 验证与性能对比

构建完整站点和单文件版后执行以下命令。测试使用临时端口和一次性浏览器配置。

```sh
python -B pages/verify.py
```

- 默认验证手机时间栏对齐、地图返回、短网址和刷新、首次缓存、星历边界、月图安装和移除、断网冷启动、各天体投影、搜索、测量、导出及单文件导入。
- `--sources` 额外验证自定义数据导入和复位。准备 `kernels/de440s.bsp` 和 `kernels/Venus_Magellan_Topography_Global_4641m_v02.tif`。加 `--hd /path/to/PlanetPhase-offline-data.zip` 还可验证高清整包。
- `python -B pages/benchmark.py --rate 1.5` 在共享 1.5 MiB/s 的本地模拟网络中，对比 1.1.1 整包版和当前构建。脚本比较首屏和完整缓存用时、断网重启、打开月图、星历边界及四个盘面。默认读取 Git 历史中的 `9dc9856`。浅克隆可用 `--baseline` 指定 1.1.1 静态文件目录。

## 源码与发布

- [browser.cpp](browser.cpp) 把[桌面 C++ 服务](../desktop/native/src/service.hpp)编译为 WebAssembly。[worker.js](worker.js) 在后台线程处理星历和地图，使用 IndexedDB 保存自选数据，大型高清包借助浏览器私有文件系统读写。
- [bridge.js](bridge.js) 将[共用界面](../web/map)的请求和历史导航连接到浏览器数据服务。变更观测条件只更新当前历史条目。主动复制视图时才生成完整参数链接。
- [package.py](package.py) 用 jplephem 按五年分段保留 DE440s 的原始记录。各段前后分别预留 42 天和 6 天，供月龄、升落、时区与光行时计算使用，首末段以原始范围为限。单文件版使用连续星历。
- [assets.js](assets.js) 优先读取相位、计算模块和对应年份的星历，随后按需加载或后台缓存其余分包。[sw.js](sw.js) 校验并切换网页版本，复用已有数据。可选月图和分支说明不参与基础缓存。
- 发布时同步更新 [package.py](package.py) 的 `PAGES_VERSION` 和 [README.md](README.md) 标题。源码、说明和回归测试放在 `main`，构建目录内的静态文件放在 `gh-pages`。桌面应用版本独立管理。
