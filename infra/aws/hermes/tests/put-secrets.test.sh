#!/usr/bin/env bash
# put-secrets.sh with a stubbed `aws`: the three META_ keys are uploaded as SecureString, and no value appears in any
# output, argv or leftover temp file (dry run, create, unchanged, update, failing put). SHI-372. No AWS access.
#
#   bash infra/aws/hermes/tests/put-secrets.test.sh
set -euo pipefail
command -v jq >/dev/null || { echo "skip - put-secrets tests (jq not installed)"; exit 0; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
failures=0
pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1" >&2; failures=$((failures + 1)); }
check() { local name="$1"; shift; if "$@"; then pass "$name"; else fail "$name"; fi; }

TOKEN="META-SENTINEL-9f3a7c1d-token"
OLD_TOKEN="META-SENTINEL-0b2e55aa-old"
APP_SECRET="META-SENTINEL-77c0de11-appsecret"

mkdir -p "$WORK/bin" "$WORK/state" "$WORK/tmp"
cat > "$WORK/bin/aws" <<'STUB'
#!/usr/bin/env bash
# Stub: state in $STUB_STATE/current.json ({"Parameters":[{Name,Value,Type}]}); argv is logged, values never are.
printf '%s\n' "$*" >> "$STUB_STATE/argv.log"
case "$1 $2" in
  "ssm get-parameters-by-path") cat "$STUB_STATE/current.json" ;;
  "ssm put-parameter")
    [[ "${STUB_FAIL_PUT:-0}" == 1 ]] && { echo "An error occurred (InternalServerError) when calling the PutParameter operation" >&2; exit 255; }
    file="${@: -1}"; file="${file#file://}"
    jq -e '.Type == "SecureString" and .Overwrite == true' "$file" >/dev/null || { echo "bad put" >&2; exit 2; }
    jq -r '.Name' "$file" >> "$STUB_STATE/puts.log"
    jq -c --slurpfile p "$file" '.Parameters |= (map(select(.Name != $p[0].Name)) + [{Name:$p[0].Name, Value:$p[0].Value, Type:$p[0].Type}])' \
      "$STUB_STATE/current.json" > "$STUB_STATE/next.json" && mv "$STUB_STATE/next.json" "$STUB_STATE/current.json" ;;
  *) echo "stub aws: unexpected $*" >&2; exit 2 ;;
esac
STUB
chmod +x "$WORK/bin/aws"
echo '{"Parameters":[]}' > "$WORK/state/current.json"

ENVF="$WORK/env.hermes"
APP_ID="META-SENTINEL-1234-appid"
write_env() { printf 'META_ACCESS_TOKEN=%s\nMETA_APP_ID=%s\nMETA_APP_SECRET=%s\nMETA_OTHER=META-SENTINEL-other\nTZ=America/Argentina/Cordoba\n' "$1" "$APP_ID" "$APP_SECRET" > "$ENVF"; }
run() { # run <outfile> [args]; never fails the test shell
  local out="$1"; shift
  PATH="$WORK/bin:$PATH" STUB_STATE="$WORK/state" TMPDIR="$WORK/tmp" bash "$HERE/put-secrets.sh" "$@" "$ENVF" > "$out" 2>&1 || echo "exit=$?" >> "$out"
}
no_secret_in() { ! grep -qE "META-SENTINEL" "$@"; }
stored() { jq -r --arg n "/shift/hermes/$1" '.Parameters[] | select(.Name == $n) | .Value' "$WORK/state/current.json"; }
puts() { [[ -f "$WORK/state/puts.log" ]] && grep -c "META_ACCESS_TOKEN" "$WORK/state/puts.log" || echo 0; }

write_env "$TOKEN"
run "$WORK/dry.out" --dry-run
check "dry run reports the key and writes nothing" bash -c "grep -q 'would create .*META_ACCESS_TOKEN' '$WORK/dry.out' && [[ \$(jq '.Parameters|length' '$WORK/state/current.json') == 0 ]]"
check "dry run never prints the token or the app secret" no_secret_in "$WORK/dry.out"

run "$WORK/create.out"
check "the token is created as a SecureString with the exact value" bash -c "[[ \"\$(jq -r '.Parameters[]|select(.Name==\"/shift/hermes/META_ACCESS_TOKEN\")|.Type' '$WORK/state/current.json')\" == SecureString ]]"
check "the stored value is the token" test "$(stored META_ACCESS_TOKEN)" = "$TOKEN"
check "create output never prints the token" no_secret_in "$WORK/create.out"
check "the app id and the app secret are stored exactly" test "$(stored META_APP_ID)|$(stored META_APP_SECRET)" = "$APP_ID|$APP_SECRET"
check "every META_ parameter is a SecureString" test "$(jq '[.Parameters[]|select((.Name|test("/META_")) and .Type != "SecureString")]|length' "$WORK/state/current.json")" = 0
check "an unlisted META_ key is never uploaded" test -z "$(stored META_OTHER)"
check "dry run names the app credentials" bash -c "grep -q 'would create .*META_APP_ID' '$WORK/dry.out' && grep -q 'would create .*META_APP_SECRET' '$WORK/dry.out'"
check "no secret in the aws argv" no_secret_in "$WORK/state/argv.log"

