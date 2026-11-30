#!/usr/bin/env bash
# The gateway healthcheck runs as root. It must go through the image's
# privilege-drop shim, or it leaves root-owned logs the gateway cannot write.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
check="$(sed -n '/^    healthcheck:/,/^volumes:/p' "$root/docker-compose.hermes.yml")"

grep -qE '^ +- /opt/hermes/bin/hermes$' <<<"$check" ||
  { echo "FAIL: healthcheck must call /opt/hermes/bin/hermes" >&2; exit 1; }
! grep -q '/opt/hermes/\.venv/bin/hermes' <<<"$check" ||
  { echo "FAIL: healthcheck bypasses the privilege-drop shim" >&2; exit 1; }
echo "PASS: compose healthcheck"
