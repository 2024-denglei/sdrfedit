#!/usr/bin/env bash
# Publish the committed Angular bundle into the Nginx document root.
set -euo pipefail

PROJECT_ROOT="${SDRF_PROJECT_ROOT:-/opt/sdrfedit}"
SOURCE="$PROJECT_ROOT/dist/sdrf-editor/browser"
SITE_HOST="${SDRF_SITE_HOST:?Set SDRF_SITE_HOST to the deployment hostname}"
[[ "$SITE_HOST" =~ ^[a-zA-Z0-9][a-zA-Z0-9.-]*$ ]] || { echo "Invalid SDRF_SITE_HOST" >&2; exit 1; }
WEB_ROOT="${SDRF_WEB_ROOT:-/www/wwwroot/$SITE_HOST}"

if [[ ! -f "$SOURCE/index.html" || ! -f "$SOURCE/main.js" ]]; then
  echo "missing frontend build in $SOURCE" >&2
  exit 1
fi

mkdir -p "$WEB_ROOT"
cp -a "$SOURCE/." "$WEB_ROOT/"
# Optional public settings are owned by this host and stored outside the web root.
if [[ -n "${SDRF_RUNTIME_CONFIG:-}" ]]; then
  install -m 0644 "$SDRF_RUNTIME_CONFIG" "$WEB_ROOT/assets/sdrf-config.js"
fi

# Exercise the same virtual host and API path users reach. Static files do not
# require an Nginx reload.
curl --noproxy '*' -fsS -H "Host: $SITE_HOST" http://127.0.0.1/ >/dev/null
curl --noproxy '*' -fsS -H "Host: $SITE_HOST" http://127.0.0.1/api/health >/dev/null

echo "frontend deployed to $WEB_ROOT"
