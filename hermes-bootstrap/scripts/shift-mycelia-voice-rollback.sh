#!/usr/bin/env bash
# Rollback of the Telegram voice: points Hermes tts.provider back to Piper (piper-es) and stops the resident
# ZONOS3 server so its memory is released. Identity assets and the profiles are left untouched.
#
#   shift-mycelia-voice-rollback.sh            # live config
#   HERMES_CONFIG=/path/config.yaml ...        # another config (tests)
set -uo pipefail
HERMES_HOME="${HERMES_HOME:-/opt/data}"
CONFIG="${HERMES_CONFIG:-$HERMES_HOME/config.yaml}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

[[ -f "$CONFIG" ]] || { echo "no config at $CONFIG" >&2; exit 1; }
cp -n "$CONFIG" "$CONFIG.pre-mycelia-rollback" 2>/dev/null || true
if grep -qE '^[[:space:]]*provider:[[:space:]]*mycelia-voice[[:space:]]*$' "$CONFIG"; then
  sed -i -E 's/^([[:space:]]*provider:[[:space:]]*)mycelia-voice[[:space:]]*$/\1piper-es/' "$CONFIG"
  echo "tts.provider set back to piper-es"
else
  echo "tts.provider was not mycelia-voice; nothing to change"
fi
python3 "$HERE/shift-mycelia-voice.py" stop 2>/dev/null || true
exit 0
