#!/bin/sh
set -eu
cd "$(dirname "$0")"
exec ./.venv/bin/python web/planet_server.py --port 8771 --home-planet venus "$@"
