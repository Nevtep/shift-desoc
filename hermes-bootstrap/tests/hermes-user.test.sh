#!/usr/bin/env bash
# The image stays USER root, so compose exec/run without a user starts as root
# and leaves root-owned files on /opt/data. Documented commands must name the
# hermes user, and install-loop.sh must drop to it when started as root.
#
#   bash hermes-bootstrap/tests/hermes-user.test.sh
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
README="$ROOT/README-HERMES-RUNTIME.md"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
failures=0
pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1" >&2; failures=$((failures + 1)); }
check() { local name="$1"; shift; if "$@"; then pass "$name"; else fail "$name"; fi; }

# Compose commands that bypass the image entrypoint, continuations joined.
bypassing="$(sed -e :a -e '/\\$/{N;s/\\\n */ /;ta' -e '}' "$README" \
  | grep -E '^docker compose .* (exec|run .*--entrypoint) ' || true)"
check "README has exec/entrypoint commands to verify" test -n "$bypassing"
as_root="$(grep -vE ' (-u|--user) hermes ' <<<"$bypassing" || true)"
[[ -z "$as_root" ]] || echo "$as_root" >&2
check "README exec/entrypoint commands run as hermes" test -z "$as_root"

# install-loop.sh against stubs, with the image's absolute paths redirected.
BIN="$WORK/bin"; DATA="$WORK/data"; SRC="$WORK/src"
mkdir -p "$BIN" "$DATA/shift" "$SRC" "$WORK/repo"
printf '#!/bin/sh\n' >"$SRC/shift-stub.sh"
sed -e "s#/opt/shift-hermes/bootstrap/scripts#$SRC#g" \
  -e "s#/opt/hermes/.venv/bin/python#$BIN/python#g" \
  "$ROOT/scripts/install-loop.sh" >"$WORK/install-loop.sh"
stub() { printf '#!/usr/bin/env bash\n%s\n' "$2" >"$BIN/$1"; chmod +x "$BIN/$1"; }
stub id 'if [[ "$1" == -u ]]; then echo "$STUB_UID"; else exit 0; fi'
stub runuser 'printf "%s\n" "$@" >"$STUB_LOG"'
stub hermes 'echo shift-autonomous-development shift-runtime-tools shift-learning-governance shift-post-merge-learning'
stub gh 'exit 0'
stub python 'cat >/dev/null; echo job1'
# Bash 3.2 (macOS) has no mapfile; the image's Bash does.
cat >"$WORK/mapfile.sh" <<'SH'
type mapfile >/dev/null 2>&1 || mapfile() {
  local line; eval "$2=()"
  while IFS= read -r line; do eval "$2+=(\"\$line\")"; done
}
SH
run_loop() {
  env PATH="$BIN:$PATH" BASH_ENV="$WORK/mapfile.sh" HERMES_HOME="$DATA" HOME="$WORK" \
    SHIFT_REPO_DIR="$WORK/repo" LINEAR_API_KEY=x STUB_LOG="$WORK/runuser.log" \
    STUB_UID="$1" bash "$WORK/install-loop.sh" >"$WORK/out" 2>&1
}

check "root caller exits cleanly after handing over" run_loop 0
expected="$(printf '%s\n' -u hermes -- env "HOME=$DATA" bash "$WORK/install-loop.sh")"
check "root caller re-runs itself as hermes with HOME on the volume" \
  test "$(cat "$WORK/runuser.log" 2>/dev/null)" = "$expected"
check "root caller writes nothing itself" test ! -e "$DATA/scripts" -a ! -e "$DATA/shift/jobs.env"

# A jobs.env left behind by an earlier root run is not writable by hermes.
rm -f "$WORK/runuser.log"
echo "DEV_LOOP_JOB_ID=old" >"$DATA/shift/jobs.env"
chmod 0400 "$DATA/shift/jobs.env"
echo 1 >"$DATA/shift/merged-prs.seen"
check "non-root caller completes over a read-only jobs.env" run_loop 10000
check "non-root caller does not switch user" test ! -e "$WORK/runuser.log"
check "jobs.env holds the new ids" grep -qx 'DEV_LOOP_JOB_ID=job1' "$DATA/shift/jobs.env"
check "monitor scripts are installed" test -x "$DATA/scripts/shift-stub.sh"

[[ $failures -eq 0 ]] && echo "all passed" || { cat "$WORK/out" >&2; echo "$failures failed" >&2; exit 1; }
