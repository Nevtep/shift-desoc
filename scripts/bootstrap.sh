#!/usr/bin/env bash
set -euo pipefail

export HERMES_HOME="${HERMES_HOME:-/opt/data}"
# The image's main-wrapper exports HOME=/opt/data before running this script.
export HOME="${HOME:-$HERMES_HOME}"
REPO_DIR="${SHIFT_REPO_DIR:-/workspace/shift}"
REPO_URL="${SHIFT_REPO_URL:?SHIFT_REPO_URL is required}"
BOOTSTRAP=/opt/shift-hermes/bootstrap

mkdir -p "$HERMES_HOME" "$HOME" "$HERMES_HOME/skills" /workspace
chmod 700 "$HERMES_HOME" "$HOME" || true

# The agent terminal PATH includes $HERMES_HOME/bin but not the Hermes venv, so
# skills and cron runs can call `hermes` (e.g. to trigger the dev loop). The
# target is the image's shim, which drops root callers to the hermes user.
mkdir -p "$HERMES_HOME/bin"
ln -sfn /opt/hermes/bin/hermes "$HERMES_HOME/bin/hermes"

# Seed configuration once. The image's stage2 hook has already written a
# default config.yaml by now, so a marker (not file existence) decides whether
# the Shift baseline still has to be merged in. Afterwards Hermes and the
# operator own the file.
SEED_MARKER="$HERMES_HOME/.shift-config-seeded"
touch "$HERMES_HOME/config.yaml"
# SOUL.md is seeded once and then owned by Hermes/the operator; only its
# repo-managed rules block is kept current on existing volumes.
# Malformed markers leave the file untouched and only warn: a hand-edited
# SOUL.md must never stop the agent from booting.
# The image's entrypoint already drops to the hermes user; if bootstrap ever
# runs as root, update the agent-owned file as its owner so no root process
# reads or writes through the agent's directory.
soul_update=(bash "$BOOTSTRAP/scripts/shift-soul-managed-rules.sh" "$BOOTSTRAP/SOUL.md" "$HERMES_HOME/SOUL.md")
if [[ "$(id -u)" -eq 0 ]] && id hermes >/dev/null 2>&1; then
  soul_update=(runuser -u hermes -- "${soul_update[@]}")
fi
"${soul_update[@]}" \
  || echo "WARNING: SOUL.md managed rules not applied; fix its shift:managed-rules markers by hand." >&2

# Re-assert repo-managed keys (skills dirs, MCP servers, cron limits) on every
# bootstrap so reviewed changes reach existing volumes, and stamp the config
# version so Hermes does not treat the seeded file as an unmigratable legacy
# config.
seed_layer=""
[[ -f "$SEED_MARKER" ]] || seed_layer="$BOOTSTRAP/config.yaml"
/opt/hermes/.venv/bin/python - "$HERMES_HOME/config.yaml" "$BOOTSTRAP/managed-keys.yaml" "$seed_layer" <<'PY'
import sys, yaml
from hermes_cli.config import DEFAULT_CONFIG

config_path, managed_path, seed_path = sys.argv[1], sys.argv[2], sys.argv[3]
with open(config_path) as fh:
    config = yaml.safe_load(fh) or {}
layers = [seed_path] if seed_path else []
layers.append(managed_path)

def merge(dst, src):
    for key, value in src.items():
        if isinstance(value, dict) and isinstance(dst.get(key), dict):
            merge(dst[key], value)
        else:
            dst[key] = value

for layer in layers:
    with open(layer) as fh:
        merge(config, yaml.safe_load(fh) or {})
config.setdefault("_config_version", DEFAULT_CONFIG.get("_config_version"))
with open(config_path, "w") as fh:
    yaml.safe_dump(config, fh, sort_keys=False)
PY
touch "$SEED_MARKER"

