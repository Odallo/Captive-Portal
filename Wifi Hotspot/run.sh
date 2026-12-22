#!/usr/bin/env bash
# Harborline Guest Wi-Fi — demo captive portal
set -euo pipefail
cd "$(dirname "$0")"
exec python3 server.py "$@"
