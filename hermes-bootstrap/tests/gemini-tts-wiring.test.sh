#!/usr/bin/env bash
# Gemini TTS configuration rides the existing secrets mechanism (SHI-402, contract in docs/gemini-tts-config.md):
#   .env.hermes -> put-secrets.sh (SSM SecureString) -> docker-compose.hermes.yml (init only) -> bootstrap.sh
# GEMINI_* end in the 0600 $HERMES_HOME/.env.gemini-tts, which Hermes does not load; the two provider selectors, which are not
# secret, end in $HERMES_HOME/.env. Without any of them the current providers stay selected. Synthetic values only.
#
#   bash hermes-bootstrap/tests/gemini-tts-wiring.test.sh
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
failures=0
pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1" >&2; failures=$((failures + 1)); }
check() { local name="$1"; shift; if "$@"; then pass "$name"; else fail "$name"; fi; }

compose="$ROOT/docker-compose.hermes.yml"
bootstrap="$ROOT/scripts/bootstrap.sh"
anchor="$(sed -n '1,/^services:/p' "$compose")"
init="$(sed -n '/^  init:/,/^  gateway:/p' "$compose")"
gateway="$(sed -n '/^  gateway:/,/^volumes:/p' "$compose")"
keys="GEMINI_API_KEY GEMINI_TTS_MODEL GEMINI_TTS_VOICE_ID MYCELIA_REELS_TTS_PROVIDER MYCELIA_TELEGRAM_TTS_PROVIDER"
for key in $keys; do
  check ".env.hermes.example lists $key once" test "$(grep -c "^$key=" "$ROOT/.env.hermes.example")" = 1
  check "compose gives $key to init" grep -qE "^      $key: \\\$\{$key:-" <<<"$init"
  check "the contract document names $key" grep -q "$key" "$ROOT/docs/gemini-tts-config.md"
done
check ".env.hermes.example has no key and no voice id" test "$(grep -cE '^GEMINI_(API_KEY|TTS_VOICE_ID)=$' "$ROOT/.env.hermes.example")" = 2
lacks() { ! grep -qE 'GEMINI_|MYCELIA_' <<<"$1"; }
check "compose keeps them out of the shared environment anchor" lacks "$anchor"
check "compose keeps them out of the gateway" lacks "$gateway"
check "nothing is forwarded to agent terminals" bash -c "! grep -qE 'GEMINI_|MYCELIA_' '$ROOT/hermes-bootstrap/managed-keys.yaml'"
check "the active Hermes TTS provider is unchanged" grep -qx '  provider: mycelia-voice' "$ROOT/hermes-bootstrap/managed-keys.yaml"

