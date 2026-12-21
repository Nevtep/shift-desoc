#!/usr/bin/env bash
# Hermes command TTS provider "mycelia-voice":  shift-mycelia-voice-say.sh {input_path} {output_path}
# Spanish voice of Mycelia (identity C, profile telegram_conversational). If the voice cannot be produced it falls
# back to Piper and logs the incident, so a reply never goes without audio because of a voice failure.
set -uo pipefail
HERMES_HOME="${HERMES_HOME:-/opt/data}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
usage="usage: shift-mycelia-voice-say.sh <input.txt> <output.wav|ogg|opus|mp3>"
input="${1:?$usage}"; output="${2:?$usage}"

# The voice gets a fixed budget (lock wait, server start and synthesis together). Hermes kills this command at its own
# timeout (managed-keys.yaml), so the budget plus the Piper fallback (60 s, its own timeout) must always fit inside it.
BUDGET_S="${SHIFT_MYCELIA_VOICE_BUDGET_S:-85}"

# One voice note per reply, 40 s at most (SHI-376): a reply that needs more gets no audio, not a cut one, and the
# written reply still goes out. The refusal is not a voice failure, so Piper does not answer either.
if [[ -z "${SHIFT_VOICE_GUARDED:-}" ]]; then
  guard_msg="$(timeout --kill-after=1 3 python3 "$HERE/shift-voice-brief.py" guard "$input" "$output" 2>&1 >/dev/null)"; grc=$?
  if [[ $grc -eq 3 ]]; then  # only the budget refuses; a broken guard must never silence the voice
    mkdir -p "$HERMES_HOME/voices/state"
    printf '%s provider=brief error=%s\n' "$(date +%Y-%m-%dT%H:%M:%S%z)" "$(head -c 300 <<<"$guard_msg" | tr '\n' ' ')" \
      >>"$HERMES_HOME/voices/state/incidents.log"
    exit "$grc"
  fi
fi
export SHIFT_VOICE_GUARDED=1

err="$(mktemp "${TMPDIR:-/tmp}/mycelia-voice.XXXXXX")"
trap 'rm -f "$err"' EXIT
timeout --kill-after=5 "$BUDGET_S" python3 "$HERE/shift-mycelia-voice.py" say telegram_conversational "$input" "$output" >/dev/null 2>"$err"
rc=$?
if [[ $rc -eq 0 ]]; then
  exit 0
fi
[[ $rc -eq 124 || $rc -eq 137 ]] && echo "voice timed out after ${BUDGET_S} s" >>"$err"
mkdir -p "$HERMES_HOME/voices/state"
printf '%s provider=say error=%s\n' "$(date +%Y-%m-%dT%H:%M:%S%z)" "$(head -c 300 "$err" | tr '\n' ' ')" \
  >>"$HERMES_HOME/voices/state/incidents.log"
# the trap removes the error file; Piper runs as a child so the trap still fires
SHIFT_PIPER_DIR="${SHIFT_PIPER_DIR:-$HERMES_HOME/piper}" bash "$HERE/shift-piper-say.sh" "$input" "$output"
