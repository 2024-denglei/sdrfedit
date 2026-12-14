#!/usr/bin/env bash
# Optional host-only network settings for a native Uvicorn process.
set -euo pipefail
cd "$(dirname "$0")/../backend"
python="${SDRF_PYTHON:-.venv/bin/python}"
network_file="${SDRF_NETWORK_ENV-${XDG_CONFIG_HOME:-$HOME/.config}/sdrfedit/network.env}"
if [[ -n "$network_file" && -f "$network_file" ]]; then
  exec "$python" -m dotenv -f "$network_file" run --override -- "$python" -m uvicorn app.main:app "$@"
fi
if [[ -n "${SDRF_NETWORK_ENV:-}" ]]; then
  echo "Missing network configuration: $network_file" >&2
  exit 1
fi
exec "$python" -m uvicorn app.main:app "$@"
