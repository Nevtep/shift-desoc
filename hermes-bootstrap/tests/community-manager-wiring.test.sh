#!/usr/bin/env bash
# SHIFT_COMMUNITY_MANAGER_ID (the Telegram id that holds the editorial role) has one source and one value:
#   .env.hermes -> put-secrets.sh (SSM) -> docker-compose.hermes.yml (init) -> bootstrap.sh -> $HERMES_HOME/.env -> plugins
# While some readers still use the previous name, SHIFT_REEL_APPROVER_ID, bootstrap writes it as an alias of the same value,
# and adopts a hand-edited SHIFT_REEL_APPROVER_ID when the new variable is not in SSM yet.
#
#   bash hermes-bootstrap/tests/community-manager-wiring.test.sh
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
failures=0
pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1" >&2; failures=$((failures + 1)); }
check() { local name="$1"; shift; if "$@"; then pass "$name"; else fail "$name"; fi; }
lacks() { ! grep -q "$1" <<<"$2"; }

NEW=SHIFT_COMMUNITY_MANAGER_ID
OLD=SHIFT_REEL_APPROVER_ID
boot="$ROOT/scripts/bootstrap.sh"
compose="$ROOT/docker-compose.hermes.yml"
anchor="$(sed -n '1,/^services:/p' "$compose")"
init="$(sed -n '/^  init:/,/^  gateway:/p' "$compose")"
gateway="$(sed -n '/^  gateway:/,/^volumes:/p' "$compose")"

check ".env.hermes.example lists $NEW empty" grep -qx "$NEW=" "$ROOT/.env.hermes.example"
check ".env.hermes.example does not offer $OLD as a key" bash -c "! grep -q '^$OLD=' '$ROOT/.env.hermes.example'"
check "compose gives $NEW to init" grep -qF "$NEW: \${$NEW:-}" <<<"$init"
# A second copy in the gateway environment could disagree with .env.
check "compose gives it to nobody else" lacks "$NEW" "$anchor$gateway"
check "compose does not carry $OLD" bash -c "! grep -q '$OLD' '$compose'"
check "infra README documents $NEW" grep -q "$NEW" "$ROOT/infra/aws/hermes/README.md"
check "bootstrap.sh is valid bash" bash -n "$boot"
check "bootstrap calls the sync" grep -qx 'sync_community_manager_id' "$boot"

{ sed -n '/^write_secret() {/,/^}/p' "$boot"; sed -n '/^env_file_value() {/,/^}/p' "$boot"; sed -n '/^sync_community_manager_id() {/,/^}/p' "$boot"; } > "$WORK/fn.sh"

# boot_with NAME SSM_VALUE [ENV_LINE...]: one boot over a .env with those lines; output in NAME/out.
boot_with() {
  local d="$WORK/$1" ssm="$2"; shift 2
  mkdir -p "$d"
  [[ -f "$d/.env" ]] || { printf '%s\n' "OTHER=kept" "META_PUBLISH_ENABLED=false" "$@" > "$d/.env"; chmod 600 "$d/.env"; }
  HERMES_HOME="$d" SHIFT_COMMUNITY_MANAGER_ID="$ssm" FN="$WORK/fn.sh" bash -c '
    set -euo pipefail; source "$FN"; sync_community_manager_id; echo "boot continued"' > "$d/out" 2>&1 || echo "exit=$?" >> "$d/out"
}
ids() { grep -E "^($NEW|$OLD)=" "$WORK/$1/.env" | sort | tr '\n' ' '; }
is() { test "$(ids "$1")" = "$NEW=$2 $OLD=$2 "; }
warned() { grep -q '^WARNING: ' "$WORK/$1/out"; }
quiet() { test "$(cat "$WORK/$1/out")" = "boot continued"; }

boot_with ssm_only 111
check "SSM only: both names get the value" is ssm_only 111
check "SSM only: no warning" quiet ssm_only
boot_with migrate "" "$OLD=222"
check "migration: a hand-edited $OLD is adopted" is migrate 222
check "migration: no warning" quiet migrate
boot_with migrate 222
check "migration: loading the same value in SSM changes nothing" is migrate 222
check "migration: loading the same value does not warn" quiet migrate
boot_with migrate 333
check "a later change in SSM reaches both names" is migrate 333
boot_with migrate ""
check "a boot without the SSM value keeps the last one" is migrate 333
boot_with conflict 111 "$OLD=222"
check "conflict: SSM wins under both names" is conflict 111
check "conflict: it warns" warned conflict
boot_with split "" "$NEW=111" "$OLD=222"
check "conflict inside .env: the new name wins" is split 111
check "conflict inside .env: it warns" warned split
boot_with quoted "" "$OLD=\"222\" "
check "a quoted hand-edited value is normalised" is quoted 222
boot_with dup "" "$OLD=111" "$OLD=222"
check "duplicate lines collapse to the last one, as dotenv reads them" is dup 222
boot_with badssm "@owner" "$OLD=222"
check "a non-numeric SSM value never replaces a valid id" is badssm 222
check "a non-numeric SSM value warns" warned badssm
boot_with badall "" "$OLD=12 34"
check "an invalid id is not turned into another one" test "$(ids badall)" = "$OLD=12 34 "
check "an invalid id warns" warned badall
boot_with none ""
check "nothing configured: nothing is written" test -z "$(ids none)"
check "nothing configured: no warning" quiet none
for d in ssm_only migrate conflict split quoted dup badssm badall none; do
  check "$d: the boot continues and other keys stay" bash -c "grep -qx 'boot continued' '$WORK/$d/out' && grep -qx OTHER=kept '$WORK/$d/.env' && grep -qx META_PUBLISH_ENABLED=false '$WORK/$d/.env'"
done
mode() { stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1"; }
check ".env stays at mode 600" test "$(mode "$WORK/conflict/.env")" = 600

# The real plugins, fed with the .env that bootstrap wrote. community-discovery joins the loop once it is in the tree.
for plugin in reel-approval community-discovery; do
  [[ -d "$ROOT/hermes-bootstrap/plugins/$plugin" ]] || { echo "skip - $plugin is not in this tree"; continue; }
  check "$plugin resolves the community manager from .env" python3 - "$ROOT/hermes-bootstrap/plugins/$plugin/__init__.py" "$WORK/conflict/.env" "$WORK" <<'PY'
import importlib.util, sys
path, env_file, work = sys.argv[1:]
spec = importlib.util.spec_from_file_location("plugin", path)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
env = dict(line.rstrip("\n").split("=", 1) for line in open(env_file) if "=" in line)
env.update(SHIFT_DATA_DIR=work + "/data", SHIFT_SOCIAL_STATE_DIR=work + "/state")
store = mod.build_store(env)
owner = getattr(store, "approver_id", None) or getattr(store, "owner_id", None)
sys.exit(0 if store is not None and int(owner) == 111 else f"resolved {owner!r}")
PY
done

echo
if (( failures )); then echo "$failures check(s) failed" >&2; exit 1; fi
echo "all community-manager-wiring checks passed"