# The real bootstrap block and the real write_secret, run against a scratch HERMES_HOME.
{ sed -n '/^write_secret() {/,/^}/p' "$bootstrap"; sed -n '/^# >>> gemini-tts/,/^# <<< gemini-tts/p' "$bootstrap"; } > "$WORK/block.sh"
check "bootstrap has the gemini-tts block" grep -q 'GEMINI_API_KEY' "$WORK/block.sh"
boot() { # boot <home> [KEY=VALUE...]: output in <home>.out, environment a later command would inherit in <home>.child
  local home="$1"; shift
  mkdir -p "$home"; touch "$home/.env"; chmod 600 "$home/.env"
  env -i PATH="$PATH" HERMES_HOME="$home" "$@" bash -c "set -euo pipefail; umask 022; source '$WORK/block.sh'; env > '$home.child'" > "$home.out" 2>&1 \
    || echo "exit=$?" >> "$home.out"
}
value() { sed -n "s/^$2=//p" "$1"; }
mode() { stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1"; }

h="$WORK/full"
boot "$h" GEMINI_API_KEY=GEM-SENTINEL-key GEMINI_TTS_MODEL=gemini-3.8-flash-tts GEMINI_TTS_VOICE_ID=GEM-SENTINEL-voice \
  MYCELIA_REELS_TTS_PROVIDER=gemini MYCELIA_TELEGRAM_TTS_PROVIDER=zonos3
private="$h/.env.gemini-tts"
check "the private file holds the three GEMINI values" test "$(sort "$private" 2>/dev/null | tr '\n' ' ')" = \
  "GEMINI_API_KEY=GEM-SENTINEL-key GEMINI_TTS_MODEL=gemini-3.8-flash-tts GEMINI_TTS_VOICE_ID=GEM-SENTINEL-voice "
check "the private file is 0600 under a permissive umask" test "$(mode "$private" 2>/dev/null)" = 600
check "nothing of Gemini reaches .env" bash -c "! grep -qE 'GEMINI_|SENTINEL' '$h/.env'"
check "reels and Telegram are selected independently" test "$(value "$h/.env" MYCELIA_REELS_TTS_PROVIDER)|$(value "$h/.env" MYCELIA_TELEGRAM_TTS_PROVIDER)" = "gemini|zonos3"
check "bootstrap prints nothing" test ! -s "$h.out"
check "later bootstrap commands do not inherit the key" bash -c "[[ -s '$h.child' ]] && ! grep -q 'GEM-SENTINEL-key' '$h.child'"

boot "$h" MYCELIA_REELS_TTS_PROVIDER= MYCELIA_TELEGRAM_TTS_PROVIDER=gemini
check "removing a selector goes back to the current provider" test "$(value "$h/.env" MYCELIA_REELS_TTS_PROVIDER)|$(value "$h/.env" MYCELIA_TELEGRAM_TTS_PROVIDER)" = "qwen3|gemini"

h="$WORK/empty"; boot "$h"
check "without configuration the current providers stay selected" test "$(value "$h/.env" MYCELIA_REELS_TTS_PROVIDER)|$(value "$h/.env" MYCELIA_TELEGRAM_TTS_PROVIDER)" = "qwen3|zonos3"
check "without configuration there is no private file" test ! -e "$h/.env.gemini-tts"

h="$WORK/bad"; boot "$h" MYCELIA_REELS_TTS_PROVIDER=zonos3 MYCELIA_TELEGRAM_TTS_PROVIDER=GEM-SENTINEL-misplaced
check "a value that is not valid for the channel keeps the current provider" test "$(value "$h/.env" MYCELIA_REELS_TTS_PROVIDER)|$(value "$h/.env" MYCELIA_TELEGRAM_TTS_PROVIDER)" = "qwen3|zonos3"
check "it warns by name, without the value, and does not stop the boot" bash -c \
  "grep -q 'WARN.*MYCELIA_REELS_TTS_PROVIDER' '$h.out' && grep -q 'WARN.*MYCELIA_TELEGRAM_TTS_PROVIDER' '$h.out' && ! grep -qE 'SENTINEL|exit=' '$h.out'"

# What Compose really resolves (skipped without docker; needs no daemon).
if docker compose version >/dev/null 2>&1; then
  printf 'HERMES_DASHBOARD_PASSWORD=x\nGEMINI_API_KEY=GEM-SENTINEL-key\nGEMINI_TTS_VOICE_ID=GEM-SENTINEL-voice\n' > "$WORK/compose.env"
  ( cd "$WORK" && env -i PATH="$PATH" HOME="$HOME" docker compose --env-file "$WORK/compose.env" -f "$compose" config --format json ) > "$WORK/resolved.json"
  check "compose resolves the key for init only, and the default model" python3 - "$WORK/resolved.json" <<'PY'
import json, sys
services = json.load(open(sys.argv[1]))["services"]
env = services["init"]["environment"]
assert env["GEMINI_API_KEY"] == "GEM-SENTINEL-key" and env["GEMINI_TTS_MODEL"] == "gemini-3.8-flash-tts"
others = {name: s for name, s in services.items() if name != "init"}
assert "GEM-SENTINEL" not in json.dumps(others) and "gateway" in others
PY
else
  echo "skip - compose resolution (docker compose not installed)"
fi

echo
if (( failures )); then echo "$failures check(s) failed" >&2; exit 1; fi
echo "all gemini-tts-wiring checks passed"
