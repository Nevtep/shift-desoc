#!/usr/bin/env bash
# META_ACCESS_TOKEN rides the existing secrets mechanism end to end and nowhere else (SHI-372):
#   .env.hermes -> put-secrets.sh (SSM SecureString) -> docker-compose.hermes.yml -> bootstrap.sh write_secret -> $HERMES_HOME/.env
# Exposure is limited: only the `init` service receives it (the gateway reads the 0600 file), the file stays 0600 and the
# install docs use put-secrets.sh, not a second path.
#
#   bash hermes-bootstrap/tests/meta-secret-wiring.test.sh
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
failures=0
pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1" >&2; failures=$((failures + 1)); }
check() { local name="$1"; shift; if "$@"; then pass "$name"; else fail "$name"; fi; }

compose="$ROOT/docker-compose.hermes.yml"
anchor="$(sed -n '1,/^services:/p' "$compose")"
init="$(sed -n '/^  init:/,/^  gateway:/p' "$compose")"
gateway="$(sed -n '/^  gateway:/,/^volumes:/p' "$compose")"
check "put-secrets allows exactly META_ACCESS_TOKEN" grep -qE "ALLOWED=.*\|META_ACCESS_TOKEN\|" "$ROOT/infra/aws/hermes/put-secrets.sh"
check "put-secrets has no META wildcard" bash -c "! grep -E '^ALLOWED=' '$ROOT/infra/aws/hermes/put-secrets.sh' | grep -qE 'META_\\['"
check ".env.hermes.example lists the key empty" grep -qx 'META_ACCESS_TOKEN=' "$ROOT/.env.hermes.example"
check "compose gives the token to init" grep -q 'META_ACCESS_TOKEN: \${META_ACCESS_TOKEN:-}' <<<"$init"
lacks_token() { ! grep -q META_ACCESS_TOKEN <<<"$1"; }
check "compose does not put it in the shared environment anchor" lacks_token "$anchor"
check "compose does not give it to the gateway" lacks_token "$gateway"
check "bootstrap persists it with write_secret" grep -q 'write_secret META_ACCESS_TOKEN "\${META_ACCESS_TOKEN:-}"' "$ROOT/scripts/bootstrap.sh"
check "the token is not forwarded to agent terminals" bash -c "! grep -q META_ACCESS_TOKEN '$ROOT/hermes-bootstrap/managed-keys.yaml'"

# write_secret itself: the real function, a permissive umask, an existing 0600 file.
sed -n '/^write_secret() {/,/^}/p' "$ROOT/scripts/bootstrap.sh" > "$WORK/fn.sh"
cat > "$WORK/run.sh" <<EOF
set -euo pipefail
source "$WORK/fn.sh"
export HERMES_HOME="$WORK/home"; mkdir -p "\$HERMES_HOME"; touch "\$HERMES_HOME/.env"; chmod 600 "\$HERMES_HOME/.env"
umask 022
write_secret META_ACCESS_TOKEN "META-SENTINEL-first"
write_secret OTHER_KEY "other"
write_secret META_ACCESS_TOKEN "META-SENTINEL-second"
write_secret EMPTY_KEY ""
EOF
bash "$WORK/run.sh" > "$WORK/run.out" 2>&1 || echo "exit=$?" >> "$WORK/run.out"
envf="$WORK/home/.env"
check "write_secret keeps the file at mode 600 under a permissive umask" test "$(stat -c %a "$envf")" = 600
check "write_secret replaces the key instead of duplicating it" test "$(grep -c '^META_ACCESS_TOKEN=' "$envf")" = 1
check "write_secret keeps the newest value" grep -qx 'META_ACCESS_TOKEN=META-SENTINEL-second' "$envf"
check "write_secret keeps other keys and skips empty values" bash -c "grep -qx 'OTHER_KEY=other' '$envf' && ! grep -q EMPTY_KEY '$envf'"
check "write_secret prints nothing" bash -c "[[ ! -s '$WORK/run.out' ]]"
check "write_secret leaves no .env.next behind" test ! -e "$WORK/home/.env.next"

doc="$ROOT/docs/instagram-meta.md"
check "install docs use put-secrets.sh and .env.hermes" bash -c "grep -q 'put-secrets.sh' '$doc' && grep -q '\\.env\\.hermes' '$doc' && grep -q 'META_ACCESS_TOKEN' '$doc'"
check "install docs run the dry run first" grep -q 'put-secrets.sh --dry-run' "$doc"
check "install docs do not append to .env by hand (no second mechanism)" bash -c "! grep -qE '>> */opt/data/\\.env|printf .META_ACCESS_TOKEN' '$doc'"
check "install docs forbid sending the token through chat" grep -qi 'never.*telegram\|not .*through.*chat\|never through' "$doc"
check "infra README names the key" grep -q 'META_ACCESS_TOKEN' "$ROOT/infra/aws/hermes/README.md"

echo
if (( failures )); then echo "$failures check(s) failed" >&2; exit 1; fi
echo "all meta-secret-wiring checks passed"
