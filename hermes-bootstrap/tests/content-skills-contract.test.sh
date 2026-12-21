#!/usr/bin/env bash
# Contract checks for the content skills shipped in hermes-bootstrap/content-skills:
# every one is a valid skill, none is duplicated in another root, bootstrap refuses a duplicate
# and verifies each is loaded, and every cron prompt names only skills that exist.
#
#   bash hermes-bootstrap/tests/content-skills-contract.test.sh
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CONTENT="$ROOT/hermes-bootstrap/content-skills"
BOOT="$ROOT/scripts/bootstrap.sh"
failures=0
pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1" >&2; failures=$((failures + 1)); }
check() { local name="$1"; shift; if "$@"; then pass "$name"; else fail "$name"; fi; }

for dir in "$CONTENT"/*/; do
  name="$(basename "$dir")"
  check "$name has SKILL.md with a matching name" bash -c "grep -q '^name: $name\$' '$dir/SKILL.md'"
  check "$name has a description" bash -c "grep -qE '^description: .{10,}' '$dir/SKILL.md'"
  check "$name is not also in hermes-bootstrap/skills" bash -c "! test -e '$ROOT/hermes-bootstrap/skills/$name'"
done
check "bootstrap fails on a skill name present in two roots" grep -q 'present in two roots' "$BOOT"
check "bootstrap verifies each content skill is loaded" grep -q 'content-skills/\*/' "$BOOT"
check "this branch adds no long dashes to content skills" bash -c "! git -C '$ROOT' diff origin/main -U0 -- hermes-bootstrap/content-skills | grep -P '^\+[^+].*(\x{2014}|\x{2013})'"

# International Spanish (owner decision 2026-12-21): public communication uses tuteo and universal words.
# No content skill may ask for voseo or use local words, and every skill that writes in public declares the rule.
# The Language rule itself and a "no ..." prohibition may name the forbidden words, so lines that declare or forbid them are skipped.
check "no content skill asks for voseo or local words" bash -c "! grep -rniP '(?<![\\w])(vos|querés|podés|tenés|sabés|pasás|acordás|mirá|fijate|acordate|cuadra|pibes?|laburo|rioplatense|se necesita una mano)(?![\\w])' '$CONTENT' --include=SKILL.md | grep -viE '^[^:]+:[0-9]+:(Language \\(owner decision|- Narration in warm international Spanish)'"
for name in shift-content-series shift-reels-series shift-community-management shift-social-content; do
  check "$name declares international Spanish with tuteo" grep -qi 'international Spanish' "$CONTENT/$name/SKILL.md"
done
check "the reels skill keeps the narration rule: tuteo, same as captions" grep -qi 'narration.*tuteo\|tuteo.*narration' "$CONTENT/shift-reels-series/SKILL.md"

echo
if [[ "$failures" -ne 0 ]]; then echo "$failures failure(s)" >&2; exit 1; fi
echo "all content-skills checks passed"