# Hermes profiles (created with `hermes profile create`, e.g. for other models)
# copy config.yaml at creation time and are never updated by Hermes afterwards.
# Re-assert the repo-managed keys in each of them too, otherwise a cron job that
# runs under a profile gets terminal.home_mode=profile (HOME under the profile
# dir, so gh/git/Claude Code look unauthenticated) and loses the skill dirs and
# MCP servers.
for profile_cfg in "$HERMES_HOME"/profiles/*/config.yaml; do
  [[ -f "$profile_cfg" ]] || continue
  /opt/hermes/.venv/bin/python - "$profile_cfg" "$BOOTSTRAP/managed-keys.yaml" <<'PY'
import sys, yaml
from hermes_cli.config import DEFAULT_CONFIG

config_path, managed_path = sys.argv[1], sys.argv[2]
with open(config_path) as fh:
    config = yaml.safe_load(fh) or {}
with open(managed_path) as fh:
    managed = yaml.safe_load(fh) or {}

def merge(dst, src):
    for key, value in src.items():
        if isinstance(value, dict) and isinstance(dst.get(key), dict):
            merge(dst[key], value)
        else:
            dst[key] = value

merge(config, managed)
config.setdefault("_config_version", DEFAULT_CONFIG.get("_config_version"))
with open(config_path, "w") as fh:
    yaml.safe_dump(config, fh, sort_keys=False)
print(f"managed keys applied to {config_path}")
PY
done

# Secrets are supplied through Compose and copied into Hermes' persistent env.
touch "$HERMES_HOME/.env"
chmod 600 "$HERMES_HOME/.env"
# write_secret KEY VALUE [FILE]: FILE defaults to .env, which Hermes loads into its own process and its terminals.
write_secret() {
  local key="$1" value="${2:-}" file="${3:-$HERMES_HOME/.env}"
  [[ -z "$value" ]] && return 0
  # The replacement file is created 0600 under any umask; otherwise the mv would loosen the mode of every secret in .env.
  ( umask 077
    touch "$file"
    grep -v "^${key}=" "$file" > "$file.next" || true
    printf '%s=%s\n' "$key" "$value" >> "$file.next" )
  chmod 600 "$file.next"
  mv "$file.next" "$file"
}
write_secret GITHUB_TOKEN "${GITHUB_TOKEN:-}"
write_secret GH_TOKEN "${GITHUB_TOKEN:-}"
write_secret OPENROUTER_API_KEY "${OPENROUTER_API_KEY:-}"
write_secret OPENAI_API_KEY "${OPENAI_API_KEY:-}"
write_secret LINEAR_API_KEY "${LINEAR_API_KEY:-}"
write_secret ANTHROPIC_API_KEY "${ANTHROPIC_API_KEY:-}"
write_secret CLAUDE_CODE_OAUTH_TOKEN "${CLAUDE_CODE_OAUTH_TOKEN:-}"
write_secret META_ACCESS_TOKEN "${META_ACCESS_TOKEN:-}"
# The app secret can mint tokens for the whole Meta app: it stays out of .env, only the Instagram adapter reads this file.
write_secret META_APP_ID "${META_APP_ID:-}" "$HERMES_HOME/.meta-app.env"
write_secret META_APP_SECRET "${META_APP_SECRET:-}" "$HERMES_HOME/.meta-app.env"
write_secret ESCARLET_MCP_URL "${ESCARLET_MCP_URL:-}"
write_secret ESCARLET_MCP_TOKEN "${ESCARLET_MCP_TOKEN:-}"
write_secret TELEGRAM_BOT_TOKEN "${TELEGRAM_BOT_TOKEN:-}"
write_secret TELEGRAM_ALLOWED_USERS "${TELEGRAM_ALLOWED_USERS:-}"
write_secret TELEGRAM_HOME_CHANNEL "${TELEGRAM_HOME_CHANNEL:-}"

# The community manager's Telegram id, copied as it is. The shared resolver (shift-community-manager.py) decides whether it is
# valid and whether it contradicts the previous name, SHIFT_REEL_APPROVER_ID; repairing either here would hide the problem.
write_secret SHIFT_COMMUNITY_MANAGER_ID "${SHIFT_COMMUNITY_MANAGER_ID:-}"

# >>> publish-switch (docs/instagram-reels-publishing.md)
# Always written, so .env shows the state and a deploy that does not ask for publishing leaves it off.
case "${META_PUBLISH_ENABLED:-false}" in
  true) write_secret META_PUBLISH_ENABLED true ;;
  false) write_secret META_PUBLISH_ENABLED false ;;
  *) echo "WARN: META_PUBLISH_ENABLED is not 'true' or 'false'; the reel publisher stays off" >&2
     write_secret META_PUBLISH_ENABLED false ;;
esac
# <<< publish-switch
write_secret SHIFT_REEL_MEDIA_BUCKET "${SHIFT_REEL_MEDIA_BUCKET:-}"

# >>> gemini-tts (contract: docs/gemini-tts-config.md)
# Only the speech adapter reads this file. In .env the key would reach Hermes, which can also use it as a chat provider.
if [[ -n "${GEMINI_API_KEY:-}" ]]; then
  write_secret GEMINI_API_KEY "$GEMINI_API_KEY" "$HERMES_HOME/.env.gemini-tts"
  write_secret GEMINI_TTS_MODEL "${GEMINI_TTS_MODEL:-}" "$HERMES_HOME/.env.gemini-tts"
  write_secret GEMINI_TTS_VOICE_ID "${GEMINI_TTS_VOICE_ID:-}" "$HERMES_HOME/.env.gemini-tts"
fi
unset GEMINI_API_KEY  # the hermes commands below must not inherit it
# write_tts_provider KEY VALUE CURRENT: a value other than CURRENT or gemini keeps CURRENT. Voice never blocks a boot.
write_tts_provider() {
  local key="$1" value="${2:-$3}" current="$3"
  if [[ "$value" != "$current" && "$value" != gemini ]]; then
    echo "WARN: $key is not '$current' or 'gemini'; keeping '$current'" >&2
    value="$current"
  fi
  write_secret "$key" "$value"
}
write_tts_provider MYCELIA_REELS_TTS_PROVIDER "${MYCELIA_REELS_TTS_PROVIDER:-}" qwen3
write_tts_provider MYCELIA_TELEGRAM_TTS_PROVIDER "${MYCELIA_TELEGRAM_TTS_PROVIDER:-}" zonos3
# <<< gemini-tts

# One-time migration: terminal sessions used to run with HOME=/opt/data/home
# (terminal.home_mode: profile), so Engram memories the agent saved there are
# merged into the main store at /opt/data/.engram; the old store is kept
# renamed as a backup.
if [[ -d "$HERMES_HOME/home/.engram" && ! -e "$HERMES_HOME/.shift-engram-home-migrated" ]]; then
  export_file="$(mktemp "$HERMES_HOME/engram-home-export.XXXXXX.json")"
  HOME="$HERMES_HOME/home" engram export "$export_file"
  HOME="$HERMES_HOME" engram import "$export_file"
  mv "$HERMES_HOME/home/.engram" "$HERMES_HOME/home/.engram.migrated-$(date -u +%Y%m%d)"
  rm -f "$export_file"
  touch "$HERMES_HOME/.shift-engram-home-migrated"
fi

# Belt and braces for any code path that still runs tools with
# HOME=$HERMES_HOME/home (Hermes `auto` home mode in containers): expose the
# tool configs that live in the real HOME there too. Idempotent; an existing
# non-empty directory is moved aside, never merged.
PROFILE_HOME="$HERMES_HOME/home"
mkdir -p "$PROFILE_HOME"
link_into_profile_home() {
  local name="$1" src="$HERMES_HOME/$1" dst="$PROFILE_HOME/$1"
  [[ -e "$src" ]] || return 0
  if [[ -L "$dst" ]]; then ln -sfn "$src" "$dst"; return 0; fi
  if [[ -e "$dst" ]]; then
    if [[ -d "$dst" && -z "$(ls -A "$dst")" ]]; then rmdir "$dst"
    else mv "$dst" "$dst.pre-link-$(date -u +%Y%m%d%H%M%S)"; fi
  fi
  ln -sfn "$src" "$dst"
}
for name in .gitconfig .config .claude .claude.json .engram .gentle-ai; do
  link_into_profile_home "$name"
done

# Clone once into the persistent workspace volume.
if [[ ! -d "$REPO_DIR/.git" ]]; then
  git clone "$REPO_URL" "$REPO_DIR"
fi

cd "$REPO_DIR"
# Commit identity = the GitHub account behind GITHUB_TOKEN (a dedicated machine
# user), using its noreply address so commits are attributed to that account.
# This keeps the agent's PRs authored by the bot, so a human can be the
# required reviewer, and satisfies the "no unattributed changes" branch rule.
if [[ -n "${GH_TOKEN:-}" ]] && bot_json="$(env -u GH_TOKEN -u GITHUB_TOKEN GH_TOKEN="$GH_TOKEN" gh api user 2>/dev/null)"; then
  bot_login="$(jq -r .login <<<"$bot_json")"
  bot_id="$(jq -r .id <<<"$bot_json")"
  git config --global user.name "$bot_login"
  git config --global user.email "${bot_id}+${bot_login}@users.noreply.github.com"
  echo "git identity: $bot_login <${bot_id}+${bot_login}@users.noreply.github.com>"
else
  git config --global user.name "Shift Hermes Agent"
  git config --global user.email "shift-hermes-agent@users.noreply.github.com"
fi
git config --global --add safe.directory "$REPO_DIR"
# Let git push over HTTPS with GH_TOKEN (only the publication stage pushes).
# Hermes hard-blocks GH_TOKEN/GITHUB_TOKEN from the agent's terminal (they
# double as model-provider credentials), so the login is persisted to
# ~/.config/gh/hosts.yml instead; re-done every boot so token rotation applies.
if [[ -n "${GH_TOKEN:-}" ]]; then
  # Written directly instead of `gh auth login --with-token`: that command
  # insists on the read:org scope for classic tokens, which the agent does not
  # need (fine-grained tokens skip the check, classic ones do not).
  gh_login="${bot_login:-$(env -u GH_TOKEN -u GITHUB_TOKEN GH_TOKEN="$GH_TOKEN" gh api user --jq .login)}"
  mkdir -p "$HOME/.config/gh"
  umask 077
  cat > "$HOME/.config/gh/hosts.yml" <<YAML
github.com:
    users:
        ${gh_login}:
            oauth_token: ${GH_TOKEN}
    git_protocol: https
    oauth_token: ${GH_TOKEN}
    user: ${gh_login}
YAML
  chmod 600 "$HOME/.config/gh/hosts.yml"
  env -u GH_TOKEN -u GITHUB_TOKEN gh auth setup-git
  env -u GH_TOKEN -u GITHUB_TOKEN gh auth status --hostname github.com >/dev/null
else
  echo "WARNING: GITHUB_TOKEN not set; GitHub reads/pushes will fail." >&2
fi

git fetch origin --prune
git switch main
if [[ -n "$(git status --porcelain)" ]]; then
  # The main checkout must stay pristine (work happens in .worktrees/), but a
  # stray edit must not brick every future boot either. Preserve it in a
  # stash for human review, then continue.
  stash_msg="hermes-bootstrap-autosave-$(date -u +%Y%m%dT%H%M%SZ)"
  echo "WARNING: persistent main checkout is dirty; preserving it as stash '$stash_msg':" >&2
  git status --short >&2
  git stash push --include-untracked -m "$stash_msg"
fi
git reset --hard origin/main
# Engram memories are not imported from the repository: Hermes owns its store
# in $HERMES_HOME/.engram and learns from merges itself; local learnings arrive
# only through infra/aws/hermes/sync-engram.sh (sanitized, over SSM).
mkdir -p .worktrees

grep -qxF '.worktrees/' .gitignore || {
  echo "ERROR: repository must version .worktrees/ in .gitignore." >&2
  exit 1
}

pnpm config set store-dir "$HERMES_HOME/pnpm-store"
pnpm install --frozen-lockfile
gentle-ai skill-registry refresh --cwd "$REPO_DIR" --quiet

# Claude Code is the coding agent. Its config (~/.claude, ~/.claude.json)
# lives in the persistent HOME (/opt/data).
# Gentle AI (v4+): ODD orchestrator prompt, RDD native-review agents, skills
# and Engram wiring for Claude Code. Re-applied whenever the pinned gentle-ai
# version changes; install is idempotent and converges with sync. The image
# sets GENTLE_AI_ENGRAM_BIN so gentle-ai reuses the pinned engram binary
# instead of `go install`-ing another one into the data volume.
gentle_version="$(gentle-ai --version | awk '{print $NF}')"
gentle_marker="$HERMES_HOME/.shift-gentle-claude-code"
if [[ "$(cat "$gentle_marker" 2>/dev/null)" != "$gentle_version" ]]; then
  gentle-ai install --agents claude-code --components engram,permissions,skills --scope global </dev/null
  printf '%s\n' "$gentle_version" > "$gentle_marker"
fi
# gentle-ai enables the Engram plugin in ~/.claude/settings.json; install it
# explicitly so headless `claude -p` sessions have it. (`engram setup
# claude-code` is not used: it waits on stdin in a non-interactive container.)
installed_plugins="$(claude plugin list </dev/null 2>/dev/null || true)"
if ! grep -q 'engram@engram' <<<"$installed_plugins"; then
  claude plugin marketplace add Gentleman-Programming/engram </dev/null || true
  claude plugin install engram@engram </dev/null
fi

# Linear MCP for Claude Code children (user scope, refreshed every boot so a
# rotated key takes effect).
if [[ -n "${LINEAR_API_KEY:-}" ]]; then
  claude mcp remove --scope user linear >/dev/null 2>&1 || true
  claude mcp add --scope user --transport http linear https://mcp.linear.app/mcp \
    --header "Authorization: Bearer ${LINEAR_API_KEY}"
fi

# Cron monitor scripts (fail-fast preflight, merge watcher) live under
# $HERMES_HOME/scripts as Hermes requires; refreshed on every boot.
mkdir -p "$HERMES_HOME/scripts" "$HERMES_HOME/shift" "$HERMES_HOME/cache/shift"
install -m 0755 "$BOOTSTRAP"/scripts/shift-*.sh "$HERMES_HOME/scripts/"

# Reel approval on Telegram (SHI-373): the plugin only moves messages; it stays inactive until SHIFT_REEL_APPROVER_ID is set
# and does nothing about publishing. Refreshed on every boot, enabled once (idempotent).
# Every step is guarded so a failure warns and leaves the previous plugin in place; the boot never stops here.
install_reel_approval_plugin() {
  local dest="$HERMES_HOME/plugins/reel-approval" stage="" old=""
  mkdir -p "$HERMES_HOME/plugins" || { echo "WARN: could not create $HERMES_HOME/plugins; the reel-approval plugin was not refreshed" >&2; return 0; }
  stage="$(mktemp -d "$HERMES_HOME/plugins/.reel-approval.new.XXXXXX")" \
    || { echo "WARN: could not create a staging directory for the reel-approval plugin" >&2; return 0; }
  if ! cp -r "$BOOTSTRAP/plugins/reel-approval/." "$stage/"; then
    echo "WARN: could not copy the reel-approval plugin; the previous one stays" >&2
    rm -rf "$stage" || true
    return 0
  fi
  old="$HERMES_HOME/plugins/.reel-approval.old.$$"
  if [ -e "$dest" ]; then
    mv "$dest" "$old" || { echo "WARN: could not move the previous reel-approval plugin aside; it stays" >&2; rm -rf "$stage" || true; return 0; }
  fi
  if mv "$stage" "$dest"; then
    rm -rf "$old" || echo "WARN: could not remove $old" >&2
  else
    echo "WARN: could not put the new reel-approval plugin in place; restoring the previous one" >&2
    if [ -e "$old" ]; then mv "$old" "$dest" || echo "WARN: could not restore the previous reel-approval plugin" >&2; fi
    rm -rf "$stage" || true
    return 0
  fi
  hermes plugins enable reel-approval </dev/null || echo "WARN: could not enable the reel-approval plugin" >&2
}
install_reel_approval_plugin || echo "WARN: the reel-approval plugin install step failed" >&2

# Community Discovery plugin (SHI-379): delivers the weekly community recommendations to the owner on Telegram with Guardar and
# Descartar buttons and records his decisions. It never follows or messages anyone and holds no Meta credential. Same guarded
# install as reel-approval: every step warns and leaves the previous plugin in place; the boot never stops here.
install_community_discovery_plugin() {
  local dest="$HERMES_HOME/plugins/community-discovery" stage="" old=""
  mkdir -p "$HERMES_HOME/plugins" || { echo "WARN: could not create $HERMES_HOME/plugins; the community-discovery plugin was not refreshed" >&2; return 0; }
  stage="$(mktemp -d "$HERMES_HOME/plugins/.community-discovery.new.XXXXXX")" \
    || { echo "WARN: could not create a staging directory for the community-discovery plugin" >&2; return 0; }
  if ! cp -r "$BOOTSTRAP/plugins/community-discovery/." "$stage/"; then
    echo "WARN: could not copy the community-discovery plugin; the previous one stays" >&2
    rm -rf "$stage" || true
    return 0
  fi
  old="$HERMES_HOME/plugins/.community-discovery.old.$$"
  if [ -e "$dest" ]; then
    mv "$dest" "$old" || { echo "WARN: could not move the previous community-discovery plugin aside; it stays" >&2; rm -rf "$stage" || true; return 0; }
  fi
  if mv "$stage" "$dest"; then
    rm -rf "$old" || echo "WARN: could not remove $old" >&2
  else
    echo "WARN: could not put the new community-discovery plugin in place; restoring the previous one" >&2
    if [ -e "$old" ]; then mv "$old" "$dest" || echo "WARN: could not restore the previous community-discovery plugin" >&2; fi
    rm -rf "$stage" || true
    return 0
  fi
  hermes plugins enable community-discovery </dev/null || echo "WARN: could not enable the community-discovery plugin" >&2
}
install_community_discovery_plugin || echo "WARN: the community-discovery plugin install step failed" >&2

# Local voice stack (Piper TTS + faster-whisper STT pin). Idempotent, runs on
# every boot so fresh volumes and image upgrades converge; it warns instead of
# failing, since voice must never block a boot.
bash "$BOOTSTRAP/scripts/shift-voice-setup.sh"

# Mycelia voice (identity C on ZONOS3-Mini): provider scripts, profiles, identity assets restored from the backup
# tarball when missing. Never blocks a boot; Telegram falls back to Piper when the runtime is not there.
bash "$BOOTSTRAP/scripts/shift-mycelia-voice-setup.sh"

# Initialize Hermes Kanban for durable task/handoff history.
hermes kanban init || true

echo "Verifying Hermes workflow skills from repo-managed source..."
# `hermes skills inspect` queries remote registries (and exits 0 on a miss),
# so check the locally loaded skill set instead. COLUMNS avoids truncation.
# Development skills come from the main checkout, content skills from the
# image; verify exactly what those trees contain, and only warn about skills
# the runtime expects but main does not have yet (e.g. before a skills PR
# merges) so a deploy never fails on a skill that lives on another branch.
loaded="$(COLUMNS=250 hermes skills list --source local --enabled-only 2>/dev/null)"
declare -A skill_root
for dir in "$REPO_DIR"/hermes-bootstrap/skills/*/ "$BOOTSTRAP"/content-skills/*/; do
  [[ -f "$dir/SKILL.md" ]] || continue
  skill="$(basename "$dir")"
  if [[ -n "${skill_root[$skill]:-}" ]]; then
    echo "ERROR: skill $skill is present in two roots (${skill_root[$skill]} and $dir); keep one" >&2
    exit 1
  fi
  skill_root[$skill]="$dir"
  grep -qw -- "$skill" <<<"$loaded" || { echo "ERROR: Hermes skill present but not loaded: $skill" >&2; exit 1; }
  echo "  ok $skill"
done
for skill in shift-autonomous-development shift-runtime-tools shift-learning-governance shift-post-merge-learning; do
  grep -qw -- "$skill" <<<"$loaded" || echo "WARNING: skill $skill is not in main yet; cron jobs that need it work once it merges." >&2
done

echo
echo "Bootstrap complete."
echo "Next: verify with /opt/shift-hermes/scripts/doctor.sh"
echo "Then run: /opt/shift-hermes/scripts/install-loop.sh"
