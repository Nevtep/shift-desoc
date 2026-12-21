#!/usr/bin/env bash
# Installs the Mycelia voice (identity C on ZONOS3-Mini) on the persistent Hermes volume, idempotently.
#
#   1. provider scripts + oral adapter + pronunciation dictionary -> $HERMES_HOME/scripts
#   2. voice profiles                                             -> $HERMES_HOME/voices/mycelia-voice.json
#   3. identity assets (master WAV, embeddings, manifest)         -> $HERMES_HOME/voices/mycelia
#      restored from a tarball only when they are missing; a live identity is never overwritten
#   4. ZONOS3 runtime (server + 4 GGUF files, 1.2 GB)            -> $HERMES_HOME/voices/zonos3
#      restored from a tarball only when missing
#
# Voice is a convenience: any failure warns and exits 0, so it can never block a boot.
# The backup tarballs live outside the repo (they are binaries); see docs/mycelia-voice.md.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HERMES_HOME="${HERMES_HOME:-/opt/data}"
ARCHIVE="${SHIFT_MYCELIA_VOICE_ARCHIVE:-$HERMES_HOME/backups/mycelia-voice/identity.tgz}"
RUNTIME_ARCHIVE="${SHIFT_MYCELIA_VOICE_RUNTIME_ARCHIVE:-$HERMES_HOME/backups/mycelia-voice/zonos3-runtime.tgz}"
VOICES="$HERMES_HOME/voices"
warn() { echo "WARNING: mycelia voice: $*" >&2; }

install_scripts() {
  mkdir -p "$HERMES_HOME/scripts" "$VOICES/state"
  for f in shift-mycelia-voice.py shift-voice-oral.py shift-voice-brief.py; do install -m 0755 "$HERE/$f" "$HERMES_HOME/scripts/$f" || return 1; done
  install -m 0755 "$HERE/shift-mycelia-voice-say.sh" "$HERMES_HOME/scripts/shift-mycelia-voice-say.sh" || return 1
  install -m 0755 "$HERE/shift-mycelia-voice-rollback.sh" "$HERMES_HOME/scripts/shift-mycelia-voice-rollback.sh" || return 1
  install -m 0644 "$HERE/shift-mycelia-voice-dictionary.tsv" "$HERMES_HOME/scripts/shift-mycelia-voice-dictionary.tsv" || return 1
  # profiles are repo-managed: always refreshed, the identity assets are not
  install -m 0644 "$HERE/../voice/mycelia-voice.json" "$VOICES/mycelia-voice.json"
}

# A backup archive is extracted only if its sha256 is listed in the SHA256SUMS next to it and matches.
verify_archive() {
  local archive="$1" dir name
  dir="$(dirname "$archive")"; name="$(basename "$archive")"
  [[ -f "$dir/SHA256SUMS" ]] || { warn "no SHA256SUMS next to $archive: checksum cannot be verified, not restoring"; return 1; }
  grep -F " $name" "$dir/SHA256SUMS" >/dev/null 2>&1 || { warn "$name is not listed in $dir/SHA256SUMS: checksum cannot be verified, not restoring"; return 1; }
  ( cd "$dir" && grep -F " $name" SHA256SUMS | sha256sum -c --quiet >/dev/null 2>&1 ) \
    || { warn "checksum mismatch for $archive: not restoring"; return 1; }
}

restore_identity() {
  local dest="$VOICES/mycelia"
  if [[ -d "$dest/v2" ]]; then
    ( cd "$dest" && [[ -f MANIFEST.sha256 ]] && sha256sum -c MANIFEST.sha256 --quiet >/dev/null 2>&1 ) \
      || warn "identity assets differ from their manifest (kept as they are; restore with: tar xzf $ARCHIVE -C $dest)"
    return 0
  fi
  [[ -f "$ARCHIVE" ]] || { warn "identity archive not found at $ARCHIVE; Telegram keeps using Piper"; return 0; }
  verify_archive "$ARCHIVE" || return 1
  mkdir -p "$dest" && tar xzf "$ARCHIVE" -C "$dest" || { warn "could not extract $ARCHIVE"; return 1; }
  ( cd "$dest" && [[ -f MANIFEST.sha256 ]] && sha256sum -c MANIFEST.sha256 --quiet ) \
    || { warn "restored identity does not match its manifest"; return 1; }
}

restore_runtime() {
  [[ -n "${SHIFT_MYCELIA_VOICE_SKIP_RUNTIME:-}" ]] && return 0
  [[ -x "$VOICES/zonos3/servers/ggml/build/zonos3-server" ]] && return 0
  [[ -f "$RUNTIME_ARCHIVE" ]] || { warn "ZONOS3 runtime archive not found at $RUNTIME_ARCHIVE; Telegram keeps using Piper"; return 0; }
  verify_archive "$RUNTIME_ARCHIVE" || return 1
  mkdir -p "$VOICES/zonos3" && tar xzf "$RUNTIME_ARCHIVE" -C "$VOICES/zonos3" || { warn "could not extract the ZONOS3 runtime"; return 1; }
}

install_scripts || warn "could not install the provider scripts"
restore_identity || true
restore_runtime || true
exit 0
