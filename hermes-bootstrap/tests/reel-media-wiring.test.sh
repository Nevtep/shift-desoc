#!/usr/bin/env bash
# The private bucket of the reels (SHI-434): the template keeps it private and temporary, and its name reaches the publisher:
#   reel-media.yaml (SSM) -> docker-compose.hermes.yml (init only) -> bootstrap.sh -> $HERMES_HOME/.env
#
#   bash hermes-bootstrap/tests/reel-media-wiring.test.sh
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
failures=0
check() { local name="$1"; shift; if "$@"; then echo "ok   - $name"; else echo "FAIL - $name" >&2; failures=$((failures + 1)); fi; }
t="$ROOT/infra/aws/hermes/reel-media.yaml"; compose="$ROOT/docker-compose.hermes.yml"; bootstrap="$ROOT/scripts/bootstrap.sh"

for k in BlockPublicAcls BlockPublicPolicy IgnorePublicAcls RestrictPublicBuckets; do check "$k" grep -q "$k: true" "$t"; done
check "no ACLs" grep -q 'ObjectOwnership: BucketOwnerEnforced' "$t"
check "encrypted at rest" grep -q 'SSEAlgorithm: AES256' "$t"
check "everything is deleted after a day" grep -q 'ExpirationInDays: 1' "$t"
check "only TLS" grep -q 'aws:SecureTransport: "false"' "$t"
check "no signature lives more than an hour" grep -q 's3:signatureAge: "3600000"' "$t"
check "the host can put, get and delete, nothing else" test "$(grep -oE 's3:(Put|Get|Delete|List)[A-Za-z]*|s3:\*' "$t" | sort | uniq -c | tr -s ' \n' ' ')" = " 2 s3:* 1 s3:DeleteObject 1 s3:GetObject 1 s3:PutObject "
check "only under reels/" grep -qF 'Resource: !Sub "${Bucket.Arn}/reels/*"' "$t"
check "the only Allow is the one of the host" test "$(grep -c 'Effect: Allow' "$t")" = 1
check "the host stack is not touched" bash -c "! grep -q 'template.yaml' '$ROOT/infra/aws/hermes/deploy-reel-media.sh'"

check "only init receives it" test "$(grep -cF 'SHIFT_REEL_MEDIA_BUCKET: ${SHIFT_REEL_MEDIA_BUCKET:-}' "$compose") $(sed -n '/^  init:/,/^  gateway:/p' "$compose" | grep -c 'SHIFT_REEL_MEDIA_BUCKET:')" = "1 1"
{ sed -n '/^write_secret() {/,/^}/p' "$bootstrap"; grep '^write_secret SHIFT_REEL_MEDIA_BUCKET ' "$bootstrap"; } > "$WORK/block.sh"
boot() { env -i PATH="$PATH" HERMES_HOME="$WORK" "$@" bash -c "set -euo pipefail; source '$WORK/block.sh'"; }
echo "OTHER=kept" > "$WORK/.env"
boot SHIFT_REEL_MEDIA_BUCKET=us-east-1/a-bucket
check "bootstrap writes it" grep -qx 'SHIFT_REEL_MEDIA_BUCKET=us-east-1/a-bucket' "$WORK/.env"
check "other keys stay" grep -qx OTHER=kept "$WORK/.env"

# The deploy script against a stand-in of the AWS CLI.
mkdir "$WORK/bin"; printf '#!/usr/bin/env bash\necho "$*" >> "%s"\n[[ "$2" == describe-stack-resource ]] && echo the-role || true\n' "$WORK/aws.log" > "$WORK/bin/aws"; chmod +x "$WORK/bin/aws"
dep() { : > "$WORK/aws.log"; PATH="$WORK/bin:$PATH" bash "$ROOT/infra/aws/hermes/deploy-reel-media.sh" "$@" > "$WORK/dep.out" 2>&1; }
dep --dry-run
check "the dry run applies nothing" grep -q -- '--no-execute-changeset' "$WORK/aws.log"
dep
check "it deploys its own stack for the role of the host" grep -q -- 'deploy --stack-name shift-hermes-reel-media .*InstanceRoleName=the-role' "$WORK/aws.log"
check "a real run is not a dry run" bash -c "! grep -q no-execute '$WORK/aws.log'"
check "an unknown argument does nothing" bash -c "! PATH='$WORK/bin:$PATH' bash '$ROOT/infra/aws/hermes/deploy-reel-media.sh' --now >/dev/null 2>&1"

echo
if (( failures )); then echo "$failures check(s) failed" >&2; exit 1; fi
echo "all reel-media-wiring checks passed"
