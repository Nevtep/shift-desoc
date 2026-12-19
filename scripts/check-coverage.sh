#!/bin/bash

# Coverage gate for the Shift contracts.
#
# Prints the line coverage measured by `forge coverage` for every contract and fails when a
# gated contract is below the threshold. If coverage cannot be computed, the gate fails and
# prints the forge error: it never falls back to an estimate.

set -euo pipefail

COVERAGE_THRESHOLD=86
# Contracts that must meet the threshold. The rest are reported but do not decide the result.
GATED_CONTRACTS=("ShiftGovernor")

cd "$(dirname "${BASH_SOURCE[0]}")/.."

REPORT="$(mktemp)"
trap 'rm -f "$REPORT"' EXIT

not_computed() {
    echo "❌ Contract coverage could not be computed: $1"
    echo "--- last lines of forge coverage ---"
    tail -n 40 "$REPORT"
    exit 1
}

echo "Measuring contract coverage..."
bash scripts/forge-coverage.sh --report summary > "$REPORT" 2>&1 || not_computed "forge coverage failed"

grep -qE '^\| contracts/.*\.sol ' "$REPORT" || not_computed "forge printed no coverage table"

echo ""
grep -E '^\| (File|contracts/|Total)' "$REPORT"
echo ""

FAILURES=0
for CONTRACT in "${GATED_CONTRACTS[@]}"; do
    LINE_PCT="$(awk -F'|' -v file="/$CONTRACT.sol" '
        { path = $2; gsub(/ /, "", path) }
        substr(path, length(path) - length(file) + 1) == file { split($3, pct, "%"); gsub(/ /, "", pct[1]); print pct[1]; exit }
    ' "$REPORT")"

    if ! [[ "$LINE_PCT" =~ ^[0-9]+(\.[0-9]+)?$ ]]; then
        echo "❌ $CONTRACT: not found in the coverage report"
        FAILURES=$((FAILURES + 1))
    elif awk -v pct="$LINE_PCT" -v min="$COVERAGE_THRESHOLD" 'BEGIN { exit !(pct < min) }'; then
        echo "❌ $CONTRACT: ${LINE_PCT}% line coverage (below ${COVERAGE_THRESHOLD}%)"
        FAILURES=$((FAILURES + 1))
    else
        echo "✅ $CONTRACT: ${LINE_PCT}% line coverage"
    fi
done

if [ "$FAILURES" -gt 0 ]; then
    echo "❌ Coverage check FAILED: $FAILURES gated contract(s) without ${COVERAGE_THRESHOLD}% line coverage"
    exit 1
fi
echo "✅ Coverage check PASSED (threshold ${COVERAGE_THRESHOLD}%)"
