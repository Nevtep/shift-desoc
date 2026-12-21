#!/usr/bin/env bash
# Tests for the local voice stack (Piper TTS + faster-whisper STT pin):
# shift-voice-setup.sh is idempotent and never blocks boot, shift-piper-say.sh
# picks the audio format from the output extension, and the repo-managed
# config points Hermes at the installed script.
#
#   bash hermes-bootstrap/tests/voice-piper.test.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SETUP="$HERE/scripts/shift-voice-setup.sh"
SAY="$HERE/scripts/shift-piper-say.sh"
MANAGED="$HERE/managed-keys.yaml"
WORK="$(mktemp -d)"
export TMPDIR="$WORK/tmp"; mkdir -p "$TMPDIR"          # private: stale files elsewhere must not fail a check
trap 'rm -rf "$WORK"' EXIT
failures=0
pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1" >&2; failures=$((failures + 1)); }
check() { local name="$1"; shift; if "$@"; then pass "$name"; else fail "$name"; fi; }

# --- stubs: no network, no real Piper -------------------------------------
BIN="$WORK/bin"; mkdir -p "$BIN"
LOG="$WORK/calls.log"; : >"$LOG"
# uv: `uv venv <dir>` creates a venv whose python stubs `-m piper*` and `-c`.
cat >"$BIN/uv" <<STUB
#!/usr/bin/env bash
echo "uv \$*" >>"$LOG"
if [[ "\$1" == "venv" ]]; then
  dir="\${@: -1}"
  mkdir -p "\$dir/bin"
  cat >"\$dir/bin/python" <<PY
