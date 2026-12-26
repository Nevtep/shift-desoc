#!/usr/bin/env bash
# Create or update the private bucket Meta downloads reels from (reel-media.yaml). It never touches the shift-hermes stack.
# Usage: deploy-reel-media.sh [--dry-run]   (--dry-run creates a change set, shows it and applies nothing)
source "$(dirname "$0")/common.sh"
case "${1:-}" in
  "") extra=() ;;
  --dry-run) extra=(--no-execute-changeset) ;;
  *) echo "Usage: deploy-reel-media.sh [--dry-run]" >&2; exit 2 ;;
esac
role="$(aws cloudformation describe-stack-resource --stack-name "$STACK_NAME" --logical-resource-id InstanceRole \
  --query StackResourceDetail.PhysicalResourceId --output text)"
aws cloudformation deploy \
  --stack-name "$STACK_NAME-reel-media" \
  --template-file "$HERE/reel-media.yaml" \
  --capabilities CAPABILITY_IAM \
  --parameter-overrides "InstanceRoleName=$role" "ParameterPath=$PARAM_PATH" \
  --tags Project=shift Component=hermes ${extra[@]+"${extra[@]}"}
[[ ${#extra[@]} -gt 0 ]] || echo "Next: $HERE/update.sh, so Hermes receives SHIFT_REEL_MEDIA_BUCKET"
