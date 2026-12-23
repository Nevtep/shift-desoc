#!/usr/bin/env bash
# Tests for shift-social-analytics.py: a store of posts and metric snapshots that
# never invents a number. A missing metric is null ("not available"), a real zero
# stays zero, snapshots are taken at 24h, 72h and 7d, and the weekly report says
# "no disponible" instead of filling gaps.
#
#   bash hermes-bootstrap/tests/social-analytics.test.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MOD="$HERE/scripts/shift-social-analytics.py"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
failures=0
pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1" >&2; failures=$((failures + 1)); }
# pre <SETUP|MULTI> <expr>: run the named setup statements, then evaluate <expr>.
pre() { local setup="${!1}"; PRE="$setup" py "$2"; }
check() { local name="$1"; shift; if "$@"; then pass "$name"; else fail "$name"; fi; }
# py <expr>: run $PRE (statements) and then evaluate <expr> with the module as `a`.
py() {
  python3 - "$MOD" "$1" <<'PY'
import importlib.util, os, sys
spec = importlib.util.spec_from_file_location("a", sys.argv[1])
a = importlib.util.module_from_spec(spec); spec.loader.exec_module(a)
scope = {"a": a}
exec(os.environ.get("PRE", ""), scope)
sys.exit(0 if eval(sys.argv[2], scope) else 1)
PY
}
check "module exists" test -f "$MOD"

SETUP='s = a.new_store(); a.add_post(s, {"id": "p1", "format": "reel", "series": "El mundo que aceptamos", "topic": "t", "opening": "seed", "duration_sec": 30, "published_at": "2026-12-21T22:00:00+00:00"})'

# 1. posts are idempotent by id
check "adding the same post twice keeps one" pre SETUP "(a.add_post(s, {'id': 'p1', 'format': 'reel', 'published_at': '2026-12-21T22:00:00+00:00'}), len(s['posts']) == 1)[-1]"
check "a post needs an id and a publish time" py "(lambda s: (lambda r: r)(not any([a.try_add(s, {'format': 'reel'}), a.try_add(s, {'id': 'x'})])))(a.new_store())"

# 2. snapshots: unknown metrics are null, a real zero is kept
check "unreported metric is null" pre SETUP "(a.record_snapshot(s, 'p1', '24h', {'reach': 120}, source='insights', taken_at='2026-12-22T22:05:00+00:00'), s['posts']['p1']['snapshots']['24h']['metrics']['likes'] is None)[-1]"
check "real zero stays zero" pre SETUP "(a.record_snapshot(s, 'p1', '24h', {'reach': 120, 'likes': 0}, source='insights', taken_at='2026-12-22T22:05:00+00:00'), s['posts']['p1']['snapshots']['24h']['metrics']['likes'] == 0)[-1]"
check "unknown metric names are rejected" pre SETUP "not a.try_snapshot(s, 'p1', '24h', {'vibes': 9})"
check "negative or non numeric values are rejected" pre SETUP "not a.try_snapshot(s, 'p1', '24h', {'reach': -1}) and not a.try_snapshot(s, 'p1', '24h', {'reach': 'mucho'})"
check "unknown window is rejected" pre SETUP "not a.try_snapshot(s, 'p1', '48h', {'reach': 1})"
check "snapshot of an unknown post is rejected" pre SETUP "not a.try_snapshot(s, 'zzz', '24h', {'reach': 1})"
check "a window is not overwritten by a second snapshot" pre SETUP "(a.record_snapshot(s, 'p1', '24h', {'reach': 120}, source='insights', taken_at='2026-12-22T22:05:00+00:00'), not a.try_snapshot(s, 'p1', '24h', {'reach': 999}))[-1]"
check "source is recorded" pre SETUP "(a.record_snapshot(s, 'p1', '24h', {'reach': 1}, source='manual', taken_at='2026-12-22T22:05:00+00:00'), s['posts']['p1']['snapshots']['24h']['source'] == 'manual')[-1]"

