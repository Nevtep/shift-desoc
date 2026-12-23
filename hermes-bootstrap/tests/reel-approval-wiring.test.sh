#!/usr/bin/env bash
# The reel-approval plugin install step of scripts/bootstrap.sh must never abort the boot (SHI-373), and a failed refresh must
# leave the previous plugin in place. The real function is extracted and run under `set -euo pipefail`.
#
#   bash hermes-bootstrap/tests/reel-approval-wiring.test.sh
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d)"
trap 'chmod -R u+w "$WORK" 2>/dev/null || true; rm -rf "$WORK"' EXIT
failures=0
pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1" >&2; failures=$((failures + 1)); }
check() { local name="$1"; shift; if "$@"; then pass "$name"; else fail "$name"; fi; }

check "bootstrap.sh is valid bash" bash -n "$ROOT/scripts/bootstrap.sh"
check "the install is a function" grep -q '^install_reel_approval_plugin() {' "$ROOT/scripts/bootstrap.sh"
check "the function is called" grep -qE '^install_reel_approval_plugin( |$)' "$ROOT/scripts/bootstrap.sh"
check "no bare rm -rf of the live plugin directory remains" bash -c "! grep -E '^rm -rf .*plugins/reel-approval' '$ROOT/scripts/bootstrap.sh'"
sed -n '/^install_reel_approval_plugin() {/,/^}/p' "$ROOT/scripts/bootstrap.sh" > "$WORK/fn.sh"

new_boot() { # $1 = name; makes a bootstrap dir with a plugin and a HERMES_HOME with an old plugin
  local d="$WORK/$1"; mkdir -p "$d/boot/plugins/reel-approval" "$d/home/plugins/reel-approval"
  echo new > "$d/boot/plugins/reel-approval/__init__.py"; echo old > "$d/home/plugins/reel-approval/__init__.py"; echo "$d"
}
runit() { # $1 = dir; extra setup in $2 (shell snippet)
  cat > "$1/run.sh" <<EOS
set -euo pipefail
export HERMES_HOME="$1/home" BOOTSTRAP="$1/boot"
source "$WORK/fn.sh"
$2
install_reel_approval_plugin
echo "boot continued"
EOS
  bash "$1/run.sh" > "$1/out" 2>&1 || echo "exit=$?" >> "$1/out"
}

d="$(new_boot ok)"; runit "$d" ""
check "a good install replaces the plugin" grep -qx new "$d/home/plugins/reel-approval/__init__.py"
check "a good install lets the boot continue" grep -q "boot continued" "$d/out"
check "a good install leaves no temp directory" test -z "$(find "$d/home/plugins" -maxdepth 1 -name 'reel-approval.*' )"

d="$(new_boot nocopy)"; rm -rf "$d/boot/plugins/reel-approval"; runit "$d" ""
check "a missing source warns and the boot continues" grep -q "boot continued" "$d/out"
check "a missing source says WARN" grep -q "WARN" "$d/out"
check "a failed copy leaves the old plugin" grep -qx old "$d/home/plugins/reel-approval/__init__.py"

d="$(new_boot nomkdir)"; runit "$d" 'mkdir() { return 1; }; export -f mkdir 2>/dev/null || true'
check "a failing mkdir warns and the boot continues" grep -q "boot continued" "$d/out"
check "a failing mkdir leaves the old plugin" grep -qx old "$d/home/plugins/reel-approval/__init__.py"

d="$(new_boot nomv)"; runit "$d" 'mv() { return 1; }'
check "a failing swap warns and the boot continues" grep -q "boot continued" "$d/out"
check "a failing swap leaves the old plugin" grep -qx old "$d/home/plugins/reel-approval/__init__.py"
check "a failing swap says WARN" grep -q "WARN" "$d/out"

d="$(new_boot nohermes)"; runit "$d" 'hermes() { return 1; }'
check "a failing enable warns and the boot continues" grep -q "boot continued" "$d/out"

echo
if (( failures )); then echo "$failures check(s) failed" >&2; exit 1; fi
echo "all reel-approval-wiring checks passed"