#!/usr/bin/env bash
echo "python \\\$*" >>"$LOG"
if [[ "\\\$1 \\\$2" == "-m piper.download_voices" ]]; then
  shift 2; dd=""; v=""
  while [[ \\\$# -gt 0 ]]; do case "\\\$1" in --download-dir) dd="\\\$2"; shift 2;; *) v="\\\$1"; shift;; esac; done
  mkdir -p "\\\$dd"; : >"\\\$dd/\\\$v.onnx"; : >"\\\$dd/\\\$v.onnx.json"
elif [[ "\\\$1" == "-m" && "\\\$2" == "piper" ]]; then
  dir=""; while [[ \\\$# -gt 0 ]]; do [[ "\\\$1" == "-d" ]] && dir="\\\$2"; shift; done
  n=0; while IFS= read -r line; do [[ -n "\\\$line" ]] || continue
    printf '%s' 'UklGRjgAAABXQVZFZm10IBAAAAABAAEAIlYAAESsAAACABAAZGF0YRQAAAABAAEAAQABAAEAAQABAAEAAQABAA==' | base64 -d >"\\\$dir/\\\$(printf '%04d' \\\$n).wav"; n=\\\$((n + 1)); done
fi
exit 0
PY
  chmod +x "\$dir/bin/python"
fi
exit 0
STUB
cat >"$BIN/ffmpeg" <<STUB
#!/usr/bin/env bash
echo "ffmpeg \$*" >>"$LOG"
out="\${@: -1}"; printf 'converted' >"\$out"
STUB
chmod +x "$BIN/uv" "$BIN/ffmpeg"
export PATH="$BIN:$PATH"
export HERMES_HOME="$WORK/home"; mkdir -p "$HERMES_HOME"
export SHIFT_VOICE_SKIP_STT=1   # STT pin is covered separately below

# 1. Fresh volume: venv, piper-tts pin and the Spanish voice are installed.
bash "$SETUP"
check "venv created"            test -x "$HERMES_HOME/piper/.venv/bin/python"
check "piper-tts installed"     grep -q "uv pip install .*piper-tts" "$LOG"
check "voice onnx downloaded"   test -f "$HERMES_HOME/piper/voices/es_AR-daniela-high.onnx"
check "voice config downloaded" test -f "$HERMES_HOME/piper/voices/es_AR-daniela-high.onnx.json"
check "say script installed"    test -x "$HERMES_HOME/scripts/shift-piper-say.sh"

# 2. Idempotent: a second run does no installs or downloads.
: >"$LOG"
bash "$SETUP"
check "second run installs nothing" bash -c "! grep -q -E 'uv (venv|pip)|download_voices' '$LOG'"

# 3. A broken install never blocks boot (exit 0 + warning on stderr).
rm -rf "$HERMES_HOME/piper"
cat >"$WORK/failbin-uv" <<'STUB'
#!/usr/bin/env bash
exit 1
STUB
mkdir -p "$WORK/failbin"; cp "$WORK/failbin-uv" "$WORK/failbin/uv"; chmod +x "$WORK/failbin/uv"
set +e; PATH="$WORK/failbin:$PATH" bash "$SETUP" 2>"$WORK/fail.err"; rc=$?; set -e
check "failed install still exits 0" test "$rc" -eq 0
check "failed install warns"         grep -q "WARNING" "$WORK/fail.err"

# 4. say.sh: output format follows the extension.
bash "$SETUP"   # restore after the failure case
printf 'Hola' >"$WORK/in.txt"
bash "$SAY" "$WORK/in.txt" "$WORK/out.wav"
check "wav is written as is"  grep -q RIFF "$WORK/out.wav"
: >"$LOG"
bash "$SAY" "$WORK/in.txt" "$WORK/out.ogg"
check "ogg goes through libopus" grep -q "libopus" "$LOG"
check "ogg output exists"        test -s "$WORK/out.ogg"
check "no temp wav left behind"  bash -c "! ls '${TMPDIR:-/tmp}'/shift-piper.*.wav >/dev/null 2>&1"

# 4b. Profiles run with HERMES_HOME=<root>/profiles/<name>: the managed command
#     pins the shared Piper dir, and the script must honour it from there.
PROFILE_HOME="$WORK/profile-home"; mkdir -p "$PROFILE_HOME"
HERMES_HOME="$PROFILE_HOME" SHIFT_PIPER_DIR="$WORK/home/piper" bash "$SAY" "$WORK/in.txt" "$WORK/profile.wav"
check "profile run uses the shared Piper dir" grep -q RIFF "$WORK/profile.wav"

# 4c. A stale version marker must not survive a failed rebuild, or the next
#     boot would consider the broken venv installed.
mkdir -p "$WORK/pipfail"
cat >"$WORK/pipfail/uv" <<'STUB'
#!/usr/bin/env bash
if [[ "$1" == "venv" ]]; then dir="${@: -1}"; mkdir -p "$dir/bin"; printf '#!/usr/bin/env bash\nexit 0\n' >"$dir/bin/python"; chmod +x "$dir/bin/python"; exit 0; fi
exit 1   # `uv pip install` fails (offline)
STUB
chmod +x "$WORK/pipfail/uv"
rm -rf "$HERMES_HOME/piper"; mkdir -p "$HERMES_HOME/piper"
printf '1.8.0\n' >"$HERMES_HOME/piper/.piper-tts-version"   # marker matches, interpreter missing
PATH="$WORK/pipfail:$PATH" bash "$SETUP" 2>/dev/null
check "failed rebuild clears the stale marker" test ! -f "$HERMES_HOME/piper/.piper-tts-version"
bash "$SETUP"   # recover with working stubs
check "next boot repairs the install" test "$(cat "$HERMES_HOME/piper/.piper-tts-version")" = "1.8.0"

# 4d. STT repair: the lazy-packages target is re-stamped through Hermes' own
#     helper BEFORE installing, so a later lazy install does not wipe the pin.
STT_LOG="$WORK/stt.log"; : >"$STT_LOG"
cat >"$WORK/fakepy" <<STUB
#!/usr/bin/env bash
echo "py \$*" >>"$STT_LOG"
[[ "\$*" == *"_ensure_target_ready"* ]] && exit 0
[[ "\$*" == *"import av"* ]] && exit 1     # PyAV pin missing -> repair path
exit 0
STUB
chmod +x "$WORK/fakepy"
cat >"$WORK/bin/uv-stt" <<STUB
STUB
rm -f "$WORK/bin/uv-stt"
: >"$LOG"
SHIFT_VOICE_SKIP_STT= SHIFT_HERMES_PYTHON="$WORK/fakepy" bash "$SETUP"
check "target prepared with the Hermes helper" grep -q "_ensure_target_ready" "$STT_LOG"
check "pin installed into lazy-packages"       grep -q "uv pip install .*--target .*lazy-packages.*av>=11,<17" "$LOG"
helper_line=$(grep -n "_ensure_target_ready" "$STT_LOG" | head -1 | cut -d: -f1)
check "helper ran before the import check"     test "$helper_line" -lt "$(grep -n 'import av' "$STT_LOG" | head -1 | cut -d: -f1)"

# 5. Repo-managed config wires Hermes to the installed script.
check "piper-es stays declared as the fallback command provider" grep -q "^    piper-es:" "$MANAGED"
check "tts provider is the Mycelia voice (ZONOS3, identity C)" grep -q "^  provider: mycelia-voice" "$MANAGED"
check "mycelia-voice command goes through the installed say script" grep -q "scripts/shift-mycelia-voice-say.sh {input_path} {output_path}" "$MANAGED"
check "mycelia-voice delivers voice bubbles and has an idle timeout" bash -c "sed -n '/^    mycelia-voice:/,/^[a-z]/p' \"$MANAGED\" | grep -q 'voice_compatible: true'"
check "command points at installed script"   grep -q 'scripts/shift-piper-say.sh {input_path} {output_path}' "$MANAGED"
check "command pins the shared Piper dir"    grep -q 'command: SHIFT_PIPER_DIR=/opt/data/piper /opt/data/scripts/shift-piper-say.sh' "$MANAGED"
check "stt provider is pinned to local"      grep -q "provider: local" "$MANAGED"
check "voice-bubble delivery enabled"        grep -q "voice_compatible: true" "$MANAGED"
check "stt language is Spanish"              grep -q "language: es" "$MANAGED"

# 6. The setup script is wired into bootstrap and covered by doctor.
BOOT="$HERE/../scripts/bootstrap.sh"
check "bootstrap runs the voice setup" grep -q "shift-voice-setup.sh" "$BOOT"
check "doctor checks the voice stack"  grep -q "voice-piper" "$HERE/../scripts/doctor.sh"

# 7. Piper has its own time budget: a hung synthesis is killed, and voice + Piper always fit inside the Hermes timeout.
HANG="$(mktemp -d "${TMPDIR:-/tmp}/piper-hang.XXXXXX")"
printf '#!/usr/bin/env bash\nsleep 60\n' > "$HANG/python3"; chmod +x "$HANG/python3"
printf 'hola\n' > "$HANG/in.txt"
t0=$SECONDS
rc=0
PATH="$HANG:$PATH" SHIFT_PIPER_BUDGET_S=1 bash "$SAY" "$HANG/in.txt" "$HANG/out.wav" >/dev/null 2>&1 || rc=$?
elapsed=$((SECONDS - t0))
check "a hung Piper is stopped by its own budget (exit non-zero)" test "$rc" -ne 0
check "and it is stopped within the budget plus the kill grace" test "$elapsed" -le 12
rm -rf "$HANG"
check "the default Piper budget is 60 s" grep -q 'SHIFT_PIPER_BUDGET_S:-60' "$SAY"
SAYM="$HERE/scripts/shift-mycelia-voice-say.sh"
voice_budget=$(grep -o 'SHIFT_MYCELIA_VOICE_BUDGET_S:-[0-9]*' "$SAYM" | grep -o '[0-9]*$')
piper_budget=$(grep -o 'SHIFT_PIPER_BUDGET_S:-[0-9]*' "$SAY" | grep -o '[0-9]*$')
hermes_timeout=$(sed -n '/^    mycelia-voice:/,/^[a-z]/p' "$MANAGED" | grep -o 'timeout: [0-9]*' | head -1 | grep -o '[0-9]*$')
check "voice budget + Piper budget + both kill graces leave at least 20 s inside the Hermes timeout" \
  test "$((voice_budget + 5 + piper_budget + 5 + 20))" -le "$hermes_timeout"

# 8. Long replies are split by Hermes into chunks that each fit the voice budgets (measured on this host: ZONOS3 about
#    64 s for 960 characters, Piper about 41 s; a 2160 character chunk made Piper hit its 60 s limit, SHI-371).
chunk_limit() { sed -n "/^    $1:/,/^    [a-z]/p" "$MANAGED" | grep -o 'max_text_length: [0-9]*' | head -1 | grep -o '[0-9]*$' || true; }
for prov in mycelia-voice piper-es; do
  limit="$(chunk_limit "$prov")"
  check "$prov declares max_text_length" test -n "$limit"
  case "$prov" in mycelia-voice) ceiling=600 ;; *) ceiling=900 ;; esac
  check "$prov chunks are at most $ceiling characters" test "${limit:-99999}" -le "$ceiling"
done

echo
if [[ "$failures" -ne 0 ]]; then echo "$failures failure(s)" >&2; exit 1; fi
echo "all voice-piper checks passed"
