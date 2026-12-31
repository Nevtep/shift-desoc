#!/bin/bash

# Coverage gate for the Shift contracts.
#
# Prints the coverage measured by `forge coverage` and fails when any contract is below the line
# or the branch minimum. If coverage cannot be computed, the gate fails and prints the forge
# error: it never falls back to an estimate.

set -euo pipefail

MIN_LINES=86
# A branch is uncovered when no test triggers a guard or takes one side of a condition. Some guards
# cannot be reached, which in a small contract is a large percentage: up to this many are accepted.
MIN_BRANCHES=95
MAX_UNCOVERED_BRANCHES=2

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

# Columns: | file | lines | statements | branches | functions |, each as "95.00% (95/100)"
FAILURES="$(awk -F'|' -v min_lines="$MIN_LINES" -v min_branches="$MIN_BRANCHES" -v max_uncovered="$MAX_UNCOVERED_BRANCHES" '
    $2 ~ /^ contracts\/.*\.sol *$/ {
        file = $2; gsub(/ /, "", file)
        if ($3 !~ /[0-9]% \([0-9]+\/[1-9]/) { print "❌ " file ": no lines were measured"; next }
        if ($5 !~ /[0-9]% \([0-9]+\/[0-9]/) { print "❌ " file ": no branch figure"; next }
        split($3, lines, "%"); split($5, branches, "%")
        if (lines[1] + 0 < min_lines) printf "❌ %s: %.2f%% of lines (minimum %d%%)\n", file, lines[1], min_lines
        count = $5; gsub(/.*\(|\).*/, "", count); split(count, hit, "/")
        if (branches[1] + 0 < min_branches && hit[2] - hit[1] > max_uncovered)
            printf "❌ %s: %.2f%% of branches, %d uncovered (minimum %d%%, or at most %d uncovered)\n", file, branches[1], hit[2] - hit[1], min_branches, max_uncovered
    }
' "$REPORT")"

# Every contract that defines functions must have been measured
while IFS= read -r FILE; do
    grep -qE '^    function ' "$FILE" || continue
    grep -qF "| $FILE " "$REPORT" || FAILURES+=$'\n'"❌ $FILE: not in the coverage report"
done < <(grep -rlE '^(abstract )?contract ' contracts --include='*.sol' | sort)

if [ -n "$FAILURES" ]; then
    echo "$FAILURES" | sed '/^$/d'
    echo "❌ Coverage check FAILED"
    exit 1
fi
echo "✅ Coverage check PASSED (every contract: at least ${MIN_LINES}% of lines and ${MIN_BRANCHES}% of branches or at most ${MAX_UNCOVERED_BRANCHES} uncovered)"
