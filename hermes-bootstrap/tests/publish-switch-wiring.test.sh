#!/usr/bin/env bash
# META_PUBLISH_ENABLED rides the existing configuration path (SHI-433):
#   .env.hermes -> put-secrets.sh (SSM) -> docker-compose.hermes.yml (init only) -> bootstrap.sh -> $HERMES_HOME/.env
# Default false, only the exact word true turns the publisher on, and an explicit false turns it off again.
#
#   bash hermes-bootstrap/tests/publish-switch-wiring.test.sh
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
check ".env.hermes.example lists it once, off" test "$(grep '^META_PUBLISH_ENABLED=' "$ROOT/.env.hermes.example")" = "META_PUBLISH_ENABLED=false"
check "compose gives it to init, default false" test "$(grep -cF 'META_PUBLISH_ENABLED: ${META_PUBLISH_ENABLED:-false}' "$compose")" = 1
check "only init receives it" bash -c "sed -n '/^  init:/,/^  gateway:/p' '$compose' | grep -q META_PUBLISH_ENABLED"
check "nothing is forwarded to agent terminals" bash -c "! grep -q META_PUBLISH_ENABLED '$ROOT/hermes-bootstrap/managed-keys.yaml'"

{ sed -n '/^write_secret() {/,/^}/p' "$bootstrap"; sed -n '/^# >>> publish-switch/,/^# <<< publish-switch/p' "$bootstrap"; } > "$WORK/block.sh"
check "bootstrap has the publish-switch block" grep -q 'write_secret META_PUBLISH_ENABLED' "$WORK/block.sh"
boot() { # boot <home> [KEY=VALUE...]
  local home="$1"; shift
  mkdir -p "$home"; [[ -f "$home/.env" ]] || { echo "OTHER=kept" > "$home/.env"; chmod 600 "$home/.env"; }
  env -i PATH="$PATH" HERMES_HOME="$home" "$@" bash -c "set -euo pipefail; umask 022; source '$WORK/block.sh'; echo continued" > "$home.out" 2>&1 \
    || echo "exit=$?" >> "$home.out"
}
value() { grep '^META_PUBLISH_ENABLED=' "$1/.env" | tr '\n' ' '; }
is() { check "$1" test "$(value "$2")" = "META_PUBLISH_ENABLED=$3 "; }

h="$WORK/h"
boot "$h"; is "without configuration it is off, and visible" "$h" false
boot "$h" META_PUBLISH_ENABLED=true; is "an explicit true turns it on" "$h" true
boot "$h" META_PUBLISH_ENABLED=true; is "the next deploy keeps it on, one line" "$h" true
boot "$h" META_PUBLISH_ENABLED=false; is "an explicit false turns it off" "$h" false
printf 'OTHER=kept\nMETA_PUBLISH_ENABLED=true\n' > "$h/.env"
boot "$h"; is "a line edited by hand does not survive a deploy that does not ask for it" "$h" false
check "other keys stay" grep -qx OTHER=kept "$h/.env"
check "a valid value prints no warning" bash -c "! grep -q WARN '$h.out'"
for bad in True TRUE 1 yes "true "; do
  boot "$WORK/bad" META_PUBLISH_ENABLED=true; boot "$WORK/bad" "META_PUBLISH_ENABLED=$bad"
  is "'$bad' is not true: off" "$WORK/bad" false
  check "'$bad' warns and the boot continues" bash -c "grep -q 'WARN.*META_PUBLISH_ENABLED' '$WORK/bad.out' && grep -qx continued '$WORK/bad.out'"
done
check "the file stays 0600" test "$(stat -c %a "$h/.env" 2>/dev/null || stat -f %Lp "$h/.env")" = 600

# The word that bootstrap writes is the word the publisher obeys.
python3 - "$ROOT" "$h" "$WORK/on" <<'PY' && pass "the publisher reads the written value" || fail "the publisher reads the written value"
import importlib.util, sys
from pathlib import Path
spec = importlib.util.spec_from_file_location("ip", Path(sys.argv[1]) / "hermes-bootstrap/scripts/shift-instagram-publish.py")
ip = importlib.util.module_from_spec(spec); spec.loader.exec_module(ip)
env = dict(x.split("=", 1) for x in (Path(sys.argv[2]) / ".env").read_text().splitlines())
assert ip.enabled_from(env) is False
assert ip.enabled_from({**env, "META_PUBLISH_ENABLED": "true"}) is True
PY

if docker compose version >/dev/null 2>&1; then
  resolve() { printf 'HERMES_DASHBOARD_PASSWORD=x\n%s\n' "$1" > "$WORK/c.env"
    ( cd "$WORK" && env -i PATH="$PATH" HOME="$HOME" docker compose --env-file "$WORK/c.env" -f "$compose" config --format json ) \
      | python3 -c 'import json,sys; s=json.load(sys.stdin)["services"]; print(s["init"]["environment"]["META_PUBLISH_ENABLED"], any("META_PUBLISH_ENABLED" in (v.get("environment") or {}) for k,v in s.items() if k!="init"))'; }
  check "compose resolves false when it is not set" test "$(resolve '')" = "false False"
  check "compose resolves true only for init" test "$(resolve META_PUBLISH_ENABLED=true)" = "true False"
else
  echo "skip - compose resolution (docker compose not installed)"
fi

doc="$ROOT/docs/instagram-reels-publishing.md"
check "the runbook turns it on and off through put-secrets.sh" bash -c "grep -q 'put-secrets.sh --dry-run' '$doc' && ! grep -qE 'edit .?/opt/data/.env' '$doc'"

echo
if (( failures )); then echo "$failures check(s) failed" >&2; exit 1; fi
echo "all publish-switch-wiring checks passed"