run "$WORK/same.out"
check "a second run reports unchanged and writes nothing more" bash -c "grep -q 'unchanged  META_ACCESS_TOKEN' '$WORK/same.out' && [[ \$(grep -c META_ACCESS_TOKEN '$WORK/state/puts.log') == 1 ]]"
check "unchanged output never prints the token" no_secret_in "$WORK/same.out"

write_env "$OLD_TOKEN"; run "$WORK/old.out"
write_env "$TOKEN"; run "$WORK/rot.out" --dry-run
check "a rotation shows update without the old or the new value" bash -c "grep -q 'would update .*META_ACCESS_TOKEN' '$WORK/rot.out'"
check "rotation output never prints either value" no_secret_in "$WORK/old.out" "$WORK/rot.out"
run "$WORK/rot2.out"
check "a real rotation stores the new value" test "$(stored META_ACCESS_TOKEN)" = "$TOKEN"

printf 'SHIFT_COMMUNITY_MANAGER_ID=111\nSHIFT_REEL_APPROVER_ID=222\n' > "$ENVF"; run "$WORK/cm.out"
check "the community manager id is uploaded" test "$(stored SHIFT_COMMUNITY_MANAGER_ID)" = 111
check "the previous name is never uploaded, so SSM holds one value" test -z "$(stored SHIFT_REEL_APPROVER_ID)"
check "skipping the previous name is reported" grep -q 'skipped .*SHIFT_REEL_APPROVER_ID' "$WORK/cm.out"
# Gemini TTS (SHI-402): the five keys are uploaded; only the model and the selectors may be shown.
gemini_env() { printf 'GEMINI_API_KEY=META-SENTINEL-gemkey\nGEMINI_TTS_MODEL=gemini-3.8-flash-tts\nGEMINI_TTS_VOICE_ID=META-SENTINEL-voice\nGEMINI_OTHER=x\nMYCELIA_OTHER=x\nMYCELIA_REELS_TTS_PROVIDER=%s\nMYCELIA_TELEGRAM_TTS_PROVIDER=zonos3\n' "$1" > "$ENVF"; }
gemini_env qwen3; run "$WORK/gem.out"
check "the Gemini key, model and voice id are stored exactly" test "$(stored GEMINI_API_KEY)|$(stored GEMINI_TTS_MODEL)|$(stored GEMINI_TTS_VOICE_ID)" = "META-SENTINEL-gemkey|gemini-3.8-flash-tts|META-SENTINEL-voice"
check "both selectors are stored" test "$(stored MYCELIA_REELS_TTS_PROVIDER)|$(stored MYCELIA_TELEGRAM_TTS_PROVIDER)" = "qwen3|zonos3"
check "unlisted GEMINI_ and MYCELIA_ keys are never uploaded" test -z "$(stored GEMINI_OTHER)$(stored MYCELIA_OTHER)"
gemini_env gemini; run "$WORK/gem2.out" --dry-run
check "the dry run shows the selector change" grep -q 'would update MYCELIA_REELS_TTS_PROVIDER (qwen3 -> gemini)' "$WORK/gem2.out"
check "the Gemini key and the voice id are never printed" no_secret_in "$WORK/gem.out" "$WORK/gem2.out"
# The publisher switch (SHI-433) is not secret: turning it on or off must be visible in the dry run.
printf 'META_PUBLISH_ENABLED=false\n' > "$ENVF"; run "$WORK/pub.out"
check "the publisher switch is stored" test "$(stored META_PUBLISH_ENABLED)" = false
printf 'META_PUBLISH_ENABLED=true\n' > "$ENVF"; run "$WORK/pub2.out" --dry-run
check "the dry run shows the switch being turned on" grep -q 'would update META_PUBLISH_ENABLED (false -> true)' "$WORK/pub2.out"
run "$WORK/pub3.out"; printf 'META_PUBLISH_ENABLED=false\n' > "$ENVF"; run "$WORK/pub4.out"
check "an explicit false turns it off again" test "$(stored META_PUBLISH_ENABLED)" = false
write_env "$TOKEN"

echo '{"Parameters":[]}' > "$WORK/state/current.json"
STUB_FAIL_PUT=1 run "$WORK/fail.out"
check "a failing put exits non-zero" grep -q '^exit=' "$WORK/fail.out"
check "a failing put prints no secret" no_secret_in "$WORK/fail.out"
check "no temp file with a secret is left behind" bash -c "[[ -z \"\$(ls -A '$WORK/tmp')\" ]]"
check "the whole argv log is clean" no_secret_in "$WORK/state/argv.log"

echo
if (( failures )); then echo "$failures check(s) failed" >&2; exit 1; fi
echo "all put-secrets checks passed"