# 3. which measurements are due
check "nothing is due before 24h" pre SETUP "a.due_snapshots(s, '2026-12-22T21:00:00+00:00') == []"
check "24h is due after 24h" pre SETUP "a.due_snapshots(s, '2026-12-22T22:00:01+00:00') == [('p1', '24h')]"
check "72h and 7d come later" pre SETUP "a.due_snapshots(s, '2026-12-29T23:00:00+00:00') == [('p1', '24h'), ('p1', '72h'), ('p1', '7d')]"
check "a taken window is not due again" pre SETUP "(a.record_snapshot(s, 'p1', '24h', {'reach': 1}, source='insights', taken_at='2026-12-22T22:05:00+00:00'), a.due_snapshots(s, '2026-12-23T00:00:00+00:00') == [])[-1]"

# 4. weekly summary: averages only over posts that reported the metric
MULTI='s = a.new_store(); [a.add_post(s, {"id": i, "format": f, "series": sr, "published_at": "2026-12-21T22:00:00+00:00"}) for i, f, sr in [("a", "reel", "S1"), ("b", "reel", "S1"), ("c", "carousel", "S2")]]; a.record_snapshot(s, "a", "7d", {"reach": 100, "likes": 0}, source="insights", taken_at="2026-12-28T22:00:00+00:00"); a.record_snapshot(s, "b", "7d", {"reach": 300}, source="insights", taken_at="2026-12-28T22:00:00+00:00")'
check "average counts only reporting posts" pre MULTI "a.summarize(s, '2026-12-28T23:00:00+00:00')['by_series']['S1']['reach'] == {'avg': 200.0, 'n': 2}"
check "a metric nobody reported is not available" pre MULTI "a.summarize(s, '2026-12-28T23:00:00+00:00')['by_series']['S1']['saves'] is None"
check "zero counts in the average" pre MULTI "a.summarize(s, '2026-12-28T23:00:00+00:00')['by_series']['S1']['likes'] == {'avg': 0.0, 'n': 1}"
check "baseline flag during the first 30 days" pre MULTI "a.summarize(s, '2026-12-28T23:00:00+00:00')['baseline'] is True"
check "baseline flag ends after 30 days" pre MULTI "a.summarize(s, '2027-02-10T23:00:00+00:00')['baseline'] is False"
check "small sample is flagged" pre MULTI "a.summarize(s, '2026-12-28T23:00:00+00:00')['small_sample'] is True"
check "counts by format" pre MULTI "a.summarize(s, '2026-12-28T23:00:00+00:00')['by_format']['reel']['posts'] == 2"

# 5. followers: a series of points, growth only when there are two
check "followers growth needs two points" py "(lambda s: (a.record_followers(s, 8, '2026-12-20T20:00:00+00:00'), a.followers_growth(s) is None)[-1])(a.new_store())"
check "followers growth" py "(lambda s: (a.record_followers(s, 8, '2026-12-20T20:00:00+00:00'), a.record_followers(s, 11, '2026-12-27T20:00:00+00:00'), a.followers_growth(s) == {'from': 8, 'to': 11, 'delta': 3})[-1])(a.new_store())"
check "followers zero is a real value" py "(lambda s: (a.record_followers(s, 0, '2026-12-20T20:00:00+00:00'), s['followers'][0]['count'] == 0)[-1])(a.new_store())"

# 6. report text never invents
check "report says no disponible for gaps" pre MULTI "'no disponible' in a.render_report(s, '2026-12-28T23:00:00+00:00')"
check "report states baseline" pre MULTI "'línea de base' in a.render_report(s, '2026-12-28T23:00:00+00:00')"
check "empty store still renders" py "('no disponible' in a.render_report(a.new_store(), '2026-12-28T23:00:00+00:00'))"

# 7. persistence: save and load, atomic, tolerant of a missing file
check "load of a missing file is an empty store" py "a.load_store('$WORK/none.json')['posts'] == {}"
check "save and load round trip" pre SETUP "(a.save_store(s, '$WORK/s.json'), a.load_store('$WORK/s.json') == s)[-1]"
check "a corrupt file is not silently replaced" bash -c "echo '{bad' > $WORK/bad.json; ! python3 - '$MOD' '$WORK/bad.json' 2>/dev/null <<'PY'
import importlib.util, sys
spec = importlib.util.spec_from_file_location('a', sys.argv[1]); a = importlib.util.module_from_spec(spec); spec.loader.exec_module(a)
a.load_store(sys.argv[2])
PY"

