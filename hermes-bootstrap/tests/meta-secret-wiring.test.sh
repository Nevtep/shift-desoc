#!/usr/bin/env bash
# META_ACCESS_TOKEN rides the existing secrets mechanism end to end and nowhere else (SHI-372):
#   .env.hermes -> put-secrets.sh (SSM SecureString) -> docker-compose.hermes.yml -> bootstrap.sh write_secret -> $HERMES_HOME/.env
# The app credentials (META_APP_ID, META_APP_SECRET) ride the same path but land in $HERMES_HOME/.meta-app.env: Hermes loads
# .env into its own process and hands it to agent terminals, and the app secret must not be there.
# Only the `init` service receives them, the files stay 0600 and the install docs use put-secrets.sh, not a second path.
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
for key in META_ACCESS_TOKEN META_APP_ID META_APP_SECRET; do
  check "put-secrets allows $key" grep -qE "ALLOWED=.*\|$key\|" "$ROOT/infra/aws/hermes/put-secrets.sh"
  check ".env.hermes.example lists $key empty" grep -qx "$key=" "$ROOT/.env.hermes.example"
  check "compose gives $key to init" grep -qF "$key: \${$key:-}" <<<"$init"
  check "infra README names $key" grep -q "$key" "$ROOT/infra/aws/hermes/README.md"
done
check "put-secrets allows no other META key" test "$(grep -E '^ALLOWED=' "$ROOT/infra/aws/hermes/put-secrets.sh" | grep -oE 'META_[A-Z_]+' | sort | tr '\n' ' ')" = "META_ACCESS_TOKEN META_APP_ID META_APP_SECRET META_PUBLISH_ENABLED "
check "put-secrets has no META wildcard" bash -c "! grep -E '^ALLOWED=' '$ROOT/infra/aws/hermes/put-secrets.sh' | grep -qE 'META_\\['"
lacks_token() { ! grep -q META_ <<<"$1"; }
check "compose does not put it in the shared environment anchor" lacks_token "$anchor"
check "compose does not give it to the gateway" lacks_token "$gateway"
check "bootstrap persists it with write_secret" grep -q 'write_secret META_ACCESS_TOKEN "\${META_ACCESS_TOKEN:-}"' "$ROOT/scripts/bootstrap.sh"
check "the token is not forwarded to agent terminals" bash -c "! grep -q META_ '$ROOT/hermes-bootstrap/managed-keys.yaml'"
for key in META_APP_ID META_APP_SECRET; do
  check "bootstrap writes $key, from its own variable, only to .meta-app.env" test \
    "$(grep "^write_secret $key " "$ROOT/scripts/bootstrap.sh")" = "write_secret $key \"\${$key:-}\" \"\$HERMES_HOME/.meta-app.env\""
done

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
write_secret META_APP_ID "META-SENTINEL-id" "\$HERMES_HOME/.meta-app.env"
write_secret META_APP_SECRET "META-SENTINEL-old" "\$HERMES_HOME/.meta-app.env"
write_secret META_APP_SECRET "META-SENTINEL-app" "\$HERMES_HOME/.meta-app.env"
EOF
bash "$WORK/run.sh" > "$WORK/run.out" 2>&1 || echo "exit=$?" >> "$WORK/run.out"
envf="$WORK/home/.env"; appf="$WORK/home/.meta-app.env"
mode() { stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1"; }
check "write_secret keeps the file at mode 600 under a permissive umask" test "$(mode "$envf")" = 600
check "write_secret replaces the key instead of duplicating it" test "$(grep -c '^META_ACCESS_TOKEN=' "$envf")" = 1
check "write_secret keeps the newest value" grep -qx 'META_ACCESS_TOKEN=META-SENTINEL-second' "$envf"
check "write_secret keeps other keys and skips empty values" bash -c "grep -qx 'OTHER_KEY=other' '$envf' && ! grep -q EMPTY_KEY '$envf'"
sed 's/chmod 600/true/' "$WORK/fn.sh" > "$WORK/fn-nochmod.sh"
( umask 022; export HERMES_HOME="$WORK/home3"; mkdir -p "$HERMES_HOME"; source "$WORK/fn-nochmod.sh"; write_secret K v "$HERMES_HOME/new" )
check "write_secret creates the file private, not only after the chmod" test "$(mode "$WORK/home3/new")" = 600
check "write_secret prints nothing" bash -c "[[ ! -s '$WORK/run.out' ]]"
check "the app file is created at mode 600" test "$(mode "$appf")" = 600
check "the app file holds only the newest pair" test "$(sort "$appf" | tr '\n' ' ')" = "META_APP_ID=META-SENTINEL-id META_APP_SECRET=META-SENTINEL-app "
check "the app credentials never reach .env" bash -c "! grep -q META_APP_ '$envf'"
check "write_secret leaves no .next file behind" test -z "$(find "$WORK/home" -name '*.next')"

doc="$ROOT/docs/instagram-meta.md"
check "install docs use put-secrets.sh and .env.hermes" bash -c "grep -q 'put-secrets.sh' '$doc' && grep -q '\\.env\\.hermes' '$doc' && grep -q 'META_ACCESS_TOKEN' '$doc'"
check "install docs run the dry run first" grep -q 'put-secrets.sh --dry-run' "$doc"
check "install docs do not append to .env by hand (no second mechanism)" bash -c "! grep -qE '>> */opt/data/\\.env|printf .META_ACCESS_TOKEN' '$doc'"
check "install docs forbid sending the token through chat" grep -qi 'never.*telegram\|not .*through.*chat\|never through' "$doc"

echo
if (( failures )); then echo "$failures check(s) failed" >&2; exit 1; fi
echo "all meta-secret-wiring checks passed"
