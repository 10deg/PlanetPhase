#!/bin/zsh
set -eu
cd "${0:A:h}/.."
if [[ ! -f dist/PlanetPhase-Pages/index.html ]]; then
  print "找不到本地 Pages 目录，请先构建网页。"
  exit 1
fi
print "请在浏览器打开 http://127.0.0.1:8788/PlanetPhase/"
print "测试时保留本窗口，按 Control+C 停止本站点。"
if [[ -x .venv/bin/python ]]; then
  exec .venv/bin/python -B pages/serve.py
fi
exec /usr/bin/python3 -B pages/serve.py