# 8. guards and the command line (audit of PR 254)
check "a negative follower count raises ValueError" bash -c "python3 - '$MOD' <<'PY'
import importlib.util, sys
spec = importlib.util.spec_from_file_location('a', sys.argv[1]); a = importlib.util.module_from_spec(spec); spec.loader.exec_module(a)
try:
    a.record_followers(a.new_store(), -3, '2026-12-20T20:00:00+00:00')
except ValueError:
    sys.exit(0)
sys.exit(1)
PY"
CLI="python3 $MOD"
export SHIFT_ANALYTICS_STORE="$WORK/cli.json"
rm -f "$SHIFT_ANALYTICS_STORE"
check "cli: a bad --at is refused" bash -c "! $CLI followers --count 5 --at not-a-date >/dev/null 2>&1"
check "cli: a negative count is refused" bash -c "! $CLI followers --count -2 --at 2026-12-20T20:00:00+00:00 >/dev/null 2>&1"
check "cli: add-post then due is empty before 24h" bash -c "$CLI add-post --json '{\"id\":\"c1\",\"format\":\"reel\",\"series\":\"S\",\"published_at\":\"2026-12-21T22:00:00+00:00\"}' >/dev/null && [ \"\$($CLI due --now 2026-12-21T23:00:00+00:00)\" = '[]' ]"
check "cli: due lists 24h after a day" bash -c "$CLI due --now 2026-12-22T22:30:00+00:00 | grep -q 24h"
check "cli: report prints no disponible" bash -c "$CLI report --now 2026-12-28T23:00:00+00:00 | grep -q 'no disponible'"
check "cli: two writers do not lose a post" bash -c "for i in 1 2 3 4 5 6; do $CLI add-post --json \"{\\\"id\\\":\\\"w\$i\\\",\\\"format\\\":\\\"reel\\\",\\\"series\\\":\\\"S\\\",\\\"published_at\\\":\\\"2026-12-21T22:00:00+00:00\\\"}\" >/dev/null & done; wait; python3 -c 'import json;print(len(json.load(open(\"$SHIFT_ANALYTICS_STORE\"))[\"posts\"]))' | grep -q '^7$'"
unset SHIFT_ANALYTICS_STORE

