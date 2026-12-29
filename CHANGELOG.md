# PlanetPhase 1.1.0

## 桌面版

Windows x64 和 Apple 芯片 Mac 现在使用 C++17 处理星历、数据和文件操作，通过系统 WebView 显示与网页版共用的界面。基础包内置七颗行星的轻量数据、月相总览，以及覆盖 1976 年 12 月 27 日至 2076 年 12 月 27 日 UTC 的 DE440s 星历。

- Windows 10（1703 或更高版本）和 Windows 11 x64 使用 `PlanetPhase-1.1.0-windows-x64.zip`，需要 Microsoft Edge WebView2 Runtime。
- macOS 13 或更高版本的 Apple 芯片 Mac 使用 `PlanetPhase-1.1.0-macos-arm64.zip`。
- 两个平台共用 `PlanetPhase-moon-map.zip`。未安装时，详细月图入口置灰，仍可查看月相。需要详细月图时，将补充包原样放入程序旁的 `Data` 文件夹并重启。

解压后顶层只有程序和 `Data`。界面、基础地图与星历内置，应用可单独运行。离线操作手册见 `Data/README.md`，许可与署名见 `Data/NOTICE.txt`。

Windows 程序未签名，Mac 程序采用本地签名，未经 Apple 公证。下载后可使用 `SHA256SUMS` 校验文件。

## 地图与观测

- 天空图中的天体默认按观测地点和时刻显示，天顶向上。切换投影时，盘面朝向保持一致。
- 修正各行星墨卡托投影显示区域的宽高比。
- 月相通过彩色纹理和高程模拟光照。详细月图采用 LunarMap Lite 的 SLDEM / LOLA 连续全月晕渲，正面和背面共用一套瓦片。
- 桌面版支持地貌搜索、标注、剖面测量、图片导出、自定义高程、星历和高清离线包。

## 源码

本版源码包 `PlanetPhase-1.1.0-source.zip` 包含网页、C++ 桌面工程、数据处理工具、构建脚本及回归测试。大型数据和第三方依赖按仓库内的 README 准备。
