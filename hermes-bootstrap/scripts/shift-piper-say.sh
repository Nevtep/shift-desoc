#!/usr/bin/env bash
# Local Spanish text-to-speech for Hermes (command TTS provider "piper-es").
# Hermes calls:  shift-piper-say.sh {input_path} {output_path}
# The output format follows the extension (.wav as is, .ogg/.opus via libopus
# for Telegram voice bubbles, anything else through ffmpeg).
set -euo pipefail

HERMES_HOME="${HERMES_HOME:-/opt/data}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PIPER_DIR="${SHIFT_PIPER_DIR:-$HERMES_HOME/piper}"
VOICE="${SHIFT_PIPER_VOICE:-es_AR-daniela-high}"
usage="usage: shift-piper-say.sh <input.txt> <output.wav|ogg|opus|mp3>"
input="${1:?$usage}"
output="${2:?$usage}"

# Same one-voice-note budget as the Mycelia voice (SHI-376), unless the voice wrapper already counted this text.
if [[ -z "${SHIFT_VOICE_GUARDED:-}" ]]; then
  timeout --kill-after=1 3 python3 "$HERE/shift-voice-brief.py" guard "$input" "$output" >/dev/null 2>&1; [[ $? -eq 3 ]] && exit 3  # a hung guard costs 3 s, never the budget
fi

tmp="$(mktemp --suffix=.wav "${TMPDIR:-/tmp}/shift-piper.XXXXXX")"
trap 'rm -f "$tmp"' EXIT

# shift-voice-compose.py applies the pronunciation dictionary, splits the text
# into clauses and puts a pause after each one; piper itself reads each clause.
# Piper gets its own time budget so a hung synthesis can never outlast the Hermes TTS timeout: the Mycelia voice script
# spends at most 85 s + 5 s and Piper 60 s + 5 s after it, which leaves 20 s of margin inside the 180 s of Hermes.
PIPER_BUDGET_S="${SHIFT_PIPER_BUDGET_S:-60}"
SHIFT_PIPER_DIR="$PIPER_DIR" SHIFT_PIPER_VOICE="$VOICE" \
  timeout --kill-after=5 "$PIPER_BUDGET_S" python3 "$HERE/shift-voice-compose.py" "$input" "$tmp" >/dev/null 2>&1

case "$output" in
  *.wav) cp "$tmp" "$output" ;;
  *.ogg | *.opus) ffmpeg -y -loglevel error -i "$tmp" -c:a libopus -b:a 48k "$output" ;;
  *) ffmpeg -y -loglevel error -i "$tmp" "$output" ;;
esac
