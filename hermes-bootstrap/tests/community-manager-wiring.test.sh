#!/usr/bin/env bash
# SHIFT_COMMUNITY_MANAGER_ID (the Telegram id that holds the editorial role) rides the existing configuration path:
#   .env.hermes -> put-secrets.sh (SSM) -> docker-compose.hermes.yml (init) -> bootstrap.sh -> $HERMES_HOME/.env -> plugins
# bootstrap.sh only carries the value. Whether it is valid, or contradicts the previous name SHIFT_REEL_APPROVER_ID, is decided
# by the shared resolver (hermes-bootstrap/scripts/shift-community-manager.py), so bootstrap must never repair, copy or drop
# either variable: that would hide the inconsistency and authorise somebody.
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
check "bootstrap carries $NEW with write_secret, from its own variable, once" test \
  "$(grep "write_secret $NEW" "$boot")" = "write_secret $NEW \"\${$NEW:-}\""
check "bootstrap never writes $OLD" bash -c "! grep -qE '^[^#]*$OLD' '$boot'"

# The real write_secret and the real lines of bootstrap.sh that mention either name.
{ sed -n '/^write_secret() {/,/^}/p' "$boot"; grep -E "^write_secret ($NEW|$OLD)" "$boot" || true; } > "$WORK/fn.sh"

# boot_with NAME SSM_VALUE [ENV_LINE...]: one boot over a .env with those lines; output in NAME/out.
boot_with() {
  local d="$WORK/$1" ssm="$2"; shift 2
  mkdir -p "$d"
  [[ -f "$d/.env" ]] || { printf '%s\n' "OTHER=kept" "META_PUBLISH_ENABLED=false" "$@" > "$d/.env"; chmod 600 "$d/.env"; }
  HERMES_HOME="$d" SHIFT_COMMUNITY_MANAGER_ID="$ssm" bash -c '
    set -euo pipefail; source "$1"; echo "boot continued"' _ "$WORK/fn.sh" > "$d/out" 2>&1 || echo "exit=$?" >> "$d/out"
}
ids() { { grep -E "^($NEW|$OLD)=" "$WORK/$1/.env" || true; } | sort | tr '\n' ' '; }
has() { test "$(ids "$1")" = "$2"; }

# plugins NAME WANT: the real plugins read NAME/.env. WANT is the id both must authorise, or "none" when both must be inactive
# with a warning that shows no id. Needs the shared resolver, which arrives with community-discovery (SHI-379).
cat > "$WORK/plugins.py" <<'PY'
import importlib.util, logging, sys
plugins, home, want = sys.argv[1:]
env = dict(line.rstrip("\n").split("=", 1) for line in open(home + "/.env") if "=" in line)
ids = [v for k, v in env.items() if k in ("SHIFT_COMMUNITY_MANAGER_ID", "SHIFT_REEL_APPROVER_ID")]
env.update(SHIFT_DATA_DIR=home + "/data", SHIFT_SOCIAL_STATE_DIR=home + "/state")
logged = []
handler = logging.Handler(logging.WARNING)
handler.emit = lambda record: logged.append(record.getMessage())
logging.getLogger().addHandler(handler)
for name in ("reel-approval", "community-discovery"):
    logged.clear()
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), f"{plugins}/{name}/__init__.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    store = mod.build_store(env)
    if want == "none":
        assert store is None, f"{name} authorises somebody"
        assert any("SHIFT_COMMUNITY_MANAGER_ID" in m for m in logged), f"{name} is inactive without a warning"
        assert not any(i in m for i in ids for m in logged), f"{name} logs an id"
    else:
        assert store is not None and store.approver_id == int(want), f"{name} does not authorise {want}"
PY
plugins() {
  [[ -f "$ROOT/hermes-bootstrap/scripts/shift-community-manager.py" ]] || { echo "skip - $1: the shared resolver is not in this tree"; return 0; }
  check "$1: both plugins authorise $2" python3 "$WORK/plugins.py" "$ROOT/hermes-bootstrap/plugins" "$WORK/$1" "$2"
}

boot_with ssm_only 111
check "SSM only: the new name gets the value and no alias is created" has ssm_only "$NEW=111 "
plugins ssm_only 111
boot_with migrate "" "$OLD=222"
check "migration, before SSM: the previous name stays as it is" has migrate "$OLD=222 "
plugins migrate 222
boot_with migrate 222
check "migration, same id in SSM: both names agree" has migrate "$NEW=222 $OLD=222 "
plugins migrate 222
boot_with migrate ""
check "a boot without the SSM value keeps the last one" has migrate "$NEW=222 $OLD=222 "
boot_with rotate 111 "$NEW=222"
check "SSM is the source of the new name: it replaces an earlier value" has rotate "$NEW=111 "
plugins rotate 111
boot_with conflict 111 "$OLD=222"
check "conflict between SSM and the previous name: both reach the resolver" has conflict "$NEW=111 $OLD=222 "
plugins conflict none
boot_with split "" "$NEW=111" "$OLD=222"
check "conflict inside .env: nothing is repaired" has split "$NEW=111 $OLD=222 "
plugins split none
boot_with badssm "@owner" "$OLD=222"
check "an invalid SSM value reaches the resolver as it is" has badssm "$NEW=@owner $OLD=222 "
plugins badssm none
boot_with badold "" "$OLD=12 34"
check "an invalid previous value is left as it is" has badold "$OLD=12 34 "
plugins badold none
boot_with none ""
check "nothing configured: nothing is written" has none ""
plugins none none
for d in ssm_only migrate rotate conflict split badssm badold none; do
  check "$d: the boot continues and other keys stay" bash -c "grep -qx 'boot continued' '$WORK/$d/out' && grep -qx OTHER=kept '$WORK/$d/.env' && grep -qx META_PUBLISH_ENABLED=false '$WORK/$d/.env'"
done
mode() { stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1"; }
check ".env stays at mode 600" test "$(mode "$WORK/conflict/.env")" = 600

echo
if (( failures )); then echo "$failures check(s) failed" >&2; exit 1; fi
echo "all community-manager-wiring checks passed"
