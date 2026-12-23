#!/usr/bin/env bash
# The owner gate (SHI-387): rules and grants, how the image installs it, and its behaviour inside the pinned Hermes image.
#
#   bash hermes-bootstrap/tests/owner-gate.test.sh            # without Docker the image part is reported as skipped
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PLUGIN="$ROOT/hermes-bootstrap/plugins/shift-owner-gate"
failures=0
pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1" >&2; failures=$((failures + 1)); }
check() { local name="$1"; shift; if "$@"; then pass "$name"; else fail "$name"; fi; }

export PYTHONDONTWRITEBYTECODE=1
check "rules and grants" python3 -m unittest "$ROOT/hermes-bootstrap/tests/owner_gate_test.py"
check "the image installs it as root" grep -q '^COPY --chown=root:root hermes-bootstrap/plugins/shift-owner-gate /opt/hermes/plugins/shift-owner-gate$' "$ROOT/docker/Dockerfile.hermes"
check "it loads without plugins.enabled" grep -qx 'kind: backend' "$PLUGIN/plugin.yaml"
check "the managed keys do not replace the list of enabled plugins" bash -c "! grep -qE '^  enabled:' '$ROOT/hermes-bootstrap/managed-keys.yaml'"
check "the managed keys do not touch approvals" bash -c "! grep -qE '^approvals:' '$ROOT/hermes-bootstrap/managed-keys.yaml'"
check "SOUL tells the agent to go on with independent work" grep -q 'finish everything that does not depend on it' "$ROOT/hermes-bootstrap/SOUL.md"
check "doctor proves that it refuses" grep -q '^check owner-gate ' "$ROOT/scripts/doctor.sh"

image="nousresearch/hermes-agent:$(sed -n 's/^ARG HERMES_IMAGE_TAG=//p' "$ROOT/docker/Dockerfile.hermes")"
if command -v docker >/dev/null && docker image inspect "$image" >/dev/null 2>&1; then
  check "behaviour inside $image" docker run --rm -i --network none --user hermes --entrypoint /opt/hermes/.venv/bin/python \
    -e HERMES_HOME=/opt/data -e PYTHONDONTWRITEBYTECODE=1 -w /opt/hermes -v "$PLUGIN:/opt/hermes/plugins/shift-owner-gate:ro" -v "$ROOT/hermes-bootstrap/managed-keys.yaml:/opt/data/config.yaml:ro" "$image" - \
    < "$ROOT/hermes-bootstrap/tests/owner_gate_image.py"
else
  echo "SKIP - behaviour inside $image (Docker or the image is not available)"
fi

if [[ "$failures" -eq 0 ]]; then echo "all passed"; else echo "$failures failed" >&2; exit 1; fi
