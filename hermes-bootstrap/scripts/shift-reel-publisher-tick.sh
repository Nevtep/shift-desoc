#!/usr/bin/env bash
# Hermes no-agent cron script for "Shift reel publisher" (SHI-373): runs `shift-instagram-publish.py advance` every tick.
# No LLM. Hermes delivers stdout verbatim and treats empty stdout as silent, so a tick with nothing to say prints nothing:
# "wait" (slot not reached yet, container still processing) and the flag-off refusal are dropped; everything else
# (published, failed, needs_human, lapsed, error, a refusal for another reason) is printed.
set -uo pipefail
export HOME="${HOME:-/opt/data}"
PUBLISH="${SHIFT_REEL_PUBLISH_SCRIPT:-/opt/shift-hermes/bootstrap/scripts/shift-instagram-publish.py}"
out="$(python3 "$PUBLISH" advance 2>&1)" || true
printf '%s\n' "$out" | grep -v -e '"state": "wait"' -e 'META_PUBLISH_ENABLED is not true' || true
exit 0
