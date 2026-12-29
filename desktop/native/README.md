# PlanetPhase 轻量桌面版

[使用说明](USAGE.md)介绍安装、月图补充包、地图导出和本地数据管理。Windows x64 通过 WebView2 加载界面，Apple 芯片 Mac 使用 WKWebView。两个平台复用 [web/map](../../web/map) 的布局、样式、交互、光照和绘图代码，调用同一个 C++17 数据服务。运行时无需 Python、Tauri 或本机 HTTP 端口。

## 代码与数据

- [build.py](build.py) 从九份低分辨率地图、DE440s 和 IERS B 生成共用数据。高程及补缺掩码采用无损预测编码。前端文件从原版复制，桌面操作通过 [bridge.js](../tauri/src/bridge.js) 发送至本机窗口。
- [astronomy.hpp](src/astronomy.hpp) 和 [projection.hpp](src/projection.hpp) 处理星历、观测站、升落、天体朝向和剖面采样。IAU 自转系数由构建脚本从现有观测模块读取。
- [service.hpp](src/service.hpp) 提供页面、地貌、星历、地图瓦片和测量接口。安装补充包后读取 LunarMap Lite 的六级连续晕渲图。基础包只开放月相总览。
- [sources.hpp](src/sources.hpp)、[geotiff.hpp](src/geotiff.hpp) 和 [offline.hpp](src/offline.hpp) 负责导入、校验、持久化和恢复数据。导入成功后才切换数据。个人设置与旧桌面版分开保存。
- [windows.cpp](src/windows.cpp) 和 [mac.mm](src/mac.mm) 创建窗口并处理系统文件选择、导出和离线请求。数据任务在后台队列执行。

## 分发目录

基础 ZIP 解压后，`PlanetPhase/` 中只保留 `PlanetPhase.exe` 或 `PlanetPhase.app`，以及同级的 `Data/`。应用不依赖这个外部目录即可启动。Windows 使用 RCDATA 嵌入界面和基础数据，Mac 将同一批文件置于签名包的 `Contents/Resources/`。构建时从轻量地图数据库提取原始 WebP 瓦片，运行时按需直接读取，避免在安装目录生成散文件。

`Data/README.md` 来自 [USAGE.md](USAGE.md)，`Data/NOTICE.txt` 合并项目、数据和第三方组件的许可。可选月图、高清包和自备文件统一放在这里。旧版程序旁的补充包仍受支持。

## 准备构建环境

在仓库根目录创建 Python 3.9–3.12 虚拟环境，激活后执行下列命令。运行桌面程序时不需要 Python。

```sh
python -m pip install -r requirements.txt
python -B desktop/native/dependencies.py --download
```

脚本下载 ERFA、zlib 和 nlohmann/json，按 [dependencies.sha256](dependencies.sha256) 校验后解压。离线构建时，将同名源码包放入 `.cache/planetphase-toolchain/cpp/`，省略 `--download`。Windows 还需要 `Microsoft.Web.WebView2.1.0.3537.50.nupkg`，缺失时构建脚本会从 NuGet 获取并校验。可用环境变量 `PLANETPHASE_TOOLCHAIN` 指定包含 `cpp/` 的工具目录。

- 在 Apple 芯片 Mac 上使用 Apple Command Line Tools 和 arm64 Python，编译目标为 macOS 13.0。只检查编译时运行 `python -B desktop/native/build.py libs mac`。
- 在 Windows x64 开发者命令提示符中配置 Visual C++、Windows SDK 和 LLVM，确保能调用 clang、llvm-lib、llvm-rc 和 lld-link。只检查编译时运行 `python -X utf8 desktop/native/build.py libs win`。
- 在 Mac 上交叉编译 Windows 时，将 LLVM 工具放入工具目录的 `llvm/bin/`，将 xwin 准备的 CRT 和 SDK 放入 `xwin/xwin/crt/` 和 `xwin/xwin/sdk/`。具体目录见 [build_libs.py](build_libs.py)。

## 打包

源码包含压缩的地貌目录。完整打包还需要外部数据。

1. 按[项目说明](../../README.md#数据下载)准备原始影像、高程、木星云图和完整缓存。将 JPL 星历放入 `kernels/de440s.bsp`。
2. 按[独立数据包说明](../../data/LOW_RESOLUTION.md)运行 `tools/build_lowres_data.py`。参数 `--lunar-lite` 指向 LunarMap Lite 中含 `SLDEM-500m-Q80.lmap` 的 `Lite/kernels/`，保留其仓库的 `LICENSE` 和 `Lite/src/ACKNOWLEDGEMENTS.md`。若已取得九份 ZIP 及其校验清单，直接放入 `dist/lowres/` 即可。
3. 按目标平台选择下列一条命令。Mac 上的完整构建同时生成两个平台的包和用于回归测试的程序。

```sh
# Apple 芯片 Mac
python -B desktop/native/build.py libs data assets test mac package
# Windows x64
python -X utf8 desktop/native/build.py libs data assets win package
# 在 Apple 芯片 Mac 上同时打包两个平台
python -B desktop/native/build.py
```

输出目录为 `dist/v1.1.0/`，包括所选平台的 `PlanetPhase-1.1.0-macos-arm64.zip` 或 `PlanetPhase-1.1.0-windows-x64.zip`、通用的 `PlanetPhase-moon-map.zip` 和各自的 SHA-256 文件。月图补充包保留固定文件名，以便程序启动时识别。数据和依赖未变时，双平台增量构建可使用 `build.py assets test mac win package`。

## 回归验证

完整构建后，安装 Python Playwright 和 Chromium，准备 `kernels/Venus_Magellan_Topography_Global_4641m_v02.tif`。若有 `dist/PlanetPhase-offline-data.zip`，可加 `--hd` 核验高清包的导入、重启、损坏回退和放入 `Data` 自动加载的用法。

```sh
.venv/bin/python -B desktop/native/verify.py --hd
```

[verify.py](verify.py) 对照原版数据服务检查四套地貌目录及预览、天空位置和测量结果。在 Chromium 中对照 26 个界面状态，并运行原版桌面操作脚本。Mac 实际加载解压后的应用，测试基础及补充包模式，并用独立的测试程序验证 PNG 和标签文件。测试只使用临时用户目录。

Windows 的自动检查覆盖 PE 架构、导入库和 RCDATA 资源。测试从真实 EXE 读取全部内置资源，逐一比对 Mac 应用包，再交给同一套 C++ 服务执行界面回归。需在 Windows 主机上另验 WebView2 启动、缩放、输入法和原生对话框。程序带 `--smoke-test` 启动时检查总览加载并返回进程退出码。临时构建目录为 `.cache/native/`，可在验证后移走。