# 9. SHI-384: channels, late reads, caption_start
CH='s = a.new_store(); a.add_post(s, {"id": "e1:instagram", "format": "carousel", "series": "S", "caption_start": "Hola mundo", "published_at": "2026-12-21T12:00:00+00:00"}); a.add_post(s, {"id": "e1:x", "format": "x_image", "series": "S", "published_at": "2026-12-21T12:00:00+00:00"})'
check "add-post keeps the optional caption_start" pre CH "s['posts']['e1:instagram']['caption_start'] == 'Hola mundo' and s['posts']['e1:x']['caption_start'] is None"
check "due without a channel still lists everything" pre CH "a.due_snapshots(s, '2026-12-22T13:00:00+00:00') == [('e1:instagram', '24h'), ('e1:x', '24h')]"
check "due for instagram leaves X out" pre CH "a.due_snapshots(s, '2026-12-22T13:00:00+00:00', channel='instagram') == [('e1:instagram', '24h')]"
check "due for x lists only X" pre CH "a.due_snapshots(s, '2026-12-22T13:00:00+00:00', channel='x') == [('e1:x', '24h')]"
check "a post id without suffix is instagram" pre SETUP "a.due_snapshots(s, '2026-12-22T22:30:00+00:00', channel='instagram') == [('p1', '24h')]"
check "a read close to the window end is not late" pre CH "(a.record_snapshot(s, 'e1:instagram', '24h', {'reach': 5}, source='insights', taken_at='2026-12-22T13:00:00+00:00'), s['posts']['e1:instagram']['snapshots']['24h']['late'] is False and s['posts']['e1:instagram']['snapshots']['24h']['window_ends_at'] == '2026-12-22T12:00:00+00:00')[-1]"
check "a read days after the window is late" pre CH "(a.record_snapshot(s, 'e1:instagram', '24h', {'reach': 5}, source='insights', taken_at='2026-12-25T13:00:00+00:00'), s['posts']['e1:instagram']['snapshots']['24h']['late'] is True)[-1]"
LATE="$CH; a.record_snapshot(s, 'e1:instagram', '24h', {'reach': 777}, source='insights', taken_at='2026-12-25T13:00:00+00:00')"
check "report says lectura tardía for a late read" pre LATE "'lectura tardía' in a.render_report(s, '2026-12-26T00:00:00+00:00')"
check "a late read is not averaged as the value at the window" pre LATE "a.summarize(s, '2026-12-26T00:00:00+00:00')['by_series']['S']['reach'] is None"
check "report shows the late total with its read time" pre LATE "'777' in a.render_report(s, '2026-12-26T00:00:00+00:00') and '2026-12-25' in a.render_report(s, '2026-12-26T00:00:00+00:00')"
check "an old snapshot without late flags is derived, not broken" pre CH "(s['posts']['e1:instagram']['snapshots'].update({'24h': {'taken_at': '2026-12-22T13:00:00+00:00', 'source': 'manual', 'metrics': {m: None for m in a.METRICS}}}), a.render_report(s, '2026-12-26T00:00:00+00:00'))[-1] is not None"
check "report separates X as no disponible with the reason" pre CH "'no hay acceso a estadísticas de X' in a.render_report(s, '2026-12-22T13:00:00+00:00')"
check "report pending count is instagram only" pre CH "'Mediciones pendientes de tomar (Instagram): 1' in a.render_report(s, '2026-12-22T13:00:00+00:00')"
export SHIFT_ANALYTICS_STORE="$WORK/ch.json"
rm -f "$SHIFT_ANALYTICS_STORE"
$CLI add-post --json '{"id":"z:instagram","format":"carousel","series":"S","published_at":"2026-12-21T12:00:00+00:00"}' >/dev/null
$CLI add-post --json '{"id":"z:x","format":"x_image","series":"S","published_at":"2026-12-21T12:00:00+00:00"}' >/dev/null
check "cli: due defaults to instagram only" bash -c "[ \"\$($CLI due --now 2026-12-22T13:00:00+00:00 2>/dev/null)\" = '[[\"z:instagram\", \"24h\"]]' ]"
check "cli: due says X is not available on stderr" bash -c "$CLI due --now 2026-12-22T13:00:00+00:00 2>&1 >/dev/null | grep -q 'no hay acceso a estadísticas de X'"
check "cli: due --channel all lists both" bash -c "$CLI due --channel all --now 2026-12-22T13:00:00+00:00 | grep -q 'z:x'"
check "cli: add-post stores caption_start" bash -c "$CLI add-post --json '{\"id\":\"q:instagram\",\"format\":\"carousel\",\"series\":\"S\",\"caption_start\":\"Hola\",\"published_at\":\"2026-12-21T12:00:00+00:00\"}' >/dev/null && grep -q '\"caption_start\": \"Hola\"' $SHIFT_ANALYTICS_STORE"
CAP='{"id":"r:instagram","format":"carousel","series":"S","published_at":"2026-12-21T12:00:00+00:00"}'
$CLI add-post --caption-start "Cripto sin miedo 2" --json "$CAP" >/dev/null
check "cli: add-post accepts --caption-start" grep -q "Cripto sin miedo 2" "$SHIFT_ANALYTICS_STORE"
check "a daily-cron read 29h after the window is not late" pre CH "(a.record_snapshot(s, 'e1:instagram', '24h', {'reach': 5}, source='insights', taken_at='2026-12-23T17:00:00+00:00'), s['posts']['e1:instagram']['snapshots']['24h']['late'] is False)[-1]"
check "a read 40h after the window is late" pre CH "(a.record_snapshot(s, 'e1:instagram', '24h', {'reach': 5}, source='insights', taken_at='2026-12-24T04:00:00+00:00'), s['posts']['e1:instagram']['snapshots']['24h']['late'] is True)[-1]"
unset SHIFT_ANALYTICS_STORE

echo
if [[ "$failures" -ne 0 ]]; then echo "$failures failure(s)" >&2; exit 1; fi
echo "all social-analytics checks passed"
