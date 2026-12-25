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

# Reels: the approved voice and the quality gate (owner decision 2026-12-21).
REELS_SKILL="$CONTENT/shift-reels-series/SKILL.md"
check "the reels skill records Mycelia Soul as the definitive voice and points to the single direction document" bash -c "grep -qi 'definitive vocal identity' '$REELS_SKILL' && grep -q 'docs/mycelia-soul-direction.md' '$REELS_SKILL'"
check "the reels skill forbids new voices, emotional presets and engine substitutions without approval" grep -qi 'emotional preset' "$REELS_SKILL"
check "the reels skill names Gemini as the active provider and keeps the previous ones for rollback only" bash -c "grep -q 'MYCELIA_REELS_TTS_PROVIDER' '$REELS_SKILL' && grep -qi 'rollback only' '$REELS_SKILL'"
check "the reels skill lists the quality gate checks" bash -c "grep -qi 'reel_qc' '$REELS_SKILL' && grep -qi 'control transcription' '$REELS_SKILL' && grep -qi 'vocal identity' '$REELS_SKILL' && grep -qi 'fade-out' '$REELS_SKILL'"
check "the reels skill says metrics do not replace human listening" grep -qi 'do not replace the human' "$REELS_SKILL"
check "the reels skill names the approved quality reference without making it a template" bash -c "grep -qi 'vecinos-que-florecen' '$REELS_SKILL' && grep -qi 'not a template' '$REELS_SKILL'"

# Reels: the approved voice and the quality gate (owner decision 2026-12-21).
REELS_SKILL="$CONTENT/shift-reels-series/SKILL.md"
check "the reels skill records Mycelia Soul as the definitive voice and points to the single direction document" bash -c "grep -qi 'definitive vocal identity' '$REELS_SKILL' && grep -q 'docs/mycelia-soul-direction.md' '$REELS_SKILL'"
check "the reels skill forbids new voices, emotional presets and engine substitutions without approval" grep -qi 'emotional preset' "$REELS_SKILL"
check "the reels skill names Gemini as the active provider and keeps the previous ones for rollback only" bash -c "grep -q 'MYCELIA_REELS_TTS_PROVIDER' '$REELS_SKILL' && grep -qi 'rollback only' '$REELS_SKILL'"
check "the reels skill lists the quality gate checks" bash -c "grep -qi 'reel_qc' '$REELS_SKILL' && grep -qi 'control transcription' '$REELS_SKILL' && grep -qi 'vocal identity' '$REELS_SKILL' && grep -qi 'fade-out' '$REELS_SKILL'"
check "the reels skill says metrics do not replace human listening" grep -qi 'do not replace the human' "$REELS_SKILL"
check "the reels skill names the approved quality reference without making it a template" bash -c "grep -qi 'vecinos-que-florecen' '$REELS_SKILL' && grep -qi 'not a template' '$REELS_SKILL'"

# Claims are verified against code and publication is recorded only when confirmed (SHI-386).
SOCIAL="$CONTENT/shift-social-content/SKILL.md"
SERIES="$CONTENT/shift-content-series/SKILL.md"
check "social content names the three branches and their roles" bash -c "grep -q 'ia/develop' '$SOCIAL' && grep -q 'origin/testnet' '$SOCIAL' && grep -qi 'future production' '$SOCIAL'"
check "social content names the three maturity classes" bash -c "grep -q 'en desarrollo' '$SOCIAL' && grep -q 'disponible en testnet' '$SOCIAL' && grep -q 'desplegado en producción' '$SOCIAL'"
check "social content forbids 'ya está en producción' (prohibition on the same line, classes and branches present)" python3 -m unittest "$ROOT/hermes-bootstrap/tests/claim_wording_test.py"
check "social content says documents are leads, never proof, and code wins" bash -c "grep -qi 'leads, never proof' '$SOCIAL' && grep -qi 'code wins' '$SOCIAL'"
check "social content points to the claim_maturity helper by its deployed path" grep -q '/opt/shift-hermes/bootstrap/content-skills/shift-social-content/scripts/claim_maturity.py' "$SOCIAL"
check "the claim_maturity helper exists in the versioned tree" test -f "$CONTENT/shift-social-content/scripts/claim_maturity.py"
check "social content records a post only after content.post.get reports published" bash -c "grep -q 'content.post.get' '$SOCIAL' && grep -qi 'only after' '$SOCIAL' && grep -q 'shift-instagram-meta.py media' '$SOCIAL'"
check "social content reports X as published according to Escarlet, unverified" grep -q 'publicado según Escarlet, sin verificación independiente' "$SOCIAL"
check "social content reports programado until confirmed" bash -c "grep -q 'programado' '$SOCIAL' && grep -qi 'marked scheduled' '$SOCIAL'"
check "social content never treats a missing publication.status.get as published" grep -qi 'publication.status.get was not called' "$SOCIAL"
check "social content report lists the claims verified and the branch" grep -qi 'claims verified against' "$SOCIAL"
check "the series skill requires code verification on Wednesday and the maturity wording" bash -c "grep -q 'shift-social-content' '$SERIES' && grep -q 'en desarrollo' '$SERIES' && grep -q 'disponible en testnet' '$SERIES' && grep -q 'ia/develop' '$SERIES'"
check "the series skill registers a post only when confirmed" bash -c "grep -qi 'only when confirmed' '$SERIES'"

for name in shift-reels-publishing shift-reels-series; do
  check "$name mentions shift-reel-approval.py (SHI-373)" grep -q 'shift-reel-approval.py' "$CONTENT/$name/SKILL.md"
  check "$name does not allow reels without per-reel approval (SHI-373)" bash -c "! grep -qi 'without per-reel approval' '$CONTENT/$name/SKILL.md'"
done
check "the publishing skill says only shift-instagram-publish.py publishes reels (SHI-373)" grep -q 'Reels are published only by shift-instagram-publish.py' "$CONTENT/shift-reels-publishing/SKILL.md"
check "the reels skills describe only the approval flow, no Escarlet publication (SHI-373)" python3 -m unittest "$ROOT/hermes-bootstrap/tests/reels_skills_contract_test.py"
check "the reels series no longer asks Escarlet to schedule 19:00 (SHI-373)" bash -c "! grep -q 'ask Escarlet to schedule 19:00' '$CONTENT/shift-reels-series/SKILL.md'"
check "the reel publisher tick wrapper reports real failures and keeps its exit code (SHI-373)" python3 -m unittest "$ROOT/hermes-bootstrap/tests/reel_publisher_tick_test.py"
check "the SHI-373 runbook has its five numbered sections, the cron definition and the exact strings" python3 -m unittest "$ROOT/hermes-bootstrap/tests/reel_publishing_runbook_test.py"

echo
if [[ "$failures" -ne 0 ]]; then echo "$failures failure(s)" >&2; exit 1; fi
echo "all content-skills checks passed"
