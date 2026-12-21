#!/usr/bin/env bash
# Hermes command TTS provider "mycelia-voice":  shift-mycelia-voice-say.sh {input_path} {output_path}
# Spanish voice of Mycelia (identity C, profile telegram_conversational). If the voice cannot be produced it falls
# back to Piper and logs the incident, so a reply never goes without audio because of a voice failure.
set -uo pipefail
HERMES_HOME="${HERMES_HOME:-/opt/data}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
usage="usage: shift-mycelia-voice-say.sh <input.txt> <output.wav|ogg|opus|mp3>"
input="${1:?$usage}"; output="${2:?$usage}"

if python3 "$HERE/shift-mycelia-voice.py" say telegram_conversational "$input" "$output" >/dev/null 2>"${TMPDIR:-/tmp}/mycelia-voice.err"; then
  exit 0
fi
mkdir -p "$HERMES_HOME/voices/state"
printf '%s provider=say error=%s\n' "$(date +%Y-%m-%dT%H:%M:%S%z)" "$(head -c 300 "${TMPDIR:-/tmp}/mycelia-voice.err" | tr '\n' ' ')" \
  >>"$HERMES_HOME/voices/state/incidents.log"
SHIFT_PIPER_DIR="${SHIFT_PIPER_DIR:-$HERMES_HOME/piper}" exec bash "$HERE/shift-piper-say.sh" "$input" "$output"
