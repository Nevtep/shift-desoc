#!/usr/bin/env bash
# Tests for the Mycelia voice installer (shift-mycelia-voice-setup.sh): idempotent, never blocks a boot,
# verifies checksums, restores identity assets from a tarball and rolls back to Piper.
#
#   bash hermes-bootstrap/tests/mycelia-voice-setup.test.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SETUP="$HERE/scripts/shift-mycelia-voice-setup.sh"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
failures=0
pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1" >&2; failures=$((failures + 1)); }
check() { local n="$1"; shift; if "$@"; then pass "$n"; else fail "$n"; fi; }

export HERMES_HOME="$WORK/home"; mkdir -p "$HERMES_HOME/scripts"
export SHIFT_MYCELIA_VOICE_SKIP_RUNTIME=1          # no 1.2 GB runtime in tests

# a fake backup of the identity: master WAV, embedding, manifest
SRC="$WORK/src/v2/zonos-conditioning/C"; mkdir -p "$SRC" "$WORK/src/v1/qwen/ref"
printf 'master' >"$WORK/src/v1/qwen/ref/C-s11.wav"; printf 'emb' >"$SRC/C_master.embedding.npy"
(cd "$WORK/src" && find . -type f ! -name MANIFEST.sha256 | sort | xargs sha256sum >MANIFEST.sha256 && tar czf "$WORK/identity.tgz" .)

check "installs the provider, oral adapter, config and dictionary" bash -c '
  SHIFT_MYCELIA_VOICE_ARCHIVE="'"$WORK"'/identity.tgz" bash "'"$SETUP"'" >/dev/null 2>&1
  for f in scripts/shift-mycelia-voice.py scripts/shift-voice-oral.py scripts/shift-mycelia-voice-dictionary.tsv voices/mycelia-voice.json; do
    test -s "'"$HERMES_HOME"'/$f" || exit 1; done'
check "restores the identity assets from the archive" test -s "$HERMES_HOME/voices/mycelia/v2/zonos-conditioning/C/C_master.embedding.npy"
check "restore verifies the manifest" bash -c 'cd "'"$HERMES_HOME"'/voices/mycelia" && sha256sum -c MANIFEST.sha256 --quiet'

before="$(find "$HERMES_HOME" -type f -exec sha256sum {} + | sort | sha256sum)"
check "second run changes nothing (idempotent)" bash -c '
  SHIFT_MYCELIA_VOICE_ARCHIVE="'"$WORK"'/identity.tgz" bash "'"$SETUP"'" >/dev/null 2>&1
  [ "$(find "'"$HERMES_HOME"'" -type f -exec sha256sum {} + | sort | sha256sum)" = "'"$before"'" ]'

echo "tampered" >"$HERMES_HOME/voices/mycelia/v2/zonos-conditioning/C/C_master.embedding.npy"
check "a corrupted asset is detected and the run still exits 0" bash -c '
  SHIFT_MYCELIA_VOICE_ARCHIVE="'"$WORK"'/identity.tgz" bash "'"$SETUP"'" 2>&1 | grep -q "WARNING"; exit "${PIPESTATUS[0]}"'

check "a missing archive and runtime warn but never fail the boot" bash -c '
  rm -rf "'"$HERMES_HOME"'/voices"; SHIFT_MYCELIA_VOICE_ARCHIVE=/nonexistent bash "'"$SETUP"'" >/dev/null 2>&1'

check "never overwrites a live identity with an older archive" bash -c '
  mkdir -p "'"$HERMES_HOME"'/voices/mycelia/v2"; echo live >"'"$HERMES_HOME"'/voices/mycelia/v2/live.txt"
  SHIFT_MYCELIA_VOICE_ARCHIVE="'"$WORK"'/identity.tgz" bash "'"$SETUP"'" >/dev/null 2>&1
  grep -q live "'"$HERMES_HOME"'/voices/mycelia/v2/live.txt"'

# rollback: switching the managed provider back to piper-es
check "rollback script points tts.provider back to piper-es" bash -c '
  printf "tts:\n  provider: mycelia-voice\n" >"'"$WORK"'/config.yaml"
  HERMES_CONFIG="'"$WORK"'/config.yaml" bash "'"$HERE"'/scripts/shift-mycelia-voice-rollback.sh" >/dev/null 2>&1
  grep -q "provider: piper-es" "'"$WORK"'/config.yaml"'

if [[ "$failures" -gt 0 ]]; then echo "$failures failed" >&2; exit 1; fi
echo "all passed"
